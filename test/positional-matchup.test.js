import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPositionalMatchupIntelligence } from '../src/intelligence/positional-matchup.js';

const footballGame = (prefix, passYards, rushYards, sacks = 2) => ({
  gameId: `${prefix}-1`, status: 'completed', date: '2026-11-01T18:00:00Z',
  stats: { netpassingyards: passYards, passingyards: passYards, passingattempts: 30, rushingyards: rushYards, rushingattempts: 28, sacks, interceptions: 2, rushingtouchdowns: 2, passingtouchdowns: 3 },
  againstStats: { netpassingyards: 180, passingyards: 190, rushingyards: 105, sacks: 1 }
});

test('positional engine reports independent football matchup groups without changing a projection', () => {
  const result = buildPositionalMatchupIntelligence({ sport: 'football', gamesA: [footballGame('a', 330, 180)], gamesB: [footballGame('b', 220, 90)], names: { A: 'Alpha', B: 'Beta' } });
  assert.equal(result.version, 'positional-matchup-v1');
  assert.equal(result.matchups.length, 5);
  assert.equal(result.matchups[0].teams, undefined);
  assert.equal(result.matchups[0].metrics.find(row => row.metric === 'Passing yards').A, 330);
  assert.equal(result.matchups[0].playerLevelAvailable, false);
  assert.ok(result.matchups[0].dataCompleteness >= 0);
});

test('missing statistics are unavailable and do not become zero or a fabricated score', () => {
  const result = buildPositionalMatchupIntelligence({ sport: 'football', gamesA: [{ status: 'completed' }], gamesB: [{ status: 'completed' }], names: { A: 'A', B: 'B' } });
  const pass = result.matchups[0];
  assert.equal(pass.score, null);
  assert.equal(pass.advantage, 'Unavailable');
  assert.equal(pass.metrics.find(row => row.metric === 'Passing yards').A, null);
  assert.match(pass.explanation, /No comparable/);
});

test('basketball returns an explicit limitation instead of mislabeling basketball stats as football positions', () => {
  const result = buildPositionalMatchupIntelligence({ sport: 'basketball', gamesA: [], gamesB: [] });
  assert.equal(result.available, false);
  assert.equal(result.matchups.length, 0);
  assert.match(result.note, /provider supplies/);
});
