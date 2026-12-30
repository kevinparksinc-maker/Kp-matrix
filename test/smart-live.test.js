import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSmartLiveIntelligence } from '../src/gameday/smart-live.js';

test('smart projection blends pregame total with live pace using elapsed-game weight', () => {
  const result = buildSmartLiveIntelligence({
    sport: 'nba', homeScore: 55, awayScore: 45, elapsedMinutes: 12, regulationMinutes: 48,
    pregameHome: 110, pregameAway: 105
  });
  assert.equal(result.rawPaceTotal, 400);
  assert.equal(result.liveWeight, 0.25);
  assert.equal(result.pregameWeight, 0.75);
  assert.equal(result.blendedTotal, 278.75);
  assert.equal(result.adjustedTotal, 278.75);
});

test('smart projection abstains when live clock or score is unavailable', () => {
  const result = buildSmartLiveIntelligence({
    sport: 'nba', homeScore: 55, awayScore: 45, elapsedMinutes: null, regulationMinutes: 48,
    pregameHome: 110, pregameAway: 105
  });
  assert.equal(result.rawPaceTotal, null);
  assert.equal(result.blendedTotal, null);
  assert.equal(result.adjustedTotal, null);
});

test('close late basketball game exposes a small foul-risk adjustment', () => {
  const result = buildSmartLiveIntelligence({
    sport: 'nba', homeScore: 100, awayScore: 98, elapsedMinutes: 46, regulationMinutes: 48,
    pregameHome: 110, pregameAway: 105
  });
  assert.equal(result.marginAdjustment, 0.75);
  assert.match(result.marginSignal, /foul-risk/);
  assert.equal(result.adjustedTotal, result.blendedTotal + 0.75);
});

test('late blowout exposes a small slowdown adjustment', () => {
  const result = buildSmartLiveIntelligence({
    sport: 'nba', homeScore: 110, awayScore: 90, elapsedMinutes: 44, regulationMinutes: 48,
    pregameHome: 110, pregameAway: 105
  });
  assert.equal(result.marginAdjustment, -0.75);
  assert.match(result.marginSignal, /Blowout slowdown/);
});

test('live pattern flags compare observed consecutive scoring intervals', () => {
  const result = buildSmartLiveIntelligence({
    sport: 'nba', homeScore: 40, awayScore: 38, elapsedMinutes: 10, regulationMinutes: 48,
    pregameHome: 110, pregameAway: 105,
    snapshots: [
      { elapsedMinutes: 4, homeScore: 14, awayScore: 12 },
      { elapsedMinutes: 7, homeScore: 24, awayScore: 21 },
      { elapsedMinutes: 10, homeScore: 40, awayScore: 38 }
    ]
  });
  assert.ok(result.signals.some(signal => signal.type === 'accelerating'));
  assert.ok(result.signals.some(signal => signal.type === 'hot_run'));
});

test('line movement is reported only when current and prior observed line values exist', () => {
  const result = buildSmartLiveIntelligence({
    sport: 'nba', homeScore: 40, awayScore: 38, elapsedMinutes: 10, regulationMinutes: 48,
    pregameHome: 110, pregameAway: 105, sportsbookLine: 220.5,
    snapshots: [
      { elapsedMinutes: 7, homeScore: 24, awayScore: 21, line: 218.5 },
      { elapsedMinutes: 10, homeScore: 40, awayScore: 38, line: 219.5 }
    ]
  });
  assert.deepEqual(result.lineMovement, {
    previous: 219.5, current: 220.5, change: 1, direction: 'up', source: 'observed_snapshots'
  });
  assert.ok(result.signals.some(signal => signal.type === 'line_movement'));
});
