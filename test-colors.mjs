import assert from 'node:assert/strict';
import { COLOR_SETS, contrast, mix, palette, readColors, sameColors } from './colors.js';

assert.equal(Math.round(contrast('#000000', '#ffffff')), 21);
assert.equal(contrast('#123456', '#123456'), 1);
assert.equal(mix('#000000', '#ffffff', 0.5), '#808080');

// Only three plain hex colors are ever accepted, so nothing else can reach the page's styles.
assert.deepEqual(readColors({ bg: '#FFFFFF', main: '#000000', accent: '#1f5fbf', extra: 1 }), { bg: '#ffffff', main: '#000000', accent: '#1f5fbf' });
for (const bad of [null, undefined, 'red', {}, { bg: '#fff', main: '#000000', accent: '#000000' }, { bg: 'red;}', main: '#000000', accent: '#000000' }]) assert.equal(readColors(bad), null);
assert.ok(sameColors(COLOR_SETS[0], { ...COLOR_SETS[0], name: 'other' }) && !sameColors(null, null) && !sameColors(COLOR_SETS[0], COLOR_SETS[1]));

/** Words must be readable whatever is picked, however odd. */
function check(colors, label) {
  const { vars: v, dark } = palette(colors);
  for (const value of Object.values(v)) assert.match(value, /^#[0-9a-f]{6}$/, label);
  for (const back of [v['--bg'], v['--surface']]) {
    for (const words of ['--ink', '--muted', '--brass-ink', '--accent', '--good']) assert.ok(contrast(v[words], back) >= 4.5, `${label}: ${words} ${v[words]} on ${back} is ${contrast(v[words], back).toFixed(2)}`);
    assert.ok(contrast(v['--main-edge'], back) >= 3, `${label}: the edge of a button can be seen`);
  }
  assert.ok(contrast(v['--on-main'], v['--main']) >= 4.5 && contrast(v['--on-main-hover'], v['--main-hover']) >= 4.5 && contrast(v['--on-brass'], v['--brass']) >= 4.5, `${label}: words on buttons`);
  assert.ok(contrast(v['--on-ink'], v['--ink']) >= 4.5, `${label}: words on messages`);
  return dark;
}
for (const set of COLOR_SETS) { assert.deepEqual(readColors(set), { bg: set.bg, main: set.main, accent: set.accent }); check(set, set.name); }
assert.deepEqual(COLOR_SETS.filter(set => palette(set).dark).map(set => set.name), ['Midnight', 'Sunset', 'Space']);

const steps = ['00', '33', '66', '77', '80', '99', 'cc', 'ff'];
for (const r of steps) for (const g of steps) for (const b of steps) { const one = `#${r}${g}${b}`; check({ bg: one, main: one, accent: one }, one); check({ bg: one, main: '#ffff00', accent: '#0000ff' }, one); }

console.log('All color tests passed.');
