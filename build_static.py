"""Build the static site (./dist) for GitHub Pages: UI files + a snapshot of the BKN data.

Reuses the fetch/slimming logic from server.py. Standard library only.
Run: python build_static.py [--out dist] [--retries 3] [--fallback-url https://user.github.io/repo]

If BKN cannot be reached (e.g. it blocks the CI's IP range), the data files of the site that is already live at
--fallback-url (env SITE_URL) are reused, so the site stays up with the previous snapshot instead of the build failing.

Layout of the output:
  index.html, app.js, ...        the UI, with window.SSCASN_STATIC = true injected
  404.html                       a copy of index.html (GitHub Pages serves it for /agencies, /skb, ... deep links)
  api/events.json                same shape as GET /api/events
  api/applicants.json            applicant counts per agency (see applicants.py)
  api/skb.json                   SKB form/weights per agency and the selection schedule (see skb.py)
  api/formasi/<event>.json       same shape as GET /api/formasi/<event>; the bytes are gzipped (a .json name
                                 keeps hosts and filters from treating it as a binary download)
"""

from __future__ import annotations

import argparse
import gzip
import json
import os
import shutil
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import applicants
import server
import skb

ROOT = Path(__file__).resolve().parent
INJECT_MARKER = "<!--static-flag-->"
INJECT = "<script>window.SSCASN_STATIC = true;</script>\n  "


def warn(msg: str) -> None:
    print(f"::warning::{msg}" if os.environ.get("GITHUB_ACTIONS") else f"warning: {msg}", file=sys.stderr, flush=True)


def fetch_with_retries(path: str, retries: int) -> dict:
    last: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            print(f"  fetching {path} (attempt {attempt}/{retries})", flush=True)
            return server.fetch_upstream(path)
        except server.UpstreamError as exc:
            last = exc
            print(f"  failed: {exc}", file=sys.stderr, flush=True)
            if attempt < retries:
                time.sleep(20 * attempt)
    raise server.UpstreamError(f"{path}: {last}")


def fetch_live(site_url: str, rel: str) -> bytes:
    """Download a file of the currently published site (the previous snapshot)."""
    if not site_url:
        raise server.UpstreamError("no fallback site URL configured")
    req = urllib.request.Request(f"{site_url.rstrip('/')}/{rel}", headers={"User-Agent": "sscasn-viewer-build"})
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return resp.read()
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise server.UpstreamError(f"previous snapshot {rel} unavailable: {exc}") from exc


def build_scraped(mod, name: str, out: Path, site_url: str, payload) -> None:
    """Write api/<name>.json from the newest valid source (applicants.py / skb.py).

    Never fails the build: without the file the UI simply leaves that information out.
    """
    live = None
    try:
        print(f"Fetching {name}", flush=True)
        live = mod.fetch_live()
    except (applicants.ApplicantsError, skb.SkbError) as exc:
        warn(f"{name}: live source unusable ({exc}); falling back to stored copies")
    snapshot = mod.load_file()
    previous = None
    if live is None:  # only needed when the live page failed; saves a request otherwise
        try:
            previous = mod.load_bytes(fetch_live(site_url, f"api/{name}.json"))
        except server.UpstreamError:
            pass
    # Order matters on ties: live, then the committed snapshot, then whatever is currently published.
    picked = mod.newest([("live", live), ("committed snapshot", snapshot), ("published site", previous)])
    if picked is None:
        warn(f"{name}: no valid source at all; the site will leave this information out")
        return
    label, data = picked
    (out / "api" / f"{name}.json").write_text(json.dumps(payload(data), ensure_ascii=False), encoding="utf-8")
    print(f"  {name}: as of {data['as_of']} (from {label})", flush=True)
    if label == "live" and (snapshot is None or data["as_of"] != snapshot["as_of"]):
        mod.save_snapshot(data)  # commit snapshots/<name>.json to keep this copy as the fallback


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", default="dist")
    parser.add_argument("--retries", type=int, default=3)
    parser.add_argument("--fallback-url", default=os.environ.get("SITE_URL", ""))
    args = parser.parse_args()
    out = (ROOT / args.out).resolve()
    formations_dir = out / "api" / "formasi"

    if out.exists():
        shutil.rmtree(out)
    formations_dir.mkdir(parents=True)

    # UI files (relative paths so it works under https://user.github.io/<repo>/)
    for src in server.WEB_DIR.iterdir():
        if src.is_file():
            shutil.copy2(src, out / src.name)
    index = out / "index.html"
    html = index.read_text(encoding="utf-8")
    if INJECT_MARKER not in html:
        print("error: index.html no longer contains the static-flag marker", file=sys.stderr)
        return 1
    html = html.replace(INJECT_MARKER, INJECT, 1)
    index.write_text(html, encoding="utf-8")
    # Pages has no server-side routing: a deep link such as /agencies/<name> is answered with 404.html. Serving the
    # app itself there makes every route work on a direct visit or refresh.
    (out / "404.html").write_text(html, encoding="utf-8")
    (out / ".nojekyll").write_text("", encoding="utf-8")

    # Event list: BKN first, previous snapshot as fallback
    retries = args.retries
    reused: list[str] = []
    print("Fetching event list", flush=True)
    try:
        events_raw = fetch_with_retries("event", retries)
        events = [e for e in events_raw["data"] if e.get("event_id") and e.get("nama_event")]
    except server.UpstreamError as exc:
        warn(f"BKN API unreachable ({exc}); reusing the previous published snapshot")
        try:
            events = json.loads(fetch_live(args.fallback_url, "api/events.json"))["events"]
        except (server.UpstreamError, ValueError, KeyError) as exc2:
            print(f"error: no fresh data and no previous snapshot to fall back on: {exc2}", file=sys.stderr)
            return 1
        retries = 1  # BKN is down: do not waste time retrying every event

    built, failed = [], []
    for ev in events:
        eid = ev["event_id"]
        if not server.EVENT_ID_RE.match(eid):
            continue
        target = formations_dir / f"{eid}.json"
        print(f"Event {ev['nama_event']} ({eid})", flush=True)
        try:
            raw = fetch_with_retries(f"spf/{eid}", retries)
            payload = server.build_formations_payload(eid, raw, time.time(), False)
            blob = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            target.write_bytes(gzip.compress(blob, 9))
            print(f"  {len(payload['rows'])} rows, {len(blob) / 1e6:.1f} MB raw", flush=True)
        except server.UpstreamError as exc:
            try:  # reuse the previous snapshot of this event, validating it before trusting it
                old = fetch_live(args.fallback_url, f"api/formasi/{eid}.json")
                if not json.loads(gzip.decompress(old)).get("rows"):
                    raise server.UpstreamError("previous snapshot has no rows")
            except (server.UpstreamError, ValueError, OSError) as exc2:
                failed.append((ev["nama_event"], f"{exc}; fallback: {exc2}"))
                continue
            target.write_bytes(old)
            reused.append(ev["nama_event"])
            print(f"  reused previous snapshot ({len(old) / 1e6:.1f} MB gzipped)", flush=True)
        built.append(ev)

    # Fail the build (so the live site is untouched) unless the national event is present.
    has_national_upstream = any("nasional" in e["nama_event"].lower() for e in events)
    national_ok = any("nasional" in e["nama_event"].lower() for e in built)
    if not built or (has_national_upstream and not national_ok):
        print("error: required event data could not be obtained; nothing to publish", file=sys.stderr)
        for name, err in failed:
            print(f"  - {name}: {err}", file=sys.stderr)
        return 1
    for name, err in failed:
        warn(f"skipped {name}: {err}")
    for name in reused:
        warn(f"{name}: showing the previous snapshot (BKN could not be reached)")

    national = applicants.find_national_event_id(built)
    build_scraped(applicants, "applicants", out, args.fallback_url, lambda d: applicants.to_output(d, national))
    build_scraped(skb, "skb", out, args.fallback_url, skb.to_output)

    events_json = {"events": built, "fetched_at": int(time.time() * 1000), "stale": bool(reused)}
    (out / "api" / "events.json").write_text(json.dumps(events_json, ensure_ascii=False), encoding="utf-8")
    total = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
    print(f"Done: {len(built)} event(s) ({len(reused)} reused), {total / 1e6:.1f} MB in {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
