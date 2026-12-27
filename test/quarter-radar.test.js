import test from 'node:test';
import assert from 'node:assert/strict';
import { buildQuarterFlags } from '../src/gameday/quarter-radar.js';

const now = new Date('2026-12-26T20:00:00.000Z');

function historicalGame(index) {
  const date = new Date(now.getTime() - (index + 2) * 86400000).toISOString();
  const totals = [
    46 + (index % 7) * 2,
    40 + (index % 6) * 2,
    48 + (index % 5) * 2,
    44 + (index % 8) * 2
  ];
  return {
    id: `history-${index}`,
    status: 'final',
    startsAt: date,
    scoreByPeriod: totals.map((total, i) => ({
      period: i + 1,
      away: Math.floor(total / 2),
      home: Math.ceil(total / 2)
    }))
  };
}

test('flags completed quarters that are unusually high or low against prior samples', () => {
  const games = Array.from({ length: 30 }, (_, i) => historicalGame(i));
  games.push({
    id: 'high-game',
    status: 'final',
    startsAt: new Date(now.getTime() - 3600000).toISOString(),
    scoreByPeriod: [
      { period: 1, away: 42, home: 42 },
      { period: 2, away: 7, home: 8 },
      { period: 3, away: 25, home: 24 },
      { period: 4, away: 24, home: 23 }
    ]
  });

  const result = buildQuarterFlags(games, { now, minSamples: 25 });
  assert.ok(result.flags.some(flag => flag.gameId === 'high-game' && flag.quarter === 1 && flag.direction === 'high'));
  assert.ok(result.flags.some(flag => flag.gameId === 'high-game' && flag.quarter === 2 && flag.direction === 'low'));
});

test('does not flag a quarter while it is still in progress', () => {
  const games = Array.from({ length: 30 }, (_, i) => historicalGame(i));
  games.push({
    id: 'live-game',
    status: 'live',
    period: 2,
    startsAt: new Date(now.getTime() - 1800000).toISOString(),
    scoreByPeriod: [
      { period: 1, away: 35, home: 35 },
      { period: 2, away: 40, home: 40 }
    ]
  });

  const result = buildQuarterFlags(games, { now, minSamples: 25 });
  const liveFlags = result.flags.filter(flag => flag.gameId === 'live-game');
  assert.deepEqual(liveFlags.map(flag => flag.quarter), [1]);
});

test('waits for a minimum historical sample instead of inventing a baseline', () => {
  const games = Array.from({ length: 10 }, (_, i) => historicalGame(i));
  games.push({
    id: 'new-game',
    status: 'final',
    startsAt: new Date(now.getTime() - 3600000).toISOString(),
    scoreByPeriod: [{ period: 1, away: 45, home: 45 }]
  });

  const result = buildQuarterFlags(games, { now, minSamples: 25 });
  assert.equal(result.flags.length, 0);
  assert.equal(result.baseline.q1.samples, 11);
});
