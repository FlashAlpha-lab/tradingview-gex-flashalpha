import { fakeLW, fakeSource, host, observers, tick, window } from './helpers.js';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mount } from '../src/index.js';
import { RELEASES_URL, UPDATE_KEY, compareVersions, latestUrl, resetUpdatesPage, updateCheck } from '../src/updates.js';

/** The chart host's latest.json (private/scripts/build-host.mjs). */
const RELEASE = { version: '1.7.0', date: '2026-12-10', url: 'https://github.com/FlashAlpha-lab/tradingview-gex-flashalpha/releases/tag/v1.7.0' };
/** The host the charts of these tests read from, and are told to ask for a newer version (updates: true). */
const HOST = 'https://charts.flashalpha.com', LATEST_URL = HOST + '/latest.json';
const open = (el, opts = {}) => mount(el, Object.assign({ symbol: 'SPX', refresh: 0, lightweightCharts: fakeLW(),
  source: fakeSource(), layouts: false, updates: true, baseUrl: HOST }, opts));
const realFetch = updateCheck.fetch, realVersion = updateCheck.version;
/** The host's answer for the next checks; the URLs asked are in `asked`. */
let asked = [];
function latest(answer) {
  updateCheck.fetch = url => {
    asked.push(url);
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve({ ok: answer.status == null, status: answer.status || 200, json: () => Promise.resolve(answer) });
  };
}

describe('About and new version', () => {
  beforeEach(() => {
    asked = []; resetUpdatesPage(); window.localStorage.removeItem(UPDATE_KEY);
    updateCheck.version = '1.6.0'; latest(RELEASE);
  });
  afterEach(() => { updateCheck.fetch = realFetch; updateCheck.version = realVersion; window.localStorage.removeItem(UPDATE_KEY); });

  it('compares versions by major.minor.patch', () => {
    assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
    assert.equal(compareVersions('v1.5.0', '1.5.4'), -1);
    assert.equal(compareVersions('1.5.4', '1.5.4'), 0);
    assert.equal(compareVersions('2.0.0', '1.99.99'), 1);
  });

  it('the ⓘ About menu: name, version, a newer release with its link; a banner at the top that links to it', async () => {
    const el = host();
    const chart = open(el);
    await tick();
    assert.deepEqual(asked, [LATEST_URL]);
    const menu = el.querySelector('.fac-right .fac-about');
    assert.equal(menu.querySelector('button').title, 'About');
    assert.ok(menu.classList.contains('fac-ab-has-new'), 'a dot on the button');
    menu.querySelector('button').click();
    assert.ok(menu.classList.contains('open'));
    const panel = menu.querySelector('.fac-panel');
    assert.match(panel.textContent, /TradingView GEX by FlashAlpha/);
    assert.match(panel.querySelector('.fac-ab-rows').textContent, /Version1\.6\.0/);
    assert.match(panel.querySelector('.fac-ab-rows').textContent, /DataYour data source/);
    assert.match(panel.querySelector('.fac-ab-new').textContent, /Version 1\.7\.0 is available.*Released Dec 10, 2026/);
    assert.equal(panel.querySelector('.fac-ab-cta').getAttribute('href'), RELEASE.url);
    assert.equal(panel.querySelector('.fac-ab-cta').target, '_blank');
    assert.deepEqual([...panel.querySelectorAll('.fac-ab-links a')].map(a => a.textContent), ['Release notes ↗', 'GitHub ↗', 'Report an issue ↗']);

    const banner = el.querySelector('.fac-update');
    assert.equal(banner, el.querySelector('.fac').firstElementChild, 'the first row of the chart, above the toolbar');
    assert.match(banner.textContent, /Version 1\.7\.0 is available\. You are on 1\.6\.0\./);
    assert.equal(banner.querySelector('a').getAttribute('href'), RELEASE.url);
    banner.querySelector('.fac-up-x').click();
    assert.equal(el.querySelector('.fac-update'), null, '× closes it');
    assert.equal(JSON.parse(window.localStorage.getItem(UPDATE_KEY)).dismissed, '1.7.0');
    chart.destroy();

    // Next page: the answer is kept (no new request) and the closed banner stays closed for 1.7.0 ...
    resetUpdatesPage(); asked = [];
    const el2 = host(), c2 = open(el2);
    await tick();
    assert.deepEqual(asked, [], 'answered from localStorage');
    assert.equal(el2.querySelector('.fac-update'), null);
    assert.ok(el2.querySelector('.fac-about').classList.contains('fac-ab-has-new'), 'About still says so');
    c2.destroy();

    // ... and comes back for a newer one.
    const saved = JSON.parse(window.localStorage.getItem(UPDATE_KEY));
    window.localStorage.setItem(UPDATE_KEY, JSON.stringify(Object.assign(saved, { latest: Object.assign(saved.latest, { version: '1.8.0' }) })));
    resetUpdatesPage();
    const el3 = host(), c3 = open(el3);
    await tick();
    assert.match(el3.querySelector('.fac-update').textContent, /Version 1\.8\.0 is available/);
    c3.destroy();
  });

  it('up to date: no banner, About says so; an older version on the host counts as up to date', async () => {
    latest(Object.assign({}, RELEASE, { version: '1.5.0' }));
    const el = host(), chart = open(el);
    await tick();
    assert.equal(el.querySelector('.fac-update'), null);
    const about = el.querySelector('.fac-about');
    assert.ok(!about.classList.contains('fac-ab-has-new'));
    assert.match(about.querySelector('.fac-ab-ok').textContent, /You have the latest version/);
    chart.destroy();
  });

  it('the host unreachable or blocked: no banner, About says it could not check; retried after an hour, not at once', async () => {
    latest({ status: 404 });
    const el = host(), chart = open(el);
    await tick();
    assert.equal(el.querySelector('.fac-update'), null);
    const status = el.querySelector('.fac-about .fac-ab-status');
    assert.match(status.textContent, /Could not check for updates/);
    assert.equal(status.querySelector('a').getAttribute('href'), RELEASES_URL);
    chart.destroy();
    resetUpdatesPage(); asked = []; latest(new Error('offline'));
    const el2 = host(), c2 = open(el2);
    await tick();
    assert.deepEqual(asked, [], 'the failure is kept for an hour');
    c2.destroy();
  });

  it('one request and one banner per page, at the top of a chart group', async () => {
    const a = host(), b = host();
    const c1 = mount(a, { symbol: 'SPX', refresh: 0, lightweightCharts: fakeLW(), source: fakeSource(), storage: false, updates: true, baseUrl: HOST });
    const c2 = open(b, { storage: false });
    await tick();
    assert.equal(asked.length, 1);
    const grp = a.querySelector('.fac-grp');
    assert.equal(grp.firstElementChild.className, 'fac-update', 'the group frame\'s first row');
    assert.equal(b.querySelector('.fac-update'), null, 'not again on the second chart');
    assert.ok(b.querySelector('.fac-about').classList.contains('fac-ab-has-new'));
    c1.destroy(); c2.destroy();
  });

  it('off unless updates is true: nothing asked, no banner, About shows the version only; no banner without the toolbar', async () => {
    // The default: the readers of a site that bundles the package are not told to update it.
    for (const updates of [undefined, false]) {
      const el = host(), chart = open(el, { updates });
      await tick();
      assert.deepEqual(asked, [], `updates: ${updates}`);
      assert.equal(el.querySelector('.fac-update'), null);
      assert.equal(el.querySelector('.fac-about .fac-ab-status'), null);
      assert.match(el.querySelector('.fac-about .fac-ab-rows').textContent, /Version1\.6\.0/);
      chart.destroy();
    }
    const plain = host(), c0 = mount(plain, { symbol: 'SPX', refresh: 0, lightweightCharts: fakeLW(), source: fakeSource(), baseUrl: HOST });
    await tick();
    assert.deepEqual(asked, [], 'no option at all');
    assert.equal(plain.querySelector('.fac-update'), null);
    c0.destroy();
    const el2 = host(), c2 = open(el2, { controls: false });
    await tick();
    assert.equal(el2.querySelector('.fac-update'), null);
    c2.destroy();
  });

  it('asks the host the chart reads from, never another: baseUrl + /latest.json; its own source and no baseUrl asks nothing', async () => {
    assert.equal(latestUrl({ baseUrl: 'https://data.site.test/' }), 'https://data.site.test/latest.json');
    assert.equal(latestUrl({ baseUrl: '' }), '/latest.json', "the page's own origin, where the chart API is");
    assert.equal(latestUrl({ baseUrl: '', source: {} }), null);
    const el = host(), chart = open(el, { baseUrl: 'https://data.site.test' });
    await tick();
    assert.deepEqual(asked, ['https://data.site.test/latest.json']);
    chart.destroy();
    resetUpdatesPage(); asked = []; window.localStorage.removeItem(UPDATE_KEY);
    const el2 = host(), c2 = open(el2, { baseUrl: '' });           // its own source, no host named
    await tick();
    assert.deepEqual(asked, []);
    assert.equal(el2.querySelector('.fac-update'), null);
    assert.equal(el2.querySelector('.fac-about .fac-ab-status'), null, 'About shows the version only');
    c2.destroy();
  });

  it("the answer kept is one host's: a chart of another host asks its own, on the same page and on the next", async () => {
    updateCheck.fetch = url => { asked.push(url); const version = url.startsWith(HOST) ? '1.7.0' : '1.6.0';
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(Object.assign({}, RELEASE, { version })) }); };
    const a = host(), b = host();
    const own = open(a, { baseUrl: 'https://data.site.test', storage: false, controls: false }), ours = open(b, { storage: false });
    await tick();
    assert.deepEqual(asked, ['https://data.site.test/latest.json', LATEST_URL]);
    assert.match(a.querySelector('.fac-about') ? a.querySelector('.fac-about').textContent : 'latest', /latest/i, 'its host serves what it runs');
    assert.ok(b.querySelector('.fac-about').classList.contains('fac-ab-has-new'), '1.7.0 on the other host');
    own.destroy(); ours.destroy();
    // Next page: what HOST answered is in localStorage; a chart of the other host does not take it for its own.
    resetUpdatesPage(); asked = [];
    const c = host(), next = open(c, { baseUrl: 'https://data.site.test' });
    await tick();
    assert.deepEqual(asked, ['https://data.site.test/latest.json']);
    assert.ok(!c.querySelector('.fac-about').classList.contains('fac-ab-has-new'));
    next.destroy();
  });

  it('a release link that is not on the repository is not used; a development build does not ask', async () => {
    latest(Object.assign({}, RELEASE, { url: 'https://evil.test/x' }));
    const el = host(), chart = open(el);
    await tick();
    assert.equal(el.querySelector('.fac-update a').getAttribute('href'), RELEASES_URL);
    chart.destroy();
    resetUpdatesPage(); asked = []; window.localStorage.removeItem(UPDATE_KEY);
    updateCheck.version = '0.0.0-dev';
    const el2 = host(), c2 = open(el2);
    await tick();
    assert.deepEqual(asked, []);
    assert.match(el2.querySelector('.fac-about .fac-ab-status').textContent, /Development build/);
    c2.destroy();
  });

  it('a chart the page does not show (a closed page tab) leaves the banner to a chart on screen, or shows it once it shows', async () => {
    const tab = host(); tab.style.display = 'none';
    const inTab = document.createElement('div'); tab.appendChild(inTab);
    const shown = host();
    const c1 = open(inTab), c2 = open(shown);
    await tick();
    assert.equal(inTab.querySelector('.fac-update'), null);
    assert.ok(shown.querySelector('.fac-update'), 'on the chart on screen');
    c1.destroy(); c2.destroy();

    resetUpdatesPage(); window.localStorage.removeItem(UPDATE_KEY);
    const tab2 = host(); tab2.hidden = true;
    const only = document.createElement('div'); tab2.appendChild(only);
    const first = observers.length;
    const c3 = open(only);
    await tick();
    assert.equal(only.querySelector('.fac-update'), null, 'not while the tab is closed');
    tab2.hidden = false;
    for (const ob of observers.slice(first)) ob.fn([]);
    assert.ok(only.querySelector('.fac-update'), 'once the tab opens');
    c3.destroy();
  });
});

describe('embed.js and the new-version notice', () => {
  /** Runs embed.js on a page with a chart div; returns the options it mounts the chart with. */
  async function embedOptions(attrs) {
    const { JSDOM } = await import('jsdom');
    const { window: w } = new JSDOM(`<!doctype html><head></head><body><div data-flashalpha-chart data-symbol="SPX" ${attrs}></div></body>`,
      { url: 'https://site.test/', runScripts: 'outside-only' });
    let got = null;
    w.LightweightCharts = { version: () => readFileSync(new URL('../embed.js', import.meta.url), 'utf8').match(/var LW_VERSION = '([^']+)'/)[1] };
    w.FlashAlphaChart = { mount: (el, o) => { got = o; return {}; } };
    const append = w.document.head.appendChild.bind(w.document.head);
    w.document.head.appendChild = node => (node.tagName === 'SCRIPT' ? (setTimeout(() => node.onerror(), 0), node) : append(node));
    w.eval(readFileSync(new URL('../embed.js', import.meta.url), 'utf8'));
    for (let i = 0; i < 40 && !got; i++) await tick(10);
    w.close();
    return got;
  }
  it('is off by default (the embed always loads the newest build); data-updates="true" turns it on', async () => {
    assert.equal((await embedOptions('')).updates, false);
    assert.equal((await embedOptions('data-updates="true"')).updates, true);
  });
});
