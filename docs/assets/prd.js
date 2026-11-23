/* Helder docs: the four visuals of prd.html that are not demos (the demos are in demos.js).
   Registers Helder.viz['prd-fields'], ['prd-patterns'], ['prd-day'] and ['prd-scope'] (see the visual registry
   in site.js). A classic script that needs site.js and d3.

   Each visual reads its content from the HTML that is already inside its mount and only rearranges it.
   So without d3, without JavaScript and on paper the same content is there as plain text, and the text on
   the page has one source. Motion is optional: without it, or with reduced motion, nothing animates. */
(function () {
  'use strict';

  var H = window.Helder;
  if (!H || !H.viz) { console.error('[helder] prd.js needs assets/site.js to be loaded first'); return; }
  var M = window.Motion;

  // ---------------------------------------------------------------- small helpers

  function canAnimate() { return !!(M && M.animate) && !H.reduced(); }
  function arr(list) { return Array.prototype.slice.call(list); }
  function h(tag, attrs, kids) {
    var el = document.createElement(tag), k;
    for (k in attrs || {}) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    (kids || []).forEach(function (c) { if (c != null) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }
  /** A segmented control. Returns { el, set(value) }; set() only moves the highlight, it does not call onChange. */
  function seg(label, options, value, onChange) {
    var buttons = options.map(function (o) {
      return h('button', { type: 'button', 'aria-pressed': String(o.value === value), text: o.label,
        onclick: function () { set(o.value); onChange(o.value); } });
    });
    function set(v) { buttons.forEach(function (b, i) { b.setAttribute('aria-pressed', String(options[i].value === v)); }); }
    return { el: h('div', { class: 'seg', role: 'group', 'aria-label': label }, buttons), set: set };
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  // ---------------------------------------------------------------- 1. fields typed: by hand against one approval

  var HEADER = ['Supplier', 'Invoice number', 'Invoice date', 'Due date'];
  var PER_LINE = ['description', 'quantity', 'unit price', 'cost account', 'VAT rate'];
  /** Every field a person types to book a supplier bill with `lines` lines by hand. */
  function billFields(lines) {
    var out = HEADER.slice();
    for (var i = 1; i <= lines; i++) PER_LINE.forEach(function (f) { out.push('Line ' + i + ': ' + f); });
    return out;
  }
  H.prdModel = { billFields: billFields };
  console.assert(billFields(3).length === 19 && billFields(10).length === 54, '[helder] billFields counts are off');

  H.viz['prd-fields'] = function (el) {
    if (typeof d3 === 'undefined') return;              // keep the text that is already in the mount
    var n = 3, width = 0, S = 14, P = 18;               // square size and pitch in px
    var out = h('output');
    var range = h('input', { type: 'range', min: 1, max: 12, step: 1, value: n });
    var hand = h('div', { class: 'stat-value' }), handNote = h('div', { class: 'stat-note' });
    var live = h('p', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
    var box = h('div');
    var svg = d3.select(box).append('svg').attr('role', 'img');
    var lblA = svg.append('text').attr('class', 'lbl').attr('y', 12);
    var gA = svg.append('g');
    var lblB = svg.append('text').attr('class', 'lbl').text('With Helder: nothing typed, 1 approval');
    var gB = svg.append('g');
    var ok = svg.append('circle').attr('class', 'prd-sq-ok').attr('r', S / 2);
    ok.append('title').text('One approval by a person');

    function sentence(k) {
      return 'A bill with ' + plural(n, 'line', 'lines') + ': ' + k + ' fields typed by hand. With Helder: the same ' + k
        + ' fields are read and checked, nothing is typed and a person gives one approval, as long as every check passes.';
    }
    function place(g, fields, y0, cls, per, animate) {
      var sel = g.selectAll('rect').data(fields);
      sel.exit().remove();
      var ent = sel.enter().append('rect').attr('class', cls).attr('width', S).attr('height', S).attr('rx', 3);
      ent.append('title');
      if (animate && !H.reduced()) ent.attr('opacity', 0).transition().duration(220).delay(function (d, i) { return (i % 5) * 25; }).attr('opacity', 1);
      ent.merge(sel)
        .attr('x', function (d, i) { return 1 + (i % per) * P; })
        .attr('y', function (d, i) { return y0 + Math.floor(i / per) * P; })
        .select('title').text(function (d) { return d; });
    }
    function render(animate) {
      if (!width) return;
      var fields = billFields(n), k = fields.length;
      var per = Math.max(6, Math.floor((width - 2 + P - S) / P));
      var yA = 22, yB = yA + Math.ceil(k / per) * P + 30, height = yB + Math.ceil((k + 1) / per) * P + 2;
      svg.attr('viewBox', '0 0 ' + width + ' ' + height).attr('aria-label', sentence(k));
      lblA.text('By hand: ' + k + ' fields typed');
      lblB.attr('y', yB - 10);
      place(gA, fields, yA, 'prd-sq-hand', per, animate);
      place(gB, fields, yB, 'prd-sq-read', per, animate);
      ok.attr('cx', 1 + (k % per) * P + S / 2).attr('cy', yB + Math.floor(k / per) * P + S / 2);
      out.textContent = plural(n, 'line', 'lines');
      range.setAttribute('aria-valuetext', out.textContent);
      hand.textContent = String(k);
      handNote.textContent = 'fields: 4 at the top of the bill + ' + n + ' × 5 per line';
      live.textContent = sentence(k);
    }

    el.textContent = '';
    el.appendChild(h('div', { class: 'prd-fields-top' }, [
      h('label', { class: 'field' }, [h('span', {}, ['Lines on the bill', out]), range]),
      h('div', { class: 'stat' }, [h('div', { class: 'stat-label', text: 'Typed by hand' }), hand, handNote]),
      h('div', { class: 'stat' }, [h('div', { class: 'stat-label', text: 'With Helder' }), h('div', { class: 'stat-value', text: '1' }),
        h('div', { class: 'stat-note', text: 'approval, and nothing typed when every check passes' })])
    ]));
    el.appendChild(box);
    el.appendChild(h('div', { class: 'legend prd-legend' }, [
      h('span', {}, [h('i', { style: 'background:var(--series-2)' }), 'A field typed by a person']),
      h('span', {}, [h('i', { class: 'hollow' }), 'A field read by Helder and checked by code']),
      h('span', {}, [h('i', { class: 'round', style: 'background:var(--series-1)' }), 'One approval by a person'])
    ]));
    el.appendChild(live);
    range.addEventListener('input', function () { n = Number(range.value); render(true); });
    H.onResize(box, function (w) { width = w; render(false); });
  };

  // ---------------------------------------------------------------- 2. benchmark patterns: one dot per startup

  H.viz['prd-patterns'] = function (el) {
    if (typeof d3 === 'undefined') return;
    var total = Number(el.getAttribute('data-total')) || 0;
    var LABEL = { v1: 'In version 1', partly: 'Partly in version 1', later: 'Not in version 1' };
    var items = arr(el.children).map(function (li, i) {
      var strong = li.querySelector('strong');
      return { li: li, i: i, strong: strong, title: strong ? strong.textContent : '', status: li.getAttribute('data-in'),
        seen: (li.getAttribute('data-seen') || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean) };
    });
    // most widely seen first; ties keep the order of the research
    items.sort(function (a, b) { return d3.descending(a.seen.length, b.seen.length) || d3.ascending(a.i, b.i); });

    function toggle(d, quiet) {
      var open = d.body.hidden;
      d.body.hidden = !open;
      d.btn.setAttribute('aria-expanded', String(open));
      if (open && !quiet && canAnimate()) M.animate(d.body, { opacity: [0, 1], y: [-6, 0] }, { duration: 0.25, ease: H.ease });
    }

    items.forEach(function (d) {
      d.body = h('div', { class: 'prd-pat-body', id: 'prd-pat-' + d.i, hidden: true });
      if (d.strong) d.strong.remove();
      while (d.li.firstChild) d.body.appendChild(d.li.firstChild);
      d.body.appendChild(h('p', { class: 'row' }, [h('span', { class: 'prd-k', text: 'Seen at' })]
        .concat(d.seen.map(function (s) { return h('span', { class: 'tag', text: s }); }))));
      var dots = h('span', { class: 'prd-dots', 'aria-hidden': 'true' });
      d3.select(dots).selectAll('i').data(d3.range(total)).join('i').classed('on', function (j) { return j < d.seen.length; });
      d.btn = h('button', { class: 'prd-pat-btn', type: 'button', 'aria-expanded': 'false', 'aria-controls': d.body.id,
        onclick: function () { toggle(d); } }, [
        h('span', { class: 'prd-pat-name' }, [h('span', { class: 'prd-chev', 'aria-hidden': 'true' }), h('span', { text: d.title })]),
        h('span', { class: 'prd-pat-meta' }, [
          dots,
          h('span', { class: 'prd-pat-n', text: d.seen.length + ' of ' + total }),
          h('span', { class: 'tag' + (d.status === 'v1' ? ' must' : d.status === 'later' ? ' prd-later' : ''), text: LABEL[d.status] || '' })
        ])
      ]);
      d.li.appendChild(d.btn);
      d.li.appendChild(d.body);
      el.appendChild(d.li);                              // appending in sorted order moves the row to its place
    });
    el.classList.add('is-live');
    if (items.length) toggle(items[0], true);
  };

  // ---------------------------------------------------------------- 3. one day: who does each step

  H.viz['prd-day'] = function (el) {
    if (typeof d3 === 'undefined') return;
    var grid = el.querySelector('.prd-day'), steps = arr(el.querySelectorAll('li[data-lane]'));
    if (!grid || !steps.length) return;
    var LANES = [
      { id: 'helder', label: 'Helder prepares', short: 'Helder', x: 10, color: '--series-1' },
      { id: 'you', label: 'You decide', short: 'You', x: 32, color: '--series-2' },
      { id: 'books', label: 'The books', short: 'Books', x: 54, color: '--series-3' }
    ];
    var lane = {};
    LANES.forEach(function (l) { lane[l.id] = l; });
    function laneOf(li) { return li.getAttribute('data-lane'); }
    function count(id) { return steps.filter(function (li) { return laneOf(li) === id; }).length; }

    var show = 'all', anim = null, at = -1;               // at: while playing, how many steps have been reached
    var status = h('p', { class: 'prd-day-status', role: 'status', 'aria-live': 'polite' });
    var filter = seg('Show the steps of', [{ value: 'all', label: 'All ' + steps.length }]
      .concat(LANES.map(function (l) { return { value: l.id, label: l.short + ' (' + count(l.id) + ')' }; })), show,
      function (v) { stop(); setShow(v); });
    var playBtn = h('button', { class: 'btn', type: 'button', text: 'Play the day', onclick: play });
    playBtn.hidden = !canAnimate();                       // reduced motion: the day is simply all there

    function paint() {
      steps.forEach(function (li, i) {
        var dim = at >= 0 ? i >= at : show !== 'all' && laneOf(li) !== show;
        li.classList.toggle('is-dim', dim);
        li.classList.toggle('is-now', at >= 0 && i === at - 1);
        if (li.__node) li.__node.classList.toggle('is-dim', dim);
      });
    }
    function setShow(v) {
      show = v;
      filter.set(v);
      status.textContent = el.getAttribute('data-note-' + v) || '';
      paint();
    }
    function stop() {
      var a = anim;
      anim = null;
      at = -1;
      if (a) a.stop();
      status.setAttribute('aria-live', 'polite');
      playBtn.textContent = 'Play the day';
      paint();
    }
    function play() {
      if (anim) { stop(); setShow('all'); return; }       // the same button stops a running play
      setShow('all');
      status.setAttribute('aria-live', 'off');            // 15 quick lines would only talk over each other
      playBtn.textContent = 'Stop';
      anim = M.animate(0, steps.length, { duration: steps.length * 1.1, ease: 'linear',
        onUpdate: function (v) {
          var k = Math.min(steps.length, Math.floor(v) + 1);
          if (!anim || k === at) return;
          at = k;
          var li = steps[k - 1], title = li.querySelector('strong');
          status.textContent = 'Step ' + k + ' of ' + steps.length + ' · ' + lane[laneOf(li)].label + ': ' + (title ? title.textContent : '');
          paint();
        },
        onComplete: function () { if (anim) { stop(); setShow('all'); } } });
    }

    // one narrow drawing per moment: three rails, a dot per step on the rail of who does it, a line to the next step
    var rails = arr(el.querySelectorAll('ol')).map(function (ol) {
      return { ol: ol, svg: d3.select(ol).insert('svg', ':first-child').attr('class', 'prd-rails').attr('aria-hidden', 'true'),
        items: arr(ol.querySelectorAll('li[data-lane]')) };
    });
    var link = d3.linkVertical().x(function (p) { return p.x; }).y(function (p) { return p.y; });
    function draw() {
      rails.forEach(function (r) {
        var hgt = r.ol.offsetHeight;
        var pts = r.items.map(function (li) { return { x: lane[laneOf(li)].x, y: li.offsetTop + 12, lane: laneOf(li), li: li }; });
        r.svg.attr('width', 64).attr('height', hgt).selectAll('*').remove();
        r.svg.selectAll('line').data(LANES).join('line').attr('class', 'prd-rail')
          .attr('x1', function (l) { return l.x; }).attr('x2', function (l) { return l.x; }).attr('y1', 0).attr('y2', hgt);
        r.svg.selectAll('path').data(d3.pairs(pts)).join('path').attr('class', 'prd-link')
          .attr('d', function (pr) { return link({ source: pr[0], target: pr[1] }); });
        r.svg.selectAll('circle').data(pts).join('circle').attr('class', 'prd-node').attr('r', 6)
          .attr('data-lane', function (p) { return p.lane; })
          .attr('cx', function (p) { return p.x; }).attr('cy', function (p) { return p.y; })
          .each(function (p) { p.li.__node = this; });
      });
      paint();
    }

    el.insertBefore(h('div', { class: 'prd-day-bar' }, [
      filter.el, playBtn,
      h('div', { class: 'legend prd-legend' }, LANES.map(function (l) {
        return h('span', {}, [h('i', { class: 'round', style: 'background:var(' + l.color + ')' }), l.label]);
      }))
    ]), grid);
    el.insertBefore(status, grid);
    el.classList.add('prd-live');
    grid.classList.add('is-live');
    setShow('all');
    H.onResize(grid, draw);                               // a new width re-wraps the text, so the dots move
  };

  // ---------------------------------------------------------------- 4. scope map: areas by priority

  H.viz['prd-scope'] = function (el) {
    if (typeof d3 === 'undefined') return;
    var list = el.querySelector('.prd-stories');
    if (!list) return;
    var PRIOS = [{ id: 'must', label: 'Must' }, { id: 'should', label: 'Should' }, { id: 'later', label: 'Later' }];
    var stories = arr(list.children).map(function (li) { return { li: li, m: li.getAttribute('data-m'), p: li.getAttribute('data-p') }; });
    var areas = [];
    stories.forEach(function (s) { if (areas.indexOf(s.m) < 0) areas.push(s.m); });
    function count(m, p) { return stories.filter(function (s) { return (!m || s.m === m) && (!p || s.p === p); }).length; }

    var state = { m: areas[0] || null, p: 'all' }, rows = null;
    var head = h('p', { class: 'prd-scope-head', role: 'status', 'aria-live': 'polite' });
    var empty = h('p', { class: 'muted', hidden: true, text: 'No stories with this priority in this area.' });
    var prio = seg('Priority', [{ value: 'all', label: 'All (' + stories.length + ')' }]
      .concat(PRIOS.map(function (p) { return { value: p.id, label: p.label + ' (' + count(null, p.id) + ')' }; })), state.p,
      function (v) { state.p = v; apply(); });
    var allBtn = h('button', { class: 'btn', type: 'button', text: 'All areas', onclick: function () { state.m = null; apply(); } });
    var mapBox = h('div', { class: 'prd-map' });
    var svg = d3.select(mapBox).append('svg').attr('role', 'group')
      .attr('aria-label', 'Scope map. ' + areas.length + ' rows are the areas, three columns are the priorities, one dot is one story. Choose a row to list the stories of that area.');
    var left = h('div', { class: 'prd-scope-side' }, [h('div', { class: 'prd-scope-bar' }, [prio.el, allBtn]), mapBox]);
    var right = h('div', {}, [head, empty]);

    function apply() {
      var shown = 0;
      stories.forEach(function (s) {
        var on = (!state.m || s.m === state.m) && (state.p === 'all' || s.p === state.p);
        s.li.hidden = !on;
        if (on) shown++;
      });
      empty.hidden = shown > 0;
      allBtn.disabled = !state.m;
      var which = PRIOS.filter(function (p) { return p.id === state.p; })[0];
      head.textContent = (state.m || 'All areas') + ' · ' + (which ? which.label.toLowerCase() + ' only' : 'all priorities') + ' · ' + plural(shown, 'story', 'stories');
      if (!rows) return;
      rows.classed('on', function (m) { return m === state.m; })
        .attr('aria-pressed', function (m) { return String(m === state.m); });
      svg.selectAll('circle.prd-dot').classed('off', function () { return state.p !== 'all' && this.getAttribute('data-p') !== state.p; });
    }
    function pick(m) {
      state.m = state.m === m ? null : m;
      apply();
      // stacked layout (phone): the stories sit below the map, so bring them into view
      if (right.offsetTop > left.offsetTop) head.scrollIntoView({ block: 'start', behavior: H.reduced() ? 'auto' : 'smooth' });
    }
    function draw(w) {
      var LABEL = 112, ROW = 44, HEAD = 26, col = (w - LABEL) / PRIOS.length; // ROW: a row is a touch target, 40 px of it can be hit
      svg.attr('viewBox', '0 0 ' + w + ' ' + (HEAD + areas.length * ROW)).selectAll('*').remove();
      svg.selectAll('text.prd-col').data(PRIOS).join('text').attr('class', 'prd-col').attr('text-anchor', 'middle')
        .attr('x', function (p, j) { return LABEL + (j + 0.5) * col; }).attr('y', 14).text(function (p) { return p.label; });
      rows = svg.selectAll('g.prd-row').data(areas).join('g').attr('class', 'prd-row')
        .attr('transform', function (m, i) { return 'translate(0,' + (HEAD + i * ROW) + ')'; })
        .attr('role', 'button').attr('tabindex', 0)
        .attr('aria-label', function (m) {
          return m + ': ' + PRIOS.map(function (p) { return count(m, p.id) + ' ' + p.label.toLowerCase(); }).join(', ') + '. Show these stories.';
        })
        .on('click', function (e, m) { pick(m); })
        .on('keydown', function (e, m) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(m); } });
      rows.append('rect').attr('class', 'prd-row-bg').attr('x', 1).attr('y', 2).attr('width', Math.max(0, w - 2)).attr('height', ROW - 4).attr('rx', 8);
      rows.append('text').attr('x', 12).attr('y', ROW / 2).attr('dy', '0.32em').text(function (m) { return m; });
      rows.each(function (m) {
        var g = d3.select(this);
        PRIOS.forEach(function (p, j) {
          var n = count(m, p.id), cx = LABEL + (j + 0.5) * col;
          g.selectAll(null).data(d3.range(n)).join('circle').attr('class', 'prd-dot ' + p.id).attr('data-p', p.id).attr('r', 5)
            .attr('cx', function (k) { return cx + (k - (n - 1) / 2) * 15; }).attr('cy', ROW / 2);
        });
      });
      apply();
    }

    right.appendChild(list);                              // the stories written in the page stay the one list
    el.textContent = '';
    el.appendChild(h('div', { class: 'prd-scope-grid' }, [left, right]));
    el.classList.add('prd-live');
    apply();
    H.onResize(mapBox, draw);
  };
})();
