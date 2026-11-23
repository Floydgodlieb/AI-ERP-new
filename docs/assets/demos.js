/* Helder docs: the three interactive demos on prd.html.
   Registers Helder.viz.inbox, Helder.viz.command and Helder.viz.forecast (see the visual registry in site.js).
   A classic script that needs site.js. Motion and d3 are optional: without Motion nothing animates,
   without d3 the forecast keeps its text fallback.

   Everything here is a browser re-enactment with made-up figures. The real document pipeline lives in
   src/server/ai, posting in src/server/core and forecasting in src/shared/forecast.

   Part 1 is the model: pure functions without DOM access, exposed as Helder.demoModel so a node script
   can assert them. Part 2 builds the three demos. */
(function () {
  'use strict';

  var H = window.Helder;
  if (!H || !H.money) { console.error('[helder] demos.js needs assets/site.js to be loaded first'); return; }
  var money = H.money, fmt = H.fmt, eur = fmt.eur;
  var DAY = 86400000;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var TODAY = '2026-11-16'; // the demos' made-up "today" (a Monday)

  function sum(a) { return a.reduce(function (s, v) { return s + v; }, 0); }
  function isoMs(iso) { var p = iso.split('-'); return Date.UTC(+p[0], p[1] - 1, +p[2]); }
  function dm(ms) { var d = new Date(ms); return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()]; }
  function dmy(ms) { return dm(ms) + ' ' + new Date(ms).getUTCFullYear(); }
  function pctBp(bp) { return String(bp / 100).replace('.', ',') + '%'; }
  function qtyText(l) { return fmt.int(l.qtyMilli / 1000) + (l.unit ? ' ' + l.unit : ''); }

  // ================================================================ part 1: the model (no DOM)

  // ---------------------------------------------------------------- inbox: one purchase invoice

  var BILL = {
    supplier: 'Demo Bonen Import B.V.', number: 'DBI-2026-0871', issue: '2026-11-12', due: '2026-12-12',
    lines: [
      { desc: 'Green coffee', qtyMilli: 40000, unit: 'kg', price: 980, rateBp: 900, account: 'Inventory', stock: true },
      { desc: 'Packaging bags', qtyMilli: 500000, unit: 'pcs', price: 32, rateBp: 2100, account: 'Packaging costs' },
      { desc: 'Freight', qtyMilli: 1000, unit: '', price: 4500, rateBp: 2100, account: 'Freight costs' }
    ]
  };

  /** Line nets, then tax per rate on the summed base: the rule of computeTotals in src/server/core/documents.ts. */
  function totals(lines) {
    var nets = lines.map(function (l) { return money.lineNet(l.qtyMilli, l.price, 0); });
    var bases = {};
    lines.forEach(function (l, i) { bases[l.rateBp] = (bases[l.rateBp] || 0) + nets[i]; });
    var taxLines = Object.keys(bases).map(Number).sort(function (a, b) { return a - b; })
      .map(function (bp) { return { rateBp: bp, base: bases[bp], tax: money.taxOn(bases[bp], bp) }; });
    var net = sum(nets), tax = sum(taxLines.map(function (t) { return t.tax; }));
    return { nets: nets, taxLines: taxLines, net: net, tax: tax, gross: net + tax };
  }

  /** The purchase posting rule of docs/ARCHITECTURE.md 4.2: debit the line accounts and input VAT, credit creditors. */
  function billEntry(lines) {
    var t = totals(lines);
    var entry = lines.map(function (l, i) { return { account: l.account, debit: t.nets[i], credit: 0 }; });
    t.taxLines.forEach(function (x) { entry.push({ account: 'Input VAT ' + pctBp(x.rateBp), debit: x.tax, credit: 0 }); });
    entry.push({ account: 'Creditors', debit: 0, credit: t.gross });
    return entry;
  }

  /** Evidence in the product's four kinds (Evidence in src/shared/types.ts). `field` names the part of the document it is about. */
  function billEvidence(lines, statedGross, engine) {
    var t = totals(lines), diff = statedGross - t.gross;
    var sumText = 'Net ' + eur(t.net) + ' + VAT ' + eur(t.tax) + ' = ' + eur(t.gross);
    return [
      diff === 0
        ? { kind: 'check_ok', field: 'total', chip: 'Total adds up', text: sumText + ', the total on the document.' }
        : { kind: 'check_failed', field: 'total', chip: 'Total does not add up', text: sumText + ', but the document says ' + eur(statedGross) + ': ' + eur(Math.abs(diff)) + (diff > 0 ? ' too much.' : ' too little.') },
      { kind: 'check_ok', field: 'supplier', chip: 'Known supplier', text: 'Supplier recognised: it matches a contact that already exists.' },
      { kind: 'check_ok', field: 'number', chip: 'Not a duplicate', text: 'Not seen before: no earlier bill from this supplier carries this number.' },
      { kind: 'check_ok', field: 'iban', text: 'The bank account number (IBAN) has valid check digits.' },
      { kind: 'check_ok', field: 'vat', text: 'VAT recomputed per rate: ' + t.taxLines.map(function (x) { return pctBp(x.rateBp) + ' of ' + eur(x.base) + ' = ' + eur(x.tax); }).join('; ') + '.' },
      engine === 'rules'
        ? { kind: 'warning', chip: 'Read without a model', text: 'Read by the rule-based parser, without a language model. Look over the line descriptions.' }
        : { kind: 'info', text: 'Read by the local model, which can only fill in a fixed form. Every amount above was recomputed by plain code.' }
    ];
  }

  /** The product's rule (checkExtraction in src/server/ai/checks.ts): unsure when a check failed, check when
      something could not be verified, sure when every counted check passed. `info` items are not counted. */
  function certainty(ev) {
    var counted = ev.filter(function (e) { return e.kind !== 'info'; });
    var passed = counted.filter(function (e) { return e.kind === 'check_ok'; }).length;
    var level = !counted.length || counted.some(function (e) { return e.kind === 'check_failed'; }) ? 'unsure' : passed < counted.length ? 'check' : 'sure';
    return { level: level, passed: passed, counted: counted.length };
  }

  // ---------------------------------------------------------------- command bar: four known sentences

  var COMMANDS = [
    { id: 'invoice', lang: 'NL', text: 'Factureer Demo Café Zuid 24 x espresso 1 kg',
      gloss: 'Invoice Demo Café Zuid for 24 x espresso 1 kg',
      intent: { intent: 'create_sales_invoice', contact_name: 'Demo Café Zuid', lines: [{ description: 'espresso 1 kg', qty_milli: 24000, unit_price_cents: null }] } },
    { id: 'order', lang: 'NL', text: 'Bestel 60 kg groene koffie bij Demo Bonen Import',
      gloss: 'Order 60 kg of green coffee from Demo Bonen Import',
      intent: { intent: 'create_purchase_order', contact_name: 'Demo Bonen Import', lines: [{ description: 'groene koffie', qty_milli: 60000, unit_price_cents: null }] } },
    { id: 'vat', lang: 'EN', text: 'How much VAT do I owe this quarter?',
      intent: { intent: 'query', metric: 'vat_due', group_by: 'none', period: 'this_quarter' } },
    { id: 'overdue', lang: 'EN', text: 'Which customers still owe me money?',
      intent: { intent: 'query', metric: 'receivables', group_by: 'customer', period: 'none' } }
  ];
  var ESPRESSO = { sku: 'ESP-1KG', name: 'Espresso blend 1 kg', price: 1850, rateBp: 900 }; // made-up sales price
  var GREEN_PRICE = BILL.lines[0].price;

  function normalise(s) { return String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  /** The demo knows exactly four sentences; anything else returns null. */
  function matchCommand(text) {
    var n = normalise(text);
    return COMMANDS.filter(function (c) { return normalise(c.text) === n; })[0] || null;
  }
  function invoiceTotals(qtyMilli) {
    var net = money.lineNet(qtyMilli, ESPRESSO.price, 0), tax = money.taxOn(net, ESPRESSO.rateBp);
    return { net: net, tax: tax, gross: net + tax };
  }
  function orderTotal(qtyMilli) { return money.lineNet(qtyMilli, GREEN_PRICE, 0); }

  var VAT_BOXES = [ // made-up quarter so far; sales boxes are computed from a base, input tax is given
    { box: '1a', label: 'VAT on sales at 21%', base: 1230000, rateBp: 2100, lines: 18 },
    { box: '1b', label: 'VAT on sales at 9%', base: 8640000, rateBp: 900, lines: 131 },
    { box: '5b', label: 'Input tax ("voorbelasting"): VAT paid to suppliers', tax: -641235, lines: 63 }
  ];
  function vatAnswer() {
    var rows = VAT_BOXES.map(function (b) {
      return { box: b.box, label: b.label, tax: b.tax != null ? b.tax : money.taxOn(b.base, b.rateBp), lines: b.lines };
    });
    return { rows: rows, payable: sum(rows.map(function (r) { return r.tax; })), lines: sum(rows.map(function (r) { return r.lines; })) };
  }

  var OVERDUE = [ // made-up open sales invoices
    { customer: 'Demo Café Zuid', number: '2026-0388', due: '2026-10-17', open: 126440 },
    { customer: 'Demo Lunchroom Noord', number: '2026-0401', due: '2026-10-31', open: 61280 },
    { customer: 'Demo Hotel Oost', number: '2026-0409', due: '2026-11-07', open: 218000 }
  ];
  function overdueAnswer(today) {
    var rows = OVERDUE.map(function (o) {
      return { customer: o.customer, number: o.number, due: o.due, open: o.open, days: Math.round((isoMs(today) - isoMs(o.due)) / DAY) };
    }).filter(function (r) { return r.days > 0; });
    return { rows: rows, total: sum(rows.map(function (r) { return r.open; })) };
  }

  // ---------------------------------------------------------------- forecast: a toy weekly cash model

  var FC = { // every figure is made up; amounts in cents, one bucket per week
    start: isoMs(TODAY),
    weeks: 52,
    opening: 2500000,                                               // bank balance today
    openReceipts: [1040000, 980000, 1010000, 950000, 240000, 120000, 60000], // open sales invoices, by expected week
    openPayables: [610000, 580000, 180000, 60000],                  // open supplier bills, by due week
    weeklySales: 920000,                                            // an average week, including VAT
    season: [92, 90, 96, 100, 102, 98, 88, 86, 104, 108, 118, 126], // % of an average week, January..December
    marginBp: 3800,                                                 // share of sales left after paying for the goods
    receiptLag: 4,                                                  // weeks between a sale and its payment
    costLag: 2,                                                     // weeks between a sale and paying for its goods
    wages: 980000,                                                  // monthly, in the week of the 25th
    rent: 260000,                                                   // monthly, in the week of the 1st
    vat: [{ day: 76, amount: 640000 }, { day: 165, amount: 520000 }, { day: 257, amount: 560000 }, { day: 349, amount: 610000 }],
    hireCost: 390000,                                               // one extra person, monthly
    biggestShareBp: 1800,                                           // the biggest customer's share of sales
    bandWeek: 140000                                                // made-up one-week forecast error
  };
  var ZERO = { growthBp: 0, marginBp: 0, delayDays: 0, hire: false, investCents: 0, investWeek: 3, loseBiggest: false };

  function weekMs(t) { return FC.start + t * 7 * DAY; }
  /** Does week w contain the given day of the month? */
  function weekHasDay(w, dayOfMonth) {
    for (var d = 0; d < 7; d++) if (new Date(weekMs(w) + d * DAY).getUTCDate() === dayOfMonth) return true;
    return false;
  }
  function vatInWeek(w) {
    return sum(FC.vat.filter(function (v) { return Math.floor(v.day / 7) === w; }).map(function (v) { return v.amount; }));
  }
  /** Push every weekly amount `days` later. Receipts are taken as spread evenly over their week, and each
      amount is split exactly, so the total never changes as long as `len` is long enough to hold the tail. */
  function shiftLater(amounts, days, len) {
    var out = [], k = Math.floor(days / 7), r = days % 7, i;
    for (i = 0; i < len; i++) out.push(0);
    amounts.forEach(function (a, w) {
      var parts = money.allocate(a, [7 - r, r]);
      if (w + k < len) out[w + k] += parts[0];
      if (w + k + 1 < len) out[w + k + 1] += parts[1];
    });
    return out;
  }
  /** Bank balance at the start of week 0..n for a set of levers. balance[0] is today's balance. */
  function forecast(lv, n) {
    n = n || FC.weeks;
    var sales = [], due = [], balance = [FC.opening], w;
    for (w = 0; w < n; w++) {
      var s = money.mulDiv(FC.weeklySales, FC.season[new Date(weekMs(w)).getUTCMonth()], 100);
      s = money.mulDiv(s, 520000 + lv.growthBp * w, 520000);       // growth builds up evenly over the year
      if (lv.loseBiggest) s = money.mulDiv(s, 10000 - FC.biggestShareBp, 10000);
      sales.push(s);
      due.push((FC.openReceipts[w] || 0) + (w >= FC.receiptLag ? sales[w - FC.receiptLag] : 0));
    }
    var receipts = shiftLater(due, lv.delayDays, n);
    for (w = 0; w < n; w++) {
      var goods = w >= FC.costLag ? money.mulDiv(sales[w - FC.costLag], 10000 - FC.marginBp - lv.marginBp, 10000) : 0;
      var out = (FC.openPayables[w] || 0) + goods + vatInWeek(w)
        + (weekHasDay(w, 25) ? FC.wages + (lv.hire ? FC.hireCost : 0) : 0)
        + (weekHasDay(w, 1) ? FC.rent : 0)
        + (w === lv.investWeek ? lv.investCents : 0);
      balance.push(balance[w] + receipts[w] - out);
    }
    return { balance: balance, due: due, receipts: receipts };
  }
  /** Lowest point among the first n weeks. */
  function lowest(balance, n) {
    var t = 0;
    for (var i = 1; i <= n; i++) if (balance[i] < balance[t]) t = i;
    return { t: t, value: balance[t] };
  }
  /** First week that starts below zero, or -1 when the balance never does. */
  function runwayWeek(balance) {
    for (var t = 0; t < balance.length; t++) if (balance[t] < 0) return t;
    return -1;
  }
  /** Half-width of the uncertainty band: grows with the square root of the horizon, as summed weekly errors do. */
  function bandAt(t) { return Math.round(FC.bandWeek * Math.sqrt(t)); }

  H.demoModel = {
    BILL: BILL, totals: totals, billEntry: billEntry, billEvidence: billEvidence, certainty: certainty,
    COMMANDS: COMMANDS, matchCommand: matchCommand, invoiceTotals: invoiceTotals, orderTotal: orderTotal,
    vatAnswer: vatAnswer, overdueAnswer: overdueAnswer, TODAY: TODAY,
    FC: FC, ZERO: ZERO, forecast: forecast, shiftLater: shiftLater, weekHasDay: weekHasDay,
    lowest: lowest, runwayWeek: runwayWeek, bandAt: bandAt
  };

  // ================================================================ part 2: the demos

  var M = window.Motion, styled = false;
  var CSS = [
    '.demos-root{container-type:inline-size;display:grid;gap:16px;min-width:0}',
    '.demos-root .seg button{min-height:40px}',
    '.demos-bar{display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px}',
    '.demos-status{margin:0;min-height:1.5em;font-size:.88rem;color:var(--text-secondary)}',
    '.demos-note{margin:0;font-size:.82rem;color:var(--text-secondary);max-width:95ch}',
    '.demos-hint{margin:0;font-size:.86rem;color:var(--text-secondary)}',
    '.demos-cols{display:grid;gap:20px;align-items:start}',
    '@container (min-width:900px){.demos-cols{grid-template-columns:repeat(3,minmax(0,1fr))}}',
    '.demos-step,.demos-stack{display:grid;gap:10px;min-width:0;align-content:start}',
    '.demos-step-head{display:flex;align-items:center;gap:10px;font-weight:650}',
    '.demos-step-no{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;flex:none;background:var(--accent-wash);color:var(--accent-ink);font-size:.82rem;font-weight:700}',
    '.demos-empty{border:1px dashed var(--border-strong);border-radius:var(--radius-sm);padding:16px;color:var(--text-secondary);font-size:.9rem}',
    '.demos-paper{background:var(--surface-1);border:1px solid var(--border-strong);border-radius:6px;box-shadow:var(--shadow);padding:16px;display:grid;gap:12px;font-size:.88rem}',
    '.demos-top{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px 16px}',
    '.demos-root small{display:block;color:var(--text-secondary);font-size:.8rem;font-weight:400}',
    '.demos-f{border-radius:5px;padding:2px 5px;margin:-2px -5px;transition:background-color .25s,box-shadow .25s}',
    '.demos-f.is-on{background:var(--accent-wash);box-shadow:0 0 0 2px var(--accent)}',
    '.demos-f.is-bad{box-shadow:0 0 0 2px var(--critical)}',
    '.demos-line{display:flex;justify-content:space-between;align-items:baseline;gap:12px}',
    '.demos-line>b{font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}',
    '.demos-line.is-total{font-weight:700}',
    '.demos-line.is-total>b{font-weight:700}',
    '.demos-rule{border-top:1px solid var(--border);padding-top:10px;display:grid;gap:6px}',
    '.demos-kv{margin:0;display:grid;gap:6px;font-size:.9rem}',
    '.demos-kv>div{display:grid;grid-template-columns:6.5em minmax(0,1fr);gap:10px}',
    '.demos-kv dt{color:var(--text-secondary)}',
    '.demos-kv dd{margin:0;font-weight:550}',
    '.demos-pending{opacity:0}',
    '.demos-ev{list-style:none;margin:0;padding:0;display:grid;gap:8px;font-size:.88rem}',
    '.demos-ev li{display:flex;gap:9px;align-items:flex-start;margin:0}',
    '.demos-ico{width:20px;height:20px;border-radius:50%;display:grid;place-items:center;flex:none;margin-top:1px;border:2px solid var(--text-muted);font-size:.7rem;font-weight:800;line-height:1;color:var(--text-primary)}',
    '.demos-ico.check_ok{border-color:var(--good)}',
    '.demos-ico.check_failed{border-color:var(--critical)}',
    '.demos-ico.warning{border-color:var(--warning)}',
    '.demos-kind{font-family:var(--mono);font-size:.72rem;color:var(--text-muted);white-space:nowrap}',
    '.demos-ghost{position:fixed;z-index:90;pointer-events:none;max-width:240px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;background:var(--surface-1);color:var(--text-primary);border:1px solid var(--accent);border-radius:6px;box-shadow:var(--shadow);padding:2px 8px;font-size:.82rem;font-weight:600}',
    '.demos-je th,.demos-je td{padding:8px 10px}',
    '.demos-je tfoot td{font-weight:650;border-top:1px solid var(--border-strong);border-bottom:0}',
    '.demos-tiles{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr))}',
    '.demos-tiles .stat{padding:12px 14px}',
    '.demos-tiles .stat-value{font-size:clamp(1.2rem,2vw,1.6rem)}',
    '.demos-cmd{display:flex;align-items:center;gap:8px;padding:6px 6px 6px 14px;background:var(--surface-1);border:1px solid var(--border-strong);border-radius:12px;box-shadow:var(--shadow)}',
    '.demos-cmd:focus-within{outline:2px solid var(--accent);outline-offset:2px}',
    '.demos-cmd input[type="text"]{flex:1;min-width:0;border:0;background:none;padding:6px 0;outline:0}',
    '.demos-chip{font-weight:550;text-align:left;white-space:normal;justify-content:flex-start}',
    '.demos-res{list-style:none;margin:0;padding:0;display:grid;gap:10px;font-size:.9rem}',
    '.demos-res li{margin:0;padding:10px 12px;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--surface-1)}',
    '.demos-big{font-size:1.12rem;font-weight:650;letter-spacing:-.01em;margin:0}',
    '.demos-levers{display:grid;gap:14px 22px;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));align-items:end}',
    '.demos-chart svg{touch-action:pan-y}',
    '.demos-chart svg:focus-visible{outline:2px solid var(--accent);outline-offset:4px;border-radius:6px}',
    '.demos-halo{paint-order:stroke;stroke:var(--surface-1);stroke-width:4px;stroke-linejoin:round}',
    '.demos-table{max-height:340px;overflow:auto}',
    '.demos-root .legend i.demos-band{background:var(--accent-wash);outline:1px solid var(--border-strong)}',
    '.demos-root .legend i.demos-dia{width:8px;height:8px;border-radius:1px;transform:rotate(45deg)}',
    '@media (prefers-reduced-motion:reduce){.demos-f{transition:none}}'
  ].join('\n');

  // ---------------------------------------------------------------- small helpers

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
  function code(t) { return h('code', { text: t }); }
  function tag(t) { return h('span', { class: 'tag', text: t }); }
  function noop() {}
  function canAnimate() { return !!(M && M.animate) && !H.reduced(); }
  function wait(ms) { return canAnimate() ? new Promise(function (res) { setTimeout(res, ms); }) : Promise.resolve(); }
  /** Motion's animate as a promise; resolves at once when motion is off. */
  function play(target, keyframes, opts) {
    if (!canAnimate()) return Promise.resolve();
    var a = M.animate(target, keyframes, opts);
    return (a && a.finished ? a.finished : wait(opts.duration * 1000)).then(noop, noop);
  }
  /** Reveal an element that was built with .demos-pending. */
  function show(el) {
    if (!el) return;
    el.classList.remove('demos-pending');
    if (canAnimate()) M.animate(el, { opacity: [0, 1] }, { duration: 0.3, ease: H.ease });
  }
  function pending() { return canAnimate() ? ' demos-pending' : ''; }

  function seg(label, options, value, onChange) {
    var buttons = options.map(function (o) {
      return h('button', { type: 'button', 'aria-pressed': String(o.value === value), text: o.label, onclick: function () {
        buttons.forEach(function (b, i) { b.setAttribute('aria-pressed', String(options[i] === o)); });
        onChange(o.value);
      } });
    });
    return h('div', { class: 'seg', role: 'group', 'aria-label': label }, buttons);
  }
  function toggle(label, onChange) {
    var input = h('input', { type: 'checkbox', onchange: function () { onChange(input.checked); } });
    return { el: h('label', { class: 'switch' }, [input, h('span', { text: label })]), input: input };
  }
  function step(no, title, hint, body) {
    return h('div', { class: 'demos-step', role: 'group', 'aria-label': 'Step ' + no + ': ' + title }, [
      h('div', { class: 'demos-step-head' }, [h('span', { class: 'demos-step-no', 'aria-hidden': 'true', text: String(no) }), h('span', { text: title })]),
      hint ? h('p', { class: 'demos-hint', text: hint }) : null,
      body
    ]);
  }
  function lineRow(main, sub, amount, cls) {
    return h('div', { class: 'demos-line' + (cls || '') }, [h('span', {}, [main, sub ? h('small', { text: sub }) : null]), h('b', { text: eur(amount) })]);
  }
  function numCell(cents, f) { return h('td', { class: 'num', text: cents == null ? '' : (f || eur)(cents) }); }
  function table(cls, head, rows, foot) {
    var tr = function (cells, cell) { return h('tr', {}, cells.map(function (c) { return typeof c === 'string' ? h(cell, { text: c }) : c; })); };
    return h('table', { class: 'tbl ' + cls }, [
      h('thead', {}, [h('tr', {}, head.map(function (t, i) { return h('th', { scope: 'col', class: i ? 'num' : null, text: t }); }))]),
      h('tbody', {}, rows.map(function (r) { return tr(r, 'td'); })),
      foot ? h('tfoot', {}, [tr(foot, 'td')]) : null
    ]);
  }

  /** Register a demo. `build` returns { node, start } built off-document, or null when it cannot render;
      only then are the mount's fallback children replaced. */
  function register(name, build) {
    H.viz[name] = function (el) {
      try {
        var made = build();
        if (!made) return;
        if (!styled) { document.head.appendChild(h('style', { text: CSS })); styled = true; }
        el.textContent = '';
        el.appendChild(made.node);
        if (made.start) made.start();
      } catch (e) { console.error('[helder] demo "' + name + '" failed', e); }
    };
  }

  // ---------------------------------------------------------------- 1. inbox: a document becomes a booking

  var READ_ORDER = ['supplier', 'number', 'dates', 'line0', 'line1', 'line2', 'vat', 'total'];
  var ICON = { check_ok: '✓', check_failed: '✕', info: 'i', warning: '!' };

  function buildInbox() {
    var st = { engine: 'ollama', wrong: false, run: 0 };
    var t = totals(BILL.lines);
    var fields = {};                                   // name -> element on the document, rebuilt by reset()
    var status = h('p', { class: 'demos-status', role: 'status', 'aria-live': 'polite' });
    var docBody = h('div', { class: 'demos-stack' }), propBody = h('div', { class: 'demos-stack' }), bookBody = h('div', { class: 'demos-stack' });
    var readBtn = h('button', { class: 'btn primary', type: 'button', text: 'Read document', onclick: read });
    var againBtn = h('button', { class: 'btn', type: 'button', text: 'Start again', onclick: reset });
    var wrong = toggle('Total on the document is wrong', function (v) { st.wrong = v; reset(); });
    var engine = seg('Reading engine', [{ value: 'ollama', label: 'Ollama' }, { value: 'rules', label: 'Rules only' }], st.engine,
      function (v) { st.engine = v; reset(); });

    function say(text) { status.textContent = text; }
    function stated() { return t.gross + (st.wrong ? 10 : 0); }
    function field(name, ghost, el) { el.classList.add('demos-f'); el.ghost = ghost; fields[name] = el; return el; }
    function pulse(el) { if (!el) return; el.classList.add('is-on'); setTimeout(function () { el.classList.remove('is-on'); }, 700); }

    function renderDoc() {
      fields = {};
      var lines = BILL.lines.map(function (l, i) {
        return field('line' + i, l.desc, lineRow(l.desc, qtyText(l) + ' × ' + eur(l.price) + ' · ' + pctBp(l.rateBp) + ' VAT', t.nets[i]));
      });
      var vat = field('vat', 'VAT per rate', h('div', { class: 'demos-stack' }, [lineRow('Net', null, t.net)].concat(t.taxLines.map(function (x) {
        return lineRow('VAT ' + pctBp(x.rateBp), 'on ' + eur(x.base), x.tax);
      }))));
      docBody.replaceChildren(h('div', { class: 'demos-paper' }, [
        h('div', { class: 'demos-top' }, [
          field('supplier', BILL.supplier, h('div', {}, [h('strong', { text: BILL.supplier }), h('small', { text: 'Coffee importer (fictional)' })])),
          h('div', {}, [
            field('number', BILL.number, h('div', { text: 'Invoice ' + BILL.number })),
            field('dates', dmy(isoMs(BILL.issue)), h('div', { text: dmy(isoMs(BILL.issue)) + ', pay by ' + dmy(isoMs(BILL.due)) }))
          ])
        ]),
        h('div', { class: 'muted', text: 'To: the demo roastery' }),
        h('div', { class: 'demos-rule' }, lines),
        h('div', { class: 'demos-rule' }, [vat, field('total', eur(stated()), lineRow('Total', null, stated(), ' is-total'))]),
        field('iban', '', h('small', { text: 'Bank account (IBAN): NL•• •••• •••• •••• ••, hidden in this demo' }))
      ]));
    }

    function renderProposal(ev) {
      var p = pending(), rows = {}, failed = ev.some(function (e) { return e.kind === 'check_failed'; });
      function kv(name, label, value, sub) {
        return (rows[name] = h('div', { class: p }, [h('dt', { text: label }), h('dd', {}, [value, sub ? h('small', { text: sub }) : null])]));
      }
      BILL.lines.forEach(function (l, i) {
        rows['line' + i] = lineRow(l.desc, l.account + ' · ' + pctBp(l.rateBp) + ' VAT' + (l.stock ? ' · adds ' + qtyText(l) + ' to stock' : ''), t.nets[i], p);
      });
      rows.vat = h('div', { class: 'demos-stack' + p }, [lineRow('Net', null, t.net)].concat(t.taxLines.map(function (x) { return lineRow('VAT ' + pctBp(x.rateBp), null, x.tax); })));
      rows.total = h('div', { class: 'demos-f demos-stack' + p + (failed ? ' is-bad' : '') }, [
        lineRow('Total, recomputed', null, t.gross, ' is-total'),
        failed ? h('span', { class: 'status bad', text: 'Check failed: the document says ' + eur(stated()) }) : null
      ]);
      var evidence = ev.map(function (e) {
        return h('li', { class: p }, [
          h('span', { class: 'demos-ico ' + e.kind, 'aria-hidden': 'true', text: ICON[e.kind] }),
          h('span', {}, [e.text + ' ', h('span', { class: 'demos-kind', text: e.kind })])
        ]);
      });
      var state = tag('pending');
      var actions = h('div', { class: 'demos-stack' }, [failed
        ? h('div', { class: 'callout warn', text: 'One check failed, so there is no Approve button here: a person has to look at the total on the document first. Switch off "Total on the document is wrong" to see the approval step.' })
        : h('button', { class: 'btn primary demos-chip', type: 'button', text: 'Approve: book ' + eur(t.gross) + ' as owed to the supplier, VAT ' + eur(t.tax), onclick: function () { approve(state, actions); } })]);
      // reasons and certainty come from the checks, never from the model's opinion of itself
      var c = certainty(ev), LEVEL = { sure: 'zeker (sure)', check: 'controleer (check)', unsure: 'onzeker (unsure)' };
      var foot = h('div', { class: 'demos-stack' + p }, [
        h('div', { class: 'row', role: 'group', 'aria-label': 'Reasons' }, ev.filter(function (e) { return e.chip; }).map(function (e) {
          return h('span', { class: 'tag' }, [h('span', { 'aria-hidden': 'true', text: ICON[e.kind] + ' ' }), e.chip]);
        })),
        h('div', { class: 'demos-hint' }, ['Certainty ', h('b', { text: LEVEL[c.level] }), ': ' + c.passed + ' of ' + c.counted + ' checks passed. Read by ',
          code(st.engine === 'ollama' ? 'ollama:llama3.1' : 'rules'), '.']),
        actions
      ]);
      propBody.setAttribute('aria-busy', 'true');
      propBody.replaceChildren(h('div', { class: 'card demos-stack' }, [
        h('div', { class: 'spread' }, [h('strong', { text: 'Bill from ' + BILL.supplier }), h('span', { class: 'row' }, [tag('bill'), state])]),
        h('dl', { class: 'demos-kv' }, [
          kv('supplier', 'Supplier', BILL.supplier, 'an existing contact'),
          kv('number', 'Their number', BILL.number),
          kv('dates', 'Dates', dmy(isoMs(BILL.issue)), 'due ' + dmy(isoMs(BILL.due)))
        ]),
        h('div', { class: 'demos-rule' }, [rows.line0, rows.line1, rows.line2]),
        h('div', { class: 'demos-rule' }, [rows.vat, rows.total]),
        h('div', { class: 'demos-rule' }, [
          h('strong', { text: 'Evidence' }),
          h('p', { class: 'demos-hint', text: 'Each line is stored with one of four kinds: check_ok, check_failed, info or warning.' }),
          h('ul', { class: 'demos-ev' }, evidence)
        ]),
        foot
      ]));
      return { rows: rows, evidence: evidence, foot: foot };
    }

    function renderBooks(entry) {
      var p = pending();
      var rows = entry.map(function (l) {
        return h('tr', { class: p }, [h('td', { text: l.account }), numCell(l.debit || null), numCell(l.credit || null)]);
      });
      var debit = sum(entry.map(function (l) { return l.debit; })), credit = sum(entry.map(function (l) { return l.credit; }));
      var tbl = table('demos-je', ['Account', 'Debit', 'Credit'], [], ['Total', numCell(debit), numCell(credit)]);
      rows.forEach(function (r) { tbl.tBodies[0].appendChild(r); });
      var stockKg = sum(BILL.lines.filter(function (l) { return l.stock; }).map(function (l) { return l.qtyMilli; })) / 1000;
      var counters = [
        { label: 'Green coffee in stock', to: stockKg, fmt: function (v) { return '+' + fmt.int(Math.round(v)) + ' kg'; } },
        { label: 'Creditors: owed to suppliers', to: t.gross, fmt: function (v) { return '+' + eur(Math.round(v)); } },
        { label: 'VAT return box 5b: input tax ("voorbelasting")', to: t.tax, fmt: function (v) { return '+' + eur(Math.round(v)); } }
      ];
      counters.forEach(function (c) { c.el = h('div', { class: 'stat-value', text: c.fmt(0) }); });
      var foot = h('div', { class: 'demos-stack' + p }, [
        h('span', { class: 'status ' + (debit === credit ? 'good' : 'bad'), text: debit === credit ? 'Balanced: debits equal credits' : 'Not balanced' }),
        h('div', { class: 'demos-tiles' }, counters.map(function (c) { return h('div', { class: 'stat' }, [h('div', { class: 'stat-label', text: c.label }), c.el]); }))
      ]);
      tbl.tFoot.className = p;
      bookBody.replaceChildren(h('div', { class: 'card demos-stack' }, [
        h('div', { class: 'spread' }, [h('strong', { text: 'Journal entry' }), tag('origin: ai_approved')]),
        h('p', { class: 'demos-hint', text: 'The booking itself. Every line is a debit or a credit, and the two columns must add up to the same amount.' }),
        h('div', { class: 'tbl-wrap' }, [tbl]),
        foot
      ]));
      return { rows: rows, total: tbl.tFoot, foot: foot, counters: counters };
    }

    function reset() {
      st.run++;
      renderDoc();
      propBody.removeAttribute('aria-busy');
      propBody.replaceChildren(h('div', { class: 'demos-empty', text: 'No proposal yet. Press "Read document".' }));
      bookBody.replaceChildren(h('div', { class: 'demos-empty', text: 'Nothing posted. A proposal changes no number until a person approves it.' }));
      readBtn.disabled = false;
      againBtn.hidden = true;
      say('');
    }

    async function read() {
      var run = ++st.run, ev = billEvidence(BILL.lines, stated(), st.engine), i;
      readBtn.disabled = true;
      againBtn.hidden = false;
      var view = renderProposal(ev);
      say(st.engine === 'ollama' ? 'Reading the document with the local model.' : 'Reading the document with the rule-based parser.');
      for (i = 0; i < READ_ORDER.length; i++) {
        var from = fields[READ_ORDER[i]];
        from.classList.add('is-on');
        await fly(from, view.rows[READ_ORDER[i]]);
        if (run !== st.run) return;
        from.classList.remove('is-on');
        show(view.rows[READ_ORDER[i]]);
      }
      for (i = 0; i < ev.length; i++) {
        await wait(260);
        if (run !== st.run) return;
        pulse(fields[ev[i].field]);
        show(view.evidence[i]);
      }
      show(view.foot);
      propBody.removeAttribute('aria-busy');
      var failed = ev.filter(function (e) { return e.kind === 'check_failed'; }).length;
      if (failed) fields.total.classList.add('is-bad');
      say(failed
        ? 'Proposal ready in step 2. One check failed: the total on the document does not add up.'
        : 'Proposal ready in step 2. All ' + ev.filter(function (e) { return e.kind === 'check_ok'; }).length + ' checks passed. Nothing is booked until you approve.');
    }

    async function approve(state, actions) {
      var run = st.run, entry = billEntry(BILL.lines);
      state.textContent = 'approved';
      actions.replaceChildren(h('span', { class: 'status good', text: 'Approved by a person' }));
      var books = renderBooks(entry);
      say('Approved. Posting the journal entry.');
      for (var i = 0; i < books.rows.length; i++) {
        show(books.rows[i]);
        await wait(240);
        if (run !== st.run) return;
      }
      show(books.total);
      show(books.foot);
      books.counters.forEach(function (c) { H.countUp(c.el, c.to, c.fmt); });
      say('Posted in step 3: ' + entry.length + ' journal lines, debits and credits both ' + eur(t.gross) + '.');
    }

    reset();
    return { node: h('div', { class: 'demos-root' }, [
      h('div', { class: 'demos-bar' }, [engine, wrong.el, readBtn, againBtn]),
      status,
      h('div', { class: 'demos-cols' }, [
        step(1, 'Document', 'A purchase invoice as it arrives, drawn here as a page.', docBody),
        step(2, 'Proposal', 'What was read, with the checks that plain code ran on it.', propBody),
        step(3, 'Books', 'What approval writes, through the same code the screens use.', bookBody)
      ]),
      h('p', { class: 'demos-note' }, ['A scripted re-enactment in the browser; every figure is made up. The real pipeline is in ',
        code('src/server/ai'), ' and the posting in ', code('src/server/core'), '. The amounts are computed here with the product’s integer rules.'])
    ]) };
  }

  /** Fly a small label from a document field to its place in the proposal. */
  function fly(from, to) {
    if (!canAnimate() || !from || !to) return Promise.resolve();
    var a = from.getBoundingClientRect(), b = to.getBoundingClientRect(), vh = window.innerHeight;
    // stacked layout on a phone: the target is off screen, so a flight would point at nothing
    if (a.bottom < 0 || a.top > vh || b.bottom < 0 || b.top > vh) return wait(160);
    var ghost = h('div', { class: 'demos-ghost', 'aria-hidden': 'true', text: from.ghost });
    ghost.style.left = a.left + 'px';
    ghost.style.top = a.top + 'px';
    document.body.appendChild(ghost);
    return play(ghost, { x: [0, b.left - a.left], y: [0, b.top - a.top], opacity: [1, 1, 0] }, { duration: 0.45, ease: H.ease })
      .then(function () { ghost.remove(); });
  }

  // ---------------------------------------------------------------- 2. command bar: say it

  function proposalCard(o, say) {
    var state = tag('pending');
    var actions = h('div', { class: 'demos-stack' }, [
      h('p', { class: 'demos-hint', text: 'Nothing is in the books yet. The command only wrote this proposal.' }),
      h('button', { class: 'btn primary', type: 'button', text: 'Approve', onclick: function () {
        state.textContent = 'approved';
        actions.replaceChildren(h('span', { class: 'status good', text: 'Approved by a person' }), h('p', { class: 'demos-hint', text: o.approved }));
        say('Approved. ' + o.approved);
      } })
    ]);
    return h('div', { class: 'card demos-stack' }, [
      h('div', { class: 'spread' }, [h('strong', { text: o.title }), h('span', { class: 'row' }, [tag(o.kind), state])]),
      h('div', { class: 'demos-rule' }, o.lines.map(function (l) { return lineRow(l[0], l[1], l[2]); })),
      h('div', { class: 'demos-rule' }, o.totals.map(function (x, i) { return lineRow(x[0], null, x[1], i === o.totals.length - 1 ? ' is-total' : ''); })),
      actions
    ]);
  }
  function answerCard(headline, tbl, source) {
    return h('div', { class: 'card demos-stack' }, [
      h('p', { class: 'demos-big', text: headline }),
      h('div', { class: 'tbl-wrap' }, [tbl]),
      h('p', { class: 'demos-hint', text: source })
    ]);
  }

  /** For one command: the records its names resolve to, and the result. */
  var RESULTS = {
    invoice: function (say) {
      var x = invoiceTotals(24000);
      return {
        resolved: [['"Demo Café Zuid"', 'Customer: Demo Café Zuid', 'found in Contacts'],
          ['"espresso 1 kg"', 'Item ' + ESPRESSO.sku + ': ' + ESPRESSO.name, 'sales price ' + eur(ESPRESSO.price) + ' (made up), ' + pctBp(ESPRESSO.rateBp) + ' VAT because coffee is food']],
        said: 'Done: an invoice proposal is waiting for approval. Nothing has been posted.',
        node: proposalCard({ kind: 'invoice', title: 'Invoice for Demo Café Zuid',
          lines: [[ESPRESSO.name + ' (' + ESPRESSO.sku + ')', '24 × ' + eur(ESPRESSO.price) + ' · ' + pctBp(ESPRESSO.rateBp) + ' VAT', x.net]],
          totals: [['Net', x.net], ['VAT ' + pctBp(ESPRESSO.rateBp), x.tax], ['Total', x.gross]],
          approved: 'The proposal’s content goes to the same core function the Sales screen uses, marked with origin ai_approved.' }, say)
      };
    },
    order: function (say) {
      var net = orderTotal(60000);
      return {
        resolved: [['"Demo Bonen Import"', 'Supplier: ' + BILL.supplier, 'found in Contacts'],
          ['"groene koffie"', 'Item: Green coffee, a stock item bought per kg', 'purchase price ' + eur(GREEN_PRICE) + ' per kg (made up)']],
        said: 'Done: a purchase-order proposal is waiting for approval. Nothing has been posted.',
        node: proposalCard({ kind: 'purchase_order', title: 'Purchase order to ' + BILL.supplier,
          lines: [['Green coffee', '60 kg × ' + eur(GREEN_PRICE), net]],
          totals: [['Total, excluding VAT', net]],
          approved: 'The core creates the purchase order, marked with origin ai_approved. An order books nothing: the books change when the supplier’s bill is posted.' }, say)
      };
    },
    vat: function () {
      var a = vatAnswer();
      return {
        resolved: [['"this quarter"', 'Period: 1 Oct to 31 Dec 2026', 'today is ' + dmy(isoMs(TODAY)) + ' in this demo'],
          ['"VAT I owe"', 'A fixed query: tagged journal lines, summed per return box', 'boxes are the numbered fields ("rubrieken") of the Dutch VAT return']],
        said: 'Done: an answer with its sources. A question only reads; nothing was written.',
        node: answerCard('So far this quarter you owe ' + eur(a.payable) + '.',
          table('demos-je', ['Return box', 'VAT', 'Journal lines'],
            a.rows.map(function (r) { return ['Box ' + r.box + ': ' + r.label, numCell(r.tax), numCell(r.lines, fmt.int)]; }),
            ['To pay', numCell(a.payable), numCell(a.lines, fmt.int)]),
          'Based on ' + fmt.int(a.lines) + ' journal lines dated 1 Oct to ' + dmy(isoMs(TODAY)) + '. The box totals are made up. The sum is plain code over the ledger, not something the language model remembers.')
      };
    },
    overdue: function () {
      var a = overdueAnswer(TODAY);
      return {
        resolved: [['"customers"', 'Grouped by customer', 'read from the ledger'],
          ['"still owe me"', 'Posted sales invoices with an open amount', 'days late are counted to ' + dmy(isoMs(TODAY)) + ', today in this demo']],
        said: 'Done: an answer with its sources. A question only reads; nothing was written.',
        node: answerCard(a.rows.length + ' customers still owe you ' + eur(a.total) + '. All of it is past its due date.',
          table('demos-je', ['Customer', 'Days late', 'Open'],
            a.rows.map(function (r) { return [h('td', {}, [r.customer, h('small', { text: 'invoice ' + r.number + ', due ' + dm(isoMs(r.due)) })]), numCell(r.days, fmt.int), numCell(r.open)]; }),
            ['Total', numCell(null), numCell(a.total)]),
          'Based on ' + a.rows.length + ' posted sales invoices that are still open. Customers, invoices and amounts are made up.')
      };
    }
  };

  function buildCommand() {
    var run = 0;
    var status = h('p', { class: 'demos-status', role: 'status', 'aria-live': 'polite', text: 'Pick an example, or type one of them and press Enter.' });
    var pipe = h('div', { class: 'demos-cols' });
    var input = h('input', { type: 'text', 'aria-label': 'Command or question', placeholder: 'Type a command or a question', autocomplete: 'off', spellcheck: 'false' });
    var form = h('form', { class: 'demos-cmd', onsubmit: function (e) { e.preventDefault(); submit(); } },
      [input, h('button', { class: 'btn primary', type: 'submit', text: 'Run' })]);
    var chips = h('div', { class: 'row', role: 'group', 'aria-label': 'Examples' }, COMMANDS.map(function (c) {
      return h('button', { class: 'btn demos-chip', type: 'button', onclick: function () { choose(c); } }, [tag(c.lang), c.text]);
    }));

    function say(text) { status.textContent = text; }

    async function choose(c) {
      var mine = ++run, text = c.text;
      pipe.replaceChildren();
      say('Typing the example.');
      await play(0, text.length, { duration: Math.min(1.2, text.length * 0.025), ease: 'linear',
        onUpdate: function (v) { if (mine === run) input.value = text.slice(0, Math.round(v)); } });
      if (mine !== run) return;
      input.value = text;
      runCommand(c, mine);
    }

    function submit() {
      var mine = ++run, c = matchCommand(input.value);
      pipe.replaceChildren();
      if (c) { runCommand(c, mine); return; }
      say(input.value.trim()
        ? 'This demo only knows the four examples above, so it cannot answer that. In the product, any sentence goes to the intent parser: the local model when Ollama runs, a pattern parser when it does not.'
        : 'Nothing typed yet. Pick one of the four examples.');
    }

    async function runCommand(c, mine) {
      var r = RESULTS[c.id](say), isProposal = c.id === 'invoice' || c.id === 'order';
      var steps = [
        step(1, 'Intent', 'The sentence becomes a small form. With Ollama the local model fills it in; without, a pattern parser does.', h('div', { class: 'demos-stack' }, [
          c.gloss ? h('p', { class: 'demos-hint', text: 'In English: "' + c.gloss + '".' }) : null,
          h('pre', {}, [code(JSON.stringify(c.intent, null, 2))]),
          h('div', { class: 'row' }, [tag('simplified'), h('span', { class: 'demos-hint' }, ['The real form has more fields; the empty ones are left out here. It is defined in ', code('src/server/ai/intent.ts'), '.'])])
        ])),
        step(2, 'Names become records', 'Looking the names up is plain code, not the language model.', h('ul', { class: 'demos-res' }, r.resolved.map(function (x) {
          return h('li', {}, [h('span', { class: 'muted', text: x[0] + ' → ' }), h('strong', { text: x[1] }), h('small', { text: x[2] })]);
        }))),
        step(3, isProposal ? 'Result: a proposal, not a booking' : 'Result: an answer with its sources', null, r.node)
      ];
      say('Working through three steps.');
      for (var i = 0; i < steps.length; i++) {
        steps[i].className += pending();
        pipe.appendChild(steps[i]);
        show(steps[i]);
        await wait(520);
        if (mine !== run) return;
      }
      say(r.said);
    }

    return { node: h('div', { class: 'demos-root' }, [
      form, chips, status, pipe,
      h('p', { class: 'demos-note' }, ['A scripted re-enactment: the demo knows only these four sentences and every figure is made up. In the product the intent comes from the local model or from the pattern parser in ',
        code('src/server/ai'), '; names, queries and totals are always plain code. A command never posts directly: it ends in a proposal.'])
    ]) };
  }

  // ---------------------------------------------------------------- 3. forecast: look ahead

  var LINE = 'fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round;';
  function signed(v) { return (v > 0 ? '+' : '') + v; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /** Tick positions (in weeks from today) and labels for the x axis. */
  function xTicks(n, compact) {
    var out = [], i;
    if (n <= 13) {
      for (i = 0; i <= n; i += compact ? 4 : 2) out.push({ at: i, label: dm(weekMs(i)) });
      return out;
    }
    var s = new Date(FC.start);
    for (i = 1; ; i++) {                                 // the first day of each month after today
      var ms = Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + i, 1), at = (ms - FC.start) / DAY / 7, d = new Date(ms);
      if (at > n) break;
      if (!compact || i % 3 === 2) out.push({ at: at, label: MONTHS[d.getUTCMonth()] + (d.getUTCMonth() === 0 ? ' ' + d.getUTCFullYear() : '') });
    }
    return out;
  }

  function buildForecast() {
    if (typeof d3 === 'undefined') return null;          // keep the page's text fallback
    var lv = Object.assign({}, ZERO), view = 13, width = 0, drawnN = null, cursor = null, sc = null;
    var base = forecast(ZERO).balance;                   // the baseline never changes
    var syncs = [];                                      // each control's "show the current lever value"
    var status = h('p', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });

    // ---- controls
    function slider(o) {
      var out = h('output'), input = h('input', { type: 'range', min: o.min, max: o.max, step: o.step });
      function sync() { var v = lv[o.key] / o.scale; input.value = v; out.textContent = o.text(v); input.setAttribute('aria-valuetext', o.text(v)); }
      input.addEventListener('input', function () { lv[o.key] = Number(input.value) * o.scale; sync(); render(true); });
      syncs.push(sync);
      return h('label', { class: 'field' }, [h('span', {}, [o.label, out]), input, o.hint ? h('small', { text: o.hint }) : null]);
    }
    function lever(label, key) {
      var tg = toggle(label, function (v) { lv[key] = v; render(true); });
      syncs.push(function () { tg.input.checked = lv[key]; });
      return tg.el;
    }
    var weekSelect = h('select', { onchange: function () { lv.investWeek = Number(weekSelect.value); render(true); } },
      d3.range(13).map(function (w) { return h('option', { value: w, text: 'Week ' + (w + 1) + ', from ' + dm(weekMs(w)) }); }));
    syncs.push(function () { weekSelect.value = lv.investWeek; });
    var levers = h('div', { class: 'demos-levers' }, [
      slider({ key: 'growthBp', label: 'Sales growth', min: -20, max: 40, step: 5, scale: 100, text: function (v) { return signed(v) + '% a year'; } }),
      slider({ key: 'marginBp', label: 'Margin', min: -5, max: 5, step: 1, scale: 100, text: function (v) { return signed(v) + (Math.abs(v) === 1 ? ' point' : ' points'); },
        hint: 'Margin: the share of sales left after paying for the goods, ' + pctBp(FC.marginBp) + ' here.' }),
      slider({ key: 'delayDays', label: 'Customers pay later', min: 0, max: 30, step: 1, scale: 1, text: function (v) { return v + (v === 1 ? ' day' : ' days'); } }),
      slider({ key: 'investCents', label: 'One-off investment', min: 0, max: 30000, step: 1000, scale: 100, text: function (v) { return fmt.eur0(v * 100); } }),
      h('label', { class: 'field' }, [h('span', { text: 'Investment is paid in' }), weekSelect]),
      lever('Hire one person (' + fmt.eur0(FC.hireCost) + ' a month)', 'hire'),
      lever('Lose the biggest customer (' + pctBp(FC.biggestShareBp) + ' of sales)', 'loseBiggest')
    ]);
    var viewSeg = seg('Horizon', [{ value: 13, label: '13 weeks' }, { value: 52, label: '12 months' }], view, function (v) { view = v; render(false); });
    var resetBtn = h('button', { class: 'btn', type: 'button', text: 'Reset', onclick: function () { lv = Object.assign({}, ZERO); syncAll(); render(true); } });
    function syncAll() { syncs.forEach(function (f) { f(); }); }

    // ---- stat tiles
    function tile(label) {
      var v = h('div', { class: 'stat-value' }), n = h('div', { class: 'stat-note' });
      return { el: h('div', { class: 'stat' }, [h('div', { class: 'stat-label', text: label }), v, n]), v: v, n: n };
    }
    var tLow = tile('Lowest balance'), tWhen = tile('When it happens'), tRun = tile('Runway: how long the money lasts');

    // ---- chart skeleton (d3)
    var chartBox = h('div', { class: 'demos-chart' });
    var svg = d3.select(chartBox).append('svg').attr('role', 'img').attr('tabindex', 0)
      .attr('aria-label', 'Line chart of the demo roastery’s bank balance per week: baseline and scenario. Use the left and right arrow keys to read the values. The same figures are in the table view.');
    var plot = svg.append('g');
    var gridG = plot.append('g'), yAxisG = plot.append('g'), xAxisG = plot.append('g');
    var bandP = plot.append('path').attr('style', 'fill:var(--series-1);opacity:0.1');
    var zero = plot.append('line').attr('class', 'baseline');
    var baseP = plot.append('path').attr('style', LINE + 'stroke:var(--text-muted)');
    var scnP = plot.append('path').attr('style', LINE + 'stroke:var(--series-1)');
    var vatG = plot.append('g');
    var endBase = plot.append('text').attr('dy', '0.32em').text('Baseline');
    var endScn = plot.append('text').attr('class', 'lbl').attr('dy', '0.32em').text('Scenario');
    var lowDot = plot.append('circle').attr('r', 5).attr('style', 'stroke:var(--surface-1);stroke-width:2');
    var lowLbl = plot.append('text').attr('class', 'lbl demos-halo');
    var cross = plot.append('g').attr('display', 'none');
    var crossLine = cross.append('line').attr('style', 'stroke:var(--text-muted);stroke-width:1');
    var dotB = cross.append('circle').attr('r', 4).attr('style', 'fill:var(--text-muted);stroke:var(--surface-1);stroke-width:2');
    var dotS = cross.append('circle').attr('r', 4).attr('style', 'fill:var(--series-1);stroke:var(--surface-1);stroke-width:2');
    var overlay = plot.append('rect').attr('fill', 'transparent');

    // ---- table twin
    var tbody = h('tbody');
    var tableWrap = h('div', { class: 'tbl-wrap demos-table', hidden: true }, [h('table', { class: 'tbl' }, [
      h('thead', {}, [h('tr', {}, ['Balance on', 'Baseline', 'Scenario', 'Range from', 'Range to'].map(function (t, i) { return h('th', { scope: 'col', class: i ? 'num' : null, text: t }); }))]),
      tbody
    ])]);
    var tableBtn = h('button', { class: 'btn', type: 'button', 'aria-expanded': 'false', text: 'Show as table', onclick: function () {
      tableWrap.hidden = !tableWrap.hidden;
      tableBtn.setAttribute('aria-expanded', String(!tableWrap.hidden));
      tableBtn.textContent = tableWrap.hidden ? 'Show as table' : 'Hide table';
      if (!tableWrap.hidden && sc) fillTable(sc.scn);
    } });
    function fillTable(scn) {
      tbody.replaceChildren.apply(tbody, d3.range(view + 1).map(function (t) {
        var b = bandAt(t), vat = t > 0 ? vatInWeek(t - 1) : 0;
        return h('tr', {}, [
          h('td', {}, [dmy(weekMs(t)), vat ? h('small', { text: 'after a VAT payment of ' + fmt.eur0(vat) }) : null]),
          numCell(base[t], fmt.eur0), numCell(scn[t], fmt.eur0), numCell(scn[t] - b, fmt.eur0), numCell(scn[t] + b, fmt.eur0)
        ]);
      }));
    }

    // ---- drawing
    function render(animate) {
      if (!width) return;
      var n = view, scn = forecast(lv).balance, pts = d3.range(n + 1), compact = width < 520;
      var m = { top: 16, right: compact ? 16 : 78, bottom: 28, left: compact ? 44 : 56 };
      var hgt = compact ? 250 : 330, iw = width - m.left - m.right, ih = hgt - m.top - m.bottom;
      var x = d3.scaleLinear([0, n], [0, iw]);
      var y = d3.scaleLinear([
        d3.min(pts, function (t) { return Math.min(0, base[t], scn[t] - bandAt(t)); }),
        d3.max(pts, function (t) { return Math.max(base[t], scn[t] + bandAt(t)); })
      ], [ih, 0]).nice(5);
      // morph the lines only when the number of points is unchanged; a new horizon is simply redrawn
      var dur = animate && !H.reduced() && drawnN === n ? 320 : 0;
      function tr(sel) { return dur ? sel.transition().duration(dur).ease(d3.easeCubicOut) : sel.interrupt(); }
      drawnN = n;
      sc = { x: x, y: y, n: n, scn: scn, ih: ih };
      hideCross();

      svg.attr('viewBox', '0 0 ' + width + ' ' + hgt);
      plot.attr('transform', 'translate(' + m.left + ',' + m.top + ')');
      var yt = y.ticks(5);
      gridG.selectAll('line').data(yt).join('line').attr('class', 'gridline').attr('x1', 0).attr('x2', iw)
        .attr('y1', function (d) { return y(d); }).attr('y2', function (d) { return y(d); });
      yAxisG.selectAll('text').data(yt).join('text').attr('class', 'tick').attr('x', -8).attr('dy', '0.32em').attr('text-anchor', 'end')
        .attr('y', function (d) { return y(d); }).text(function (d) { return fmt.eurK(d); });
      xAxisG.attr('transform', 'translate(0,' + ih + ')').selectAll('text').data(xTicks(n, compact)).join('text').attr('class', 'tick')
        .attr('y', 20).attr('text-anchor', 'middle').attr('x', function (d) { return x(d.at); }).text(function (d) { return d.label; });
      zero.attr('x1', 0).attr('x2', iw).attr('y1', y(0)).attr('y2', y(0));

      var line = d3.line().x(function (t) { return x(t); });
      tr(bandP).attr('d', d3.area().x(function (t) { return x(t); })
        .y0(function (t) { return y(scn[t] - bandAt(t)); }).y1(function (t) { return y(scn[t] + bandAt(t)); })(pts));
      tr(baseP).attr('d', line.y(function (t) { return y(base[t]); })(pts));
      tr(scnP).attr('d', line.y(function (t) { return y(scn[t]); })(pts));

      vatG.selectAll('path').data(FC.vat.filter(function (v) { return v.day <= n * 7; })).join('path')
        .attr('d', d3.symbol(d3.symbolDiamond, 56)()).attr('style', 'fill:var(--text-muted);stroke:var(--surface-1);stroke-width:2')
        .attr('transform', function (v) { return 'translate(' + x(v.day / 7) + ',' + ih + ')'; });

      var low = lowest(scn, n), lx = x(low.t), ly = y(low.value);
      var anchor = lx < 80 ? 'start' : lx > iw - 80 ? 'end' : 'middle';
      lowDot.style('fill', low.value < 0 ? 'var(--critical)' : 'var(--series-1)');
      tr(lowDot).attr('cx', lx).attr('cy', ly);
      lowLbl.attr('text-anchor', anchor).text('Lowest ' + fmt.eur0(low.value) + (low.value < 0 ? ', below zero' : ''));
      tr(lowLbl).attr('x', lx + (anchor === 'start' ? 9 : anchor === 'end' ? -9 : 0)).attr('y', ly + 26 < ih ? ly + 21 : ly - 12);

      // direct labels at the line ends, only where there is room and the two do not collide
      var gap = Math.abs(y(scn[n]) - y(base[n]));
      endScn.attr('display', compact ? 'none' : null).attr('x', iw + 8);
      endBase.attr('display', compact || gap < 15 ? 'none' : null).attr('x', iw + 8);
      tr(endScn).attr('y', y(scn[n]));
      tr(endBase).attr('y', y(base[n]));
      overlay.attr('width', iw).attr('height', ih);

      // tiles: the lowest point follows the view, the runway always looks a full year ahead
      var rw = runwayWeek(scn);
      tLow.v.textContent = fmt.eur0(low.value);
      tLow.n.replaceChildren(h('span', { class: 'status ' + (low.value < 0 ? 'bad' : 'good'), text: low.value < 0 ? 'Below zero' : 'Above zero' }),
        ' in the ' + (n === 13 ? '13-week' : '12-month') + ' view');
      tWhen.v.textContent = dmy(weekMs(low.t));
      tWhen.n.textContent = low.t === 0 ? 'today: the balance does not go lower in this view' : 'week ' + low.t + ' of ' + n;
      tRun.v.textContent = rw < 0 ? 'more than 12 months' : rw < 2 ? 'less than a week' : (rw - 1) + (rw === 2 ? ' week' : ' weeks');
      tRun.n.textContent = rw < 0 ? 'the balance stays above zero all year' : 'the balance goes below zero in the week of ' + dmy(weekMs(rw - 1));
      if (!tableWrap.hidden) fillTable(scn);
    }

    // ---- crosshair: pointer, touch and keyboard read the same values
    function hideCross() { cross.attr('display', 'none'); H.tip.hide(); }
    function showAt(t, at) {
      cursor = t;
      cross.attr('display', null).attr('transform', 'translate(' + sc.x(t) + ',0)');
      crossLine.attr('y1', 0).attr('y2', sc.ih);
      dotS.attr('cy', sc.y(sc.scn[t]));
      dotB.attr('cy', sc.y(base[t]));
      var b = bandAt(t), vat = t > 0 ? vatInWeek(t - 1) : 0;
      H.tip.show(at || dotS.node(), 'Balance on ' + dmy(weekMs(t)), [
        { label: 'Scenario', value: fmt.eur0(sc.scn[t]), color: H.css('--series-1') },
        { label: 'Baseline', value: fmt.eur0(base[t]), color: H.css('--text-muted') },
        { label: 'Likely range', value: fmt.eur0(sc.scn[t] - b) + ' to ' + fmt.eur0(sc.scn[t] + b) }
      ].concat(vat ? [{ label: 'VAT paid the week before', value: fmt.eur0(vat) }] : []));
    }
    overlay.on('pointermove pointerdown', function (e) { if (sc) showAt(clamp(Math.round(sc.x.invert(d3.pointer(e, this)[0])), 0, sc.n), e); })
      .on('pointerleave', function (e) { if (e.pointerType === 'mouse') hideCross(); });
    svg.on('keydown', function (e) {
      if (!sc) return;
      var from = cursor == null ? lowest(sc.scn, sc.n).t : cursor;
      var to = e.key === 'ArrowLeft' ? from - 1 : e.key === 'ArrowRight' ? from + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? sc.n : null;
      if (to == null) return;
      e.preventDefault();
      to = clamp(to, 0, sc.n);
      showAt(to);
      status.textContent = dmy(weekMs(to)) + ': scenario ' + fmt.eur0(sc.scn[to]) + ', baseline ' + fmt.eur0(base[to]) + '.';
    }).on('focus', function () { if (sc) showAt(clamp(cursor == null ? lowest(sc.scn, sc.n).t : cursor, 0, sc.n)); })
      .on('blur', hideCross);

    syncAll();
    return {
      node: h('div', { class: 'demos-root' }, [
        h('div', { class: 'spread' }, [viewSeg, resetBtn]),
        levers,
        h('div', { class: 'demos-tiles' }, [tLow.el, tWhen.el, tRun.el]),
        chartBox,
        h('div', { class: 'spread' }, [
          h('div', { class: 'legend' }, [
            h('span', {}, [h('i', { class: 'line', style: 'background:var(--series-1)' }), 'Scenario']),
            h('span', {}, [h('i', { class: 'line', style: 'background:var(--text-muted)' }), 'Baseline: no levers']),
            h('span', {}, [h('i', { class: 'demos-band' }), 'Likely range']),
            h('span', {}, [h('i', { class: 'demos-dia', style: 'background:var(--text-muted)' }), 'VAT payment'])
          ]),
          tableBtn
        ]),
        tableWrap,
        status,
        h('p', { class: 'demos-note' }, ['A simplified stand-in for the engine in ', code('src/shared/forecast'),
          ', which starts from the open invoices and bills on their expected dates, VAT due dates and recurring costs, and reports its error on the company’s own past (a back-test). All figures are made up. In this toy, VAT and fixed costs do not react to the levers, the likely range is a made-up width that grows with the horizon, and "Margin" stands in for the engine’s price lever.'])
      ]),
      start: function () { H.onResize(chartBox, function (w) { width = w; render(false); }); }
    };
  }

  register('inbox', buildInbox);
  register('command', buildCommand);
  register('forecast', buildForecast);
})();
