import { global } from './env.js';
import { esc, num } from './util.js';
import { etTime, fmtClock } from './time.js';
import { ALERT_LABEL, ICONS, keepFocus } from './components/layout.js';

/**
 * Alerts in the reader's browser: the price crossing a price the reader typed or one of the levels the chart draws.
 * Checked from the data the chart already has (the newest bar's close, the newest exposure row), so an alert matches the
 * line on the chart and needs no server. They run only while a page with the chart is open.
 */

/** What an alert watches: [id, label]. The levels follow the newest exposure row (see levelOf). */
export const TARGETS = [['price', 'Price'], ['callWall', 'Call wall'], ['putWall', 'Put wall'], ['flip', 'Gamma flip'], ['maxPain', 'Max pain']];
/** [id, label]: crossing either way, or one way only. */
export const CONDITIONS = [['crossing', 'Crossing'], ['up', 'Crossing up'], ['down', 'Crossing down']];
/** [id, label]: stop after the first fire, or fire again at most once a minute. */
export const TRIGGERS = [['once', 'Only once'], ['minute', 'Once per minute']];
/** Alerts one list (one storage key, every symbol) may hold. */
export const MAX_ALERTS = 20;
/** A 'minute' alert fires again at the earliest this long after its last fire. */
export const REPEAT_MS = 60e3;
/** A toast goes after this long. */
export const TOAST_MS = 15e3;
const MAX_TOASTS = 3;
/** The price line of a price alert (amber, dashed). */
const LINE_COLOR = '#f59e0b';

/** A level's value in an exposure row. */
const FIELDS = { callWall: r => r.call_wall, putWall: r => r.put_wall, flip: r => r.gamma_flip && r.gamma_flip.last, maxPain: r => r.max_pain };

const labelOf = (list, id) => (list.find(x => x[0] === id) || [id, id])[1];

/**
 * The direction the price crossed the value in, or null. `prev` and `diff` are price − value at the previous and at this
 * check: up from below to at or above it, down from above to at or below it. No previous check (null): no crossing.
 */
export function crossed(prev, diff, condition) {
  if (prev == null || diff == null || !Number.isFinite(prev) || !Number.isFinite(diff)) return null;
  if (prev < 0 && diff >= 0 && condition !== 'down') return 'up';
  if (prev > 0 && diff <= 0 && condition !== 'up') return 'down';
  return null;
}

/** The newest value of level `target` in exposure rows (time order), or null when no row has one. */
export function levelOf(rows, target) {
  const pick = FIELDS[target];
  if (!pick || !Array.isArray(rows)) return null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const v = rows[i] ? pick(rows[i]) : null;
    if (v != null && Number.isFinite(Number(v))) return Number(v);
  }
  return null;
}

// --- the stored lists ---------------------------------------------------------------------------------------------------
// One list per key, shared by every chart of the page that uses the key (a chart group), so an alert fires once per page.
// A key starting with "mem:" is never written to localStorage (storage: false).

const memory = new Map();             // key → { v, sound, notify, alerts }
const listeners = new Map();          // key → Set of functions called after the list changed
let memoryCount = 0, heard = false;

/** A key for a list kept in memory only (storage: false). */
export const memoryKey = () => 'mem:' + (++memoryCount);
const persisted = key => !String(key).startsWith('mem:');
const blank = () => ({ v: 1, sound: true, notify: false, alerts: [] });
const known = (list, id) => list.some(x => x[0] === id);
const validAlert = a => !!a && typeof a === 'object' && typeof a.id === 'string' && typeof a.symbol === 'string' && !!a.symbol
  && known(TARGETS, a.target) && known(CONDITIONS, a.condition) && known(TRIGGERS, a.trigger)
  && (a.status === 'active' || a.status === 'triggered')
  && (a.target !== 'price' || (Number.isFinite(a.value) && a.value > 0));

/** A stored list, or null when the text is not one. Alerts that are not valid are dropped. */
export function parseList(text) {
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || !Array.isArray(v.alerts)) return null;
    return { v: 1, sound: v.sound !== false, notify: v.notify === true, alerts: v.alerts.filter(validAlert).slice(0, MAX_ALERTS) };
  } catch (e) { return null; }
}
/** The list in localStorage now (another tab may have changed it), or null. */
function stored(key) {
  if (!persisted(key)) return null;
  try { return parseList(global.localStorage.getItem(key)); } catch (e) { return null; }
}
function read(key) {
  if (!memory.has(key)) memory.set(key, stored(key) || blank());
  return memory.get(key);
}
function changed(key) { for (const fn of listeners.get(key) || []) { try { fn(); } catch (e) { /* one chart's render */ } } }
function write(key, list) {
  memory.set(key, list);
  if (persisted(key)) { try { global.localStorage.setItem(key, JSON.stringify(list)); } catch (e) { /* kept in memory */ } }
  changed(key);
}
/** Another tab changed a list this page uses: take its copy. */
function onStorage(e) {
  for (const key of [...memory.keys()]) {
    if (!persisted(key) || (e.key != null && e.key !== key)) continue;
    memory.set(key, stored(key) || blank());
    changed(key);
  }
}
function listen(key, fn) {
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key).add(fn);
  if (!heard && typeof global.addEventListener === 'function') { heard = true; global.addEventListener('storage', onStorage); }
  return () => { const s = listeners.get(key); if (s) { s.delete(fn); if (!s.size) listeners.delete(key); } };
}

// --- sound -----------------------------------------------------------------------------------------------------------------

let audio = null;
/** Makes (or wakes) the audio context; called on the reader's clicks in the Alerts menu, so autoplay rules let it play later. */
function unlockAudio() {
  try {
    const AC = global.AudioContext || global.webkitAudioContext;
    if (!audio && AC) audio = new AC();
    if (audio && audio.state === 'suspended' && audio.resume) audio.resume().catch(() => {});
  } catch (e) { audio = null; }
}
/** A short beep (880 Hz, 0.3 s). */
function beep() {
  unlockAudio();
  if (!audio) return;
  try {
    const t = audio.currentTime, osc = audio.createOscillator(), gain = audio.createGain();
    osc.type = 'sine'; osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.2, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    osc.connect(gain); gain.connect(audio.destination);
    osc.start(t); osc.stop(t + 0.32);
  } catch (e) { /* no sound */ }
}

/** "10:32 ET" for a time in ms. */
const clock = ms => fmtClock.format(new Date(etTime(new Date(ms).toISOString()) * 1000)) + ' ET';
const copy = a => JSON.parse(JSON.stringify(a));
const newId = () => 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const same = (a, b) => String(a || '').toUpperCase() === String(b || '').toUpperCase();
/** A price for the Value field: no thousands separator, `d` decimals. */
const plain = (v, d = 2) => (Math.round(v * 10 ** d) / 10 ** d).toFixed(d);

/**
 * The alerts of one chart. deps:
 *   key            the list's key (localStorage, or memoryKey() for memory only)
 *   LW, candles()  the price lines of price alerts go on the candles series
 *   price()        the newest bar's close, or null
 *   level(target)  the newest value of a level (levelOf over the chart's exposure rows), or null
 * Returns { check, running, render, open, add, remove, list, destroy }.
 */
export function createAlerts(view, deps) {
  const { o, state, container, $ } = view;
  const on = o.alerts !== false;
  const key = deps.key;
  /** Per alert id: price − value at this chart's previous check (the baseline a crossing is measured from). */
  const base = new Map();
  let baseSymbol;
  let lines = [], lineSeries = null;
  const timers = new Set();
  const list = () => read(key);
  /** The active alerts of the symbol on screen. */
  const mine = () => list().alerts.filter(a => a.status === 'active' && same(a.symbol, state.symbol));
  const valueOf = a => (a.target === 'price' ? a.value : deps.level(a.target));
  /** A price of the symbol on screen, with its decimals. */
  const fmt = v => num(v, view.decimals());

  const menu = on ? $('.fac-alerts') : null;
  const btn = menu && menu.querySelector('button');
  const panel = menu && menu.querySelector('.fac-panel');
  const toasts = on ? $('.fac-al-toasts') : null;

  // --- checks ------------------------------------------------------------------------------------------------------------

  /** Compares the newest price with every active alert of the symbol on screen; fires the ones crossed. */
  function check() {
    if (!on) return;
    if (!same(state.symbol, baseSymbol)) { base.clear(); baseSymbol = state.symbol; render(); }
    const active = mine();
    // An alert stopped, deleted or restarted (here or by another chart of the list) starts again from a baseline.
    for (const id of [...base.keys()]) if (!active.some(a => a.id === id)) base.delete(id);
    const price = deps.price();
    if (price == null || !Number.isFinite(price)) return;
    for (const a of active) {
      const v = valueOf(a);
      if (v == null || !Number.isFinite(v)) { base.delete(a.id); continue; }
      const diff = price - v, prev = base.get(a.id);
      base.set(a.id, diff);
      const dir = crossed(prev, diff, a.condition);
      if (dir) fire(a.id, dir, v, price);
    }
  }

  function fire(id, dir, value, price) {
    const now = Date.now();
    // Another tab of this browser may have fired it already: its stored copy wins.
    const fresh = stored(key);
    const other = fresh && fresh.alerts.find(x => x.id === id);
    if (other && (other.status !== 'active' || (other.trigger === 'minute' && other.firedAt && now - other.firedAt < REPEAT_MS))) {
      write(key, fresh);
      return;
    }
    const l = list(), a = l.alerts.find(x => x.id === id);
    if (!a || a.status !== 'active' || (a.trigger === 'minute' && a.firedAt && now - a.firedAt < REPEAT_MS)) return;
    a.firedAt = now; a.firedPrice = price;
    if (a.trigger === 'once') a.status = 'triggered';
    write(key, l);
    const label = labelOf(TARGETS, a.target);
    const text = `${a.symbol} crossed ${dir} ${label} ${fmt(value)}`, sub = `price ${fmt(price)} · ${clock(now)}`;
    toast(text, sub);
    if (l.sound) beep();
    if (l.notify) browserNotification(a, text, sub);
    container.dispatchEvent(new CustomEvent('flashalpha:alert', { bubbles: true, detail: { id: a.id, symbol: a.symbol, target: a.target,
      label, condition: a.condition, direction: dir, value, price, trigger: a.trigger, time: new Date(now).toISOString() } }));
  }

  // --- notifications -------------------------------------------------------------------------------------------------------

  function dropToast(el) {
    clearTimeout(el._facTimer); timers.delete(el._facTimer);
    el.remove();
  }
  /** A toast over the price pane: the newest on top, at most MAX_TOASTS, each gone after TOAST_MS or on its ×. */
  function toast(text, sub) {
    if (!toasts || typeof document === 'undefined') return;
    const el = document.createElement('div');
    el.className = 'fac-al-toast';
    el.setAttribute('role', 'status');
    el.innerHTML = `<span class="fac-al-bell" aria-hidden="true">🔔</span><span class="fac-al-msg"><b>${esc(text)}</b>`
      + `<span class="fac-al-sub">${esc(sub)}</span></span><button type="button" class="fac-al-x" aria-label="Close">×</button>`;
    el.querySelector('button').onclick = () => dropToast(el);
    toasts.prepend(el);
    while (toasts.children.length > MAX_TOASTS) dropToast(toasts.lastElementChild);
    el._facTimer = setTimeout(() => dropToast(el), TOAST_MS);
    timers.add(el._facTimer);
  }
  /** A browser notification, when the reader turned them on and the browser allows them; any error is ignored. */
  function browserNotification(a, text, sub) {
    const N = global.Notification;
    if (typeof N !== 'function' || N.permission !== 'granted') return;
    try { new N('🔔 ' + text, { body: sub, tag: 'fac-alert-' + a.id }); } catch (e) { /* e.g. Android Chrome: needs a service worker */ }
  }

  // --- price lines -------------------------------------------------------------------------------------------------------------

  /** A dashed amber line on the price scale for each active price alert of the symbol on screen. */
  function drawLines() {
    const series = deps.candles && deps.candles();
    if (!series || typeof series.createPriceLine !== 'function') return;
    if (lineSeries === series) for (const x of lines) { try { series.removePriceLine(x); } catch (e) { /* gone */ } }
    lineSeries = series;
    const dashed = deps.LW && deps.LW.LineStyle && deps.LW.LineStyle.Dashed != null ? deps.LW.LineStyle.Dashed : 2;
    lines = !on ? [] : mine().filter(a => a.target === 'price').map(a => series.createPriceLine({ price: a.value, color: LINE_COLOR,
      lineWidth: 1, lineStyle: dashed, lineVisible: true, axisLabelVisible: true, title: 'Alert' }));
  }

  // --- the menu ----------------------------------------------------------------------------------------------------------------

  const opts = l => l.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('');
  if (panel) {
    panel.innerHTML = '<div class="fac-ttl">Alerts <span class="fac-al-sym"></span></div>'
      + '<div class="fac-al-form">'
      + '<label class="fac-field"><span>Alert on</span><select data-al="target"></select></label>'
      + `<label class="fac-field"><span>Condition</span><select data-al="condition">${opts(CONDITIONS)}</select></label>`
      + '<label class="fac-field fac-al-value"><span>Price</span><input type="number" step="any" min="0" inputmode="decimal" data-al="value"></label>'
      + `<label class="fac-field"><span>Trigger</span><select data-al="trigger">${opts(TRIGGERS)}</select></label>`
      + '<button type="button" class="fac-al-add" data-al="add">Create alert</button><div class="fac-al-err" role="alert"></div></div>'
      + '<div class="fac-sec fac-al-head"></div><div class="fac-al-list"></div>'
      + '<div class="fac-sec">Notify</div>'
      + '<label><input type="checkbox" data-al="sound"> Sound</label>'
      + '<label><input type="checkbox" data-al="notify"> Browser notification</label><div class="fac-al-hint"></div>'
      + '<div class="fac-al-note"></div>';
  }
  const field = name => panel && panel.querySelector(`[data-al="${name}"]`);
  const targetSel = field('target'), valueIn = field('value'), errEl = panel && panel.querySelector('.fac-al-err');
  let filledFor = null;                 // the symbol the Value field was filled for

  function showValue() {
    const box = valueIn && valueIn.closest('.fac-al-value');
    if (box) box.hidden = !targetSel || targetSel.value !== 'price';
  }
  /** The targets with the levels' current values; a level without one is disabled. A future has the price only. */
  function renderTargets() {
    if (!targetSel) return;
    const was = targetSel.value;
    targetSel.innerHTML = TARGETS.filter(([k]) => k === 'price' || !view.plainFuture()).map(([k, l]) => {
      if (k === 'price') return `<option value="price">${esc(l)}</option>`;
      const v = deps.level(k);
      return `<option value="${k}"${v == null ? ' disabled' : ''}>${esc(l)} ${v == null ? '—' : esc(num(v))}</option>`;
    }).join('');
    const keep = [...targetSel.options].find(x => x.value === was && !x.disabled);
    targetSel.value = keep ? was : 'price';
    showValue();
  }
  function notifyState() {
    const N = global.Notification;
    if (typeof N !== 'function') return { ok: false, hint: 'Not supported in this browser.' };
    if (N.permission === 'denied') return { ok: false, hint: 'Blocked in the browser settings.' };
    return { ok: N.permission === 'granted', hint: '' };
  }
  function renderList() {
    if (!panel) return;
    const l = list(), here = a => same(a.symbol, state.symbol);
    panel.querySelector('.fac-al-sym').textContent = state.symbol ? '· ' + state.symbol : '';
    const rows = l.alerts.slice().sort((a, b) => Number(here(b)) - Number(here(a)) || a.created - b.created);
    panel.querySelector('.fac-al-head').textContent = `Your alerts (${rows.length}/${MAX_ALERTS})`;
    // Drawn again with the focus kept (Escape closes the menu): on the same button, else (Delete, Restart: gone) on its
    // alert's other button, the first alert's, or Create alert.
    const box = panel.querySelector('.fac-al-list');
    const near = old => [...box.querySelectorAll('[data-al-act]')].find(b => b.dataset.id === old.dataset.id)
      || box.querySelector('[data-al-act]') || field('add');
    keepFocus(box, () => { box.innerHTML = rows.length ? rows.map(a => {
      const v = a.target === 'price' ? a.value : here(a) ? deps.level(a.target) : null;
      const n = here(a) ? fmt : num;        // another symbol's prices: its decimals are not known here
      const what = `${a.symbol} · ${labelOf(TARGETS, a.target)}${v != null ? ' ' + n(v) : ''} · ${labelOf(CONDITIONS, a.condition)}`;
      const st = a.status === 'triggered' ? `Triggered ${clock(a.firedAt)}${a.firedPrice != null ? ' at ' + n(a.firedPrice) : ''}`
        : !here(a) ? `Waiting for ${a.symbol}` : a.firedAt ? `Active · last ${clock(a.firedAt)}` : 'Active';
      return `<div class="fac-al-row${a.status !== 'active' || !here(a) ? ' off' : ''}"><div class="fac-al-txt"><span>${esc(what)}</span>`
        + `<span class="fac-al-st">${esc(st)} · ${esc(labelOf(TRIGGERS, a.trigger))}</span></div>`
        + (a.status === 'triggered' ? `<button type="button" class="fac-al-btn" data-al-act="restart" data-id="${esc(a.id)}">Restart</button>` : '')
        + `<button type="button" class="fac-icon fac-al-del" data-al-act="delete" data-id="${esc(a.id)}" title="Delete alert" aria-label="Delete alert">${ICONS.trash}</button></div>`;
    }).join('') : '<div class="fac-none">No alerts yet.</div>'; }, near);
    field('sound').checked = !!l.sound;
    const n = notifyState();
    field('notify').checked = !!l.notify && n.ok;
    field('notify').disabled = !!n.hint;
    panel.querySelector('.fac-al-hint').textContent = n.hint;
    const f = state.feed || (state.noKey ? { mode: 'delayed', delay: null } : null);
    panel.querySelector('.fac-al-note').textContent = 'Alerts run in this browser while the chart is open.'
      + (f && f.mode === 'delayed' ? ` Prices are ${f.delay ? f.delay + ' min ' : ''}delayed: alerts fire late.` : '');
  }
  /** The button's badge after "Alert": the active alerts of the symbol on screen. */
  function renderBadge() {
    if (!btn) return;
    const n = mine().length;
    btn.innerHTML = ALERT_LABEL + (n ? `<span class="fac-al-badge">${n}</span>` : '');
    btn.title = n ? `Alerts: ${n} active on ${state.symbol}` : 'Alerts';
    btn.setAttribute('aria-label', btn.title);   // phones show the bell only (and the count)
  }
  function render() {
    if (!on) return;
    renderBadge();
    if (menu && menu.classList.contains('open')) renderList();
    drawLines();
  }
  /** The menu opened: fresh level values, the last price in Value (for a new symbol), the list. */
  function open() {
    if (!panel) return;
    renderTargets();
    const p = deps.price();
    if (valueIn && p != null && (filledFor !== state.symbol || !valueIn.value)) { valueIn.value = plain(p, view.decimals()); filledFor = state.symbol; }
    if (errEl) errEl.textContent = '';
    renderList();
  }

  if (panel) {
    panel.addEventListener('click', unlockAudio);
    targetSel.onchange = showValue;
    const create = () => {
      try {
        add({ target: targetSel.value, condition: field('condition').value, trigger: field('trigger').value,
          value: targetSel.value === 'price' ? valueIn.value : undefined });
        errEl.textContent = '';
      } catch (e) { errEl.textContent = e.message; }
    };
    field('add').onclick = create;
    valueIn.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); create(); } };
    panel.querySelector('.fac-al-list').addEventListener('click', e => {
      const b = e.target.closest && e.target.closest('[data-al-act]');
      if (!b) return;
      if (b.dataset.alAct === 'delete') remove(b.dataset.id);
      else restart(b.dataset.id);
    });
    field('sound').onchange = e => { const l = list(); l.sound = e.target.checked; write(key, l); };
    field('notify').onchange = e => {
      const l = list(), N = global.Notification;
      if (!e.target.checked) { l.notify = false; write(key, l); return; }
      if (typeof N !== 'function') { renderList(); return; }
      const done = p => { const x = list(); x.notify = p === 'granted'; write(key, x); renderList(); };
      if (N.permission === 'granted') { done('granted'); return; }
      try {
        const r = N.requestPermission(done);           // the callback form for old Safari; the promise for the others
        if (r && typeof r.then === 'function') r.then(done, () => done('denied'));
      } catch (err) { done('denied'); }
    };
    showValue();
  }

  // --- methods ---------------------------------------------------------------------------------------------------------------

  function add(spec) {
    if (!on) throw new Error('alerts are off (options.alerts: false)');
    const s = spec || {};
    const target = s.target || 'price', condition = s.condition || 'crossing', trigger = s.trigger || 'once';
    const symbol = String(s.symbol || state.symbol || '').trim().toUpperCase();
    if (!symbol) throw new Error('No symbol for the alert.');
    if (!known(TARGETS, target)) throw new Error(`Unknown alert target "${target}".`);
    if (!known(CONDITIONS, condition)) throw new Error(`Unknown alert condition "${condition}".`);
    if (!known(TRIGGERS, trigger)) throw new Error(`Unknown alert trigger "${trigger}".`);
    const value = target === 'price' ? Number(s.value) : null;
    if (target === 'price' && (s.value === '' || s.value == null || !Number.isFinite(value) || value <= 0)) throw new Error('Enter a price above 0.');
    const l = list();
    if (l.alerts.length >= MAX_ALERTS) throw new Error(`Up to ${MAX_ALERTS} alerts: delete one first.`);
    const a = { id: newId(), symbol, target, condition, value, trigger, status: 'active', created: Date.now(), firedAt: null, firedPrice: null };
    l.alerts.push(a);
    write(key, l);
    check();                            // the baseline at once
    return copy(a);
  }
  function remove(id) {
    const l = list(), n = l.alerts.length;
    l.alerts = l.alerts.filter(a => a.id !== id);
    if (l.alerts.length === n) return false;
    write(key, l);
    return true;
  }
  function restart(id) {
    const l = list(), a = l.alerts.find(x => x.id === id);
    if (!a) return;
    a.status = 'active';
    write(key, l);
    check();
  }

  // Another chart of the list (or another tab) changed it: redraw. Its new alerts get their baseline at this chart's next check.
  const stop = on ? listen(key, render) : () => {};
  if (on) render();

  return {
    check,
    /** True while an alert of the symbol on screen is active: the chart then keeps its socket and refresh in a hidden tab. */
    running: () => on && mine().length > 0,
    render,
    open,
    add,
    remove(id) { if (!on) throw new Error('alerts are off (options.alerts: false)'); return remove(id); },
    list: () => (on ? list().alerts.map(copy) : []),
    destroy() {
      stop();
      for (const t of timers) clearTimeout(t);
      timers.clear();
    },
  };
}
