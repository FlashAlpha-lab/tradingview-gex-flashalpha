import { global } from '../env.js';
import { esc } from '../util.js';

/**
 * The FlashAlpha loader, copied from flashalpha.com (Views/Partials/_FaLoader.cshtml, loaderHtml in js/fa-gex/fa-gex.js):
 * the logo mark over a gradient line sweeping left to right (SVG SMIL, so it needs no style sheet). Reduced motion: the line
 * rests in the middle. The logo travels with the chart (the build writes assets/flashalpha-logo.png in as a data URI):
 * the chart runs on other sites, where flashalpha.com's /images/logo-mark.png is not there (or a CSP blocks it).
 */
const LOGO = typeof __FAC_LOGO__ !== 'undefined' ? __FAC_LOGO__ : '';
const GRADIENT = '<stop offset="0" stop-color="#3b77ae"/><stop offset=".5" stop-color="#3293e0"/><stop offset="1" stop-color="#2563eb"/>';
const TRACK = 'rgba(100,116,139,0.22)';
/** Ids of the SVG gradient and clip path: one pair per loader, unique on the page (several charts). */
let next = 0;

const reducedMotion = () => {
  try { return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
};

/** The track and the sweeping half-width line at (x, y), `w` wide. */
function sweep(x, y, w) {
  const id = ++next, grad = `fac-ld-grad-${id}`, clip = `fac-ld-clip-${id}`, half = w / 2;
  const run = reducedMotion() ? ` transform="translate(${half / 2} 0)">`
    : `><animateTransform attributeName="transform" type="translate" from="-${half} 0" to="${w} 0" dur="1.2s"`
      + ' calcMode="spline" keyTimes="0;1" keySplines="0.42 0 0.58 1" repeatCount="indefinite"/>';
  return `<defs><linearGradient id="${grad}" x1="0" y1="0" x2="1" y2="0">${GRADIENT}</linearGradient>`
    + `<clipPath id="${clip}"><rect x="${x}" y="${y}" width="${w}" height="4" rx="2"/></clipPath></defs>`
    + `<rect fill="${TRACK}" x="${x}" y="${y}" width="${w}" height="4" rx="2"/>`
    + `<g clip-path="url(#${clip})"><rect x="${x}" y="${y}" width="${half}" height="4" rx="2" fill="url(#${grad})"${run}</rect></g>`;
}

/** 120 × 120: the logo over the line, for a chart with nothing drawn yet. `label` is read by screen readers. */
export function loaderHtml(label) {
  return '<div class="fac-ld" role="status"><svg class="fac-ld-art" width="120" height="120" viewBox="0 0 120 120" aria-hidden="true" focusable="false">'
    + (LOGO ? `<image href="${LOGO}" x="22" y="22" width="76" height="51" preserveAspectRatio="xMidYMid meet"/>` : '')
    + sweep(16, 94, 88) + `</svg><span class="fac-sr">${esc(label)}</span></div>`;
}

/** The line alone (88 × 4), for a chart that is drawn and waits for more (a layer turned on): it covers nothing. */
export function barHtml(label) {
  return '<svg class="fac-ld-bar" width="88" height="4" viewBox="0 0 88 4" aria-hidden="true" focusable="false">'
    + `${sweep(0, 0, 88)}</svg><span class="fac-sr">${esc(label)}</span>`;
}
