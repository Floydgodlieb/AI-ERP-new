/* Helder docs — visuals for build-plan.html. A classic script (module scripts do not load from file://).
   Registers Helder.viz['plan-graph'] (the dependency map, D3) and Helder.viz['plan-tower'] (progress as a
   3D structure, Three.js through Helder.three). Both read window.HELDER_PLAN through Helder.plan and
   follow the reader's ticks. Expects the globals d3 and THREE; without them the text fallback stays. */
(function () {
  'use strict';

  var H = window.Helder;
  if (!H || !H.viz || !H.plan) return;

  // ================================================================ pure helpers
  // No DOM, no libraries: these are asserted against plan-data.js in a node check.

  /** Index the plan: task ids in plan order, plus what each task needs and unlocks directly. */
  function buildGraph(plan) {
    var g = { ids: [], byId: {}, phaseOf: {}, needs: {}, unlocks: {} };
    plan.phases.forEach(function (phase, index) {
      phase.tasks.forEach(function (t) {
        g.ids.push(t.id);
        g.byId[t.id] = t;
        g.phaseOf[t.id] = index;
        g.unlocks[t.id] = [];
      });
    });
    g.ids.forEach(function (id) {
      // a dependency that names no task is dropped rather than drawn to nowhere
      g.needs[id] = (g.byId[id].deps || []).filter(function (d) { return g.byId[d]; });
      g.needs[id].forEach(function (d) { g.unlocks[d].push(id); });
    });
    return g;
  }

  /** Every id reachable from `id` along `links`, as a set { id: true }. `id` itself is not included. */
  function reach(links, id) {
    var seen = {}, stack = links[id].slice();
    while (stack.length) {
      var next = stack.pop();
      if (seen[next]) continue;
      seen[next] = true;
      links[next].forEach(function (n) { stack.push(n); });
    }
    return seen;
  }
  function upstream(g, id) { return reach(g.needs, id); }
  function downstream(g, id) { return reach(g.unlocks, id); }

  /** The longest chain of tasks that each need the one before. Returns one such chain (ties go to the
      task listed first) and how many chains are equally long. */
  function longestPath(g) {
    var memo = {};
    function chainTo(id) {
      if (memo[id]) return memo[id];
      var best = (memo[id] = { len: 1, prev: null, ways: 1 });
      g.needs[id].forEach(function (d) {
        var c = chainTo(d);
        if (c.len + 1 > best.len) { best.len = c.len + 1; best.prev = d; best.ways = c.ways; }
        else if (c.len + 1 === best.len) best.ways += c.ways;
      });
      return best;
    }
    var end = null, ties = 0;
    g.ids.forEach(function (id) {
      var c = chainTo(id);
      if (!end || c.len > memo[end].len) { end = id; ties = c.ways; }
      else if (c.len === memo[end].len) ties += c.ways;
    });
    var path = [];
    for (var id = end; id; id = memo[id].prev) path.unshift(id);
    return { path: path, ties: ties };
  }

  /** 'done', 'ready' (not done, and everything it needs is done) or 'waiting'. */
  function stateOf(g, id, isDone) {
    if (isDone(g.byId[id])) return 'done';
    return g.needs[id].every(function (d) { return isDone(g.byId[d]); }) ? 'ready' : 'waiting';
  }

  var GEO = { nodeW: 46, nodeH: 26, gapX: 8, gapY: 6, padX: 14, padY: 8, labelW: 96, headH: 28 };

  /** Swim-lane grid in viewBox units: phases are columns, lanes are rows. The tasks of one cell fill a
      mini-grid column by column, at most `maxRows` high, centred in the cell. */
  function layoutGraph(plan, maxRows) {
    var cells = {}, phaseCols = {}, laneRows = {};
    function shape(n) { var cols = Math.ceil(n / maxRows); return { cols: cols, rows: Math.ceil(n / cols) }; }
    function span(n, size, gap) { return n * size + (n - 1) * gap; }

    plan.phases.forEach(function (p) {
      p.tasks.forEach(function (t) {
        var key = p.id + '|' + t.lane;
        (cells[key] = cells[key] || []).push(t);
      });
    });
    plan.phases.forEach(function (p) {
      plan.lanes.forEach(function (l) {
        var ts = cells[p.id + '|' + l.id];
        if (!ts) return;
        var s = shape(ts.length);
        phaseCols[p.id] = Math.max(phaseCols[p.id] || 1, s.cols);
        laneRows[l.id] = Math.max(laneRows[l.id] || 1, s.rows);
      });
    });

    var x = GEO.labelW, y = GEO.headH;
    var phases = plan.phases.map(function (p) {
      var cols = phaseCols[p.id] || 1, w = span(cols, GEO.nodeW, GEO.gapX) + 2 * GEO.padX;
      x += w;
      return { id: p.id, title: p.title, x: x - w, w: w, cols: cols };
    });
    var lanes = plan.lanes.map(function (l) {
      var rows = laneRows[l.id] || 1, h = span(rows, GEO.nodeH, GEO.gapY) + 2 * GEO.padY;
      y += h;
      return { id: l.id, title: l.title, slot: l.slot, y: y - h, h: h, rows: rows };
    });

    var nodes = {};
    phases.forEach(function (col) {
      lanes.forEach(function (row) {
        var ts = cells[col.id + '|' + row.id];
        if (!ts) return;
        var s = shape(ts.length);
        var x0 = col.x + (col.w - span(s.cols, GEO.nodeW, GEO.gapX)) / 2;
        var y0 = row.y + (row.h - span(s.rows, GEO.nodeH, GEO.gapY)) / 2;
        ts.forEach(function (t, i) {
          nodes[t.id] = {
            id: t.id, phase: col, lane: row, w: GEO.nodeW, h: GEO.nodeH,
            x: x0 + Math.floor(i / s.rows) * (GEO.nodeW + GEO.gapX),
            y: y0 + (i % s.rows) * (GEO.nodeH + GEO.gapY)
          };
        });
      });
    });
    return { width: x, height: y, phases: phases, lanes: lanes, nodes: nodes };
  }

  /** How a line leaves box a and enters box b: 'across' (b is to the right), 'bow' (same column but not
      neighbours: it bulges left so it is not hidden behind the boxes between), else 'down' or 'up'. */
  function edgeRoute(a, b) {
    if (b.x - (a.x + a.w) >= GEO.gapX) return 'across';
    if (a.x === b.x && Math.abs(b.y - a.y) > a.h + GEO.gapY) return 'bow';
    return b.y > a.y ? 'down' : 'up';
  }

  var TOWER = { pitch: 1.1, block: 0.9, blockH: 0.46, storey: 0.8, drop: 3, gravity: 30, bounce: 0.3, turn: 0.1, tilt: 0.38 };

  /** One block per task: a storey per phase (P0 lowest), the phase's tasks on a centred grid, grouped by lane. */
  function towerLayout(plan) {
    var laneOrder = {}, blocks = [], maxCols = 1, maxRows = 1;
    plan.lanes.forEach(function (l, i) { laneOrder[l.id] = i; });
    plan.phases.forEach(function (p, storey) {
      var ts = p.tasks.slice().sort(function (a, b) { return laneOrder[a.lane] - laneOrder[b.lane]; });
      var cols = Math.ceil(Math.sqrt(ts.length)) || 1, rows = Math.ceil(ts.length / cols) || 1;
      maxCols = Math.max(maxCols, cols);
      maxRows = Math.max(maxRows, rows);
      ts.forEach(function (t, i) {
        blocks.push({
          id: t.id, storey: storey,
          x: ((i % cols) - (cols - 1) / 2) * TOWER.pitch,
          y: storey * TOWER.storey + TOWER.blockH / 2,
          z: (Math.floor(i / cols) - (rows - 1) / 2) * TOWER.pitch
        });
      });
    });
    return {
      blocks: blocks, height: plan.phases.length * TOWER.storey,
      halfW: maxCols * TOWER.pitch / 2, halfD: maxRows * TOWER.pitch / 2
    };
  }

  // exposed so the node check can assert them
  H.planViz = {
    buildGraph: buildGraph, upstream: upstream, downstream: downstream, longestPath: longestPath,
    stateOf: stateOf, layoutGraph: layoutGraph, edgeRoute: edgeRoute, towerLayout: towerLayout
  };

  // ================================================================ shared DOM bits

  var CSS = [
    '.plan-viz-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 20px;margin-bottom:4px}',
    '.plan-viz-hint{margin:0 0 10px}',
    '.plan-viz-scroll{overflow-x:auto;overscroll-behavior-x:contain;scroll-padding-left:112px;border:1px solid var(--border);border-radius:var(--radius-sm)}',
    '.plan-viz-inner{display:grid;min-width:960px}',
    '.plan-viz-inner>*{grid-area:1/1}',
    /* lane names: an HTML column laid over the left of the SVG, so it can stay put while the map scrolls */
    '.plan-viz-lanes{position:sticky;left:0;z-index:1;justify-self:start;background:var(--surface-1);border-right:1px solid var(--border)}',
    '.plan-viz-lane{position:absolute;left:0;right:0;display:flex;align-items:center;gap:7px;padding:0 6px 0 8px;border-top:1px solid var(--grid);font-size:.75rem;font-weight:600;line-height:1.2;color:var(--text-secondary)}',
    '.plan-viz-lane i{flex:none;align-self:stretch;width:4px;margin-block:8px;border-radius:2px}',
    '.plan-viz-svg .plan-viz-node{cursor:pointer}',
    '.plan-viz-node,.plan-viz-edge{transition:opacity .15s}',
    '@media (prefers-reduced-motion:reduce){.plan-viz-node,.plan-viz-edge{transition:none}}',
    '.plan-viz-hit{fill:transparent}',
    '.plan-viz-ring{fill:none;stroke:var(--text-primary);stroke-width:1.5;display:none}',
    '.plan-viz-node.is-sel .plan-viz-ring{display:inline}',
    '.plan-viz-box{fill:var(--surface-1);stroke:var(--border-strong);stroke-width:1}',
    '.plan-viz-node text{font-size:11px;font-weight:600;fill:var(--text-secondary);text-anchor:middle;font-variant-numeric:tabular-nums;pointer-events:none}',
    '.plan-viz-check{fill:none;stroke:var(--surface-1);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;display:none}',
    '.plan-viz-node.is-ready .plan-viz-box{stroke:var(--accent);stroke-width:2}',
    '.plan-viz-node.is-ready text{fill:var(--text-primary)}',
    '.plan-viz-node.is-done .plan-viz-box{fill:var(--text-primary);stroke:var(--text-primary)}',
    '.plan-viz-node.is-done text{fill:var(--surface-1)}',
    '.plan-viz-node.is-done .plan-viz-check{display:inline}',
    '.plan-viz-edge{fill:none;stroke:var(--text-muted);stroke-opacity:.5;stroke-width:1}',
    '.plan-viz-edge.is-on{stroke:var(--accent);stroke-opacity:1;stroke-width:2}',
    '.plan-viz-svg.is-tracing .plan-viz-node:not(.is-on){opacity:.3}',
    '.plan-viz-svg.is-tracing .plan-viz-edge:not(.is-on){opacity:.25}',
    'svg.plan-viz-key{flex:none;width:30px;height:18px}',
    '.plan-viz-panel{display:grid;gap:10px;margin-top:12px;padding:12px 14px;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--surface-2)}',
    '.plan-viz-panel>a{justify-self:start}',
    '.plan-viz-panel p{margin:0}',
    '.plan-viz-rel{display:grid;gap:10px 24px;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr))}',
    '.plan-viz-rel b{display:block;margin-bottom:4px;font-size:.74rem;letter-spacing:.06em;text-transform:uppercase;color:var(--text-muted)}',
    '.btn.plan-viz-chip{min-width:52px;min-height:40px;font-variant-numeric:tabular-nums}',
    '.plan-viz-table{margin-top:12px;max-height:70vh;overflow:auto}',
    '.plan-viz-table tbody th{font-weight:550}',
    '.plan-viz-stage{height:clamp(300px,46vh,460px);cursor:grab;user-select:none;-webkit-user-select:none}',
    '.plan-viz-stage.is-dragging{cursor:grabbing}',
    '.plan-viz-storey{position:absolute;left:0;top:0;transform:translate(-100%,-50%);padding-right:4px;font-size:.72rem;color:var(--text-secondary);white-space:nowrap;pointer-events:none;font-variant-numeric:tabular-nums}',
    '.plan-viz-storey b{margin-right:4px;font-weight:650;color:var(--text-primary)}',
    '.plan-viz-tower-foot{display:grid;gap:8px;margin-top:10px}',
    '.plan-viz-tower-foot p{margin:0}'
  ].join('\n');

  var styled = false;
  function injectStyle() {
    if (styled) return;
    styled = true;
    var s = document.createElement('style');
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function swatch(lane) { var i = el('i'); i.style.background = laneColor(lane); return i; }
  function laneColor(lane) { return 'var(--series-' + lane.slot + ')'; }
  function taskHref(id) { return '#task-' + id.replace('.', '-'); }
  function plain(s) { return String(s || '').replace(/`/g, ''); }   // plan text marks code with backticks
  function guarded(name, fn) {
    return function (root) {
      try { fn(root); } catch (e) { console.error('[helder] visual "' + name + '" failed', e); }
    };
  }

  var SIZE = { S: 'Small', M: 'Medium', L: 'Large' };
  var STATE = { done: 'Done', ready: 'Ready', waiting: 'Waiting' };
  var LEGEND = { done: 'Done', ready: 'Ready: everything it needs is done', waiting: 'Waiting' };
  var WIDE_AT = 1240;   // figure width (px) from which the wider, shorter layout fits without shrinking
  var uid = 0;

  // ================================================================ plan-graph: the dependency map

  function mountGraph(root) {
    if (typeof d3 === 'undefined') return;                       // keep the text fallback
    var plan = H.plan.data();
    if (!plan.phases.length || !plan.lanes.length) return;
    injectStyle();

    var g = buildGraph(plan), chain = longestPath(g);
    var laneOf = {}, edges = [], chainKeys = {};
    plan.lanes.forEach(function (l) { laneOf[l.id] = l; });
    g.ids.forEach(function (id) {
      g.needs[id].forEach(function (d) { edges.push({ from: d, to: id, key: d + '>' + id }); });
    });
    chain.path.forEach(function (id, i) { if (i) chainKeys[chain.path[i - 1] + '>' + id] = true; });
    var linkH = d3.linkHorizontal(), linkV = d3.linkVertical();

    var lay = null, wide = null, nodeSel = null, edgeSel = null, edgeEl = {};
    var states = {}, hovered = null, pinned = null, chainOn = false;

    // ---- shell (built detached; the fallback is only replaced once everything below has worked)

    var bar = el('div', 'plan-viz-bar');
    var chainSwitch = el('label', 'switch'), chainBox = el('input');
    chainBox.type = 'checkbox';
    chainSwitch.appendChild(chainBox);
    chainSwitch.appendChild(document.createTextNode('Show the longest chain'));
    var legend = el('div', 'legend'), legendText = {};
    ['done', 'ready', 'waiting'].forEach(function (state) {
      var item = el('span');
      var key = d3.select(item).append('svg').attr('class', 'plan-viz-key').attr('viewBox', '0 0 30 18').attr('aria-hidden', 'true')
        .append('g').attr('class', 'plan-viz-node is-' + state).attr('transform', 'translate(1,1)');
      key.append('rect').attr('class', 'plan-viz-box').attr('width', 28).attr('height', 16).attr('rx', 5);
      key.append('path').attr('class', 'plan-viz-check').attr('d', 'M9.5,8 l3,3 l6,-6.5');
      legendText[state] = item.appendChild(el('span'));
      legend.appendChild(item);
    });
    var tableBtn = el('button', 'btn sm', 'Show as table');
    tableBtn.type = 'button';
    bar.appendChild(chainSwitch);
    bar.appendChild(legend);
    bar.appendChild(tableBtn);

    var hint = el('p', 'plan-viz-hint small muted');
    hint.setAttribute('aria-live', 'polite');

    var scroll = el('div', 'plan-viz-scroll'), inner = el('div', 'plan-viz-inner'), laneCol = el('div', 'plan-viz-lanes');
    var svg = d3.select(inner).append('svg').attr('class', 'plan-viz-svg').attr('role', 'group')
      .attr('aria-label', 'Dependency map: ' + g.ids.length + ' tasks in ' + plan.phases.length + ' phases (columns) and '
        + plan.lanes.length + ' lanes (rows). Each task is a button.');
    inner.appendChild(laneCol);
    scroll.appendChild(inner);

    var panel = el('div', 'plan-viz-panel');
    panel.setAttribute('aria-live', 'polite');
    panel.tabIndex = -1;

    var tableWrap = el('div', 'tbl-wrap plan-viz-table'), stateCell = {};
    tableWrap.id = 'plan-viz-table-' + (++uid);
    tableWrap.hidden = true;
    tableWrap.appendChild(buildTable());
    tableBtn.setAttribute('aria-controls', tableWrap.id);
    tableBtn.setAttribute('aria-expanded', 'false');
    tableBtn.addEventListener('click', function () {
      tableWrap.hidden = !tableWrap.hidden;
      tableBtn.setAttribute('aria-expanded', String(!tableWrap.hidden));
      tableBtn.textContent = tableWrap.hidden ? 'Show as table' : 'Hide the table';
    });

    chainBox.addEventListener('change', function () {
      chainOn = chainBox.checked;
      if (chainOn) { pinned = null; renderPanel(); }
      applyFocus();
      setHint();
      if (chainOn) drawChain();
    });

    draw(root.clientWidth >= WIDE_AT);
    refreshStates();
    applyFocus();
    setHint();
    renderPanel();

    root.textContent = '';
    [bar, hint, scroll, panel, tableWrap].forEach(function (n) { root.appendChild(n); });

    H.plan.onChange(guarded('plan-graph', function () { refreshStates(); }));
    H.onResize(root, function (w) {
      if ((w >= WIDE_AT) === wide) return;
      draw(w >= WIDE_AT);
      refreshStates();
      applyFocus();
    });

    // ---- drawing

    function phaseOf(id) { return plan.phases[g.phaseOf[id]]; }

    function edgePath(a, b) {
      var route = edgeRoute(a, b), ay = a.y + a.h / 2, by = b.y + b.h / 2, ax = a.x + a.w / 2, bx = b.x + b.w / 2;
      if (route === 'across') return linkH({ source: [a.x + a.w, ay], target: [b.x, by] });
      if (route === 'bow') {
        var out = 8 + 4 * Math.round(Math.abs(by - ay) / (a.h + GEO.gapY));
        return 'M' + a.x + ',' + ay + 'C' + (a.x - out) + ',' + ay + ' ' + (b.x - out) + ',' + by + ' ' + b.x + ',' + by;
      }
      return route === 'down'
        ? linkV({ source: [ax, a.y + a.h], target: [bx, b.y] })
        : linkV({ source: [ax, a.y], target: [bx, b.y + b.h] });
    }

    function draw(isWide) {
      wide = isWide;
      lay = layoutGraph(plan, isWide ? 3 : 4);
      inner.style.maxWidth = lay.width + 'px';
      svg.attr('viewBox', '0 0 ' + lay.width + ' ' + lay.height).selectAll('*').remove();

      var chrome = svg.append('g').attr('aria-hidden', 'true');
      chrome.append('g').selectAll('line').data(lay.lanes).join('line').attr('class', 'gridline')
        .attr('x1', 0).attr('x2', lay.width).attr('y1', function (l) { return l.y; }).attr('y2', function (l) { return l.y; });
      chrome.append('g').selectAll('line').data(lay.phases.slice(1)).join('line').attr('class', 'gridline')
        .attr('y1', 0).attr('y2', lay.height).attr('x1', function (p) { return p.x; }).attr('x2', function (p) { return p.x; });
      svg.append('g').selectAll('text').data(lay.phases).join('text').attr('class', 'lbl')
        .attr('x', function (p) { return p.x + p.w / 2; }).attr('y', GEO.headH / 2).attr('dy', '0.35em').attr('text-anchor', 'middle')
        .text(function (p) { return p.id; })
        .append('title').text(function (p) { return p.id + ' ' + p.title; });

      edgeEl = {};
      edgeSel = svg.append('g').attr('aria-hidden', 'true').selectAll('path')
        .data(edges.filter(function (e) { return lay.nodes[e.from] && lay.nodes[e.to]; })).join('path')
        .attr('class', 'plan-viz-edge')
        .attr('d', function (e) { return edgePath(lay.nodes[e.from], lay.nodes[e.to]); })
        .each(function (e) { edgeEl[e.key] = this; });

      nodeSel = svg.append('g').selectAll('g')
        .data(g.ids.filter(function (id) { return lay.nodes[id]; })).join('g')
        .attr('class', 'plan-viz-node').attr('tabindex', 0).attr('role', 'button')
        .attr('transform', function (id) { return 'translate(' + lay.nodes[id].x + ',' + lay.nodes[id].y + ')'; })
        // a touch that starts a scroll should not flash the trace; a tap still gets it through focus
        .on('pointerenter', function (ev, id) { if (ev.pointerType !== 'touch') { hover(id); showTip(ev, id); } })
        .on('pointermove', function (ev) { H.tip.move(ev); })
        .on('pointerleave', function () { hover(null); H.tip.hide(); })
        .on('focus', function (ev, id) { hover(id); showTip(this, id); })
        .on('blur', function () { hover(null); H.tip.hide(); })
        .on('click', function (ev, id) { pin(pinned === id ? null : id); })
        .on('keydown', function (ev, id) {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pin(pinned === id ? null : id); }
          else if (ev.key === 'Escape') pin(null);
        });
      nodeSel.append('rect').attr('class', 'plan-viz-hit')     // the hit area includes the gap around the box
        .attr('x', -GEO.gapX / 2).attr('y', -GEO.gapY / 2).attr('width', GEO.nodeW + GEO.gapX).attr('height', GEO.nodeH + GEO.gapY);
      nodeSel.append('rect').attr('class', 'plan-viz-ring')
        .attr('x', -3).attr('y', -3).attr('width', GEO.nodeW + 6).attr('height', GEO.nodeH + 6).attr('rx', 9);
      nodeSel.append('rect').attr('class', 'plan-viz-box').attr('width', GEO.nodeW).attr('height', GEO.nodeH).attr('rx', 6);
      nodeSel.append('rect').attr('x', 4).attr('y', 5).attr('width', 3).attr('height', GEO.nodeH - 10).attr('rx', 1.5)
        .style('fill', function (id) { return laneColor(lay.nodes[id].lane); });
      nodeSel.append('text').attr('y', GEO.nodeH / 2).attr('dy', '0.35em').text(function (id) { return id; });
      nodeSel.append('path').attr('class', 'plan-viz-check')
        .attr('d', 'M' + (GEO.nodeW - 13) + ',' + (GEO.nodeH / 2) + ' l3,3 l5.5,-6');

      laneCol.textContent = '';
      laneCol.style.width = (GEO.labelW / lay.width * 100) + '%';
      lay.lanes.forEach(function (l) {
        var row = el('div', 'plan-viz-lane');
        row.style.top = (l.y / lay.height * 100) + '%';
        row.style.height = (l.h / lay.height * 100) + '%';
        row.appendChild(swatch(l));
        row.appendChild(el('span', null, l.title));
        laneCol.appendChild(row);
      });
    }

    // ---- state (done / ready / waiting)

    function stateText(id) {
      if (states[id] === 'done') return 'Done';
      if (states[id] === 'ready') return 'Ready to start';
      return 'Waiting for ' + g.needs[id].filter(function (d) { return states[d] !== 'done'; }).join(', ');
    }

    function refreshStates() {
      var before = states, count = { done: 0, ready: 0, waiting: 0 };
      states = {};
      g.ids.forEach(function (id) { states[id] = stateOf(g, id, H.plan.isDone); count[states[id]]++; });

      nodeSel
        .classed('is-done', function (id) { return states[id] === 'done'; })
        .classed('is-ready', function (id) { return states[id] === 'ready'; })
        .attr('aria-label', function (id) {
          var t = g.byId[id];
          return 'Task ' + id + ': ' + t.title + '. ' + phaseOf(id).id + ', ' + laneOf[t.lane].title + '. ' + stateText(id) + '.';
        });
      // the id moves left to make room for the check mark
      nodeSel.select('text').attr('x', function (id) { return states[id] === 'done' ? 20.5 : (7 + GEO.nodeW) / 2; });
      if (!H.reduced()) {
        nodeSel.filter(function (id) { return states[id] === 'done' && before[id] && before[id] !== 'done'; })
          .select('.plan-viz-check').attr('stroke-dasharray', 13).attr('stroke-dashoffset', 13)
          .transition().duration(400).attr('stroke-dashoffset', 0);
      }

      Object.keys(legendText).forEach(function (s) { legendText[s].textContent = LEGEND[s] + ' (' + count[s] + ')'; });
      g.ids.forEach(function (id) {
        stateCell[id].textContent = '';
        stateCell[id].appendChild(el('span', 'status' + (states[id] === 'done' ? ' good' : ''), STATE[states[id]]));
      });
      if (pinned) renderPanel();
    }

    // ---- tracing: what a task needs (upstream) and what it unlocks (downstream)

    function hover(id) { hovered = id; applyFocus(); }

    function pin(id, fromPanel) {
      pinned = id;
      applyFocus();
      renderPanel(true);
      if (fromPanel) panel.focus();   // the chip that was pressed is gone; keep the keyboard in the panel
    }

    function applyFocus() {
      var id = hovered || pinned, on = null, lit = function () { return false; };
      if (id) {
        var up = upstream(g, id), down = downstream(g, id);
        on = {};
        on[id] = true;
        Object.keys(up).concat(Object.keys(down)).forEach(function (k) { on[k] = true; });
        lit = function (e) {
          return ((e.to === id || up[e.to]) && up[e.from]) || ((e.from === id || down[e.from]) && down[e.to]);
        };
      } else if (chainOn) {
        on = {};
        chain.path.forEach(function (k) { on[k] = true; });
        lit = function (e) { return !!chainKeys[e.key]; };
      }
      svg.classed('is-tracing', !!on);
      nodeSel
        .classed('is-on', function (k) { return !!on && !!on[k]; })
        .classed('is-sel', function (k) { return k === pinned; })
        .attr('aria-pressed', function (k) { return String(k === pinned); });
      edgeSel.interrupt().classed('is-on', function (e) { return !!lit(e); });
    }

    function setHint() {
      if (!chainOn) {
        hint.textContent = 'Lines run from a task to the tasks that need it: left to right, or downwards within a phase. '
          + 'Hover or focus a task to trace what it needs and what it unlocks; click it to pin it.';
        return;
      }
      hint.textContent = 'Longest chain: ' + chain.path.length + ' tasks that each wait for the one before, so they cannot be done in parallel: '
        + chain.path.join(' → ') + '.'
        + (chain.ties > 1 ? ' ' + chain.ties + ' chains are this long; one is shown.' : '');
    }

    // draw the chain link by link, in order
    function drawChain() {
      if (H.reduced()) return;
      chain.path.forEach(function (id, i) {
        var path = i ? edgeEl[chain.path[i - 1] + '>' + id] : null;
        if (!path || !path.getTotalLength) return;
        var len = path.getTotalLength();
        d3.select(path).attr('stroke-dasharray', len).attr('stroke-dashoffset', len)
          .transition().delay((i - 1) * 70).duration(260).ease(d3.easeCubicOut).attr('stroke-dashoffset', 0)
          // a link still waiting for its turn is cancelled, not interrupted: clean up in all three cases
          .on('end interrupt cancel', function () { d3.select(this).attr('stroke-dasharray', null).attr('stroke-dashoffset', null); });
      });
    }

    function showTip(at, id) {
      var t = g.byId[id], lane = laneOf[t.lane];
      H.tip.show(at, t.id + ' ' + t.title, [
        { label: 'Lane', value: lane.title, color: laneColor(lane) },
        { label: 'Size', value: SIZE[t.size] || t.size },
        { label: 'State', value: stateText(id) },
        { label: 'Done when: ' + plain(t.doneWhen) }
      ]);
    }

    // ---- the pinned task, under the map

    function relBlock(label, ids, total, none) {
      var box = el('div');
      box.appendChild(el('b', null, label));
      if (!ids.length) { box.appendChild(el('span', 'small muted', none)); return box; }
      var row = box.appendChild(el('div', 'row'));
      ids.forEach(function (id) {
        var done = states[id] === 'done';
        var chip = el('button', 'btn sm plan-viz-chip', id + (done ? ' ✓' : ''));
        chip.type = 'button';
        chip.title = g.byId[id].title;
        chip.setAttribute('aria-label', 'Select task ' + id + ': ' + g.byId[id].title + ' (' + STATE[states[id]].toLowerCase() + ')');
        chip.addEventListener('click', function () { pin(id, true); });
        row.appendChild(chip);
      });
      if (total > ids.length) box.appendChild(el('span', 'small muted', total + ' tasks in all when you follow the lines to the end.'));
      return box;
    }

    function renderPanel(animate) {
      panel.textContent = '';
      if (!pinned) {
        panel.appendChild(el('p', 'small muted', 'No task pinned. Click a task in the map (or press Enter on it) to keep it here with what it needs and what it unlocks.'));
        return;
      }
      var t = g.byId[pinned], lane = laneOf[t.lane], phase = phaseOf(pinned);
      var head = panel.appendChild(el('div', 'spread'));
      head.appendChild(el('h4', null, t.id + ' ' + t.title));
      var clear = head.appendChild(el('button', 'btn sm', 'Unpin'));
      clear.type = 'button';
      clear.addEventListener('click', function () { pin(null); });

      var tags = panel.appendChild(el('div', 'row'));
      tags.appendChild(el('span', 'tag', phase.id + ' ' + phase.title));
      var laneTag = tags.appendChild(el('span', 'tag'));
      laneTag.appendChild(swatch(lane));
      laneTag.appendChild(document.createTextNode(lane.title));
      tags.appendChild(el('span', 'tag', 'Size: ' + (SIZE[t.size] || t.size).toLowerCase()));
      tags.appendChild(el('span', 'status' + (states[pinned] === 'done' ? ' good' : ''), stateText(pinned)));

      panel.appendChild(el('p', 'small', 'Done when: ' + plain(t.doneWhen)));
      var rel = panel.appendChild(el('div', 'plan-viz-rel'));
      rel.appendChild(relBlock('Needs', g.needs[pinned], Object.keys(upstream(g, pinned)).length, 'Nothing. It can start at any time.'));
      rel.appendChild(relBlock('Unlocks', g.unlocks[pinned], Object.keys(downstream(g, pinned)).length, 'Nothing. No other task waits for it.'));
      var go = panel.appendChild(el('a', 'btn sm primary', 'Go to task ' + t.id));
      go.href = taskHref(t.id);

      var M = window.Motion;
      if (animate && M && M.animate && !H.reduced()) M.animate(panel, { opacity: [0.4, 1], y: [6, 0] }, { duration: 0.25, ease: H.ease });
    }

    // ---- table twin

    function buildTable() {
      var table = el('table', 'tbl'), head = table.appendChild(el('thead')).appendChild(el('tr')), body = table.appendChild(el('tbody'));
      ['Task', 'Phase', 'Lane', 'Needs', 'Unlocks', 'State'].forEach(function (h) { head.appendChild(el('th', null, h)).scope = 'col'; });
      g.ids.forEach(function (id) {
        var t = g.byId[id], row = body.appendChild(el('tr')), name = row.appendChild(el('th'));
        name.scope = 'row';
        name.appendChild(el('a', null, id)).href = taskHref(id);
        name.appendChild(document.createTextNode(' ' + t.title));
        row.appendChild(el('td', null, phaseOf(id).id + ' ' + phaseOf(id).title));
        row.appendChild(el('td', null, laneOf[t.lane].title));
        row.appendChild(el('td', null, g.needs[id].join(', ') || '–'));
        row.appendChild(el('td', null, g.unlocks[id].join(', ') || '–'));
        stateCell[id] = row.appendChild(el('td'));
      });
      return table;
    }
  }

  // ================================================================ plan-tower: progress in 3D

  /** Builds the scene on a Helder.three context. Returns the callbacks Helder.three drives, plus sync(). */
  function towerScene(ctx, plan, lay) {
    var T3 = ctx.THREE, T = TOWER, stage = ctx.el;
    var byId = {}, laneOf = {};
    plan.lanes.forEach(function (l) { laneOf[l.id] = l; });
    plan.phases.forEach(function (p) { p.tasks.forEach(function (t) { byId[t.id] = t; }); });

    var tower = new T3.Group();
    tower.position.y = -lay.height / 2;                 // the camera looks at the origin: put the middle there
    ctx.scene.add(tower);
    ctx.scene.add(new T3.AmbientLight(0xffffff, 1.9));
    var sun = new T3.DirectionalLight(0xffffff, 2);
    sun.position.set(4, 9, 6);
    ctx.scene.add(sun);

    var box = new T3.BoxGeometry(T.block, T.blockH, T.block), wire = new T3.EdgesGeometry(box);
    var ghostFill = new T3.MeshBasicMaterial({ transparent: true, opacity: 0.1, depthWrite: false });
    var ghostLine = new T3.LineBasicMaterial({ transparent: true, opacity: 0.6 });
    var plateFill = new T3.MeshBasicMaterial({ transparent: true, opacity: 0.35, depthWrite: false });
    var pickLine = new T3.LineBasicMaterial();
    var solid = {};
    plan.lanes.forEach(function (l) { solid[l.id] = new T3.MeshLambertMaterial(); });
    function paint() {
      ghostFill.color.copy(ctx.color('--text-muted'));
      ghostLine.color.copy(ctx.color('--text-muted'));
      plateFill.color.copy(ctx.color('--axis'));
      pickLine.color.copy(ctx.color('--text-primary'));
      plan.lanes.forEach(function (l) { solid[l.id].color.copy(ctx.color('--series-' + l.slot)); });
    }
    paint();

    var plate = new T3.BoxGeometry(lay.halfW * 2 + 0.3, 0.04, lay.halfD * 2 + 0.3);
    plan.phases.forEach(function (p, i) {
      var floor = new T3.Mesh(plate, plateFill);
      floor.position.y = i * T.storey - 0.03;
      tower.add(floor);
    });

    var meshes = [];
    var blocks = lay.blocks.map(function (b) {
      var mesh = new T3.Mesh(box, ghostFill), edge = new T3.LineSegments(wire, ghostLine);
      mesh.position.set(b.x, b.y, b.z);
      mesh.add(edge);
      tower.add(mesh);
      meshes.push(mesh);
      var block = { task: byId[b.id], mesh: mesh, edge: edge, restY: b.y, done: null, wait: -1, off: 0, v: 0 };
      mesh.userData.block = block;
      return block;
    });
    var pickBox = new T3.LineSegments(wire, pickLine);
    pickBox.scale.setScalar(1.1);
    pickBox.visible = false;
    tower.add(pickBox);

    // storey labels: HTML over the canvas, to the left of the tower
    var labels = plan.phases.map(function (p) {
      var d = stage.appendChild(el('div', 'plan-viz-storey'));
      d.appendChild(el('b', null, p.id));
      return { el: d, count: d.appendChild(document.createTextNode('')) };
    });

    function setSolid(b, on) {
      b.mesh.material = on ? solid[b.task.lane] : ghostFill;
      b.edge.visible = !on;
    }

    /** Bring the blocks in line with the ticks. A task that became done drops in; `first` staggers the opening. */
    function sync(first) {
      var nth = 0;
      blocks.forEach(function (b) {
        var done = H.plan.isDone(b.task);
        if (done === b.done) return;
        b.done = done; b.wait = -1; b.off = 0; b.v = 0;
        b.mesh.position.y = b.restY;
        if (done && !ctx.reduced) b.wait = first ? 0.25 + 0.07 * nth++ : 0;   // stays a ghost until its turn
        else setSolid(b, done);
      });
      H.plan.stats().phases.forEach(function (s, i) { if (labels[i]) labels[i].count.nodeValue = s.done + '/' + s.total; });
      ctx.invalidate();
    }

    var yaw = 0.6, drag = null, shown = null, holdUntil = 0;

    function update(t, dt) {
      blocks.forEach(function (b) {
        if (b.wait >= 0) {
          b.wait -= dt;
          if (ctx.reduced || b.wait < 0) { b.wait = -1; setSolid(b, true); b.off = ctx.reduced ? 0 : T.drop; b.v = 0; }
        }
        if (b.off > 0 || b.v !== 0) {
          if (ctx.reduced) { b.off = 0; b.v = 0; }
          else {
            b.v -= T.gravity * dt;
            b.off += b.v * dt;
            if (b.off <= 0) { b.off = 0; b.v = Math.abs(b.v) * T.bounce; if (b.v < 0.6) b.v = 0; }   // a small bounce, then rest
          }
          b.mesh.position.y = b.restY + b.off;
        }
      });
      if (holdUntil && t > holdUntil) { holdUntil = 0; showBlock(null, null); }   // a tapped tooltip does not stay forever
      if (!ctx.reduced && !drag && !ctx.pointer.inside && !holdUntil) yaw += dt * T.turn;
      tower.rotation.y = yaw;
    }

    var probe = new T3.Vector3();
    function resize(w, h) {
      var cam = ctx.camera, tan = Math.tan(cam.fov * Math.PI / 360);
      var radius = Math.hypot(lay.halfW, lay.halfD);       // the footprint's corner sweeps this circle as it turns
      var dist = Math.max((lay.height / 2 + 0.6) / tan, (radius + 1.5) / (tan * cam.aspect)) + radius;
      cam.position.set(0, Math.sin(T.tilt) * dist, Math.cos(T.tilt) * dist);
      cam.lookAt(0, 0, 0);
      cam.updateMatrixWorld();
      labels.forEach(function (l, i) {
        probe.set(-(radius + 0.35), i * T.storey + T.blockH / 2 - lay.height / 2, 0).project(cam);
        l.el.style.left = ((probe.x + 1) / 2 * w) + 'px';
        l.el.style.top = ((1 - probe.y) / 2 * h) + 'px';
      });
    }

    // ---- pointer: drag turns the tower, hover or tap names a block

    var ray = new T3.Raycaster(), ndc = new T3.Vector2();
    function pick(e) {
      var r = stage.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1));
      ray.setFromCamera(ndc, ctx.camera);
      var hit = ray.intersectObjects(meshes, false)[0];
      return hit ? hit.object.userData.block : null;
    }
    function showBlock(e, b) {
      if (b === shown) { if (b) H.tip.move(e); return; }
      shown = b;
      pickBox.visible = !!b;
      if (b) {
        var lane = laneOf[b.task.lane];
        pickBox.position.set(b.mesh.position.x, b.restY, b.mesh.position.z);
        H.tip.show(e, b.task.id + ' ' + b.task.title, [
          { label: lane.title, color: laneColor(lane) },
          { label: b.done ? 'Done' : 'Open' }
        ]);
      } else H.tip.hide();
      ctx.invalidate();
    }
    function endDrag() { drag = null; stage.classList.remove('is-dragging'); }

    stage.addEventListener('pointerdown', function (e) {
      if (e.button) return;
      drag = { x: e.clientX, yaw: yaw, moved: false };
    });
    stage.addEventListener('pointermove', function (e) {
      if (!drag) { holdUntil = 0; showBlock(e, pick(e)); return; }
      var dx = e.clientX - drag.x;
      if (!drag.moved) {
        if (Math.abs(dx) < 5) return;
        drag.moved = true;
        holdUntil = 0;
        stage.classList.add('is-dragging');
        showBlock(e, null);
        try { stage.setPointerCapture(e.pointerId); } catch (err) { /* the drag still works inside the stage */ }
      }
      yaw = drag.yaw + dx * 0.01;
      ctx.invalidate();
    });
    stage.addEventListener('pointerup', function (e) {
      var tapped = drag && !drag.moved;
      endDrag();
      if (!tapped || e.pointerType === 'mouse') return;
      showBlock(e, pick(e));
      holdUntil = shown ? performance.now() / 1000 + 4 : 0;   // hold still while the tooltip is up
    });
    stage.addEventListener('pointercancel', endDrag);
    stage.addEventListener('pointerleave', function (e) { if (e.pointerType === 'mouse') showBlock(e, null); });
    stage.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      yaw += e.key === 'ArrowLeft' ? -0.3 : 0.3;
      ctx.invalidate();
    });

    sync(true);
    return { update: update, resize: resize, theme: paint, sync: sync };
  }

  function mountTower(root) {
    if (!H.three || typeof THREE === 'undefined') return;        // keep the text fallback
    var plan = H.plan.data();
    if (!plan.phases.length || !plan.lanes.length) return;
    injectStyle();

    var fallback = Array.prototype.slice.call(root.childNodes);
    var stage = el('div', 'three plan-viz-stage'), api = null, ctx = null;
    stage.tabIndex = 0;
    stage.setAttribute('role', 'img');
    stage.setAttribute('aria-label', 'Progress tower: one block per task on ' + plan.phases.length + ' storeys, '
      + plan.phases[0].id + ' at the bottom and ' + plan.phases[plan.phases.length - 1].id
      + ' at the top. Done tasks are solid blocks, open tasks are outlines. The left and right arrow keys turn it.');
    root.appendChild(stage);
    try {
      ctx = H.three(stage, function (c) { api = towerScene(c, plan, towerLayout(plan)); return api; });
    } catch (e) { console.error('[helder] visual "plan-tower" failed', e); ctx = null; }
    if (!ctx || !api) { root.removeChild(stage); return; }       // no WebGL: the fallback stays
    fallback.forEach(function (n) { root.removeChild(n); });

    var foot = root.appendChild(el('div', 'plan-viz-tower-foot'));
    var summary = foot.appendChild(el('p', 'small muted'));
    summary.setAttribute('aria-live', 'polite');
    var legend = foot.appendChild(el('div', 'legend'));
    plan.lanes.forEach(function (l) {
      var item = legend.appendChild(el('span'));
      item.appendChild(swatch(l));
      item.appendChild(document.createTextNode(l.title));
    });
    function tell() {
      var s = H.plan.stats();
      summary.textContent = s.done + ' of ' + s.total + ' blocks are solid: those tasks are done. Outlined blocks are still open. '
        + 'Drag to turn the tower; hover or tap a block to see its task.';
    }
    tell();
    H.plan.onChange(guarded('plan-tower', function () { api.sync(); tell(); }));
  }

  H.viz['plan-graph'] = guarded('plan-graph', mountGraph);
  H.viz['plan-tower'] = guarded('plan-tower', mountTower);
})();
