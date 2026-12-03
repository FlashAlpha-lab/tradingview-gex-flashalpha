import { fakeLW, host, tick, window } from './helpers.js';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mount, registerLayers } from '../src/index.js';
import { TOUR_KEY, resetTourPage, tourTiming } from '../src/components/tour.js';

// A future whose options the chart engine samples (exposure: true) next to one it does not, with plugins registered as a
// page would: their own process (node --test runs each file apart), so no other test sees them.

/** Every plugin context the charts below were given. */
const contexts = [];
// A plugin with a toolbar control (like the scope / basis selects of the GEX layers) whose layer also draws on such a future.
registerLayers({
  indicator: 'Test GEX', layers: [['tgex', 'Test GEX']], onFutures: ['tgex'], plans: { tgex: 'basic' },
  attach(ctx) {
    contexts.push(ctx);
    const el = window.document.createElement('select');
    el.className = 'tgex-control';
    ctx.addControl(el, 'toolbar');
    return {};
  },
  apiLayers: ctx => (ctx.on('tgex') && ctx.intraday() ? ['exposure'] : []),
});
// A plugin that joins GEX Levels without onFutures: its layer has no data for a future.
registerLayers({ indicator: 'GEX Levels', layers: [['joined', 'Joined']], attach: () => ({}), apiLayers: ctx => (ctx.on('joined') ? ['events'] : []) });

const HOURS = { timezone: 'America/New_York', hours: [['18:00', '17:00']] };
const SYMBOLS = [{ symbol: 'SPY', asset_class: 'stock' },
  { symbol: 'ES=F', asset_class: 'future', name: 'E-mini S&P 500', price_decimals: 2, product_group: 'Equity index', session: HOURS, exposure: true },
  { symbol: 'NQ=F', asset_class: 'future', name: 'E-mini Nasdaq-100', price_decimals: 2, product_group: 'Equity index', session: HOURS }];

function bars(n = 12) {
  return Array.from({ length: n }, (_, i) => ({ ts: new Date(Date.parse('2026-11-13T15:00:00Z') + i * 300e3).toISOString(), closed: true,
    open: 5000 + i, high: 5002 + i, low: 4999 + i, close: 5001 + i, volume: 100 + i, source: 'trades', contract: 'X', tradeDate: '2026-11-13' }));
}

function fakeApi(plan = 'growth') {
  const urls = [];
  const fn = async url => {
    urls.push(String(url));
    const u = new URL(String(url), 'https://example.com');
    const json = body => ({ status: 200, json: async () => JSON.parse(JSON.stringify(body)) });
    if (u.pathname === '/v1/symbols') return json(SYMBOLS);
    if (u.pathname.startsWith('/v1/bars/')) return json({ symbol: decodeURIComponent(u.pathname.split('/')[3]), resolution: '5m', count: 12, bars: bars() });
    if (u.pathname.startsWith('/v1/charts/')) return json({ plan, layers: {}, exposure: [] });
    return json({ error: 'not_found' });
  };
  fn.urls = urls;
  fn.count = part => urls.filter(x => x.includes(part)).length;
  // The requests a test means: not the one /v1/charts a chart with a key asks at its first load for the key's plan (levels_daily alone).
  fn.asks = part => urls.filter(x => x.includes(part) && !/[?&]layers=levels_daily(&|$)/.test(x)).length;
  return fn;
}

let n = 0;
const opened = [];
const savedFetch = globalThis.fetch;
afterEach(() => { for (const c of opened.splice(0)) c.destroy(); globalThis.fetch = savedFetch; });

function open(opts = {}, api = fakeApi()) {
  globalThis.fetch = api;
  const el = host();
  const chart = mount(el, Object.assign({ symbol: 'ES=F', refresh: 0, lightweightCharts: fakeLW(), storage: false, layouts: false,
    baseUrl: `https://gex${++n}.test`, apiKey: 'k1' }, opts));
  opened.push(chart);
  return { chart, el, api, ctx: contexts[contexts.length - 1] };
}
const indicators = el => [...el.querySelectorAll('.fac-ind-list .fac-ind b')].map(x => x.textContent);
const hidden = el => !el || !!el.closest('.fac-off, [hidden]');
const targets = el => {
  el.querySelector('.fac-alerts > button').click();
  const list = [...el.querySelectorAll('[data-al="target"] option')].map(x => x.value);
  el.querySelector('.fac-alerts > button').click();
  return list;
};

describe('a future the chart engine samples (exposure: true)', () => {
  it('shows the toolbar controls of its GEX plugins; another future hides them; no future has the RTH / ETH switch', async () => {
    const { chart, el } = open();
    await tick(60);
    assert.equal(hidden(el.querySelector('.tgex-control')), false, 'ES=F: the plugin control shows');
    assert.ok(hidden(el.querySelector('[data-g="session"]')), 'one CME session');
    await chart.setSymbol('NQ=F');
    await tick(60);
    assert.ok(hidden(el.querySelector('.tgex-control')), 'NQ=F has no options data');
  });

  it('an indicator with a layer that has no onFutures is not offered, and nothing of it is asked or drawn', async () => {
    const { el, api } = open({ layers: ['levels', 'joined'] });
    await tick(60);
    assert.deepEqual(indicators(el), ['Test GEX', 'VWAP', 'Open interest'], 'GEX Levels has a layer without onFutures here');
    assert.equal(api.asks('/v1/charts/'), 0, 'neither levels nor joined is asked for ES=F');
  });

  it('its session day is the CME trade date: 19:00 ET is the next day, Friday 18:00 is Monday; a stock keeps the ET date', async () => {
    const { chart, ctx } = open();
    await tick(60);
    const at = (y, m, d, h) => Date.UTC(y, m - 1, d, h) / 1000;          // ET-as-UTC chart seconds
    assert.equal(ctx.util.dayOf(at(2026, 12, 1, 19)), '2026-12-02');
    assert.equal(ctx.util.dayOf(at(2026, 12, 1, 10)), '2026-12-01');
    assert.equal(ctx.util.dayOf(at(2026, 12, 4, 18)), '2026-12-07', 'Friday evening: the Monday session');
    assert.equal(ctx.future(), true);
    await chart.setSymbol('SPY');
    await tick(60);
    assert.equal(ctx.util.dayOf(at(2026, 12, 1, 19)), '2026-12-01', 'a stock: the ET date');
    assert.equal(ctx.future(), false);
  });

  it('below Growth the upsell box names Growth for its locked GEX layer; the same layer on a stock needs Basic', async () => {
    const { chart, el } = open({ upsell: true, layers: ['tgex'] }, fakeApi('basic'));
    await tick(80);
    const box = el.querySelector('.fac-upsell');
    assert.equal(box.hidden, false);
    assert.match(box.textContent, /Test GEX.*Growth/);
    await chart.setSymbol('SPY');
    await tick(80);
    assert.equal(box.hidden, true, 'Basic includes it on a stock');
  });

  it('level alerts and the full tour; another future has price alerts and the short tour', async () => {
    window.localStorage.removeItem(TOUR_KEY); resetTourPage(); tourTiming.delay = 0;
    const { chart, el } = open({ storage: true, storageKey: 'gex-test:' + Math.random() });
    for (let i = 0; i < 40 && !el.querySelector('.fac-tour-offer'); i++) await tick(50);
    assert.match(el.querySelector('.fac-tour-offer').textContent, /the toolbar, the indicators and the legend\./);
    assert.ok(targets(el).length > 1, 'ES=F: the levels are alert targets');
    await chart.setSymbol('NQ=F');
    await tick(60);
    assert.deepEqual(targets(el), ['price']);
    tourTiming.delay = 1500;
  });
});
