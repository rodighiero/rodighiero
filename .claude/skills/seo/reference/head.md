# The head tags

Each `<head>` combines `_includes/site-head.html` (verbatim on both pages) with the
page-specific block in `_layouts/home.html` or `_layouts/publication.html`. Both layouts
use `_includes/site-image.html` for the social image tags, passing its path and alt text.

## Shared — `_includes/site-head.html`

Everything here is page-invariant, which is the admission test: a tag whose value depends on
the page does not belong in this file.

`viewport`, `robots`, two `theme-color`s (light/dark), the RSS
`<link rel=alternate>`, `og:site_name`, `twitter:card`, the two Dublin Core schema links, and
the icon/manifest set. `<meta name="author">` is *not* here: it names the page's creators, so
each layout writes its own (Dario on the homepage, the creators list on a publication). It opens by including `_includes/site-scheme.html`:
`<meta name="color-scheme">` and, directly after it, the inline script that writes a stored
`colorScheme` override into that meta before the first paint. The meta is the scheme's one
piece of state — `light dark` follows the system, `light` or `dark` is an override — and
`styles-base.css` maps it back onto the `color-scheme` property with `:root:has(…)`, since
the meta alone is a hint the stylesheet's own declaration outranks. The pair lives in its own
file because `404.html` includes it directly and takes nothing else from here.

The two `theme-color`s are keyed to `prefers-color-scheme`, so they follow the system only.
While an override stands, `_includes/scripts-site.js` (the mode toggle) rewrites both to the
page's computed `body` background, so the browser toolbar matches the page rather than the
system; the colour is read, not restated, so it cannot drift from `--bg`. Toggling back to
the system's own scheme removes the override instead of storing it, and restores both metas
to the values written here.

`robots` is `index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1`.
Indexing was never blocked; the three `max-*` directives only lift the caps on how a result
may *render* in Search and Discover.

## The two derived strings on a publication page

Computed at the top of the head, before anything uses them:

| Assign | What it is |
|---|---|
| `_abstract` | `content \| split: '<!--more-->' \| first \| strip_html \| …` — the abstract whole, no budget |
| `_excerpt` | `_abstract \| snippet` — cut to the 160-character search-snippet budget, on a sentence end or a whole word plus `…` (see the `plugins` skill) |

`_excerpt` feeds `description`, `og:description`, `twitter:description`, `DC.description`
and JSON-LD `description`. `_abstract` feeds JSON-LD `abstract` only.

Two ordering rules are load-bearing. **Split on `<!--more-->` before `strip_html`** — an HTML
comment is a tag, so stripping first takes the marker with it and the abstract becomes the
whole article. And **`decode_numeric_entities` before `escape_once`** — `escape_once`'s
exemption regexp covers named and decimal entities but not hex, so a `&#x2019;` would
double-escape into a visible `&amp;#x2019;` in a social card. No source currently contains
one; it is a guard against an invisible failure, not a live transformation.

## `<title>`

The bare publication title, no names. Authorship is already declared three times over —
`citation_author`, the JSON-LD `author` with Dario's ORCID `@id`, the visible byline — and
Google takes the site name from the homepage's `WebSite` node, so a credit here only spent the
~60-character display budget, usually truncated off the end anyway. A fixed
`— Dario Rodighiero` suffix was rejected too: on papers he did not lead it reads as sole
authorship.

## Language and translation sets

`lang` (defaulting to `en`) drives, on one page: `<html lang>`, `og:locale`,
`citation_language`, `DC.language`, JSON-LD `inLanguage`, and the homepage's language search
term. Five of those are the bare code. `og:locale` and the search term are the exceptions —
lookups in `_data/languages.yml` (`it: { locale: it_IT, search: "italian italiano" }`), which is
also the list `publication_validator.rb` refuses an unknown `lang` against, since those are the
declarations an unlisted code would get silently wrong. Adding a language is a line in that
file and nothing else.

Across pages, `translation_of` is resolved once per build by `publication_relations.rb` (the
**`plugins`** skill), which attaches two lists the head reads:

| Field | What it holds |
|---|---|
| `page.translation_set` | the original first, then every translation — **this page included**; empty without translations |
| `page.translated_by` | works translated directly from this publication → JSON-LD `workTranslation` |

`hreflang` covers the whole set, which always contains the page itself — that supplies the
required self-reference for free. `x-default` goes on entry 0, the original, which on a
translation is also its `translationOfWork`. `og:locale:alternate` is the set minus this page.
Because the set is computed rather than paired, any number of language versions works, not
just two.

## Google Scholar — the HighWire tags

`citation_title`, one `citation_author` per name, `citation_publication_date`,
`citation_volume`, `citation_issue`, `citation_firstpage`/`citation_lastpage`,
`citation_publisher`, `citation_issn`, `citation_isbn`, `citation_doi`,
`citation_abstract` (the full abstract, also used by Zotero),
`citation_abstract_html_url`, `citation_fulltext_html_url` (when the body has a
`<!--more-->`, i.e. carries the full text beyond the abstract, unless the entry sets
`fulltext: false`), `citation_language`.

`citation_doi`, the DOI `DC.identifier` and the JSON-LD `sameAs` are emitted on every
page with a `doi`, translations included. A translation whose `doi` equals its source's
(one bilingual article, one DOI, as Progetto Grafico publishes) declares it too: the DOI
names one bilingual item and both language pages are that item, so Scholar grouping them as
versions is the accurate reading (Dario's call, 2026-11-05). Until then the translation
left all three to its source; that suppression was removed, not lost.

The venue tag is **not fixed**: `publication_types.yml` says which one this type uses
(`citation_journal_title`, `citation_conference_title`, `citation_book_title`), and a type
with no `citation_venue` emits none.

**The page-range expansion.** Scholar reads first/last page as literal numbers, so a
Chicago-condensed `pages: "301–9"` would claim a nine-page-long article ending at page 9. The
`page_range` filter (`publication_decoder.rb`) splits on any dash — en, em or hyphen — and,
when the last part is shorter than the first, borrows the missing leading digits: `309`. The visible
citation keeps `301–9`; only the meta tag is expanded.

**Creators.** `citation_author` and `DC.creator` read only `author`: Scholar explicitly
requires actual authors, so editors never stand in. Each editor gets `citation_editor`
(supported by Zotero) and `DC.contributor`; JSON-LD uses its real `editor` property.
An editor-only book therefore has no declared author, and the Scholar audit reports that
limitation without failing the build. `<meta name="author">`, the general page-creator tag,
still uses `author` or, if absent, `editor`. `article:author` names only actual authors.

## Zotero import

Zotero's Embedded Metadata translator reads the same tags, and **resolves the item type from
the HighWire venue tag first**:

| Tag present | Zotero item type |
|---|---|
| `citation_journal_title` | journalArticle |
| `citation_conference_title` | conferencePaper |
| `citation_book_title` | bookSection |
| none | falls back to `DC.type` |

That fallback is why the `dc` values in `publication_types.yml` are chosen for what Zotero
maps **firmly** rather than for DCMI precision: `map` → map, where the broader `image` leaves
Zotero guessing at artwork. `book` and `interview` already match Zotero item types by name.

One imprecision is left in place knowingly: a `magazine` piece carries
`citation_journal_title`, so Scholar and readers get the venue — which pins it to
journalArticle rather than magazineArticle. The venue is worth more than the type here.

## Dublin Core

`DC.title`, one `DC.creator` per author, `DC.description`, `DC.source` (the venue), `DC.date`,
`DC.type` (from the taxonomy, falling back to `text`), `DC.format`, `DC.language`,
`DC.identifier` (the URL, plus the DOI as a second one when present and claimed — see above), `DC.publisher`, and
`DCTERMS.isPartOf` pointing at the site.

`citation_publisher`, `DC.publisher` and the JSON-LD `publisher` share one value,
`_publisher`, from the `press` filter `publication-cite.html` also uses: for a type with no `container`
(book, map, interview) `venue` *is* the press, so it is the fallback; for a contained type
only a real `publisher` field counts. With neither, all three are omitted. There is no
fallback to the site owner: Zotero takes `DC.publisher` as a book's press, so “Dario
Rodighiero” imported as the publisher of a Métis Presses book.

## Dates

| Tag | Source |
|---|---|
| `article:modified_time` | `commit_date` — the file's last commit, as a full ISO 8601 timestamp |
| `citation_publication_date`, `DC.date`, JSON-LD `datePublished` | `year`, bare; omitted when `Forthcoming` |

**No `article:published_time` or `citation_cover_date`.** The front matter knows only the year,
and both used to emit `YYYY-01-01` — an invented 1 January that Google can print in a
snippet as the publication date. Don't reintroduce them without a real month and day.

Anything derived from `year` is skipped for `Forthcoming`, since `Forthcoming-01-01` is not a
date. `commit_date`'s own no-git fallback accepts only a four-digit year and otherwise falls
through to now.

`commit_date` is a **timestamp**, not a date: Search Console flags a bare `YYYY-MM-DD` on the
homepage's `ProfilePage` as "Invalid datetime value for dateModified". See the `plugins` skill
(`system_commit_date.rb`) before shortening it.

## The homepage's own tags

Title and description are two literal `assign`s at the very top of `home.html` — the only
page whose description is written by hand rather than derived. It also carries
three `<link rel="me">` (GitHub, LinkedIn, ORCID), `<link rel="image_src">`, and
`DCTERMS.modified` from `site.data.commit_date` — the
same repo-wide date the sitemap declares for this page, not the build clock, so a deploy that
changes nothing a reader sees does not claim the page changed.

Its `og:image` is always the portrait. The `_portrait` assign also supplies the homepage's
JSON-LD image URLs, whose dimensions come from `| image_size`. A publication's social image
is always `thumb` — a required field, so there is no portrait fallback. `site-image.html`
emits the Open Graph and Twitter image URL and alt tags together, sizing both layouts'
images with `| image_size`: a file it cannot parse yields no width or height rather than
empty ones. The homepage uses `og:type: website`, so profile-only `profile:*` properties
are omitted; its person identity lives in JSON-LD.
