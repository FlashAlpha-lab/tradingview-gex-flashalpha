import { fakeLW, host, sessionData, tick, window } from './helpers.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mount } from '../src/index.js';
import { crossed, levelOf, MAX_ALERTS, parseList } from '../src/alerts.js';

/**
 * A data source over one 5m session whose newest close and call wall the test sets (st.close, st.callWall). The exposure
 * rows stop at the last bar, so the newest bar is a stored one (no spot candle after it).
 */
function priceSource(symbols = ['SPX', 'SPY']) {
  const d = sessionData();
  const last = d.bars[d.bars.length - 1].ts;
  const st = { close: 5070, callWall: 5050 };
  return {
    st,
    symbols: () => symbols.map(symbol => ({ symbol, last_bar: last })),
    bars: () => ({ bars: d.bars.map((b, i, a) => i < a.length - 1 ? b
      : Object.assign({}, b, { close: st.close, high: Math.max(b.high, st.close), low: Math.min(b.low, st.close) })) }),
    charts: (s, res, from, to, q) => ({ layers: {}, plan: 'basic',
      exposure: q.layers.includes('exposure') ? d.exposure.filter(e => e.ts <= last).map(e => Object.assign({}, e, { call_wall: st.callWall })) : undefined }),
  };
}

let n = 0;
const opened = [];
/** One chart (no layout) on priceSource; `key`: its storageKey (a new one per test unless given). */
async function open(opts = {}) {
  const LW = fakeLW(), source = opts.source || priceSource(), el = host();
  const storageKey = opts.storageKey || `alerts-test-${++n}`;
  const chart = mount(el, Object.assign({ symbol: 'SPX', refresh: 0, lightweightCharts: LW, layouts: false }, opts, { source, storageKey }));
  opened.push(chart);
  const fired = [];
  el.addEventListener('flashalpha:alert', e => fired.push(e.detail));
  await tick();
  return { el, chart, source, st: source.st, LW, fired, key: storageKey + ':alerts', candles: () => LW.charts[0].series[0] };
}
/** Sets the newest close and reloads (a full load draws, and every draw checks the alerts). */
async function priceTo(t, close) { t.st.close = close; await t.chart.reload(); }

beforeEach(() => window.localStorage.clear());
afterEach(() => { for (const c of opened.splice(0)) c.destroy(); });

describe('crossed() and levelOf()', () => {
  it('up from below to at or above, down from above to at or below; no previous check: no crossing', () => {
    assert.equal(crossed(-1, 0.5, 'up'), 'up');
    assert.equal(crossed(-1, 0, 'up'), 'up', 'touching the value counts');
    assert.equal(crossed(-1, 0.5, 'down'), null);
    assert.equal(crossed(1, -0.5, 'down'), 'down');
    assert.equal(crossed(1, 0, 'crossing'), 'down');
    assert.equal(crossed(-1, 2, 'crossing'), 'up');
    assert.equal(crossed(1, 2, 'crossing'), null, 'same side');
    assert.equal(crossed(null, 2, 'crossing'), null, 'baseline');
    assert.equal(crossed(0, 2, 'crossing'), null, 'from the value itself: it crossed when it got there');
    assert.equal(crossed(NaN, 2, 'crossing'), null);
  });

  it('levelOf: the newest row with a value; the flip by its last; none', () => {
    const rows = [{ call_wall: 1, gamma_flip: { last: 7 } }, { call_wall: 2, gamma_flip: { last: null } }, { call_wall: null }];
    assert.equal(levelOf(rows, 'callWall'), 2);
    assert.equal(levelOf(rows, 'flip'), 7);
    assert.equal(levelOf(rows, 'maxPain'), null);
    assert.equal(levelOf(undefined, 'callWall'), null);
    assert.equal(levelOf(rows, 'nope'), null);
  });

  it('parseList drops what is not an alert and keeps the settings', () => {
    const l = parseList(JSON.stringify({ sound: false, notify: true, alerts: [
      { id: 'a', symbol: 'SPX', target: 'price', condition: 'up', trigger: 'once', status: 'active', value: 10 },
      { id: 'b', symbol: 'SPX', target: 'price', condition: 'up', trigger: 'once', status: 'active', value: -1 },
      { id: 'c', symbol: 'SPX', target: 'moon', condition: 'up', trigger: 'once', status: 'active' }] }));
    assert.deepEqual(l.alerts.map(a => a.id), ['a']);
    assert.equal(l.sound, false);
    assert.equal(l.notify, true);
    assert.equal(parseList('{not json'), null);
  });
});

describe('alerts on the chart', () => {
  it('a price alert fires once on a crossing between two checks, not on its first check; Only once stops it', async () => {
    const t = await open();
    const a = t.chart.addAlert({ value: 5080, condition: 'up' });
    assert.equal(a.symbol, 'SPX');
    assert.equal(a.status, 'active');
    await priceTo(t, 5075);
    assert.equal(t.fired.length, 0, 'still below');
    await priceTo(t, 5081);
    assert.equal(t.fired.length, 1);
    const d = t.fired[0];
    assert.equal(d.id, a.id);
    assert.equal(d.symbol, 'SPX');
    assert.equal(d.target, 'price');
    assert.equal(d.direction, 'up');
    assert.equal(d.value, 5080);
    assert.equal(d.price, 5081);
    assert.equal(d.trigger, 'once');
    assert.ok(!Number.isNaN(Date.parse(d.time)));
    assert.equal(t.chart.alerts[0].status, 'triggered');
    assert.equal(t.chart.alerts[0].firedPrice, 5081);
    const toast = t.el.querySelector('.fac-al-toasts .fac-al-toast');
    assert.ok(toast, 'a toast');
    assert.match(toast.textContent, /SPX crossed up Price 5,080\.00/);
    assert.match(toast.textContent, /price 5,081\.00 · \d{1,2}:\d{2} ET/);
    toast.querySelector('.fac-al-x').click();
    assert.equal(t.el.querySelector('.fac-al-toast'), null, 'closed by its ×');
    await priceTo(t, 5070);
    await priceTo(t, 5090);
    assert.equal(t.fired.length, 1, 'stopped after its first fire');
    const stored = JSON.parse(window.localStorage.getItem(t.key));
    assert.equal(stored.alerts[0].status, 'triggered');
  });

  it('a condition already true when the alert is made is not an event', async () => {
    const t = await open();
    t.chart.addAlert({ value: 5060, condition: 'crossing' });            // price 5070: already above
    await priceTo(t, 5072);
    assert.equal(t.fired.length, 0);
    await priceTo(t, 5055);
    assert.equal(t.fired.length, 1);
    assert.equal(t.fired[0].direction, 'down');
  });

  it('Crossing down ignores a crossing up', async () => {
    const t = await open();
    t.chart.addAlert({ value: 5080, condition: 'down' });
    await priceTo(t, 5085);
    assert.equal(t.fired.length, 0);
    await priceTo(t, 5079);
    assert.equal(t.fired.length, 1);
  });

  it('Once per minute fires again, at the earliest a minute later', async () => {
    const t = await open();
    t.chart.addAlert({ value: 5080, trigger: 'minute' });
    await priceTo(t, 5085);
    assert.equal(t.fired.length, 1);
    assert.equal(t.chart.alerts[0].status, 'active');
    await priceTo(t, 5075);
    assert.equal(t.fired.length, 1, 'within the minute');
    await priceTo(t, 5085);
    const real = Date.now;
    Date.now = () => real() + 61e3;
    try {
      await priceTo(t, 5075);
      assert.equal(t.fired.length, 2, 'a minute later');
      assert.equal(t.fired[1].direction, 'down');
    } finally { Date.now = real; }
  });

  it('a level alert follows the level: a wall that moves under the price fires', async () => {
    const t = await open();
    t.st.close = 5040; t.st.callWall = 5050;
    await t.chart.reload();
    t.chart.addAlert({ target: 'callWall', condition: 'up' });
    await t.chart.reload();
    assert.equal(t.fired.length, 0);
    t.st.callWall = 5030;                                                 // the wall moved below the price
    await t.chart.reload();
    assert.equal(t.fired.length, 1);
    assert.equal(t.fired[0].target, 'callWall');
    assert.equal(t.fired[0].label, 'Call wall');
    assert.equal(t.fired[0].value, 5030);
    assert.equal(t.fired[0].direction, 'up');
  });

  it('on 1d a level has no value: its alert waits', async () => {
    const t = await open();
    t.chart.addAlert({ target: 'callWall', condition: 'crossing' });
    await t.chart.setResolution('1d');
    await tick();
    t.st.callWall = 6000;
    await t.chart.reload();
    t.st.callWall = 4000;
    await t.chart.reload();
    assert.equal(t.fired.length, 0);
    assert.equal(t.chart.alerts[0].status, 'active');
  });

  it('an alert of another symbol is not checked', async () => {
    const t = await open();
    t.chart.addAlert({ symbol: 'spy', value: 5080 });
    assert.equal(t.chart.alerts[0].symbol, 'SPY');
    await priceTo(t, 5075);
    await priceTo(t, 5085);
    assert.equal(t.fired.length, 0);
  });

  it('a new symbol starts from a baseline', async () => {
    const t = await open();
    t.chart.addAlert({ symbol: 'SPY', value: 5080 });
    await priceTo(t, 5085);                                               // SPX above: not SPY's alert
    await t.chart.setSymbol('SPY');                                       // same data: already above, a baseline
    await tick();
    assert.equal(t.fired.length, 0);
    await priceTo(t, 5075);
    assert.equal(t.fired.length, 1);
    assert.equal(t.fired[0].symbol, 'SPY');
  });

  it('two charts on one list fire once', async () => {
    const a = await open({ storageKey: 'shared' });
    const b = await open({ storageKey: 'shared' });
    a.chart.addAlert({ value: 5080 });
    await b.chart.reload();                                               // b's baseline
    a.st.close = 5085; b.st.close = 5085;
    await a.chart.reload();
    await b.chart.reload();
    assert.equal(a.fired.length + b.fired.length, 1);
    assert.equal(b.chart.alerts[0].status, 'triggered', 'b sees a\'s fire');
  });

  it('a chart group shares one list', async () => {
    const LW = fakeLW(), el = host(), source = priceSource();
    const g = mount(el, { symbol: 'SPX', refresh: 0, lightweightCharts: LW, source, layout: '2v', storageKey: 'grp' });
    opened.push(g);
    await tick(30);
    g.addAlert({ value: 5080 });
    assert.equal(g.charts[1].alerts.length, 1);
    assert.deepEqual(JSON.parse(window.localStorage.getItem('grp:alerts')).alerts.map(x => x.value), [5080]);
  });

  it('storage: false keeps the alerts in memory only; a broken stored list is an empty one', async () => {
    const t = await open({ storage: false });
    t.chart.addAlert({ value: 5080 });
    assert.equal(t.chart.alerts.length, 1);
    assert.equal(window.localStorage.length, 0);
    window.localStorage.setItem('broken-test:alerts', '{not json');
    const u = await open({ storageKey: 'broken-test' });
    assert.deepEqual(u.chart.alerts, []);
  });

  it('addAlert checks what it gets; removeAlert', async () => {
    const t = await open();
    assert.throws(() => t.chart.addAlert({ target: 'moon' }), /Unknown alert target/);
    assert.throws(() => t.chart.addAlert({ condition: 'sideways', value: 1 }), /Unknown alert condition/);
    assert.throws(() => t.chart.addAlert({ trigger: 'daily', value: 1 }), /Unknown alert trigger/);
    assert.throws(() => t.chart.addAlert({}), /Enter a price/);
    assert.throws(() => t.chart.addAlert({ value: -5 }), /Enter a price/);
    for (let i = 0; i < MAX_ALERTS; i++) t.chart.addAlert({ value: 5000 + i });
    assert.throws(() => t.chart.addAlert({ value: 1 }), /Up to 20 alerts/);
    const id = t.chart.alerts[0].id;
    assert.equal(t.chart.removeAlert(id), true);
    assert.equal(t.chart.removeAlert(id), false);
    assert.equal(t.chart.alerts.length, MAX_ALERTS - 1);
  });

  it('alerts: false: no menu, no toasts box, the methods throw', async () => {
    const t = await open({ alerts: false });
    assert.equal(t.el.querySelector('.fac-alerts'), null);
    assert.equal(t.el.querySelector('.fac-al-toasts'), null);
    assert.deepEqual(t.chart.alerts, []);
    assert.throws(() => t.chart.addAlert({ value: 5080 }), /alerts are off/);
    assert.throws(() => t.chart.removeAlert('x'), /alerts are off/);
  });

  it('a price alert draws a dashed price line while it is active', async () => {
    const t = await open();
    const a = t.chart.addAlert({ value: 5080 });
    let lines = t.candles().priceLines;
    assert.equal(lines.length, 1);
    assert.equal(lines[0].options.price, 5080);
    assert.equal(lines[0].options.title, 'Alert');
    assert.equal(lines[0].options.lineStyle, 2);
    t.chart.addAlert({ target: 'callWall' });
    assert.equal(t.candles().priceLines.length, 1, 'a level alert draws none: its level is drawn');
    t.chart.removeAlert(a.id);
    lines = t.candles().priceLines;
    assert.equal(lines.length, 0);
  });
});

describe('the Alerts menu', () => {
  it('creates, lists, restarts and deletes alerts; the bell counts the active ones', async () => {
    const t = await open();
    const menu = t.el.querySelector('.fac-alerts'), bell = menu.querySelector('button');
    assert.equal(menu.previousElementSibling, t.el.querySelector('.fac-ind-menu'), 'right after Indicators');
    assert.ok(!menu.closest('.fac-right'), 'not with Settings on the right');
    assert.ok(bell.querySelector('svg'), 'the bell');
    assert.equal(bell.textContent.trim(), 'Alert');
    assert.equal(bell.title, 'Alerts');
    assert.equal(bell.querySelector('.fac-al-badge'), null);
    bell.click();
    assert.ok(menu.classList.contains('open'));
    const value = menu.querySelector('[data-al="value"]'), target = menu.querySelector('[data-al="target"]');
    assert.equal(value.value, '5070.00', 'the last price');
    assert.match(target.querySelector('option[value="callWall"]').textContent, /Call wall 5,050\.00/);
    assert.equal(target.querySelector('option[value="maxPain"]').disabled, false);
    assert.match(menu.querySelector('.fac-al-note').textContent, /while the chart is open/);

    value.value = '';
    menu.querySelector('[data-al="add"]').click();
    assert.match(menu.querySelector('.fac-al-err').textContent, /Enter a price/);
    assert.equal(t.chart.alerts.length, 0);

    value.value = '5080';
    menu.querySelector('[data-al="condition"]').value = 'up';
    menu.querySelector('[data-al="add"]').click();
    assert.equal(menu.querySelector('.fac-al-err').textContent, '');
    assert.equal(t.chart.alerts.length, 1);
    assert.equal(t.chart.alerts[0].condition, 'up');
    const rows = () => [...menu.querySelectorAll('.fac-al-row')];
    assert.equal(rows().length, 1);
    assert.match(rows()[0].textContent, /SPX · Price 5,080\.00 · Crossing up/);
    assert.match(rows()[0].textContent, /Active · Only once/);
    assert.equal(bell.querySelector('.fac-al-badge').textContent, '1');
    assert.equal(bell.querySelector('span').textContent, 'Alert', 'the label stays with the badge');
    assert.match(menu.querySelector('.fac-al-head').textContent, /Your alerts \(1\/20\)/);

    target.value = 'callWall';
    target.dispatchEvent(new window.Event('change'));
    assert.equal(value.closest('.fac-al-value').hidden, true, 'no Value for a level');

    await priceTo(t, 5085);
    assert.equal(t.fired.length, 1);
    assert.match(rows()[0].textContent, /Triggered .* at 5,085\.00/);
    assert.equal(bell.querySelector('.fac-al-badge'), null, 'no active alert');
    rows()[0].querySelector('[data-al-act="restart"]').click();
    assert.equal(t.chart.alerts[0].status, 'active');
    assert.equal(bell.querySelector('.fac-al-badge').textContent, '1');
    await priceTo(t, 5090);
    assert.equal(t.fired.length, 1, 'restarted from a baseline: still above');
    await priceTo(t, 5070);
    await priceTo(t, 5081);
    assert.equal(t.fired.length, 2);

    rows()[0].querySelector('[data-al-act="delete"]').click();
    assert.equal(t.chart.alerts.length, 0);
    assert.match(menu.querySelector('.fac-al-list').textContent, /No alerts yet/);
  });

  it('an alert of another symbol reads "Waiting for"; Sound is stored', async () => {
    const t = await open();
    t.chart.addAlert({ symbol: 'SPY', value: 5080 });
    t.el.querySelector('.fac-alerts > button').click();
    const menu = t.el.querySelector('.fac-alerts');
    assert.match(menu.querySelector('.fac-al-row').textContent, /Waiting for SPY/);
    assert.ok(menu.querySelector('.fac-al-row').classList.contains('off'));
    const sound = menu.querySelector('[data-al="sound"]');
    assert.equal(sound.checked, true);
    sound.checked = false;
    sound.dispatchEvent(new window.Event('change'));
    assert.equal(JSON.parse(window.localStorage.getItem(t.key)).sound, false);
    const notify = menu.querySelector('[data-al="notify"]');
    assert.equal(notify.disabled, true, 'jsdom has no Notification');
    assert.match(menu.querySelector('.fac-al-hint').textContent, /Not supported/);
  });
});
