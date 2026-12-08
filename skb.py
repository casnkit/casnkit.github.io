"""SKB (Seleksi Kompetensi Bidang) form and weights per agency, plus the selection schedule, for CPNS 2026.

The agencies publish their SKB components only inside PDF announcements. formasi-cpns.web.id reads those PDFs
and lists the result on one HTML page; that page is our source. There is no API, so the page is parsed
defensively, the same way as applicants.py:

  * every agency card must have a name, an id and a status line ("Dibaca dari dokumen" or "Belum tersedia");
  * the weighted components of every group must add up to 100%, otherwise the data is rejected;
  * the schedule must parse into real dates;
  * a scrape that is older than what we already have is ignored (`as_of` = the newest "dicek" date on the page).

Which SKB group applies to which formation (e.g. "Polisi Kehutanan Ahli Pertama" vs. "Jabatan di luar bidang
kehutanan") is decided in the browser (web/skb-rules.js), because only the browser has the formation rows.

Standard library only.
"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from datetime import date
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SNAPSHOT_FILE = ROOT / "snapshots" / "skb.json"

SOURCE_URL = "https://formasi-cpns.web.id/skb-cpns-2026"
SOURCE_LABEL = "formasi-cpns.web.id (dibaca dari pengumuman instansi)"
USER_AGENT = "CASNKit/1.0 (unofficial viewer; one request per day)"

MIN_AGENCIES = 15
MIN_SCHEDULE = 5

_MONTHS = {
    "januari": 1, "februari": 2, "maret": 3, "april": 4, "mei": 5, "juni": 6, "juli": 7,
    "agustus": 8, "september": 9, "oktober": 10, "november": 11, "desember": 12,
}

# Names that differ between the source page and the SSCASN data (key: normalized source name).
ALIASES = {
    "mahkamahagung": "Mahkamah Agung RI",
    "kejaksaanagung": "Kejaksaan Republik Indonesia",
    "kepolisiannegararepublikindonesia": "Kepolisian Negara",
    "kementeriankependudukandanpembangunankeluarga": (
        "Kementerian Kependudukan Dan Pembangunan Keluarga/Badan Kependudukan Dan Keluarga Berencana Nasional"
    ),
}


class SkbError(Exception):
    """The source page could not be fetched, parsed or validated."""


def _norm(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", str(name).lower())


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


# ------------------------------------------------------------------------------------------------ tiny DOM

class _Node:
    __slots__ = ("tag", "attrs", "children", "parent")

    def __init__(self, tag: str, attrs: dict, parent: "_Node | None") -> None:
        self.tag, self.attrs, self.parent = tag, attrs, parent
        self.children: list = []  # _Node or str

    def cls(self) -> str:
        return self.attrs.get("class") or ""

    def text(self) -> str:
        return _clean("".join(c if isinstance(c, str) else c.text() for c in self.children))

    def own_text(self) -> str:
        """Text without the text of nested <strong> elements (e.g. drop the "(menggugurkan)" marker)."""
        return _clean("".join(c if isinstance(c, str) else ("" if c.tag == "strong" else c.own_text())
                              for c in self.children))

    def iter(self, tag: str | None = None):
        for c in self.children:
            if isinstance(c, _Node):
                if tag is None or c.tag == tag:
                    yield c
                yield from c.iter(tag)

    def kids(self, tag: str | None = None) -> list["_Node"]:
        return [c for c in self.children if isinstance(c, _Node) and (tag is None or c.tag == tag)]


_VOID = {"img", "br", "hr", "meta", "link", "input", "source", "wbr", "area", "col", "embed", "path", "circle", "rect"}


class _TreeBuilder(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = _Node("root", {}, None)
        self.cur = self.root

    def handle_starttag(self, tag, attrs):
        node = _Node(tag, dict(attrs), self.cur)
        self.cur.children.append(node)
        if tag not in _VOID:
            self.cur = node

    def handle_startendtag(self, tag, attrs):
        self.cur.children.append(_Node(tag, dict(attrs), self.cur))

    def handle_endtag(self, tag):
        node = self.cur
        while node is not self.root and node.tag != tag:  # tolerate unclosed tags
            node = node.parent
        if node is not self.root:
            self.cur = node.parent

    def handle_data(self, data):
        self.cur.children.append(data)


# ------------------------------------------------------------------------------------------------ parsing

def _parse_range(text: str) -> tuple[str, str]:
    """'25 November – 9 Desember 2026' / '5 – 8 Januari 2027' / '18 Maret 2027' -> ISO start, end."""
    t = _clean(text).lower().replace("—", "–").replace(" - ", " – ")
    m = re.fullmatch(r"(\d{1,2})(?:\s+([a-z]+))?(?:\s+(\d{4}))?\s*–\s*(\d{1,2})\s+([a-z]+)\s+(\d{4})", t)
    if m:
        d1, m1, y1, d2, m2, y2 = m.groups()
        if m2 not in _MONTHS or (m1 and m1 not in _MONTHS):
            raise SkbError(f"unknown month in schedule: {text!r}")
        end = date(int(y2), _MONTHS[m2], int(d2))
        month1 = _MONTHS[m1] if m1 else end.month
        year1 = int(y1) if y1 else (end.year - 1 if month1 > end.month else end.year)
        start = date(year1, month1, int(d1))
    else:
        m = re.fullmatch(r"(\d{1,2})\s+([a-z]+)\s+(\d{4})", t)
        if not m or m.group(2) not in _MONTHS:
            raise SkbError(f"could not read schedule dates: {text!r}")
        start = end = date(int(m.group(3)), _MONTHS[m.group(2)], int(m.group(1)))
    if end < start:
        raise SkbError(f"schedule range ends before it starts: {text!r}")
    return start.isoformat(), end.isoformat()


def _abs(href: str) -> str:
    return urllib.parse.urljoin(SOURCE_URL, href) if href else ""


def _parse_group(div: _Node) -> dict:
    group: dict = {"label": "", "components": [], "gates": [], "note": "", "status": "", "doc_no": "",
                   "doc_url": "", "checked": ""}
    for p in div.iter("p"):
        c, txt = p.cls(), p.text()
        if "font-semibold" in c and "mb-2" in c:
            group["label"] = txt
        elif "leading-relaxed" in c:
            group["note"] = (group["note"] + " " + txt).strip()
        elif "text-ink-500" in c and ("dicek" in txt or "Belum tersedia" in txt or "Dibaca" in txt):
            group["status"] = "verified" if "Dibaca dari dokumen" in txt else (
                "unavailable" if "Belum tersedia" in txt else "other")
            m = re.search(r"No\.\s*(.+?)\s*·", txt)
            group["doc_no"] = m.group(1) if m else ""
            m = re.search(r"dicek\s+(\d{4}-\d{2}-\d{2})", txt)
            group["checked"] = m.group(1) if m else ""
            a = next(p.iter("a"), None)
            group["doc_url"] = _abs(a.attrs.get("href", "")) if a is not None else ""
        elif "text-sm" in c and ":" in txt:
            # "Tes kesehatan: tanpa bobot, menggugurkan" -> a pass/fail gate without weight
            name, _, rest = txt.partition(":")
            group["gates"].append({"name": name.strip(), "detail": rest.strip(),
                                   "eliminating": "menggugurkan" in rest.lower()})
    for li in div.iter("li"):
        strongs = list(li.iter("strong"))
        weight = next((s.text() for s in reversed(strongs) if re.fullmatch(r"\d{1,3}%", s.text())), None)
        name_span = next((s for s in li.iter("span") if "flex-1" in s.cls()), None)
        if weight is None or name_span is None:
            continue
        group["components"].append({
            "name": name_span.own_text(),
            "weight": int(weight[:-1]),
            "eliminating": "menggugurkan" in name_span.text().lower(),
        })
    return group


def parse_html(html: str) -> dict:
    """Parse the source page into {as_of, schedule, schedule_note, rules_doc_url, agencies}. Raises SkbError."""
    b = _TreeBuilder()
    b.feed(html)
    root = b.root

    schedule, schedule_note = [], ""
    head = next((h for h in root.iter("h2") if h.text().lower() == "jadwal seleksi"), None)
    if head is None:
        raise SkbError("schedule heading 'Jadwal seleksi' not found (the page layout changed?)")
    box = head.parent
    for row in box.iter("div"):
        dt, dd = row.kids("dt"), row.kids("dd")
        if dt and dd:
            start, end = _parse_range(dd[0].text())
            schedule.append({"label": dt[0].text(), "start": start, "end": end})
    note = [p.text() for p in box.kids("p")]
    schedule_note = note[-1] if note else ""

    rules_doc_url = ""
    for a in root.iter("a"):
        if "kepmenpanrb" in a.attrs.get("href", "").lower():
            rules_doc_url = _abs(a.attrs["href"])
            break

    agencies = []
    for sec in root.iter("section"):
        sid = sec.attrs.get("id", "")
        h3 = next(sec.iter("h3"), None)
        if not sid or h3 is None or "card" not in sec.cls():
            continue
        grid = next((d for d in sec.kids("div") if "grid" in d.cls()), None)
        if grid is None:
            raise SkbError(f"agency {sid!r} has no group container")
        groups = [_parse_group(d) for d in grid.kids("div")]
        agencies.append({"slug": sid, "name": h3.text(), "groups": groups})

    checked = [g["checked"] for a in agencies for g in a["groups"] if g["checked"]]
    if not checked:
        raise SkbError("no 'dicek <date>' stamps found")
    return {"as_of": max(checked), "schedule": schedule, "schedule_note": schedule_note,
            "rules_doc_url": rules_doc_url, "agencies": agencies}


def validate(data: dict) -> dict:
    """Raise SkbError unless the data is internally consistent. Returns the data for chaining."""
    try:
        date.fromisoformat(data["as_of"])
        agencies, schedule = data["agencies"], data["schedule"]
    except (KeyError, TypeError, ValueError) as exc:
        raise SkbError(f"malformed SKB data: {exc!r}") from exc
    if len(agencies) < MIN_AGENCIES:
        raise SkbError(f"only {len(agencies)} agencies on the page (expected at least {MIN_AGENCIES})")
    if len(schedule) < MIN_SCHEDULE:
        raise SkbError(f"only {len(schedule)} schedule rows (expected at least {MIN_SCHEDULE})")
    for s in schedule:
        if not s.get("label") or date.fromisoformat(s["end"]) < date.fromisoformat(s["start"]):
            raise SkbError(f"bad schedule row: {s!r}")
    seen = set()
    for a in agencies:
        if not a.get("name") or not a.get("slug") or a["slug"] in seen:
            raise SkbError(f"empty or duplicate agency: {a.get('slug')!r} {a.get('name')!r}")
        seen.add(a["slug"])
        if not a.get("groups"):
            raise SkbError(f"agency {a['name']!r} has no SKB groups")
        for g in a["groups"]:
            if g.get("status") not in ("verified", "unavailable", "other"):
                raise SkbError(f"agency {a['name']!r}: a group has no status line")
            if g["components"]:
                total = sum(c["weight"] for c in g["components"])
                if abs(total - 100) > 1:
                    raise SkbError(f"agency {a['name']!r} group {g.get('label')!r}: weights add up to {total}%")
            elif g["status"] == "verified":
                raise SkbError(f"agency {a['name']!r}: verified group without components")
    if sum(1 for a in agencies for g in a["groups"] if g["components"]) < MIN_AGENCIES:
        raise SkbError("too few agencies with SKB components (parse failure?)")
    return data


def fetch_live(timeout: int = 30, url: str = SOURCE_URL) -> dict:
    """Download and validate the live page. One request, no retries (it is someone else's small site)."""
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "text/html"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            html = resp.read().decode("utf-8", "replace")
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise SkbError(f"could not reach {url}: {exc}") from exc
    data = validate(parse_html(html))
    data.update(source_url=url, source_label=SOURCE_LABEL)
    return data


def load_file(path: Path = SNAPSHOT_FILE) -> dict | None:
    """Read and validate a stored copy. Returns None when missing or invalid."""
    try:
        return validate(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError, KeyError, TypeError, SkbError):
        return None


def load_bytes(blob: bytes) -> dict | None:
    try:
        return validate(json.loads(blob))
    except (ValueError, KeyError, TypeError, SkbError):
        return None


def save_snapshot(data: dict, path: Path = SNAPSHOT_FILE) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    keep = {k: data[k] for k in ("as_of", "schedule", "schedule_note", "rules_doc_url", "agencies",
                                 "source_url", "source_label") if k in data}
    path.write_text(json.dumps(keep, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def newest(candidates: list[tuple[str, dict | None]]) -> tuple[str, dict] | None:
    """Pick the candidate with the latest `as_of`; on a tie the earlier entry wins (list the live one first)."""
    best: tuple[str, dict] | None = None
    for label, data in candidates:
        if data is None:
            continue
        if best is None or date.fromisoformat(data["as_of"]) > date.fromisoformat(best[1]["as_of"]):
            best = (label, data)
    return best


def to_output(data: dict) -> dict:
    """The payload the UI reads: each agency also carries the agency name used in the SSCASN data."""
    agencies = [{**a, "instansi": ALIASES.get(_norm(a["name"]), a["name"])} for a in data["agencies"]]
    return {
        "as_of": data["as_of"],
        "schedule": data["schedule"],
        "schedule_note": data.get("schedule_note", ""),
        "rules_doc_url": data.get("rules_doc_url", ""),
        "agencies": agencies,
        "source_url": data.get("source_url", SOURCE_URL),
        "source_label": data.get("source_label", SOURCE_LABEL),
    }
