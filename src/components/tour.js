import { global } from '../env.js';
import { esc, rendered } from '../util.js';

/**
 * The tour for a first-time reader: once the chart shows its first bars, a small card at the bottom left offers it ("Take
 * the tour" / "Not now"). The offer shows once per browser (localStorage TOUR_KEY, every chart on every page of the site),
 * once per page whatever the number of charts on it, and never with storage off (it could not stay "once"), on a chart of a
 * group that is not on screen, on a chart the page does not show (display: none on it or around it, e.g. in a page tab
 * that is not open: the chart offers it once it shows, see drawn), without the toolbar or the indicators (controls, exposure false) or with options.guide false.
 * The tour: up to five steps, each pointing at the control it is about (ringed), in a box beside it: symbol and interval,
 * Indicators (with "Turn on GEX Levels" in place), the legend and its ⓘ, Alert, the "?" chart guide. Back / Next / Done,
 * × or Escape leaves it. The chart stays usable under it. On a future (no options data) the Indicators step names VWAP
 * and turns nothing on, and the other texts name no level.
 * Measured with `flashalpha:guide` events (view.track): tour_offer, tour_offer_dismiss { how }, tour_start, tour_step
 * { step, id, steps }, tour_exit { step, id, steps, how } (where readers leave), tour_done { steps }, turn_on { from: 'tour' }.
 */

/** The localStorage key that marks the offer as made. */
export const TOUR_KEY = 'tradingview-gex-flashalpha:tour';
/** The wait after the first bars are drawn before the offer shows (the reader sees the chart first); tests set it to 0. */
export const tourTiming = { delay: 1500 };
/** One offer per page. */
let offeredOnPage = false;
/** Tests: as if the page had just loaded. */
export const resetTourPage = () => { offeredOnPage = false; };

export function createTour(view) {
  const { o, root, $ } = view;
  const usable = !!(o.controls && o.exposure && o.guide !== false);
  let timer = null, offerEl = null, pop = null, steps = [], at = -1, target = null, back = null;

  const storage = () => { try { return o.storage === false ? null : global.localStorage; } catch (e) { return null; } };
  /** True while this browser has not had the offer yet (and can remember that it had it). */
  function fresh() {
    const s = storage();
    if (!s) return false;
    try { return s.getItem(TOUR_KEY) == null; } catch (e) { return false; }
  }
  /** Marks the offer as made; false when that cannot be kept (the offer would come back on every page). */
  function markOffered() {
    const s = storage();
    try { s.setItem(TOUR_KEY, JSON.stringify({ offered: new Date().toISOString() })); return s.getItem(TOUR_KEY) != null; } catch (e) { return false; }
  }

  /** The chart drew bars, or its size changed (e.g. its page tab opened): the offer, after a moment, to a first-time reader. */
  function drawn() {
    if (!usable || offeredOnPage || timer || offerEl || pop || !fresh()) return;
    timer = setTimeout(() => { timer = null; offer(); }, tourTiming.delay);
  }
  function offer() {
    if (offeredOnPage || pop || !root.isConnected || view.hidden() || !rendered(root) || (view.guide && view.guide.isOpen) || !fresh() || !markOffered()) return;
    const body = $('.fac-body');
    if (!body) return;
    offeredOnPage = true;
    offerEl = document.createElement('div');
    offerEl.className = 'fac-tour-offer';
    offerEl.setAttribute('role', 'dialog');
    offerEl.setAttribute('aria-label', 'Chart tour');
    offerEl.innerHTML = '<button type="button" class="fac-icon fac-tour-x" data-tour="close" title="Close" aria-label="Close">×</button>'
      + `<b>New to this chart?</b><span>A 1-minute tour: ${view.plainFuture() ? 'the toolbar and the legend' : 'the toolbar, the indicators and the legend'}.</span>`
      + '<div class="fac-tour-btns"><button type="button" class="fac-primary" data-tour="start">Take the tour</button>'
      + '<button type="button" data-tour="later">Not now</button></div>';
    offerEl.addEventListener('click', e => {
      const b = e.target.closest && e.target.closest('[data-tour]');
      if (!b) return;
      const act = b.dataset.tour;
      removeOffer();
      if (act === 'start') start('offer');
      else view.track('tour_offer_dismiss', { how: act === 'later' ? 'not_now' : 'close' });
    });
    body.appendChild(offerEl);
    view.track('tour_offer');
  }
  function removeOffer() { if (offerEl) { offerEl.remove(); offerEl = null; } }

  /** GEX Levels, the core indicator the Indicators step turns on. */
  const core = () => view.groups.find(g => g.plugins.includes(view.corePlugin));
  const STEPS = [
    { id: 'symbol', el: () => $('.fac-dd[data-g="symbols"] > .fac-dd-btn') || $('.fac-dd[data-g="res"] > .fac-dd-btn'),
      title: o.symbolButtons ? 'Symbol and interval' : 'Interval',
      text: o.symbolButtons ? 'Search a stock or an index here, then pick the bar size beside it: 1 minute to 1 week.'
        : 'Pick the bar size: 1 minute to 1 week.' },
    { id: 'indicators', el: () => $('.fac-ind-menu > button'), title: 'Indicators', action: true,
      text: 'ƒx Indicators turns on what the chart draws from options data. Start with GEX Levels: the call wall, the put wall '
        + 'and the gamma flip.',
      future: 'ƒx Indicators has VWAP: the average price of the session, weighted by volume.' },
    { id: 'legend', el: () => $('.fac-legend'), title: 'Legend',
      text: 'The values at the bar under your cursor, one line per indicator. Hover or tap ⓘ next to a name for what it shows.',
      future: 'The values at the bar under your cursor.' },
    { id: 'alert', el: () => $('.fac-alerts > button'), title: 'Alerts',
      text: 'Get told when the price crosses a level or a price you set, while the chart is open.',
      future: 'Get told when the price crosses a price you set, while the chart is open.' },
    { id: 'guide', el: () => $('[data-a="guide"]'), title: 'Chart guide',
      text: 'Every indicator explained, and what each control does. Open it any time.',
      future: 'What each control does. Open it any time.' },
  ];
  const shown = el => !!el && !el.closest('[hidden], .fac-off');

  /** The Indicators step's action: turn on GEX Levels in place, it is on, or the plan it needs. */
  function actionHtml() {
    const g = core();
    if (!g) return '';
    if (g.layers.every(([k]) => view.locked(k))) {
      const [k] = g.layers[0];
      return `<span class="fac-tour-note">🔒 ${esc(g.name)} needs a plan. <a href="${esc(view.upgradeHref(k))}" ${view.ctaAttrs('tour')} `
        + 'target="_blank" rel="noopener">See plans</a></span>';
    }
    if (view.groupOn(g)) return `<span class="fac-tour-note">✓ ${esc(g.name)} is on.</span>`;
    return `<button type="button" class="fac-tour-act" data-tour="turnon">Turn on ${esc(g.name)}</button>`;
  }

  /**
   * The chart (and its group) is a stacking context of its own (styles.css: isolation), which would keep the tour's box,
   * fixed over the whole page, under the page's own layers: lifted while the tour is open.
   */
  let lifted = [];
  function touring(on) {
    if (on) lifted = [root, view.frame()].filter(Boolean);
    for (const el of lifted) el.classList.toggle('fac-touring', on);
    if (!on) lifted = [];
  }

  function start(from) {
    if (pop) return;
    removeOffer();
    if (view.guide) view.guide.close();
    view.closeMenus();
    steps = STEPS.filter(s => shown(s.el()));
    if (!steps.length) return;
    back = document.activeElement;
    pop = document.createElement('div');
    pop.className = 'fac-tour';
    pop.setAttribute('role', 'dialog');
    pop.addEventListener('click', onClick);
    touring(true);
    root.appendChild(pop);
    global.addEventListener('resize', place);
    global.addEventListener('scroll', place, true);
    root.ownerDocument.addEventListener('keydown', onKey);
    view.track('tour_start', { from, steps: steps.length });
    show(0);
  }
  function show(i) {
    at = i;
    const s = steps[i], n = steps.length, last = i === n - 1;
    if (target) target.classList.remove('fac-tour-target');
    target = s.el();
    if (target) target.classList.add('fac-tour-target');
    pop.setAttribute('aria-label', `Chart tour, step ${i + 1} of ${n}`);
    pop.innerHTML = `<div class="fac-tour-head"><span class="fac-tour-n">${i + 1} / ${n}</span>`
      + '<button type="button" class="fac-icon fac-tour-x" data-tour="close" title="Close the tour" aria-label="Close the tour">×</button></div>'
      + `<b class="fac-tour-ttl">${esc(s.title)}</b><p>${esc((view.plainFuture() && s.future) || s.text)}</p>${s.action ? actionHtml() : ''}`
      + `<div class="fac-tour-btns">${i ? '<button type="button" data-tour="back">Back</button>' : ''}<span class="fac-spacer"></span>`
      + `<button type="button" class="fac-primary" data-tour="next">${last ? 'Done' : 'Next'}</button></div>`;
    place();
    const next = pop.querySelector('[data-tour="next"]');
    if (next) next.focus();
    view.track('tour_step', { step: i + 1, id: s.id, steps: n });
  }
  /** The box below its control (above it when there is no room), inside the window. */
  function place() {
    if (!pop) return;
    const el = steps[at] && steps[at].el();
    if (el && el !== target) { if (target) target.classList.remove('fac-tour-target'); target = el; el.classList.add('fac-tour-target'); }
    if (!el || typeof el.getBoundingClientRect !== 'function') return;
    const r = el.getBoundingClientRect(), vw = global.innerWidth || 0, vh = global.innerHeight || 0;
    const w = pop.offsetWidth || 280, h = pop.offsetHeight || 0, gap = 10;
    let top = r.bottom + gap;
    if (vh && top + h > vh - 8 && r.top - gap - h >= 8) top = r.top - gap - h;
    const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, (vw || w + 16) - w - 8));
    pop.style.top = `${Math.round(Math.max(8, top))}px`;
    pop.style.left = `${Math.round(left)}px`;
  }
  function onClick(e) {
    const b = e.target.closest && e.target.closest('[data-tour]');
    if (!b) return;
    const act = b.dataset.tour;
    if (act === 'close') end('exit', 'close');
    else if (act === 'back' && at > 0) show(at - 1);
    else if (act === 'next') { if (at === steps.length - 1) end('done'); else show(at + 1); }
    else if (act === 'turnon') {
      const g = core();
      if (!g) return;
      view.track('turn_on', { indicator: g.name, from: 'tour' });
      Promise.resolve(view.setGroup(g, true)).then(() => { if (pop && steps[at].id === 'indicators') show(at); });
    }
  }
  function onKey(e) { if (e.key === 'Escape' && pop) { e.stopPropagation(); end('exit', 'escape'); } }
  /**
   * Leaves the tour: done (the last step's Done) or exit (× or Escape, at the step shown); quiet: no event (destroy). The
   * focus, when it was in the tour, goes back to where it was when the tour started (else to the "?" chart guide).
   */
  function end(kind, how, quiet) {
    if (!pop) return;
    const s = steps[at] || {}, n = steps.length;
    if (!quiet) view.track(kind === 'done' ? 'tour_done' : 'tour_exit', kind === 'done' ? { steps: n } : { step: at + 1, id: s.id, steps: n, how });
    if (target) target.classList.remove('fac-tour-target');
    target = null;
    const f = document.activeElement, had = !quiet && (!f || f === document.body || pop.contains(f));
    pop.remove();
    touring(false);
    pop = null; steps = []; at = -1;
    global.removeEventListener('resize', place);
    global.removeEventListener('scroll', place, true);
    root.ownerDocument.removeEventListener('keydown', onKey);
    const to = back && back !== document.body && back.isConnected ? back : $('[data-a="guide"]');
    back = null;
    if (had && to && typeof to.focus === 'function') to.focus();
  }

  return {
    drawn,
    /** Starts the tour (from: what started it, for the events). */
    start,
    get isOpen() { return !!pop; },
    destroy() { clearTimeout(timer); timer = null; removeOffer(); end('exit', 'destroy', true); },
  };
}
