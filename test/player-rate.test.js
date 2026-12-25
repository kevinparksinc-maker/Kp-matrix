import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlayerRateLadder } from '../public/player-rate.js';

test('player rate ladder projects 3.0, 3.5, 4.0 and 4.5 PPM over expected minutes', () => {
  const result = buildPlayerRateLadder({ line: 24.5, expectedMinutes: 30 });
  assert.equal(result.requiredPPM, 0.82);
  assert.deepEqual(result.scenarios.map(x => x.projectedPoints), [90, 105, 120, 135]);
  assert.deepEqual(result.scenarios.map(x => x.differenceFromLine), [65.5, 80.5, 95.5, 110.5]);
});

test('live player ladder works backward from points scored and remaining expected minutes', () => {
  const result = buildPlayerRateLadder({ line: 24.5, expectedMinutes: 30, pointsScored: 12, minutesPlayed: 18 });
  assert.equal(result.currentPPM, 0.67);
  assert.equal(result.requiredPPM, 1.04);
  assert.deepEqual(result.scenarios.map(x => x.projectedPoints), [48, 54, 60, 66]);
});

test('missing or impossible inputs abstain instead of manufacturing projections', () => {
  assert.equal(buildPlayerRateLadder({ line: 20, expectedMinutes: null }).available, false);
  assert.equal(buildPlayerRateLadder({ line: 20, expectedMinutes: 25, minutesPlayed: 26 }).available, false);
});
