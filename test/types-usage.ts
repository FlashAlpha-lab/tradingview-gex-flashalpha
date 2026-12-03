// Compiled by `npm run lint:types` only: the declarations as a TypeScript user would call them.
import FlashAlphaChart, { mount, registerLayers, type AlertEventDetail, type LayerPlugin } from '../types/index';
import * as LightweightCharts from 'lightweight-charts';
const plugin: LayerPlugin = {
  indicator: 'GEX Levels',
  layers: [['vwap', 'VWAP']],
  plots: [{ id: 'vwap', title: 'VWAP', layer: 'vwap', color: '#4fc3f7', priceLine: false }],
  attach(ctx) {
    let line = ctx.level('#fff', 'x', 'vwap');
    const other = ctx.bindPlot('vwap', ctx.chart.addSeries(ctx.LW.LineSeries, {}));
    const width: number = ctx.styleOf('vwap').lineWidth;
    return {
      draw() { line.setData(ctx.bars.map(b => ({ time: b.time as any, value: b.close ?? 0 }))); other.setData([]); },
      legendLevels(row, parts, prev) { parts.push({ label: 'VWAP', value: width, prev: null, plot: 'vwap' }, 'text'); },
    };
  },
};
registerLayers(plugin);
const c = mount(document.body, { symbol: 'SPX', lightweightCharts: LightweightCharts, theme: 'auto', styles: { callWall: { color: '#0f0', lineStyle: 'dashed' } } });
c.setLayers(['levels']).then(() => c.chart.timeScale().fitContent());
c.setStyle('putWall', { visible: false });
const color: string = c.styles.callWall.color;
const ids: string[] = FlashAlphaChart.layers;
const futures = mount(document.body, { symbol: 'ES=F', lightweightCharts: LightweightCharts, preview: true,
  source: { symbols: () => [{ symbol: 'ES=F', asset_class: 'future', name: 'E-mini S&P 500', price_decimals: 2, product_group: 'Equity index' }],
    bars: () => ({ bars: [], assetClass: 'future', priceDecimals: 2 }), charts: () => ({}) } });
const alert = c.addAlert({ target: 'callWall', condition: 'up', trigger: 'minute' });
const alertIds: string[] = c.alerts.map(a => a.id);
const removed: boolean = c.removeAlert(alert.id);
document.body.addEventListener('flashalpha:alert', e => { const d = (e as CustomEvent<AlertEventDetail>).detail; const p: number = d.price; });
