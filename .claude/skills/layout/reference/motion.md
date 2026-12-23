# Motion

Motion on the homepage is CSS, not a library — there is no animation dependency, and no
rendering one either: `js/` holds only the analytics snippet. Two distinct mechanisms, for
two distinct jobs.

## 1. View switch — `withCrossfade`

A view switch (gallery ↔ network) and **any filter change while the network is open** go
through `document.startViewTransition` with the browser's default cross-fade. The two views
share nothing on screen, so there is nothing to match up and a page-level dissolve is the
whole effect.

## 2. Filter change within the gallery — `withTileTransition`

This animates the real elements and deliberately does **not** use a view transition. A view
transition replaces the live page with rasterised snapshots for its duration, so a tile in
flight is a *picture* of a card, cross-fading against the page's own snapshot — which is how
a large photograph could drop out of its tile mid-slide. The masonry already positions every
tile absolutely and moves it with a transform of its own, so the destination is a transform
we write ourselves and the browser can interpolate it directly.

Three behaviours:

- a tile in both states **slides** to its new slot;
- a tile that **leaves** is cut (which suits a filter);
- a tile that **arrives** is pinned at its new slot with the transition suppressed (class
  `entering` — it still carries the transform of wherever it last sat) and fades in from
  there.

The transition is armed only while a change is in flight, via `.animating` on `#publications`
(`armTileMotion()` adds the class and takes it off once every transition under
`#publications` has settled — read from `getAnimations()`, not timed, and only by the latest
arming, so a change landing mid-flight extends it): the first
layout and any pass that changes nothing write transforms too, and **those must stay
instant**. `layoutMasonry()` runs synchronously inside the change, in the same task as the
display flips, so the tiles get one destination rather than a second one written a frame
into the movement.

**The armed state also clips sideways** (`#publications.animating { overflow-x: clip }`), and
that rule carries the page's scroll extent, not its looks. Scrollable overflow counts each tile
where its transform stands at the *last layout*, and in a flight that layout runs as the
transitions start, with every tile still at its old slot; a transform animation never lays out
again. Measured in Safari: a filter to three results left the page 4776px tall where 1357 was
right (blank, scrollable space under the footer), and narrowing the window from four columns
to two left the page 1248px wide in a 756px window. Both stayed until something
else happened to lay the gallery out. The clip keeps the dropped column out of the page during
the flight, and removing it when the tiles land is a real style change that lays the gallery
out, now at rest. It is horizontal only, so a tile travelling up from below the new height is
never cut, and it exists only for the ~0.4s of a flight. The cost is a focus ring on an
outer-column card being clipped during that flight. `overflow-clip-margin` would spare it,
but Safari does not support it.

`applySearch()` deliberately does **not** lay out — it decides which tiles show, and packing
them is the caller's to ask for, because only the caller knows when. It schedules nothing,
so `layoutMasonry()` has nothing to cancel (`grid.md`, the width gate).

Typing is debounced by `SEARCH_SETTLE` (180 ms) so a burst of keystrokes animates once rather
than restarting the tiles on every character, and `prefers-reduced-motion` falls through to
instant filtering in both the CSS and the JS. The same callback updates the query string
after applying the search; there is no separate URL timer to outlive a filter reset.

## A change of column count is the same event

The grid re-packs and every tile gets a new slot, so `layoutMasonry()` arms the identical
class and curve when the count it lays out into differs from `lastCols` (the count of the
previous pass; `null` before the first layout and on the way into the network view, since a
gallery that was off screen has nowhere to travel from). Nothing enters or leaves, so there is no fade beside it.

**The one-column boundary is excluded on both sides** (`cols > 1 && lastCols > 1`). From two
columns up a card is always `--card-w`, so the tiles that travel are the same tiles at the
same size and the move is the whole change. At one column the card is the page's full width —
crossing that line resizes every tile as well as moving it, and width is a layout property
that can only change instantly (animating it would reflow every card's text on every frame),
so a card changing size mid-glide reads as two unrelated things at once. The page's height
roughly doubles or halves there too, putting nearly every tile past the distance cut anyway.

## Two things are cut rather than animated

On one principle: **don't animate a move the reader cannot follow.**

**Per tile.** A slot moving further than `window.innerHeight` gets class `snapping`
(`transition: none`) for that one style change and is released after a flush. Past a screen of
travel there is nothing for the eye to follow, and a column change moves the deepest tiles in
this gallery by thousands of pixels — on 4 → 3 at 897px of viewport, most tiles travel beyond
the line, all far below the fold.

**Per pass.** A change that shortens the gallery past where the reader is standing is left to
cut entirely: the browser then clamps the scroll position — 3 → 4 at the foot of the page
pulls the viewport ~2500px up — and a slide playing while the viewport is dragged the other
way reads as the page coming apart. Nothing can prevent the clamp (the page really is
shorter), so the pass gives one jump instead of a jump with movement inside it. Only a
*rising* count can clamp, since fewer columns is a taller page.

Knowing the new height before the first transform is written is why the pack runs into an
array (`slots`) and the DOM writes follow in a second loop — a transform written outside the
armed class cannot be taken back. The previous y each tile is travelling from is likewise
remembered (`placedY`, indexed alongside `tiles`) rather than parsed back out of the transform
string this same function wrote.

## The spring

The tile transform eases on a **sampled spring** — a CSS `linear()` easing generated by
`node scripts/spring-easing.js`, which prints the curves to paste into `_includes/styles-gallery.css`
and writes nothing itself, so a retune is a parameter change rather than a hand-tweaked list
of numbers. This is the same curve a JS animation library computes at runtime; measuring it
once and writing it down keeps the spring feel at no weight.

The tiles use an **underdamped** spring (damping 0.75, 2.8% overshoot) so a tile travels a
hair past its slot and settles back.

There is no `cubic-bezier` fallback ahead of the curve: `light-dark()`, which carries every
colour on the site, shipped after `linear()` in all three engines, so a browser that could miss
the curve could not draw the page at all. With no fallback to protect, each curve is pasted
**once**, into a custom property on `:root` at the top of `_includes/styles-gallery.css` —
`--spring-tile` for the tiles, `--spring-settle` for the bio panel — and the transitions name
it. The tiles' duration is `--tile-move`; the JS keeps no copy of it, since it waits on the
transitions themselves rather than on a timer.

Homepage thumbnails are **warmed** after first idle (still-`lazy` images promoted to `eager`),
so a card revealed by clearing a filter is not an empty frame — except when the browser reports
`navigator.connection.saveData`: a reader saving data does not prefetch cards they may never
bring back, and a returning card loads its picture on arrival.

## Scrolling — exactly one case

Switching view, typing, and changing a type or free-text filter all animate/fade the tiles in place and leave the scroll
position where it was.

The exception is **selecting a research cluster** (`scrollToResults()`), because it is the one
filter whose control is not in the bar at the top: cluster cards are spaced down the whole
gallery, so the click can happen far down the flow while the works it selects pack at the
very top, leaving every result above where the reader is standing. (The short case needs
nothing: a filtered page that no longer fills the viewport can only clamp to 0, which the
browser does by itself.)

Three constraints keep it narrow:

- It fires **only on setting a cluster** — not clearing one, not a type or text filter — so
  the test is duplicated at the call site, ahead of the transition the cluster branch runs
  inside.
- It scrolls **only upward**, since a reader already above the gallery's first row has the
  results below them and would merely lose the masthead.
- It runs **before** the filter, not after: the gallery's top edge is fixed by the header
  above it and does not move when the tiles do, so the destination needs no layout pass, and
  going first puts the tiles' rearrangement inside the viewport the reader ends up watching.

It lands the gallery under the sticky `.filters` bar (measured, not hardcoded) rather than at
the viewport top, so the bar does not cover the first row while showing the filter's label —
the only thing on screen naming what just happened. Travel past one viewport height cuts
instead of gliding, the same rule the tiles follow, and `prefers-reduced-motion` always cuts.
