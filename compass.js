// The compass drawings. Pure functions that return SVG text, so they can be tested in Node.
// Colours and movement live in styles.css; this file only decides shapes and how far along a repair is.

export const PIECES = 8;
/** The drawing's frame: the compass is 200 wide, with room around it for pieces knocked loose. */
export const FRAME = { min: -22, size: 244 };
const LETTERS = ['N', '', 'E', '', 'S', '', 'W', ''];
// How far each loose piece is thrown outward and sideways, and how much it is turned. Fixed, so
// the broken compass looks the same every time instead of jumping about between redraws.
const DRIFT = [25, 15, 27, 18, 22, 14, 26, 19];
const SLIDE = [7, -9, 5, -8, 9, -6, 8, -7];
const TILT = [15, -21, 12, -17, 19, -13, 17, -18];
// Long breaks first, then the splinters running off them. They seal in this order.
const CRACKS = [
  'M97 91 82 72 86 58 68 37', 'M108 105 127 111 134 129 157 141', 'M97 110 91 131 100 146 93 171',
  'M104 93 118 78 114 62 131 44', 'M92 101 70 104 58 96 36 103',
  'M86 58 74 61 63 50', 'M127 111 139 100 153 105', 'M91 131 78 138 71 153', 'M118 78 131 82 142 72'
];
// Chips knocked off the rim: where each lies (degrees from north, distance from the centre) and its turn.
const CHIPS = [[24, 106, 20], [78, 111, -35], [141, 104, 50], [203, 109, -15], [251, 105, 70], [318, 111, -50]];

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
/** The piece a repair reaching `fraction` has just been working on. */
export function movingPiece(fraction) {
  return Math.min(PIECES - 1, Math.max(0, Math.ceil(clamp01(fraction) * PIECES) - 1));
}
/** Where the rim of piece `index` sits in the drawing, as a share (0 to 1) of its width and height. */
export function pieceSpot(index) {
  const [x, y] = at(82, index * 45).split(' ').map(Number);
  return { x: round((x - FRAME.min) / FRAME.size), y: round((y - FRAME.min) / FRAME.size) };
}

function piece(index, fraction) {
  const cardinal = index % 2 === 0;
  const tip = cardinal ? 62 : 43;
  const ticks = [-18, -9, 9, 18].map(a => `<path class="c-tick" d="M${at(70, a)} L${at(76, a)}"/>`).join('') +
    (cardinal ? '' : `<path class="c-tick" d="M${at(66, 0)} L${at(76, 0)}"/>`);
  const letter = LETTERS[index]
    ? `<text class="c-letter" x="100" y="20.6" text-anchor="middle" transform="rotate(${-index * 45} 100 17)">${LETTERS[index]}</text>` : '';
  return `<g transform="rotate(${index * 45} 100 100)"><g class="c-piece" data-piece="${index}" style="--p:${pieceProgress(fraction, index)};--d:${DRIFT[index]};--s:${SLIDE[index]};--tilt:${TILT[index]}">
    <path class="c-face" d="${slice(0, 76)}"/>
    <path class="c-bezel" d="${slice(76, 91)}"/>
    ${ticks}
    <path class="${cardinal ? 'c-point-dark' : 'c-point-brass'}" d="M100 100 L${at(20, -22.5)} L${at(tip, 0)}Z"/>
    <path class="c-point-light" d="M100 100 L${at(tip, 0)} L${at(20, 22.5)}Z"/>
    ${letter}
  </g></g>`;
}
function chip([degrees, radius, turn], index) {
  const [x, y] = at(radius, degrees).split(' ');
  return `<path class="c-chip" d="M-4 3 L0 -4 L5 2Z" transform="translate(${x} ${y}) rotate(${turn})" style="--i:${index}"/>`;
}

/**
 * The weekly compass: smashed at 0, whole at 1. `label` is read out by screen readers.
 * A compass at 1 is marked `whole`, so it is drawn calm.
 */
export function repairCompass(fraction, label = '') {
  const f = clamp01(fraction);
  const safe = String(label).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
  return `<svg class="repair${f === 1 ? ' whole' : ''}" viewBox="${FRAME.min} ${FRAME.min} ${FRAME.size} ${FRAME.size}" role="img" aria-label="${safe}" style="--f:${round(f)}">
    <g class="c-body">
      <circle class="c-void" cx="100" cy="100" r="84"/>
      ${Array.from({ length: PIECES }, (_, index) => piece(index, f)).join('')}
      ${CRACKS.map((d, index) => `<path class="c-crack" data-crack="${index}" d="${d}" style="opacity:${crackOpacity(f, index)}"/>`).join('')}
      ${CHIPS.map(chip).join('')}
      <g class="c-needle"><g class="c-needle-in"><path class="needle-north" d="M100 36 106.5 100h-13z"/><path class="needle-south" d="M100 164 93.5 100h13z"/></g></g>
      <circle class="c-hub" cx="100" cy="100" r="5.5"/><circle class="c-pin" cx="100" cy="100" r="1.8"/>
    </g>
    <circle class="c-flash" cx="100" cy="100" r="91"/>
    <circle class="c-pulse" cx="100" cy="100" r="91"/>
    ${[0, 1, 2, 3, 4].map(ring => `<circle class="c-shine" cx="100" cy="100" r="91" style="--ring:${ring}"/>`).join('')}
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

/**
 * The slow chart behind the pages: a faint compass rose and depth lines. Decoration only.
 * The lines repeat every 300 units, so the stylesheet can slide them sideways without a seam.
 */
export function chartBackdrop() {
  const rings = [60, 120, 180, 186].map(r => `<circle cx="200" cy="200" r="${r}"/>`).join('');
  const rays = Array.from({ length: 32 }, (_, index) => {
    const angle = (index * 11.25 * Math.PI) / 180, inner = index % 8 === 0 ? 0 : index % 2 === 0 ? 60 : 120, outer = index % 4 === 0 ? 198 : 180;
    return `<path d="M${round(200 + inner * Math.sin(angle))} ${round(200 - inner * Math.cos(angle))} L${round(200 + outer * Math.sin(angle))} ${round(200 - outer * Math.cos(angle))}"/>`;
  }).join('');
  const wave = (y, height, shift) => {
    let d = `M${-shift} ${y}`;
    for (let x = -shift; x < 2400; x += 300) d += ` q75 ${-height} 150 0 t150 0`;
    return `<path d="${d}"/>`;
  };
  return `<div class="chart-rose-wrap"><svg class="chart-rose" viewBox="0 0 400 400" aria-hidden="true">${rings}${rays}</svg></div>
    <svg class="chart-lines" viewBox="0 0 1800 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><g class="chart-drift">${[
    wave(120, 38, 0), wave(170, 30, 90), wave(430, 44, 210), wave(470, 34, 40), wave(505, 22, 150), wave(760, 40, 120), wave(805, 28, 260)
  ].join('')}</g></svg>`;
}
