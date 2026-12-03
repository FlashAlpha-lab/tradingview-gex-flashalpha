import { fakeLW, fakeSource, host, observers, tick, window } from './helpers.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mount, registerLayers } from '../src/index.js';
import { TOUR_KEY, resetTourPage, tourTiming } from '../src/components/tour.js';

// Focus, keyboard and outside clicks in the toolbar's menus, the layer options dialog, the guide, the alerts and the tour.

const opened = [];
/** One chart (no layout unless `layout` is given); destroyed after each test, even a failing one. */
function open(el, opts = {}) {
  const LW = fakeLW();
  const chart = mount(el, Object.assign({ symbol: 'SPX', refresh: 0, lightweightCharts: LW, source: fakeSource(), storage: false, layouts: false }, opts));
  opened.push(chart);
  return { chart, LW };
}
afterEach(() => { for (const c of opened.splice(0)) c.destroy(); });
/** Destroys a chart in the test (not again after it). */
const destroy = c => { opened.splice(opened.indexOf(c), 1); c.destroy(); };

const key = (el, k, extra = {}) => el.dispatchEvent(new window.KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true }, extra)));
const change = el => el.dispatchEvent(new window.Event('change', { bubbles: true }));
const menu = (el, sel) => el.querySelector(sel);
const isOpen = m => m.classList.contains('open');

// A plugin with an option (Inputs) whose change it counts, and an indicator of two layers, the second above Growth.
const seen = { values: [] };
registerLayers({
  indicators: { lens: 'Lens', duoA: 'Duo', duoB: 'Duo' },
  layers: [['lens', 'Lens'], ['duoA', 'Duo A'], ['duoB', 'Duo B']],
  plans: { duoB: 'alpha' },
  attach(ctx) {
    const sel = document.createElement('select');
    sel.title = 'Mode';
    sel.innerHTML = '<option value="a">A</option><option value="b">B</option>';
    sel.onchange = () => seen.values.push(sel.value);
    ctx.addControl(sel, 'panel', 'Lens');
    return {};
  },
});

describe('focus kept when a menu, the dialog, the guide or the alerts are drawn again (Escape still closes them)', () => {
  it('Indicators menu: a ticked layer keeps the focus; Escape then closes the menu', async () => {
    const el = host();
    open(el, { layers: ['levels'] });
    await tick();
    const ind = menu(el, '.fac-ind-menu');
    ind.querySelector('button').click();
    const box = ind.querySelector('input[data-layer="maxpain"]');
    box.focus();
    box.checked = true; change(box);
    await tick();
    const f = document.activeElement;
    assert.notEqual(f, box, 'the menu was drawn again');
    assert.equal(f.dataset.layer, 'maxpain');
    assert.ok(ind.contains(f));
    key(f, 'Escape');
    assert.equal(isOpen(ind), false);
    assert.equal(document.activeElement, ind.querySelector('button'));
  });

  it('layer options: the tab clicked keeps the focus; Escape then cancels the dialog', async () => {
    const el = host();
    open(el, { layers: ['levels'] });
    await tick();
    el.querySelector('.fac-ind-menu > button').click();
    el.querySelector('[data-settings="levels"]').click();
    const dlg = el.querySelector('.fac-dialog');
    const tab = dlg.querySelector('[data-tab="inputs"]');
    tab.focus(); tab.click();
    const f = document.activeElement;
    assert.notEqual(f, tab);
    assert.equal(f.dataset.tab, 'inputs');
    assert.equal(f.className, 'on');
    key(f, 'Escape');
    assert.equal(dlg.hidden, true);
  });

  it('guide: Turn on keeps the focus on the card\'s button', async () => {
    const el = host();
    open(el, { layers: [] });
    await tick();
    el.querySelector('[data-a="guide"]').click();
    el.querySelector('.fac-guide [data-gd-tab="ind"]').click();
    const btn = el.querySelector('.fac-guide [data-gd-toggle]');
    const id = btn.dataset.gdToggle;
    btn.focus(); btn.click();
    await tick();
    const f = document.activeElement;
    assert.equal(f.dataset.gdToggle, id);
    assert.equal(f.textContent, 'Turn off');
    key(f, 'Escape');
    assert.equal(el.querySelector('.fac-guide').hidden, true);
  });

  it('guide: closes like a menu (a click outside it, another toolbar button or menu, Tab out); clicks in it keep it open', async () => {
    const el = host();
    open(el, { layers: [] });
    await tick();
    const guide = el.querySelector('.fac-guide'), help = el.querySelector('[data-a="guide"]');
    const openGuide = () => { help.click(); assert.equal(guide.hidden, false); };
    openGuide();
    guide.querySelector('[data-gd-tab="ind"]').click();
    guide.querySelector('[data-gd-toggle]').click();          // Turn on: the panel is drawn again under the click
    await tick();
    assert.equal(guide.hidden, false, 'clicks in the panel keep it open');
    el.querySelector('.fac-canvas').click();
    assert.equal(guide.hidden, true, 'a click on the chart closes it');
    assert.notEqual(document.activeElement, help, 'the focus is not moved back to "?"');
    openGuide();
    el.querySelector('.fac-settings > button').click();
    assert.equal(guide.hidden, true, 'another toolbar menu closes it');
    assert.ok(el.querySelector('.fac-settings').classList.contains('open'), 'and that menu opens');
    openGuide();
    assert.ok(!el.querySelector('.fac-settings').classList.contains('open'), '"?" closes the open menu');
    el.querySelector('[data-a="screenshot"]').click();
    assert.equal(guide.hidden, true, 'another toolbar button closes it');
    openGuide();
    document.body.click();
    assert.equal(guide.hidden, true, 'a click elsewhere on the page closes it');
    openGuide();
    help.click();
    assert.equal(guide.hidden, true, '"?" again closes it');
    openGuide();
    const tab = guide.querySelector('.fac-tabs .on');
    tab.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: el.querySelector('.fac-settings > button') }));
    assert.equal(guide.hidden, true, 'Tab out of it closes it');
    // An indicator's ⓘ in the Indicators menu opens it at its card: the same click does not close it.
    el.querySelector('.fac-ind-menu > button').click();
    el.querySelector('.fac-ind-list [data-about]').click();
    assert.equal(guide.hidden, false, 'opened from the Indicators menu');
    await tick();
    assert.equal(guide.hidden, false);
  });

  it('alerts: Delete moves the focus to the next alert, the menu stays open, Escape closes it', async () => {
    const el = host();
    const { chart } = open(el);
    await tick();
    chart.addAlert({ value: 4000 }); chart.addAlert({ value: 6000 });
    const m = menu(el, '.fac-alerts');
    m.querySelector('button').click();
    const del = m.querySelector('[data-al-act="delete"]');
    del.focus(); del.click();
    assert.equal(chart.alerts.length, 1);
    assert.ok(isOpen(m), 'a click in the panel leaves it open');
    const f = document.activeElement;
    assert.equal(f.dataset.alAct, 'delete', 'the other alert\'s Delete');
    key(f, 'Escape');
    assert.equal(isOpen(m), false);
  });
});

describe('menus: one open on the page; Tab out closes; Interval and Chart type from the keyboard', () => {
  it('opening a menu of another chart closes this one; a click in a panel leaves it open; a click outside closes it', async () => {
    const a = host(), b = host();
    open(a); open(b);
    await tick();
    const ma = menu(a, '.fac-settings'), mb = menu(b, '.fac-settings');
    ma.querySelector('button').click();
    assert.ok(isOpen(ma));
    mb.querySelector('button').click();
    assert.ok(isOpen(mb));
    assert.equal(isOpen(ma), false, 'the other chart\'s menu closed');
    mb.querySelector('.fac-ttl').click();
    assert.ok(isOpen(mb));
    document.body.click();
    assert.equal(isOpen(mb), false);
  });

  it('the focus leaving an open menu (Tab) closes it', async () => {
    const el = host();
    open(el);
    await tick();
    const m = menu(el, '.fac-settings');
    m.querySelector('button').click();
    const inside = m.querySelector('[data-s="grid"]');
    inside.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: m.querySelector('[data-s="theme"]') }));
    assert.ok(isOpen(m), 'still in the menu');
    inside.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: el.querySelector('[data-a="screenshot"]') }));
    assert.equal(isOpen(m), false);
  });

  it('Interval: focus on the picked option, arrows / Home / End move it, Enter picks and gives the focus back', async () => {
    const el = host();
    const { chart } = open(el, { resolution: '5m' });
    await tick();
    const m = menu(el, '[data-g="res"]');
    m.querySelector('button').click();
    assert.equal(document.activeElement.dataset.v, '5m');
    assert.equal(document.activeElement.tabIndex, 0);
    key(document.activeElement, 'ArrowDown');
    assert.equal(document.activeElement.dataset.v, '15m');
    assert.equal(m.querySelectorAll('.fac-opt[tabindex="0"]').length, 1, 'one option in the Tab order');
    key(document.activeElement, 'End');
    assert.equal(document.activeElement.dataset.v, '1w');
    key(document.activeElement, 'Home');
    assert.equal(document.activeElement.dataset.v, '1m');
    key(document.activeElement, 'ArrowUp');
    assert.equal(document.activeElement.dataset.v, '1w', 'round');
    key(document.activeElement, 'ArrowDown');
    key(document.activeElement, 'Enter');
    assert.equal(chart.resolution, '1m');
    assert.equal(isOpen(m), false);
    assert.equal(document.activeElement, m.querySelector('button'));
  });

  it('Chart type: Space picks the focused option', async () => {
    const el = host();
    open(el);
    await tick();
    const m = menu(el, '[data-g="type"]');
    m.querySelector('button').click();
    assert.ok(document.activeElement.classList.contains('on'));
    key(document.activeElement, 'ArrowDown');
    const v = document.activeElement.dataset.v;
    key(document.activeElement, ' ');
    assert.equal(m.querySelector('.fac-opt.on').dataset.v, v);
    assert.equal(isOpen(m), false);
  });
});

describe('layer options dialog: focus trap and return, colours with alpha, Cancel puts the options back', () => {
  it('Tab and Shift+Tab go round the dialog; closing it gives the focus back to the Indicators button', async () => {
    const el = host();
    open(el, { layers: ['levels'] });
    await tick();
    el.querySelector('.fac-ind-menu > button').click();
    const gear = el.querySelector('[data-settings="levels"]');
    gear.focus(); gear.click();
    const dlg = el.querySelector('.fac-dialog');
    const x = dlg.querySelector('[data-x]'), ok = dlg.querySelector('[data-ok]');
    ok.focus();
    key(ok, 'Tab');
    assert.equal(document.activeElement, x, 'from the last control to the first');
    key(x, 'Tab', { shiftKey: true });
    assert.equal(document.activeElement, ok, 'and back');
    ok.click();
    assert.equal(dlg.hidden, true);
    assert.equal(document.activeElement, el.querySelector('.fac-ind-menu > button'), 'the gear\'s menu is closed: its button');
  });

  it('a colour with alpha shows as #rrggbb and keeps its alpha when another is picked', async () => {
    const el = host();
    const { LW } = open(el, { layers: ['levels'] });
    await tick();
    el.querySelector('.fac-ind-menu > button').click();
    el.querySelector('[data-settings="levels"]').click();
    const input = el.querySelector('.fac-dialog [data-p="flipUnverified"][data-k="color"]');
    assert.equal(input.value, '#fbbf24', 'rgba(251,191,36,0.45) as the input takes it');
    input.value = '#123456'; input.dispatchEvent(new window.Event('input'));
    const flip = LW.charts[0].series.find(s => s.opts.title === 'Gamma flip');
    assert.ok(flip.data.some(p => p.color === 'rgba(18,52,86,0.45)'), 'the unverified points keep their alpha');
  });

  it('Cancel puts a plugin option back, with a change event', async () => {
    const el = host();
    open(el, { layers: ['lens'] });
    await tick();
    el.querySelector('.fac-ind-menu > button').click();
    el.querySelector('[data-settings="lens"]').click();
    const sel = el.querySelector('.fac-dialog .fac-dlg-inputs select');
    assert.equal(sel.value, 'a');
    sel.value = 'b'; change(sel);
    seen.values.length = 0;
    el.querySelector('.fac-dialog [data-cancel]').click();
    assert.equal(sel.value, 'a');
    assert.deepEqual(seen.values, ['a'], 'the plugin heard it');
  });

  it('a layer above the plan that is picked stays when its sibling is turned off', async () => {
    const el = host();
    const { chart } = open(el, { layers: ['duoA', 'duoB'], source: fakeSource({ plan: 'growth' }) });
    await tick();
    el.querySelector('.fac-ind-menu > button').click();
    const a = el.querySelector('input[data-layer="duoA"]');
    assert.equal(el.querySelector('input[data-layer="duoB"]'), null, 'duoB is a 🔒 row');
    a.checked = false; change(a);
    await tick();
    assert.ok(chart.layers.includes('duoB'));
    assert.equal(chart.layers.includes('duoA'), false);
  });
});

describe('fullscreen, leaks and the tour', () => {
  /** document.fullscreenElement and exitFullscreen stubbed (jsdom has no fullscreen); `exits` counts the exits. */
  function fullscreen(el) {
    const st = { el, exits: 0 };
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => st.el });
    document.exitFullscreen = () => { st.exits++; return Promise.resolve(); };
    return st;
  }
  const unstub = () => { delete document.fullscreenElement; delete document.exitFullscreen; };

  it('a chart dropped from a group in fullscreen leaves the group in fullscreen; a chart in fullscreen itself leaves it', async () => {
    try {
      const el = host();
      open(el, { layouts: true, layout: '2v' });
      await tick();
      const fs = fullscreen(el.querySelector('.fac-grp'));
      el.querySelector('.fac-grp-top .fac-layouts > button').click();
      el.querySelector('.fac-grp-top [data-layout="1"]').click();
      assert.equal(el.querySelectorAll('.fac-cell').length, 1);
      assert.equal(fs.exits, 0);
      const one = host();
      const { chart } = open(one);
      await tick();
      fs.el = one.querySelector('.fac');
      destroy(chart);
      assert.equal(fs.exits, 1);
    } finally { unstub(); }
  });

  it('a chart taken out of the page without destroy drops its document listeners at the next click or fullscreen change', async () => {
    const removed = [], rm = document.removeEventListener;
    const el = host();
    open(el);
    await tick();
    el.remove();
    document.removeEventListener = function (type, fn, o) { removed.push(type); return rm.call(this, type, fn, o); };
    try {
      document.body.click();
    } finally { document.removeEventListener = rm; }
    assert.deepEqual(removed.filter(t => /click|fullscreenchange/.test(t)).sort(), ['click', 'fullscreenchange', 'webkitfullscreenchange']);
  });

  it('destroy disconnects the legend\'s pane watch and drops its Escape listener', async () => {
    const first = observers.length, removed = [], rm = document.removeEventListener;
    const el = host();
    const { chart } = open(el);
    await tick();
    const mine = observers.slice(first);
    document.removeEventListener = function (type, fn, o) { removed.push(type); return rm.call(this, type, fn, o); };
    try { destroy(chart); } finally { document.removeEventListener = rm; }
    assert.ok(mine.length >= 2, 'the chart\'s and the legend\'s');
    assert.ok(mine.every(o => o.disconnected));
    assert.ok(removed.includes('keydown'));
  });

  it('the tour gives the focus back when it ends (to the "?" when it started from the offer)', async () => {
    window.localStorage.removeItem(TOUR_KEY); resetTourPage(); tourTiming.delay = 0;
    const el = host();
    open(el, { storage: true, storageKey: 'ui-fixes:' + Math.random() });
    // The offer follows the first drawn bars: on a busy machine that takes longer than one short wait.
    for (let i = 0; i < 40 && !el.querySelector('.fac-tour-offer'); i++) await tick(50);
    el.querySelector('.fac-tour-offer [data-tour="start"]').click();
    assert.equal(document.activeElement, el.querySelector('.fac-tour [data-tour="next"]'));
    // The tour's box is fixed over the whole page: the chart (and its group) is not a stacking context of its own meanwhile.
    const around = [];
    for (let p = el.querySelector('.fac-tour').parentElement; p && p !== el; p = p.parentElement) if (p.matches('.fac, .fac-grp')) around.push(p);
    assert.ok(around.length >= 1 && around.every(p => p.classList.contains('fac-touring')));
    key(document.activeElement, 'Escape');
    assert.equal(el.querySelector('.fac-tour'), null);
    assert.equal(el.querySelectorAll('.fac-touring').length, 0, 'back when the tour ends');
    assert.equal(document.activeElement, el.querySelector('[data-a="guide"]'));
  });
});

describe('empty state says "Retrying" only when the chart will ask again', () => {
  it('refresh on: "Retrying in a minute"; refresh 0 or a key error: no promise of a retry', async () => {
    const text = el => el.querySelector('.fac-empty').textContent;
    const a = host();
    open(a, { refresh: 60, source: fakeSource({ barsError: 'too_many_requests' }) });
    await tick();
    assert.equal(text(a), 'Too many requests. Retrying in a minute.');
    const b = host();
    open(b, { refresh: 0, source: fakeSource({ barsError: 'too_many_requests' }) });
    await tick();
    assert.equal(text(b), 'Too many requests.');
    const c = host();
    open(c, { refresh: 60, source: fakeSource({ barsError: 'auth_unavailable' }) });
    await tick();
    assert.equal(text(c), 'Chart data is unavailable right now. Retrying.');
  });
});
