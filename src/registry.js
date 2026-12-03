import { levelsPlugin } from './plugins/levels.js';
import { vwapPlugin } from './plugins/vwap.js';
import { openInterestPlugin } from './plugins/open-interest.js';

/** Layers every chart has: the core GEX levels. */
const builtins = [levelsPlugin];
const plugins = [];

/** Adds layers to charts mounted after this call. See docs/plugins.md for the plugin shape. */
export function registerLayers(plugin) {
  if (!plugin || !Array.isArray(plugin.layers) || typeof plugin.attach !== 'function')
    throw new Error('registerLayers expects { layers: [[id, label]], attach(ctx) }');
  plugins.push(plugin);
}

/** The built-in plugins, then the registered ones, in order; last the built-in ones for futures (VWAP, Open interest). */
export const activePlugins = () => builtins.concat(plugins, vwapPlugin, openInterestPlugin);

/** Every layer id a chart mounted now would offer for a stock or an index (a future has its own: 'session_vwap', 'open_interest'). */
export const layerIds = () => builtins.concat(plugins).flatMap(p => p.layers).map(l => l[0]);
