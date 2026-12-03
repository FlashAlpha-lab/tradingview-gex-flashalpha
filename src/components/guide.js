import { PLAN_NAMES } from '../constants.js';
import { planRank } from '../plans.js';
import { esc } from '../util.js';
import { keepFocus } from './layout.js';

/**
 * The chart's help, in three places, from one text per indicator (a plugin's `guide`, see docs/plugins.md):
 *   1. the Indicators menu: an ⓘ beside the indicator's name that opens its card in the guide panel;
 *   2. the ⓘ on the indicator's legend line: `what`, "How to read" (`read`), `caveat`, what the plugin says about the
 *      data in view (its { info } parts), and "Learn more ↗" (`docs`);
 *   3. the guide panel (the toolbar's "?"; options.guide: false leaves it out): Quick start, a card per indicator, the
 *      toolbar's controls.
 * Measured with `flashalpha:guide` events (view.track): guide_open { from: 'toolbar' | 'menu', indicator }, turn_on /
 * turn_off { indicator, from: 'guide' }, learn_more { indicator, from: 'legend' | 'guide', href }; the legend sends
 * info_open, the tour its own (components/tour.js).
 * A guide: { summary, what, read: [lines], caveat, docs (a URL) }, every field optional.
 */

/**
 * Adds the `guide` of a plugin to its indicators (`guides`: { indicator name: guide }). Several plugins can fill one
 * indicator's guide (a plugin joining the core "GEX Levels" adds its lines): the first plugin's fields win, `read` lines add up.
 */
export function addGuides(groups, guides) {
  if (!guides || typeof guides !== 'object') return;
  for (const [name, gd] of Object.entries(guides)) {
    const g = groups.find(x => x.name === name);
    if (!g || !gd || typeof gd !== 'object') continue;
    const into = g.guide || (g.guide = { read: [] });
    for (const k of ['summary', 'what', 'caveat', 'docs']) if (into[k] == null && gd[k] != null) into[k] = String(gd[k]);
    if (Array.isArray(gd.read)) into.read.push(...gd.read.map(String));
  }
}

/** The "How to read" lines as a list. */
const readList = read => read && read.length
  ? `<span class="fac-gd-h">How to read</span><span class="fac-gd-list">${read.map(l => `<span>${esc(l)}</span>`).join('')}</span>` : '';
/** The guide's docs link (new tab). */
const docsLink = (gd, cls) => gd.docs ? `<a class="${cls}" href="${esc(gd.docs)}" target="_blank" rel="noopener">Learn more ↗</a>` : '';

/**
 * The text of an indicator's ⓘ: what it is, how to read it, its caveat, then `live` (what the plugins say about the data in
 * view, e.g. the scale or this session's volatility) under "In view", and the docs link.
 */
export function tipHtml(gd, live = []) {
  const now = live.filter(Boolean);
  return (gd.what ? `<span class="fac-gd-what">${esc(gd.what)}</span>` : '')
    + readList(gd.read)
    + (gd.caveat ? `<span class="fac-gd-note">${esc(gd.caveat)}</span>` : '')
    + (now.length ? `<span class="fac-gd-h">In view</span><span class="fac-gd-live">${now.map(esc).join('\n')}</span>` : '')
    + docsLink(gd, 'fac-tip-more');
}

/**
 * The guide panel: docked over the right of the chart's body (full width on phones), the chart still usable beside it.
 * Opened by the toolbar's "?" (open()) or by an indicator's ⓘ in the Indicators menu (open(indicator id): its card).
 * Escape or × closes it, and, like the toolbar's menus, a click outside it (on the chart, another toolbar button or menu,
 * anywhere on the page) or the focus leaving it (Tab). Drawn again on every open, so the indicators' state (on, locked) is
 * the current one.
 */
export function createGuide(view) {
  const { $, o, root } = view;
  const panel = $('.fac-guide');
  const btn = $('[data-a="guide"]');
  // "Learn more ↗" (an ⓘ on the legend, or a card in the guide), with or without the panel: learn_more { indicator, from }.
  root.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a.fac-tip-more, a.fac-gd-more');
    if (!a) return;
    const tip = a.closest('.fac-lg-info'), card = a.closest('[data-gd-ind]');
    const g = card && view.groups.find(x => x.id === card.dataset.gdInd);
    view.track('learn_more', { indicator: tip ? tip.dataset.about || null : g ? g.name : null, from: tip ? 'legend' : 'guide', href: a.href });
  });
  if (!panel) return { open() {}, close() {}, render() {}, outsideClick() {}, get isOpen() { return false; } };
  let tab = 'start', focus = null;

  const planName = p => PLAN_NAMES[p] || p;
  /** The indicators are part of the help: those of the symbol on screen (a future has VWAP and Open interest, no options data). */
  const withIndicators = () => !!o.exposure && view.groups.length > 0;
  /** Quick start: five steps, those the chart's options leave out skipped. */
  function startTab() {
    const ind = withIndicators();
    const steps = [
      [o.symbolButtons ? 'Pick a symbol and an interval' : 'Pick an interval', 'At the top left of the toolbar.'],
      ind && ['Turn on an indicator', view.plainFuture() ? 'ƒx Indicators: VWAP, the average price of the session weighted by volume. On daily charts: Open interest.'
        : 'ƒx Indicators. Start with GEX Levels: the call wall, the put wall and the gamma flip.'],
      ['Read the legend', 'Top left: the values at the bar under your cursor.' + (view.plainFuture() ? '' : ' Hover or tap ⓘ next to an indicator\'s name for what it shows.')],
      ['Move around', 'Drag to scroll, wheel or pinch to zoom. The buttons under the chart pick a range.'],
      o.alerts !== false && ['Set an alert', view.plainFuture() ? 'Alert: get told when the price crosses a price you set, while the chart is open.'
        : 'Alert: get told when the price crosses a level, while the chart is open.'],
    ].filter(Boolean);
    return `<ol class="fac-gd-steps">${steps.map(([t, d]) => `<li><b>${esc(t)}</b><span>${esc(d)}</span></li>`).join('')}</ol>`
      + (ind && view.groups.some(g => g.guide) ? '<button type="button" class="fac-gd-link" data-gd-tab="ind">What each indicator shows →</button>' : '');
  }
  /** An indicator's switch on its card: Turn on / Turn off, or the plan it needs (every layer locked: the upgrade link). */
  function cardAction(g) {
    const open = g.layers.filter(([k]) => !view.locked(k));
    if (!open.length) {
      const [k] = g.layers.slice().sort(([a], [b]) => planRank(view.planOf(a)) - planRank(view.planOf(b)))[0] || [];
      if (k == null) return '';
      return `<a class="fac-gd-act fac-lock" href="${esc(view.upgradeHref(k))}" ${view.ctaAttrs(k)} target="_blank" rel="noopener">🔒 ${esc(planName(view.planOf(k)))}</a>`;
    }
    const on = view.groupOn(g);
    return `<button type="button" class="fac-gd-act${on ? ' on' : ''}" data-gd-toggle="${esc(g.id)}">${on ? 'Turn off' : 'Turn on'}</button>`;
  }
  function indTab() {
    const cards = view.groups.filter(g => g.guide).map(g => {
      const gd = g.guide;
      return `<section class="fac-gd-card" data-gd-ind="${esc(g.id)}"><div class="fac-gd-card-head"><b>${esc(g.name)}</b>${cardAction(g)}</div>`
        + (gd.what ? `<span class="fac-gd-what">${esc(gd.what)}</span>` : gd.summary ? `<span class="fac-gd-what">${esc(gd.summary)}</span>` : '')
        + readList(gd.read) + (gd.caveat ? `<span class="fac-gd-note">${esc(gd.caveat)}</span>` : '')
        + docsLink(gd, 'fac-gd-more') + '</section>';
    });
    return cards.length ? cards.join('') : '<div class="fac-none">No indicators.</div>';
  }
  /** The controls the chart shows, top toolbar then the time bar. */
  function barTab() {
    const fut = view.future();
    const rows = [
      o.symbolButtons && ['Symbol', 'Search and switch the symbol.'],
      ['Interval', '1 minute to 1 week per bar.'],
      ['Chart type', 'Candles, bars, line, area, Heikin Ashi…'],
      withIndicators() && ['ƒx Indicators', view.plainFuture() ? 'Turn VWAP or Open interest on or off. ⚙ sets its style.'
        : 'Turn indicators on or off. ⚙ sets an indicator\'s inputs and style; 🔒 needs a higher plan.'],
      o.alerts !== false && ['Alert', view.plainFuture() ? 'A notice when the price crosses a price you set.' : 'A notice when the price crosses a level or a price you set.'],
      o.layoutMenu && ['Layout', 'One to four charts side by side.'],
      ['Settings', 'Theme, price scale, crosshair, what the legend shows.'],
      ['Fullscreen · Screenshot', 'Fill the screen; save the chart as a picture.'],
      !fut && ['Live / Delayed', 'Whether the prices are live or behind the market.'],
      !view.plainFuture() && ['Legend', 'Hover an indicator\'s name for hide, options and remove; ⓘ for what it shows.'],
      ['Under the chart', fut ? 'Range (1D to 1Y), ET clock, % / log / auto price scale.'
        : 'Range (1D to 1Y), session (regular or extended hours), ET clock, % / log / auto price scale.'],
    ].filter(Boolean);
    return `<dl class="fac-gd-bar">${rows.map(([t, d]) => `<dt>${esc(t)}</dt><dd>${esc(d)}</dd>`).join('')}</dl>`;
  }

  function render() {
    if (panel.hidden) return;
    keepFocus(panel, draw);                  // e.g. Turn on / Turn off: the panel drawn again, its focus kept (Escape closes it)
  }
  function draw() {
    const tabs = [['start', 'Quick start'], withIndicators() && ['ind', 'Indicators'], ['bar', 'Toolbar']].filter(Boolean);
    if (!tabs.some(([t]) => t === tab)) tab = 'start';
    const scroll = panel.querySelector('.fac-gd-body');
    const top = scroll ? scroll.scrollTop : 0;
    panel.innerHTML = `<div class="fac-gd-head"><b>Chart guide</b>`
      + '<button type="button" class="fac-icon" data-gd-x title="Close" aria-label="Close the chart guide">×</button></div>'
      + `<div class="fac-tabs" role="tablist">${tabs.map(([t, l]) => `<button type="button" role="tab" data-gd-tab="${t}" aria-selected="${t === tab}" class="${t === tab ? 'on' : ''}">${l}</button>`).join('')}</div>`
      + `<div class="fac-gd-body" role="tabpanel">${tab === 'ind' ? indTab() : tab === 'bar' ? barTab() : startTab()}</div>`;
    const body = panel.querySelector('.fac-gd-body');
    if (focus) {
      const card = body.querySelector(`[data-gd-ind="${focus}"]`);
      if (card) { card.classList.add('fac-gd-focus'); if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'start' }); }
      focus = null;
    } else body.scrollTop = top;
  }

  panel.addEventListener('click', e => {
    const t = e.target.closest ? e.target : null;
    if (!t) return;
    if (t.closest('[data-gd-x]')) { close(); return; }
    const tb = t.closest('[data-gd-tab]');
    if (tb) { tab = tb.dataset.gdTab; render(); const b = panel.querySelector(`.fac-tabs [data-gd-tab="${tab}"]`); if (b) b.focus(); return; }
    const tg = t.closest('[data-gd-toggle]');
    if (tg) {
      const g = view.groups.find(x => x.id === tg.dataset.gdToggle);
      if (g) {
        const on = !view.groupOn(g);
        view.track(on ? 'turn_on' : 'turn_off', { indicator: g.name, from: 'guide' });
        Promise.resolve(view.setGroup(g, on)).then(render, render);
      }
    }
  });
  panel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  // Tab (or a click) moved the focus out of it, to something other than its "?" button.
  panel.addEventListener('focusout', e => {
    const to = e.relatedTarget;
    if (!panel.hidden && to && !panel.contains(to) && to !== btn) close(false);
  });
  /** The click that opened the panel (an indicator's ⓘ in the Indicators menu): it does not close it on its way up. */
  let openedBy = null;
  /**
   * A click on the page (the toolbar's document listener passes them all, with the click's path: a click in the panel can
   * draw it again before the click gets there): one outside the panel and its "?" button closes it.
   */
  function outsideClick(e, path) {
    if (panel.hidden || e === openedBy) return;
    if (!path.includes(panel) && !(btn && path.includes(btn))) close(false);
  }

  /**
   * Opens the panel: from the toolbar's "?" (no id), or at indicator `id`'s card from its ⓘ in the Indicators menu.
   * `event`: the click that opened it.
   */
  function open(id, event) {
    openedBy = event || null;
    view.closeMenus();
    const g = id && view.groups.find(x => x.id === id);
    view.track('guide_open', g ? { from: 'menu', indicator: g.name } : { from: 'toolbar' });
    if (id) { tab = 'ind'; focus = id; }
    panel.hidden = false;
    root.classList.add('fac-gd-open');
    if (btn) btn.setAttribute('aria-expanded', 'true');
    render();
    const first = panel.querySelector('.fac-tabs .on') || panel.querySelector('[data-gd-x]');
    if (first) first.focus();
  }
  /** refocus: the focus back on the "?" (× or Escape); not after a click or Tab elsewhere, which put it where it is. */
  function close(refocus = true) {
    if (panel.hidden) return;
    panel.hidden = true;
    root.classList.remove('fac-gd-open');
    if (btn) { btn.setAttribute('aria-expanded', 'false'); if (refocus) btn.focus(); }
  }
  if (btn) btn.onclick = () => (panel.hidden ? open() : close());

  return {
    open, close,
    /** Drawn again while open (the plan or the layers changed). */
    render,
    get isOpen() { return !panel.hidden; },
    outsideClick,
  };
}
