import { global } from './env.js';
import { esc, rendered } from './util.js';
import { VERSION } from './version.js';

/**
 * The About menu (ⓘ at the right of the toolbar) and the new-version banner, which is off unless options.updates is true.
 * The newest version is read from the chart host the chart reads its data from (latestUrl: options.baseUrl +
 * /latest.json, written by private/scripts/build-host.mjs, so it is the version that host serves), not from GitHub: the
 * reader's browser talks only to the host it already reads the chart API from (no third party, the same CSP
 * connect-src). A chart with its own options.source and no baseUrl has no such host: it does not ask. Asked once per
 * page; the answer is kept CHECK_MS in localStorage (UPDATE_KEY). When it is newer than the running version:
 *   - a thin banner at the top of the chart (of the group's frame: one per page) says so and links to the release on
 *     GitHub; × closes it for that version (remembered: it comes back only for a newer one);
 *   - the About menu shows the new version, its date, "What's new" and how to update; a dot marks its button.
 * options.updates not true (the default): no request, no banner, the About menu shows the version only: the readers of
 * a site that bundles the package are not told to update it. embed.js turns it on with data-updates="true" (an embed
 * from the chart host updates by itself). A development build ('0.0.0-dev') does not ask.
 */

export const REPO_URL = 'https://github.com/FlashAlpha-lab/tradingview-gex-flashalpha';
export const RELEASES_URL = REPO_URL + '/releases';
/**
 * Where the newest version is asked: latest.json ({ version, date, url }) on the host the chart reads its data from
 * (options.baseUrl; '' is the page's own origin). null with the page's own `source` and no baseUrl: no host to ask.
 */
export function latestUrl(o) {
  const base = String((o && o.baseUrl) || '').replace(/[/]+$/, '');
  return !base && o && o.source ? null : base + '/latest.json';
}
/** True when the chart asks for a newer version: options.updates true and a host to ask. */
const asks = o => o.updates === true && latestUrl(o) != null;
/** localStorage: { url, at, failed, latest: { version, url, date } } (the last check and the latest.json it asked) and { dismissed: version } (the closed banner). */
export const UPDATE_KEY = 'tradingview-gex-flashalpha:update';
/** A browser asks at most every 12 hours; after a failure (offline, blocked) again after an hour. */
const CHECK_MS = 12 * 3600e3, RETRY_MS = 3600e3;
const PRODUCT = 'TradingView GEX by FlashAlpha';
const fmtDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });

/** The running version and how the release is asked for; tests change them. */
export const updateCheck = { version: VERSION, fetch: (url, init) => global.fetch(url, init) };
/** One check per host asked (latestUrl) and one banner per page. */
let pageChecks = new Map(), bannerOnPage = false;
/** Tests: as if the page had just loaded. */
export const resetUpdatesPage = () => { pageChecks = new Map(); bannerOnPage = false; };

/** 1, 0 or -1: version a against b, by major.minor.patch ('v' prefix and '-suffix' ignored). */
export function compareVersions(a, b) {
  const parts = v => String(v || '').replace(/^v/i, '').split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1;
  return 0;
}

const storage = o => { try { return o.storage === false ? null : global.localStorage; } catch (e) { return null; } };
function readSaved(s) {
  try { const v = s && JSON.parse(s.getItem(UPDATE_KEY)); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; }
}
function save(s, patch) {
  if (!s) return;
  try { s.setItem(UPDATE_KEY, JSON.stringify(Object.assign(readSaved(s), patch))); } catch (e) { /* not kept */ }
}

/** latest.json as { version, url, date }; null when it names no x.y.z version. A link off the repository is not used. */
function release(r) {
  if (!r || typeof r.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(r.version)) return null;
  const url = typeof r.url === 'string' && r.url.startsWith(REPO_URL + '/') ? r.url : RELEASES_URL;
  const date = typeof r.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(r.date) ? r.date : null;
  return { version: r.version, url, date };
}

/** The newest version ({ version, url, date }), or null when it is not known. */
export function latestRelease(o) {
  if (/-dev$/.test(updateCheck.version)) return Promise.resolve(null);
  const url = latestUrl(o);
  if (url == null) return Promise.resolve(null);
  if (pageChecks.has(url)) return pageChecks.get(url);
  const keep = p => { pageChecks.set(url, p); return p; };
  // The answer kept is the answer of one host: another host's (or one kept before the host was recorded) is not used.
  const s = storage(o), all = readSaved(s), saved = all.url === url ? all : {}, now = Date.now();
  const known = saved.latest && typeof saved.latest.version === 'string' ? saved.latest : null;
  if (saved.at > 0 && saved.at <= now && now - saved.at < (saved.failed ? RETRY_MS : CHECK_MS)) return keep(Promise.resolve(known));
  return keep((async () => {
    const abort = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = abort ? setTimeout(() => abort.abort(), 8000) : null;
    try {
      const r = await updateCheck.fetch(url, abort ? { signal: abort.signal } : undefined);
      const rel = r && r.ok ? release(await r.json()) : null;
      if (!rel) throw new Error('no release');
      save(s, { url, at: Date.now(), failed: false, latest: rel });
      return rel;
    } catch (e) {
      save(s, { url, at: Date.now(), failed: true, latest: known });
      return known;                            // the last one known, if any
    } finally { if (timer) clearTimeout(timer); }
  })());
}

const dateText = d => { const t = d ? Date.parse(d + 'T00:00:00Z') : NaN; return Number.isFinite(t) ? fmtDate.format(t) : ''; };
const link = (href, text, cls = '') => `<a${cls ? ` class="${cls}"` : ''} href="${esc(href)}" target="_blank" rel="noopener">${esc(text)} ↗</a>`;

export function createAbout(view) {
  const { o, $, root } = view;
  const menu = $('.fac-about'), panel = menu && menu.querySelector('.fac-panel');
  const current = updateCheck.version, dev = /-dev$/.test(current);
  /** 'off' (options.updates not true, or no host to ask), 'dev', 'checking', 'new', 'latest' or 'unknown'. */
  let status = !asks(o) ? 'off' : dev ? 'dev' : 'checking', latest = null, banner = null;

  function statusHtml() {
    if (status === 'checking') return '<div class="fac-ab-status">Checking for updates…</div>';
    if (status === 'latest') return '<div class="fac-ab-status fac-ab-ok">✓ You have the latest version</div>';
    if (status === 'unknown') return `<div class="fac-ab-status">Could not check for updates. ${link(RELEASES_URL, 'Releases')}</div>`;
    if (status === 'dev') return '<div class="fac-ab-status">Development build</div>';
    if (status !== 'new') return '';
    const when = dateText(latest.date);
    return `<div class="fac-ab-status fac-ab-new"><b>Version ${esc(latest.version)} is available</b>${when ? `<span>Released ${esc(when)}</span>` : ''}`
      + link(latest.url, `What's new in ${latest.version}`, 'fac-ab-cta')
      + '<span class="fac-ab-hint">The embed script updates by itself. npm: <code>npm i tradingview-gex-flashalpha@latest</code></span></div>';
  }
  function render() {
    if (menu) menu.classList.toggle('fac-ab-has-new', status === 'new');
    if (!panel) return;
    const rows = [['Version', current], view.lwVersion && ['Lightweight Charts', view.lwVersion],
      ['Data', o.source ? 'Your data source' : 'FlashAlpha API']].filter(Boolean);
    panel.innerHTML = '<div class="fac-ttl">About</div>'
      + `<div class="fac-ab-name">${PRODUCT}</div>`
      + '<div class="fac-ab-what">Candlestick chart with options gamma exposure (GEX): call wall, put wall, gamma flip, max pain.</div>'
      + `<dl class="fac-ab-rows">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`
      + statusHtml()
      + `<div class="fac-ab-links">${link(RELEASES_URL, 'Release notes')}${link(REPO_URL, 'GitHub')}${link(REPO_URL + '/issues', 'Report an issue')}</div>`
      + '<div class="fac-ab-foot">MIT License · © FlashAlpha</div>';
  }

  /**
   * The banner over the chart: the first chart of the page on screen that learns of a newer version, with the toolbar on.
   * A chart the page does not show (a page tab not open) leaves it to another, or shows it once it shows (chart.js calls
   * banner() on a resize).
   */
  function showBanner() {
    if (status !== 'new' || bannerOnPage || !o.controls || !root.isConnected || !rendered(view.frame())) return;
    const s = storage(o);
    if (readSaved(s).dismissed === latest.version) return;
    bannerOnPage = true;
    banner = document.createElement('div');
    banner.className = 'fac-update';
    banner.setAttribute('role', 'status');
    banner.innerHTML = `<span class="fac-up-dot" aria-hidden="true"></span><span class="fac-up-txt"><b>Version ${esc(latest.version)} is available.</b>`
      + ` <span class="fac-up-cur">You are on ${esc(current)}.</span></span>${link(latest.url, "What's new")}`
      + '<button type="button" class="fac-icon fac-up-x" title="Dismiss" aria-label="Dismiss the new version notice">×</button>';
    banner.querySelector('.fac-up-x').onclick = () => { save(s, { dismissed: latest.version }); banner.remove(); banner = null; };
    view.frame().prepend(banner);
  }

  render();
  if (status === 'checking') latestRelease(o).then(rel => {
    latest = rel;
    status = !rel ? 'unknown' : compareVersions(rel.version, current) > 0 ? 'new' : 'latest';
    render();
    showBanner();
  });

  return {
    render,
    banner: showBanner,
    /** Tests and the page: what the check found. */
    get status() { return status; },
    get latest() { return latest; },
  };
}
