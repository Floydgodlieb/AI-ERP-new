/* Helder docs — shared behaviour. A classic script on purpose: module scripts do not load from file://.
   Expects (optionally) the globals d3, Motion and THREE from docs/vendor/. Everything degrades to
   plain readable HTML when a library is missing or the reader prefers reduced motion. */
(function () {
  'use strict';

  var root = document.documentElement;
  var M = window.Motion;
  var mqReduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  var mqDark = window.matchMedia('(prefers-color-scheme: dark)');
  var H = (window.Helder = window.Helder || {});

  H.reduced = function () { return mqReduce.matches; };
  /** Read a CSS custom property, e.g. Helder.css('--series-1'). */
  H.css = function (name, el) { return getComputedStyle(el || root).getPropertyValue(name).trim(); };
  /** Categorical colour for slot 1..8 (fixed order, never cycled). */
  H.series = function (i) { return H.css('--series-' + i); };
  H.ready = function (fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn); else fn();
  };

  // ---------------------------------------------------------------- theme

  var THEME_KEY = 'helder.docs.theme';
  function announceTheme() { window.dispatchEvent(new CustomEvent('helder:theme', { detail: H.theme.get() })); }
  H.theme = {
    get: function () { return root.dataset.theme || (mqDark.matches ? 'dark' : 'light'); },
    set: function (t) {
      root.dataset.theme = t;
      try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* private mode: theme just won't persist */ }
      announceTheme();
    },
    toggle: function () { H.theme.set(H.theme.get() === 'dark' ? 'light' : 'dark'); }
  };
  mqDark.addEventListener('change', function () { if (!root.dataset.theme) announceTheme(); });

  // ---------------------------------------------------------------- formatting (Dutch conventions, like the product)

  var nfEur = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
  var nfEur0 = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  var nfEurK = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', notation: 'compact', maximumFractionDigits: 1 });
  var nfInt = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 0 });
  H.fmt = {
    /** Integer cents -> "€ 1.234,56". */
    eur: function (cents) { return nfEur.format(cents / 100); },
    /** Integer cents -> "€ 1.235" (whole euros). */
    eur0: function (cents) { return nfEur0.format(Math.round(cents / 100)); },
    /** Integer cents -> compact, for axis ticks: "€ 12K". */
    eurK: function (cents) { return nfEurK.format(cents / 100); },
    int: function (n) { return nfInt.format(n); },
    pct: function (ratio, digits) { return (ratio * 100).toFixed(digits || 0).replace('.', ',') + '%'; }
  };

  // ---------------------------------------------------------------- exact money maths (ported from src/shared/money.ts)
  // Demos use the same integer rules as the product: cents, thousandths, basis points; half away from zero.

  function assertInt(n) { if (!Number.isSafeInteger(n)) throw new RangeError('expected a whole number, got ' + n); return n; }
  function mulDiv(a, b, d) {
    assertInt(a); assertInt(b); assertInt(d);
    if (d === 0) throw new RangeError('division by zero');
    var n = BigInt(a) * BigInt(b), den = BigInt(d);
    var negative = (n < 0n) !== (den < 0n);
    var an = n < 0n ? -n : n, ad = den < 0n ? -den : den;
    var q = (an * 2n + ad) / (ad * 2n);
    return Number(negative ? -q : q);
  }
  H.money = {
    QTY_SCALE: 1000, BP_SCALE: 10000, FX_SCALE: 1000000,
    /** round(a * b / d), half away from zero, exact. */
    mulDiv: mulDiv,
    /** qty (thousandths) x unit price (cents) less discount (basis points), rounded once. */
    lineNet: function (qtyMilli, unitPrice, discountBp) { return mulDiv(qtyMilli * (10000 - (discountBp || 0)), unitPrice, 1000 * 10000); },
    /** Tax in cents on a base in cents at a rate in basis points (2100 = 21%). */
    taxOn: function (base, rateBp) { return mulDiv(base, rateBp, 10000); },
    /** Document currency -> base currency at rate_micro. */
    toBase: function (amountFc, rateMicro) { return mulDiv(amountFc, rateMicro, 1000000); },
    /** Split total over weights so the parts add up exactly (largest remainder). */
    allocate: function (total, weights) {
      if (!weights.length) return [];
      var abs = weights.map(function (w) { return Math.abs(assertInt(w)); });
      var sum = abs.reduce(function (s, w) { return s + w; }, 0);
      if (sum === 0) { var z = weights.map(function () { return 0; }); z[0] = total; return z; }
      var sign = total < 0 ? -1 : 1, t = BigInt(Math.abs(assertInt(total))), bs = BigInt(sum);
      var parts = abs.map(function (w) { return (t * BigInt(w)) / bs; });
      var rems = abs.map(function (w, i) { return { i: i, r: (t * BigInt(w)) % bs }; });
      var left = Number(t - parts.reduce(function (s, p) { return s + p; }, 0n));
      rems.sort(function (x, y) { return y.r > x.r ? 1 : y.r < x.r ? -1 : x.i - y.i; });
      var out = parts.map(Number);
      for (var k = 0; k < rems.length && left > 0; k++, left--) out[rems[k].i] += 1;
      return out.map(function (p) { return p * sign; });
    }
  };

  // ---------------------------------------------------------------- visual registry
  // A visual module registers Helder.viz.<name> = function (el) {...}. Any element with data-mount="<name>"
  // is handed to it at boot. The element's existing children are the fallback: the function replaces them
  // only once it can render, so a missing library or an error leaves readable text behind.

  H.viz = H.viz || {};
  H.mountAll = function (scope) {
    (scope || document).querySelectorAll('[data-mount]').forEach(function (el) {
      var name = el.getAttribute('data-mount'), fn = H.viz[name];
      if (el.__mounted) return;
      if (!fn) { console.warn('[helder] no visual registered for "' + name + '"'); return; }
      el.__mounted = true;
      try { fn(el); } catch (e) { console.error('[helder] visual "' + name + '" failed', e); el.classList.add('mount-failed'); }
    });
  };

  // ---------------------------------------------------------------- tooltip (one shared element; enhances, never gates)

  var tipEl = null;
  H.tip = {
    /** show(pointerEvent | element, title, [{label, value, color}]) */
    show: function (at, title, rows) {
      if (!tipEl) {
        tipEl = document.createElement('div');
        tipEl.className = 'tip';
        tipEl.setAttribute('role', 'tooltip');
        document.body.appendChild(tipEl);
      }
      tipEl.textContent = '';
      if (title) {
        var t = document.createElement('div');
        t.className = 'tip-title';
        t.textContent = title;
        tipEl.appendChild(t);
      }
      (rows || []).forEach(function (r) {
        var row = document.createElement('div');
        row.className = 'tip-row';
        if (r.color) { var sw = document.createElement('i'); sw.style.background = r.color; row.appendChild(sw); }
        var l = document.createElement('span'); l.textContent = r.label; row.appendChild(l);
        if (r.value != null) { var v = document.createElement('b'); v.textContent = r.value; row.appendChild(v); }
        tipEl.appendChild(row);
      });
      tipEl.hidden = false;
      H.tip.move(at);
    },
    move: function (at) {
      if (!tipEl || tipEl.hidden || !at) return;
      var x, y;
      if (at.clientX != null) { x = at.clientX; y = at.clientY; }
      else if (at.getBoundingClientRect) { var b = at.getBoundingClientRect(); x = b.left + b.width / 2; y = b.top; }
      else return;
      var w = tipEl.offsetWidth, h = tipEl.offsetHeight, pad = 10;
      var left = x + 14; if (left + w + pad > window.innerWidth) left = x - w - 14;
      var top = y - h - 12; if (top < pad) top = y + 20;
      tipEl.style.left = Math.max(pad, left) + 'px';
      tipEl.style.top = Math.max(pad, top) + 'px';
    },
    hide: function () { if (tipEl) tipEl.hidden = true; }
  };
  window.addEventListener('scroll', H.tip.hide, { passive: true });

  // ---------------------------------------------------------------- responsive redraw

  /** Calls fn(width) now and whenever the element's width changes. Returns a disposer. */
  H.onResize = function (el, fn) {
    var last = -1, raf = 0;
    function run() { raf = 0; var w = Math.round(el.clientWidth); if (w && w !== last) { last = w; fn(w); } }
    var ro = new ResizeObserver(function () { if (!raf) raf = requestAnimationFrame(run); });
    ro.observe(el);
    run();
    return function () { ro.disconnect(); };
  };

  // ---------------------------------------------------------------- motion: reveal on scroll, count-up

  var EASE = [0.22, 1, 0.36, 1];
  H.ease = EASE;

  /** Fade and lift .reveal elements as they enter the viewport; [data-stagger] staggers the children. */
  H.reveal = function (scope) {
    if (!M || !M.inView || !M.animate || H.reduced()) { root.classList.remove('motion'); return; }
    (scope || document).querySelectorAll('.reveal').forEach(function (el) {
      if (el.__revealed) return;
      el.__revealed = true;
      M.inView(el, function () {
        var staggered = el.hasAttribute('data-stagger');
        var targets = staggered ? Array.prototype.slice.call(el.children) : [el];
        if (!targets.length) return;
        M.animate(targets, { opacity: [0, 1], y: [18, 0] },
          { duration: 0.6, ease: EASE, delay: staggered ? M.stagger(0.06) : 0 });
      }, { margin: '0px 0px -8% 0px' });
    });
  };

  /** Animate a number into el. fmt(value) -> string. */
  H.countUp = function (el, to, fmt) {
    fmt = fmt || function (v) { return H.fmt.int(Math.round(v)); };
    if (!M || !M.animate || H.reduced()) { el.textContent = fmt(to); return; }
    M.animate(0, to, { duration: 1.1, ease: EASE, onUpdate: function (v) { el.textContent = fmt(v); } });
  };

  function initCounts() {
    document.querySelectorAll('[data-count]').forEach(function (el) {
      var to = Number(el.getAttribute('data-count'));
      if (!isFinite(to)) return;
      if (!M || !M.inView || H.reduced()) { el.textContent = H.fmt.int(to); return; }
      el.textContent = '0';
      M.inView(el, function () { H.countUp(el, to); });
    });
  }

  // ---------------------------------------------------------------- "on this page" navigation + scroll spy

  function initToc() {
    var nav = document.getElementById('toc');
    var sections = Array.prototype.slice.call(document.querySelectorAll('main section[id][data-title]'));
    if (!nav || !sections.length) return;
    var label = document.createElement('div');
    label.className = 'toc-label';
    label.textContent = 'On this page';
    nav.appendChild(label);
    var links = {};
    sections.forEach(function (s) {
      var a = document.createElement('a');
      a.href = '#' + s.id;
      a.textContent = s.getAttribute('data-title');
      nav.appendChild(a);
      links[s.id] = a;
    });
    var current = null;
    function setCurrent(id) {
      if (id === current || !links[id]) return;
      if (current) links[current].removeAttribute('aria-current');
      current = id;
      var a = links[id];
      a.setAttribute('aria-current', 'true');
      // keep the active chip visible in the horizontal (phone) layout without moving the page
      if (nav.scrollWidth > nav.clientWidth) {
        nav.scrollTo({ left: a.offsetLeft - (nav.clientWidth - a.offsetWidth) / 2, behavior: H.reduced() ? 'auto' : 'smooth' });
      }
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) setCurrent(e.target.id); });
    }, { rootMargin: '-25% 0px -65% 0px' });
    sections.forEach(function (s) { io.observe(s); });
    setCurrent(sections[0].id);
  }

  // ---------------------------------------------------------------- small UI wiring

  function initChrome() {
    var page = document.body.getAttribute('data-page');
    document.querySelectorAll('.nav a[data-nav]').forEach(function (a) {
      if (a.getAttribute('data-nav') === page) a.setAttribute('aria-current', 'page');
    });
    document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
      b.addEventListener('click', H.theme.toggle);
    });
    // "Show as table" buttons: <button data-toggle="#id" aria-expanded="false">
    document.querySelectorAll('button[data-toggle]').forEach(function (b) {
      var target = document.querySelector(b.getAttribute('data-toggle'));
      if (!target) return;
      b.setAttribute('aria-expanded', String(!target.hidden));
      b.addEventListener('click', function () {
        target.hidden = !target.hidden;
        b.setAttribute('aria-expanded', String(!target.hidden));
      });
    });
  }

  // ---------------------------------------------------------------- Three.js stage

  /**
   * Mount a WebGL scene in `el` (give it the class "three" and a height).
   * setup(ctx) builds the scene and may return { update(t, dt), resize(w, h), theme() }.
   * ctx: { THREE, scene, camera, renderer, el, pointer:{x,y,inside}, reduced, invalidate(), color(cssVar) }
   * Renders only while on screen and the tab is visible. With reduced motion there is no loop:
   * one frame per invalidate() (so interaction still works, nothing moves on its own).
   * Returns null (and adds .no-webgl, leaving the element's fallback children visible) when
   * Three.js or WebGL is unavailable.
   */
  H.three = function (el, setup) {
    var THREE = window.THREE;
    function fail() { el.classList.add('no-webgl'); return null; }
    if (!THREE || !window.WebGLRenderingContext) return fail();
    var renderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' }); }
    catch (e) { return fail(); }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    var canvas = renderer.domElement;
    canvas.setAttribute('aria-hidden', 'true');
    el.appendChild(canvas);
    el.classList.add('has-webgl');

    var raf = 0, last = 0, visible = false;
    var ctx = {
      THREE: THREE,
      renderer: renderer,
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(40, 1, 0.1, 200),
      el: el,
      canvas: canvas,
      pointer: { x: 0, y: 0, inside: false },
      reduced: H.reduced(),
      invalidate: kick,
      color: function (cssVar) { return new THREE.Color(H.css(cssVar) || '#888888'); }
    };
    var api = setup(ctx) || {};

    function frame(now) {
      raf = 0;
      var dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now;
      if (api.update) api.update(now / 1000, dt);
      renderer.render(ctx.scene, ctx.camera);
      if (!ctx.reduced) kick();
    }
    function kick() { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame); }
    function size() {
      var w = el.clientWidth || 1, h = el.clientHeight || 1;
      renderer.setSize(w, h, false);
      ctx.camera.aspect = w / h;
      ctx.camera.updateProjectionMatrix();
      if (api.resize) api.resize(w, h);
      kick();
    }

    new ResizeObserver(size).observe(el);
    new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      if (visible) { last = 0; kick(); }
    }, { rootMargin: '100px' }).observe(el);
    document.addEventListener('visibilitychange', function () { last = 0; kick(); });
    mqReduce.addEventListener('change', function () { ctx.reduced = mqReduce.matches; kick(); });
    window.addEventListener('helder:theme', function () { if (api.theme) api.theme(); kick(); });
    el.addEventListener('pointermove', function (e) {
      var b = el.getBoundingClientRect();
      ctx.pointer.x = ((e.clientX - b.left) / b.width) * 2 - 1;
      ctx.pointer.y = -(((e.clientY - b.top) / b.height) * 2 - 1);
      ctx.pointer.inside = true;
      if (ctx.reduced) kick();
    });
    el.addEventListener('pointerleave', function () { ctx.pointer.inside = false; if (ctx.reduced) kick(); });
    size();
    return ctx;
  };

  // ---------------------------------------------------------------- build-plan progress (shared by the overview and the plan page)

  var PLAN_KEY = 'helder.plan.v1';
  H.plan = (function () {
    var listeners = [];
    function data() { return window.HELDER_PLAN || { phases: [], lanes: [] }; }
    function load() {
      try { var s = JSON.parse(localStorage.getItem(PLAN_KEY) || '{}'); return s && typeof s === 'object' ? s : {}; }
      catch (e) { return {}; }
    }
    var state = load(); // { taskId: true|false } — only the reader's own ticks; defaults live in plan-data.js
    function save() { try { localStorage.setItem(PLAN_KEY, JSON.stringify(state)); } catch (e) { /* not persisted */ } }
    function emit() { listeners.forEach(function (fn) { fn(); }); }
    function tasks() {
      var out = [];
      data().phases.forEach(function (p) { p.tasks.forEach(function (t) { out.push(t); }); });
      return out;
    }
    function isDone(task) {
      return Object.prototype.hasOwnProperty.call(state, task.id) ? !!state[task.id] : !!task.done;
    }
    window.addEventListener('storage', function (e) { if (e.key === PLAN_KEY) { state = load(); emit(); } });
    return {
      data: data,
      tasks: tasks,
      isDone: isDone,
      set: function (id, done) { state[id] = !!done; save(); emit(); },
      /** Forget the reader's ticks and go back to the defaults in plan-data.js. */
      reset: function () { state = {}; save(); emit(); },
      stats: function () {
        var phases = data().phases.map(function (p) {
          var done = p.tasks.filter(isDone).length;
          return { id: p.id, title: p.title, total: p.tasks.length, done: done };
        });
        var total = 0, done = 0;
        phases.forEach(function (p) { total += p.total; done += p.done; });
        return { total: total, done: done, ratio: total ? done / total : 0, phases: phases };
      },
      onChange: function (fn) { listeners.push(fn); }
    };
  })();

  // ---------------------------------------------------------------- boot

  H.ready(function () {
    initChrome();
    initToc();
    initCounts();
    H.mountAll();
    H.reveal();
  });
})();
