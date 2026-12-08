"""Build the static site on THIS machine and publish it to the `gh-pages` branch of your GitHub repo.

Use this when GitHub Actions cannot fetch the BKN data (BKN blocking the CI's IP range): your own connection can.
In the repo settings choose Pages -> Source: "Deploy from a branch" -> gh-pages / (root).

The branch is force-pushed as a single commit every time, so the repository does not grow with each update.

Run: python publish_local.py [--remote <git url>] [--skip-build]
"""

from __future__ import annotations

import argparse
import os
import shutil
import stat
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BRANCH = "gh-pages"


def git(*args: str, cwd: Path, capture: bool = False) -> str:
    res = subprocess.run(["git", *args], cwd=cwd, text=True, capture_output=capture)
    if res.returncode != 0:
        detail = (res.stderr or res.stdout or "").strip() if capture else ""
        sys.exit(f"error: git {' '.join(args)} failed{': ' + detail if detail else ''}")
    return (res.stdout or "").strip() if capture else ""


def _force_remove(func, path, _exc) -> None:  # git object files are read-only on Windows
    os.chmod(path, stat.S_IWRITE)
    func(path)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--remote", help="git URL to push to (default: this repo's `origin`)")
    parser.add_argument("--skip-build", action="store_true", help="publish the existing dist/ without refetching")
    args = parser.parse_args()
    dist = ROOT / "dist"

    remote = args.remote
    if not remote:
        res = subprocess.run(["git", "remote", "get-url", "origin"], cwd=ROOT, text=True, capture_output=True)
        remote = res.stdout.strip()
        if res.returncode != 0 or not remote:
            sys.exit("error: no `origin` remote found; pass --remote <git url>")

    if not args.skip_build:
        import build_static

        sys.argv = ["build_static.py", "--out", "dist"]
        if build_static.main() != 0:
            sys.exit("error: build failed, nothing published")
    if not (dist / "index.html").is_file() or not (dist / "api" / "events.json").is_file():
        sys.exit("error: dist/ is missing or incomplete; run without --skip-build")

    if (dist / ".git").exists():
        shutil.rmtree(dist / ".git", onerror=_force_remove)
    try:
        git("init", "-q", "-b", BRANCH, cwd=dist)
        git("add", "-A", cwd=dist)
        git("commit", "-q", "-m", f"Publish snapshot {time.strftime('%Y-%m-%d %H:%M:%S %z')}", cwd=dist)
        git("push", "--force", remote, f"{BRANCH}:{BRANCH}", cwd=dist)
    finally:
        if (dist / ".git").exists():
            shutil.rmtree(dist / ".git", onerror=_force_remove)
    print(f"Published to {remote} ({BRANCH}). GitHub Pages updates within a minute or two.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
