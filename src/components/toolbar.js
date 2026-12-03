import { ET, FUTURES_GROUPS, MAX_DAYS, PLAN_NAMES, RANGES, RES_LABELS, RESOLUTIONS } from '../constants.js';
import { global } from '../env.js';
import { esc } from '../util.js';
import { ICONS, TYPE_ICONS } from './layout.js';
import { CHART_TYPES } from '../display.js';

const fmtClock = new Intl.DateTimeFormat('en-US', { timeZone: ET, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

/** The symbols the symbol dropdown lists first, in this order. */
const FEATURED = ['SPY', 'SPX', 'QQQ', 'TSLA', 'NVDA'];
const featured = s => { const i = FEATURED.indexOf(s); return i < 0 ? FEATURED.length : i; };

/** The element in fullscreen, with the WebKit prefix (Safari 14–16.3). */
const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
const fullscreenEnabled = () => !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);

/**
 * The controls, laid out like a TradingView chart. Top toolbar, left: the symbol dropdown with a search box, the interval
 * dropdown, the chart type menu, the Indicators menu (components/indicators.js), the Alert menu (alerts.js fills it;
 * view.alertsOpen refreshes it on open) and plugin controls; right: Layout (in a chart group: one to four charts, filled by
 * group.js), Settings (appearance, scales, crosshair, status line), Fullscreen,
 * Take a screenshot, and "Sign up" (no plan: signed out) or the plan's name (signed in).
 * Time bar under the chart: ranges, session, the ET clock and the price scale's % (percent), log and auto buttons. On phones the plugins' toolbar controls move into the
 * Indicators menu ("more") and the clock is hidden. view.api (set once the chart's methods exist) receives the clicks;
 * view.applySetting and view.screenshot (set by the chart) do the Settings and the screenshot.
 */
export function createToolbar(view) {
  const { root, $, o, state } = view;
  const extraControls = [];                  // [element, placeholder] for controls that move on narrow widths
  /** Keeps `el` (already in the toolbar) where it is on wide charts; on narrow ones it goes into the Indicators menu. */
  const movable = el => { const mark = document.createComment('fac'); el.after(mark); extraControls.push([el, mark]); };
  /**
   * Until the chart is ready (its first load answered: the bars, or why there are none), the controls that act on its data
   * wait: Indicators, Alert, Take a screenshot and the plugins' toolbar controls are disabled and faded (.fac-wait), so a
   * reader cannot pick layers, set an alert or save a picture of an empty chart. The symbol, interval, chart type, range,
   * session, Settings, Layout and Fullscreen work at once. Once ready, a chart stays ready (a new symbol does not wait again).
   */
  const toolbarControls = [];                // the plugins' controls put in the toolbar (addControl 'toolbar')
  function markWait(el, wait) {
    el.classList.toggle('fac-wait', wait);
    if ('disabled' in el) el.disabled = wait;
    else if (wait) el.setAttribute('inert', ''); else el.removeAttribute('inert');
    if (wait) el.setAttribute('aria-busy', 'true'); else el.removeAttribute('aria-busy');
  }
  function syncReady() {
    const wait = !state.answered;
    for (const el of [$('.fac-ind-menu > button'), $('.fac-alerts > button'), $('[data-a="screenshot"]'), ...toolbarControls])
      if (el) markWait(el, wait);
  }
  const clock = $('.fac-clock');
  const tick = () => { clock.textContent = fmtClock.format(new Date()) + ' ET'; };
  const clockTimer = clock ? setInterval(tick, 1000) : null;
  if (clock) tick();

  /**
   * Adds a plugin control; false when the toolbar is hidden. Selects and other settings go, under a caption (el.title),
   * into the Inputs tab of the Settings of the plugin's indicator (`group`), so the toolbar keeps only what readers use
   * most; where = 'toolbar' puts it in the toolbar, after the Indicators menu (it moves into that menu on phones).
   */
  function addControl(el, where = 'panel', group = null) {
    const spacer = $('.fac-bar > .fac-spacer'), more = $('.fac-more');
    if (!spacer) return false;
    const box = group && $('.fac-dialog') ? group.inputs : more;
    if (where === 'toolbar' || !box) {
      spacer.before(el); if (more) movable(el);
      toolbarControls.push(el); markWait(el, !state.answered);
      return true;
    }
    const field = document.createElement('label');
    field.className = 'fac-field';
    field.innerHTML = `<span>${esc(el.title || '')}</span>`;
    field.appendChild(el);
    box.appendChild(field);
    return true;
  }

  function placeControls(narrow) {
    const more = $('.fac-more');
    if (!more) return;
    for (const [el, mark] of extraControls) if (narrow) more.appendChild(el); else mark.before(el);
  }

  function buttons(group, items, isOn, onClick) {
    const box = $(`[data-g="${group}"]`);
    if (!box) return;
    box.innerHTML = '';
    for (const [label, value, tip] of items) {
      const b = document.createElement('button');
      b.textContent = label;
      if (tip) b.title = tip;
      b.classList.toggle('on', isOn(value));
      b.onclick = () => onClick(value);
      box.appendChild(b);
    }
  }

  // --- dropdown menus: one open at a time; outside click, Escape and Tab out of it close it -----------------------------
  const menus = [...root.querySelectorAll('.fac-menu')];
  function closeMenus(except) {
    for (const m of menus) if (m !== except && m.classList.contains('open')) {
      m.classList.remove('open');
      m.querySelector('button').setAttribute('aria-expanded', 'false');
    }
  }
  /**
   * A click anywhere on the page closes the menus it is not in (a click in a menu's panel leaves it open), so the menus of
   * another chart on the page close too. Read from the click's path: a click in a panel can draw it again, and take its
   * target out of the page, before the click gets here. Removed once the chart is (its root out of the page).
   */
  function onDocClick(e) {
    if (!root.isConnected) { detach(); return; }
    const path = e && typeof e.composedPath === 'function' ? e.composedPath() : [];
    closeMenus(menus.find(m => path.includes(m)));
    if (view.guide) view.guide.outsideClick(e, path);   // the chart guide closes like a menu
  }
  /**
   * Opens a menu's panel towards the side with room, no taller than the space under it in the widget and the window. When
   * neither side has room (a phone) the panel is moved left until it ends at the widget's right edge, and a panel wider than
   * the widget gets the widget's width, so nothing in it is cut off.
   */
  function openMenu(m) {
    closeMenus(m);
    m.classList.add('open');
    m.querySelector('button').setAttribute('aria-expanded', 'true');
    const panel = m.querySelector('.fac-panel'), box = view.frame().getBoundingClientRect();
    panel.style.left = ''; panel.style.right = ''; panel.style.maxHeight = ''; panel.style.minWidth = ''; panel.style.maxWidth = '';
    panel.style.boxSizing = '';
    if (box.width > 0 && panel.getBoundingClientRect().width > box.width) {
      // border-box: the max width then counts the panel's padding and border too, so it really ends at the widget's edge.
      panel.style.minWidth = '0'; panel.style.maxWidth = box.width + 'px'; panel.style.boxSizing = 'border-box';
    }
    if (panel.getBoundingClientRect().right > box.right) { panel.style.left = 'auto'; panel.style.right = '0'; }
    if (panel.getBoundingClientRect().left < box.left) {
      panel.style.left = '0'; panel.style.right = 'auto';
      const p = panel.getBoundingClientRect();
      if (p.right > box.right) panel.style.left = (Math.max(box.left, box.right - p.width) - p.left) + 'px';
    }
    // The window's bottom too: on a phone the chart can end below it.
    const room = Math.min(box.bottom, global.innerHeight || box.bottom) - panel.getBoundingClientRect().top - 6;
    if (room > 0) panel.style.maxHeight = Math.max(140, room) + 'px';
    if (m.dataset.g === 'symbols') openSymbols();
    // Interval and chart type: the focus on the picked option, for the keyboard (listKeys).
    if (m.dataset.g === 'res' || m.dataset.g === 'type') {
      const at = m.querySelector('.fac-opt.on') || m.querySelector('.fac-opt');
      if (at && at.scrollIntoView) at.scrollIntoView({ block: 'nearest' });
      if (at) at.focus({ preventScroll: true });
    }
    if (m.classList.contains('fac-settings')) syncSettings();
    if (m.classList.contains('fac-alerts') && view.alertsOpen) view.alertsOpen();
  }
  for (const m of menus) {
    m.querySelector('button').onclick = () => {
      if (m.classList.contains('open')) closeMenus(); else openMenu(m);
    };
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape' && m.classList.contains('open')) { e.stopPropagation(); closeMenus(); m.querySelector('button').focus(); }
    });
    // Tab (or a click) moved the focus to something outside the menu.
    m.addEventListener('focusout', e => {
      if (m.classList.contains('open') && e.relatedTarget && !m.contains(e.relatedTarget)) closeMenus();
    });
  }
  document.addEventListener('click', onDocClick);
  view.closeMenus = () => closeMenus();

  /**
   * The keyboard in a list of options (symbols, interval, chart type), like the symbol search's: ArrowDown / ArrowUp (round), Home
   * and End move the focus (one option in the Tab order: the focused one), Enter or Space picks the focused option and
   * gives the focus back to the menu's button.
   */
  function listKeys(list) {
    if (!list) return;
    list.addEventListener('keydown', e => {
      const opts = [...list.querySelectorAll('.fac-opt')], n = opts.length, i = opts.indexOf(document.activeElement);
      if (!n) return;
      const to = e.key === 'ArrowDown' ? (i + 1) % n : e.key === 'ArrowUp' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
      if (to >= 0) {
        e.preventDefault();
        opts.forEach((x, j) => { x.tabIndex = j === to ? 0 : -1; });
        opts[to].focus();
      } else if ((e.key === 'Enter' || e.key === ' ') && i >= 0) {
        e.preventDefault();
        const btn = list.closest('.fac-menu').querySelector('button');
        opts[i].click();
        btn.focus();
      }
    });
  }

  /** A list of options (role="option"); the picked one is marked .on (and is the one in the Tab order), the keyboard one .active. `head`: HTML before an option (a group's title). */
  function fillList(list, items, isOn, onPick, empty) {
    list.innerHTML = items.length ? items.map(([value, label, hint, head], i) =>
      `${head || ''}<div class="fac-opt${isOn(value) ? ' on' : ''}" role="option" aria-selected="${isOn(value)}" tabindex="${isOn(value) ? 0 : -1}" data-v="${esc(value)}" data-i="${i}">`
      + `<span>${esc(label)}</span>${hint ? `<span class="fac-hint">${esc(hint)}</span>` : ''}</div>`).join('')
      : `<div class="fac-none">${esc(empty || '')}</div>`;
    list.querySelectorAll('.fac-opt').forEach(el => { el.onclick = () => { closeMenus(); onPick(el.dataset.v); }; });
  }

  // --- symbol dropdown with a search box -------------------------------------------------------------------------------
  const symMenu = $('[data-g="symbols"]');
  const search = symMenu && symMenu.querySelector('.fac-search');
  const symList = symMenu && symMenu.querySelector('.fac-list');
  let active = -1;
  const isFuture = x => x.asset_class === 'future';
  const TABS = { stocks: 'Stocks', futures: 'Futures' };
  let tab = 'stocks', tabRow = null;         // the open tab; the tab row is made when the list first has a future
  /**
   * The stocks matching the search: those starting with it first, then those containing it (symbol or name). FEATURED
   * lead, in that order, the rest alphabetically.
   */
  function stocks(q) {
    const all = state.symbols.filter(x => !isFuture(x)).map(x => ({ symbol: x.symbol, name: x.name || x.description || '' }))
      .sort((a, b) => featured(a.symbol) - featured(b.symbol) || a.symbol.localeCompare(b.symbol));
    const starts = all.filter(x => x.symbol.toUpperCase().startsWith(q));
    return q ? starts.concat(all.filter(x => !starts.includes(x) && (x.symbol.toUpperCase().includes(q) || x.name.toUpperCase().includes(q)))) : all;
  }
  /**
   * The futures matching the search (by root "ES", symbol "ES=F" or name): by product group (FUTURES_GROUPS' order, then
   * any other), in the list's order inside a group. `head` is what the list shows before a future: its product group's
   * name before the first of each group.
   */
  function futures(q) {
    const at = g => { const i = FUTURES_GROUPS.indexOf(g); return i < 0 ? FUTURES_GROUPS.length : i; };
    const list = state.symbols.filter(isFuture).map(x => ({ symbol: x.symbol, name: x.name || '', group: x.product_group || '' }))
      .filter(x => !q || x.symbol.toUpperCase().includes(q) || x.name.toUpperCase().includes(q))
      .sort((a, b) => at(a.group) - at(b.group));
    list.forEach((x, i) => {
      x.head = x.group && (!i || list[i - 1].group !== x.group) ? `<div class="fac-opt-sub" role="presentation">${esc(x.group)}</div>` : '';
    });
    return list;
  }
  /**
   * What the list shows. A list without a future: the stocks, no tabs. With one: the open tab ("Stocks" or "Futures");
   * a search lists the open tab's matches, then the other tab's under its name, so "es" typed in Stocks also finds ES=F.
   */
  function matches() {
    const q = search.value.trim().toUpperCase();
    if (!state.symbols.some(isFuture)) return stocks(q);
    const lists = { stocks, futures }, other = tab === 'stocks' ? 'futures' : 'stocks';
    const more = q ? lists[other](q) : [];
    if (more.length) more[0].head = `<div class="fac-opt-grp" role="presentation">${TABS[other]}</div>${more[0].head || ''}`;
    return lists[tab](q).concat(more);
  }
  /**
   * The tab row over the search box, only when the list has a future. The open tab is the one in the Tab order (Shift+Tab
   * from the search box); ArrowLeft / ArrowRight on the row open the other tab. A click on a tab gives the focus back to
   * the search box.
   */
  function syncTabs() {
    if (!tabRow) {
      if (!state.symbols.some(isFuture)) return;
      tabRow = document.createElement('div');
      tabRow.className = 'fac-tabs fac-sym-tabs';
      tabRow.setAttribute('role', 'tablist');
      tabRow.innerHTML = Object.keys(TABS).map(t => `<button type="button" role="tab" data-tab="${t}">${TABS[t]}</button>`).join('');
      tabRow.onclick = e => {
        const b = e.target.closest('[data-tab]');
        if (b) { tab = b.dataset.tab; renderSymbols(); search.focus(); }
      };
      tabRow.onkeydown = e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        tab = tab === 'stocks' ? 'futures' : 'stocks';
        renderSymbols();
        tabRow.querySelector('.on').focus();
      };
      search.before(tabRow);
    }
    for (const b of tabRow.children) {
      const on = b.dataset.tab === tab;
      b.classList.toggle('on', on); b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1;
    }
  }
  function renderSymbols() {
    syncTabs();
    const found = matches();
    fillList(symList, found.map(x => [x.symbol, x.symbol, x.name, x.head]), v => v === state.symbol, v => view.api.setSymbol(v), 'No symbols match');
    active = found.length ? 0 : -1;
    markActive();
  }
  function markActive() {
    symList.querySelectorAll('.fac-opt').forEach(el => el.classList.toggle('active', +el.dataset.i === active));
    const el = symList.querySelector('.fac-opt.active');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }
  function openSymbols() {
    search.value = '';
    tab = view.future() ? 'futures' : 'stocks';
    renderSymbols();
    const at = symList.querySelector('.fac-opt.on');
    if (at) { active = +at.dataset.i; markActive(); }
    search.focus();
  }
  if (search) {
    search.oninput = renderSymbols;
    search.onkeydown = e => {
      const n = symList.querySelectorAll('.fac-opt').length;
      if (e.key === 'ArrowDown' && n) { e.preventDefault(); active = (active + 1) % n; markActive(); }
      else if (e.key === 'ArrowUp' && n) { e.preventDefault(); active = (active - 1 + n) % n; markActive(); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        const el = symList.querySelector('.fac-opt.active');
        if (el) el.click();
      }
    };
  }

  // --- Chart type menu (next to Indicators) and the price scale's % log auto (time bar), like TradingView ------------------
  const typeMenu = $('[data-g="type"]');
  for (const list of [symList, $('[data-g="res"] .fac-list'), typeMenu && typeMenu.querySelector('.fac-list')]) listKeys(list);
  /** scaleOnly: just the % log auto buttons (the reader dragged or zoomed the chart). */
  function renderDisplay(scaleOnly) {
    if (typeMenu && !scaleOnly) {
      const t = state.view.chartType, label = (CHART_TYPES.find(x => x[0] === t) || CHART_TYPES[0])[1];
      typeMenu.querySelector('.fac-dd-val').innerHTML = TYPE_ICONS[t] || TYPE_ICONS.candles;
      typeMenu.querySelector('button').title = 'Chart type: ' + label;
      const list = typeMenu.querySelector('.fac-list');
      list.innerHTML = CHART_TYPES.map(([v, l]) => `<div class="fac-opt${v === t ? ' on' : ''}" role="option" aria-selected="${v === t}" tabindex="${v === t ? 0 : -1}" data-v="${v}">`
        + `<span class="fac-type-opt">${TYPE_ICONS[v]}${esc(l)}</span></div>`).join('');
      list.querySelectorAll('.fac-opt').forEach(el => { el.onclick = () => { closeMenus(); view.applySetting('chartType', el.dataset.v); }; });
    }
    if (view.scaleAuto) state.view.autoScale = view.scaleAuto();
    const mode = state.view.scaleMode;
    buttons('scale', [['%', 'percent', 'Percent scale'], ['log', 'log', 'Logarithmic scale'],
      ['auto', 'auto', 'Auto scale: the price scale fits the bars']],
    v => (v === 'auto' ? !!state.view.autoScale : v === mode),
    v => (v === 'auto' ? view.applySetting('autoScale', !state.view.autoScale) : view.applySetting('scaleMode', v === mode ? 'normal' : v)));
  }

  // --- Settings ----------------------------------------------------------------------------------------------------------
  const settings = $('.fac-settings');
  const PICKS = ['scaleMode', 'scaleSide', 'crosshair'];
  const SWITCHES = ['autoScale', 'invert', 'volume', 'grid', 'legend', 'priceLine', 'priceLabel', 'watermark'];
  function syncSettings() {
    if (!settings) return;
    // Dragging the price scale turns lightweight-charts' auto scale off: the switch shows what the chart does now.
    if (view.scaleAuto) state.view.autoScale = view.scaleAuto();
    settings.querySelector('[data-s="theme"]').value = o.theme;
    for (const k of PICKS) settings.querySelector(`[data-s="${k}"]`).value = state.view[k];
    for (const k of SWITCHES) settings.querySelector(`[data-s="${k}"]`).checked = !!state.view[k];
  }
  if (settings) {
    settings.querySelector('[data-s="theme"]').onchange = e => view.api.setTheme(e.target.value);
    for (const k of PICKS) settings.querySelector(`[data-s="${k}"]`).onchange = e => view.applySetting(k, e.target.value);
    for (const k of SWITCHES)
      settings.querySelector(`[data-s="${k}"]`).onchange = e => view.applySetting(k, e.target.checked);
  }

  // --- Fullscreen and screenshot ------------------------------------------------------------------------------------------
  const fsBtn = $('[data-a="fullscreen"]');
  function syncFullscreen() {
    if (!root.isConnected) { detach(); return; }
    if (!fsBtn) return;
    const frame = view.frame(), on = fullscreenElement() === frame;
    frame.classList.toggle('fac-fullscreen', on);
    fsBtn.innerHTML = on ? ICONS.exitFullscreen : ICONS.fullscreen;
    fsBtn.title = on ? 'Exit fullscreen' : 'Fullscreen';
    fsBtn.setAttribute('aria-label', fsBtn.title);
  }
  if (fsBtn) {
    // No fullscreen (an iframe without allow="fullscreen", iPhone Safari): no button.
    if (!fullscreenEnabled()) fsBtn.hidden = true;
    fsBtn.onclick = () => {
      closeMenus();
      const frame = view.frame();
      const p = fullscreenElement() === frame ? (document.exitFullscreen || document.webkitExitFullscreen).call(document)
        : (frame.requestFullscreen || frame.webkitRequestFullscreen).call(frame);
      if (p && p.catch) p.catch(() => {});
    };
    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('webkitfullscreenchange', syncFullscreen);
  }
  const shotBtn = $('[data-a="screenshot"]');
  if (shotBtn) shotBtn.onclick = () => { closeMenus(); view.screenshot(); };

  // --- Live or delayed data: the live lane's welcome says which; without it, a reader with no key reads delayed data ---------
  const feed = $('.fac-feed');
  function renderFeed() {
    if (!feed) return;
    // A future has no live lane: what a stock's connection said is not shown for it.
    const f = (!view.future() && state.feed) || (state.answered && state.noKey ? { mode: 'delayed', delay: null } : null);
    feed.hidden = !f;
    if (!f) return;
    const delayed = f.mode === 'delayed';
    feed.className = `fac-feed ${delayed ? 'fac-delayed' : 'fac-live'}`;
    feed.textContent = delayed ? (f.delay ? `${f.delay} min delayed` : 'Delayed') : 'Live';
    feed.title = delayed ? `Prices are ${f.delay ? `${f.delay} minutes ` : ''}behind the market.` : 'Live prices';
  }

  // --- Sign up (no plan) or the plan's name ------------------------------------------------------------------------------
  const account = $('.fac-account');
  /** Shown once the first load answered (a member's plan comes with it), so a member never sees "Sign up" flash. */
  function renderAccount() {
    renderFeed();
    syncReady();
    if (!account || !state.answered) return;
    // Without a key (signed out) "Sign up", even when the chart API names a plan for the keyless answer ("free").
    const plan = state.plan != null && !state.noKey ? String(state.plan).toLowerCase() : null;
    if (plan) {
      account.className = 'fac-account fac-tier';
      account.textContent = PLAN_NAMES[plan] || state.plan;
      account.title = `Your plan: ${PLAN_NAMES[plan] || state.plan}`;
      account.href = view.upgradeHref('account');
      account.setAttribute('data-fac-cta', 'upgrade'); account.setAttribute('data-fac-content', 'account');
    } else {
      account.className = 'fac-account fac-signup';
      account.textContent = 'Sign up';
      account.title = 'Create a free FlashAlpha account';
      account.href = view.signupHref();
      account.setAttribute('data-fac-cta', 'signup'); account.setAttribute('data-fac-content', 'toolbar');
    }
    account.hidden = false;
  }

  function render() {
    const api = view.api;
    if (symMenu) {
      symMenu.querySelector('.fac-dd-val').textContent = state.symbol || 'Symbol';
      if (symMenu.classList.contains('open')) renderSymbols();
    }
    const resMenu = $('[data-g="res"]');
    if (resMenu) {
      resMenu.querySelector('.fac-dd-val').textContent = state.res;
      fillList(resMenu.querySelector('.fac-list'), RESOLUTIONS.map(r => [r, RES_LABELS[r] || r, r]), v => v === state.res, v => api.setResolution(v));
    }
    buttons('range', RANGES.filter(([, d]) => d <= (MAX_DAYS[state.res] || d)), v => v === state.days, v => api.setRange(v));
    buttons('session', [['RTH', 'rth', 'Regular trading hours: 9:30 to 16:00 ET'],
      ['ETH', 'eth', 'Extended trading hours: adds pre-market and after-hours']], v => v === o.session, v => api.setSession(v));
    // A future: one CME session (no RTH / ETH switch). Without options data also no plugin controls and no levels note; its
    // Indicators menu lists the indicators of the symbol (view.groups).
    const session = $('[data-g="session"]');
    if (session) session.classList.toggle('fac-off', view.future());
    for (const el of [$('.fac-note'), ...toolbarControls]) if (el) el.classList.toggle('fac-off', view.plainFuture());
    const indMenu = $('.fac-ind-menu');
    if (indMenu) indMenu.classList.toggle('fac-off', !view.groups.length);
    if (view.indicators) view.indicators.render();
    if (view.guide) view.guide.render();
    renderDisplay();
    renderAccount();
  }

  syncReady();                               // waiting until the first load answers (renderAccount syncs again then)

  /** The document's listeners off: on destroy, or once the chart left the page without it (a single-page app). */
  function detach() {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('fullscreenchange', syncFullscreen);
    document.removeEventListener('webkitfullscreenchange', syncFullscreen);
  }

  return {
    addControl,
    placeControls,
    render,
    renderAccount,
    renderDisplay,
    destroy() {
      detach();
      // Only a chart in fullscreen itself leaves it: a chart dropped from a group in fullscreen (the group's frame) does not.
      if (view.frame() === root && fullscreenElement() === root) {
        const p = (document.exitFullscreen || document.webkitExitFullscreen).call(document);
        if (p && p.catch) p.catch(() => {});
      }
      clearInterval(clockTimer);
    },
  };
}
