# CASNKit

An unofficial, easier-to-read viewer for the official SSCASN formation list
(<https://sscasn.bkn.go.id/daftar-formasi/>), with a personal shortlist of formations you want to apply for.

## Run

Double-click `start.bat`, or:

```
py server.py            # opens http://localhost:8787/
py server.py --port 9000 --no-browser
```

Requires Python 3.9+; standard library only, nothing to install.

## Features

- Home (`/`): the first page you see. A search box that opens the formation list, the key figures of the selected event
  (formations, openings, agencies, submitted applications), a card per view with live counts, the current selection
  stage, your top three shortlisted formations, and where the data comes from. The CASNKit logo and name in the top bar
  lead back here.
- All recruitment events from the official page (e.g. *Seleksi CASN Nasional 2026*), switchable from the top bar.
- Filters: free-text search, major (with autocomplete over every major in the data), education level, agency,
  location, formation type, your age (checks the min/max age limit), minimum income, STR requirement.
- Sorting by openings, income, position name or agency; paginated list of readable cards.
- Detail panel: location hierarchy, all accepted majors (matching ones highlighted), job description and the full
  list of required documents (including the STR and disability documents the official page adds).
- Shortlist: mark formations with ☆, reorder by priority, add notes, export to XLSX, backup/import JSON.
- Compare (`/compare`): tick **Compare** on a formation card, a shortlist row or in the detail panel (up to 5; a tray at the
  bottom collects the picks) and see them side by side: openings, income, location, education, age, STR, accepted majors
  (the ones every formation accepts are highlighted), agency competition, SKB weights, job description and required
  documents. The best openings / income / competition are flagged, "Differences only" hides identical rows, and the table
  scrolls sideways with the attribute names and formation headers kept in view. The picks are kept in the browser per event.
  **Copy link** gives a shareable comparison (`/compare?event=<event>&ids=a,b,c`). Whoever opens it sees exactly that comparison
  and can save it as their own; their own picks are never overwritten by a link.
- Statistics tab: totals, top positions and majors, per-agency table and income extremes, all computed from the loaded
  formations and following the active filters. For the national selection it also shows applicants / submissions per
  agency (with a total row that follows the filters) and a rough competition ratio (submitted ÷ the agency's total openings), and adds a small badge to shortlisted
  formations.
- Agencies (`/agencies`): one card per agency with openings, competition and SKB summary, and a profile page per
  agency (`/agencies/<name>`) with applicants, SKB format, top positions with income, top majors, formation types and
  the largest formations; every list links back into the filtered formation list.
- SKB & schedule (`/skb`): how the SKB works, the selection timeline with the current stage highlighted, and the SKB
  components and weights of every agency (searchable, filterable). The formation details show the SKB group that
  applies to that position.
- Each view has its own URL (`/`, `/formations`, `/agencies`, `/skb`, `/statistics`, `/shortlist`, `/compare`), so the browser Back button and shared links work
  (old `#/...` links are redirected). Every formation has its own link too: opening one in the Formations tab puts
  `/formations/<event>/<id>` in the address bar, and **Copy link** in the detail panel copies it. A link to a formation that BKN has
  since removed falls back to the plain list with a notice.
  The detail panel is per tab: the Formations tab and the Shortlist tab each keep their
  own open formation, and the ✕ (or Esc) closes it. On phones the views sit in a bottom
  navigation bar.
- Bilingual UI: switch between Bahasa Indonesia (default) and English from the top bar (also applies to XLSX export).

## Data and storage

- `server.py` fetches `https://api-rekrutmen.bkn.go.id/portal/api/event` and `.../spf/<event_id>`, the same public
  endpoints the official page uses, and caches the raw responses in `data/cache/`. Use **Refresh data** in the UI to
  download the latest version. If BKN is unreachable, the last cached copy is served.
- The shortlist is saved to `data/marks.json` (plus a copy in the browser's localStorage). Each mark keeps a snapshot
  of the formation, so it stays readable even if BKN later removes or changes the formation.

## Applicant counts (statistics tab)

BKN publishes "chose a formation" / "submitted" numbers per agency only as occasional infographics, and there is no
API. CASNKit reads the table that <https://formasi-cpns.web.id/summary-cpns-2026> retypes from them (`applicants.py`),
at most once per build or once per 6 hours locally, with an identifying User-Agent. The numbers are credited in the UI.

Nothing wrong can be published: the headers must match, the rows must add up to the totals printed on the page, and
data older than what we already have is ignored. If the page is down, blocked or changed, the newest valid copy among
the live page, `snapshots/applicants.json` (commit it to keep a fallback) and the currently published site is used; if
there is none, the applicant columns are simply left out. A local run that finds newer numbers updates the snapshot
file: commit it.

## SKB format and schedule

Agencies publish their SKB components only inside PDF announcements. <https://formasi-cpns.web.id/skb-cpns-2026>
reads those PDFs and lists the result; CASNKit parses that page (`skb.py`) the same careful way as the applicant counts:
every group's weights must add up to 100%, the schedule must parse into real dates, and an older copy never replaces a
newer one. The fallback chain is the live page, `snapshots/skb.json` (commit it) and the published site; without any
valid copy the SKB parts are simply left out.

Some agencies split their SKB by position group ("Polisi Kehutanan Ahli Pertama", "Jabatan selain guru", ...). Which
group a formation belongs to is decided by `web/skb-rules.js`. If the source renames or adds a group that the rules do
not recognise, that agency's formations show all of its groups instead of a guess: update the rules when that happens.

## Deploy to GitHub Pages (free, no database)

The site can be published as a fully static site. `build_static.py` fetches the BKN data and writes `dist/` (UI +
gzipped data snapshot); `.github/workflows/deploy.yml` runs it daily and publishes the result.

1. Push this repo to GitHub (it must be **public** for free Pages).
2. Repo **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Run the workflow once from the **Actions** tab (*Build and deploy to GitHub Pages → Run workflow*). After that it
   runs once a day at a random time between ~00:05 and ~03:50 WIB (it waits a random 0-3h45m after the 00:05 trigger) and on every push to `main`.

In the static build there is no backend: the shortlist lives only in the visitor's browser (localStorage, per device),
XLSX is generated in the browser, and the "Refresh data" button is hidden (data = last daily build). Use **Backup /
Import** to move a shortlist between devices or to keep a copy. GitHub disables scheduled workflows after 60 days
without repository activity; re-enable it from the Actions tab if that happens.

### If BKN blocks GitHub's servers

- The workflow already falls back to the data of the site that is live (`SITE_URL`), so a blocked run keeps the
  site up with the previous snapshot instead of failing; the run log shows a warning ("showing the previous snapshot").
  Data then stops refreshing until the block is solved.
- Real fix: build on your own machine. Run `publish.bat` (or `py publish_local.py`); it builds `dist/` and
  force-pushes it as one commit to the `gh-pages` branch of `origin`. Then set **Settings → Pages → Source: Deploy
  from a branch → gh-pages / (root)** and disable the workflow (Actions tab). Re-run `publish.bat` whenever you want
  fresh data, or schedule it with Windows Task Scheduler.

The site uses real paths, which GitHub Pages cannot route on its own: the build also writes `404.html` (a copy of the app),
so a direct visit or refresh on `/agencies/<name>` still loads it. The app finds its own base path (`/` or `/<repo>/`) at
startup. Do not name a repo after a route (`agencies`, `skb`, `statistics`, `shortlist`).

`web/robots.txt` disallows all crawlers and `index.html` carries `noindex, nofollow`. Both are requests that well-behaved
crawlers honour, not access control, and robots.txt only counts when it is served from the host root (a custom domain or
an `<owner>.github.io` repo; on `<owner>.github.io/<repo>/` only the meta tag applies).

To test the static build locally: `py build_static.py` then `py -m http.server -d dist 8000`.

This is an unofficial tool. Always confirm details on the official SSCASN site before applying.
