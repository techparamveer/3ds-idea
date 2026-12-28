import assert from 'node:assert/strict';
import test from 'node:test';
import { createRenderSchedule } from './render-schedule.ts';

const pose = [140, -.4, 0, 1, 1, 1.6, 0];

test('the first frame is a full render with shadows', () => {
  assert.deepEqual(createRenderSchedule().plan(pose), { render: true, lcdOnly: false, shadows: true });
});

test('an unchanged presented frame needs no render', () => {
  const schedule = createRenderSchedule(); schedule.presented(pose);
  assert.deepEqual(schedule.plan(pose), { render: false, lcdOnly: false, shadows: false });
});

test('an LCD texture change alone redraws only the displays', () => {
  const schedule = createRenderSchedule(); schedule.presented(pose);
  schedule.invalidateLcd();
  assert.deepEqual(schedule.plan(pose), { render: true, lcdOnly: true, shadows: false });
  schedule.presented(pose);
  assert.deepEqual(schedule.plan(pose), { render: false, lcdOnly: false, shadows: false });
});

test('any other invalidation or pose motion forces a full render', () => {
  const invalidated = createRenderSchedule(); invalidated.presented(pose);
  invalidated.invalidateLcd(); invalidated.invalidate();
  assert.deepEqual(invalidated.plan(pose), { render: true, lcdOnly: false, shadows: false });
  const moved = createRenderSchedule(); moved.presented(pose);
  moved.invalidateLcd();
  assert.deepEqual(moved.plan([...pose.slice(0, 6), .5]), { render: true, lcdOnly: false, shadows: true });
  // A pressed control adds samples: a different length is motion.
  assert.equal(moved.plan([...pose, 7, .1]).lcdOnly, false);
});

test('a full invalidation is not lost to a later LCD-only paint', () => {
  const schedule = createRenderSchedule(); schedule.presented(pose);
  schedule.invalidate(); schedule.invalidateLcd();
  assert.equal(schedule.plan(pose).lcdOnly, false);
  assert.equal(schedule.plan(pose).lcdOnly, false, 'planning alone does not consume an invalidation');
});

test('a pose creeping by less than epsilon redraws LCD changes in full', () => {
  // A damped pitch still settling: no motion by the epsilon test, but the
  // displays' depth moved, so LCD-only would keep stale texels behind it.
  const schedule = createRenderSchedule(); schedule.presented(pose);
  const creeping = [pose[0], pose[1], 1e-9, ...pose.slice(3)];
  assert.deepEqual(schedule.plan(creeping), { render: false, lcdOnly: false, shadows: false });
  schedule.invalidateLcd();
  assert.deepEqual(schedule.plan(creeping), { render: true, lcdOnly: false, shadows: false });
  schedule.presented(creeping);
  schedule.invalidateLcd();
  assert.equal(schedule.plan(creeping).lcdOnly, true, 'once a full render has drawn this exact pose');
  schedule.presented(creeping, true);
  schedule.invalidateLcd();
  assert.equal(schedule.plan([pose[0], pose[1], 2e-9, ...pose.slice(3)]).lcdOnly, false, 'an LCD-only frame does not become the reference');
});
