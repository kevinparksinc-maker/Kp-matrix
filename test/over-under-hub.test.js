import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateOverUnder, REGULATION } from '../src/gameday/calculations.js';

test('REGULATION includes 40-minute international and women’s college leagues alongside NBA 48m', () => {
  assert.equal(REGULATION.nba.minutes, 48);
  assert.equal(REGULATION.basketball.minutes, 40);
  assert.equal(REGULATION.wcb.minutes, 40);
  assert.equal(REGULATION.euroleague.minutes, 40);
  assert.equal(REGULATION.eurocup.minutes, 40);
  assert.equal(REGULATION.kbl.minutes, 40);
  assert.equal(REGULATION.bleague.minutes, 40);
});

test('evaluateOverUnder computes live OVER, UNDER, PUSH, PPM, points needed, and required PPM', () => {
  const over = evaluateOverUnder({
    awayScore: 60,
    homeScore: 56,
    elapsedMinutes: 24,
    regulationMinutes: 48,
    line: 224.5,
    status: 'live'
  });
  assert.equal(over.combinedScore, 116);
  assert.equal(over.remainingMinutes, 24);
  assert.ok(Math.abs(over.currentPPM - 116 / 24) < 1e-6);
  assert.ok(Math.abs(over.paceProjection - 232) < 1e-6);
  assert.ok(Math.abs(over.pointsNeeded - 108.5) < 1e-6);
  assert.ok(Math.abs(over.requiredRemainingPPM - 108.5 / 24) < 1e-6);
  assert.ok(Math.abs(over.diffFromLine - 7.5) < 1e-6);
  assert.equal(over.call, 'OVER');

  const under = evaluateOverUnder({
    awayScore: 34,
    homeScore: 32,
    elapsedMinutes: 20,
    regulationMinutes: 40,
    line: 158.5,
    status: 'live'
  });
  assert.equal(under.paceProjection, 132);
  assert.ok(Math.abs(under.diffFromLine - (-26.5)) < 1e-6);
  assert.equal(under.call, 'UNDER');

  const push = evaluateOverUnder({
    awayScore: 40,
    homeScore: 40,
    elapsedMinutes: 20,
    regulationMinutes: 40,
    line: 160,
    status: 'live'
  });
  assert.equal(push.call, 'PUSH');
});

test('evaluateOverUnder handles final results, missing lines, missing clock, and overtime cleanly', () => {
  const hitOver = evaluateOverUnder({
    awayScore: 99,
    homeScore: 105,
    elapsedMinutes: 40,
    regulationMinutes: 40,
    line: 198.5,
    status: 'final'
  });
  assert.equal(hitOver.combinedScore, 204);
  assert.equal(hitOver.call, 'HIT OVER');

  const stayedUnder = evaluateOverUnder({
    awayScore: 73,
    homeScore: 69,
    elapsedMinutes: 40,
    regulationMinutes: 40,
    line: 150.5,
    status: 'final'
  });
  assert.equal(stayedUnder.call, 'STAYED UNDER');

  const noLine = evaluateOverUnder({
    awayScore: 44,
    homeScore: 41,
    elapsedMinutes: 20,
    regulationMinutes: 40,
    line: null,
    status: 'live'
  });
  assert.equal(noLine.call, 'ENTER LINE');
  assert.equal(noLine.paceProjection, 170);

  const ot = evaluateOverUnder({
    awayScore: 95,
    homeScore: 95,
    elapsedMinutes: 40,
    regulationMinutes: 40,
    line: 185.5,
    status: 'live',
    overtime: true
  });
  assert.equal(ot.call, 'OVERTIME');
  assert.equal(ot.paceProjection, null);
});
