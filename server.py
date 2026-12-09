"""CASNKit: local viewer for the SSCASN formation list (https://sscasn.bkn.go.id/daftar-formasi/).

Fetches the public BKN recruitment API, caches it on disk, serves a slimmer payload to the
browser UI in ./web, and stores the user's marked formations in ./data/marks.json.

Standard library only. Run: python server.py [--port 8787] [--no-browser]
"""

from __future__ import annotations

import argparse
import gzip
import json
import mimetypes
import os
import re
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import applicants
import skb

ROOT = Path(__file__).resolve().parent
WEB_DIR = ROOT / "web"
DATA_DIR = ROOT / "data"
CACHE_DIR = DATA_DIR / "cache"
MARKS_FILE = DATA_DIR / "marks.json"

API_BASE = "https://api-rekrutmen.bkn.go.id/portal/api"
EVENTS_TTL = 6 * 3600  # seconds before the event list is refetched automatically
UPSTREAM_HEADERS = {
    # The API rejects requests without a browser-like User-Agent ("bot access not allowed").
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json",
    "Accept-Encoding": "gzip",
    "Origin": "https://sscasn.bkn.go.id",
    "Referer": "https://sscasn.bkn.go.id/",
}

# Extra requirements the official page appends client-side (mirrors its DaftarFormasi bundle).
EXTRA_STR = {
    "nama": "Surat Tanda Register (STR) Tenaga Kesehatan",
    "mandatory": 1,
    "wajib_label": "Wajib Sesuai SE Dirjen SDM Kesehatan Nomor HK.02.02/F/4023/2026",
}
EXTRA_DISABILITY = [
    {
        "nama": (
            "Surat Keterangan Disabilitas yang menerangkan jenis disabilitas pelamar dari Dokter "
            "yang bekerja pada Fasilitas Kesehatan milik Pemerintah"
        ),
        "mandatory": 1,
    },
    {"nama": "Link Video Disabilitas", "mandatory": 1},
]

DROP_FIELDS = {"persyaratan", "event_id", "nama_event", "rekrutmen_id"}
EVENT_ID_RE = re.compile(r"^[0-9a-fA-F-]{8,64}$")

_lock = threading.Lock()
_payload_cache: dict[str, tuple[float, bytes]] = {}  # event_id -> (mtime of raw cache, gzipped payload)


class UpstreamError(Exception):
    pass


def fetch_upstream(path: str, timeout: int = 600) -> dict:
    # The BKN backend sometimes needs several minutes to rebuild its cached formation list; once warm
    # it answers in a few seconds. Hence the generous timeout and the stale-cache fallback below.
    req = urllib.request.Request(f"{API_BASE}/{path}", headers=UPSTREAM_HEADERS)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read()
            if resp.headers.get("Content-Encoding", "").lower() == "gzip":
                body = gzip.decompress(body)
    except urllib.error.HTTPError as exc:
        detail = exc.read()[:300].decode("utf-8", "replace")
        raise UpstreamError(f"BKN API returned HTTP {exc.code}: {detail}") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise UpstreamError(f"Could not reach the BKN API: {exc}") from exc
    try:
        data = json.loads(body)
    except ValueError as exc:
        raise UpstreamError("BKN API returned a non-JSON response") from exc
    if not isinstance(data, dict) or data.get("error") is not False or not isinstance(data.get("data"), list):
        raise UpstreamError(f"Unexpected BKN API response: {str(data)[:300]}")
    return data


def atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name, suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def load_cached(name: str, ttl: float | None, refresh: bool, fetch_path: str) -> tuple[dict, float, bool]:
    """Return (api_json, fetched_at, from_stale_cache)."""
    path = CACHE_DIR / name
    if path.exists() and not refresh and (ttl is None or time.time() - path.stat().st_mtime < ttl):
        return json.loads(path.read_bytes()), path.stat().st_mtime, False
    try:
        data = fetch_upstream(fetch_path)
    except UpstreamError:
        if path.exists():  # fall back to the old copy rather than failing
            return json.loads(path.read_bytes()), path.stat().st_mtime, True
        raise
    atomic_write(path, json.dumps(data, ensure_ascii=False).encode("utf-8"))
    return data, path.stat().st_mtime, False


def build_formations_payload(event_id: str, raw: dict, fetched_at: float, stale: bool) -> dict:
    """Deduplicate requirements (157 unique texts shared by ~21k rows) to shrink the payload."""
    reqs: list[dict] = []
    req_index: dict[str, int] = {}

    def add_req(key: str, item: dict) -> int:
        if key not in req_index:
            req_index[key] = len(reqs)
            entry = {"nama": item.get("nama") or "", "mandatory": int(item.get("mandatory") or 0)}
            if item.get("wajib_label"):
                entry["wajib_label"] = item["wajib_label"]
            reqs.append(entry)
        return req_index[key]

    rows = []
    event_name = ""
    for rec in raw["data"]:
        event_name = event_name or rec.get("nama_event") or ""
        row = {k: v for k, v in rec.items() if k not in DROP_FIELDS}
        idx = [add_req(str(q.get("id") or q.get("nama")), q) for q in rec.get("persyaratan") or []]
        if str(rec.get("is_butuh_str")) == "1":
            idx.append(add_req("extra-str", EXTRA_STR))
        if rec.get("jenis_formasi") == "PENYANDANG DISABILITAS":
            idx.extend(add_req(f"extra-dis-{i}", q) for i, q in enumerate(EXTRA_DISABILITY))
        row["req"] = idx
        rows.append(row)
    return {
        "event_id": event_id,
        "event_name": event_name,
        "fetched_at": int(fetched_at * 1000),
        "stale": stale,
        "reqs": reqs,
        "rows": rows,
    }


def get_formations(event_id: str, refresh: bool) -> bytes:
    with _lock:
        raw, fetched_at, stale = load_cached(f"spf-{event_id}.json", None, refresh, f"spf/{event_id}")
        cached = _payload_cache.get(event_id)
        if cached and cached[0] == fetched_at and not stale:
            return cached[1]
        payload = build_formations_payload(event_id, raw, fetched_at, stale)
        blob = gzip.compress(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), 6)
        _payload_cache[event_id] = (fetched_at, blob)
        return blob


SCRAPE_TTL = 6 * 3600          # how often a scraped page (applicants.py, skb.py) is re-read
SCRAPE_MIN_RETRY = 300         # never hit that site more than once per 5 minutes per page, even on failure
SCRAPED = {"applicants": applicants, "skb": skb}
_scrape_tried: dict[str, float] = {}


def get_scraped(name: str, refresh: bool) -> dict | None:
    """Newest valid copy of a scraped dataset (live page, committed snapshot or last cached copy)."""
    mod = SCRAPED[name]
    cache = CACHE_DIR / f"{name}.json"
    with _lock:
        cached = mod.load_file(cache)
        age = time.time() - _scrape_tried.get(name, 0.0)
        due = cached is None or time.time() - cache.stat().st_mtime > SCRAPE_TTL or refresh
        live = None
        if due and age > SCRAPE_MIN_RETRY:
            _scrape_tried[name] = time.time()
            try:
                live = mod.fetch_live()
            except (applicants.ApplicantsError, skb.SkbError) as exc:
                print(f"warning: {name} not refreshed: {exc}", file=sys.stderr)
        snapshot = mod.load_file()
        picked = mod.newest([("live", live), ("cache", cached), ("committed snapshot", snapshot)])
        if picked is None:
            return None
        label, data = picked
        if label == "live":
            atomic_write(cache, json.dumps(data, ensure_ascii=False).encode("utf-8"))
            if snapshot is None or data["as_of"] != snapshot["as_of"]:
                mod.save_snapshot(data)  # keeps the newest copy as the committed fallback
        return data


def read_marks() -> dict:
    if not MARKS_FILE.exists():
        return {"version": 1, "marks": {}}
    try:
        data = json.loads(MARKS_FILE.read_bytes())
    except ValueError:
        backup = MARKS_FILE.with_suffix(f".corrupt-{int(time.time())}.json")
        MARKS_FILE.replace(backup)
        print(f"warning: marks.json was unreadable, moved to {backup.name}", file=sys.stderr)
        return {"version": 1, "marks": {}}
    if not isinstance(data, dict) or not isinstance(data.get("marks"), dict):
        return {"version": 1, "marks": {}}
    return data


class Handler(BaseHTTPRequestHandler):
    server_version = "CASNKit/1.0"

    def log_request(self, code="-", size="-") -> None:  # only log failed requests
        if str(int(code) if isinstance(code, int) else code).startswith(("4", "5")):
            super().log_request(code, size)

    # ---- helpers -------------------------------------------------------------------------
    def send_bytes(self, body: bytes, ctype: str, status: int = 200, gzipped: bool = False) -> None:
        accepts_gzip = "gzip" in self.headers.get("Accept-Encoding", "")
        if gzipped and not accepts_gzip:
            body, gzipped = gzip.decompress(body), False
        elif not gzipped and accepts_gzip and len(body) > 2048 and ctype.startswith(("text/", "application/j")):
            body, gzipped = gzip.compress(body, 6), True
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if gzipped:
            self.send_header("Content-Encoding", "gzip")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, obj, status: int = 200) -> None:
        self.send_bytes(json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", status)

    def send_error_json(self, status: int, message: str) -> None:
        self.send_json({"error": True, "message": message}, status)

    # ---- routes --------------------------------------------------------------------------
    def do_GET(self) -> None:
        url = urlparse(self.path)
        query = parse_qs(url.query)
        refresh = query.get("refresh", ["0"])[0] == "1"
        try:
            if url.path == "/api/events":
                with _lock:
                    data, fetched_at, stale = load_cached("events.json", EVENTS_TTL, refresh, "event")
                events = [e for e in data["data"] if e.get("event_id") and e.get("nama_event")]
                return self.send_json({"events": events, "fetched_at": int(fetched_at * 1000), "stale": stale})
            if url.path.startswith("/api/formasi/"):
                event_id = url.path.rsplit("/", 1)[-1]
                if not EVENT_ID_RE.match(event_id):
                    return self.send_error_json(400, "Invalid event id")
                return self.send_bytes(get_formations(event_id, refresh), "application/json; charset=utf-8", gzipped=True)
            if url.path == "/api/applicants":
                try:
                    with _lock:
                        events = load_cached("events.json", EVENTS_TTL, False, "event")[0]["data"]
                except UpstreamError:
                    events = []  # still serve the numbers; the UI just cannot tell which event they belong to
                data = get_scraped("applicants", refresh)
                if data is None:
                    return self.send_error_json(404, "No applicant data available")
                return self.send_json(applicants.to_output(data, applicants.find_national_event_id(events)))
            if url.path == "/api/skb":
                data = get_scraped("skb", refresh)
                if data is None:
                    return self.send_error_json(404, "No SKB data available")
                return self.send_json(skb.to_output(data))
            if url.path == "/api/marks":
                return self.send_json(read_marks())
            return self.serve_static(url.path)
        except UpstreamError as exc:
            return self.send_error_json(502, str(exc))

    do_HEAD = do_GET

    def do_PUT(self) -> None:
        if urlparse(self.path).path != "/api/marks":
            return self.send_error_json(404, "Not found")
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > 20 * 1024 * 1024:
            return self.send_error_json(400, "Invalid body size")
        try:
            data = json.loads(self.rfile.read(length))
        except ValueError:
            return self.send_error_json(400, "Body is not valid JSON")
        if not isinstance(data, dict) or not isinstance(data.get("marks"), dict):
            return self.send_error_json(400, "Expected {\"marks\": {...}}")
        data["version"] = 1
        data["saved_at"] = int(time.time() * 1000)
        with _lock:
            atomic_write(MARKS_FILE, json.dumps(data, ensure_ascii=False, indent=1).encode("utf-8"))
        return self.send_json({"ok": True, "saved_at": data["saved_at"]})

    def serve_static(self, path: str) -> None:
        rel = "index.html" if path in ("", "/") else path.lstrip("/")
        target = (WEB_DIR / rel).resolve()
        if WEB_DIR not in target.parents or not target.is_file():
            # Real-path routes (/agencies, /agencies/<name>, /skb, ...) belong to the app: serve index.html.
            last = path.rstrip("/").rsplit("/", 1)[-1]
            if path.startswith("/api/") or "." in last:
                return self.send_error_json(404, "Not found")
            target = WEB_DIR / "index.html"
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith("javascript"):
            ctype += "; charset=utf-8"
        self.send_bytes(target.read_bytes(), ctype)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    mimetypes.add_type("text/javascript", ".js")
    mimetypes.add_type("text/css", ".css")
    DATA_DIR.mkdir(exist_ok=True)
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    url = f"http://{'localhost' if args.host in ('127.0.0.1', '0.0.0.0') else args.host}:{args.port}/"
    print(f"CASNKit running at {url}  (Ctrl+C to stop)")
    if not args.no_browser:
        threading.Timer(0.8, webbrowser.open, args=(url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
