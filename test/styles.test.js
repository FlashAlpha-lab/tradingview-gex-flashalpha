import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// jsdom does not stack elements: the z-index order the menus need is read from the style sheet itself.
const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const z = selector => {
  const rule = css.split('}').find(r => r.split('{')[0].trim() === selector);
  assert.ok(rule, `a rule for ${selector}`);
  return Number((rule.match(/z-index:\s*(\d+)/) || [])[1]);
};

it("the toolbar's menus (a chart's or a group's) open over the chart guide, under the indicator Settings dialog", () => {
  assert.ok(z('.fac-bar') > z('.fac-guide'), 'the bar of one chart');
  assert.ok(z('.fac-grp-top') > z('.fac-guide'), "the group's top bar");
  assert.ok(z('.fac-dialog') > z('.fac-bar'), 'the dialog covers the toolbar');
});

it("the chart's z-indexes stay inside the chart: a stacking context of its own, but not around the tour's fixed box", () => {
  const rule = css.split('}').find(r => /isolation:\s*isolate/.test(r));
  assert.ok(rule, 'isolation: isolate');
  assert.deepEqual(rule.split('{')[0].trim().split(/,\s*/), ['.fac:not(.fac-touring)', '.fac-grp:not(.fac-touring)']);
  assert.match(css, /\.fac-tour \{ position: fixed;/, 'the box the exception is for');
});

it('a narrow chart (a 320 px phone) wraps its right-hand toolbar buttons instead of pushing About out of the chart', () => {
  const rule = css.split('}').find(r => r.split('{')[0].trim() === '.fac-narrow .fac-right');
  assert.ok(rule, 'a rule for .fac-narrow .fac-right');
  assert.match(rule, /flex-wrap:\s*wrap/);
  assert.match(rule, /max-width:\s*100%/, 'no wider than the toolbar');
});
