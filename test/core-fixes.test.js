import { fakeLW, fakeSource, host, hourlySource, tick, window } from './helpers.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mount } from '../src/index.js';
import { etTime } from '../src/time.js';

const open = (el, opts = {}) => {
  const LW = fakeLW();
  const source = opts.source || fakeSource();
  const chart = mount(el, Object.assign({ symbol: 'SPX', refresh: 0, lightweightCharts: LW, source, storage: false, layouts: false }, opts));
  return { LW, source, chart, c: () => LW.charts[0] };
};

describe('chart core', () => {
  it('a symbol in lower case is the list\'s symbol: its asset class and last bar are found, no second entry', async () => {
    const source = Object.assign(fakeSource(), { symbols: () => [{ symbol: 'SPX', asset_class: 'index', last_bar: '2026-11-13T20:45:00Z' }] });
    const el = host();
    const { chart } = open(el, { symbol: 'spx', source });
    await tick();
    assert.equal(chart.symbol, 'SPX');
    assert.equal(source.calls.find(x => x.fn === 'bars').s, 'SPX');
    await chart.setSymbol('qqq');
    assert.equal(chart.symbol, 'QQQ');
    assert.equal(source.calls.at(-1).s, 'QQQ');
    el.querySelector('[data-g="symbols"] > button').click();
    assert.deepEqual([...el.querySelectorAll('[data-g="symbols"] .fac-opt')].map(x => x.dataset.v).filter(v => v.toUpperCase() === 'SPX'), ['SPX']);
    chart.destroy();
  });

  it('after destroy() the methods ask nothing and draw nothing; a second destroy() does nothing', async () => {
    const { chart, source, c } = open(host());
    await tick();
    chart.destroy();
    const ch = c(), remove = ch.remove;
    ch.remove = () => { if (ch.removed) throw new Error('Object is disposed'); remove(); };
    const n = source.calls.length, drawn = ch.series[0].data;
    await chart.setSymbol('QQQ');
    await chart.setLayers(['levels']);
    await chart.setRange(1);
    await chart.setResolution('1m');
    await chart.setSession('eth');
    await chart.reload();
    chart.setTheme('light');
    await tick();
    assert.equal(source.calls.length, n, 'no request with the key');
    assert.equal(ch.series[0].data, drawn, 'nothing drawn on the removed chart');
    assert.doesNotThrow(() => chart.destroy());
  });

  it('a layer turned on while older bars load gets the data of every bar drawn', async () => {
    const el = host();
    const source = hourlySource({ days: 6 });
    for (const k of ['bars', 'charts']) { const f = source[k]; source[k] = async (...a) => { await tick(10); return f(...a); }; }
    const { c, chart } = open(el, { source, resolution: '1h', days: 2 });
    await tick(60);
    const ts = c().ts;
    el.querySelector('.fac-canvas').dispatchEvent(new window.Event('pointerdown'));
    ts.rangeSubs.forEach(fn => fn({ from: 3, to: 40 }));       // the older window is on its way
    await chart.setLayers(['levels']);
    await tick(100);
    const asked = source.calls.filter(x => x.fn === 'charts' && x.q.layers.includes('levels_daily'));
    assert.ok(asked.length, 'the new layer was asked');
    const from = Math.min(...asked.map(x => Date.parse(x.from)));
    assert.ok(c().series[0].data[0].time >= etTime(from), 'no bar drawn outside the windows asked with the new layer');
    chart.destroy();
  });

  it('without a symbol, a failed symbol list is asked again by the refresh; a key error is not retried', async () => {
    let n = 0;
    const flaky = Object.assign(fakeSource(), { symbols: () => (++n === 1 ? { error: 'auth_unavailable' } : [{ symbol: 'SPX', last_bar: '2026-11-13T20:45:00Z' }]) });
    const a = open(host(), { symbol: null, source: flaky, refresh: 0.05 });
    await tick(200);
    assert.ok(n >= 2, 'asked again');
    assert.equal(a.chart.symbol, 'SPX');
    assert.ok(flaky.calls.some(x => x.fn === 'bars' && x.s === 'SPX'), 'then the first window loads');
    a.chart.destroy();

    let m = 0;
    const badKey = Object.assign(fakeSource(), { symbols: () => { m++; return { error: 'invalid_api_key' }; } });
    const b = open(host(), { symbol: null, source: badKey, refresh: 0.05 });
    await tick(200);
    assert.equal(m, 1, 'the same key gets the same answer: not asked again');
    b.chart.destroy();

    const bars = fakeSource({ barsError: 'invalid_api_key' });
    const d = open(host(), { source: bars, refresh: 0.05 });
    await tick(200);
    assert.equal(bars.calls.filter(x => x.fn === 'bars').length, 1, 'no polling with a key that is not valid');
    d.chart.destroy();
  });
});
