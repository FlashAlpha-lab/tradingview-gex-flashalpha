import { PLAN_NAMES } from '../constants.js';
import { planRank } from '../plans.js';
import { esc } from '../util.js';
import { ICONS, keepFocus } from './layout.js';

const WIDTHS = [1, 2, 3, 4];
const STYLES = [['solid', 'Solid'], ['dotted', 'Dotted'], ['dashed', 'Dashed']];

/** A colour's red, green, blue (0-255) and alpha (0-1), from #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() or rgba(); else null. */
function rgbaOf(c) {
  const s = String(c || '').trim(), h = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
  if (h) {
    const [r, g, b, a] = (h[1].length < 5 ? [...h[1]].map(d => d + d) : h[1].match(/../g)).map(d => parseInt(d, 16));
    return [r, g, b, a == null ? 1 : a / 255];
  }
  const f = /^rgba?\(([^)]*)\)$/i.exec(s), n = f ? f[1].split(/[\s,/]+/).filter(Boolean).map(Number) : [];
  return n.length >= 3 && n.every(Number.isFinite) ? [n[0], n[1], n[2], n.length > 3 ? n[3] : 1] : null;
}
/** A colour as #rrggbb, the only form <input type=color> takes (it would show black, and give the colour back opaque). */
function hexOf(c) {
  const x = rgbaOf(c);
  return x ? '#' + x.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('') : c;
}
/** The colour picked (#rrggbb) with the alpha of the colour it replaces, so a see-through line stays see-through. */
function withAlpha(hex, was) {
  const a = (rgbaOf(was) || [0, 0, 0, 1])[3], x = rgbaOf(hex);
  return a < 1 && x ? `rgba(${x[0]},${x[1]},${x[2]},${Math.round(a * 1000) / 1000})` : hex;
}

/**
 * The Indicators menu and the layer options dialog, like TradingView's.
 * An indicator is a named group of layers (view.groups, see buildIndicators in chart.js: e.g. the core
 * "GEX Levels": Walls & gamma flip, Max pain, plus layers plugins add to it). The menu lists each indicator
 * with a switch (all its layers on / off; half-ticked while only some are on) and its layers; an indicator with one layer is one row, like TradingView (the
 * layer's switch, under the indicator's name, and its options); a layer above the key's plan is a 🔒 link to the upgrade page
 * with the plan it needs on the right (the layers open to the key's plan carry no plan label). An indicator groups layers that can need
 * different plans, so its name carries none: the layers above the reader's plan are what the upgrade sells.
 * Beside each indicator's name an ⓘ that opens its card in the chart guide (components/guide.js), locked or not.
 * The indicator has no options of its own: each open layer has an options button (gear) that opens its dialog.
 * Inputs: the layer's switch, and the indicator's options (the plugins' controls from ctx.addControl), shared by all its
 * layers. Style: the layer's plots (visible, colour, width, line style; a plot with no layer shows under every layer of
 * its indicator), price lines and labels on the price scale for them, and the layer's values in the status line.
 * Applied as you change them; Cancel puts back what was there when the dialog opened, Defaults the layer's default style.
 */
export function createIndicators(view) {
  const { $, state } = view;
  const list = $('.fac-ind-list');
  const dlg = $('.fac-dialog');
  let open = null;                          // { g, k, label, tab, snapshot } while the dialog is open
  let back = null;                          // the element that had the focus when the dialog opened

  /** The plots a layer's Style tab shows: its own, and its indicator's plots that name no layer. */
  const plotsOf = (g, k) => g.plots.filter(p => !p.layer || p.layer === k);

  const planName = p => PLAN_NAMES[p] || p;
  /**
   * A layer: a checkbox (open to the key's plan: no plan label), or a 🔒 upgrade link with the plan it needs on the right
   * (above the key's plan; the pricing page, in a new tab). The indicator's name carries no plan: its layers can need
   * different plans.
   */
  function layerRow(k, label, bold = false) {
    const plan = view.layerPlan[k] || 'free', name = bold ? `<b>${esc(label)}</b>` : esc(label);
    // A layer the resolution on screen does not draw (view.unfit: "daily only", "intraday only"): disabled, its pick kept.
    const hint = view.unfit(k);
    if (hint) return `<label class="fac-ind-unfit" title="${esc(label)}: ${esc(hint)}"><input type="checkbox" data-layer="${esc(k)}" ${view.active(k) ? 'checked' : ''} disabled> ${name} <span class="fac-ind-hint">${esc(hint)}</span></label>`;
    if (view.locked(k)) return `<a class="fac-lock" href="${esc(view.upgradeHref(k))}" ${view.ctaAttrs(k)} target="_blank" rel="noopener">🔒 ${name} <span class="plan">${esc(planName(plan))}</span></a>`;
    return `<label><input type="checkbox" data-layer="${esc(k)}" ${view.active(k) ? 'checked' : ''}> ${name}</label>`;
  }
  /**
   * The indicator's switch. An indicator with every layer above the key's plan opens the upgrade page (pricing, new tab)
   * for its cheapest layer instead, and stays off.
   */
  function toggleGroup(g, wanted, input) {
    if (wanted && g.layers.length && g.layers.every(([k]) => view.locked(k))) {
      input.checked = false;
      const [k] = g.layers.slice().sort(([a], [b]) => planRank(view.layerPlan[a]) - planRank(view.layerPlan[b]))[0];
      view.openUpgrade(k);
      return;
    }
    return view.setGroup(g, wanted);
  }
  /**
   * The layers checked in `box` replace that indicator's layers; the others stay as they are, and so do its picked layers
   * above the key's plan (a 🔒 row has no checkbox: they come back with the plan).
   */
  function layersFrom(box, g) {
    const mine = new Set(g.layers.map(([k]) => k));
    const keep = [...state.layers].filter(k => !mine.has(k) || view.locked(k));
    return keep.concat([...box.querySelectorAll('input[data-layer]:checked')].map(x => x.dataset.layer));
  }

  function renderList() {
    if (!list) return;
    keepFocus(list, drawList);              // e.g. a layer ticked: the menu is drawn again, its focus kept (Escape closes it)
  }
  function drawList() {
    // The indicator's ⓘ (its card in the chart guide, when the chart has one), also on a 🔒 row (what the upgrade gives).
    const about = g => g.guide && view.guide && view.$('.fac-guide')
      ? `<button type="button" class="fac-icon fac-ind-about" data-about="${esc(g.id)}" title="What it shows" aria-label="About ${esc(g.name)}">${ICONS.info}</button>` : '';
    // A layer row: its switch (or 🔒 link), the indicator's ⓘ on a one-row indicator, then its options button while it is
    // open to the key's plan.
    const row = (g, k, l, bold) => `<div class="fac-ind-row">${layerRow(k, l, bold)}${bold ? about(g) : ''}${view.locked(k) ? ''
      : `<button type="button" class="fac-icon" data-settings="${esc(k)}" title="Options" aria-label="${esc(l)} options">${ICONS.settings}</button>`}</div>`;
    // An indicator with one layer is one row, like TradingView: its switch is the layer's, named after the indicator. One
    // with several has its name and switch, then a row per layer.
    list.innerHTML = view.groups.map(g => g.layers.length === 1
      ? `<div class="fac-ind fac-ind-one" data-ind="${esc(g.id)}">${row(g, g.layers[0][0], g.name, true)}</div>`
      : `<div class="fac-ind" data-ind="${esc(g.id)}">
      <div class="fac-ind-head"><label><input type="checkbox" data-group> <b>${esc(g.name)}</b></label>${about(g)}</div>
      <div class="fac-ind-layers">${g.layers.map(([k, l]) => row(g, k, l)).join('')}</div></div>`).join('');
    list.querySelectorAll('.fac-ind').forEach(box => {
      const g = view.groups.find(x => x.id === box.dataset.ind);
      const sw = box.querySelector('[data-group]');
      if (sw) {
        // Ticked when all its open layers are on, half-ticked when only some are; a click turns them all on (unticked or
        // half-ticked) or all off (ticked).
        const open = g.layers.filter(([k]) => !view.locked(k)), on = open.filter(([k]) => view.active(k)).length;
        sw.checked = open.length > 0 && on === open.length;
        sw.indeterminate = on > 0 && on < open.length;
        sw.onchange = e => toggleGroup(g, e.target.checked, e.target);
      }
      box.querySelectorAll('[data-settings]').forEach(b => { b.onclick = () => { view.closeMenus(); openSettings(g.id, b.dataset.settings); }; });
      box.querySelectorAll('[data-about]').forEach(b => { b.onclick = e => view.guide.open(g.id, e); });
      box.querySelectorAll('input[data-layer]').forEach(i => { i.onchange = () => view.api.setLayers(layersFrom(box, g)); });
    });
  }

  // --- Layer options dialog ----------------------------------------------------------------------------------------------
  /** What Cancel puts back: the layers, the values in the status line, the styles and the indicator's options (Inputs). */
  function snapshot(g, k) {
    return { layers: [...state.layers], statusOff: new Set(g.statusOff),
      styles: Object.fromEntries(plotsOf(g, k).map(p => [p.id, Object.assign({}, view.styles[p.id])])),
      inputs: [...g.inputs.querySelectorAll('input, select, textarea')].map(el => [el, checkable(el) ? el.checked : el.value]) };
  }
  const checkable = el => el.type === 'checkbox' || el.type === 'radio';
  /**
   * Opens the options of layer `k` of indicator `id`; with no `k` (the legend's button) the first open layer that is on,
   * else the first open one. Style first when the layer has plots, else Inputs.
   */
  function openSettings(id, k, tab) {
    const g = view.groups.find(x => x.id === id);
    if (!dlg || !g) return;
    const open1 = g.layers.filter(([x]) => !view.locked(x));
    const layer = open1.find(([x]) => x === k) || (!k && (open1.find(([x]) => view.active(x)) || open1[0]));
    if (!layer) return;
    if (!open) back = document.activeElement;
    open = { g, k: layer[0], label: layer[1], tab: tab || (plotsOf(g, layer[0]).length ? 'style' : 'inputs'), snapshot: snapshot(g, layer[0]) };
    dlg.hidden = false;
    renderDialog();
    const first = dlg.querySelector('.fac-tabs .on');
    if (first) first.focus();
  }
  /**
   * Closes the dialog. The focus, when it was in the dialog, goes back to where it was before it opened (to the button of
   * its menu when that menu closed since; else to the Indicators button).
   */
  function close() {
    const f = document.activeElement, had = !!open && (!f || f === document.body || (dlg && dlg.contains(f)));
    if (dlg) dlg.hidden = true;
    open = null;
    let to = back;
    back = null;
    if (!had) return;
    const menu = to && to.closest && to.closest('.fac-menu:not(.open)');
    if (menu) to = menu.querySelector('button');
    if (!to || to === document.body || !to.isConnected) to = $('.fac-ind-menu > button');
    if (to && typeof to.focus === 'function') to.focus();
  }
  function cancel() {
    if (!open) return;
    const { g, snapshot: s } = open;
    for (const [id, st] of Object.entries(s.styles)) view.setStyle(id, st, true);
    g.statusOff = s.statusOff;
    // The plugins' options as they were: each one changed gets a change event, so its plugin reads it as the reader's.
    for (const [el, v] of s.inputs) {
      if ((checkable(el) ? el.checked : el.value) === v) continue;
      if (checkable(el)) el.checked = v; else el.value = v;
      el.dispatchEvent(new (el.ownerDocument.defaultView.Event)('change', { bubbles: true }));
    }
    view.redraw();
    const changed = s.layers.length !== state.layers.size || s.layers.some(k => !state.layers.has(k));
    close();
    if (changed) view.api.setLayers(s.layers);
  }

  function inputsTab(g, k, label) {
    const shared = g.layers.length > 1 ? `<div class="fac-dlg-hint">Apply to every layer of ${esc(g.name)}.</div>` : '';
    return `<div class="fac-dlg-sec">Layer</div><div class="fac-dlg-layers">${layerRow(k, label)}</div>`
      + (g.inputs.children.length ? `<div class="fac-dlg-sec">Options</div>${shared}<div class="fac-dlg-inputs"></div>` : '');
  }
  function styleTab(g, k) {
    const plots = plotsOf(g, k);
    const rows = plots.map(p => {
      const st = view.styles[p.id];
      const color = `<input type="color" data-p="${esc(p.id)}" data-k="color" value="${esc(hexOf(st.color))}" aria-label="${esc(p.title)} colour">`;
      if (p.colorOnly) return `<div class="fac-sty"><span class="fac-sty-name">${esc(p.title)}</span>${color}</div>`;
      const visible = `<label class="fac-sty-name"><input type="checkbox" data-p="${esc(p.id)}" data-k="visible" ${st.visible ? 'checked' : ''}> ${esc(p.title)}</label>`;
      // A toggle: its switch, and its colour when it declares one.
      if (p.toggle) return `<div class="fac-sty">${visible}${p.color ? color : ''}</div>`;
      return `<div class="fac-sty">${visible}${color}`
        + `<select data-p="${esc(p.id)}" data-k="lineWidth" aria-label="${esc(p.title)} width">${WIDTHS.map(w => `<option value="${w}"${st.lineWidth === w ? ' selected' : ''}>${w}px</option>`).join('')}</select>`
        + `<select data-p="${esc(p.id)}" data-k="lineStyle" aria-label="${esc(p.title)} line style">${STYLES.map(([v, l]) => `<option value="${v}"${st.lineStyle === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>`;
    }).join('');
    const lines = plots.filter(p => !p.colorOnly && !p.toggle);
    const all = key => lines.length && lines.every(p => view.styles[p.id][key]);
    // Price lines and axis labels belong to plots: without a line plot there is nothing to switch.
    return `${rows || '<div class="fac-none">Nothing to style.</div>'}<div class="fac-dlg-sec">Show</div>`
      + (lines.length ? `<label><input type="checkbox" data-all="priceLine" ${all('priceLine') ? 'checked' : ''}> Price lines (latest value)</label>
      <label><input type="checkbox" data-all="axisLabel" ${all('axisLabel') ? 'checked' : ''}> Labels on price scale</label>` : '')
      + `<label><input type="checkbox" data-status ${g.statusOff.has(k) ? '' : 'checked'}> Values in status line (legend)</label>`;
  }

  function renderDialog() {
    if (!open || !dlg) return;
    keepFocus(dlg, drawDialog);             // a tab, Defaults, the layer's switch: the dialog drawn again, its focus kept
  }
  function drawDialog() {
    const { g, k, label, tab } = open;
    const plots = plotsOf(g, k);
    dlg.innerHTML = `<div class="fac-dlg" role="dialog" aria-modal="true" aria-label="${esc(label)} options">
      <div class="fac-dlg-head"><b>${esc(label)}</b><span class="fac-dlg-sub">${esc(g.name)}</span><button type="button" class="fac-icon" data-x title="Close" aria-label="Close">×</button></div>
      <div class="fac-tabs" role="tablist">${[['inputs', 'Inputs'], ['style', 'Style']].map(([t, l]) =>
        `<button type="button" role="tab" data-tab="${t}" aria-selected="${t === tab}" class="${t === tab ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="fac-dlg-body">${tab === 'inputs' ? inputsTab(g, k, label) : styleTab(g, k)}</div>
      <div class="fac-dlg-foot"><button type="button" data-defaults title="Reset the style to the layer's defaults">Defaults</button><span class="fac-spacer"></span>
        <button type="button" data-cancel>Cancel</button><button type="button" class="fac-primary" data-ok>Ok</button></div></div>`;
    const slot = dlg.querySelector('.fac-dlg-inputs');
    if (slot) slot.appendChild(g.inputs);              // the plugins' option controls keep their state between openings
    dlg.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { open.tab = b.dataset.tab; renderDialog(); }; });
    // The layer's switch: only this layer turns on or off.
    const sw = dlg.querySelector('.fac-dlg-layers input[data-layer]');
    if (sw) sw.onchange = () => view.api.setLayers(sw.checked ? [...state.layers, k] : [...state.layers].filter(x => x !== k));
    dlg.querySelectorAll('[data-p]').forEach(el => {
      el.onchange = el.oninput = () => {
        const k = el.dataset.k;
        const v = k === 'visible' ? el.checked : k === 'lineWidth' ? +el.value
          : k === 'color' ? withAlpha(el.value, view.styles[el.dataset.p].color) : el.value;
        view.setStyle(el.dataset.p, { [k]: v });
      };
    });
    dlg.querySelectorAll('[data-all]').forEach(el => {
      el.onchange = () => { for (const p of plots) if (!p.colorOnly && !p.toggle) view.setStyle(p.id, { [el.dataset.all]: el.checked }, true); view.redraw(); };
    });
    const status = dlg.querySelector('[data-status]');
    // This layer's values only: the indicator's other layers keep theirs.
    if (status) status.onchange = () => { if (status.checked) g.statusOff.delete(k); else g.statusOff.add(k); view.redraw(); };
    dlg.querySelector('[data-defaults]').onclick = () => {
      for (const p of plots) view.setStyle(p.id, view.defaultStyle(p.id), true);
      g.statusOff.delete(k);
      view.redraw();
      renderDialog();
    };
    dlg.querySelector('[data-x]').onclick = dlg.querySelector('[data-cancel]').onclick = cancel;
    dlg.querySelector('[data-ok]').onclick = close;
  }
  if (dlg) {
    dlg.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); cancel(); return; }
      if (e.key !== 'Tab') return;
      // Tab and Shift+Tab go round the dialog's controls (aria-modal: the chart behind it is not reached).
      const all = [...dlg.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
        .filter(x => x.tabIndex >= 0 && !x.disabled && !x.closest('[hidden]'));
      const first = all[0], last = all[all.length - 1], f = document.activeElement;
      if (!first) return;
      if (e.shiftKey ? f === first || !dlg.contains(f) : f === last) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    });
    dlg.addEventListener('click', e => { if (e.target === dlg) cancel(); });      // a click beside the dialog
  }

  return {
    /** The menu, and the dialog's layer list when it is open (the plan or the layers changed). */
    render() {
      renderList();
      if (open && open.tab === 'inputs') renderDialog();
    },
    open: openSettings,
    close,
    get isOpen() { return !!open; },
  };
}
