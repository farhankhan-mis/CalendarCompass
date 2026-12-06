// The compass drawings. Pure functions that return SVG text, so they can be tested in Node.
// Colours and movement live in styles.css; this file only decides shapes and how far along a repair is.

export const PIECES = 8;
const LETTERS = ['N', '', 'E', '', 'S', '', 'W', ''];
// How far each loose piece sits from its place, and how much it is turned. Fixed, so the
// broken compass looks the same every time instead of jumping about between redraws.
const DRIFT = [13, 9, 14, 10, 12, 9, 13, 10];
const TILT = [6, -8, 5, -6, 8, -5, 7, -7];
const CRACKS = ['M97 91 82 72 86 58 68 37', 'M108 105 127 111 134 129 157 141', 'M97 110 91 131 100 146 93 171'];

const round = value => Math.round(value * 100) / 100;
/** A point `radius` from the centre, `degrees` clockwise from north. */
function at(radius, degrees) {
  const angle = (degrees * Math.PI) / 180;
  return `${round(100 + radius * Math.sin(angle))} ${round(100 - radius * Math.cos(angle))}`;
}
/** A slice of a ring between two radii, 45 degrees wide, centred on north. */
function slice(inner, outer) {
  return `M${at(inner, -22.5)} L${at(outer, -22.5)} A${outer} ${outer} 0 0 1 ${at(outer, 22.5)} L${at(inner, 22.5)} A${inner} ${inner} 0 0 0 ${at(inner, -22.5)}Z`;
}

export const clamp01 = value => Math.min(1, Math.max(0, Number(value) || 0));
/** How far piece `index` is back in place (0 loose, 1 fitted). Pieces mend clockwise from north. */
export function pieceProgress(fraction, index) {
  return round(clamp01(clamp01(fraction) * PIECES - index));
}
/** How faded crack `index` is (1 fully visible, 0 sealed). */
export function crackOpacity(fraction, index) {
  return round(1 - clamp01(clamp01(fraction) * CRACKS.length - index));
}

function piece(index, fraction) {
  const cardinal = index % 2 === 0;
  const tip = cardinal ? 62 : 43;
  const ticks = [-18, -9, 9, 18].map(a => `<path class="c-tick" d="M${at(70, a)} L${at(76, a)}"/>`).join('') +
    (cardinal ? '' : `<path class="c-tick" d="M${at(66, 0)} L${at(76, 0)}"/>`);
  const letter = LETTERS[index]
    ? `<text class="c-letter" x="100" y="20.6" text-anchor="middle" transform="rotate(${-index * 45} 100 17)">${LETTERS[index]}</text>` : '';
  return `<g transform="rotate(${index * 45} 100 100)"><g class="c-piece" data-piece="${index}" style="--p:${pieceProgress(fraction, index)};--d:${DRIFT[index]};--tilt:${TILT[index]}">
    <path class="c-face" d="${slice(0, 76)}"/>
    <path class="c-bezel" d="${slice(76, 91)}"/>
    ${ticks}
    <path class="${cardinal ? 'c-point-dark' : 'c-point-brass'}" d="M100 100 L${at(20, -22.5)} L${at(tip, 0)}Z"/>
    <path class="c-point-light" d="M100 100 L${at(tip, 0)} L${at(20, 22.5)}Z"/>
    ${letter}
  </g></g>`;
}

/**
 * The weekly compass: in pieces at 0, whole at 1. `label` is read out by screen readers.
 * `whole` marks a compass that was never broken (nothing due), so it is drawn calm.
 */
export function repairCompass(fraction, label = '') {
  const f = clamp01(fraction);
  const safe = String(label).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
  return `<svg class="repair${f === 1 ? ' whole' : ''}" viewBox="-6 -6 212 212" role="img" aria-label="${safe}" style="--f:${round(f)}">
    ${Array.from({ length: PIECES }, (_, index) => piece(index, f)).join('')}
    ${CRACKS.map((d, index) => `<path class="c-crack" data-crack="${index}" d="M${d.slice(1)}" style="opacity:${crackOpacity(f, index)}"/>`).join('')}
    ${[0, 1, 2].map(ring => `<circle class="c-shine" cx="100" cy="100" r="91" style="--ring:${ring}"/>`).join('')}
    <g class="c-needle"><path class="needle-north" d="M100 36 106.5 100h-13z"/><path class="needle-south" d="M100 164 93.5 100h13z"/></g>
    <circle class="c-hub" cx="100" cy="100" r="5.5"/><circle class="c-pin" cx="100" cy="100" r="1.8"/>
  </svg>`;
}

/** Moves an already drawn compass to a new fraction; the stylesheet animates the change. */
export function setRepair(svg, fraction) {
  const f = clamp01(fraction);
  svg.style.setProperty('--f', round(f));
  for (const el of svg.querySelectorAll('[data-piece]')) el.style.setProperty('--p', pieceProgress(f, Number(el.dataset.piece)));
  for (const el of svg.querySelectorAll('[data-crack]')) el.style.opacity = crackOpacity(f, Number(el.dataset.crack));
  svg.classList.toggle('whole', f === 1);
}

/** A small compass for headings. `pointing` adds the swing towards what comes next. */
export function miniCompass(pointing = false) {
  const ticks = [0, 90, 180, 270].map(a => `<path class="c-tick" d="M${at(76, a)} L${at(90, a)}"/>`).join('');
  return `<svg class="mini-compass${pointing ? ' pointing' : ''}" viewBox="0 0 200 200" aria-hidden="true">
    <circle class="c-ring" cx="100" cy="100" r="90"/>${ticks}
    <g class="c-needle"><path class="needle-north" d="M100 30 116 100H84z"/><path class="needle-south" d="M100 170 84 100h32z"/></g>
    <circle class="c-pin" cx="100" cy="100" r="8"/>
  </svg>`;
}
