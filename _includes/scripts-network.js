// The network view, inlined by home.html in the same <script> as scripts-gallery.js:
// buildNetwork is called from setView there, and assigns its networkApi.
// ── Network view ──
// Built once, on first open: the graph is baked offline, so nothing is fetched or
// re-rendered. networkApi, assigned last, is the built flag.
function buildNetwork() {
  var dataNode = document.getElementById('net-data');
  if (!dataNode) return;
  var data;
  try { data = JSON.parse(dataNode.textContent); } catch (e) { return; }
  var pubs = data.nodes;
  var idxBySlug = {};
  pubs.forEach(function(p, i) { idxBySlug[p.slug] = i; });

  // Every node has a gallery card. Clone it only when needed for the details panel.
  function cardFor(slug) {
    var src = document.querySelector('.publication[data-slug="' + CSS.escape(slug) + '"]');
    var card = src.cloneNode(true);
    card.removeAttribute('style');
    return card;
  }

  // Both baked by scripts/layout-network.js; a copy here would drift silently.
  var NODE_RADIUS = data.params.node_radius;
  var CANVAS = data.canvas;

  function svgEl(name, attrs) {
    var e = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }
  function el(name, cls, text) {
    var e = document.createElement(name);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  var svg = document.getElementById('net');
  var stage = document.querySelector('#network-view .stage');
  var root = svg.appendChild(svgEl('g'));
  var linkLayer = root.appendChild(svgEl('g', { class: 'links' }));
  // Cluster names sit over the edges, which their halo clears, but under the dots, so
  // a hovered or selected dot is never hidden; the hover labels read over everything.
  var clusterLayer = root.appendChild(svgEl('g', { class: 'clusters', 'aria-hidden': 'true' }));
  var nodeLayer = root.appendChild(svgEl('g', { class: 'nodes' }));
  var labelLayer = root.appendChild(svgEl('g', { class: 'labels' }));

  function clearSelection() {
    if (selectedNode === null) return;
    selectedNode = null;
    unhighlight();
    details.hidden = true;
    lede.hidden = false;
  }
  svg.addEventListener('click', clearSelection);

  function dimensions() { return { w: stage.clientWidth, h: stage.clientHeight }; }
  // (bx, by) are the baked canvas positions; fitLayout() scales them into the stage.
  var nodes = pubs.map(function(p, i) {
    return { i: i, slug: p.slug, title: p.title, bx: p.x, by: p.y, tr: !!p.tr };
  });
  var links = data.links.map(function(l) {
    var s = nodes[l.source], t = nodes[l.target];
    return { source: s, target: t, translation: !!(s.tr || t.tr), fallback: !!l.fb };
  });
  // Index-parallel to nodes and links, built once: an index is the only lookup.
  var nodeEls = [];
  var labelEls = [];
  var linkEls = [];
  var selectedNode = null;
  // A cluster name set on two lines, broken at the space that best balances them
  // (by characters, close enough for caps); a one-word name stays on one.
  function splitTitle(title) {
    var words = title.split(' ');
    if (words.length < 2) return [title];
    var best = 1, bestDiff = Infinity;
    for (var k = 1; k < words.length; k++) {
      var diff = Math.abs(words.slice(0, k).join(' ').length - words.slice(k).join(' ').length);
      if (diff < bestDiff) { best = k; bestDiff = diff; }
    }
    return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
  }
  // Each cluster's name sits at its members' barycentre.
  var clusters = (data.clusters || []).map(function(c) {
    return { title: c.title, lines: splitTitle(c.title), members: c.members.map(function(i) { return nodes[i]; }) };
  });
  var clusterEls = [];

  var neighborsByIdx = nodes.map(function() { return []; });
  links.forEach(function(l) {
    neighborsByIdx[l.source.i].push(l.target.i);
    neighborsByIdx[l.target.i].push(l.source.i);
  });

  function placeNodes() {
    links.forEach(function(l, k) {
      var line = linkEls[k];
      line.setAttribute('x1', l.source.x);
      line.setAttribute('y1', l.source.y);
      line.setAttribute('x2', l.target.x);
      line.setAttribute('y2', l.target.y);
    });
    nodes.forEach(function(n, i) {
      var t = 'translate(' + n.x + ',' + n.y + ')';
      nodeEls[i].setAttribute('transform', t);
      labelEls[i].setAttribute('transform', t);
    });
    placeClusters();
  }

  /* Fitted to the cluster's shape: every slot touching one of its own dots (above,
     below, beside, at the corners; above and below also slid to either side) or
     centred on a side of its bounding box, each at four distances, is scored and the cheapest wins. A dot under the name costs most,
     then a name already placed, then each edge it would cross. Dots and edges merely
     close to it cost a little, scaled by how close (CLUSTER_MARGIN), and so do other
     names (NAME_MARGIN), so a name keeps some air and names do not bunch up; a name that sits about as near another dot as its own cluster costs
     more, so it cannot be read as the neighbour's. Distance from the cluster's centre
     breaks the rest, so a name settles into a bay of its own cluster rather than out
     at a tip. Off the stage is ruled out. Prototyped offline against the baked layout
     at desktop size, where all eleven names land clear of every dot and edge. */
  var CLUSTER_GAP = 4;      // px between a dot's marker and the name's halo
  var CLUSTER_MARGIN = 8;   // px of air a name would like around it
  var NAME_MARGIN = 24;     // px a name would like between itself and another name
  function segmentHitsBox(a, b, box) {
    // Liang–Barsky: clip the segment against the box; any part left means a hit.
    var t0 = 0, t1 = 1, dx = b.x - a.x, dy = b.y - a.y;
    var p = [-dx, dx, -dy, dy];
    var q = [a.x - box.x0, box.x1 - a.x, a.y - box.y0, box.y1 - a.y];
    for (var i = 0; i < 4; i++) {
      if (p[i] === 0) { if (q[i] < 0) return false; continue; }
      var r = q[i] / p[i];
      if (p[i] < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
    return true;
  }
  function pointToBox(x, y, box) {
    return Math.hypot(Math.max(box.x0 - x, 0, x - box.x1), Math.max(box.y0 - y, 0, y - box.y1));
  }
  function pointToSegment(x, y, a, b) {
    var dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    var t = l2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0;
    return Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
  }
  function segmentToBox(a, b, box) {
    if (segmentHitsBox(a, b, box)) return 0;
    return Math.min(
      pointToSegment(box.x0, box.y0, a, b), pointToSegment(box.x1, box.y0, a, b),
      pointToSegment(box.x0, box.y1, a, b), pointToSegment(box.x1, box.y1, a, b),
      pointToBox(a.x, a.y, box), pointToBox(b.x, b.y, box));
  }
  function placeClusters() {
    if (!clusterEls.length) return;
    var dim = dimensions();
    var em = parseFloat(getComputedStyle(clusterEls[0]).fontSize);
    var placed = [];  // boxes of the names set so far
    // Fewest members first: a small cluster has the fewest slots to choose from.
    var order = clusters.map(function(c, k) { return k; });
    order.sort(function(a, b) { return clusters[a].members.length - clusters[b].members.length; });
    order.forEach(function(k) {
      var c = clusters[k];
      var half = Math.max.apply(null, c.lines.map(function(l) {
        return measureText(l, clusterEls[k]);
      })) / 2;
      var halfH = c.lines.length * 0.6 * em;  // lines are 1.2em apart, centred on y
      var cx = 0, cy = 0;
      c.members.forEach(function(n) { cx += n.x; cy += n.y; });
      cx /= c.members.length; cy /= c.members.length;
      var slide = Math.max(0, half - NODE_RADIUS);
      var x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      c.members.forEach(function(n) {
        x0 = Math.min(x0, n.x); x1 = Math.max(x1, n.x);
        y0 = Math.min(y0, n.y); y1 = Math.max(y1, n.y);
      });
      // Every dot of the cluster, plus the middle of each side of its bounding box,
      // which offers the centred slot above, below or beside the cluster as a whole.
      var anchors = c.members.map(function(n) { return { x: n.x, y: n.y }; }).concat([
        { x: (x0 + x1) / 2, y: y0, side: 'top' }, { x: (x0 + x1) / 2, y: y1, side: 'bottom' },
        { x: x0, y: (y0 + y1) / 2, side: 'left' }, { x: x1, y: (y0 + y1) / 2, side: 'right' }
      ]);
      var best = null;
      anchors.forEach(function(n) {
        [0, 4, 8, 12].forEach(function(extra) {
          var r = NODE_RADIUS + CLUSTER_GAP + extra, dg = r * 0.7;
          var offsets = n.side === 'top' ? [[0, -(r + halfH)]]
            : n.side === 'bottom' ? [[0, r + halfH]]
            : n.side === 'left' ? [[-(r + half), 0]]
            : n.side === 'right' ? [[r + half, 0]]
            : [
              [0, -(r + halfH)], [slide, -(r + halfH)], [-slide, -(r + halfH)],
              [0, r + halfH], [slide, r + halfH], [-slide, r + halfH],
              [r + half, 0], [-(r + half), 0],
              [dg + half, -(dg + halfH)], [-(dg + half), -(dg + halfH)],
              [dg + half, dg + halfH], [-(dg + half), dg + halfH]
            ];
          offsets.forEach(function(o) {
            var x = n.x + o[0], y = n.y + o[1];
            var box = { x0: x - half - 2, x1: x + half + 2, y0: y - halfH - 2, y1: y + halfH + 2 };
            if (box.x0 < 0 || box.x1 > dim.w || box.y0 < 0 || box.y1 > dim.h) return;
            var cost = Math.hypot(x - cx, y - cy) / 20;
            var own = Infinity, other = Infinity;
            nodes.forEach(function(m) {
              var d = pointToBox(m.x, m.y, box) - NODE_RADIUS;
              if (d < 0) cost += 50;
              else if (d < CLUSTER_MARGIN) cost += (CLUSTER_MARGIN - d) * 1.5;
              if (c.members.indexOf(m) !== -1) own = Math.min(own, d);
              else other = Math.min(other, d);
            });
            placed.forEach(function(b) {
              var gx = Math.max(b.x0 - box.x1, box.x0 - b.x1, 0);
              var gy = Math.max(b.y0 - box.y1, box.y0 - b.y1, 0);
              var g = Math.hypot(gx, gy);
              if (!gx && !gy) cost += 50;
              else if (g < NAME_MARGIN) cost += NAME_MARGIN - g;
            });
            links.forEach(function(l) {
              var d = segmentToBox(l.source, l.target, box);
              if (d === 0) cost += 6;
              else if (d < CLUSTER_MARGIN) cost += (CLUSTER_MARGIN - d) * 0.75;
            });
            if (other < own + 12) cost += 12;
            if (!best || cost < best.cost) best = { x: x, y: y, box: box, cost: cost };
          });
        });
      });
      if (!best) {  // nothing fits inside the stage: fall back to the centre
        best = { x: Math.max(half + 2, Math.min(dim.w - half - 2, cx)), y: cy };
        best.box = { x0: best.x - half, x1: best.x + half, y0: cy - halfH, y1: cy + halfH };
      }
      placed.push(best.box);
      var t = clusterEls[k];
      t.setAttribute('x', best.x);
      t.setAttribute('y', best.y);
      // A tspan's own x would otherwise keep each line at the old position.
      for (var s = t.firstChild; s; s = s.nextSibling) s.setAttribute('x', best.x);
    });
  }

  /* Uniform scale and centre (object-fit: contain), so markers, labels and strokes
     keep their pixel sizes. Labels stack upward in an overflow:hidden stage, so the
     graph is nudged down by LABEL_HEADROOM for the highest one — cheaper than raising
     FIT_MARGIN, which would reshuffle every node. */
  var LABEL_HEADROOM = 16;
  function fitLayout() {
    var dim = dimensions();
    var usableH = dim.h - LABEL_HEADROOM;
    var scale = Math.min(dim.w / CANVAS.w, usableH / CANVAS.h);
    var offX = (dim.w - CANVAS.w * scale) / 2;
    var offY = LABEL_HEADROOM + (usableH - CANVAS.h * scale) / 2;
    nodes.forEach(function(n) {
      n.x = offX + n.bx * scale;
      n.y = offY + n.by * scale;
    });
  }

  function select(n) {
    selectedNode = n;
    showDetails(n);
    highlight(n);
  }
  function wireNode(g, n) {
    g.addEventListener('mouseenter', function() {
      // The mouse takes over from the keyboard: only the hovered node stays lit.
      var active = document.activeElement;
      if (active && active !== g && active.classList.contains('node')) {
        active.blur();
      }
      setNodeHover(n.i, true);
    });
    g.addEventListener('mouseleave', function() { setNodeHover(n.i, false); });
    g.addEventListener('click', function(e) {
      e.stopPropagation();
      select(n);
    });
    // Keyboard parity: focus is hover, Enter/Space is click.
    g.addEventListener('focus', function() { setNodeHover(n.i, true); });
    g.addEventListener('blur', function() { setNodeHover(n.i, false); });
    g.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        select(n);
      } else if (e.key === 'Escape') {
        clearSelection();
      }
    });
  }

  // Drawn once, in array order; afterwards only coordinates move and classes toggle.
  function build() {
    fitLayout();

    links.forEach(function(l) {
      var line = svgEl('line', { class: 'link' });
      line.classList.toggle('translation', l.translation);
      line.classList.toggle('fallback', l.fallback);
      linkEls.push(linkLayer.appendChild(line));
    });

    nodes.forEach(function(n) {
      var g = svgEl('g', { class: 'node', tabindex: 0, role: 'button', 'aria-label': n.title });
      g.appendChild(svgEl('circle', { class: 'hit', r: 12 }));
      g.appendChild(svgEl('circle', { class: 'marker', r: NODE_RADIUS }));
      g.appendChild(svgEl('circle', { class: 'ring', r: NODE_RADIUS + 2 }));
      wireNode(g, n);
      nodeEls.push(nodeLayer.appendChild(g));
      labelEls.push(labelLayer.appendChild(svgEl('text')));
    });

    clusters.forEach(function(c) {
      var t = svgEl('text');
      // Two lines, centred on the barycentre: the first at -0.6em, the next 1.2em
      // below it (--lh-tight).
      c.lines.forEach(function(line, j) {
        var span = t.appendChild(svgEl('tspan', { dy: j ? '1.2em' : (-(c.lines.length - 1) * 0.6) + 'em' }));
        span.textContent = line;
      });
      clusterEls.push(clusterLayer.appendChild(t));
    });

    placeNodes();
  }

  /* Labels are measured in the live label's font, not counted in characters; a
     cluster name passes its own element, as it is set in caps and tracked. */
  var measureText = (function() {
    var ctx = document.createElement('canvas').getContext('2d'), fonts = new Map();
    return function(s, elRef) {
      var ref = elRef || labelEls[0];
      if (!ref) return 0;
      var f = fonts.get(ref.parentNode);
      if (!f) {
        var cs = getComputedStyle(ref);
        f = {
          font: cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily,
          caps: cs.textTransform === 'uppercase',
          track: parseFloat(cs.letterSpacing) || 0
        };
        fonts.set(ref.parentNode, f);
      }
      ctx.font = f.font;
      if (f.caps) s = s.toUpperCase();
      return ctx.measureText(s).width + f.track * s.length;
    };
  })();

  // A label line's widest, in CSS px (clamped again to the stage in setLabel).
  var LABEL_MAX_W = 230;
  var LINE_H = 13;

  // Wrapped once per title and budget; long titles gain lines, never an ellipsis.
  var titleLines = {};
  function wrapTitle(title, budget) {
    var key = budget + '|' + title;
    if (key in titleLines) return titleLines[key];
    // French punctuation after a space sticks to the word before it.
    var words = [];
    title.split(/\s+/).forEach(function(tok) {
      if (words.length && /^[:;?!»]+$/.test(tok)) words[words.length - 1] += ' ' + tok;
      else words.push(tok);
    });
    var n = words.length;
    // Width of words[i..j), measured joined so spaces and kerning count.
    var w = [];
    for (var i = 0; i < n; i++) {
      w.push([]);
      for (var j = i + 1; j <= n; j++) w[i].push(measureText(words.slice(i, j).join(' ')));
    }
    function width(i, j) { return w[i][j - i - 1]; }
    // The budget decides the line count (greedily), the balance below the breaks.
    var k = 1, cur = words[0];
    for (var g = 1; g < n; g++) {
      var cand = cur + ' ' + words[g];
      if (measureText(cand) > budget) { k++; cur = words[g]; } else { cur = cand; }
    }
    if (k <= 1) { titleLines[key] = [title]; return titleLines[key]; }
    /* Greedy strands a short word on the last line of a third of the titles, so the
       k lines are refilled for minimum raggedness (squared slack, by DP). */
    var INF = Infinity, dp = [], ch = [];
    for (var a = 0; a <= n; a++) {
      dp.push([]); ch.push([]);
      for (var b = 0; b <= k; b++) { dp[a].push(INF); ch[a].push(0); }
    }
    dp[n][0] = 0;
    for (var p = n - 1; p >= 0; p--) {
      for (var l = 1; l <= k; l++) {
        for (var q = p + 1; q <= n; q++) {
          var lw = width(p, q);
          // A lone overlong word still gets its line rather than a mid-word break.
          if (lw > budget && q > p + 1) break;
          if (dp[q][l - 1] === INF) continue;
          var slack = budget - lw, cost = slack * slack + dp[q][l - 1];
          if (cost < dp[p][l]) { dp[p][l] = cost; ch[p][l] = q; }
        }
      }
    }
    var lines = [], at = 0, left = k;
    while (left > 0) {
      var to = ch[at][left];
      lines.push(words.slice(at, to).join(' '));
      at = to; left--;
    }
    titleLines[key] = lines;
    return lines;
  }
  // Node hover and focus, and the neighbour rows that mirror them.
  function setNodeHover(idx, on) {
    nodeEls[idx].classList.toggle('hover', on);
    labelEls[idx].classList.toggle('hover', on);
    setLabel(labelEls[idx], on ? nodes[idx].title : '', nodes[idx]);
  }
  /* Always above the node, stacked upward (LABEL_HEADROOM pays for the height);
     sideways it slides back inside the stage rather than clip. At most one label
     shows, so none can collide. */
  function setLabel(textEl, title, n) {
    textEl.textContent = '';  // drops any tspans from the last title
    if (!title) return;
    var dim = dimensions();
    var lines = wrapTitle(title, Math.min(LABEL_MAX_W, dim.w * 0.42));
    var half = 0;
    lines.forEach(function(line) { half = Math.max(half, measureText(line)); });
    half /= 2;
    var dx = 0;
    if (n.x - half < 2) dx = 2 - (n.x - half);
    else if (n.x + half > dim.w - 2) dx = dim.w - 2 - (n.x + half);
    lines.forEach(function(line, i) {
      var tspan = svgEl('tspan', { x: dx, y: -12 - (lines.length - 1 - i) * LINE_H });
      tspan.textContent = line;
      textEl.appendChild(tspan);
    });
  }

  function highlight(d) {
    var neighbors = new Set(neighborsByIdx[d.i]);
    neighbors.add(d.i);
    nodes.forEach(function(n, i) {
      var near = neighbors.has(i);
      nodeEls[i].classList.toggle('dimmed', !near);
      nodeEls[i].classList.toggle('highlight', i === d.i);
      nodeEls[i].classList.toggle('connected', near && i !== d.i);
      labelEls[i].classList.toggle('dimmed', !near);
    });
    clusters.forEach(function(c, k) {
      clusterEls[k].classList.toggle('dimmed', c.members.indexOf(d) < 0);
    });
    links.forEach(function(l, k) {
      var touches = l.source.i === d.i || l.target.i === d.i;
      linkEls[k].classList.toggle('dimmed', !touches);
      linkEls[k].classList.toggle('highlight', touches);
    });
    // No pinned label: the selection's title is in the details panel.
  }
  function unhighlight() {
    nodeEls.forEach(function(g, i) {
      g.classList.remove('dimmed', 'highlight', 'connected');
      labelEls[i].classList.remove('dimmed');
      setLabel(labelEls[i], '');
    });
    clusterEls.forEach(function(t) { t.classList.remove('dimmed'); });
    linkEls.forEach(function(line) { line.classList.remove('dimmed', 'highlight'); });
  }

  var details = document.getElementById('network-details');
  var lede = document.querySelector('#network-view .lede');
  function showDetails(d) {
    lede.hidden = true;
    var pub = pubs[d.i];
    // The same `related` list the publication pages show, as node indices.
    var top = (pub.related || [])
      .map(function(r) { return [idxBySlug[r.slug], r.sim]; })
      .filter(function(t) { return t[0] != null; });
    // DOM calls, so textContent does the escaping.
    var parts = [cardFor(pub.slug)];
    if (top.length) {
      var box = el('div', 'neighbors');
      box.appendChild(el('h3', null, 'Three closest by embedding'));
      var ol = box.appendChild(el('ol'));
      top.forEach(function(t) {
        var j = t[0], s = t[1];
        var li = ol.appendChild(el('li'));
        // Floored, so a score just under STRONG_SIM never reads as clearing it.
        li.appendChild(el('span', 'sim', (Math.floor(s * 100) / 100).toFixed(2)));
        var body = li.appendChild(el('div', 'nb-body'));
        var a = body.appendChild(el('a', null, pubs[j].title));
        a.href = pubs[j].url;
        li.addEventListener('mouseenter', function() { setNodeHover(j, true); });
        li.addEventListener('mouseleave', function() { setNodeHover(j, false); });
      });
      parts.push(box);
    }
    details.replaceChildren(...parts);
    details.hidden = false;
  }

  build();

  // null means no filter. Misses leave the tab order and the accessibility tree too.
  function filter(slugs) {
    if (selectedNode && slugs && !slugs.has(selectedNode.slug)) clearSelection();
    nodes.forEach(function(n, i) {
      var shown = !slugs || slugs.has(n.slug);
      if (!shown) setNodeHover(i, false);
      nodeEls[i].classList.toggle('filtered-out', !shown);
      nodeEls[i].setAttribute('tabindex', shown ? 0 : -1);
      if (shown) nodeEls[i].removeAttribute('aria-hidden');
      else nodeEls[i].setAttribute('aria-hidden', 'true');
      labelEls[i].classList.toggle('filtered-out', !shown);
    });
    links.forEach(function(l, k) {
      var shown = !slugs || (slugs.has(l.source.slug) && slugs.has(l.target.slug));
      linkEls[k].classList.toggle('filtered-out', !shown);
    });
    clusters.forEach(function(c, k) {
      var shown = !slugs || c.members.some(function(n) { return slugs.has(n.slug); });
      clusterEls[k].classList.toggle('filtered-out', !shown);
    });
  }
  /* Re-fit whenever the stage changes size, whatever the cause (a column change, the
     view being shown, a resize while hidden). A hidden stage is 0×0 and is skipped. */
  new ResizeObserver(function() {
    var dim = dimensions();
    if (!dim.w || !dim.h) return;
    fitLayout();
    placeNodes();
    // A visible label needs its wrapping and edge offset refitted as well.
    nodes.forEach(function(n, i) {
      if (labelEls[i].textContent) setLabel(labelEls[i], n.title, n);
    });
  }).observe(stage);

  networkApi = { filter: filter, clearSelection: clearSelection };
}
