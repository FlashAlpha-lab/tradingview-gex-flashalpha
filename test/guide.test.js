import { fakeLW, fakeSource, host, observers, tick, window } from './helpers.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mount, registerLayers } from '../src/index.js';
import { TOUR_KEY, resetTourPage, tourTiming } from '../src/components/tour.js';

const open = (el, opts = {}) => mount(el, Object.assign({ symbol: 'SPX', refresh: 0, lightweightCharts: fakeLW(),
  source: fakeSource(), storage: false }, opts));

// A plugin with an indicator of its own (with a guide) that also adds a line to the core's GEX Levels guide, and an
// { info } part about the data in view.
registerLayers({
  indicators: { glow: 'Glow' },
  layers: [['glow', 'Glow']],
  guide: {
    Glow: { summary: 'Glow in one line.', what: 'What Glow is.', read: ['Bright: a lot.'], caveat: 'Intraday only.', docs: 'https://docs.test/glow.md' },
    'GEX Levels': { summary: 'not used: the core\'s wins', read: ['Glow line (pink): added by the plugin.'] },
    Nowhere: { summary: 'no such indicator: left out' },
  },
  attach() {
    return { legendLevels(row, parts, prev, indicator) { if (indicator === 'Glow') parts.push({ info: 'Scale: ±5 in view.', about: 'Glow' }); } };
  },
});

describe('chart guide', () => {
  it('Indicators menu: no summary under an indicator, and an ⓘ that opens its card in the guide', async () => {
    const el = host();
    const chart = open(el);
    await tick();
    const ind = name => [...el.querySelectorAll('.fac-ind')].find(x => x.querySelector('b').textContent === name);
    assert.equal(el.querySelector('.fac-ind-desc'), null, 'no short description in the menu');
    assert.doesNotMatch(ind('GEX Levels').textContent, /Call wall, put wall, gamma flip and max pain/);
    assert.doesNotMatch(ind('Glow').textContent, /Glow in one line\./);
    const about = ind('Glow').querySelector('[data-about]');
    assert.equal(about.getAttribute('aria-label'), 'About Glow');
    about.click();
    const panel = el.querySelector('.fac-guide');
    assert.equal(panel.hidden, false);
    assert.equal(panel.querySelector('.fac-tabs .on').textContent, 'Indicators');
    const card = panel.querySelector('.fac-gd-focus');
    assert.equal(card.querySelector('b').textContent, 'Glow', 'its card, picked out');
    assert.equal(card.querySelector('.fac-gd-more').getAttribute('href'), 'https://docs.test/glow.md');
    chart.destroy();
  });

  it('legend: one ⓘ per indicator with a guide (what, how to read, caveat, in view, Learn more), even with no values', async () => {
    const el = host();
    const chart = open(el, { layers: ['levels', 'glow'] });
    await tick();
    const lineOf = name => [...el.querySelectorAll('.fac-legend .lv')].find(l => l.querySelector('.fac-lg-name').textContent === name);
    const levels = lineOf('GEX Levels');
    assert.equal(levels.querySelectorAll('.fac-lg-info').length, 1);
    assert.equal(levels.children[1].className, 'fac-lg-info', 'right after the name');
    const tip = levels.querySelector('.fac-tip');
    assert.equal(levels.querySelector('.fac-lg-ib').getAttribute('aria-label'), 'About GEX Levels');
    assert.match(tip.querySelector('.fac-gd-what').textContent, /options positioning/);
    const read = [...tip.querySelectorAll('.fac-gd-list > span')].map(x => x.textContent);
    assert.equal(read.length, 5, 'the core\'s four lines and the plugin\'s');
    assert.match(read[0], /^Call wall \(green\)/);
    assert.equal(read.at(-1), 'Glow line (pink): added by the plugin.');
    assert.match(tip.querySelector('.fac-gd-note').textContent, /step in a line/);
    const more = tip.querySelector('a.fac-tip-more');
    assert.equal(more.getAttribute('href'), 'https://flashalpha.com/docs/tradingview-gex-chart/gex-levels');
    assert.equal(more.target, '_blank');
    assert.equal(tip.querySelector('.fac-gd-live'), null, 'nothing in view to say');
    // the plugin's { info } part goes under "In view" in the one ⓘ
    const glow = lineOf('Glow');
    assert.equal(glow.querySelectorAll('.fac-lg-info').length, 1);
    assert.equal(glow.querySelector('.fac-gd-live').textContent, 'Scale: ±5 in view.');
    chart.destroy();
  });

  it('legend ⓘ: a click opens it, a click on its link keeps it open, Escape closes it', async () => {
    const el = host();
    const chart = open(el, { layers: ['levels'] });
    await tick();
    const wrap = () => el.querySelector('.fac-legend .fac-lg-info');
    wrap().querySelector('.fac-lg-ib').click();
    assert.ok(wrap().classList.contains('fac-tip-open'));
    const link = wrap().querySelector('a.fac-tip-more');
    link.addEventListener('click', e => e.preventDefault(), { once: true });       // jsdom: no navigation
    link.click();
    assert.ok(wrap().classList.contains('fac-tip-open'), 'still open');
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
    assert.ok(!wrap().classList.contains('fac-tip-open'));
    chart.destroy();
  });

  it('the "?" button: Quick start, Indicators (turn one on, or the plan it needs), Toolbar; Escape closes it', async () => {
    const el = host();
    const chart = open(el);
    await tick();
    const btn = el.querySelector('[data-a="guide"]'), panel = el.querySelector('.fac-guide');
    assert.equal(panel.hidden, true);
    btn.click();
    assert.equal(panel.hidden, false);
    assert.equal(btn.getAttribute('aria-expanded'), 'true');
    const steps = [...panel.querySelectorAll('.fac-gd-steps li b')].map(x => x.textContent);
    assert.deepEqual(steps, ['Pick a symbol and an interval', 'Turn on an indicator', 'Read the legend', 'Move around', 'Set an alert']);
    panel.querySelector('.fac-gd-link').click();                 // "What each indicator shows →"
    assert.equal(panel.querySelector('.fac-tabs .on').textContent, 'Indicators');
    const card = name => [...panel.querySelectorAll('.fac-gd-card')].find(c => c.querySelector('b').textContent === name);
    assert.deepEqual([...panel.querySelectorAll('.fac-gd-card b')].map(b => b.textContent), ['GEX Levels', 'Glow']);
    assert.equal(card('GEX Levels').querySelectorAll('.fac-gd-list > span').length, 5);
    const on = card('GEX Levels').querySelector('[data-gd-toggle]');
    assert.equal(on.textContent, 'Turn on');
    on.click();
    await tick();
    assert.ok(chart.layers.includes('levels') && chart.layers.includes('maxpain'), 'all its layers on');
    assert.equal(card('GEX Levels').querySelector('[data-gd-toggle]').textContent, 'Turn off');
    [...panel.querySelectorAll('[data-gd-tab]')].find(b => b.textContent === 'Toolbar').click();
    assert.ok([...panel.querySelectorAll('.fac-gd-bar dt')].some(d => d.textContent === 'ƒx Indicators'));
    panel.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(panel.hidden, true);
    assert.equal(btn.getAttribute('aria-expanded'), 'false');
    assert.equal(document.activeElement, btn, 'focus back on the button');
    chart.destroy();
  });

  it('a card whose every layer is above the plan links to the upgrade with that plan', async () => {
    const el = host();
    const keyless = Object.assign(fakeSource(), { bars: () => ({ error: 'api_key_required' }) });
    const chart = open(el, { source: keyless });
    await tick();
    el.querySelector('[data-a="guide"]').click();
    const panel = el.querySelector('.fac-guide');
    [...panel.querySelectorAll('[data-gd-tab]')].find(b => b.textContent === 'Indicators').click();
    const lock = [...panel.querySelectorAll('.fac-gd-card')].find(c => c.querySelector('b').textContent === 'GEX Levels').querySelector('a.fac-lock');
    assert.equal(lock.textContent, '🔒 Basic');
    assert.equal(lock.target, '_blank');
    chart.destroy();
  });

  it('guide: false leaves out the button, the panel and the menu ⓘ (the legend ⓘ stays); alerts: false skips its step', async () => {
    const el = host();
    const chart = open(el, { guide: false, layers: ['levels'] });
    await tick();
    assert.equal(el.querySelector('[data-a="guide"]'), null);
    assert.equal(el.querySelector('.fac-guide'), null);
    assert.equal(el.querySelector('.fac-ind-about'), null);
    assert.ok(el.querySelector('.fac-legend .fac-lg-info a.fac-tip-more'));
    chart.destroy();

    const el2 = host();
    const c2 = open(el2, { alerts: false });
    await tick();
    el2.querySelector('[data-a="guide"]').click();
    assert.ok(![...el2.querySelectorAll('.fac-gd-steps li b')].some(b => b.textContent === 'Set an alert'));
    assert.ok(![...el2.querySelectorAll('.fac-gd-bar dt')].some(d => d.textContent === 'Alert'));
    c2.destroy();
  });
});

/** The `flashalpha:guide` events the chart sends on its container, in order. */
const events = el => { const out = []; el.addEventListener('flashalpha:guide', e => out.push(e.detail)); return out; };
const pick = (list, action) => list.filter(x => x.action === action);

describe('measuring the guide (flashalpha:guide)', () => {
  it('the "?" button, the menu ⓘ, Turn on / off, the legend ⓘ (click, and a hover that stays) and Learn more', async () => {
    const el = host(), ev = events(el);
    const chart = open(el, { layers: ['glow'] });
    await tick();
    el.querySelector('[data-a="guide"]').click();
    assert.deepEqual(pick(ev, 'guide_open'), [{ action: 'guide_open', symbol: 'SPX', from: 'toolbar' }]);
    el.querySelector('[data-gd-x]').click();
    [...el.querySelectorAll('.fac-ind')].find(x => x.querySelector('b').textContent === 'Glow').querySelector('[data-about]').click();
    assert.deepEqual(pick(ev, 'guide_open')[1], { action: 'guide_open', symbol: 'SPX', from: 'menu', indicator: 'Glow' });
    const card = name => [...el.querySelectorAll('.fac-gd-card')].find(c => c.querySelector('b').textContent === name);
    card('GEX Levels').querySelector('[data-gd-toggle]').click();
    await tick();
    card('GEX Levels').querySelector('[data-gd-toggle]').click();
    await tick();
    assert.deepEqual(ev.filter(x => /^turn_/.test(x.action)).map(x => [x.action, x.indicator, x.from]),
      [['turn_on', 'GEX Levels', 'guide'], ['turn_off', 'GEX Levels', 'guide']]);
    // Learn more in a card
    const more = card('Glow').querySelector('a.fac-gd-more');
    more.addEventListener('click', e => e.preventDefault());
    more.click();
    assert.deepEqual(pick(ev, 'learn_more').map(x => [x.indicator, x.from, x.href]), [['Glow', 'guide', 'https://docs.test/glow.md']]);
    el.querySelector('[data-gd-x]').click();
    // the legend's ⓘ: a click, then a hover that stays 600 ms (a pass over it is not counted), then its Learn more
    const info = () => [...el.querySelectorAll('.fac-legend .fac-lg-info')].find(x => x.dataset.about === 'Glow');
    info().querySelector('.fac-lg-ib').click();
    assert.deepEqual(pick(ev, 'info_open').map(x => [x.indicator, x.from, x.how]), [['Glow', 'legend', 'click']]);
    const over = node => node.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }));
    over(info().querySelector('.fac-lg-ib'));
    over(el.querySelector('.fac-canvas'));                     // left at once: not read
    await tick(700);
    assert.equal(pick(ev, 'info_open').length, 1);
    over(info().querySelector('.fac-lg-ib'));
    await tick(700);
    assert.deepEqual(pick(ev, 'info_open')[1], { action: 'info_open', symbol: 'SPX', indicator: 'Glow', from: 'legend', how: 'hover' });
    const tipMore = info().querySelector('a.fac-tip-more');
    tipMore.addEventListener('click', e => e.preventDefault());
    tipMore.click();
    assert.equal(pick(ev, 'learn_more')[1].indicator, 'Glow');
    assert.equal(pick(ev, 'learn_more')[1].from, 'legend');
    chart.destroy();
  });
});

describe('tour for a first-time reader', () => {
  const fresh = () => { window.localStorage.removeItem(TOUR_KEY); resetTourPage(); tourTiming.delay = 0; };
  /** Waits until the offer is on the page (the tour's timer runs after the first bars), at most 2 s; then a moment for a second one. */
  const offered = async () => { for (let i = 0; i < 40 && !document.querySelector('.fac-tour-offer'); i++) await tick(50); await tick(50); };
  /** Long enough for an offer that should not come. */
  const noOffer = () => tick(200);
  const mountStored = (el, opts) => open(el, Object.assign({ storage: true, storageKey: 'guide-test:' + Math.random() }, opts));

  it('is offered once, after the chart shows bars: never again on this browser, never with storage off', async () => {
    fresh();
    const el = host(), ev = events(el);
    const chart = mountStored(el);
    await offered();
    const offer = el.querySelector('.fac-tour-offer');
    assert.ok(offer, 'offered');
    assert.match(offer.textContent, /New to this chart\?/);
    assert.equal(pick(ev, 'tour_offer').length, 1);
    assert.ok(window.localStorage.getItem(TOUR_KEY), 'remembered');
    offer.querySelector('[data-tour="later"]').click();
    assert.equal(el.querySelector('.fac-tour-offer'), null);
    assert.deepEqual(pick(ev, 'tour_offer_dismiss'), [{ action: 'tour_offer_dismiss', symbol: 'SPX', how: 'not_now' }]);
    chart.destroy();
    // the next page: not offered again
    resetTourPage();
    const el2 = host();
    const c2 = mountStored(el2);
    await noOffer();
    assert.equal(el2.querySelector('.fac-tour-offer'), null, 'once per browser');
    c2.destroy();
    // storage off: the chart could not remember, so no offer
    fresh();
    const el3 = host();
    const c3 = open(el3);
    await noOffer();
    assert.equal(el3.querySelector('.fac-tour-offer'), null);
    assert.equal(window.localStorage.getItem(TOUR_KEY), null);
    c3.destroy();
    // two charts on one page: one offer
    fresh();
    const a = host(), b = host();
    const ca = mountStored(a), cb = mountStored(b);
    await offered();
    assert.equal(document.querySelectorAll('.fac-tour-offer').length, 1);
    ca.destroy(); cb.destroy();
  });

  it('a chart the page does not show (a closed page tab) leaves the offer to a chart on screen, and makes it once it shows', async () => {
    fresh();
    const tab = host(); tab.style.display = 'none';
    const hidden = document.createElement('div'); tab.appendChild(hidden);
    const visible = host();
    const ch = mountStored(hidden), cv = mountStored(visible);
    await offered();
    assert.equal(hidden.querySelector('.fac-tour-offer'), null, 'not to the chart in the closed tab');
    assert.ok(visible.querySelector('.fac-tour-offer'), 'to the chart on screen');
    ch.destroy(); cv.destroy();

    // Only a chart in a closed tab: no offer, nothing remembered; the tab opens (its size changes): offered then.
    fresh();
    const tab2 = host(); tab2.hidden = true;
    const inner = document.createElement('div'); tab2.appendChild(inner);
    const first = observers.length;
    const c2 = mountStored(inner);
    await noOffer();
    assert.equal(inner.querySelector('.fac-tour-offer'), null);
    assert.equal(window.localStorage.getItem(TOUR_KEY), null, 'the offer is still to make');
    tab2.hidden = false;
    for (const ob of observers.slice(first)) ob.fn([]);
    await offered();
    assert.ok(inner.querySelector('.fac-tour-offer'), 'offered once the tab shows');
    c2.destroy();
  });

  it('steps through the controls, turns GEX Levels on in place, and says at which step a reader left', async () => {
    fresh();
    const el = host(), ev = events(el);
    const chart = mountStored(el);
    await offered();
    el.querySelector('.fac-tour-offer [data-tour="start"]').click();
    const pop = () => el.querySelector('.fac-tour');
    assert.deepEqual(pick(ev, 'tour_start'), [{ action: 'tour_start', symbol: 'SPX', from: 'offer', steps: 5 }]);
    assert.match(pop().textContent, /^1 \/ 5.*Symbol and interval/);
    assert.ok(el.querySelector('.fac-dd[data-g="symbols"] > .fac-dd-btn').classList.contains('fac-tour-target'), 'its control ringed');
    pop().querySelector('[data-tour="next"]').click();
    assert.match(pop().textContent, /^2 \/ 5.*Indicators/);
    assert.ok(el.querySelector('.fac-ind-menu > button').classList.contains('fac-tour-target'));
    assert.equal(el.querySelectorAll('.fac-tour-target').length, 1, 'one ring at a time');
    pop().querySelector('[data-tour="turnon"]').click();
    await tick();
    assert.ok(chart.layers.includes('levels'), 'GEX Levels on');
    assert.match(pop().textContent, /✓ GEX Levels is on\./);
    assert.deepEqual(pick(ev, 'turn_on').map(x => x.from), ['tour']);
    pop().querySelector('[data-tour="next"]').click();
    assert.match(pop().textContent, /^3 \/ 5.*Legend/);
    pop().querySelector('[data-tour="back"]').click();
    assert.match(pop().textContent, /^2 \/ 5/);
    pop().querySelector('[data-tour="next"]').click();
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
    assert.equal(pop(), null);
    assert.equal(el.querySelector('.fac-tour-target'), null, 'the ring goes with it');
    assert.deepEqual(pick(ev, 'tour_step').map(x => x.step), [1, 2, 2, 3, 2, 3]);
    assert.deepEqual(pick(ev, 'tour_exit'), [{ action: 'tour_exit', symbol: 'SPX', step: 3, id: 'legend', steps: 5, how: 'escape' }]);
    chart.destroy();
  });

  it('Done on the last step: tour_done; × leaves it with how: close', async () => {
    fresh();
    const el = host(), ev = events(el);
    const chart = mountStored(el, { alerts: false });
    await offered();
    el.querySelector('.fac-tour-offer [data-tour="start"]').click();
    const pop = () => el.querySelector('.fac-tour');
    assert.equal(pick(ev, 'tour_start')[0].steps, 4, 'no Alert step without alerts');
    for (let i = 0; i < 3; i++) pop().querySelector('[data-tour="next"]').click();
    assert.match(pop().textContent, /Chart guide/);
    assert.equal(pop().querySelector('[data-tour="next"]').textContent, 'Done');
    pop().querySelector('[data-tour="next"]').click();
    assert.deepEqual(pick(ev, 'tour_done'), [{ action: 'tour_done', symbol: 'SPX', steps: 4 }]);
    assert.equal(pick(ev, 'tour_exit').length, 0);
    chart.destroy();

    fresh();
    const el2 = host(), ev2 = events(el2);
    const c2 = mountStored(el2);
    await offered();
    el2.querySelector('.fac-tour-offer [data-tour="start"]').click();
    el2.querySelector('.fac-tour [data-tour="close"]').click();
    assert.deepEqual(pick(ev2, 'tour_exit')[0], { action: 'tour_exit', symbol: 'SPX', step: 1, id: 'symbol', steps: 5, how: 'close' });
    c2.destroy();
  });
});
