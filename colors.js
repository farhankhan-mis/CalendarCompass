// The person's own colors. They choose three; everything else on the page is worked out from
// those, so that words can always be read whatever was chosen. No page access in here.

/** Ready-made sets, for people who would rather not mix their own. */
export const COLOR_SETS = [
  { name: 'Ocean', bg: '#e8f2f7', main: '#1b5e8a', accent: '#e08e45' },
  { name: 'Forest', bg: '#edf4e8', main: '#2f6b3f', accent: '#c98a1b' },
  { name: 'Rose', bg: '#fbecef', main: '#a83a5c', accent: '#d98a3d' },
  { name: 'Lavender', bg: '#f1edfb', main: '#5e4a9c', accent: '#c2703d' },
  { name: 'Black and white', bg: '#ffffff', main: '#000000', accent: '#1f5fbf' },
  { name: 'Midnight', bg: '#0e1a24', main: '#4fb3a5', accent: '#e8b04a' },
  { name: 'Sunset', bg: '#2a1a2e', main: '#f08a5d', accent: '#f6c667' },
  { name: 'Space', bg: '#14122b', main: '#a897ff', accent: '#ff9fb2' }
];

const HEX = /^#[0-9a-f]{6}$/;
/** Saved or typed colors made safe: three plain hex values, or null when any is missing or odd. */
export function readColors(value) {
  const colors = Object.fromEntries(['bg', 'main', 'accent'].map(key => [key, String(value?.[key] ?? '').toLowerCase()]));
  return Object.values(colors).every(color => HEX.test(color)) ? colors : null;
}
export const sameColors = (a, b) => Boolean(a && b) && a.bg === b.bg && a.main === b.main && a.accent === b.accent;

const parts = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
/** `a` with `share` (0 to 1) of `b` stirred in. */
export function mix(a, b, share) {
  const to = parts(b);
  return `#${parts(a).map((value, i) => Math.round(value + (to[i] - value) * share).toString(16).padStart(2, '0')).join('')}`;
}
function luminance(hex) {
  const [r, g, b] = parts(hex).map(value => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** The WCAG contrast ratio: 1 for the same color, 21 for black on white. 4.5 is the least for ordinary text. */
export function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
const worst = (color, backs) => Math.min(...backs.map(back => contrast(color, back)));
/** `color`, moved towards `end` only as far as it takes to be readable on every one of `backs`. */
function readable(color, end, backs, least) {
  for (let share = 0; share < 1; share += 0.05) {
    const tried = mix(color, end, share);
    if (worst(tried, backs) >= least) return tried;
  }
  return end;
}
/** Words for on top of `back`: the soft pair when it reads well, else plain black or white. */
function wordsOn(back) {
  const pick = pair => pair.reduce((a, b) => (contrast(a, back) >= contrast(b, back) ? a : b));
  const soft = pick(['#14202f', '#f5f1e8']);
  return contrast(soft, back) >= 7 ? soft : pick(['#000000', '#ffffff']);
}

/** Every color the stylesheet uses, from the three that were chosen. */
export function palette({ bg, main, accent }) {
  const ink = wordsOn(bg), dark = luminance(ink) > luminance(bg), end = dark ? '#ffffff' : '#000000';
  // Cards are a shade away from the page, and never in the direction that would make words harder to read.
  const surface = !dark ? mix(bg, '#ffffff', 0.5) : contrast(ink, bg) > 12 ? mix(bg, '#ffffff', 0.06) : mix(bg, '#000000', 0.14);
  const backs = [bg, surface];
  const text = (color, least = 4.5) => readable(color, end, backs, least);
  return {
    dark,
    vars: {
      '--bg': bg, '--surface': surface, '--ink': ink, '--on-ink': bg,
      '--muted': text(mix(ink, bg, 0.35)), '--line': mix(bg, ink, 0.22), '--line-soft': mix(bg, ink, 0.1),
      '--main': main, '--on-main': wordsOn(main),
      // A button close to the page color still needs an edge to be seen by.
      '--main-edge': worst(main, backs) >= 3 ? main : ink,
      '--main-hover': mix(main, wordsOn(main), 0.14), '--on-main-hover': wordsOn(mix(main, wordsOn(main), 0.14)),
      '--brass': accent, '--on-brass': wordsOn(accent), '--brass-ink': text(accent),
      // Red still means late and green still means done, in a shade that can be read here.
      '--accent': text(dark ? '#f0714f' : '#c4432a'), '--good': text(dark ? '#62c3a4' : '#1f6a55'), '--south': text(dark ? '#7fb0e6' : '#2f5f9a', 3)
    }
  };
}
