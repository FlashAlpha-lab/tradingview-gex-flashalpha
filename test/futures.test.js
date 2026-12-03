import { chartTime, fakeLW, host, shown, tick, window } from './helpers.js';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mount } from '../src/index.js';
import { chartEngineSource } from '../src/source.js';
import { TOUR_KEY, resetTourPage, tourTiming } from '../src/components/tour.js';
import { sessionVwap } from '../src/plugins/vwap.js';
import { openInterestPoints } from '../src/plugins/open-interest.js';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// A future (asset_class "future", e.g. ES=F) in the same chart as a stock: its own price decimals, one CME session, no
// options layers, no live lane, a "Futures" tab in the symbol search, an Indicators menu of its own (VWAP, Open interest). A stock
// beside it stays as it was.

/** The futures of the list, in the API's order (not grouped): [symbol, name, price decimals, product group]. */
const FUTURES = [['ZN=F', '10-Year T-Note', 6, 'Rates'], ['ES=F', 'E-mini S&P 500', 2, 'Equity index'], ['NQ=F', 'E-mini Nasdaq-100', 2, 'Equity index'],
  ['GC=F', 'Gold', 2, 'Metals'], ['6E=F', 'Euro FX', 5, 'FX'], ['ZT=F', '2-Year T-Note', 8, 'Rates'], ['CL=F', 'Crude Oil WTI', 2, 'Energy']];
const HOURS = { timezone: 'America/New_York', hours: [['18:00', '17:00']] };
const entry = ([symbol, name, price_decimals, product_group], exposure = []) => Object.assign({ symbol, asset_class: 'future', name,
  price_decimals, product_group, session: HOURS, preview: true }, exposure.includes(symbol) ? { exposure: true } : {});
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
function barsBody(symbol, bars, exposure = []) {
  const f = FUTURES.find(x => x[0] === symbol);
  return Object.assign({ symbol, resolution: '5m', session: f ? 'cme' : 'rth', adjust: 'none', count: bars.length, bars },
    f ? { assetClass: 'future', priceDecimals: f[2], name: f[1], sessionHours: HOURS } : {}, f && exposure.includes(symbol) ? { exposure: true } : {});
}

/** The chart API over fetch: /v1/symbols (the futures only with ?preview=1), /v1/bars (`bars(symbol, resolution)`), /v1/charts. Records every URL. */
function fakeApi({ busy = false, bars = s => nightBars(s), exposure = [], plan = 'growth' } = {}) {
  const urls = [];
  const fn = async url => {
    urls.push(String(url));
    const u = new URL(String(url), 'https://example.com');
    const json = body => ({ status: 200, json: async () => JSON.parse(JSON.stringify(body)) });
    if (u.pathname === '/v1/symbols') return json(u.searchParams.get('preview') === '1' ? STOCKS.concat(FUTURES.map(f => entry(f, exposure))) : STOCKS);
    const symbol = decodeURIComponent(u.pathname.split('/')[3] || '');
    if (u.pathname.startsWith('/v1/bars/')) {
      if (fn.busy) return { status: 503, json: async () => ({ error: 'questdb_unavailable' }) };
      return json(barsBody(symbol, bars(symbol, u.searchParams.get('resolution')), exposure));
    }
    if (u.pathname.startsWith('/v1/charts/')) return json({ plan, layers: {}, exposure: [] });
    return json({ error: 'not_found' });
  };
  fn.urls = urls; fn.busy = busy;
  fn.count = part => urls.filter(x => x.includes(part)).length;
  // The requests a test means: not the one /v1/charts a chart with a key asks at its first load for the key's plan (levels_daily alone).
  fn.asks = part => urls.filter(x => x.includes(part) && !/[?&]layers=levels_daily(&|$)/.test(x)).length;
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
/** The names in the Indicators menu; null when the menu is not shown. */
const indicators = el => (off(el, '.fac-ind-menu') ? null : [...el.querySelectorAll('.fac-ind-list .fac-ind b')].map(x => x.textContent));
const FUTURE_INDICATORS = ['VWAP', 'Open interest'];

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
    assert.equal(api.asks('/v1/charts/'), 0, 'known as a future by its name before the first answer: no charts request');
  });

  it('setSymbol to a future the symbols list does not have: the bars answer says its decimals', async () => {
    const { chart, el, api, candles, formats } = open({ symbol: 'SPY' });   // no preview: /v1/symbols has no future
    await tick(30);
    await chart.setSymbol('ZN=F');
    assert.deepEqual(formats(candles()), [{ type: 'price', precision: 6, minMove: 0.000001 }]);
    assert.match(legend(el), /^ZN=F110\.687500O /);
    assert.equal(api.asks('/v1/charts/ZN'), 0);
    await chart.setSymbol('AAPL');
    assert.deepEqual(formats(candles()).at(-1), { type: 'price', precision: 2, minMove: 0.01 }, 'back to two decimals for a stock');
  });
});

describe('a future', () => {
  it('has no RTH / ETH switch, no options indicators, asks no /v1/charts and opens no live socket; a stock after it has them all', async () => {
    const { chart, el, api } = open({ preview: true, live: true, layers: ['levels', 'maxpain'], session: 'eth' });
    await tick(60);
    assert.ok(off(el, '[data-g="session"]'), 'no session switch');
    assert.deepEqual(indicators(el), FUTURE_INDICATORS, 'the Indicators menu has no options indicator');
    assert.ok(el.querySelector('[data-g="range"] button'), 'the ranges stay');
    assert.equal(api.count('/v1/bars/ES%3DF'), 1);
    assert.equal(api.asks('/v1/charts/'), 0, 'no options layers are asked, though two are picked');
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
    assert.equal(api.asks('/v1/charts/SPY'), 1);
    assert.match(new URL(api.urls.find(x => x.includes('/v1/charts/SPY'))).searchParams.get('layers'), /exposure/);
    assert.equal(MockSocket.all.length, 1, 'and the live lane opens');
    assert.match(legend(el), /post-market/, 'a stock bar at 21:00 ET is labelled');
    el.querySelector('.fac-alerts > button').click();
    el.querySelector('.fac-alerts > button').click();
    assert.ok(el.querySelectorAll('[data-al="target"] option').length > 1, 'level alerts for a stock');

    await chart.setSymbol('NQ=F');
    await tick(60);
    assert.ok(off(el, '[data-g="session"]'));
    assert.deepEqual(indicators(el), FUTURE_INDICATORS);
    assert.equal(api.asks('/v1/charts/NQ'), 0);
    assert.equal(MockSocket.all.at(-1).readyState, 3, 'the stock\'s socket is closed');
  });

  it('turning a layer on for a future asks nothing and draws nothing', async () => {
    const { chart, el, api } = open({ preview: true });
    await tick(30);
    await chart.setLayers(['levels']);
    await tick(30);
    assert.equal(api.asks('/v1/charts/'), 0);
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
    assert.equal(api.asks('/v1/charts/'), 0);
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
    assert.deepEqual(texts.map(t => t.match(/^\d \/ \d/)[0]), ['1 / 5', '2 / 5', '3 / 5', '4 / 5', '5 / 5']);
    assert.match(texts[1], /Indicators has VWAP: the average price of the session, weighted by volume\.Back/, 'the Indicators step: VWAP, nothing to turn on');
    assert.ok(texts.every(t => !/level|GEX|options|plan/i.test(t)), texts.join(' | '));

    el.querySelector('[data-a="guide"]').click();
    const guide = el.querySelector('.fac-guide');
    assert.deepEqual([...guide.querySelectorAll('.fac-tabs button')].map(x => x.textContent), ['Quick start', 'Indicators', 'Toolbar']);
    assert.match(guide.textContent, /Indicators: VWAP, the average price of the session weighted by volume\./);
    assert.doesNotMatch(guide.textContent, /GEX|wall|level/i);
    guide.querySelector('.fac-tabs [data-gd-tab="ind"]').click();
    assert.deepEqual([...guide.querySelectorAll('.fac-gd-card b')].map(x => x.textContent), FUTURE_INDICATORS, 'a card each');
    assert.doesNotMatch(guide.textContent, /GEX|wall|level|options|🔒/i);
    guide.querySelector('[data-gd-tab="bar"]').click();
    assert.match(guide.textContent, /Turn VWAP or Open interest on or off\./);
    assert.doesNotMatch(guide.textContent, /session \(regular|Live \/ Delayed|level|plan/);
    assert.equal(el.querySelector('a.fac-tip-more, a.fac-gd-more'), null, 'no "Learn more" about an options indicator');
    tourTiming.delay = 1500;
  });

  it('a busy API (503) while paging back: drags to the left edge ask nothing for 30 s (then 60 s ...), then ask again', async () => {
    let older = false;                      // true: the API also has the hour before
    const api = fakeApi({ bars: s => nightBars(s).map(b => (older ? Object.assign({}, b, { ts: new Date(Date.parse(b.ts) - 3600e3).toISOString() }) : b)) });
    const { el, LW, candles } = open({ preview: true }, api);
    await tick(30);
    // The left edge only (to 6): the clock moved ahead below would also page in newer bars at the right edge.
    const ts = LW.charts[0].ts, drag = async () => { ts.logical = { from: 3, to: 6 }; ts.rangeSubs.forEach(fn => fn(ts.logical)); await tick(30); };
    el.querySelector('.fac-canvas').dispatchEvent(new window.Event('pointerdown'));
    api.busy = true;
    await drag();
    assert.equal(api.count('/v1/bars/'), 2, 'one older window asked, answered 503');
    assert.equal(candles().data.length, 12, 'the bars drawn stay');
    await drag(); await drag();
    assert.equal(api.count('/v1/bars/'), 2, 'no loop: nothing asked during the pause');
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 31e3;
      await drag();
      assert.equal(api.count('/v1/bars/'), 3, 'asked again after 30 s: busy again');
      Date.now = () => realNow() + 31e3 + 45e3;
      await drag();
      assert.equal(api.count('/v1/bars/'), 3, 'the second pause is 60 s');
      api.busy = false; older = true;
      Date.now = () => realNow() + 31e3 + 61e3;
      await drag();
      assert.equal(api.count('/v1/bars/'), 4, 'asked again after 60 s');
      assert.equal(candles().data.length, 24, 'and the older bars are added');
    } finally { Date.now = realNow; }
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

describe('GEX layers for a future the chart engine samples (its /v1/symbols entry says exposure: true)', () => {
  const gexApi = plan => fakeApi({ exposure: ['ES=F'], plan });
  const locks = el => [...el.querySelectorAll('.fac-ind-list .fac-lock')].map(a => a.textContent.replace(/\s+/g, ' ').trim());

  it('its Indicators menu has GEX Levels before VWAP and Open interest; picked, they are asked from /v1/charts; no session switch, no live lane', async () => {
    const { chart, el, api } = open({ preview: true, live: true, layers: ['levels', 'maxpain'] }, gexApi('growth'));
    await tick(60);
    assert.deepEqual(indicators(el), ['GEX Levels', ...FUTURE_INDICATORS]);
    assert.equal(api.asks('/v1/charts/ES%3DF'), 1, 'the picked GEX layers are asked');
    assert.match(new URL(api.urls.find(x => x.includes('/v1/charts/ES'))).searchParams.get('layers'), /exposure/);
    assert.ok(off(el, '[data-g="session"]'), 'still one CME session');
    assert.equal(MockSocket.all.length, 0, 'no live lane: the engine pushes no futures levels');
    assert.deepEqual(locks(el), [], 'Growth: nothing locked');

    await chart.setSymbol('NQ=F');                 // in the list without exposure: as before
    await tick(60);
    assert.deepEqual(indicators(el), FUTURE_INDICATORS);
    assert.equal(api.asks('/v1/charts/NQ'), 0);
    assert.deepEqual(chart.layers, ['levels', 'maxpain'], 'the picks are kept');
  });

  it('a chart without the futures in its symbols list (no preview) learns exposure from the bars answer and loads the picked layers', async () => {
    const { chart, el, api } = open({ layers: ['levels'] }, gexApi('growth'));       // no preview: /v1/symbols lists stocks only
    await tick(80);
    assert.deepEqual(indicators(el), ['GEX Levels', ...FUTURE_INDICATORS]);
    assert.equal(api.asks('/v1/charts/ES%3DF'), 1, 'the picked layer is asked once the bars answer says exposure');
    await chart.setSymbol('NQ=F');
    await tick(60);
    assert.deepEqual(indicators(el), FUTURE_INDICATORS, 'NQ=F: its bars answer has no exposure');
    assert.equal(api.asks('/v1/charts/NQ'), 0);
  });

  it('a key with nothing picked: one /v1/charts at the first load, for its plan, so the account and the locks are the plan\'s from the start', async () => {
    const { chart, el, api } = open({ preview: true }, gexApi('free'));
    await tick(60);
    const asked = api.urls.filter(x => x.includes('/v1/charts/'));
    assert.equal(asked.length, 1, 'the plan is asked once');
    assert.equal(new URL(asked[0]).searchParams.get('layers'), 'levels_daily', 'with the smallest layer');
    assert.equal(chart.plan, 'free');
    assert.equal(el.querySelector('.fac-account').textContent, 'Free', 'the plan\'s name, not "Sign up"');
    assert.ok(locks(el).length > 0 && locks(el).every(t => /Growth$/.test(t)), 'locked before any layer is turned on: ' + locks(el).join(' | '));
    await chart.setSymbol('NQ=F');
    await chart.setSymbol('ES=F');
    await tick(60);
    assert.equal(api.count('/v1/charts/'), 1, 'known: not asked again');
    // without a key: nothing to ask, "Sign up" and every paid layer locked as before
    const b = open({ preview: true, apiKey: null }, gexApi('free'));
    await tick(60);
    assert.equal(b.api.count('/v1/charts/'), 0);
    assert.equal(b.el.querySelector('.fac-account').textContent, 'Sign up');
  });

  it('below Growth its GEX layers are locked with "Growth", as futures data is in the API; a stock on the same plan keeps them open', async () => {
    const { chart, el, api } = open({ preview: true, layers: ['levels'] }, gexApi('basic'));
    await tick(60);
    assert.ok(locks(el).length > 0 && locks(el).every(t => /Growth$/.test(t)), locks(el).join(' | '));
    const asked = api.asks('/v1/charts/ES%3DF');
    await chart.reload();
    await tick(30);
    assert.equal(api.asks('/v1/charts/ES%3DF'), asked, 'locked: not asked again');

    await chart.setSymbol('SPY');
    await tick(60);
    assert.deepEqual(locks(el), [], 'Basic opens GEX Levels on a stock');
  });
});

describe('VWAP for a future', () => {
  /**
   * 5m bars of two CME trade dates: three of the 12th (15:00 ET on, its session cut), then four of the 13th from its open
   * (18:00 ET on the 12th), one of them without a trade. [minutes after 20:00 UTC, trade date, vwap, volume].
   */
  const ROWS = [[0, '2026-11-12', 100, 10], [5, '2026-11-12', 102, 30], [10, '2026-11-12', 104, 20],
    [180, '2026-11-13', 110, 10], [185, '2026-11-13', 120, 30], [190, '2026-11-13', null, 0], [195, '2026-11-13', 100, 10]];
  const tsOf = min => new Date(Date.parse('2026-11-12T20:00:00Z') + min * 60e3).toISOString();
  const vwapBars = (rows = ROWS) => rows.map(([min, tradeDate, vwap, volume]) => ({ ts: tsOf(min), closed: true, open: 5000, high: 5001,
    low: 4999, close: 5000.5, volume, vwap, source: 'trades', contract: 'ESZ6', tradeDate }));
  const times = ROWS.map(r => chartTime(tsOf(r[0])));
  /** The session VWAP at each bar: the 12th anchored at its first loaded bar, the 13th at its own first bar. */
  const WHOLE = [100, 101.5, 6140 / 60, 110, 117.5, 117.5, 114];
  const SECOND = [undefined, undefined, undefined, 110, 117.5, 117.5, 114];
  const VWAP = 'session_vwap';
  const line = series => series().find(s => s.opts.title === 'VWAP');
  const values = s => s.data.map(p => p.value);
  const box = el => el.querySelector(`.fac-ind-list input[data-layer="${VWAP}"]`);
  const lvRow = el => [...el.querySelectorAll('.fac-legend .lv')].map(shown);
  const futureApi = (bars = vwapBars) => fakeApi({ bars: s => (FUTURES.some(f => f[0] === s) ? bars() : nightBars(s)) });

  it('sessionVwap: sum of vwap x volume over volume, anchored at each trade date; the first loaded date has no line', () => {
    const bars = vwapBars().map((b, i) => Object.assign(b, { time: times[i] }));
    assert.deepEqual(sessionVwap(bars), SECOND.map((value, i) => (value == null ? { time: times[i] } : { time: times[i], value })));
    assert.deepEqual(sessionVwap(bars, true).map(p => p.value), WHOLE, 'the bars start at the start of a trade date: that date too');
    // the line is not joined across the start of a trade date: the last point before it is transparent (as cutGaps does)
    assert.deepEqual(sessionVwap(bars, true).map(p => p.color), [undefined, undefined, 'transparent', undefined, undefined, undefined, undefined]);
    // a new front contract inside a trade date (a roll) starts the VWAP again: two contracts are never averaged together
    const roll = [['a', 'ESZ6', 100, 1], ['b', 'ESZ6', 100, 1], ['b', 'ESZ6', 102, 1], ['b', 'ESH7', 160, 1], ['b', 'ESH7', 162, 1], ['c', 'ESH7', 170, 1]]
      .map(([tradeDate, contract, vwap, volume], i) => ({ time: i, tradeDate, contract, vwap, volume }));
    assert.deepEqual(sessionVwap(roll), [{ time: 0 }, { time: 1, value: 100 }, { time: 2, value: 101, color: 'transparent' }, { time: 3, value: 160 },
      { time: 4, value: 161, color: 'transparent' }, { time: 5, value: 170 }]);
    // a date that starts without a trade: the cut waits for its first value, and the last value of all keeps its colour
    assert.deepEqual(sessionVwap([{ time: 1, tradeDate: 'a', vwap: 5, volume: 1 }, { time: 2, tradeDate: 'b', vwap: 7, volume: 0 }], true), [{ time: 1, value: 5 }, { time: 2 }]);
    // a bar adds nothing without a volume or without a vwap; before the first trade of a date there is no value
    const odd = [{ time: 1, tradeDate: 'a', vwap: 5, volume: 1 }, { time: 2, tradeDate: 'b', vwap: 7, volume: null }, { time: 3, tradeDate: 'b', vwap: 10, volume: 2 },
      { time: 4, tradeDate: 'b', vwap: null, volume: 9 }, { time: 5, tradeDate: 'b', vwap: 20, volume: 0 }, { time: 6, tradeDate: 'b', vwap: 40, volume: 2 }];
    assert.deepEqual(sessionVwap(odd).map(p => p.value), [undefined, undefined, 10, 10, 10, 25]);
    assert.deepEqual(sessionVwap([{ time: 1, vwap: 5, volume: 1 }, { time: 2, vwap: 5, volume: 1 }], true), [{ time: 1 }, { time: 2 }], 'bars without a trade date: no line');
    assert.deepEqual(sessionVwap([]), []);
  });

  it('the Indicators menu of a future has VWAP, off by default and without a lock; turned on it draws one line and asks no /v1/charts', async () => {
    const { chart, el, api, LW, series } = open({ preview: true, apiKey: null, layers: ['levels', 'maxpain'] }, futureApi());   // no key: every paid layer locked
    await tick(30);
    assert.deepEqual(indicators(el), FUTURE_INDICATORS);
    const menu = el.querySelector('.fac-ind-list');
    assert.equal(menu.querySelectorAll('.fac-ind').length, 2);
    assert.equal(menu.querySelector('.fac-lock, .plan, [data-group]'), null, 'no lock, no plan label');
    assert.equal(box(el).checked, false, 'off by default');
    assert.equal(line(series), undefined, 'no series before it is first drawn');
    assert.deepEqual(lvRow(el), []);

    box(el).click();
    await tick(30);
    assert.equal(box(el).checked, true);
    assert.deepEqual(chart.layers, ['levels', 'maxpain', VWAP], 'beside the picks kept for the next stock');
    const s = line(series);
    assert.equal(s.type, 'Line');
    assert.equal(s.pane, 0);
    assert.ok(!s.opts.priceScaleId && !s.opts.priceFormat, 'on the price scale of the candles');
    // the window was asked in sessions (5D), so the bars start at the start of a trade date: that date has its line too
    assert.match(api.urls.find(x => x.includes('/v1/bars/')), /sessions=5/);
    assert.deepEqual(s.data.map(p => p.time), times);
    assert.deepEqual(values(s), WHOLE);
    assert.deepEqual(s.data.map(p => p.color), [undefined, undefined, 'transparent', undefined, undefined, undefined, undefined], 'no segment from the 12th to the 13th');
    const style = s.options();
    assert.equal(style.autoscaleInfoProvider(() => 'own'), 'own', 'the price scale fits the line with the candles (a level is left out of it)');
    assert.deepEqual(Object.keys(chart.styles), ['sessionVwap', 'openInterest'], 'chart.styles: the plots of a future');
    assert.deepEqual([style.color, style.lineWidth, style.lastValueVisible, style.priceLineVisible, style.visible], ['#f97316', 2, true, false, true]);
    assert.deepEqual(lvRow(el), ['VWAP114.00'], 'the legend line: the latest value');
    LW.charts[0].crosshair.forEach(fn => fn({ time: times[1], point: { x: 0, y: 0 } }));
    assert.deepEqual(lvRow(el), ['VWAP101.50'], 'it follows the crosshair');
    assert.equal(api.asks('/v1/charts/'), 0);
    assert.equal(el.querySelector('.fac-upsell').hidden, true);
    assert.equal(el.querySelector('.fac-lg-gated, .fac-lg-up'), null, 'no upsell');

    box(el).click();
    await tick(30);
    assert.deepEqual(s.data, [], 'turned off: no line');
    assert.deepEqual(lvRow(el), []);
    assert.equal(api.count('/v1/bars/'), 1, 'and no request for either');
  });

  it('a window that starts at a time: no line for the first trade date; older bars paged in complete it', async () => {
    let older = false;
    const { el, LW, series, api } = open({ preview: true, days: 31, layers: [VWAP] }, futureApi(() => vwapBars(older ? ROWS : ROWS.slice(3))));
    await tick(30);
    assert.doesNotMatch(api.urls.find(x => x.includes('/v1/bars/')), /sessions=/);
    const s = line(series);
    assert.deepEqual(values(s), [undefined, undefined, undefined, undefined], 'one trade date loaded, from a time: no line');
    assert.deepEqual(lvRow(el), ['VWAP'], 'the legend line has no value');
    const ts = LW.charts[0].ts;
    el.querySelector('.fac-canvas').dispatchEvent(new window.Event('pointerdown'));
    older = true;
    ts.logical = { from: 1, to: 3 }; ts.rangeSubs.forEach(fn => fn(ts.logical));
    await tick(30);
    assert.deepEqual(s.data.map(p => p.time), times);
    assert.deepEqual(values(s), SECOND, 'the 13th is now the second date: its line from its first bar; the 12th is the cut one');
    assert.deepEqual(lvRow(el), ['VWAP114.00']);
  });

  it('a window in sessions, then older bars paged in: the date that was first keeps its line, the new first date has none', async () => {
    let older = false;
    const { el, LW, series } = open({ preview: true, layers: [VWAP] }, futureApi(() => vwapBars(older ? ROWS : ROWS.slice(3))));
    await tick(30);
    const s = line(series);
    assert.deepEqual(values(s), [110, 117.5, 117.5, 114]);
    el.querySelector('.fac-canvas').dispatchEvent(new window.Event('pointerdown'));
    older = true;
    const ts = LW.charts[0].ts;
    ts.logical = { from: 1, to: 3 }; ts.rangeSubs.forEach(fn => fn(ts.logical));
    await tick(30);
    assert.deepEqual(values(s), SECOND);
  });

  it('1 minute to 1 hour only: on 1d no line and a note, back on 5m the line is back; a refresh follows the new bars', async () => {
    let rows = ROWS;
    const { chart, el, series, api } = open({ preview: true, layers: [VWAP] }, futureApi(() => vwapBars(rows)));
    await tick(30);
    const s = line(series);
    assert.deepEqual(values(s), WHOLE);
    await chart.setResolution('1d');
    assert.deepEqual(s.data, []);
    assert.match(legend(el), /VWAP: pick 1m to 1h$/);
    assert.equal(box(el).checked, true, 'still on in the menu');
    await chart.setResolution('5m');
    assert.deepEqual(values(s), WHOLE);
    assert.doesNotMatch(legend(el), /pick 1m/);
    // a newer bar comes with the refresh
    rows = ROWS.concat([[200, '2026-11-13', 150, 50]]);
    await chart.reload();
    assert.deepEqual(values(s), WHOLE.concat((5700 + 7500) / 100));
    assert.equal(api.asks('/v1/charts/'), 0);
  });

  it('takes the price format of the symbol', async () => {
    const { chart, el, series, formats } = open({ symbol: 'ZN=F', preview: true, layers: [VWAP] }, futureApi());
    await tick(30);
    const s = line(series);
    assert.deepEqual(formats(s), [{ type: 'price', precision: 6, minMove: 0.000001 }]);
    assert.deepEqual(lvRow(el), ['VWAP114.000000'], 'the legend value with the symbol\'s decimals');
    await chart.setSymbol('ES=F');
    assert.deepEqual(formats(s).at(-1), { type: 'price', precision: 2, minMove: 0.01 });
    assert.deepEqual(lvRow(el), ['VWAP114.00']);
  });

  it('is saved and restored with the other layers', async () => {
    const storageKey = 'futures-vwap:' + Math.random();
    window.localStorage.setItem(storageKey, JSON.stringify(['levels']));
    const a = open({ preview: true, storage: true, storageKey, guide: false }, futureApi());
    await tick(30);
    box(a.el).click();
    await tick(30);
    assert.deepEqual(JSON.parse(window.localStorage.getItem(storageKey)), ['levels', VWAP]);
    a.chart.destroy();
    const b = open({ preview: true, storage: true, storageKey, guide: false }, futureApi());
    await tick(30);
    assert.deepEqual(b.chart.layers, ['levels', VWAP]);
    assert.equal(box(b.el).checked, true);
    assert.deepEqual(values(line(b.series)), WHOLE);
    window.localStorage.removeItem(storageKey);
  });

  it('future -> stock -> future: the stock sees no VWAP, the future has it back', async () => {
    const { chart, el, api, series } = open({ preview: true, layers: ['levels', 'maxpain', VWAP] }, futureApi());
    await tick(30);
    const s = line(series);
    assert.deepEqual(values(s), WHOLE);
    await chart.setSymbol('SPY');
    await tick(30);
    assert.deepEqual(s.data, [], 'no line on the stock');
    assert.deepEqual(indicators(el), ['GEX Levels']);
    assert.equal(box(el), null, 'no VWAP in the menu of a stock');
    assert.doesNotMatch(el.querySelector('.fac-legend').textContent, /VWAP/);
    assert.doesNotMatch(api.urls.find(x => x.includes('/v1/charts/SPY')), /vwap/i, 'nothing of it in the stock\'s request');
    assert.equal(el.querySelector('.fac-ind [data-layer="levels"]').checked, true, 'the stock\'s layers are as picked');
    assert.deepEqual(chart.layers, ['levels', 'maxpain', VWAP]);
    await chart.setSymbol('ES=F');
    await tick(30);
    assert.deepEqual(values(s), WHOLE);
    assert.equal(box(el).checked, true);
    assert.equal(api.asks('/v1/charts/ES'), 0);
  });

  it('a stock: no VWAP entry, no VWAP series, the Indicators menu markup is what it was', async () => {
    const { chart, el, series } = open({ symbol: 'SPY', preview: true, guide: false, layers: ['levels'] }, futureApi());
    await tick(30);
    assert.equal(line(series), undefined);
    assert.doesNotMatch(el.querySelector('.fac-ind-menu').innerHTML, /vwap/i);
    assert.ok(chart.styles.callWall && !('sessionVwap' in chart.styles), 'chart.styles: the plots of a stock, no VWAP');
    const html = el.querySelector('.fac-ind-list').innerHTML.replace(/>\s+</g, '><').replace(/<svg.*?<\/svg>/g, '');
    const row = (k, l, on) => `<div class="fac-ind-row"><label><input type="checkbox" data-layer="${k}"${on ? ' checked=""' : ''}> ${l}</label>`
      + `<button type="button" class="fac-icon" data-settings="${k}" title="Options" aria-label="${l} options"></button></div>`;
    assert.equal(html, '<div class="fac-ind" data-ind="ind0"><div class="fac-ind-head"><label><input type="checkbox" data-group=""><b>GEX Levels</b></label></div>'
      + `<div class="fac-ind-layers">${row('levels', 'Walls &amp; gamma flip', true)}${row('maxpain', 'Max pain', false)}</div></div>`);
    assert.equal(el.querySelectorAll('.fac-ind-list .fac-ind').length, 1);
    await chart.setLayers(['levels', VWAP]);
    assert.equal(line(series), undefined, 'picked by a method on a stock: still nothing drawn');
    assert.deepEqual(indicators(el), ['GEX Levels']);
  });
});

describe('Open interest for a future', () => {
  /** Daily bars of five CME trade dates: [trade date, open interest]. No row for the 10th; the 13th runs (none yet). */
  const DAYS = [['2026-11-09', 2100000], ['2026-11-10', null], ['2026-11-11', 2150000], ['2026-11-12', 1200000], ['2026-11-13', null]];
  const dayBars = (rows = DAYS) => rows.map(([d, oi]) => Object.assign({ ts: d + 'T00:00:00Z', closed: true, open: 5000, high: 5001, low: 4999,
    close: 5000.5, volume: 10, source: 'trades', contract: 'ESZ6', tradeDate: d, closeKind: 'last' }, oi == null ? {} : { openInterest: oi }));
  const times = DAYS.map(([d]) => Date.parse(d) / 1000);
  const OI = 'open_interest', VWAP = 'session_vwap';
  /** The API of a future: daily bars on 1d and up (from `days`), the 5m night bars below it. */
  const oiApi = (days = dayBars) => fakeApi({ bars: (s, res) => (FUTURES.some(f => f[0] === s) && !/[mh]$/.test(res) ? days() : nightBars(s)) });
  const box = (el, k = OI) => el.querySelector(`.fac-ind-list input[data-layer="${k}"]`);
  const hint = (el, k = OI) => { const x = box(el, k).closest('label').querySelector('.fac-ind-hint'); return x ? x.textContent : null; };
  /** The series of the pane under the price (one that was not removed), the number of panes, the legend line of pane 1. */
  const line = series => series().find(s => s.pane > 0 && !s.removedFrom);
  const panes = LW => LW.charts[0].panes().length;
  const paneLegend = el => [...el.querySelectorAll('.fac-pane-lgs .fac-pane-lg[data-pane="1"]')].map(shown);
  const cross = (LW, time) => LW.charts[0].crosshair.forEach(fn => fn({ time, point: { x: 0, y: 0 } }));
  const POINTS = [{ time: times[0], value: 2100000, color: 'transparent' }, { time: times[1] }, { time: times[2], value: 2150000 },
    { time: times[3], value: 1200000 }, { time: times[4] }];

  it('openInterestPoints: the open interest of each bar; a bar without one is a gap, never zero', () => {
    assert.deepEqual(openInterestPoints([{ time: 1, openInterest: 5 }, { time: 2 }, { time: 3, openInterest: null }, { time: 4, openInterest: 0 }]),
      [{ time: 1, value: 5 }, { time: 2 }, { time: 3 }, { time: 4, value: 0 }]);
  });

  it('the Indicators menu of a future is exactly VWAP and Open interest; on 5m Open interest is off, disabled and says "daily only"', async () => {
    const { el, LW, series, api } = open({ preview: true, apiKey: null }, oiApi());
    await tick(30);
    assert.deepEqual(indicators(el), ['VWAP', 'Open interest']);
    const menu = el.querySelector('.fac-ind-list');
    assert.equal(menu.querySelector('.fac-lock, .plan, [data-group]'), null, 'no lock, no plan label');
    assert.deepEqual([box(el).checked, box(el).disabled, hint(el)], [false, true, 'daily only'], 'off by default; 5m: daily only');
    assert.deepEqual([box(el, VWAP).disabled, hint(el, VWAP)], [false, null], 'VWAP draws on 5m');
    assert.equal(panes(LW), 1, 'no pane');
    assert.equal(line(series), undefined, 'no series before it is first drawn');
    assert.equal(api.asks('/v1/charts/'), 0);
    assert.equal(el.querySelector('.fac-upsell').hidden, true);
  });

  it('on 1d it draws a pane under the price with the values and the gaps, its own number format and a legend that follows the crosshair', async () => {
    const { chart, el, LW, series, api, formats, candles } = open({ symbol: 'ZN=F', preview: true, resolution: '1d' }, oiApi());
    await tick(30);
    assert.deepEqual([box(el).checked, box(el).disabled, hint(el)], [false, false, null], '1d: the entry can be ticked');
    assert.deepEqual([box(el, VWAP).disabled, hint(el, VWAP)], [true, 'intraday only'], 'the same rule for VWAP');
    assert.equal(panes(LW), 1);
    box(el).click();
    await tick(30);
    assert.deepEqual(chart.layers, [OI]);
    assert.equal(panes(LW), 2, 'a pane under the price pane');
    const s = line(series);
    assert.deepEqual([s.type, s.pane], ['Line', 1]);
    assert.deepEqual(s.data, POINTS, 'a day without a value is a gap (the point before it cut), never zero');
    // not the symbol's price format (ZN=F: 6 decimals): whole contracts, short on the scale
    assert.deepEqual(formats(candles()), [{ type: 'price', precision: 6, minMove: 0.000001 }]);
    assert.deepEqual(formats(s), [], 'no price format of the symbol on the series of the pane');
    assert.deepEqual([s.opts.priceFormat.type, s.opts.priceFormat.minMove], ['custom', 1]);
    assert.deepEqual([1200000, 2082572, 2083400, 15300, 812].map(s.opts.priceFormat.formatter), ['1.200M', '2.083M', '2.083M', '15.3K', '812']);
    assert.notEqual(s.opts.priceFormat.formatter(2082572), s.opts.priceFormat.formatter(2089000), 'ticks 6,000 contracts apart read differently');
    const style = s.options();
    assert.deepEqual([style.color, style.lineWidth, style.visible, style.priceLineVisible, style.lastValueVisible], ['#38bdf8', 2, true, false, true]);
    assert.deepEqual(Object.keys(chart.styles), ['sessionVwap', 'openInterest']);
    // the legend line of the pane: the last published value at the running date, then the bar under the crosshair
    assert.deepEqual(paneLegend(el), ['Open interest1,200,000']);
    assert.doesNotMatch(legend(el), /Open interest/, 'not in the legend of the price pane');
    cross(LW, times[2]);
    assert.deepEqual(paneLegend(el), ['Open interest2,150,000']);
    cross(LW, times[1]);
    assert.deepEqual(paneLegend(el), ['Open interest'], 'a day without a value: none');
    assert.equal(api.asks('/v1/charts/'), 0, 'no request for it');

    box(el).click();
    await tick(30);
    assert.ok(s.removedFrom, 'turned off: the series is removed');
    assert.equal(panes(LW), 1, 'and its pane with it');
    assert.deepEqual(paneLegend(el), []);
  });

  it('on 5m the pane is removed and the entry disabled, its pick kept; back on 1d the pane is back; 1w draws it too', async () => {
    const { chart, el, LW, series } = open({ preview: true, resolution: '1d', layers: [OI, VWAP] }, oiApi());
    await tick(30);
    const first = line(series);
    assert.deepEqual(first.data, POINTS);
    await chart.setResolution('5m');
    assert.ok(first.removedFrom);
    assert.equal(panes(LW), 1);
    assert.deepEqual([box(el).checked, box(el).disabled, hint(el)], [true, true, 'daily only'], 'still picked');
    assert.deepEqual([box(el, VWAP).checked, box(el, VWAP).disabled, hint(el, VWAP)], [true, false, null]);
    assert.deepEqual(paneLegend(el), []);
    assert.deepEqual(chart.layers, [OI, VWAP]);
    await chart.setResolution('1d');
    assert.equal(panes(LW), 2);
    assert.deepEqual(line(series).data, POINTS);
    assert.deepEqual([box(el).checked, box(el).disabled], [true, false]);
    await chart.setResolution('1w');
    assert.equal(panes(LW), 2, 'a week has the value of its last day that has one');
    assert.equal(box(el).disabled, false);
  });

  it('an answer without openInterest (an older engine, a root without data): an empty pane that says "no data", no error', async () => {
    const errors = [], was = console.error;
    console.error = (...a) => errors.push(a);
    try {
      const { el, LW, series } = open({ preview: true, resolution: '1d', layers: [OI] }, oiApi(() => dayBars(DAYS.map(([d]) => [d, null]))));
      await tick(30);
      assert.equal(panes(LW), 2);
      assert.deepEqual(line(series).data, times.map(time => ({ time })));
      assert.deepEqual(paneLegend(el), ['Open interestno data']);
      cross(LW, times[2]);
      assert.deepEqual(paneLegend(el), ['Open interestno data']);
    } finally { console.error = was; }
    assert.deepEqual(errors, []);
  });

  it('is saved and restored with the other layers', async () => {
    const storageKey = 'futures-oi:' + Math.random();
    window.localStorage.setItem(storageKey, JSON.stringify(['levels']));
    const a = open({ preview: true, resolution: '1d', storage: true, storageKey, guide: false }, oiApi());
    await tick(30);
    box(a.el).click();
    await tick(30);
    assert.deepEqual(JSON.parse(window.localStorage.getItem(storageKey)), ['levels', OI]);
    a.chart.destroy();
    const b = open({ preview: true, resolution: '1d', storage: true, storageKey, guide: false }, oiApi());
    await tick(30);
    assert.deepEqual(b.chart.layers, ['levels', OI]);
    assert.equal(box(b.el).checked, true);
    assert.deepEqual(line(b.series).data, POINTS);
    window.localStorage.removeItem(storageKey);
  });

  it('future -> stock -> future: the pane goes with the future and comes back with it', async () => {
    const { chart, el, LW, series, api } = open({ preview: true, resolution: '1d', layers: ['levels', OI] }, oiApi());
    await tick(30);
    assert.equal(panes(LW), 2);
    await chart.setSymbol('SPY');
    await tick(30);
    assert.equal(panes(LW), 1, 'no pane on the stock');
    assert.equal(line(series), undefined);
    assert.deepEqual(indicators(el), ['GEX Levels']);
    assert.equal(box(el), null, 'no Open interest in the menu of a stock');
    assert.doesNotMatch(el.querySelector('.fac-legend').textContent + el.querySelector('.fac-pane-lgs').textContent, /Open interest/);
    assert.doesNotMatch(api.urls.find(x => x.includes('/v1/charts/SPY')), /open_interest/i, 'nothing of it in the request of the stock');
    assert.deepEqual(chart.layers, ['levels', OI]);
    await chart.setSymbol('ES=F');
    await tick(30);
    assert.equal(panes(LW), 2);
    assert.deepEqual(line(series).data, POINTS);
    assert.equal(box(el).checked, true);
    assert.equal(api.asks('/v1/charts/ES'), 0);
  });

  it('a stock: no Open interest entry, no pane, no disabled entry or hint on any resolution; the menu markup is what it was', async () => {
    const { chart, el, LW, series } = open({ symbol: 'SPY', preview: true, guide: false, layers: ['levels', OI] }, oiApi());
    await tick(30);
    const html = () => el.querySelector('.fac-ind-list').innerHTML.replace(/>\s+</g, '><').replace(/<svg.*?<\/svg>/g, '');
    const row = (k, l, on) => `<div class="fac-ind-row"><label><input type="checkbox" data-layer="${k}"${on ? ' checked=""' : ''}> ${l}</label>`
      + `<button type="button" class="fac-icon" data-settings="${k}" title="Options" aria-label="${l} options"></button></div>`;
    const MENU = '<div class="fac-ind" data-ind="ind0"><div class="fac-ind-head"><label><input type="checkbox" data-group=""><b>GEX Levels</b></label></div>'
      + `<div class="fac-ind-layers">${row('levels', 'Walls &amp; gamma flip', true)}${row('maxpain', 'Max pain', false)}</div></div>`;
    for (const res of ['5m', '1d']) {
      await chart.setResolution(res);
      assert.equal(html(), MENU, res);
      assert.equal(panes(LW), 1, res);
      assert.equal(line(series), undefined, res);
      assert.doesNotMatch(el.querySelector('.fac-ind-menu').innerHTML, /open.interest|fac-ind-unfit|fac-ind-hint|disabled/i, res);
    }
    assert.ok(chart.styles.callWall && !('openInterest' in chart.styles));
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
    assert.equal(api.asks('/v1/charts/SPY'), 1);
    menu.querySelector('button').click();
    tabOf(menu, 'futures').click();
    menu.querySelector('.fac-opt[data-v="ES=F"]').click();
    await tick(30);
    assert.equal(chart.symbol, 'ES=F');
    assert.equal(api.count('/v1/bars/ES%3DF'), 1);
    assert.ok(!menu.classList.contains('open'));
    assert.ok(off(el, '[data-g="session"]'), 'a future: no session switch');
    assert.deepEqual(indicators(el), FUTURE_INDICATORS, 'and no options indicator');
    menu.querySelector('button').click();
    assert.deepEqual(tabs(menu), ['Stocks', 'Futures*']);
    tabOf(menu, 'stocks').click();
    menu.querySelector('.fac-opt[data-v="AAPL"]').click();
    await tick(30);
    assert.equal(chart.symbol, 'AAPL');
    assert.ok(!off(el, '[data-g="session"]') && !off(el, '.fac-ind-menu'), 'the stock controls are back');
    assert.equal(api.asks('/v1/charts/AAPL'), 1);
    assert.equal(api.asks('/v1/charts/ES'), 0);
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
    assert.ok(off(el, '.fac-grp-foot [data-g="session"]') && !off(el, '.fac-grp-top .fac-ind-menu'));
    assert.deepEqual(indicators(el), FUTURE_INDICATORS);
    assert.deepEqual(formats(candles()), [{ type: 'price', precision: 6, minMove: 0.000001 }]);
    assert.equal(api.asks('/v1/charts/'), 0);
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
