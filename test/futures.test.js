import { fakeLW, host, shown, tick, window } from './helpers.js';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mount } from '../src/index.js';
import { chartEngineSource } from '../src/source.js';
import { TOUR_KEY, resetTourPage, tourTiming } from '../src/components/tour.js';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// A future (asset_class "future", e.g. ES=F) in the same chart as a stock: its own price decimals, one CME session, no
// options layers, no live lane, a "Futures" tab in the symbol search. A stock beside it stays as it was.

/** The futures of the list, in the API's order (not grouped): [symbol, name, price decimals, product group]. */
const FUTURES = [['ZN=F', '10-Year T-Note', 6, 'Rates'], ['ES=F', 'E-mini S&P 500', 2, 'Equity index'], ['NQ=F', 'E-mini Nasdaq-100', 2, 'Equity index'],
  ['GC=F', 'Gold', 2, 'Metals'], ['6E=F', 'Euro FX', 5, 'FX'], ['ZT=F', '2-Year T-Note', 8, 'Rates'], ['CL=F', 'Crude Oil WTI', 2, 'Energy']];
const HOURS = { timezone: 'America/New_York', hours: [['18:00', '17:00']] };
const entry = ([symbol, name, price_decimals, product_group]) => ({ symbol, asset_class: 'future', name, price_decimals, product_group,
  session: HOURS, preview: true });
const STOCKS = [{ symbol: 'SPY', asset_class: 'stock', last_bar: '2026-11-13T20:45:00Z' }, { symbol: 'SPX', asset_class: 'index' }, { symbol: 'AAPL', asset_class: 'stock' }];
const priceOf = s => (s === 'ZN=F' ? 110.5 : s === 'ZT=F' ? 104.1171875 : 5000);

/** 5m bars of the evening session, 21:00 ET on (02:00 UTC): outside a stock's regular hours. */
function nightBars(symbol, n = 12) {
  const p = priceOf(symbol), step = symbol === 'ZN=F' ? 1 / 64 : 0.25;
  return Array.from({ length: n }, (_, i) => ({ ts: new Date(Date.parse('2026-11-13T02:00:00Z') + i * 300e3).toISOString(), closed: true,
    open: p + i * step, high: p + (i + 2) * step, low: p + (i - 1) * step, close: p + (i + 1) * step, volume: 100 + i, source: 'trades',
    contract: 'X', tradeDate: '2026-11-13' }));
}
/** The body of /v1/bars for a symbol: a future's also says what it is. */
function barsBody(symbol, bars) {
  const f = FUTURES.find(x => x[0] === symbol);
  return Object.assign({ symbol, resolution: '5m', session: f ? 'cme' : 'rth', adjust: 'none', count: bars.length, bars },
    f ? { assetClass: 'future', priceDecimals: f[2], name: f[1], sessionHours: HOURS } : {});
}

/** The chart API over fetch: /v1/symbols (the futures only with ?preview=1), /v1/bars, /v1/charts. Records every URL. */
function fakeApi({ busy = false, bars = nightBars } = {}) {
  const urls = [];
  const fn = async url => {
    urls.push(String(url));
    const u = new URL(String(url), 'https://example.com');
    const json = body => ({ status: 200, json: async () => JSON.parse(JSON.stringify(body)) });
    if (u.pathname === '/v1/symbols') return json(u.searchParams.get('preview') === '1' ? STOCKS.concat(FUTURES.map(entry)) : STOCKS);
    const symbol = decodeURIComponent(u.pathname.split('/')[3] || '');
    if (u.pathname.startsWith('/v1/bars/')) {
      if (fn.busy) return { status: 503, json: async () => ({ error: 'questdb_unavailable' }) };
      return json(barsBody(symbol, bars(symbol)));
    }
    if (u.pathname.startsWith('/v1/charts/')) return json({ plan: 'growth', layers: {}, exposure: [] });
    return json({ error: 'not_found' });
  };
  fn.urls = urls; fn.busy = busy;
  fn.count = part => urls.filter(x => x.includes(part)).length;
  return fn;
}

class MockSocket {
  static all = [];
  constructor(url) { this.url = url; this.sent = []; this.readyState = 0; MockSocket.all.push(this);
    setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; if (this.onopen) this.onopen(); } }, 0); }
  send(x) { this.sent.push(JSON.parse(x)); }
  close() { this.readyState = 3; }
}

let savedFetch, savedWS, n = 0;
const opened = [];
beforeEach(() => { savedFetch = globalThis.fetch; savedWS = window.WebSocket; MockSocket.all = []; window.WebSocket = MockSocket; });
afterEach(() => {
  for (const c of opened.splice(0)) c.destroy();
  globalThis.fetch = savedFetch; window.WebSocket = savedWS;
});

/** A chart on the built-in source (each on a root of its own: the symbols answer is shared per root and key). */
function open(opts = {}, api = fakeApi()) {
  globalThis.fetch = api;
  const LW = fakeLW(), el = host();
  const chart = mount(el, Object.assign({ symbol: 'ES=F', refresh: 0, lightweightCharts: LW, storage: false, layouts: false,
    baseUrl: `https://futures${++n}.test`, apiKey: 'k1' }, opts));
  const destroy = chart.destroy;
  let done = false;
  chart.destroy = () => { if (!done) { done = true; destroy.call(chart); } };
  opened.push(chart);
  const series = () => LW.charts[0].series;
  return { chart, el, api, LW, candles: () => series()[0], series, formats: s => s.applied.filter(a => 'priceFormat' in a).map(a => a.priceFormat) };
}
const legend = el => shown(el.querySelector('.fac-legend'));
const off = (el, sel) => { const x = el.querySelector(sel); return !x || x.classList.contains('fac-off'); };

describe('price format per symbol', () => {
  it('a symbol with price_decimals: precision and minMove on the price series, the same decimals in the legend', async () => {
    const { chart, el, candles, series, formats } = open({ symbol: 'ZN=F', preview: true });
    await tick(30);
    assert.deepEqual(formats(candles()), [{ type: 'price', precision: 6, minMove: 0.000001 }]);
    const closeLine = series().filter(s => s.type === 'Line').at(-1);
    assert.deepEqual(formats(closeLine), [{ type: 'price', precision: 6, minMove: 0.000001 }], 'the line of closes too');
    // the price scale writes its labels with the format of its first series, so every series on it has the format (the level lines too)
    assert.ok(series().filter(x => x.type !== 'Histogram').every(x => formats(x).at(-1) && formats(x).at(-1).precision === 6), 'every price series');
    assert.match(legend(el), /^ZN=F110\.687500O 110\.671875H 110\.703125L 110\.656250Vol 111$/, 'the legend writes every price with 6 decimals');
    // a chart type drawn by a series of its own gets the format when it is made
    el.querySelector('[data-g="type"] .fac-opt[data-v="hollow"]').click();
    const hollow = series().at(-1);
    assert.equal(hollow.type, 'Candlestick');
    assert.deepEqual(formats(hollow), [{ type: 'price', precision: 6, minMove: 0.000001 }]);
    // the Alert menu's price field: the last price with the symbol's decimals
    el.querySelector('.fac-alerts > button').click();
    assert.equal(el.querySelector('[data-al="value"]').value, '110.687500');

    await chart.setSymbol('ZT=F');
    assert.deepEqual(formats(candles()).at(-1), { type: 'price', precision: 8, minMove: 0.00000001 });
    assert.match(legend(el), /^ZT=F107\.11718750O 106\.86718750H /);
    await chart.setSymbol('SPY');
    assert.deepEqual(formats(candles()).at(-1), { type: 'price', precision: 2, minMove: 0.01 }, 'back to two decimals for a stock');
    assert.match(legend(el), /^SPY5,003\.00O 5,002\.75H 5,003\.25L 5,002\.50/);
  });

  it('without price_decimals nothing is set: lightweight-charts keeps its own two decimals', async () => {
    const { el, series } = open({ symbol: 'SPY', preview: true });
    await tick(30);
    assert.ok(series().every(s => !s.applied.some(a => 'priceFormat' in a)), 'no series is given a price format');
    assert.ok(series().filter(s => s.type !== 'Histogram').every(s => !('priceFormat' in s.opts)));
    assert.match(legend(el), /^SPY5,003\.00O 5,002\.75H 5,003\.25L 5,002\.50/);
    // AAPL after SPY: still nothing
    await opened.at(-1).setSymbol('AAPL');
    assert.ok(series().every(s => !s.applied.some(a => 'priceFormat' in a)));
  });

  it('a symbol opened by a link, not in the symbols list: the bars answer says its decimals', async () => {
    const { el, api, candles, formats } = open({ symbol: 'ZN=F' });       // no preview: /v1/symbols has no future
    await tick(30);
    assert.equal(api.count('/v1/symbols?preview'), 0);
    assert.deepEqual(formats(candles()), [{ type: 'price', precision: 6, minMove: 0.000001 }]);
    assert.match(legend(el), /^ZN=F110\.687500O /);
    assert.equal(api.count('/v1/charts/'), 0, 'known as a future by its name before the first answer: no charts request');
  });

  it('setSymbol to a future the symbols list does not have: the bars answer says its decimals', async () => {
    const { chart, el, api, candles, formats } = open({ symbol: 'SPY' });   // no preview: /v1/symbols has no future
    await tick(30);
    await chart.setSymbol('ZN=F');
    assert.deepEqual(formats(candles()), [{ type: 'price', precision: 6, minMove: 0.000001 }]);
    assert.match(legend(el), /^ZN=F110\.687500O /);
    assert.equal(api.count('/v1/charts/ZN'), 0);
    await chart.setSymbol('AAPL');
    assert.deepEqual(formats(candles()).at(-1), { type: 'price', precision: 2, minMove: 0.01 }, 'back to two decimals for a stock');
  });
});

describe('a future', () => {
  it('has no RTH / ETH switch, no Indicators, asks no /v1/charts and opens no live socket; a stock after it has them all', async () => {
    const { chart, el, api } = open({ preview: true, live: true, layers: ['levels', 'maxpain'], session: 'eth' });
    await tick(60);
    assert.ok(off(el, '[data-g="session"]'), 'no session switch');
    assert.ok(off(el, '.fac-ind-menu'), 'no Indicators menu');
    assert.ok(el.querySelector('[data-g="range"] button'), 'the ranges stay');
    assert.equal(api.count('/v1/bars/ES%3DF'), 1);
    assert.equal(api.count('/v1/charts/'), 0, 'no options layers are asked, though two are picked');
    assert.equal(MockSocket.all.length, 0, 'no /v1/live connection');
    assert.equal(el.querySelector('.fac-feed').hidden, true, 'nothing is said about a live feed');
    assert.deepEqual(chart.layers, ['levels', 'maxpain'], 'the picks are kept for the next stock');
    assert.match(legend(el), /^ES=F5,003\.00O 5,002\.75H 5,003\.25L 5,002\.50Vol 111$/, 'no pre- or post-market label, no indicator line, no note');
    // alerts: a price only
    el.querySelector('.fac-alerts > button').click();
    assert.deepEqual([...el.querySelectorAll('[data-al="target"] option')].map(x => x.value), ['price']);

    await chart.setSymbol('SPY');
    await tick(60);
    assert.ok(!off(el, '[data-g="session"]') && !off(el, '.fac-ind-menu'), 'a stock: the switch and the menu are back');
    assert.equal(el.querySelectorAll('[data-g="session"] button').length, 2);
    assert.equal(api.count('/v1/charts/SPY'), 1);
    assert.match(new URL(api.urls.find(x => x.includes('/v1/charts/SPY'))).searchParams.get('layers'), /exposure/);
    assert.equal(MockSocket.all.length, 1, 'and the live lane opens');
    assert.match(legend(el), /post-market/, 'a stock bar at 21:00 ET is labelled');
    el.querySelector('.fac-alerts > button').click();
    el.querySelector('.fac-alerts > button').click();
    assert.ok(el.querySelectorAll('[data-al="target"] option').length > 1, 'level alerts for a stock');

    await chart.setSymbol('NQ=F');
    await tick(60);
    assert.ok(off(el, '[data-g="session"]') && off(el, '.fac-ind-menu'));
    assert.equal(api.count('/v1/charts/NQ'), 0);
    assert.equal(MockSocket.all.at(-1).readyState, 3, 'the stock\'s socket is closed');
  });

  it('turning a layer on for a future asks nothing and draws nothing', async () => {
    const { chart, el, api } = open({ preview: true });
    await tick(30);
    await chart.setLayers(['levels']);
    await tick(30);
    assert.equal(api.count('/v1/charts/'), 0);
    assert.doesNotMatch(legend(el), /GEX|Spot|wall/i);
  });

  it('has no plan upsell: no Upgrade box, no "Not in your plan" line, no levels in the sign-up box', async () => {
    const api = fakeApi();
    const { el } = open({ preview: true, apiKey: null, upsell: true, layers: ['levels', 'maxpain'] }, api);   // no key: every paid layer locked
    await tick(30);
    assert.equal(el.querySelector('.fac-upsell').hidden, true);
    assert.equal(el.querySelector('.fac-lg-gated'), null);
    assert.equal(el.querySelector('.fac-lg-up'), null);
    // signed out and refused: the sign-up box promises price and volume, not options levels
    const gate = async url => (String(url).includes('/v1/bars/') ? { status: 401, json: async () => ({ error: 'api_key_required' }) } : api(url));
    const b = open({ preview: true, apiKey: null }, gate);
    await tick(30);
    assert.match(b.el.querySelector('.fac-gate-txt').textContent, /^A free FlashAlpha account loads price and volume here\.$/);
    const c = open({ symbol: 'SPY', preview: true, apiKey: null }, gate);
    await tick(30);
    assert.match(c.el.querySelector('.fac-gate-txt').textContent, /call wall/, 'a stock keeps its text');
  });

  it('daily candles are one per CME trade date as the API sends them: none dropped, none moved', async () => {
    // Friday, then Monday (its session opened Sunday 18:00 ET), then the running trade date, stamped ahead of the clock
    const days = ['2026-11-13', '2026-11-16', '2026-11-17'].map((d, i) => ({ ts: d + 'T00:00:00Z', closed: i < 2, open: 5000 + i, high: 5010 + i,
      low: 4990 + i, close: 5005 + i, volume: 1e6, vwap: null, source: 'trades', contract: 'ESZ6', tradeDate: d, closeKind: i < 2 ? 'settlement_final' : 'last' }));
    const { candles, api } = open({ preview: true, resolution: '1d', session: 'eth' }, fakeApi({ bars: () => days }));
    await tick(30);
    assert.deepEqual(candles().data.map(b => new Date(b.time * 1000).toISOString().slice(0, 10)), ['2026-11-13', '2026-11-16', '2026-11-17']);
    assert.deepEqual(candles().data.map(b => b.close), [5005, 5006, 5007]);
    assert.equal(api.count('/v1/charts/'), 0);
  });

  it('a busy API (503) on a future shows the chart\'s normal error state', async () => {
    const { el } = open({ preview: true }, fakeApi({ busy: true }));
    const seen = [];
    el.addEventListener('flashalpha:nodata', e => seen.push(e.detail));
    await tick(30);
    assert.match(el.querySelector('.fac-empty').textContent, /^Chart data is unavailable right now\./);
    assert.deepEqual(seen, [{ symbol: 'ES=F', error: 'questdb_unavailable' }]);
  });

  it('the guide and the tour promise no options data on a future', async () => {
    window.localStorage.removeItem(TOUR_KEY); resetTourPage(); tourTiming.delay = 0;
    const { el } = open({ preview: true, storage: true, storageKey: 'futures-test:' + Math.random() });
    for (let i = 0; i < 40 && !el.querySelector('.fac-tour-offer'); i++) await tick(50);   // the offer comes after the first bars
    const offer = el.querySelector('.fac-tour-offer');
    assert.match(offer.textContent, /the toolbar and the legend\./);
    offer.querySelector('[data-tour="start"]').click();
    const pop = () => el.querySelector('.fac-tour');
    const texts = [];
    for (;;) {
      texts.push(pop().textContent);
      const last = pop().querySelector('[data-tour="next"]').textContent === 'Done';
      pop().querySelector('[data-tour="next"]').click();
      if (last) break;
    }
    assert.deepEqual(texts.map(t => t.match(/^\d \/ \d/)[0]), ['1 / 4', '2 / 4', '3 / 4', '4 / 4'], 'the Indicators step is skipped');
    assert.ok(texts.every(t => !/indicator|level|GEX|options/i.test(t)), texts.join(' | '));

    el.querySelector('[data-a="guide"]').click();
    const guide = el.querySelector('.fac-guide');
    assert.deepEqual([...guide.querySelectorAll('.fac-tabs button')].map(x => x.textContent), ['Quick start', 'Toolbar']);
    assert.doesNotMatch(guide.textContent, /indicator|GEX|wall|level/i);
    guide.querySelector('[data-gd-tab="bar"]').click();
    assert.doesNotMatch(guide.textContent, /Indicators|session \(regular|Live \/ Delayed|level/);
    assert.equal(el.querySelector('a.fac-tip-more, a.fac-gd-more'), null, 'no "Learn more" about an options indicator');
    tourTiming.delay = 1500;
  });

  it('a busy API (503) while paging back: the next drag to the left edge asks again', async () => {
    let older = false;                      // true: the API also has the hour before
    const api = fakeApi({ bars: s => nightBars(s).map(b => (older ? Object.assign({}, b, { ts: new Date(Date.parse(b.ts) - 3600e3).toISOString() }) : b)) });
    const { el, LW, candles } = open({ preview: true }, api);
    await tick(30);
    const ts = LW.charts[0].ts, drag = async () => { ts.logical = { from: 3, to: 10 }; ts.rangeSubs.forEach(fn => fn(ts.logical)); await tick(30); };
    el.querySelector('.fac-canvas').dispatchEvent(new window.Event('pointerdown'));
    api.busy = true;
    await drag();
    assert.equal(api.count('/v1/bars/'), 2, 'one older window asked, answered 503');
    assert.equal(candles().data.length, 12, 'the bars drawn stay');
    api.busy = false; older = true;
    await drag();
    assert.equal(api.count('/v1/bars/'), 3, 'asked again');
    assert.equal(candles().data.length, 24, 'and the older bars are added');
  });

  it('a data source of your own: a future by its asset_class only, never by its name', async () => {
    const calls = [];
    const source = name => ({
      symbols: () => [{ symbol: 'GC=F', asset_class: name ? undefined : 'future', price_decimals: 1 }],
      bars: () => ({ bars: nightBars('GC=F') }),
      charts: (s, res, from, to, q) => { calls.push(q.layers); return { layers: {}, exposure: [] }; },
    });
    const mine = (src) => { const el = host(); const c = mount(el, { symbol: 'GC=F', refresh: 0, lightweightCharts: fakeLW(), storage: false, layouts: false, source: src }); opened.push(c); return el; };
    const a = mine(source(false));
    await tick(30);
    assert.equal(calls.length, 0, 'asset_class future: no charts()');
    assert.ok(off(a, '[data-g="session"]'));
    assert.match(legend(a), /^GC=F5,003\.0O 5,002\.8H /, 'its price_decimals');
    const b = mine(source(true));
    await tick(30);
    assert.equal(calls.length, 1, 'only a name: read like any symbol');
    assert.ok(!off(b, '[data-g="session"]'));
  });
});

describe('symbol search with futures', () => {
  const rows = menu => [...menu.querySelectorAll('.fac-list > *')].map(x => (x.classList.contains('fac-opt') ? x.dataset.v
    : (x.classList.contains('fac-opt-grp') ? '# ' : '## ') + x.textContent));
  const type = (menu, text) => { const s = menu.querySelector('.fac-search'); s.value = text; s.dispatchEvent(new window.Event('input')); };
  const tabs = menu => [...menu.querySelectorAll('.fac-sym-tabs [role="tab"]')].map(x => x.textContent + (x.getAttribute('aria-selected') === 'true' ? '*' : ''));
  const tabOf = (menu, name) => menu.querySelector(`.fac-sym-tabs [data-tab="${name}"]`);
  const key = (el, k) => el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true }));
  const BY_GROUP = ['## Equity index', 'ES=F', 'NQ=F', '## Rates', 'ZN=F', 'ZT=F', '## FX', '6E=F', '## Energy', 'CL=F', '## Metals', 'GC=F'];

  it('preview: true asks /v1/symbols?preview=1; two tabs, Stocks (the list as before) and Futures (by product group)', async () => {
    const { el, api } = open({ symbol: 'SPY', preview: true });
    await tick(30);
    assert.deepEqual(api.urls.filter(x => x.includes('/v1/symbols')).map(x => new URL(x).pathname + new URL(x).search), ['/v1/symbols?preview=1']);
    const menu = el.querySelector('[data-g="symbols"]');
    menu.querySelector('button').click();
    assert.deepEqual(tabs(menu), ['Stocks*', 'Futures'], 'a stock on screen: Stocks is open');
    assert.equal(menu.querySelector('.fac-sym-tabs').getAttribute('role'), 'tablist');
    assert.equal(menu.querySelector('.fac-sym-panel').firstElementChild, menu.querySelector('.fac-sym-tabs'), 'at the top of the panel');
    assert.deepEqual(rows(menu), ['SPY', 'SPX', 'AAPL'], 'the stocks as before, no future among them');
    tabOf(menu, 'futures').click();
    assert.deepEqual(tabs(menu), ['Stocks', 'Futures*']);
    assert.deepEqual(rows(menu), BY_GROUP);
    assert.match(menu.querySelector('.fac-opt[data-v="ES=F"]').textContent, /ES=FE-mini S&P 500/, 'with its name');
    assert.equal(window.document.activeElement, menu.querySelector('.fac-search'), 'the focus is back in the search box');
    assert.ok(menu.classList.contains('open'), 'a click on a tab leaves the panel open');
  });

  it('the first open tab follows the symbol on screen', async () => {
    const { chart, el } = open({ symbol: 'NQ=F', preview: true });
    await tick(30);
    const menu = el.querySelector('[data-g="symbols"]');
    menu.querySelector('button').click();
    assert.deepEqual(tabs(menu), ['Stocks', 'Futures*']);
    assert.deepEqual(rows(menu), BY_GROUP);
    assert.ok(menu.querySelector('.fac-opt[data-v="NQ=F"]').classList.contains('on'));
    tabOf(menu, 'stocks').click();
    menu.querySelector('button').click();          // closed
    menu.querySelector('button').click();          // and opened again: the tab of the symbol, not the last one
    assert.deepEqual(tabs(menu), ['Stocks', 'Futures*']);
    menu.querySelector('button').click();
    await chart.setSymbol('SPY');
    menu.querySelector('button').click();
    assert.deepEqual(tabs(menu), ['Stocks*', 'Futures']);
  });

  it('the search lists the matches of the open tab, then those of the other tab under its name', async () => {
    const { chart, el, api } = open({ symbol: 'SPY', preview: true });
    await tick(30);
    const menu = el.querySelector('[data-g="symbols"]');
    menu.querySelector('button').click();
    type(menu, 'a');
    assert.deepEqual(rows(menu), ['AAPL', '# Futures', '## Equity index', 'NQ=F', '## Rates', 'ZN=F', 'ZT=F'], 'the stock first, then the futures with an "a"');
    type(menu, 's');
    assert.deepEqual(rows(menu), ['SPY', 'SPX', '# Futures', '## Equity index', 'ES=F', 'NQ=F'], 'stocks match, and ES=F is still found');
    type(menu, 'es');
    assert.deepEqual(rows(menu), ['# Futures', '## Equity index', 'ES=F'], 'no stock matches: the futures, by root');
    assert.deepEqual(tabs(menu), ['Stocks*', 'Futures'], 'the open tab stays');
    type(menu, 'zzz');
    assert.deepEqual(rows(menu), ['## No symbols match']);
    type(menu, '');
    assert.deepEqual(rows(menu), ['SPY', 'SPX', 'AAPL']);

    tabOf(menu, 'futures').click();
    type(menu, 'note');
    assert.deepEqual(rows(menu), ['## Rates', 'ZN=F', 'ZT=F'], 'by name, in the order of the list inside a group');
    type(menu, 'ES=F');
    assert.deepEqual(rows(menu), ['## Equity index', 'ES=F'], 'by symbol');
    type(menu, 'gold');
    assert.deepEqual(rows(menu), ['## Metals', 'GC=F']);
    type(menu, 's');
    assert.deepEqual(rows(menu), ['## Equity index', 'ES=F', 'NQ=F', '# Stocks', 'SPY', 'SPX'], 'the futures first, then the stocks with an "s"');
    type(menu, 'spy');
    assert.deepEqual(rows(menu), ['# Stocks', 'SPY'], 'no future matches: the stocks');
    type(menu, 'zn');
    key(menu.querySelector('.fac-search'), 'Enter');
    await tick(30);
    assert.equal(chart.symbol, 'ZN=F', 'Enter picks the first match');
    assert.equal(api.count('/v1/bars/ZN%3DF'), 1);
  });

  it('picking a future from the tab loads it; a stock picked afterwards has the stock controls back', async () => {
    const { chart, el, api } = open({ symbol: 'SPY', preview: true });
    await tick(30);
    const menu = el.querySelector('[data-g="symbols"]');
    assert.equal(api.count('/v1/charts/SPY'), 1);
    menu.querySelector('button').click();
    tabOf(menu, 'futures').click();
    menu.querySelector('.fac-opt[data-v="ES=F"]').click();
    await tick(30);
    assert.equal(chart.symbol, 'ES=F');
    assert.equal(api.count('/v1/bars/ES%3DF'), 1);
    assert.ok(!menu.classList.contains('open'));
    assert.ok(off(el, '[data-g="session"]') && off(el, '.fac-ind-menu'), 'a future: no session switch, no Indicators');
    menu.querySelector('button').click();
    assert.deepEqual(tabs(menu), ['Stocks', 'Futures*']);
    tabOf(menu, 'stocks').click();
    menu.querySelector('.fac-opt[data-v="AAPL"]').click();
    await tick(30);
    assert.equal(chart.symbol, 'AAPL');
    assert.ok(!off(el, '[data-g="session"]') && !off(el, '.fac-ind-menu'), 'the stock controls are back');
    assert.equal(api.count('/v1/charts/AAPL'), 1);
    assert.equal(api.count('/v1/charts/ES'), 0);
  });

  it('keyboard: the open tab is in the Tab order, ArrowLeft / ArrowRight open the other, the list keys work in a tab', async () => {
    const { chart, el } = open({ symbol: 'SPY', preview: true });
    await tick(30);
    const menu = el.querySelector('[data-g="symbols"]'), doc = window.document;
    menu.querySelector('button').click();
    assert.equal(doc.activeElement, menu.querySelector('.fac-search'), 'the focus opens in the search box, as before');
    assert.deepEqual([tabOf(menu, 'stocks').tabIndex, tabOf(menu, 'futures').tabIndex], [0, -1]);
    tabOf(menu, 'stocks').focus();                 // Shift+Tab from the search box
    key(tabOf(menu, 'stocks'), 'ArrowRight');
    assert.deepEqual(tabs(menu), ['Stocks', 'Futures*']);
    assert.equal(doc.activeElement, tabOf(menu, 'futures'), 'the focus moves with the tab');
    assert.deepEqual([tabOf(menu, 'stocks').tabIndex, tabOf(menu, 'futures').tabIndex], [-1, 0]);
    assert.deepEqual(rows(menu), BY_GROUP);
    key(tabOf(menu, 'futures'), 'ArrowLeft');
    assert.deepEqual(tabs(menu), ['Stocks*', 'Futures']);
    assert.deepEqual(rows(menu), ['SPY', 'SPX', 'AAPL']);
    key(tabOf(menu, 'stocks'), 'ArrowLeft');
    assert.deepEqual(tabs(menu), ['Stocks', 'Futures*'], 'round');
    assert.ok(menu.classList.contains('open'));
    // the arrows of the search box walk the list of the open tab
    const search = menu.querySelector('.fac-search');
    search.focus();
    key(search, 'ArrowDown');
    assert.equal(menu.querySelector('.fac-opt.active').dataset.v, 'NQ=F');
    key(search, 'Enter');
    await tick(30);
    assert.equal(chart.symbol, 'NQ=F');
    // Escape on a tab closes the panel and gives the focus to the button of the menu
    menu.querySelector('button').click();
    tabOf(menu, 'futures').focus();
    key(tabOf(menu, 'futures'), 'Escape');
    assert.ok(!menu.classList.contains('open'));
    assert.equal(doc.activeElement, menu.querySelector('button'));
  });

  it('without a future in the list: no tabs, the markup of the panel is what it was', async () => {
    const { el, api } = open({ symbol: 'SPY' });
    await tick(30);
    assert.deepEqual(api.urls.filter(x => x.includes('/v1/symbols')).map(x => new URL(x).pathname + new URL(x).search), ['/v1/symbols']);
    const menu = el.querySelector('[data-g="symbols"]');
    menu.querySelector('button').click();
    assert.deepEqual(rows(menu), ['SPY', 'SPX', 'AAPL']);
    const opt = (s, i, on) => `<div class="fac-opt${on ? ' on active' : ''}" role="option" aria-selected="${on}" tabindex="${on ? 0 : -1}" data-v="${s}" data-i="${i}"><span>${s}</span></div>`;
    assert.equal(menu.querySelector('.fac-sym-panel').innerHTML.replace(/>\s+</g, '><'),
      '<input type="search" class="fac-search" placeholder="Search symbol" aria-label="Search symbol" autocomplete="off" spellcheck="false">'
      + `<div class="fac-list" role="listbox" aria-label="Symbols">${opt('SPY', 0, true)}${opt('SPX', 1, false)}${opt('AAPL', 2, false)}</div>`);
    type(menu, 'es');
    assert.equal(menu.querySelector('.fac-list').innerHTML, '<div class="fac-none">No symbols match</div>');
    assert.equal(el.querySelector('.fac-tabs, [role="tab"], [role="tablist"]'), null);
  });

  it('chartEngineSource: the preview answer is asked and kept apart from the public one', async () => {
    const api = globalThis.fetch = fakeApi();
    const pub = await chartEngineSource('https://apart.test', 'k').symbols();
    const pre = await chartEngineSource('https://apart.test', 'k', { preview: true }).symbols();
    assert.equal(pub.length, 3);
    assert.equal(pre.length, 3 + FUTURES.length);
    assert.deepEqual(api.urls, ['https://apart.test/v1/symbols', 'https://apart.test/v1/symbols?preview=1']);
    assert.equal((await chartEngineSource('https://apart.test', 'k').symbols()).length, 3, 'the public answer is not the preview one');
    assert.equal(api.urls.length, 2);
  });
});

describe('the chart group and the embed', () => {
  it('a chart group (the Layout menu, the default mount): the session switch of its time bar goes for a future', async () => {
    const { el, formats, candles, api } = open({ symbol: 'ZN=F', preview: true, layouts: true });
    await tick(30);
    assert.ok(el.querySelector('.fac-grp'), 'a group');
    assert.ok(off(el, '.fac-grp-foot [data-g="session"]') && off(el, '.fac-grp-top .fac-ind-menu'));
    assert.deepEqual(formats(candles()), [{ type: 'price', precision: 6, minMove: 0.000001 }]);
    assert.equal(api.count('/v1/charts/'), 0);
  });

  it('embed.js: data-preview="true" mounts with preview on; without it the option is not set', async () => {
    const dom = new JSDOM('<!doctype html><head></head><body><div id="a" data-flashalpha-chart data-symbol="es=f" data-preview="true" style="height:300px"></div>'
      + '<div id="b" data-flashalpha-chart data-symbol="SPY"></div></body>', { runScripts: 'outside-only', url: 'https://example.com/' });
    const w = dom.window, got = {};
    const embed = readFileSync(new URL('../embed.js', import.meta.url), 'utf8');
    w.LightweightCharts = { version: () => (embed.match(/var LW_VERSION = '([^']+)'/) || [])[1] };
    w.FlashAlphaChart = { mount: (node, o) => { got[node.id] = o; return {}; } };
    const append = w.document.head.appendChild.bind(w.document.head);
    w.document.head.appendChild = node => { if (node.tagName !== 'SCRIPT') return append(node); setTimeout(() => node.onerror(), 0); return node; };   // no layer bundle
    w.eval(embed);
    await tick(50);
    assert.equal(got.a.preview, true);
    assert.equal(got.a.symbol, 'ES=F');
    assert.ok(!('preview' in got.b));
    w.close();
  });
});
