import assert from 'node:assert/strict';
import { FRAME, PIECES, chartBackdrop, crackOpacity, movingPiece, pieceProgress, pieceSpot, repairCompass } from './compass.js';

// Smashed at nothing done, whole at everything done.
const broken = repairCompass(0, 'None of 5 "done" <this> week'), whole = repairCompass(1);
assert.equal((broken.match(/data-piece=/g) || []).length, PIECES);
assert.ok((broken.match(/data-crack=/g) || []).length >= 7, 'a smashed compass has plenty of cracks');
assert.ok(broken.includes('--p:0;') && !broken.includes('class="repair whole"'));
assert.ok(whole.includes('class="repair whole"') && !whole.includes('--p:0;'));
assert.ok(broken.includes('&quot;done&quot; &lt;this&gt;'), 'the label is made safe');
assert.ok(broken.includes(`viewBox="${FRAME.min} ${FRAME.min} ${FRAME.size} ${FRAME.size}"`));

// Pieces mend one after another, clockwise from north; cracks seal in step.
assert.deepEqual([0, 1, 7].map(index => pieceProgress(0.125, index)), [1, 0, 0]);
assert.deepEqual([pieceProgress(0.5, 3), pieceProgress(0.5, 4), pieceProgress(0.0625, 0)], [1, 0, 0.5]);
assert.deepEqual([crackOpacity(0, 0), crackOpacity(1, 8), crackOpacity(0.5, 0)], [1, 0, 0]);
// The piece being worked on, and where its rim is in the drawing.
assert.deepEqual([0, 0.01, 0.125, 0.126, 0.5, 1].map(movingPiece), [0, 0, 0, 1, 3, 7]);
for (let index = 0; index < PIECES; index++) { const spot = pieceSpot(index); assert.ok(spot.x > 0 && spot.x < 1 && spot.y > 0 && spot.y < 1); }
assert.ok(pieceSpot(0).y < 0.2 && Math.abs(pieceSpot(0).x - 0.5) < 0.01, 'north is top centre');
assert.ok(pieceSpot(4).y > 0.8);

// The backdrop is decoration: hidden from screen readers, and its lines cover a full slide.
const chart = chartBackdrop();
assert.equal((chart.match(/aria-hidden="true"/g) || []).length, 2);
assert.ok(chart.includes('chart-rose') && chart.includes('chart-drift'));

console.log('Compass tests passed.');
