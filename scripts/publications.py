"""The _publications/ folder as the scripts read it: slug, front matter, body.

Imported by its siblings, never run. Only the standard library and PyYAML, because
deploy.yml installs nothing else before audit-scholar.py. (link-context.py keeps its own
reader: links.yml runs it with no packages at all, and it needs line numbers.)
"""
from pathlib import Path
import re

import yaml

ROOT = Path(__file__).resolve().parent.parent
PUBS_DIR = ROOT / "_publications"


def read_publications():
    """Yield (slug, front matter, raw body) for every publication, in slug order.

    A file without front matter is skipped, as Jekyll itself does not treat it as a document.
    """
    for path in sorted(PUBS_DIR.glob("*.md")):
        parts = path.read_text(encoding="utf-8").split("---", 2)
        if parts[0] == "" and len(parts) == 3:
            yield path.stem, yaml.safe_load(parts[1]) or {}, parts[2]


def doi_id(url):
    """The bare DOI in a doi.org URL, or None: the `doi` field may hold a handle instead."""
    match = re.fullmatch(r"https?://(?:dx\.)?doi\.org/(10\..+)", str(url or ""))
    return match[1] if match else None
