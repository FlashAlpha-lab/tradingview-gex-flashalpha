import { LINE_STYLES } from '../constants.js';
import { cutGaps, num } from '../util.js';

/** The layer id (setLayers, storage, the chart page's `layers=`) and the plot id (styles) of the open interest line. */
export const OI_LAYER = 'open_interest';
const PLOT = 'openInterest';
const NAME = 'Open interest';
/** Sky blue: reads on both themes, and is none of the candle, VWAP or level colours. */
const COLOR = '#38bdf8';

/**
 * The scale's number: millions with three decimals (2.083M), thousands with one (15.3K), else whole contracts. One decimal of
 * millions (util.js big) made every tick, the last value and the crosshair read the same "2.1M" on a narrow range.
 */
export const contracts = v => v == null ? '—' : Math.abs(v) >= 999999.5 ? (v / 1e6).toFixed(3) + 'M'
  : Math.abs(v) >= 999.95 ? (v / 1e3).toFixed(1) + 'K' : String(Math.round(v));

/** One point per bar (each with its chart `time`): its `openInterest`. A bar without one is a gap, never zero. */
export const openInterestPoints = bars => bars.map(b => (b.openInterest != null ? { time: b.time, value: b.openInterest } : { time: b.time }));

/**
 * Open interest for a future (`futures: true`: in the Indicators menu of a future only; `resolutions: 'daily'`: its menu
 * entry is disabled on 1m to 1h, see chart.js): a line in a pane of its own under the price pane, from the `openInterest`
 * of the loaded daily bars (1d; a 1w or 1M bar has the value of its last day that has one). No plan, no charts() data.
 * CME publishes the open interest of a trade date the morning after, so the newest bars have none: the line ends at the
 * last published value and the legend keeps showing it. The pane and its series are made when it is first drawn and
 * removed when it is turned off, on 1m to 1h and on a symbol that is not a future, so a chart that never shows it has
 * neither. The series has a price format of its own (whole contracts, written short on the scale: 2.083M), never the
 * symbol's price decimals.
 */
export const openInterestPlugin = {
  futures: true,
  resolutions: 'daily',
  name: NAME,
  layers: [[OI_LAYER, NAME]],
  guide: {
    [NAME]: {
      summary: 'The number of contracts that are open at the end of each day.',
      what: 'The open interest of the front contract, as CME publishes it for each trade date.',
      read: [
        'Rising with the price: new positions join the move. Falling: positions are closed.',
        'It drops when the front contract nears its expiry and traders move to the next one.',
      ],
      caveat: 'On 1 day and 1 week. CME publishes it the morning after, so the newest day has no value yet.',
    },
  },
  plots: [{ id: PLOT, title: NAME, layer: OI_LAYER, color: COLOR, lineWidth: 2, priceLine: false }],
  attach(ctx) {
    let series = null, values = new Map(), last = null;      // last: the newest point that has a value
    const drop = () => { if (series) ctx.chart.removeSeries(series); series = null; values = new Map(); last = null; };
    return {
      draw() {
        // Hidden with the legend's 👁: the pane stays, empty, for its legend line.
        const hidden = ctx.hidden(OI_LAYER);
        if (!(ctx.on(OI_LAYER) || hidden) || ctx.intraday()) { drop(); return; }
        if (!series) series = ctx.chart.addSeries(ctx.LW.LineSeries, { crosshairMarkerVisible: false,
          priceFormat: { type: 'custom', minMove: 1, formatter: contracts } }, ctx.chart.panes().length);
        const st = ctx.styleOf(PLOT);
        series.applyOptions({ color: st.color, lineWidth: st.lineWidth, lineStyle: LINE_STYLES[st.lineStyle] || 0, visible: st.visible,
          priceLineVisible: st.priceLine, priceLineColor: st.color, lastValueVisible: st.axisLabel });
        const points = hidden ? [] : openInterestPoints(ctx.bars), valued = points.filter(p => p.value != null);
        values = new Map(valued.map(p => [p.time, p.value]));
        last = valued[valued.length - 1] || null;
        series.setData(cutGaps(points));
      },
      clear: drop,
      /** The series of the pane, so the legend puts the indicator's line at that pane's top left. */
      paneOf: () => series,
      // The pane's legend line "Open interest 2,150,000": the value at the bar under the crosshair; at a bar after the last
      // published value (the running trade date) that last value; "no data" when no loaded bar has one.
      legendLevels(g, parts) {
        if (!series || ctx.hidden(OI_LAYER)) return;
        if (!last) { parts.push({ text: 'no data', layer: OI_LAYER }); return; }
        const v = values.get(g.time);
        parts.push({ label: '', value: v != null ? v : g.time > last.time ? last.value : null, plot: PLOT, format: x => num(x, 0) });
      },
    };
  },
};
