#!/usr/bin/env python3
"""Generate the homepage card images.

Reads the `thumb:` front-matter field of every file in _publications/ (the
full-size card + social image, living in the publication's own images/<slug>/
folder — either one of its figures or a purpose-made cover.webp), and writes
downsized copies to images/@cards/, named after the publication slug (the .md
filename), never upscaled:

    <slug>.webp        MAX_WIDTH (800) — the src, the phone copy, what image_size reads
    <slug>-520.webp    a retina desktop or tablet (a card is drawn 251 CSS px wide)
    <slug>-400.webp    a 1x desktop

home.html offers them as one srcset, so the browser takes the smallest that is sharp
on the reader's screen. A rung is written only when the source is wider than it.

images/@cards/ is therefore wholly generated — safe to delete and rebuild — and is
the only image set the homepage loads. The full-size original stays with its
publication and is what og:image points at.

Requires Pillow (in pyproject.toml). Run from the repo root:

    uv run scripts/generate-thumbnails.py
"""

import sys
from concurrent.futures import ThreadPoolExecutor

import yaml
from PIL import Image

from publications import ROOT, read_publications

MAX_WIDTH = 800
# The smaller copies, which home.html lists from the same setting.
RUNGS = yaml.safe_load((ROOT / "_config.yml").read_text(encoding="utf-8"))["card_rungs"]
QUALITY = 70

SOURCE = ROOT / "images"
DEST = ROOT / "images" / "@cards"


def write_copies(slug, src):
    """Write one publication's card images; return the KB of each, keyed by width."""
    # A thumb that got smaller must not leave a stale rung behind.
    for w in RUNGS:
        (DEST / f"{slug}-{w}.webp").unlink(missing_ok=True)
    out_kb = {}
    # Always re-encode: sources are saved at high quality, so even
    # already-small images shrink a lot at thumbnail quality.
    with Image.open(src) as im:
        for w, suffix in [(MAX_WIDTH, "")] + [(w, f"-{w}") for w in RUNGS]:
            if suffix and im.width <= w:
                continue
            dst = DEST / f"{slug}{suffix}.webp"
            out = im
            if im.width > w:
                out = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
            out.save(dst, "WEBP", quality=QUALITY, method=6)
            out_kb[w] = dst.stat().st_size / 1024
    return out_kb


def main():
    failures = 0
    jobs = []
    for slug, front, _ in read_publications():
        rel = front.get("thumb")
        if not rel:
            print(f"warning: no thumb in {slug}.md", file=sys.stderr)
            continue
        if not (SOURCE / rel).is_file():
            print(f"error: missing {SOURCE / rel}", file=sys.stderr)
            failures += 1
            continue
        jobs.append((slug, rel))

    DEST.mkdir(parents=True, exist_ok=True)
    total_in = 0
    total_out = {w: 0 for w in (MAX_WIDTH, *RUNGS)}
    # Threads are enough: Pillow releases the GIL while it encodes.
    with ThreadPoolExecutor() as pool:
        written = pool.map(lambda job: write_copies(job[0], SOURCE / job[1]), jobs)
        for (_, rel), out_kb in zip(jobs, written):
            in_kb = (SOURCE / rel).stat().st_size / 1024
            total_in += in_kb
            for w, kb in out_kb.items():
                total_out[w] += kb
            print(f"{rel}: {in_kb:.0f} KB -> {' / '.join(f'{kb:.0f}' for kb in out_kb.values())} KB")
    widths = ", ".join(f"{w}px {kb:.0f} KB" for w, kb in total_out.items())
    print(f"\ntotal: {total_in:.0f} KB -> {widths}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
