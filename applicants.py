"""Applicant counts per agency ("sudah memilih formasi" / "sudah submit") for the SSCASN CPNS 2026 selection.

BKN only publishes these numbers as occasional infographics. formasi-cpns.web.id retypes them into an HTML table,
which is the source we read. There is no API, so the page is parsed defensively:

  * the table headers are checked (a reordered or renamed column fails the parse instead of mixing columns up);
  * the rows must add up to the totals printed on the same page, otherwise the data is rejected;
  * a scrape that is older than what we already have is ignored (the page could be a stale cache).

Callers pick the newest valid candidate among: the live page, the committed snapshot (snapshots/applicants.json)
and any cached copy, so a layout change on that site can never publish wrong numbers; it only freezes the data.

Standard library only.
"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SNAPSHOT_FILE = ROOT / "snapshots" / "applicants.json"

SOURCE_URL = "https://formasi-cpns.web.id/summary-cpns-2026"
SOURCE_LABEL = "Rekap BKN via formasi-cpns.web.id"
USER_AGENT = "CASNKit/1.0 (unofficial viewer; one request per day)"

WIB = timezone(timedelta(hours=7))
MIN_ROWS = 10

_MONTHS = {
    "januari": 1, "februari": 2, "maret": 3, "april": 4, "mei": 5, "juni": 6, "juli": 7,
    "agustus": 8, "september": 9, "oktober": 10, "november": 11, "desember": 12,
}

# Names that differ between the source page and the SSCASN data (key: normalized source name).
ALIASES = {
    "mahkamahagung": "Mahkamah Agung RI",
    "kemendukbanggabkkbn": (
        "Kementerian Kependudukan Dan Pembangunan Keluarga/Badan Kependudukan Dan Keluarga Berencana Nasional"
    ),
    "kepolisiannegararepublikindonesia": "Kepolisian Negara",
}


class ApplicantsError(Exception):
    """The source page could not be fetched, parsed or validated."""


def _norm(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", str(name).lower())


def _int(text: str) -> int:
    digits = re.sub(r"[.\s]", "", text.strip())
    if not digits.isdigit():
        raise ApplicantsError(f"not a number: {text!r}")
    return int(digits)


class _SectionParser(HTMLParser):
    """Collect text of the <section id="pendaftaran"> block: intro paragraph, <dt>/<dd> pairs and table rows."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.depth = 0            # nesting depth of <section> once inside the target section
        self.inside = False
        self.stack: list[str] = []
        self.buf: list[str] = []
        self.paragraphs: list[str] = []
        self.pairs: list[tuple[str, str]] = []
        self.headers: list[str] = []
        self.rows: list[list[str]] = []
        self._row: list[str] | None = None
        self._dt = ""
        self._in_thead = False

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "section":
            if self.inside:
                self.depth += 1
            elif a.get("id") == "pendaftaran":
                self.inside, self.depth = True, 1
            return
        if not self.inside:
            return
        if tag in ("p", "dt", "dd", "th", "td"):
            self.buf = []
            self.stack.append(tag)
        elif tag == "thead":
            self._in_thead = True
        elif tag == "tr":
            self._row = []

    def handle_endtag(self, tag):
        if not self.inside:
            return
        if tag == "section":
            self.depth -= 1
            if self.depth == 0:
                self.inside = False
            return
        text = re.sub(r"\s+", " ", "".join(self.buf)).strip()
        if tag == "p" and self.stack and self.stack[-1] == "p":
            self.stack.pop()
            self.paragraphs.append(text)
        elif tag == "dt" and self.stack and self.stack[-1] == "dt":
            self.stack.pop()
            self._dt = text
        elif tag == "dd" and self.stack and self.stack[-1] == "dd":
            self.stack.pop()
            if self._dt:
                self.pairs.append((self._dt, text))
            self._dt = ""
        elif tag in ("th", "td") and self.stack and self.stack[-1] == tag:
            self.stack.pop()
            if self._in_thead:
                self.headers.append(text)
            elif self._row is not None:
                self._row.append(text)
        elif tag == "thead":
            self._in_thead = False
        elif tag == "tr":
            if self._row:
                self.rows.append(self._row)
            self._row = None

    def handle_data(self, data):
        if self.inside and self.stack:
            self.buf.append(data)


def parse_html(html: str) -> dict:
    """Parse the source page into {as_of, totals, rows, no_data}. Raises ApplicantsError."""
    p = _SectionParser()
    p.feed(html)
    if not p.headers and not p.rows:
        raise ApplicantsError("section #pendaftaran not found (the page layout changed?)")

    # Column positions come from the header text, never from fixed indexes.
    col = {}
    for i, h in enumerate(p.headers):
        low = h.lower()
        if "instansi" in low:
            col["name"] = i
        elif "memilih" in low:
            col["applicants"] = i
        elif "submit" in low and "per" not in low:
            col["submit"] = i
    if set(col) != {"name", "applicants", "submit"}:
        raise ApplicantsError(f"unexpected table headers: {p.headers}")

    rows, no_data = [], []
    for r in p.rows:
        if len(r) <= max(col.values()):
            if r:
                no_data.append(r[0])  # e.g. "Belum ada data BKN" spans the number columns
            continue
        rows.append({"instansi": r[col["name"]], "applicants": _int(r[col["applicants"]]), "submit": _int(r[col["submit"]])})

    totals = {}
    for label, value in p.pairs:
        low = label.lower()
        if "memilih" in low:
            totals["applicants"] = _int(value)
        elif "submit" in low:
            totals["submit"] = _int(value)

    intro = next((t for t in p.paragraphs if re.search(r"\bPer\s+\d", t)), "")
    m = re.search(r"Per\s+(\d{1,2})\s+([A-Za-z]+)\s+(\d{4}),?\s+(\d{1,2})[.:](\d{2})", intro)
    if not m or m.group(2).lower() not in _MONTHS:
        raise ApplicantsError(f"could not read the 'per <date>' stamp from: {intro!r}")
    as_of = datetime(int(m.group(3)), _MONTHS[m.group(2).lower()], int(m.group(1)),
                     int(m.group(4)), int(m.group(5)), tzinfo=WIB)
    return {"as_of": as_of.isoformat(), "totals": totals, "rows": rows, "no_data": no_data}


def _upgrade_counts(obj):
    """Rename the legacy `pelamar` key (the old name of `applicants`) in a row or totals dict."""
    if isinstance(obj, dict) and "pelamar" in obj and "applicants" not in obj:
        return {("applicants" if k == "pelamar" else k): v for k, v in obj.items()}
    return obj


def _upgrade_legacy(data):
    """Accept data stored before the rename (snapshot, cache, published site) next to the current schema."""
    if not isinstance(data, dict):
        return data
    out = dict(data)
    if isinstance(out.get("rows"), list):
        out["rows"] = [_upgrade_counts(r) for r in out["rows"]]
    if "totals" in out:
        out["totals"] = _upgrade_counts(out["totals"])
    return out


def validate(data: dict) -> dict:
    """Raise ApplicantsError unless the data is internally consistent. Returns the (upgraded) data for chaining."""
    data = _upgrade_legacy(data)
    try:
        rows, totals = data["rows"], data["totals"]
        datetime.fromisoformat(data["as_of"])
    except (KeyError, TypeError, ValueError) as exc:
        raise ApplicantsError(f"malformed applicants data: {exc!r}") from exc
    if len(rows) < MIN_ROWS:
        raise ApplicantsError(f"only {len(rows)} agencies in the table (expected at least {MIN_ROWS})")
    seen = set()
    for r in rows:
        if not (isinstance(r.get("applicants"), int) and isinstance(r.get("submit"), int)):
            raise ApplicantsError(f"non-numeric counts for {r.get('instansi')!r}")
        if r["applicants"] < 0 or r["submit"] < 0 or r["submit"] > r["applicants"]:
            raise ApplicantsError(f"implausible counts for {r['instansi']!r}: {r['applicants']} / {r['submit']}")
        key = _norm(r["instansi"])
        if not key or key in seen:
            raise ApplicantsError(f"empty or duplicate agency name: {r['instansi']!r}")
        seen.add(key)
    for field in ("applicants", "submit"):
        total = sum(r[field] for r in rows)
        if totals.get(field) != total:
            raise ApplicantsError(f"rows add up to {total} {field} but the page says {totals.get(field)}")
    return data


def fetch_live(timeout: int = 30, url: str = SOURCE_URL) -> dict:
    """Download and validate the live page. One request, no retries (it is someone else's small site)."""
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "text/html"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            html = resp.read().decode("utf-8", "replace")
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise ApplicantsError(f"could not reach {url}: {exc}") from exc
    data = validate(parse_html(html))
    data.update(source_url=url, source_label=SOURCE_LABEL)
    return data


def load_file(path: Path = SNAPSHOT_FILE) -> dict | None:
    """Read and validate a stored copy. Returns None when missing or invalid."""
    try:
        return validate(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError, ApplicantsError):
        return None


def load_bytes(blob: bytes) -> dict | None:
    try:
        return validate(json.loads(blob))
    except (ValueError, ApplicantsError):
        return None


def save_snapshot(data: dict, path: Path = SNAPSHOT_FILE) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    keep = {k: data[k] for k in ("as_of", "totals", "rows", "no_data", "source_url", "source_label") if k in data}
    path.write_text(json.dumps(keep, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def newest(candidates: list[tuple[str, dict | None]]) -> tuple[str, dict] | None:
    """Pick the candidate with the latest `as_of`; on a tie the earlier entry wins (list the live one first)."""
    best: tuple[str, dict] | None = None
    for label, data in candidates:
        if data is None:
            continue
        if best is None or datetime.fromisoformat(data["as_of"]) > datetime.fromisoformat(best[1]["as_of"]):
            best = (label, data)
    return best


def find_national_event_id(events: list[dict]) -> str | None:
    """The applicant recap covers the national CPNS selection ("Seleksi CASN Nasional ...")."""
    for e in events:
        name = str(e.get("nama_event", "")).lower()
        if "nasional" in name and e.get("event_id"):
            return e["event_id"]
    return None


def to_output(data: dict, event_id: str | None) -> dict:
    """The payload the UI reads: agency names are mapped onto the names used in the SSCASN data."""
    rows = []
    for r in data["rows"]:
        name = ALIASES.get(_norm(r["instansi"]), r["instansi"])
        rows.append({"instansi": name, "applicants": r["applicants"], "submit": r["submit"]})
    return {
        "event_id": event_id,
        "as_of": data["as_of"],
        "totals": data["totals"],
        "rows": rows,
        "source_url": data.get("source_url", SOURCE_URL),
        "source_label": data.get("source_label", SOURCE_LABEL),
    }
