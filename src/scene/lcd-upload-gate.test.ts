import assert from 'node:assert/strict';
import test from 'node:test';
import { createLcdUploadGate, samePixels } from './lcd-upload-gate.ts';

/** Two fake canvases whose pixels the test sets; reads return fresh copies, like getImageData. */
function pair() {
  const pixels = { upper: [0, 0, 0], lower: [0, 0] };
  const reads = { upper: 0, lower: 0 };
  const gate = createLcdUploadGate(() => { reads.upper++; return [...pixels.upper]; }, () => { reads.lower++; return [...pixels.lower]; }, 4);
  return { pixels, reads, gate };
}

test('samePixels compares every element and the length', () => {
  assert.equal(samePixels([1, 2, 3], [1, 2, 3]), true);
  assert.equal(samePixels([1, 2, 3], [1, 2, 4]), false);
  assert.equal(samePixels([1, 2], [1, 2, 3]), false);
});

test('the first paint is always uploaded, then identical paints are skipped', () => {
  const { gate } = pair();
  assert.deepEqual(gate.decide(), { upper: true, lower: true });
  assert.deepEqual(gate.decide(), { upper: false, lower: true });
  assert.deepEqual(gate.decide(), { upper: false, lower: false });
  assert.deepEqual(gate.decide(), { upper: false, lower: false });
});

test('a changed screen is uploaded and becomes the new reference', () => {
  const { gate, pixels } = pair();
  gate.decide(); gate.decide(); gate.decide();
  pixels.lower[1] = 7;
  assert.deepEqual(gate.decide(), { upper: false, lower: true });
  assert.deepEqual(gate.decide(), { upper: false, lower: false });
  pixels.upper[0] = 9;
  assert.deepEqual(gate.decide(), { upper: true, lower: true });
  assert.deepEqual(gate.decide(), { upper: false, lower: true });
  assert.deepEqual(gate.decide(), { upper: false, lower: false });
});

test('the lower screen is not read while the upper one changes', () => {
  const { gate, pixels, reads } = pair();
  gate.decide();
  for (let i = 1; i <= 3; i++) { pixels.upper[0] = i; assert.deepEqual(gate.decide(), { upper: true, lower: true }); }
  assert.equal(reads.lower, 0);
});

test('an unread upload discards the references, so nothing is skipped against stale content', () => {
  const { gate, pixels } = pair();
  gate.decide(); gate.decide();
  assert.deepEqual(gate.decide(), { upper: false, lower: false });
  // An input paint uploads unread; its pixels may differ from the references.
  pixels.upper[2] = 5;
  assert.deepEqual(gate.decide(false), { upper: true, lower: true });
  // Content returns to the old references: still uploaded, the textures hold the input frame.
  pixels.upper[2] = 0;
  assert.deepEqual(gate.decide(), { upper: true, lower: true });
  assert.deepEqual(gate.decide(), { upper: false, lower: true });
  assert.deepEqual(gate.decide(), { upper: false, lower: false });
});

test('reset forces the next compared paint to upload', () => {
  const { gate } = pair();
  gate.decide(); gate.decide(); gate.decide();
  gate.reset();
  assert.deepEqual(gate.decide(), { upper: true, lower: true });
});

test('a pair that keeps changing is compared ever less often, and every unread paint uploads', () => {
  const { gate, pixels, reads } = pair();
  const decisions = [];
  for (let i = 0; i < 40; i++) { pixels.upper[0] = i; decisions.push(gate.decide()); }
  assert.ok(decisions.every(value => value.upper && value.lower));
  assert.ok(reads.upper < 20, `reads ${reads.upper}`);
  // Backoff is capped: comparisons continue, so a screen that settles is found.
  const before = reads.upper;
  let skipped = false;
  for (let i = 0; i < 20 && !skipped; i++) { const value = gate.decide(); skipped = !value.upper && !value.lower; }
  assert.ok(skipped);
  assert.ok(reads.upper > before);
});

test('a single change does not delay the next comparison', () => {
  const { gate, pixels, reads } = pair();
  gate.decide(); gate.decide(); gate.decide();
  pixels.upper[0] = 1;
  gate.decide();
  const before = reads.upper;
  assert.deepEqual(gate.decide(), { upper: false, lower: true });
  assert.equal(reads.upper, before + 1);
});
