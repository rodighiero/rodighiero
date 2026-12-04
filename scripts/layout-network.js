#!/usr/bin/env node
/*
 * Precompute the home network view's force-directed layout.
 *
 * Reads {nodes, similarity, translations} as JSON on stdin and writes
 * {clearance, canvas, params, positions, links{source,target,fb?}} as JSON on stdout, running the
 * d3-force simulation offline so the home page can draw the graph already
 * settled. Nodes start from a random scatter, so every run produces a fresh
 * arrangement (re-run to reroll); the settled cloud is then normalized to fit
 * the canvas with a uniform margin, so any starting scatter yields a balanced,
 * non-overflowing layout.
 *
 * Invoked by scripts/build-network.py, which is the only thing that can feed
 * it: the input needs the full similarity matrix, and that is deliberately not
 * persisted to _data/network.json (see the `network` skill). So there is no
 * standalone form — piping the committed JSON in gives it no `similarity`, and
 * it exits 1 on a TypeError rather than producing a layout.
 *
 * The layout constants below are the single source of truth for the graph
 * geometry. _layouts/home.html only fit-scales these positions into the live
 * stage and draws the baked links; it no longer owns any layout math. The four
 * constants the page still needs — the marker radius it draws, and the k and
 * two thresholds its legend quotes — travel to it in the output's `params`,
 * so there is nothing left to keep in sync by hand.
 */
'use strict';

const path = require('path');
// d3 is a build-time dependency only — this script is the last thing that uses it,
// for d3-force. The page itself draws the baked result with plain DOM calls, which is
// why the library lives here beside its one consumer rather than in js/, where it
// would be published to readers who never load it.
const d3 = require(path.resolve(__dirname, 'vendor', 'd3.v7.min.js'));

// ── Layout constants (formerly in _layouts/home.html) ──
const NODE_RADIUS = 3;
// Collide radius = NODE_RADIUS + NODE_SPACING. Labels render only on hover (one
// at a time, plus a selection's neighbors), so this spacing governs marker and
// click separation, not label legibility.
//
// It has to stay below the rest lengths forceLink asks for, or it becomes the
// binding constraint and the arrangement stops meaning anything. At 18 it was:
// 67 equal disks of radius 21, pressed into one gravity well, jam the way hard
// spheres always do — into hexagonal close packing. Every node then sat 59px
// from its neighbours (measured hexagonal order 0.99 out of 1) and every edge
// was drawn at that one length, so a linked pair looked exactly like an
// unlinked one: a crystal with the graph written on top of it. At 10 the
// collide radius is 13, under the 10–48 band the link force works in, so
// charge and link set the spacing instead and the packing comes out amorphous
// (order ~0.1) with the knots visibly tighter than the gaps between them.
// The floor is the page's hit circle (r = 12 in home.html): nearest-neighbour
// distance must stay above 24 or two nodes share a click target. It settles
// around 40 here, and the tightest pair seen over a dozen rerolls was 34.
const NODE_SPACING = 10;
// Node–edge clearance. A marker is filled with the page background and drawn
// over the link layer, so a node resting on an edge knocks that line out on
// both sides — which is exactly what a junction looks like, and the node then
// reads as connected to two publications it has no edge to. So no marker may
// come within EDGE_CLEARANCE of a segment it does not end: the marker itself
// plus its hover ring (NODE_RADIUS + 2), plus room to read as clear of it.
// The clearance is held twice — as a force during the simulation, which lets
// the arrangement settle around it, and as a deterministic pass afterwards,
// which guarantees it (see below: the pass runs after the fit, since a uniform
// scale under 1 shrinks every gap the force had won).
const EDGE_CLEARANCE = NODE_RADIUS + 6;
const EDGE_CLEAR_STRENGTH = 0.4;   // share of the shortfall applied per tick
const EDGE_CLEAR_PASSES = 60;      // cap on the sweeps that finish the job
// Overshoot of each repair, in px: a sweep that moves a node to exactly the
// clearance leaves it on the boundary, where float noise re-reports it as an
// incidence and the sweeps trade it back and forth until the cap. A hair past
// converges instead, and survives the 2-decimal rounding of the output.
const EDGE_CLEAR_EPSILON = 0.05;
// Edge crossings. Two edges that cross read as a junction — the same misreading
// EDGE_CLEARANCE exists to stop when a node comes to rest on a stranger's line —
// but unlike the clearance there is nothing to repair locally: uncrossing two
// edges means walking whole components past each other, which no nudge can do
// without wrecking the arrangement it moves through. So crossings are handled by
// selection instead of repair. The scatter is random and every bake is therefore
// an independent sample, so the layout is baked up to this many times and the
// cleanest sample kept; the loop stops early the moment one comes out perfect.
// Measured over 25 rerolls of the current tuning, ~5 in 6 are already
// crossing-free and a bake costs ~0.25s, so the usual price is one extra
// quarter-second and the odds of all twelve coming back dirty are negligible.
// This is a check, not a guarantee: a graph that genuinely cannot be drawn flat
// reports what is left rather than being distorted until it looks flat.
const LAYOUT_ATTEMPTS = 12;
// Floor on centre-to-centre distance in those sweeps: nudging a node off an
// edge must not park it on another node. Far below the simulation's collide
// radius (NODE_RADIUS + NODE_SPACING) — this is the marker-overlap floor, not
// the spacing that shapes the cloud.
const MIN_NODE_GAP = 2 * NODE_RADIUS + 4;
// Gap between islands. Two nodes of *different* components keep at least this far
// apart while the simulation runs, so a cluster reads as its own island rather than
// one knot in an even field; nodes of the same component only answer to collide and
// link, so a cluster's own shape is untouched. Applied when either node belongs to a
// component of two or more: lone nodes may still drift close to one another. Before
// it, the nearest pair across components sat ~43px apart against a ~40px median edge,
// so islands were one edge-length from each other and ran together.
const COMPONENT_GAP = 90;
const COMPONENT_GAP_STRENGTH = 0.3;   // share of the shortfall applied per tick
// Then, once the cloud is fitted, whole islands are slid apart as rigid pieces until
// the closest dots of two groups are COMPONENT_SPREAD apart, or the stage runs out of
// room. A deliberate, cartographic step rather than part of the measurement: a
// rigid move keeps every edge length and every shape the similarity produced, and
// only redistributes the empty space between islands, which carries no meaning.
// The smaller of two groups moves more, so the large clusters hold their place.
const COMPONENT_SPREAD = 80;
const COMPONENT_SPREAD_PASSES = 300;
// Two lone dots only need to stay clear of each other's click targets (the page's hit
// circle is r = 12): without this floor, a spread could push one onto another.
const SINGLE_SPREAD = 32;
const CHARGE_STRENGTH = -280;
const STRONG_SIM = 0.65;
// Mutual k-nearest-neighbor: an English node pair is linked only when each
// ranks the other within its top MUTUAL_K most-similar English neighbors (and
// the similarity clears STRONG_SIM). This makes every similarity edge
// reciprocal — no one-sided "nearest neighbor" links — and lets a node carry
// more than one edge, so genuine clusters form. A handful of nodes with no
// reciprocated neighbor are left unconnected by design.
const MUTUAL_K = 2;
// Nearest-neighbor fallback: an English node that the mutual-kNN rule leaves
// with no edge at all (and that is not tied to a translation) is given a single
// edge to its most-similar English neighbor, but only if that similarity
// clears FALLBACK_SIM — so a publication similar to nothing stays honestly
// isolated rather than collecting a spurious link. These rescue edges are
// one-directional and weaker than the reciprocal backbone, so they are flagged
// (`fb`) and drawn at reduced opacity by the page. Kept below STRONG_SIM so the
// fallback forms a distinct weaker tier (a rescue link just above FALLBACK_SIM
// is faint, while the reciprocal backbone clears the higher STRONG_SIM), not a
// back door into the backbone: it relaxes both mutuality and the floor, but
// only for a node that would otherwise be isolated.
const FALLBACK_SIM = 0.60;
// Pull toward the component anchor (see ANCHOR). Strong enough to keep the
// unconnected nodes in the picture — under 'center' anchoring there is nothing
// else holding them — and weak enough that a link can still win locally and
// draw its pair closer than the crowd. At 0.9 it won everywhere: the cloud was
// pressed until collide jammed it (see NODE_SPACING), and lowering the collide
// radius alone only traded the crystal for an evenly spread blob, since edge
// length stayed pinned to the spacing. At 0.45 edge lengths spread with
// similarity while the outermost node still sits about 1.3× the median radius
// from the centre, so no node is exiled to a perimeter halo.
const GRAVITY = 0.45;
const LAYOUT_TICKS = 1400;
// Link-distance shaping (forceLink): distance = LINK_DIST_BASE + (1−sim)*LINK_DIST_SPAN.
const LINK_DIST_BASE = 10;
const LINK_DIST_SPAN = 38;
const CHARGE_DISTANCE_MAX = 520;
// Component-anchoring strategy: 'center' (all nodes share one gravity well) or
// 'ring' (largest component centred, others pinned around it on a perimeter
// ring). The mutual-kNN graph is many small components with no dominant hub, so
// 'ring' scatters the singletons into a perimeter halo — 'center' lets clusters
// settle as islands with unconnected nodes filling the gaps.
const ANCHOR = 'center';

// Canonical stage the layout is baked into — a square two grid columns wide,
// which is exactly what `.stage` now measures: 2 × --card-w (270) + --card-gap
// (24). Because the card width is the constant and the page is sized to its
// grid, that is 564 px at every column count the view is reachable at, so the
// client's fit-scale is 1:1 on a desktop and markers, labels and the clearance
// below all keep the size they were baked at. A square frame also spends the
// stage on the graph rather than on the empty bands a wide canvas left above
// and below it when fitted into a tall box.
const CANVAS_W = 564;
const CANVAS_H = 564;
// Uniform margin kept clear on every side when the settled layout is
// normalized to fit the canvas.
//
// It was also the page's label headroom, back when a title was always two lines
// (reaching y = −25 plus the ascent, so ~37px). It no longer covers one: a label
// wraps to a width budget now and can run to five lines, and they always render
// above their node, never flipped. The shortfall is made up on the page instead —
// home.html's fitLayout reserves LABEL_HEADROOM at the top of the stage and
// scales the graph into what is left. Raising this constant would do the same job
// by moving every node, so it stays where it is and the client adds that one
// offset to the centring.
const FIT_MARGIN = 40;

function readStdin() {
  return new Promise(function (resolve, reject) {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', function (c) { buf += c; });
    process.stdin.on('end', function () { resolve(buf); });
    process.stdin.on('error', reject);
  });
}

function main(input) {
  const data = JSON.parse(input);
  const pubs = data.nodes;
  const sim = data.similarity;
  const N = pubs.length;

  // Translations: index → original index. They lay out as regular nodes but
  // their sole edge is a forced 1.00 link to their original, and they are never
  // a similarity-link candidate for anyone else (so an original links to its
  // strongest distinct neighbor, not to its own translation).
  const isTrans = new Array(N).fill(false);
  const transOf = new Array(N).fill(-1);
  if (data.translations) {
    Object.keys(data.translations).forEach(function (k) {
      const t = +k;
      isTrans[t] = true;
      transOf[t] = data.translations[k];
    });
  }

  // ── buildLinks: the core network uses mutual k-nearest-neighbor edges over
  // all original works (English + non-English originals, which share one
  // embedding space). For each original we rank the other originals by
  // similarity; a pair (i, j) is linked only when j is within i's top MUTUAL_K
  // AND i is within j's top MUTUAL_K, and sim clears STRONG_SIM. This keeps
  // every similarity edge reciprocal and lets a node carry several edges, so
  // real clusters emerge. A node whose top picks never reciprocate would stay
  // unconnected, so a nearest-neighbor fallback (see below) then gives each
  // such node one weaker edge to its strongest match above FALLBACK_SIM —
  // unless it is similar to nothing, in which case it stays isolated by design.
  // Translations do not take part in this similarity search: each gets a forced
  // 1.00 link to its original instead (a cross-language edge is otherwise drawn
  // just like a native one). ──
  const seen = new Set();
  const links = [];
  function add(i, j, v, fb) {
    const key = i < j ? i + ':' + j : j + ':' + i;
    if (seen.has(key)) return;
    seen.add(key);
    const link = { source: i, target: j, value: v };
    if (fb) link.fb = true;   // nearest-neighbor fallback edge (drawn fainter)
    links.push(link);
  }
  // Per-original ranking of the other originals, most similar first.
  const topK = new Array(N).fill(null);
  for (let i = 0; i < N; i++) {
    if (isTrans[i]) continue;
    const cands = [];
    for (let j = 0; j < N; j++) {
      if (i === j || isTrans[j]) continue;
      cands.push(j);
    }
    cands.sort(function (a, b) { return sim[i][b] - sim[i][a]; });
    topK[i] = cands.slice(0, MUTUAL_K);
  }
  for (let i = 0; i < N; i++) {
    if (isTrans[i]) { add(i, transOf[i], 1); continue; }
    topK[i].forEach(function (j) {
      if (sim[i][j] <= STRONG_SIM) return;      // similarity floor
      if (topK[j] && topK[j].indexOf(i) !== -1)  // reciprocated?
        add(i, j, sim[i][j]);
    });
  }

  // ── Nearest-neighbor fallback ──
  // Any original still carrying no edge (no reciprocated mutual neighbor, and
  // not attached to a translation) is linked to its single most-similar
  // neighbor when that similarity clears FALLBACK_SIM. Degree counts
  // every edge added so far (mutual + forced translation edges), so a node that
  // is already visibly connected — including via a dashed translation edge — is
  // not rescued. degree is updated as we go, so two mutually-isolated nodes that
  // pick each other share one edge and neither collects a second.
  const degree = new Array(N).fill(0);
  links.forEach(function (l) { degree[l.source]++; degree[l.target]++; });
  for (let i = 0; i < N; i++) {
    if (isTrans[i] || degree[i] > 0) continue;
    let best = -1, bestSim = -Infinity;
    for (let j = 0; j < N; j++) {
      if (i === j || isTrans[j]) continue;
      if (sim[i][j] > bestSim) { bestSim = sim[i][j]; best = j; }
    }
    if (best !== -1 && bestSim > FALLBACK_SIM) {
      add(i, best, sim[i][best], true);
      degree[i]++; degree[best]++;
    }
  }

  // ── Component anchoring targets (uses link indices; run before forceLink) ──
  const adj = Array.from({ length: N }, function () { return []; });
  links.forEach(function (l) { adj[l.source].push(l.target); adj[l.target].push(l.source); });
  const comp = new Array(N).fill(-1);
  let c = 0;
  for (let i = 0; i < N; i++) {
    if (comp[i] !== -1) continue;
    const stack = [i];
    while (stack.length) {
      const x = stack.pop();
      if (comp[x] !== -1) continue;
      comp[x] = c;
      adj[x].forEach(function (y) { if (comp[y] === -1) stack.push(y); });
    }
    c++;
  }
  const groups = Array.from({ length: c }, function () { return []; });
  comp.forEach(function (cc, i) { groups[cc].push(i); });
  groups.sort(function (a, b) { return b.length - a.length; });
  const targets = new Array(N);
  const cy0 = CANVAS_H * 0.45;
  if (ANCHOR === 'center') {
    // Single shared gravity well: every node is pulled to the same centre and
    // charge/collide spread them into one balanced cloud. Linked nodes cohere
    // via forceLink into islands; unconnected nodes fill the gaps rather than
    // being exiled to a perimeter ring. Suits a many-small-components graph
    // (mutual-kNN) where there is no single dominant hub.
    for (let i = 0; i < N; i++) targets[i] = { x: CANVAS_W / 2, y: cy0 };
  } else {
    // Ring anchoring: the largest component sits at the centre, every other
    // component is pinned around it on a ring. Suits one big hub + a few
    // satellites; degrades to a scattered halo when components are many.
    (groups[0] || []).forEach(function (i) { targets[i] = { x: CANVAS_W / 2, y: cy0 }; });
    const numSatellites = Math.max(1, groups.length - 1);
    const r = Math.min(CANVAS_W, CANVAS_H) * 0.25;
    for (let k = 1; k < groups.length; k++) {
      const angle = (k - 1) / numSatellites * 2 * Math.PI - Math.PI / 2;
      const cx = CANVAS_W / 2 + Math.cos(angle) * r;
      const cy = cy0 + Math.sin(angle) * r;
      groups[k].forEach(function (i) { targets[i] = { x: cx, y: cy }; });
    }
  }

  // ── Node–edge incidences ──
  // Walk every (node, edge) pair where the node is not one of the edge's two
  // ends and lies closer to it than EDGE_CLEARANCE, calling `visit` with the
  // unit vector pointing off the segment and the shortfall to make up. Returns
  // the count, so the same walk both measures and repairs. Reads the array it
  // is handed, live, which is what lets the repair pass re-check its own work.
  function edgeIncidences(nodes, visit) {
    let count = 0;
    for (let k = 0; k < links.length; k++) {
      const si = links[k].source, ti = links[k].target;
      const a = nodes[si], b = nodes[ti];
      const dx = b.x - a.x, dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      if (len2 < 1e-9) continue;               // degenerate segment: nothing to clear
      for (let i = 0; i < N; i++) {
        if (i === si || i === ti) continue;
        const n = nodes[i];
        const t = ((n.x - a.x) * dx + (n.y - a.y) * dy) / len2;
        if (t < 0 || t > 1) continue;          // off the end: collide governs there
        let ox = n.x - (a.x + t * dx), oy = n.y - (a.y + t * dy);
        let d = Math.sqrt(ox * ox + oy * oy);
        if (d >= EDGE_CLEARANCE) continue;
        if (d < 1e-6) {                        // exactly on the line: take its normal,
          const len = Math.sqrt(len2);         // so the direction is not float noise
          ox = -dy / len; oy = dx / len;
        } else { ox /= d; oy /= d; }
        count++;
        if (visit) visit(n, a, b, ox, oy, EDGE_CLEARANCE - d, t);
      }
    }
    return count;
  }

  // The force half: push the node off the line, and let the segment yield half
  // as much, split between its ends by where along it the node sits — so a long
  // edge bows away rather than the node alone having to find room.
  function makeEdgeClearForce(nodes) {
    return function forceEdgeClear(alpha) {
      const k = EDGE_CLEAR_STRENGTH * alpha;
      edgeIncidences(nodes, function (n, a, b, ox, oy, short, t) {
        const f = short * k;
        n.vx += ox * f; n.vy += oy * f;
        a.vx -= ox * f * 0.5 * (1 - t); a.vy -= oy * f * 0.5 * (1 - t);
        b.vx -= ox * f * 0.5 * t;       b.vy -= oy * f * 0.5 * t;
      });
    };
  }

  // Keeps islands apart (see COMPONENT_GAP): both nodes of a too-close pair from
  // different components give way equally.
  const compSize = new Array(c).fill(0);
  comp.forEach(function (cc) { compSize[cc]++; });
  function makeComponentGapForce(nodes) {
    return function forceComponentGap(alpha) {
      const k = COMPONENT_GAP_STRENGTH * alpha;
      for (let i = 0; i < N; i++) {
        for (let j = i + 1; j < N; j++) {
          if (comp[i] === comp[j]) continue;
          if (compSize[comp[i]] < 2 && compSize[comp[j]] < 2) continue;
          const p = nodes[i], q = nodes[j];
          const dx = q.x - p.x, dy = q.y - p.y;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d >= COMPONENT_GAP || d < 1e-6) continue;
          const f = (COMPONENT_GAP - d) / d * k * 0.5;
          p.vx -= dx * f; p.vy -= dy * f;
          q.vx += dx * f; q.vy += dy * f;
        }
      }
    };
  }

  // Rigid spreading of whole components (see COMPONENT_SPREAD), on the fitted canvas.
  function spreadComponents(nodes) {
    const members = Array.from({ length: c }, function () { return []; });
    nodes.forEach(function (n) { members[comp[n.i]].push(n); });
    for (let pass = 0; pass < COMPONENT_SPREAD_PASSES; pass++) {
      // The closest pair of dots between every two components that matter.
      const closest = new Map();
      for (let i = 0; i < N; i++) {
        for (let j = i + 1; j < N; j++) {
          const ci = comp[i], cj = comp[j];
          if (ci === cj) continue;
          const dx = nodes[j].x - nodes[i].x, dy = nodes[j].y - nodes[i].y;
          const d = Math.sqrt(dx * dx + dy * dy);
          const key = ci < cj ? ci + ':' + cj : cj + ':' + ci;
          const cur = closest.get(key);
          if (!cur || d < cur.d) closest.set(key, { d: d, a: ci, b: cj, dx: dx, dy: dy });
        }
      }
      const shift = Array.from({ length: c }, function () { return [0, 0]; });
      let moved = 0;
      closest.forEach(function (p) {
        const target = compSize[p.a] < 2 && compSize[p.b] < 2 ? SINGLE_SPREAD : COMPONENT_SPREAD;
        if (p.d >= target) return;
        if (p.d < 1e-6) { p.dx = 1; p.dy = 0; p.d = 1; }   // coincident: split along x
        const push = (target - p.d) * 0.25 / p.d;
        const wa = compSize[p.b] / (compSize[p.a] + compSize[p.b]);
        const wb = 1 - wa;
        shift[p.a][0] -= p.dx * push * wa; shift[p.a][1] -= p.dy * push * wa;
        shift[p.b][0] += p.dx * push * wb; shift[p.b][1] += p.dy * push * wb;
        moved++;
      });
      if (!moved) break;
      members.forEach(function (ms, k) {
        if (!ms.length) return;
        let sx = shift[k][0], sy = shift[k][1];
        // Keep the whole piece inside the margin box: clamp the shift, not the dots.
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        ms.forEach(function (n) {
          x0 = Math.min(x0, n.x); x1 = Math.max(x1, n.x);
          y0 = Math.min(y0, n.y); y1 = Math.max(y1, n.y);
        });
        sx = Math.max(FIT_MARGIN - x0, Math.min(CANVAS_W - FIT_MARGIN - x1, sx));
        sy = Math.max(FIT_MARGIN - y0, Math.min(CANVAS_H - FIT_MARGIN - y1, sy));
        ms.forEach(function (n) { n.x += sx; n.y += sy; });
      });
    }
  }

  // ── Edge crossings ──
  // Two edges sharing an endpoint meet at a node and are not counted; any other
  // pair that intersects is a crossing. Orientation tests only — the crossing
  // point is never needed, just whether each segment separates the other's ends.
  function orient(px, py, qx, qy, rx, ry) {
    const v = (qy - py) * (rx - qx) - (qx - px) * (ry - qy);
    return Math.abs(v) < 1e-9 ? 0 : (v > 0 ? 1 : 2);
  }
  function countCrossings(nodes) {
    let n = 0;
    for (let i = 0; i < links.length; i++) {
      const ai = links[i].source, bi = links[i].target;
      const a = nodes[ai], b = nodes[bi];
      for (let j = i + 1; j < links.length; j++) {
        const ci = links[j].source, di = links[j].target;
        if (ci === ai || ci === bi || di === ai || di === bi) continue;
        const c = nodes[ci], d = nodes[di];
        if (orient(a.x, a.y, b.x, b.y, c.x, c.y) !== orient(a.x, a.y, b.x, b.y, d.x, d.y) &&
            orient(c.x, c.y, d.x, d.y, a.x, a.y) !== orient(c.x, c.y, d.x, d.y, b.x, b.y)) n++;
      }
    }
    return n;
  }

  // ── One bake: scatter, settle, fit, clear ──
  // Everything above this point is a function of the input alone — the link
  // rule, the components, the anchors — so it is computed once and shared. What
  // follows depends on the random scatter and is therefore a sample, which is
  // what makes drawing several and keeping the cleanest (see LAYOUT_ATTEMPTS)
  // meaningful rather than superstitious.
  function bake() {
    /* The starting scatter, against the canonical canvas. It was drawn from a
       seeded LCG while the seed was an input worth reproducing; with nothing left
       to replay it, the platform's RNG is the same scatter with less apparatus. */
    const nodes = pubs.map(function (p, i) {
      const n = { i: i };
      n.x = CANVAS_W / 2 + (Math.random() - 0.5) * Math.min(CANVAS_W, CANVAS_H) * 0.6;
      n.y = CANVAS_H / 2 + (Math.random() - 0.5) * Math.min(CANVAS_W, CANVAS_H) * 0.6;
      n.vx = 0; n.vy = 0;
      return n;
    });

    // forceLink mutates link.source/target into node refs — give it a copy so the
    // emitted `links` keep their integer indices. A fresh copy per bake, since the
    // previous one now holds the previous bake's node objects.
    const simLinks = links.map(function (l) { return { source: l.source, target: l.target, value: l.value }; });

    const simulation = d3.forceSimulation(nodes)
      .alphaDecay(0.005)
      .force('link', d3.forceLink(simLinks).id(function (d) { return d.i; })
        .distance(function (d) { return LINK_DIST_BASE + (1 - d.value) * LINK_DIST_SPAN; })
        .strength(function (d) { return 0.5 + d.value * 0.5; }))
      .force('charge', d3.forceManyBody().strength(CHARGE_STRENGTH).distanceMax(CHARGE_DISTANCE_MAX))
      .force('x', d3.forceX(function (d) { return targets[d.i].x; }).strength(GRAVITY))
      .force('y', d3.forceY(function (d) { return targets[d.i].y; }).strength(GRAVITY))
      .force('collide', d3.forceCollide().radius(NODE_RADIUS + NODE_SPACING))
      .force('edgeClear', makeEdgeClearForce(nodes))
      .force('componentGap', makeComponentGapForce(nodes))
      .stop();
    for (let i = 0; i < LAYOUT_TICKS; i++) simulation.tick();

    // Normalize the settled cloud to fit the canvas with a uniform margin, so
    // every starting scatter yields a balanced, non-overflowing layout. Uniform
    // scale preserves the shape; the translation centers it. The page then
    // fit-scales this canvas into the live stage as before.
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    nodes.forEach(function (n) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    });
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const fit = Math.min((CANVAS_W - 2 * FIT_MARGIN) / spanX, (CANVAS_H - 2 * FIT_MARGIN) / spanY);
    const tx = (CANVAS_W - spanX * fit) / 2 - minX * fit;
    const ty = (CANVAS_H - spanY * fit) / 2 - minY * fit;
    nodes.forEach(function (n) { n.x = n.x * fit + tx; n.y = n.y * fit + ty; });
    spreadComponents(nodes);

    // ── Node–edge clearance, guaranteed ──
    // The force above shapes the arrangement around the clearance while the
    // simulation is warm, but it is one force among several, it fades with alpha,
    // and the fit just applied rescales every gap it won (a uniform scale under 1
    // shrinks the distance to a line as surely as the distance between markers).
    // So the invariant is established here, in the units the page will draw:
    // sweep the incidences, move each offender straight out to the clearance,
    // keep it inside the margin box and off its neighbours, then measure again —
    // a nudge can create the next incidence, which is why this iterates instead
    // of sweeping once. A node in a pocket too dense to free is left where it is
    // and counted, rather than the map being distorted to satisfy a constant.
    const clearAtSettle = edgeIncidences(nodes, null);
    let clearPasses = 0;
    for (; clearPasses < EDGE_CLEAR_PASSES; clearPasses++) {
      let moved = 0;
      edgeIncidences(nodes, function (n, a, b, ox, oy, short) {
        const step = short + EDGE_CLEAR_EPSILON;
        n.x += ox * step; n.y += oy * step;
        moved++;
      });
      if (!moved) break;
      nodes.forEach(function (n) {
        n.x = Math.max(FIT_MARGIN, Math.min(CANVAS_W - FIT_MARGIN, n.x));
        n.y = Math.max(FIT_MARGIN, Math.min(CANVAS_H - FIT_MARGIN, n.y));
      });
      for (let i = 0; i < N; i++) {          // one relaxation sweep at the
        for (let j = i + 1; j < N; j++) {    // marker-overlap floor
          const p = nodes[i], q = nodes[j];
          let dx = q.x - p.x, dy = q.y - p.y;
          let d = Math.sqrt(dx * dx + dy * dy);
          if (d >= MIN_NODE_GAP) continue;
          if (d < 1e-6) { dx = 1; dy = 0; d = 1; }   // coincident: split along x
          const push = (MIN_NODE_GAP - d) / d / 2;
          p.x -= dx * push; p.y -= dy * push;
          q.x += dx * push; q.y += dy * push;
        }
      }
    }
    const clearRemaining = edgeIncidences(nodes, null);

    return {
      nodes: nodes,
      clearance: { atSettle: clearAtSettle, remaining: clearRemaining, passes: clearPasses },
      crossings: countCrossings(nodes),
    };
  }

  // ── Pick the cleanest bake ──
  // Ranked lexicographically: residual node-on-edge incidences first — a marker
  // printed on a line it does not end is the worse misreading of the two, and
  // the one the clearance pass was supposed to have settled — then crossings.
  // Clean on both ends the search: there is nothing a further sample could
  // improve, and the bakes are independent, so an early one is as good as a
  // late one.
  let best = null;
  let attempts = 0;
  for (; attempts < LAYOUT_ATTEMPTS; attempts++) {
    const cand = bake();
    if (!best ||
        cand.clearance.remaining < best.clearance.remaining ||
        (cand.clearance.remaining === best.clearance.remaining &&
         cand.crossings < best.crossings)) best = cand;
    if (best.clearance.remaining === 0 && best.crossings === 0) break;
  }
  const nodes = best.nodes;

  const positions = nodes.map(function (n) {
    return [Math.round(n.x * 100) / 100, Math.round(n.y * 100) / 100];
  });

  process.stdout.write(JSON.stringify({
    // Reported by build-network.py: stderr here is captured and shown only on
    // failure, so what the build should say travels in the result.
    clearance: best.clearance,
    /* How many bakes were drawn, and what the kept one still carries.
       `crossings` is reported, never repaired — see LAYOUT_ATTEMPTS. */
    crossings: best.crossings,
    attempts: Math.min(attempts + 1, LAYOUT_ATTEMPTS),
    canvas: { w: CANVAS_W, h: CANVAS_H },
    /* The constants the page needs to say the same thing this file did: the radius it
       draws its markers at, and the three numbers its legend quotes. Shipped rather
       than restated, so retuning a threshold here cannot leave the legend confidently
       stating the old one. */
    params: {
      node_radius: NODE_RADIUS,
      mutual_k: MUTUAL_K,
      strong_sim: STRONG_SIM,
      fallback_sim: FALLBACK_SIM,
    },
    positions: positions,
    /* `value` — the cosine that set each edge's rest length and strength — stays
       internal. The simulation above is the only thing that reads it; every consumer
       downstream draws all edges alike, at one weight, so writing it into the committed
       artifact only invited someone to believe otherwise. `fb` survives because the
       fallback edges genuinely are drawn fainter. */
    links: links.map(function (l) {
      const out = { source: l.source, target: l.target };
      if (l.fb) out.fb = true;
      return out;
    }),
  }));
}

readStdin().then(main).catch(function (err) {
  process.stderr.write(String(err && err.stack || err) + '\n');
  process.exit(1);
});
