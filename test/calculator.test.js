import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateRows, projectedStat } from '../src/calculator.js';

test('projected stat subtracts half of the offensive-defensive differential', () => {
  assert.equal(projectedStat(85, 71), 78);
});

test('manual matchup returns score, winner, margin, total, and category advantages', () => {
  const result = calculateRows({
    sport: 'basketball',
    teamAName: 'A',
    teamBName: 'B',
    rows: [
      { key: 'points', label: 'Points', offenseA: 85, defenseB: 71, offenseB: 82, defenseA: 74 },
      { label: 'Rebounds', offenseA: 40, defenseB: 35, offenseB: 38, defenseA: 36 }
    ]
  });
  assert.deepEqual(result.score, { A: 78, B: 78, winner: 'Tie', margin: 0, total: 156 });
  assert.equal(result.rows[1].projectionA, 37.5);
  assert.equal(result.rows[1].advantage, 'A');
});
