import { num } from '../util.js';

/** The layer id (setLayers, storage, the chart page's `layers=`) and the plot id (styles) of the VWAP line. */
export const VWAP_LAYER = 'session_vwap';
const PLOT = 'sessionVwap';
/** Orange: reads on both themes, and is none of the candle, close line or level colours. */
const COLOR = '#f97316';

/**
 * Session VWAP of a future's intraday bars (each with its chart `time`): the running sum of bar vwap x bar volume over
 * the running volume, started again when the bar's `tradeDate` (the CME trade date) changes, or its `contract` (a roll
 * inside a trade date: two contracts are not averaged together). A bar without volume or without a vwap adds nothing:
 * the line keeps its last value across it. One point per bar; a point without a value is a gap. The last point before a
 * new start is transparent, so the line is not joined across it (lightweight-charts draws a segment in the colour of
 * its first point, see cutGaps).
 * The first trade date of the loaded bars has no line, because the window usually starts in the middle of its session
 * and the anchor would be wrong. It has one when `whole` says the bars start at the start of a trade date. When older
 * bars are paged in, the line is computed again from all the bars, so a date that was first gets its line.
 */
export function sessionVwap(bars, whole = false) {
  let date = null, contract = null, starts = 0, pv = 0, vol = 0, last = null, cut = null;
  return bars.map(b => {
    if (b.tradeDate !== date || b.contract !== contract) { ({ tradeDate: date, contract } = b); starts++; pv = vol = 0; cut = last; }
    if (b.vwap != null && b.volume > 0) { pv += b.vwap * b.volume; vol += b.volume; }
    if (date == null || !vol || !(starts > 1 || whole)) return { time: b.time };
    if (cut) { cut.color = 'transparent'; cut = null; }
    return last = { time: b.time, value: pv / vol };
  });
}

/**
 * VWAP for a future (`futures: true`: in the Indicators menu of a future only; `resolutions: 'intraday'`: its menu entry
 * is disabled on 1d and up, see chart.js): one line on the candles' price scale from the loaded bars, 1m to 1h. No plan,
 * no charts() data. Its series is made when it is first drawn, so a chart that never shows it (every stock chart) has no
 * series for it.
 */
export const vwapPlugin = {
  futures: true,
  resolutions: 'intraday',
  name: 'VWAP',
  layers: [[VWAP_LAYER, 'VWAP']],
  guide: {
    VWAP: {
      summary: 'The volume-weighted average price of the session.',
      what: 'The average price paid in the session so far, weighted by volume. It starts again at each CME trade date (18:00 ET).',
      read: [
        'Price above the line: buyers of the session are ahead on average. Below it: sellers are.',
        'The line often acts as a fair price the market comes back to.',
      ],
      caveat: 'On 1 minute to 1 hour. The oldest loaded session has no line while its start is not loaded: scroll left to load it.',
    },
  },
  plots: [{ id: PLOT, title: 'VWAP', layer: VWAP_LAYER, color: COLOR, lineWidth: 2, priceLine: false }],
  attach(ctx) {
    let line = null, values = new Map();
    return {
      draw() {
        const show = ctx.on(VWAP_LAYER) && ctx.intraday();
        if (ctx.on(VWAP_LAYER) && !show) ctx.note('VWAP: pick 1m to 1h');
        if (!show && !line) return;
        // A level line (ctx.level: the symbol's price format, gaps kept, its title on the price scale), not in steps and,
        // unlike a level, counted in the price scale's range: the line stays in view with the candles.
        if (!line) (line = ctx.level(COLOR, 'VWAP', PLOT)).applyOptions({ lineType: ctx.LW.LineType.Simple, autoscaleInfoProvider: own => own() });
        const points = show ? sessionVwap(ctx.bars, ctx.fromSessionStart) : [];
        values = new Map(points.filter(p => p.value != null).map(p => [p.time, p.value]));
        line.setData(points);
      },
      clear() { values = new Map(); if (line) line.setData([]); },
      // The legend line "VWAP 5,003.25": the value at the bar under the crosshair, with the symbol's decimals.
      legendLevels(g, parts) {
        parts.push({ label: '', value: values.get(g.time), plot: PLOT, format: v => num(v, ctx.decimals) });
      },
    };
  },
};
