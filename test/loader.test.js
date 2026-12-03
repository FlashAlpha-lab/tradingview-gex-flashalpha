import { window } from './helpers.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { barHtml, loaderHtml } from '../src/components/loader.js';

const parse = html => { const d = window.document.createElement('div'); d.innerHTML = html; return d; };

it('the FlashAlpha loader: 120 px art, the line clipped to its track, unique ids, the label for screen readers', () => {
  const a = parse(loaderHtml('Loading SPY…')), b = parse(loaderHtml('Loading QQQ…'));
  const svg = a.querySelector('svg.fac-ld-art');
  assert.equal(svg.getAttribute('viewBox'), '0 0 120 120');
  assert.equal(svg.getAttribute('aria-hidden'), 'true');
  assert.equal(a.querySelector('.fac-sr').textContent, 'Loading SPY…');
  const ids = el => [...el.querySelectorAll('[id]')].map(x => x.id);
  assert.equal(ids(a).length, 2);
  assert.ok(ids(a).every(id => !ids(b).includes(id)), 'two loaders on a page share no id');
  const clip = a.querySelector('clipPath').id;
  assert.equal(a.querySelector('g').getAttribute('clip-path'), `url(#${clip})`);
  assert.equal(parse(loaderHtml('<b>')).querySelector('.fac-sr').innerHTML, '&lt;b&gt;', 'the label is escaped');
});

it('reduced motion: the line rests in the middle; otherwise it sweeps (the source runs without the logo)', () => {
  const was = window.matchMedia;
  try {
    window.matchMedia = () => ({ matches: true });
    const still = parse(loaderHtml('x'));
    assert.equal(still.querySelector('animateTransform'), null);
    assert.equal(still.querySelector('g rect').getAttribute('transform'), 'translate(22 0)');
    window.matchMedia = () => ({ matches: false });
    const run = parse(loaderHtml('x')).querySelector('animateTransform');
    assert.equal(run.getAttribute('from'), '-44 0');
    assert.equal(run.getAttribute('to'), '88 0');
    assert.equal(run.getAttribute('dur'), '1.2s');
    assert.equal(parse(loaderHtml('x')).querySelector('image'), null, 'no logo before the build');
  } finally { window.matchMedia = was; }
});

it('the line alone for a drawn chart that waits for more', () => {
  const bar = parse(barHtml('Loading…'));
  assert.equal(bar.querySelector('svg.fac-ld-bar').getAttribute('viewBox'), '0 0 88 4');
  assert.equal(bar.querySelector('.fac-sr').textContent, 'Loading…');
});

it('the built scripts carry the logo (assets/flashalpha-logo.png) as a data URI', { skip: existsSync(new URL('../dist/tradingview-gex-flashalpha.min.js', import.meta.url)) ? false : 'run npm run build first' }, () => {
  const logo = readFileSync(new URL('../assets/flashalpha-logo.png', import.meta.url)).toString('base64');
  for (const f of ['tradingview-gex-flashalpha.min.js', 'tradingview-gex-flashalpha.mjs'])
    assert.ok(readFileSync(new URL('../dist/' + f, import.meta.url), 'utf8').includes('data:image/png;base64,' + logo), f);
});
