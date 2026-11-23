/* Helder docs — three ledger demos for architecture.html: ledger, chain and posting.
   Browser re-enactments of the triggers in src/server/schema.sql, of postEntry / reverseEntry / verifyChain
   in src/server/core/ledger.ts and of the posting rules in docs/ARCHITECTURE.md section 4. Every figure in
   them is made up. Classic script, loaded after site.js. d3 draws the balance beam. Motion is optional:
   without it every change is instant. arch.js draws the same chain in 3D from Helder.archLedger.store. */
(function () {
  'use strict';

  var H = window.Helder;
  if (!H) return;
  H.viz = H.viz || {};
  var M = window.Motion;
  var P = 'arch-ledger-';
  var TODAY = '2026-11-16'; // fixed demo date, so the demo hashes are the same on every visit
  var LOCK = '2026-09-30'; // demo lock date, as if a VAT return up to the end of September had been filed
  var eur = H.fmt.eur;

  // ---------------------------------------------------------------- small helpers

  /** h('div', { class, text, onclick, ... }, children) -> element. Falsy children are skipped. */
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids || []).forEach(function (kid) { if (kid) el.append(kid); });
    return el;
  }
  function sum(lines, key) { return lines.reduce(function (s, l) { return s + l[key]; }, 0); }
  function total(entry) { return sum(entry.lines, 'debit_cents'); }
  function line(account, debit, credit) { return { account: account, debit_cents: debit, credit_cents: credit }; }
  function canAnimate() { return !!(M && M.animate) && !H.reduced(); }
  function shake(el) { if (canAnimate()) M.animate(el, { x: [0, -8, 8, -6, 6, -3, 0] }, { duration: 0.4 }); }
  function short(hash) { return hash.slice(0, 10) + '…'; }

  var dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  function day(iso) { return dayFmt.format(new Date(iso + 'T00:00:00Z')); }

  /** "950,00" or "950.00" -> 95000. Empty -> 0. Anything else -> NaN. Digits only, so no float is involved. */
  function toCents(text) {
    var s = String(text).replace(/[\s€]/g, '');
    if (s === '') return 0;
    var m = /^(-?)(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(s);
    if (!m) return NaN;
    var cents = Number(m[2]) * 100 + Number(((m[3] || '') + '00').slice(0, 2));
    return m[1] ? -cents : cents;
  }
  function euros(cents) { return (cents / 100).toFixed(2).replace('.', ','); }

  function message(el, ok, lead, code, text) {
    el.className = P + 'msg callout' + (ok ? '' : ' warn');
    el.replaceChildren(h('strong', { text: lead }), ' ', code ? h('code', { text: code }) : '', ' ' + text);
  }
  function seg(label, options, onPick) {
    var el = h('div', { class: 'seg', role: 'group', 'aria-label': label });
    var api = {
      el: el,
      set: function (value) {
        Array.prototype.forEach.call(el.children, function (b) { b.setAttribute('aria-pressed', String(b.value === String(value))); });
      }
    };
    options.forEach(function (o) {
      el.append(h('button', { type: 'button', value: o.value, text: o.label, onclick: function () { api.set(o.value); onPick(o.value); } }));
    });
    return api;
  }

  // ---------------------------------------------------------------- SHA-256 (synchronous; FIPS 180-4)

  var K = ('428a2f9871374491b5c0fbcfe9b5dba53956c25b59f111f1923f82a4ab1c5ed5d807aa9812835b01243185be550c7dc372be5d7480deb1fe9bdc06a7c19bf174' +
    'e49b69c1efbe47860fc19dc6240ca1cc2de92c6f4a7484aa5cb0a9dc76f988da983e5152a831c66db00327c8bf597fc7c6e00bf3d5a7914706ca635114292967' +
    '27b70a852e1b21384d2c6dfc53380d13650a7354766a0abb81c2c92e92722c85a2bfe8a1a81a664bc24b8b70c76c51a3d192e819d6990624f40e3585106aa070' +
    '19a4c1161e376c082748774c34b0bcb5391c0cb34ed8aa4a5b9cca4f682e6ff3748f82ee78a5636f84c878148cc7020890befffaa4506cebbef9a3f7c67178f2')
    .match(/.{8}/g).map(function (x) { return parseInt(x, 16); });
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  /** Hex SHA-256 of a string (hashed as UTF-8). */
  function sha256(text) {
    var msg = new TextEncoder().encode(text), len = msg.length;
    var data = new Uint8Array(((len + 9 + 63) >> 6) << 6); // message + 0x80 + zero padding + 64-bit length
    data.set(msg);
    data[len] = 0x80;
    var view = new DataView(data.buffer);
    view.setUint32(data.length - 8, Math.floor(len / 0x20000000));
    view.setUint32(data.length - 4, (len << 3) >>> 0);
    var hash = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Uint32Array(64);
    for (var off = 0; off < data.length; off += 64) {
      var i, s = hash.slice();
      for (i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
      for (i = 16; i < 64; i++) {
        var x = w[i - 15], y = w[i - 2];
        w[i] = w[i - 16] + (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) + w[i - 7] + (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10));
      }
      for (i = 0; i < 64; i++) {
        var t1 = s[7] + (rotr(s[4], 6) ^ rotr(s[4], 11) ^ rotr(s[4], 25)) + ((s[4] & s[5]) ^ (~s[4] & s[6])) + K[i] + w[i];
        var t2 = (rotr(s[0], 2) ^ rotr(s[0], 13) ^ rotr(s[0], 22)) + ((s[0] & s[1]) ^ (s[0] & s[2]) ^ (s[1] & s[2]));
        s = [(t1 + t2) >>> 0, s[0], s[1], s[2], (s[3] + t1) >>> 0, s[4], s[5], s[6]];
      }
      for (i = 0; i < 8; i++) hash[i] = (hash[i] + s[i]) >>> 0;
    }
    return hash.map(function (v) { return ('0000000' + v.toString(16)).slice(-8); }).join('');
  }

  // ---------------------------------------------------------------- the demo ledger (shared by the ledger and chain demos)

  // The shape hashEntry in src/server/core/ledger.ts hashes: arrays in a fixed column order, header first, then
  // the lines. source_id is left out there too. The demo has an account name where the product has account_id,
  // and null for the line fields it does not model (currency, amount_fc, contact, item, tax code, tax kind, memo).
  function canonical(e) {
    return JSON.stringify([
      e.entry_no, e.date, e.description, e.source_type, e.reverses_id, e.origin, e.posted_at,
      e.lines.map(function (l, i) { return [i + 1, l.account, l.debit_cents, l.credit_cents, null, null, null, null, null, null, null]; })
    ]);
  }
  /** hash = sha256(prev_hash + canonical JSON of header and lines); the first entry has no prev_hash. */
  function hashOf(e) { return sha256((e.prev_hash || '') + canonical(e)); }

  // The database's checks in the order they run: the CHECK on journal_lines when the lines are inserted,
  // then the statements of trigger je_post_guard from top to bottom. The first failure aborts the transaction.
  // CONSTRAINT is what src/shared/errors.ts makes of a failed CHECK; the other three are the trigger's own text.
  var CHECKS = [
    { code: 'CONSTRAINT', message: 'This change is not allowed', label: 'Each line has a debit or a credit, never both' },
    { code: 'LEDGER_UNBALANCED', message: 'debits must equal credits', label: 'Debits equal credits' },
    { code: 'LEDGER_EMPTY', message: 'an entry needs at least two lines', label: 'At least two lines' },
    { code: 'PERIOD_LOCKED', message: 'this date is in a closed period', label: 'Date after the lock date' }
  ];
  /** Index in CHECKS of the check that refuses this entry, or -1 when nothing does. */
  function checkPost(date, lines, lock) {
    return [
      lines.some(function (l) { return !((l.debit_cents > 0 && l.credit_cents === 0) || (l.credit_cents > 0 && l.debit_cents === 0)); }),
      sum(lines, 'debit_cents') - sum(lines, 'credit_cents') !== 0,
      lines.length < 2,
      date <= lock
    ].indexOf(true);
  }

  // What verifyChain does, plus the numbering check of verifyBooks: walk the entries in order, recompute each
  // hash from prev_hash and content, and compare prev_hash with the hash stored on the entry before it.
  // Everything after the first failure builds on a broken link, so it is reported as untrusted.
  function verifyChain(entries) {
    var broken = false, prev = null;
    return entries.map(function (e, i) {
      var recomputed = hashOf(e);
      var ok = recomputed === e.hash && e.prev_hash === prev && e.entry_no === i + 1;
      var state = broken ? 'untrusted' : ok ? 'ok' : 'fail';
      prev = e.hash;
      if (!ok) broken = true;
      return { state: state, recomputed: recomputed };
    });
  }

  // marks[i] is the verdict of the last chain check on entry i ('ok' | 'fail' | 'untrusted'), absent while unchecked.
  // The chain demo writes it; the 3D chain in arch.js reads it through markSubs.
  var store = { entries: [], lock: LOCK, tampered: null, subs: [], marks: [], markSubs: [] };
  function emit() { store.subs.forEach(function (fn) { fn(); }); }
  function emitMarks() { store.markSubs.forEach(function (fn) { fn(); }); }
  function append(date, description, sourceType, lines, reversesId) {
    var prev = store.entries[store.entries.length - 1];
    var e = {
      entry_no: store.entries.length + 1, date: date, description: description, source_type: sourceType,
      reverses_id: reversesId || null, origin: 'user', posted_at: date + 'T09:00:00.000Z', // a fixed stamp keeps the demo hashes stable
      lines: lines, prev_hash: prev ? prev.hash : null
    };
    e.hash = hashOf(e);
    store.entries.push(e);
    return e;
  }
  store.post = function (date, description, lines) {
    var failed = checkPost(date, lines, store.lock);
    if (failed >= 0) return { failed: failed };
    var entry = append(date, description, 'manual', lines);
    emit();
    return { failed: -1, entry: entry };
  };
  store.reverse = function (entryNo) {
    var e = store.entries[entryNo - 1];
    var by = store.entries.filter(function (x) { return x.reverses_id === entryNo; })[0];
    if (e.source_type === 'reversal') return { refused: 'NOT_REVERSIBLE: this entry is itself a reversal, and reverseEntry only reverses manual entries.' };
    if (e.source_type !== 'manual') return { refused: 'NOT_REVERSIBLE: reverseEntry only reverses manual entries. An invoice is undone with a credit note, a bank match by unreconciling it.' };
    if (by) return { refused: 'ALREADY_REVERSED: entry ' + by.entry_no + ' already reverses it. A unique index on reverses_id allows one reversal per entry.' };
    var mirror = e.lines.map(function (l) { return line(l.account, l.credit_cents, l.debit_cents); });
    // reverseEntry dates the mirror entry today unless told otherwise, and writes this two-language description.
    var entry = append(TODAY, 'Tegenboeking / reversal ' + entryNo + ': ' + e.description, 'reversal', mirror, entryNo);
    emit();
    return { entry: entry };
  };
  // Raise one debit and one credit of entry 3 by the same amount: the entry still balances, so only its hash can tell.
  store.tamper = function () {
    if (store.tampered) return;
    var e = store.entries[2], debitDone = false, creditDone = false;
    store.tampered = { lines: e.lines };
    e.lines = e.lines.map(function (l) {
      if (!debitDone && l.debit_cents > 0) { debitDone = true; return line(l.account, l.debit_cents + 400000, 0); }
      if (!creditDone && l.credit_cents > 0) { creditDone = true; return line(l.account, 0, l.credit_cents + 400000); }
      return l;
    });
    emit();
  };
  store.undo = function () {
    if (!store.tampered) return;
    store.entries[2].lines = store.tampered.lines;
    store.tampered = null;
    emit();
  };

  append('2026-10-05', 'Purchase bill for green coffee, Demo Bonen Import B.V.', 'invoice',
    [line('Creditors', 0, 130800), line('Inventory', 120000, 0), line('Input VAT', 10800, 0)]);
  append('2026-10-12', 'Sales invoice for Espresso blend 1 kg, Demo Café Zuid', 'invoice',
    [line('Debtors', 46870, 0), line('Revenue', 0, 43000), line('VAT payable', 0, 3870), line('Cost of goods sold', 25800, 0), line('Inventory', 0, 25800)]);
  append('2026-10-20', 'Bank: payment received from Demo Café Zuid', 'bank',
    [line('Bank', 46870, 0), line('Debtors', 0, 46870)]);
  append('2026-10-28', 'Bank: payment to Demo Bonen Import B.V.', 'bank',
    [line('Creditors', 130800, 0), line('Bank', 0, 130800)]);
  // A manual entry may not touch the bank, debtors, creditors or stock accounts (CONTROL_ACCOUNT in the core),
  // so the one manual entry of the demo books a cost against an accrual.
  append('2026-11-03', 'Insurance premium for November, bill still to come', 'manual',
    [line('Insurance', 18400, 0), line('Accrued expenses', 0, 18400)]);

  // ---------------------------------------------------------------- posting rules (ARCHITECTURE.md sections 4.2, 4.4 and 4.5)

  var INPUT_VAT_DEMO = 4137; // the period's deductible VAT in the VAT return case: a fixed, made-up amount

  /** Whole euros in the taxpayer's favour, as finalize() in src/server/jurisdictions/nl/taxreturn.ts: tax due down, input tax up. */
  function floorEuro(cents) { return cents - (((cents % 100) + 100) % 100); }
  function ceilEuro(cents) { return -floorEuro(-cents); }

  /**
   * Journal lines for one case. kind: service | stock | purchase | rc (one single-line document), bank (the customer
   * pays that sales invoice) or vat (the return of a period whose only sale is that invoice). All amounts in cents.
   */
  function buildPosting(kind, net, rateBp, cost, creditNote) {
    var tax = H.money.taxOn(net, rateBp), lines = [], extra = {};
    function add(account, debit, credit, taxKind) {
      lines.push({ account: account, debit_cents: debit, credit_cents: credit, tax_kind: taxKind || null });
    }
    if (kind === 'bank') { // reconcile(): the bank line against the open invoice; revenue and VAT were booked at posting
      add('Bank', net + tax, 0);
      add('Debtors', 0, net + tax);
    } else if (kind === 'vat') { // fileTaxReturn(): the tax accounts are emptied into the settlement account for the amount as filed
      var due = floorEuro(tax), deduct = ceilEuro(INPUT_VAT_DEMO), payable = due - deduct;
      var rounding = tax - INPUT_VAT_DEMO - payable; // never negative: both roundings favour the taxpayer
      add('VAT payable', tax, 0);
      add('Input VAT', 0, INPUT_VAT_DEMO);
      add('VAT settlement', payable < 0 ? -payable : 0, payable > 0 ? payable : 0);
      add('Rounding differences', 0, rounding);
      extra = { due: due, deduct: deduct, payable: payable, rounding: rounding };
    } else if (kind === 'service' || kind === 'stock') {
      add('Debtors', net + tax, 0);
      add('Revenue', 0, net, 'base');
      add('VAT payable', 0, tax, 'tax');
      if (kind === 'stock') { add('Cost of goods sold', cost, 0); add('Inventory', 0, cost); }
    } else if (kind === 'purchase') {
      add('Creditors', 0, net + tax);
      add('Inventory', net, 0, 'base');
      add('Input VAT', tax, 0, 'deduct');
    } else { // reverse charge: the VAT is not on the bill, so it is not part of what the supplier is owed
      add('Creditors', 0, net);
      add('Other costs', net, 0, 'base');
      add('Input VAT', tax, 0, 'deduct');
      add('VAT payable', 0, tax, 'tax');
    }
    lines = lines.filter(function (l) { return l.debit_cents + l.credit_cents !== 0; }); // postEntry drops zero-amount lines
    if (creditNote && kind !== 'bank' && kind !== 'vat') lines.forEach(function (l) { var d = l.debit_cents; l.debit_cents = l.credit_cents; l.credit_cents = d; });
    return { lines: lines, tax: tax, extra: extra };
  }

  // ---------------------------------------------------------------- styles (injected once)

  var CSS = [
    '.arch-ledger{display:grid;gap:18px;min-width:0}',
    '.arch-ledger h4{margin:0}',
    '.arch-ledger .seg button{min-height:40px}',
    '.arch-ledger input[type="date"]{font:inherit;color:var(--text-primary);background:var(--surface-1);border:1px solid var(--border-strong);border-radius:8px;padding:8px 10px;min-height:40px;width:100%}',
    '.arch-ledger [aria-invalid="true"]{border-color:var(--critical);box-shadow:0 0 0 1px var(--critical)}',
    '.arch-ledger-editor{display:grid;gap:12px;min-width:0;align-content:start}',
    '.arch-ledger-lines{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr) minmax(0,1fr);gap:6px}',
    '.arch-ledger-lines select,.arch-ledger-lines input{padding-inline:8px}',
    '.arch-ledger-lines input{text-align:right;font-variant-numeric:tabular-nums}',
    '.arch-ledger-head{font-size:.74rem;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--text-muted)}',
    '.arch-ledger-steps{list-style:none;margin:0;padding:0;display:grid;gap:8px;font-size:.88rem}',
    '.arch-ledger-steps li{margin:0;display:grid;grid-template-columns:6.4rem minmax(0,1fr);gap:10px;align-items:baseline}',
    '.arch-ledger-msg{margin:0;font-size:.92rem;min-width:0}',
    '.arch-ledger-list{list-style:none;margin:0;padding:0;display:grid;gap:8px}',
    '.arch-ledger-list>li{margin:0;display:grid;gap:8px;min-width:0;padding:12px 14px;border:1px solid var(--border);border-radius:var(--radius-sm)}',
    '.arch-ledger-list summary{cursor:pointer;padding-block:9px;font-size:.86rem;color:var(--text-secondary)}',
    '.arch-ledger-mono{font-family:var(--mono);font-size:.8rem;color:var(--text-secondary);overflow-wrap:anywhere}',
    '.arch-ledger-blocks{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:10px}',
    '.arch-ledger-blocks>li{margin:0;flex:1 1 210px;max-width:320px;min-width:0;display:grid;gap:4px;align-content:start;padding:12px 14px;border:1px solid var(--border-strong);border-radius:var(--radius-sm);background:var(--surface-1)}',
    '.arch-ledger-blocks>li[data-state="ok"]{border-color:var(--good)}',
    '.arch-ledger-blocks>li[data-state="fail"]{border-color:var(--critical);box-shadow:0 0 0 1px var(--critical)}',
    '.arch-ledger-blocks>li[data-state="untrusted"]{border-style:dashed}',
    '.arch-ledger-hrow{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:40px;font-size:.8rem;color:var(--text-secondary)}',
    '.arch-ledger-hash{font-family:var(--mono);font-size:.8rem;min-height:40px;padding:0 8px;color:var(--text-primary);background:var(--surface-2);border:1px solid var(--border);border-radius:6px;cursor:help}',
    '.arch-ledger-same{border-color:var(--accent);background:var(--accent-wash)}',
    '.arch-ledger-ts{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr))}',
    '.arch-ledger-t{min-width:0;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--surface-1)}',
    '.arch-ledger-t h4{padding:10px 12px 8px;border-bottom:2px solid var(--text-secondary)}',
    '.arch-ledger-t>div{display:grid;grid-template-columns:1fr 1fr;min-height:78px}',
    '.arch-ledger-side{display:grid;gap:4px;align-content:start;justify-items:start;min-width:0;padding:8px 12px 12px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}',
    '.arch-ledger-side+.arch-ledger-side{border-left:2px solid var(--text-secondary);justify-items:end;text-align:right}',
    '.arch-ledger-side small{font-size:.72rem;letter-spacing:.06em;text-transform:uppercase;color:var(--text-muted)}'
  ].join('\n');
  var cssDone = false;
  function injectCss() {
    if (cssDone) return;
    cssDone = true;
    document.head.appendChild(h('style', { text: CSS }));
  }

  // The honesty caption and the Demo badge belong to the page's figure; add them only where the page left them out.
  function caption(el, text) {
    var fig = el.closest('.fig');
    var head = fig && fig.querySelector('.fig-head');
    if (head && !head.querySelector('.demo-badge')) head.appendChild(h('span', { class: 'demo-badge', text: 'Demo' }));
    if (fig && fig.querySelector('.fig-foot')) return;
    (fig || el).appendChild(h(fig ? 'figcaption' : 'p', { class: 'fig-foot', text: text }));
  }

  /** Register a visual. The fallback children of the mount stay until build() has finished without an error. */
  function register(name, needsD3, captionText, build) {
    H.viz[name] = function (el) {
      try {
        if (needsD3 && typeof d3 === 'undefined') return;
        var root = h('div', { class: 'arch-ledger' });
        build(root);
        injectCss();
        el.replaceChildren(root);
        caption(el, captionText);
      } catch (e) {
        console.error('[helder] arch-ledger "' + name + '" failed', e);
      }
    };
  }

  // ---------------------------------------------------------------- 1. ledger: try to post a wrong entry

  // Accounts a manual entry may use. Bank, debtors, creditors and stock are left out: postManualEntry refuses them
  // (CONTROL_ACCOUNT), because they are kept by bank lines, invoices and stock movements. No VAT accounts either:
  // a line on one needs a tax code, which this editor does not have.
  var ACCOUNTS = ['Cash', 'Rent', 'Office supplies', 'Insurance', 'Prepaid expenses', 'Accrued expenses', 'Other costs'];
  var CASE = [['Rent', '950,00', ''], ['Office supplies', '86,50', ''], ['Cash', '', '1036,50']];
  var PRESETS = [
    { label: 'Balanced', date: TODAY, rows: CASE },
    { label: 'One cent off', date: TODAY, rows: CASE.slice(0, 2).concat([['Cash', '', '1036,49']]) },
    { label: 'Only one line', date: TODAY, rows: CASE.slice(0, 1) },
    { label: 'No lines', date: TODAY, rows: [] },
    { label: 'Inside a locked period', date: LOCK, rows: CASE }
  ];
  var STEPS = CHECKS.map(function (c, i) { return [c.label, i ? c.code : 'CHECK']; })
    .concat([['Next gapless number, chained to the previous hash', 'LEDGER_SEQUENCE, LEDGER_CHAIN']]);

  // Any difference tilts the beam by at least 5 degrees: the database compares whole cents,
  // so one cent off is as wrong as a thousand euros. Positive = clockwise = the credit pan goes down.
  function tilt(debit, credit) {
    if (debit === credit) return 0;
    var share = Math.abs(debit - credit) / Math.max(Math.abs(debit), Math.abs(credit));
    return (credit > debit ? 1 : -1) * (5 + 9 * Math.min(1, share));
  }

  function balanceBeam(host) {
    var PIVOT_Y = 44, HEIGHT = 160;
    var svg = d3.select(host).append('svg').attr('role', 'img');
    var stand = svg.append('path').attr('class', 'baseline');
    var bar = svg.append('line').style('stroke', 'var(--text-secondary)').style('stroke-width', 2).style('stroke-linecap', 'round');
    var pans = [['Debit', '--series-1', -1], ['Credit', '--series-2', 1]].map(function (d) {
      var g = svg.append('g');
      g.append('line').attr('class', 'baseline').attr('y2', 26);
      g.append('rect').attr('x', -30).attr('y', 26).attr('width', 60).attr('height', 6).attr('rx', 3).style('fill', 'var(' + d[1] + ')');
      g.append('text').attr('class', 'lbl').attr('text-anchor', 'middle').attr('y', 52).text(d[0]);
      return { g: g, side: d[2], value: g.append('text').attr('class', 'num').attr('text-anchor', 'middle').attr('y', 69) };
    });
    var width = 320, angle = 0, anim = null;
    function place(a) {
      angle = a;
      var cx = width / 2, arm = Math.max(60, Math.min(130, cx - 56)), rad = a * Math.PI / 180;
      var dx = arm * Math.cos(rad), dy = arm * Math.sin(rad);
      bar.attr('x1', cx - dx).attr('y1', PIVOT_Y - dy).attr('x2', cx + dx).attr('y2', PIVOT_Y + dy);
      pans.forEach(function (p) { p.g.attr('transform', 'translate(' + (cx + p.side * dx) + ',' + (PIVOT_Y + p.side * dy) + ')'); });
    }
    return {
      resize: function (w) {
        width = w;
        svg.attr('viewBox', '0 0 ' + w + ' ' + HEIGHT);
        stand.attr('d', 'M' + w / 2 + ',' + PIVOT_Y + 'V136M' + (w / 2 - 22) + ',136H' + (w / 2 + 22));
        place(angle);
      },
      set: function (debit, credit) {
        pans[0].value.text(eur(debit));
        pans[1].value.text(eur(credit));
        svg.attr('aria-label', 'Balance beam: total debit ' + eur(debit) + ', total credit ' + eur(credit) + '.');
        if (anim) anim.stop();
        if (canAnimate()) anim = M.animate(angle, tilt(debit, credit), { type: 'spring', stiffness: 160, damping: 12, onUpdate: place });
        else place(tilt(debit, credit));
      }
    };
  }

  function amountInput(label) {
    return h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '0,00', 'aria-label': label });
  }
  function cell(tag, text, cls) { return h(tag, { class: cls, text: text }); }
  function linesTable(e) {
    return h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, [
      h('thead', {}, h('tr', {}, [cell('th', 'Account'), cell('th', 'Debit', 'num'), cell('th', 'Credit', 'num')])),
      h('tbody', {}, e.lines.map(function (l) {
        return h('tr', {}, [cell('td', l.account), cell('td', l.debit_cents ? eur(l.debit_cents) : '', 'num'), cell('td', l.credit_cents ? eur(l.credit_cents) : '', 'num')]);
      }))
    ]));
  }

  function buildLedger(root) {
    var date = h('input', { type: 'date', value: TODAY });
    var desc = h('input', { type: 'text', maxlength: 300, autocomplete: 'off' });
    var grid = h('div', { class: P + 'lines', role: 'group', 'aria-label': 'Journal lines' },
      ['Account', 'Debit €', 'Credit €'].map(function (t) { return h('span', { class: P + 'head', 'aria-hidden': 'true', text: t }); }));
    var rows = [1, 2, 3, 4].map(function (n) {
      var row = {
        account: h('select', { 'aria-label': 'Line ' + n + ', account' }, ACCOUNTS.map(function (a) { return h('option', { text: a }); })),
        debit: amountInput('Line ' + n + ', debit in euros'),
        credit: amountInput('Line ' + n + ', credit in euros')
      };
      grid.append(row.account, row.debit, row.credit);
      return row;
    });
    var beamHost = h('div');
    var beam = balanceBeam(beamHost);
    var balance = h('p', { class: 'status' });
    var steps = h('ol', { class: P + 'steps', 'aria-label': 'What the database checks, in the order it checks it' }, STEPS.map(function (s) {
      return h('li', {}, [h('span', { class: 'status', text: 'not run' }), h('span', {}, [s[0] + ' ', h('code', { text: s[1] })])]);
    }));
    var msg = h('div', { class: P + 'msg', 'aria-live': 'polite' });
    var list = h('ul', { class: P + 'list', 'aria-label': 'Posted entries, newest first' });
    var count = h('span', { class: 'muted small' });
    var notes = {}, shown = 0;

    /** The editor as journal lines. Empty rows are dropped, as postEntry drops zero-amount lines. */
    function read() {
      var out = { lines: [], invalid: 0 };
      rows.forEach(function (r) {
        var amounts = [r.debit, r.credit].map(function (input) {
          var cents = toCents(input.value);
          if (isNaN(cents)) { out.invalid++; input.setAttribute('aria-invalid', 'true'); } else input.removeAttribute('aria-invalid');
          return cents;
        });
        if (!isNaN(amounts[0]) && !isNaN(amounts[1]) && (amounts[0] !== 0 || amounts[1] !== 0)) out.lines.push(line(r.account.value, amounts[0], amounts[1]));
      });
      return out;
    }
    /** failed: index of the refusing check, -1 = posted, null = not run yet. */
    function setSteps(failed) {
      var items = Array.prototype.slice.call(steps.children);
      items.forEach(function (li, i) {
        var state = failed == null ? 'not run' : failed < 0 || i < failed ? 'passed' : i === failed ? 'refused' : 'not reached';
        li.firstChild.className = 'status' + (state === 'passed' ? ' good' : state === 'refused' ? ' bad' : '');
        li.firstChild.textContent = state;
      });
      if (failed != null && canAnimate()) M.animate(items, { opacity: [0, 1], x: [-8, 0] }, { duration: 0.25, delay: M.stagger(0.07) });
    }
    function changed() {
      var lines = read().lines, debit = sum(lines, 'debit_cents'), credit = sum(lines, 'credit_cents');
      beam.set(debit, credit);
      balance.className = 'status ' + (debit === credit ? 'good' : 'bad');
      balance.textContent = debit === credit ? 'In balance'
        : 'Out of balance: ' + (debit > credit ? 'debit' : 'credit') + ' is ' + eur(Math.abs(debit - credit)) + ' higher';
      setSteps(null);
    }
    function load(preset) {
      date.value = preset.date;
      desc.value = 'Rent and office supplies, paid in cash';
      rows.forEach(function (r, i) {
        var src = preset.rows[i] || [ACCOUNTS[0], '', ''];
        r.account.value = src[0]; r.debit.value = src[1]; r.credit.value = src[2];
      });
      msg.className = P + 'msg';
      msg.replaceChildren();
      changed();
    }
    function hint(failed, lines) {
      var diff = sum(lines, 'debit_cents') - sum(lines, 'credit_cents');
      if (failed === 0) return 'A line needs exactly one side, and it must be above zero. This check has no code of its own: src/shared/errors.ts reports a failed CHECK as CONSTRAINT.';
      if (failed === 1) return (diff > 0 ? 'Debit' : 'Credit') + ' is ' + eur(Math.abs(diff)) + ' higher.' +
        (lines.length === 1 ? ' A single line can never balance, so this check fires before LEDGER_EMPTY gets a turn.' : '');
      if (failed === 2) return 'No lines are left once the empty ones are dropped. Nothing against nothing does balance, so this is the check that stops it.';
      return day(date.value) + ' is on or before the lock date. Filing a VAT return locks its period.';
    }
    function post(ev) {
      ev.preventDefault();
      var draft = read(), text = desc.value.trim();
      if (draft.invalid || !date.value || !text) {
        setSteps(null);
        message(msg, false, 'Not sent.', '', (draft.invalid ? 'Type amounts in euros, such as 950,00.' : 'An entry needs a date and a description.') +
          ' The API checks its input before anything reaches the database.');
        return;
      }
      var res = store.post(date.value, text, draft.lines);
      setSteps(res.failed);
      if (res.failed < 0) {
        var e = res.entry;
        message(msg, true, 'Posted as entry ' + e.entry_no + '.', '', 'Hash ' + short(e.hash) + ', chained to the hash of entry ' + (e.entry_no - 1) + '.');
      } else {
        var c = CHECKS[res.failed];
        message(msg, false, 'Refused.', c.code + ': ' + c.message, hint(res.failed, draft.lines));
        shake(form);
      }
    }

    function refuse(e, verb) {
      message(notes[e.entry_no], false, 'Refused.', 'LEDGER_IMMUTABLE: posted entries cannot be ' + verb + '; post a reversal',
        'The trigger sits in the database, so no screen, script or AI proposal can get past it. A wrong entry is corrected by posting its mirror image.');
      shake(notes[e.entry_no].parentNode);
    }
    function reverse(e) {
      var res = store.reverse(e.entry_no); // on success the store emits and the list below is rebuilt
      if (res.refused) { message(notes[e.entry_no], false, 'Not reversed.', '', res.refused); shake(notes[e.entry_no].parentNode); return; }
      message(notes[e.entry_no], true, 'Reversed.', '', 'Entry ' + res.entry.entry_no + ' is its mirror image: every debit became a credit. It is dated ' +
        day(TODAY) + ' and points back through reverses_id. Both entries stay in the books.');
    }
    function action(label, e, fn) {
      return h('button', { class: 'btn', type: 'button', text: label, 'aria-label': label + ' entry ' + e.entry_no, onclick: fn });
    }
    function entryItem(e) {
      var by = store.entries.filter(function (x) { return x.reverses_id === e.entry_no; })[0];
      notes[e.entry_no] = h('div', { class: P + 'msg', 'aria-live': 'polite' });
      return h('li', {}, [
        h('div', { class: 'spread' }, [
          h('div', { class: 'row' }, [
            h('strong', { text: 'Entry ' + e.entry_no }), h('span', { class: 'muted small', text: day(e.date) }), h('span', { class: 'tag', text: e.source_type }),
            e.reverses_id && h('span', { class: 'tag must', text: 'reverses entry ' + e.reverses_id }),
            by && h('span', { class: 'tag must', text: 'reversed by entry ' + by.entry_no })
          ]),
          h('strong', { class: 'num', text: eur(total(e)) })
        ]),
        h('div', { text: e.description }),
        h('div', { class: P + 'mono', text: 'hash ' + short(e.hash) }),
        h('details', {}, [h('summary', { text: 'Show the lines' }), linesTable(e)]),
        h('div', { class: 'row' }, [
          action('Edit', e, function () { refuse(e, 'changed'); }),
          action('Delete', e, function () { refuse(e, 'deleted'); }),
          action('Reverse', e, function () { reverse(e); })
        ]),
        notes[e.entry_no]
      ]);
    }
    function renderList() {
      notes = {};
      list.replaceChildren.apply(list, store.entries.slice().reverse().map(entryItem));
      count.textContent = store.entries.length + ' entries, numbered 1 to ' + store.entries.length + ' without a gap';
      if (shown && store.entries.length > shown && canAnimate()) M.animate(list.firstChild, { opacity: [0, 1], y: [-12, 0] }, { duration: 0.45, ease: H.ease });
      shown = store.entries.length;
    }

    var form = h('form', { class: P + 'editor', novalidate: true, onsubmit: post, oninput: changed }, [
      h('div', { class: 'row', role: 'group', 'aria-label': 'Load a case' }, PRESETS.map(function (p) {
        return h('button', { class: 'btn', type: 'button', text: p.label, onclick: function () { load(p); } });
      })),
      h('div', { class: 'grid', style: '--min:130px' }, [
        h('label', { class: 'field' }, [h('span', { text: 'Date' }), date]),
        h('div', { class: 'field' }, [h('span', { text: 'Books locked up to' }), h('b', { text: day(store.lock) })])
      ]),
      h('label', { class: 'field' }, [h('span', { text: 'Description' }), desc]),
      grid,
      h('div', { class: 'row' }, [
        h('button', { class: 'btn primary', type: 'submit', text: 'Post' }),
        h('span', { class: 'muted small', text: 'Empty lines are left out, as postEntry does.' })
      ])
    ]);
    root.append(
      h('div', { class: 'grid', style: '--min:300px' }, [form, h('div', { class: 'stack' }, [beamHost, balance, steps, msg])]),
      h('div', { class: 'stack' }, [h('div', { class: 'spread' }, [h('h4', { text: 'Posted entries' }), count]), list])
    );
    load(PRESETS[0]);
    renderList();
    store.subs.push(renderList);
    H.onResize(beamHost, beam.resize);
  }

  // ---------------------------------------------------------------- 2. chain: tamper with history

  var WORDS = { ok: ['good', 'matches'], fail: ['bad', 'hash mismatch'], untrusted: ['warn', 'not trustworthy'] };

  function buildChain(root) {
    var run = 0; // bumped on every re-render and every check, so a walk in progress stops when the data changes
    var blocks = h('ol', { class: P + 'blocks', 'aria-label': 'Posted entries, oldest first' });
    var msg = h('p', { class: P + 'msg', 'aria-live': 'polite' });
    var tamperBtn = h('button', { class: 'btn', type: 'button', text: "Change an amount in entry 3 behind the database's back",
      onclick: function () { store.tamper(); checkBtn.focus(); } });
    var checkBtn = h('button', { class: 'btn primary', type: 'button', text: 'Check the chain', onclick: check });
    var undoBtn = h('button', { class: 'btn', type: 'button', text: 'Undo', onclick: function () { store.undo(); tamperBtn.focus(); } });

    function showHash(chip, title, value) {
      H.tip.show(chip, title, [{ label: value.match(/.{8}/g).join(' ') }]);
      blocks.querySelectorAll('[data-h="' + value + '"]').forEach(function (c) { c.classList.add(P + 'same'); });
    }
    function hideHash() {
      H.tip.hide();
      blocks.querySelectorAll('.' + P + 'same').forEach(function (c) { c.classList.remove(P + 'same'); });
    }
    function hashRow(name, value, no) {
      if (!value) return h('div', { class: P + 'hrow' }, [h('span', { text: name }), h('span', { text: 'none: first entry' })]);
      var title = name + ' of entry ' + no;
      var show = function () { showHash(chip, title, value); };
      var chip = h('button', { class: P + 'hash', type: 'button', 'data-h': value, text: short(value), 'aria-label': title + ': ' + value,
        onclick: show, onfocus: show, onblur: hideHash,
        onpointerenter: function (ev) { if (ev.pointerType === 'mouse') show(); },
        onpointerleave: function (ev) { if (ev.pointerType === 'mouse') hideHash(); } });
      return h('div', { class: P + 'hrow' }, [h('span', { text: name }), chip]);
    }
    function block(e) {
      return h('li', {}, [
        h('div', { class: 'spread' }, [h('strong', { text: 'Entry ' + e.entry_no }), h('span', { class: 'status', hidden: true })]),
        h('div', { class: 'small muted', text: e.description }),
        h('div', { class: 'row' }, [
          h('span', { class: 'num', text: eur(total(e)) }),
          store.tampered && e.entry_no === 3 && h('span', { class: 'tag must', text: 'changed' })
        ]),
        hashRow('prev_hash', e.prev_hash, e.entry_no),
        hashRow('hash', e.hash, e.entry_no),
        h('div', { class: P + 'mono', hidden: true })
      ]);
    }
    function mark(li, result, entry) {
      var status = li.querySelector('.status'), detail = li.lastChild;
      li.setAttribute('data-state', result ? result.state : '');
      status.hidden = !result;
      detail.hidden = !result || result.state !== 'fail';
      if (!result) return;
      status.className = 'status ' + WORDS[result.state][0];
      status.textContent = WORDS[result.state][1];
      detail.textContent = 'recomputed ' + short(result.recomputed) + ' is not the stored ' + short(entry.hash);
    }
    function verdict(results) {
      var n = results.length, at = results.map(function (r) { return r.state; }).indexOf('fail') + 1;
      if (!at) return 'All ' + n + ' entries recompute to their stored hash, and every prev_hash equals the hash before it. The chain is intact.';
      var rest = at === n ? '' : ' To hide that, its hash would have to be rewritten, and then the prev_hash of the next entry would be wrong, and so on. So ' +
        (at + 1 === n ? 'entry ' + n : 'entries ' + (at + 1) + ' to ' + n) + ' can no longer be vouched for either.';
      return 'Entry ' + at + ' no longer matches its stored hash: its content was changed after it was posted.' + rest;
    }
    function check() {
      var token = ++run, results = verifyChain(store.entries), items = Array.prototype.slice.call(blocks.children);
      var pause = canAnimate() ? 380 : 0;
      items.forEach(function (li) { mark(li, null); });
      store.marks = [];
      emitMarks();
      msg.textContent = 'Recomputing every hash, oldest entry first.';
      (function step(i) {
        if (token !== run) return;
        if (i === items.length) { msg.textContent = verdict(results); return; }
        mark(items[i], results[i], store.entries[i]);
        store.marks[i] = results[i].state;
        emitMarks();
        if (!pause) return step(i + 1);
        M.animate(items[i], { scale: [1, 1.05, 1] }, { duration: 0.3 });
        setTimeout(step, pause, i + 1);
      })(0);
    }
    function render() {
      run++;
      hideHash();
      store.marks = []; // the data changed, so the last verdict no longer holds
      emitMarks();
      blocks.replaceChildren.apply(blocks, store.entries.map(block));
      tamperBtn.disabled = !!store.tampered;
      undoBtn.disabled = !store.tampered;
      msg.textContent = store.tampered
        ? 'Entry 3 now shows ' + eur(total(store.entries[2])) + ' where it was ' + eur(sum(store.tampered.lines, 'debit_cents')) +
          '. It still balances, and its stored hash was not touched. Nothing looks wrong until the chain is checked.'
        : 'Each block stores the hash of the block before it. Focus or point at a hash to see it in full and where it is repeated.';
    }

    root.append(h('div', { class: 'row' }, [tamperBtn, checkBtn, undoBtn]), msg, blocks);
    render();
    store.subs.push(render);
  }

  // ---------------------------------------------------------------- 3. posting: what an invoice does to the books

  var KINDS = [
    { value: 'service', label: 'Sale of a service', rate: 2100,
      text: 'Demo Café Zuid is invoiced for a barista training. The customer owes the full amount; the VAT in it is owed on to the tax office.' },
    { value: 'stock', label: 'Sale of stock', rate: 900,
      text: 'Demo Café Zuid buys Espresso blend 1 kg (ESP-1KG). Besides the invoice lines, the goods leave the stock at what they cost.' },
    { value: 'purchase', label: 'Purchase bill', rate: 900,
      text: 'Demo Bonen Import B.V. bills green coffee. It enters the stock at the net amount; the VAT on the bill can be claimed back.' },
    { value: 'rc', label: 'Purchase, reverse charge', rate: 2100,
      text: 'A supplier in another EU country bills a service without VAT ("btw verlegd": the VAT is shifted to the buyer). The buyer works out the VAT, owes it and claims it back in one entry.' },
    { value: 'bank', label: 'Bank payment', rate: 2100,
      text: 'Demo Café Zuid pays its invoice and the bank line is matched to it. Money arrives in the bank and the customer no longer owes it. Revenue and VAT do not move: they were booked when the invoice was posted.' },
    { value: 'vat', label: 'VAT return', rate: 2100,
      text: 'The return of a period with one sale (the amount below) and ' + eur(INPUT_VAT_DEMO) + ' of VAT on purchases. Filing it empties the VAT accounts into one settlement account, for the amount as filed in whole euros.' }
  ];
  var RATES = [{ value: 2100, label: '21%' }, { value: 900, label: '9%' }, { value: 0, label: '0%' }];
  var MAX_NET = 10000000; // € 100.000: keeps every amount inside its T-account column

  function taxNote(state, tax, extra) {
    var pct = state.rate / 100 + '%', exact = (state.net * state.rate) % 10000 === 0;
    if (state.kind === 'bank') return 'The customer pays the invoice total: ' + eur(state.net) + ' plus ' + pct + ' VAT of ' + eur(tax) + ' = ' + eur(state.net + tax) + '.';
    if (state.kind === 'vat') {
      return 'VAT on sales ' + eur(tax) + ' is filed as ' + eur(extra.due) + ' (rounded down to whole euros). VAT on purchases ' + eur(INPUT_VAT_DEMO) +
        ' is filed as ' + eur(extra.deduct) + ' (rounded up). ' + (extra.payable < 0 ? 'To receive: ' + eur(-extra.payable) : 'To pay: ' + eur(extra.payable)) +
        '. The ' + eur(extra.rounding) + ' that the rounding leaves behind is booked as a rounding difference, so the entry still balances to the cent.';
    }
    if (!state.rate) return 'At 0% there is no VAT, and postEntry drops the zero lines.';
    var sums = exact ? pct + ' of ' + eur(state.net) + ' = ' + eur(tax) + '.'
      : pct + ' of ' + eur(state.net) + ' is ' + (state.net * state.rate / 10000).toLocaleString('nl-NL', { maximumFractionDigits: 4 }) +
        ' cents. Rounded once, half away from zero: ' + eur(tax) + '.';
    return (state.kind === 'rc' ? 'VAT worked out by the buyer and left out of the amount owed to the supplier: ' : 'VAT: ') + sums;
  }

  function buildPostingDemo(root) {
    var state = { kind: 'service', net: 43000, rate: 2100, cost: 25800, credit: false };
    var about = h('p', { class: 'small muted' });
    var note = h('p', { class: 'small' });
    var cards = h('div', { class: P + 'ts' });
    var totals = h('strong', { class: 'num', 'aria-live': 'polite' });
    var verdict = h('span', { class: 'status' });
    var netIn = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: euros(state.net) });
    var netRange = h('input', { type: 'range', min: 10, max: 5000, step: 10, 'aria-label': 'Net amount, slider from € 10 to € 5.000' });
    var costIn = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: euros(state.cost) });
    var costField = h('label', { class: 'field' }, [h('span', { text: 'Cost of the goods (moving average)' }), costIn]);
    var creditIn = h('input', { type: 'checkbox' });
    var creditField = h('label', { class: 'switch' }, [creditIn, 'Credit note']);
    var netLabel = h('span', {});
    var rateSeg = seg('VAT rate', RATES, function (v) { state.rate = Number(v); render(true); });
    var kindSeg = seg('Case', KINDS, function (v) {
      state.kind = v;
      state.rate = kindOf(v).rate; // each case starts at its usual rate; the reader can still change it
      rateSeg.set(state.rate);
      render(true);
    });

    function kindOf(value) { return KINDS.filter(function (k) { return k.value === value; })[0]; }
    function amount(cents, taxKind, animate) {
      var num = h('span', { class: 'num' });
      if (animate) H.countUp(num, cents, eur); else num.textContent = eur(cents);
      return h('span', { class: 'row' }, [num, taxKind && h('span', { class: 'tag', text: taxKind })]);
    }
    function tAccount(account, animate) {
      function side(name, key) {
        return h('div', { class: P + 'side' }, [h('small', { text: name })].concat(
          account.lines.filter(function (l) { return l[key] > 0; }).map(function (l) { return amount(l[key], l.tax_kind, animate); })));
      }
      return h('div', { class: P + 't', role: 'group', 'aria-label': 'T-account ' + account.name },
        [h('h4', { text: account.name }), h('div', {}, [side('Debit', 'debit_cents'), side('Credit', 'credit_cents')])]);
    }
    function render(animate) {
      var plain = state.kind === 'bank' || state.kind === 'vat'; // not a document: no credit note, and the amount is the sale behind it
      var posting = buildPosting(state.kind, state.net, state.rate, state.cost, state.credit && !plain), accounts = [];
      creditField.hidden = plain;
      netLabel.textContent = plain ? 'Net amount of the sale in euros, without VAT' : 'Net amount in euros, without VAT';
      posting.lines.forEach(function (l) {
        var a = accounts.filter(function (x) { return x.name === l.account; })[0];
        if (!a) accounts.push(a = { name: l.account, lines: [] });
        a.lines.push(l);
      });
      var els = accounts.map(function (a) { return tAccount(a, animate); });
      var debit = sum(posting.lines, 'debit_cents'), credit = sum(posting.lines, 'credit_cents');
      cards.replaceChildren.apply(cards, els);
      costField.hidden = state.kind !== 'stock';
      about.textContent = kindOf(state.kind).text + (state.credit && !plain ? ' As a credit note, every line swaps sides.' +
        (state.kind === 'purchase' ? ' In the product the goods then leave the stock at the current average cost, and any difference goes to a price variance account; that line is left out here.' : '') : '');
      note.textContent = taxNote(state, posting.tax, posting.extra);
      totals.textContent = 'Total debit ' + eur(debit) + (debit === credit ? ' = ' : ' ≠ ') + 'total credit ' + eur(credit);
      verdict.className = 'status ' + (debit === credit ? 'good' : 'bad');
      verdict.textContent = debit === credit ? 'Balanced' : 'Out of balance';
      if (animate && canAnimate()) M.animate(els, { opacity: [0, 1], y: [10, 0] }, { duration: 0.35, delay: M.stagger(0.05), ease: H.ease });
    }
    /** Typed euros -> state[key] when it is a usable amount; otherwise the field is marked and the old value stays. */
    function typed(input, key, min) {
      var cents = toCents(input.value), ok = cents >= min && cents <= MAX_NET;
      if (ok) { state[key] = cents; input.removeAttribute('aria-invalid'); } else input.setAttribute('aria-invalid', 'true');
      return ok;
    }

    netIn.addEventListener('input', function () { if (typed(netIn, 'net', 1)) { netRange.value = state.net / 100; render(false); } });
    netRange.addEventListener('input', function () {
      state.net = Number(netRange.value) * 100;
      netIn.value = euros(state.net);
      netIn.removeAttribute('aria-invalid');
      render(false);
    });
    costIn.addEventListener('input', function () { if (typed(costIn, 'cost', 0)) render(false); });
    creditIn.addEventListener('change', function () { state.credit = creditIn.checked; render(true); });

    root.append(
      kindSeg.el, about,
      h('div', { class: 'fig-controls' }, [
        h('div', { class: 'stack', style: 'gap:4px' }, [h('label', { class: 'field' }, [netLabel, netIn]), netRange]),
        h('div', { class: 'field' }, [h('span', { text: 'VAT rate' }), rateSeg.el]),
        costField,
        creditField
      ]),
      note, cards,
      h('div', { class: 'spread' }, [totals, verdict]),
      h('p', { class: 'small muted', text: 'The tags are the tax_kind of a line, which is what the VAT return adds up: base is the amount the VAT is worked out on, tax is VAT owed, deduct is VAT to claim back.' })
    );
    netRange.value = state.net / 100;
    kindSeg.set(state.kind);
    rateSeg.set(state.rate);
    render(false);
  }

  // ---------------------------------------------------------------- registry

  register('ledger', true,
    'A browser re-enactment of the triggers in src/server/schema.sql, with made-up figures. In the product they run inside SQLite, so no code path can skip them.',
    buildLedger);
  register('chain', false,
    'A browser re-enactment with made-up entries. In the product, verifyChain (src/server/core/ledger.ts) recomputes every hash and compares it with the stored one. ' +
    'Entry numbers are gapless, so an entry deleted from the middle shows as well.',
    buildChain);
  register('posting', false,
    'A browser re-enactment of the posting rules in docs/ARCHITECTURE.md sections 4.2, 4.4 and 4.5, with made-up amounts and plain account names. ' +
    'The real rules are in src/server/core (documents.ts, bank.ts, taxreturn.ts).',
    buildPostingDemo);

  // The pure parts, for the node check and for anyone who wants to poke at them in the console.
  H.archLedger = { sha256: sha256, canonical: canonical, hashOf: hashOf, toCents: toCents, checkPost: checkPost,
    verifyChain: verifyChain, buildPosting: buildPosting, tilt: tilt, store: store, CHECKS: CHECKS, floorEuro: floorEuro, ceilEuro: ceilEuro };
})();
