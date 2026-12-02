import { fakeLW, host, shown, tick } from './helpers.js';
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mount } from '../src/index.js';

/** 2026-11-13 (EST): 1h RTH bars at 9:30 and 10:30 ET, an exposure row on each, the last one computed at `asOf`. */
function hourlySource(asOf) {
  const bars = [], exposure = [];
  for (const ts of ['2026-11-13T14:30:00Z', '2026-11-13T15:30:00Z']) {
    bars.push({ ts, open: 5000, high: 5001, low: 4999, close: 5000.5, volume: 100 });
    exposure.push({ ts, call_wall: 5050, put_wall: 4950, max_pain: 5000, gamma_flip: { last: 4990, status: 'available' },
      spot: { first: 5000, min: 4999, max: 5001, last: 5000.5 } });
  }
  exposure[exposure.length - 1].as_of = asOf;
  return { symbols: () => [{ symbol: 'SPY', last_bar: '2026-11-13T15:30:00Z' }], bars: () => ({ bars }),
    charts: (s, res, from, to, q) => ({ layers: {}, exposure: q.layers.includes('exposure') ? exposure : undefined }) };
}

/** The legend at `now` (UTC ISO) on 1h bars. */
async function legendAt(now, asOf) {
  mock.timers.enable({ apis: ['Date'], now: Date.parse(now) });
  try {
    const el = host();
    const chart = mount(el, { symbol: 'SPY', resolution: '1h', refresh: 0, lightweightCharts: fakeLW(), storage: false,
      source: hourlySource(asOf), layers: ['levels'] });
    await tick();
    const text = shown(el.querySelector('.fac-legend'));
    chart.destroy();
    return text;
  } finally { mock.timers.reset(); }
}

describe('levels freshness on bars longer than the lag', () => {
  it('1h: levels last computed at 10:31 read delayed at 11:25 (counted to now, not to the 10:30 bar\'s start)', async () => {
    const text = await legendAt('2026-11-13T16:25:00Z', '2026-11-13T15:31:00Z');
    assert.match(text, /As of 10:31 ET \(delayed 54 min\)/);
  });

  it('1h: levels computed 5 minutes ago are not delayed', async () => {
    const text = await legendAt('2026-11-13T16:25:00Z', '2026-11-13T16:20:00Z');
    assert.match(text, /As of 11:20 ET/);
    assert.doesNotMatch(text, /delayed|⚠/);
  });

  it('1h: a closed bar counts to its end, not to now', async () => {
    // 11:35: the 10:30 bar closed at 11:30, levels from 11:25 are 5 minutes before its end
    const text = await legendAt('2026-11-13T16:35:00Z', '2026-11-13T16:25:00Z');
    assert.doesNotMatch(text, /delayed|⚠/);
  });
});
