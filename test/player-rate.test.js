import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGameRateLadder } from '../public/game-rate-ladder.js';

test('international basketball rate ladder projects game totals over 40 regulation minutes', () => {
  const result = buildGameRateLadder({ line: 165.5, regulationMinutes: 40 });
  assert.equal(result.requiredPPM, 4.14);
  assert.deepEqual(result.scenarios.map(x => x.projectedTotal), [120, 140, 160, 180]);
  assert.deepEqual(result.scenarios.map(x => x.differenceFromLine), [-45.5, -25.5, -5.5, 14.5]);
});

test('live ladder subtracts current points and elapsed time before projecting the remaining game', () => {
  const result = buildGameRateLadder({ line: 165.5, regulationMinutes: 40, currentPoints: 82, elapsedMinutes: 20 });
  assert.equal(result.currentPPM, 4.1);
  assert.equal(result.requiredPPM, 4.18);
  assert.deepEqual(result.scenarios.map(x => x.projectedTotal), [142, 152, 162, 172]);
});

test('NBA regulation length and invalid inputs are handled without invented values', () => {
  assert.equal(buildGameRateLadder({ line: 224.5, regulationMinutes: 48 }).requiredPPM, 4.68);
  assert.equal(buildGameRateLadder({ line: 160, regulationMinutes: 40, elapsedMinutes: 41 }).available, false);
});
