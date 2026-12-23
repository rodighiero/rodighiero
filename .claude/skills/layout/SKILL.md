---
name: layout
description: Every operation on _layouts/home.html, the homepage — the gallery grid and its masonry, the column arithmetic that sizes the whole page, the card system and the special/action/cluster tiles, the search and filter pipeline, the tile and view-switch motion, and the bio collapse. Use for retuning card width or gutters, adding or rewording an action card, changing what is searchable or filterable, adjusting the spring easing or the scroll behaviour, fixing a layout that overflows or a toggle that gets painted over, or working out why a tile jumps instead of sliding. It is the homepage layout only — _layouts/publication.html is a separate file this skill does not cover.
---

# The layout object

`_layouts/home.html` is the only top-level publications page. It has two view modes,
toggled in the search bar and persisted in `localStorage` under `publicationView`:

| View | What it is |
|---|---|
| **gallery** | custom JS masonry — newest first, packed by shortest column |
| **network** | the publication similarity graph (data and geometry: see the `network` skill) |

Cards carry no abstract (no `.card-desc`).

## The one idea

**The card width is the constant and everything else follows from it** — the column count,
the page's own width, the header, the footer, the network stage. There are no hand-picked
breakpoints. `--card-w`, `--card-gap` and `--page-gutter` are declared once in
`_includes/styles-base.css` and read at runtime by the masonry (`CARD_W`/`GAP_X`/`PAGE_PAD`,
via `getComputedStyle`) rather than copied into it, so retuning a card is a one-place edit
that every other block picks up on its own.

`syncPageWidth()` sizes `document.body` to exactly what the current column count spans and
publishes that count as **`--cols`** (the number to compute with) and **`data-cols`** (the
hook for rules that cannot compute) on `<body>`.

Token values, the derived thresholds and the per-block grids: `reference/grid.md`.

## Where things live

| Concern | File |
|---|---|
| `<head>` and markup | `_layouts/home.html` |
| Motion tokens, masthead, search bar, cards, masonry, footer CSS | `_includes/styles-gallery.css` |
| Network view CSS | `_includes/styles-network.css` |
| Gallery, filters, view toggle, bio collapse JS | `_includes/scripts-gallery.js` |
| Network view JS (`buildNetwork`) | `_includes/scripts-network.js` |
| Tokens, `.card*`, `.authors`, `.card-meta`, mode toggle | `_includes/styles-base.css` |
| Publication card markup | inline in the Liquid loop in `_layouts/home.html` |
| Action and cluster tile markup | `_includes/card-action.html` (both kinds; `card-meta.html` is the meta line every card shares) |
| Event tile markup | `_includes/card-event.html` |
| Event cards | `_data/home_cards.yml` |
| Cluster cards + graph miniatures | `_data/network.json`, `_includes/network-*.svg` (generated) |
| Bio prose | `README.md` (via `_plugins/system_readme.rb`) |
| Spring curve generator | `scripts/spring-easing.js` |

## Operations

### Retune the card, the gap or the gutter
Edit the token in `styles-base.css` — nothing else *on the page* copies it. Three
consequences to carry through by hand:

1. The `_mobile_max` Liquid assign at the top of `home.html` is `gridWidth(3) + PAGE_PAD - 1`,
   so it moves whenever `--card-w`, `--card-gap` or `--page-gutter` does.
2. `--page-gutter` is a **sum**, not a taste — redo it if you touch the toggle, its inset,
   the icon or the focus ring.
3. The network stage is a square two columns wide, and `scripts/layout-network.js` hardcodes
   that square as `CANVAS_W`/`CANVAS_H`. A token change moves the stage but not the baked
   coordinates, which are then fit-scaled to a different square — retune the constants and
   rebuild. See the **`network`** skill's own `reference/tuning.md`.

The first two are worked out in `reference/grid.md`.

### Reword an action card
Two kinds exist and neither is configured in a data file. The `view:network` tile is written
out inline in `home.html`'s gallery loop — edit its `label` / `sublabel` there. **Cluster cards
are generated** from `network.json`; reword them in `scripts/build-cards.py` (see the `network`
skill). A third card takes an `action=` string the click handler understands, which is
`view:<gallery|network>` or `cluster:<id>` and nothing else. Card anatomy and the filter
pipeline: `reference/cards.md`.

### Announce an event
Append to `events:` in `_data/home_cards.yml`: `label` and `link` (an external URL), optional
`date` / `eyebrow` / `venue` / `sublabel` / `author` (the last one in a publication's
`" and "`-joined format — it ends the card on the same `with X and Y` byline, through the same
`credit-short.html`). Events lead the gallery, newest first, and are the
one special card that survives below 921px. **Nothing expires them** — delete the entry once
the event has passed.

### Change what is searchable or filterable
The haystack is each card's `data-search` attribute, built in the Liquid loop; the three
content filters (`?q=`, `?type=`, `?cluster=`) are mutually exclusive and all run through
one `applySearch`. Adding a field means adding it to `data-search` and, if it should be
filterable on its own, giving the card a `data-*` attribute the way `data-type` works.
One query word is reserved: `cluster` or `clusters` alone (`CLUSTER_WORDS` in
`scripts-gallery.js`) shows only the research-cluster tiles and no publication, so
`?q=cluster` lists every cluster; the network view stays whole under it. Below 922px,
where the cluster tiles are hidden, it is an ordinary search. `normalize()` folds accents, case,
curly apostrophes and dashes on both sides, so `Peirce's` and `449-466` match as typed.

### Retune the motion
`node scripts/spring-easing.js` prints the CSS `linear()` curves to paste into the `--spring-*` tokens at the top of
`_includes/styles-gallery.css`. It writes nothing — the point is that a retune is a parameter change
rather than a hand-tweaked list of numbers. Which mechanism runs when, and what is
deliberately cut rather than animated: `reference/motion.md`.

### Touch the bio collapse
`.bio-shell` is the collapsing wrapper; the state is one attribute (`data-bio-visible`) on
`<html>`, persisted under `bioVisible` and restored before first paint. **At rest the
collapse holds no measurement** — open is `height: auto`, closed is 0. A pixel height
exists only during the travel, pinned by `setBioVisible` and handed back once the shell's
transitions settle (`getAnimations()`), by the latest toggle only. **`overflow: hidden` is on the same schedule** — inline while the
travel runs, from the collapsed rule while it is closed, and absent while it is open, because
the bio's first paragraph is trimmed to its cap height and sits flush on the shell's top
edge. See the invariants below before changing any of that.

### Work on the network view
Stage sizing, `--cols` and the filter fade live here; the graph's data, layout, clusters and
miniatures live in the `network` skill. The seam: this page only **fit-scales** baked
coordinates into the stage (uniform scale + centre, fixed-px markers and labels, re-fit on
resize) and draws the baked links — no simulation runs in the browser.

It is drawn with **plain DOM calls** — `createElementNS` for the SVG, `setAttribute` for the
geometry, `classList.toggle` for highlight/filter state — and no library. It builds once on
first open and is never re-rendered: the nodes and links come baked out of `build-network.py`
and never change identity, so `nodeEls` / `labelEls` / `linkEls` stay index-parallel to
`nodes` / `links` and an index is the only lookup anything needs. Only coordinates move (on a
re-fit) and classes toggle. Keep it that way — a keyed data-join earned its place only while
the browser ran the force simulation and the graph really did change; once the layout moved
offline it was ceremony over a one-time build, and D3 was a 93KB-gzipped dependency for
`select`/`attr`/`classed`.

## Invariants — don't break these

- **Measure `document.documentElement.clientWidth`, never `window.innerWidth`.** The latter
  counts a classic scrollbar as page width, and the grid then overhangs the body by exactly
  the scrollbar's width — a horizontal scrollbar on the whole page.
- **The 921px boundary is asked for as a `matchMedia` query**, not by measuring `innerWidth`,
  so the JS runs the identical test the CSS does. A media query excludes the scrollbar and
  `innerWidth` includes it; in the band between the two answers the view toggle would be
  hidden with the network still live — a reader stuck in a view with no way out.
- **The 921 literal is written once**, as `{% assign _mobile_max = 921 %}`, and interpolated
  into both consumers (the `@media` rule and the `matchMedia` call).
- **The two script includes share one `<script>` tag.** A page opening in the network view
  calls `buildNetwork` from the boot `setView`, before a second tag would have run, and
  classic-script hoisting only reaches across one. Keep them Liquid-free so `node --check`
  runs on them as files: the layout defines `TYPE_LABELS` ahead of the includes, and
  `_mobile_max` appears only inside a string literal (the `matchMedia` query).
- **The bio collapse must not store its open height.** The header's height *is* a function
  of the column count, so any remeasure races a layout that already changed shape and a
  stale number clips the bio under its own `overflow`. `auto` cannot go stale.
- **The bio shell must not clip while it is open.** `text-box-trim` puts the bio's first
  line's cap top exactly on the shell's top edge, so a standing `overflow: hidden` shaves
  the ascenders and the caps' own top row. It clips only where clipping is the point:
  closed, and in flight.
- **A gallery filter change must not use a view transition.** It rasterises the live page,
  so a tile in flight becomes a *picture* of a card cross-fading against a snapshot — which
  is how a large photograph dropped out of its tile mid-slide.
- **The tile transition is armed only while a change is in flight** (`.animating` on
  `#publications`). The first layout writes transforms too, and it must stay instant.
- **Cards stay in a static CSS grid until `.ready`.** The first pack measures their natural
  heights (`align-items: start`), then enables absolute positioning only after writing every
  slot and the container height. Do not hide the fallback gallery while it initializes.
- **View buttons keep the shared keyboard focus ring.** The active-view tint identifies
  the selected view; it does not identify which control has focus.
- **`applySearch()` must not lay out.** It decides which tiles show; the caller asks for the
  pack, because only the caller knows whether it needs to be synchronous (it does, inside a
  tile transition). See `reference/motion.md`.
- **The page's fixed furniture is assumed to exist, not guarded.** `#publications`,
  `#search-input`, `#filter-count`, `#no-results`, `.bio-toggle`, `#bio`,
  `#network-details`, `#net` and `#network-view .lede` are all unconditional markup in this
  file, so the JS reads them straight — as is every `.publication` card's `h2 a`, which the
  Liquid loop always emits. **Wrapping any of them in a Liquid conditional breaks
  the page**, and the failure is a `TypeError` at load rather than a quiet degradation —
  which is the trade: a guard on markup that is always there only leaves each new call site
  guessing which convention applies. Guards exist only where absence is
  real: `networkApi` (built lazily on first network open) and `#net-data`. The same rule
  holds in `_includes/scripts-site.js`, shared by both layouts: `#live-msg` is unconditional
  in each, and a `.cite-btn` only exists inside publication.html's `<article>`, always
  beside its `.cite-data` (both are unconditional; only the DOI/URL pill needs `page.doi`).
- **A scheduled pass is width-gated** — `layoutIfPageResized()` packs only when the page's
  own width actually moved, which is safe because no column change can happen without one.
  A new caller that needs a pack for some *other* reason must call `layoutMasonry()` itself,
  not `scheduleWidthPass()`. `applyResponsiveView()` is one: the special tiles come and go at
  921px, where a classic scrollbar can leave the column count unchanged. See `reference/grid.md`.
- **`.card-title` is `display: inline-block`** and that is load-bearing: an inline-block's
  top margin does not collapse with the meta line's bottom margin, so `display: block` would
  halve the gap.
- **The action/filter tile's hairline is an inset `box-shadow`**, not a border — a border
  eats 1px of content width per side that a publication card keeps, sitting the two kinds on
  slightly different inner grids.
- **Cluster miniatures are inlined**, never `<img>`: an `<img>` is an isolated document that
  can see neither `currentColor` nor the site's manual night toggle.

## Troubleshooting

| Symptom | Cause |
|---|---|
| Horizontal scrollbar on the whole page | something measured `innerWidth` instead of `clientWidth` |
| Mode toggle painted over by the filter bar | content escaping `--page-gutter`; both carry `z-index: 10` and the bar is later in the DOM |
| Header collapses to one full-width column | the `minmax(min(var(--card-w), 100%), 1fr)` form was changed, or the body stopped being grid-sized |
| Footer wider than the page at one column | `grid-column: -3 / -1` with no second-to-last line; the `data-cols="1"` rule is missing |
| Network view live with no toggle visible | the JS boundary test drifted from the CSS one — use `matchMedia` |
| Network stage stuck at 4 columns | the `setView` network branch didn't call `syncPageWidth()` itself (`layoutMasonry()` must not run there) |
| A tile jumps instead of sliding | it travelled further than `window.innerHeight` (class `snapping`), or the column count crossed the one-column boundary, or the pass shortened the page under the reader |
| Tiles restart on every keystroke | `SEARCH_SETTLE` (180 ms) debounce lost |
| Bio clipped under its own overflow | an open height got pinned and went stale |
| Top pixel row shaved off the bio's first line | the shell is clipping while open — `overflow: hidden` escaped the collapsed rule and the in-flight pin |
| Stacked cards unevenly spaced after a cold first load | `packWhenFontsReady()` is gone, or was moved to the event Safari never fires (`loadingdone`), so the gallery kept the fallback font's heights |
| Page stays thousands of px too tall after a filter, or scrolls sideways after narrowing the window | the in-flight `overflow-x: clip` on `#publications.animating` was removed — it is what makes the gallery lay out again once the tiles land (`reference/motion.md`) |
| Tiles overlap after some non-resize change | it went through `scheduleWidthPass()`, which packs only on a width change — call `layoutMasonry()` |
| Empty frame where a card's image should be | the after-idle thumbnail warming (`lazy` → `eager`) didn't run |
