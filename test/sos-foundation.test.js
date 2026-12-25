import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyOpponentTier,
  compareStrengthOfSchedule,
  computeScheduleComponent,
  normalizePowerIndexTeam,
  normalizeRankToStrengthScore,
  parseOrdinalRank,
  quickSosMismatch,
  summarizeOsosDsos
} from '../src/sos.js';
import { compareTeamGames } from '../src/matchup.js';
import { buildEvidence } from '../src/reasoning.js';

const makeUnit = (p = 70, twoMade = 20) => ({
  possessions: p,
  twoPointFieldGoals: { made: twoMade, attempted: 40 },
  threePointFieldGoals: { made: 8, attempted: 24 },
  freeThrows: { made: 12, attempted: 16 },
  rebounds: { offensive: 10, defensive: 25 },
  turnovers: { total: 12 }
});

test('parseOrdinalRank handles ESPN ordinal strings and blanks safely', () => {
  assert.equal(parseOrdinalRank('68th'), 68);
  assert.equal(parseOrdinalRank('180th'), 180);
  assert.equal(parseOrdinalRank('Tied-2nd'), 2);
  assert.equal(parseOrdinalRank('1st'), 1);
  assert.equal(parseOrdinalRank('-'), null);
  assert.equal(parseOrdinalRank(null), null);
  assert.equal(parseOrdinalRank(''), null);
});

test('normalizePowerIndexTeam parses real ESPN BPI/Resume basketball and FPI football shapes', () => {
  const cbbMeta = [
    { name: 'bpi', names: ['bpi', 'bpirank', 'bpisevendaychangerank', 'bpioffense', 'bpidefense', 'chancewinconfortie', 'sosremrank', 'wins', 'losses'] },
    { name: 'resume', names: ['sorrank', 'projectedtournamentseed', 'projectedtournamentorder', 'top50bpiwins', 'top50bpilosses', 'sospastrank', 'sosoutofconfpastrank'] }
  ];
  const gtwn = normalizePowerIndexTeam({
    team: { id: '46', displayName: 'Georgetown Hoyas', abbreviation: 'GTWN' },
    categories: [
      { name: 'bpi', totals: ['6.1', '95th', 'Tied-2nd', '5.4', '0.6', '<0.1%', '3rd', '9', '4'] },
      { name: 'resume', totals: ['78th', '-', '95', '0', '2', '158th', '199th'] }
    ]
  }, cbbMeta, 'basketball');

  assert.equal(gtwn.record, '9-4');
  assert.equal(gtwn.sosRank, 158);
  assert.equal(gtwn.sosNonConfRank, 199);
  assert.equal(gtwn.sosRemainingRank, 3);
  assert.equal(gtwn.sorRank, 78);
  assert.equal(gtwn.powerRank, 95);
  assert.equal(gtwn.top50Record, '0-2');

  const cfbMeta = [
    { name: 'fpi', names: ['fpi', 'fpirank', 'rankchange7days', 'projectedw', 'projectedl', 'probwinout', 'prob6wins', 'probwindiv', 'probmakeplayoffs', 'probmaketitlegame', 'probwintitle', 'probwinconf', 'numwins', 'numlosses', 'numties'] },
    { name: 'resume', names: ['fpirank', 'accomplishmentrank', 'avgsosrank', 'sosremainingrank', 'gamecontrolrank', 'avgingamewprank', 'cfp'] }
  ];
  const uga = normalizePowerIndexTeam({
    team: { id: '61', displayName: 'Georgia Bulldogs', abbreviation: 'UGA' },
    categories: [
      { name: 'fpi', totals: ['30.7', '1st', '-', '12.0', '1.0', '0%', '-', '-', '-', '-', '-', '-', '11', '1', '0'] },
      { name: 'resume', totals: ['1st', '2nd', '17th', '14th', '1st', '1st', '-'] }
    ]
  }, cfbMeta, 'football');

  assert.equal(uga.record, '11-1');
  assert.equal(uga.sosRank, 17);
  assert.equal(uga.sorRank, 2);
  assert.equal(uga.powerRank, 1);
  assert.equal(uga.ratingSystem, 'FPI');
});

test('compareStrengthOfSchedule flags 10-4 (#68 SOS) vs 10-4 (#180 SOS) similar-record mismatch', () => {
  const teamASos = {
    source: 'ESPN BPI / Resume Power Index',
    ratingSystem: 'BPI',
    record: '10-4',
    winPct: 71.43,
    sosRank: 68,
    sosRemainingRank: 45,
    sosNonConfRank: 52,
    sorRank: 34,
    powerRank: 41,
    top50Record: '3-3'
  };
  const teamBSos = {
    source: 'ESPN BPI / Resume Power Index',
    ratingSystem: 'BPI',
    record: '10-4',
    winPct: 71.43,
    sosRank: 180,
    sosRemainingRank: 112,
    sosNonConfRank: 240,
    sorRank: 109,
    powerRank: 122,
    top50Record: '0-2'
  };

  const gamesA = [
    { gameId: 'a1', points: 78, opponentPoints: 72, opponentPowerRank: 35, opponentWinPct: 72 },
    { gameId: 'a2', points: 71, opponentPoints: 75, opponentPowerRank: 18, opponentWinPct: 80 },
    { gameId: 'a3', points: 84, opponentPoints: 68, opponentPowerRank: 82, opponentWinPct: 58 },
    { gameId: 'a4', points: 88, opponentPoints: 64, opponentPowerRank: 220, opponentWinPct: 32 }
  ];
  const gamesB = [
    { gameId: 'b1', points: 62, opponentPoints: 82, opponentPowerRank: 40, opponentWinPct: 70 },
    { gameId: 'b2', points: 85, opponentPoints: 66, opponentPowerRank: 245, opponentWinPct: 28 },
    { gameId: 'b3', points: 89, opponentPoints: 62, opponentPowerRank: 290, opponentWinPct: 22 },
    { gameId: 'b4', points: 81, opponentPoints: 70, opponentPowerRank: 175, opponentWinPct: 44 }
  ];

  const cmp = compareStrengthOfSchedule({
    sport: 'basketball',
    teamAName: 'Battle-Tested State',
    teamBName: 'Soft-Schedule Tech',
    teamASos,
    teamBSos,
    gamesA,
    gamesB
  });

  assert.equal(cmp.severity, 'major');
  assert.equal(cmp.similarRecord, true);
  assert.equal(cmp.recordMismatchAlert, true);
  assert.equal(cmp.sosGap, 112);
  assert.equal(cmp.tougherTeam, 'A');
  assert.match(cmp.headline, /10-4 vs 10-4/);
  assert.match(cmp.headline, /#68/);
  assert.match(cmp.headline, /#180/);
  assert.match(cmp.headline, /112-spot gap/);

  // Opponent-tier splits prove Team A beat Top-100 opponents while Team B got blown out.
  assert.equal(cmp.A.splits.vsStrong.record, '2-1');
  assert.equal(cmp.B.splits.vsStrong.record, '0-1');
  assert.equal(cmp.B.splits.vsStrong.margin, -20);
  assert.equal(classifyOpponentTier(35, 'basketball'), 'Top 50');
  assert.equal(classifyOpponentTier(245, 'basketball'), '201+');

  // Game Day pill helper matches.
  const pill = quickSosMismatch(teamASos, teamBSos, 'basketball', 'Battle-Tested State', 'Soft-Schedule Tech');
  assert.equal(pill.recordMismatchAlert, true);
  assert.equal(pill.gap, 112);
});

test('compareTeamGames and buildEvidence attach strengthOfSchedule while preserving 50/50 baseline', () => {
  const gamesA = [0, 1, 2, 3].map(i => ({
    gameId: `a${i}`, date: `2026-11-0${i + 1}T00:00:00Z`, status: 'completed',
    points: 76, opponentPoints: 70, opponentPowerRank: 40 + i * 10, opponentWinPct: 70,
    stats: makeUnit(70, 20), againstStats: makeUnit(70, 18)
  }));
  const gamesB = [0, 1, 2, 3].map(i => ({
    gameId: `b${i}`, date: `2026-11-0${i + 1}T00:00:00Z`, status: 'completed',
    points: 76, opponentPoints: 70, opponentPowerRank: 210 + i * 10, opponentWinPct: 32,
    stats: makeUnit(70, 20), againstStats: makeUnit(70, 18)
  }));

  const result = compareTeamGames({
    sport: 'basketball',
    teamA: { teamId: '1', teamName: 'Alpha', games: gamesA, sos: { record: '10-4', winPct: 71.4, sosRank: 68, sorRank: 30, powerRank: 35, ratingSystem: 'BPI' } },
    teamB: { teamId: '2', teamName: 'Beta', games: gamesB, sos: { record: '10-4', winPct: 71.4, sosRank: 180, sorRank: 110, powerRank: 120, ratingSystem: 'BPI' } },
    retrievedAt: '2026-11-20T00:00:00Z'
  });

  // Original 50/50 Relational Matrix baseline stays completely untouched (73 - 73).
  assert.equal(result.windows.season.midpointBaseline.A, 73);
  assert.equal(result.windows.season.midpointBaseline.B, 73);

  // Foundational SOS context appears on every window AND top level.
  assert.equal(result.strengthOfSchedule.recordMismatchAlert, true);
  assert.equal(result.windows.season.strengthOfSchedule.sosGap, 112);
  assert.equal(result.windows.last5.strengthOfSchedule.sosGap, 112);
  assert.equal(result.windows.last3.strengthOfSchedule.sosGap, 112);

  // AI evidence packet includes SOS foundation.
  const evidence = buildEvidence(result, 'season');
  assert.equal(evidence.items.strengthOfSchedule.sosGap, 112);
  assert.equal(evidence.items['season.strengthOfSchedule'].recordMismatchAlert, true);
});

test('normalizeRankToStrengthScore normalizes rank direction consistently and never turns missing into zero', () => {
  // Standard ranking: #1 is best (100), #N is worst (0).
  assert.equal(normalizeRankToStrengthScore(1, 365, 'lower_is_better'), 100);
  assert.equal(normalizeRankToStrengthScore(183, 365, 'lower_is_better'), 50);
  assert.equal(normalizeRankToStrengthScore(365, 365, 'lower_is_better'), 0);
  assert.equal(normalizeRankToStrengthScore(1, 1, 'lower_is_better'), 100);

  // Inverted ranking: higher rank number means stronger opponent.
  assert.equal(normalizeRankToStrengthScore(100, 100, 'higher_is_better'), 100);
  assert.equal(normalizeRankToStrengthScore(1, 100, 'higher_is_better'), 0);
  assert.equal(normalizeRankToStrengthScore(50.5, 100, 'higher_is_better'), 50);

  // Missing / invalid values strictly return null.
  assert.equal(normalizeRankToStrengthScore(null, 365), null);
  assert.equal(normalizeRankToStrengthScore(undefined, 365), null);
  assert.equal(normalizeRankToStrengthScore(0, 365), null);
  assert.equal(normalizeRankToStrengthScore(-5, 365), null);
  assert.equal(normalizeRankToStrengthScore(10, null), null);
});

test('normalizePowerIndexTeam extracts separate offenseRank and defenseRank from basketball ranks[] and football efficiencies', () => {
  const cbbMeta = [
    { name: 'bpi', names: ['bpi', 'bpirank', 'bpisevendaychangerank', 'bpioffense', 'bpidefense'] }
  ];
  const ill = normalizePowerIndexTeam({
    team: { id: '356', displayName: 'Illinois Fighting Illini', abbreviation: 'ILL' },
    categories: [
      {
        name: 'bpi',
        totals: ['28.3', '1st', '-', '18.3', '9.9'],
        ranks: ['1st', '1st', '-', '1st', '15th']
      }
    ]
  }, cbbMeta, 'basketball');
  assert.equal(ill.offenseRank, 1);
  assert.equal(ill.defenseRank, 15);
  assert.equal(ill.offenseRating, 18.3);
  assert.equal(ill.defenseRating, 9.9);
  assert.equal(ill.offenseRankDirection, 'lower_is_better');
  assert.equal(ill.defenseRankDirection, 'lower_is_better');

  const cfbMeta = [
    { name: 'fpi', names: ['fpi', 'fpirank', 'numwins', 'numlosses', 'numties'] },
    { name: 'efficiencies', names: ['totefficiency', 'totefficiencyrank', 'offefficiency', 'offefficiencyrank', 'defefficiency', 'defefficiencyrank'] }
  ];
  const uga = normalizePowerIndexTeam({
    team: { id: '61', displayName: 'Georgia Bulldogs', abbreviation: 'UGA' },
    categories: [
      { name: 'fpi', totals: ['30.7', '1st', '12', '1', '0'] },
      { name: 'efficiencies', totals: ['93.9', '1st', '91.8', '1st', '86.7', '5th'] }
    ]
  }, cfbMeta, 'football');
  assert.equal(uga.offenseRank, 1);
  assert.equal(uga.defenseRank, 5);
  assert.equal(uga.offenseRating, 91.8);
  assert.equal(uga.defenseRating, 86.7);
});

test('OSOS and DSOS stay independent, sum exact equal-weight contributions, deduplicate, and exclude future/missing games', () => {
  // Total league = 101 teams so formula (101 - rank) / 100 * 100 is exact: score = 101 - rank.
  // Team A faced ELITE defenses (#1, #11, #21 -> scores 100, 90, 80 -> OSOS = 90)
  // and WEAK offenses (#81, #91, #101 -> scores 20, 10, 0 -> DSOS = 10).
  const gamesA = [
    { gameId: 'g1', date: '2026-11-01T00:00:00Z', status: 'completed', opponent: 'Lockdown U', opponentOffenseRank: 81, opponentDefenseRank: 1, opponentOffenseRating: -5, opponentDefenseRating: 12 },
    { gameId: 'g2', date: '2026-11-05T00:00:00Z', status: 'completed', opponent: 'Iron Defense', opponentOffenseRank: 91, opponentDefenseRank: 11, opponentOffenseRating: -7, opponentDefenseRating: 9 },
    { gameId: 'g3', date: '2026-11-10T00:00:00Z', status: 'completed', opponent: 'Brick Wall', opponentOffenseRank: 101, opponentDefenseRank: 21, opponentOffenseRating: -10, opponentDefenseRating: 6 },
    // Duplicate of g3 — MUST NOT be double-counted!
    { gameId: 'g3', date: '2026-11-10T00:00:00Z', status: 'completed', opponent: 'Brick Wall', opponentOffenseRank: 101, opponentDefenseRank: 21, opponentOffenseRating: -10, opponentDefenseRating: 6 },
    // Future unplayed game — MUST be excluded!
    { gameId: 'g4', date: '2026-12-20T00:00:00Z', status: 'scheduled', opponent: 'Future State', opponentOffenseRank: 1, opponentDefenseRank: 1 },
    // Completed game after asOf cutoff — MUST be excluded!
    { gameId: 'g5', date: '2026-11-25T00:00:00Z', status: 'completed', opponent: 'After Cutoff', opponentOffenseRank: 1, opponentDefenseRank: 1 },
    // Missing defense rank (non-D1 opponent) — MUST be excluded from OSOS, never zero!
    { gameId: 'g6', date: '2026-11-12T00:00:00Z', status: 'completed', opponent: 'Missing Ranks College', opponentOffenseRank: null, opponentDefenseRank: null }
  ];

  // Team B faced the exact opposite: WEAK defenses (#81, #91, #101 -> OSOS = 10)
  // and ELITE offenses (#1, #11, #21 -> DSOS = 90).
  const gamesB = [
    { gameId: 'b1', date: '2026-11-01T00:00:00Z', status: 'completed', opponent: 'Track Meet U', opponentOffenseRank: 1, opponentDefenseRank: 81, opponentOffenseRating: 15, opponentDefenseRating: -6 },
    { gameId: 'b2', date: '2026-11-05T00:00:00Z', status: 'completed', opponent: 'Shootout State', opponentOffenseRank: 11, opponentDefenseRank: 91, opponentOffenseRating: 11, opponentDefenseRating: -8 },
    { gameId: 'b3', date: '2026-11-10T00:00:00Z', status: 'completed', opponent: 'Air Raid Tech', opponentOffenseRank: 21, opponentDefenseRank: 101, opponentOffenseRating: 8, opponentDefenseRating: -10 }
  ];

  const leagueContext = { totalTeams: 101, offenseRatingMean: 0.5, defenseRatingMean: 0.5, ratingSystem: 'BPI', unitRatingLabel: 'ESPN BPI' };
  const splitA = summarizeOsosDsos({ games: gamesA, sport: 'basketball', leagueContext, asOf: '2026-11-20T00:00:00Z' });

  // Deduplication + future/cutoff + missing-data verification:
  assert.equal(splitA.osos.excludedDuplicates, 1);
  assert.equal(splitA.osos.excludedFutureOrIncomplete, 2);
  assert.equal(splitA.osos.totalCompletedGames, 4);
  assert.equal(splitA.osos.includedGames, 3);
  assert.equal(splitA.osos.missingOpponents, 1);

  // Exact OSOS & DSOS numbers:
  assert.equal(splitA.osos.score, 90);
  assert.equal(splitA.osos.medianScore, 90);
  assert.equal(splitA.osos.averageRank, 11);
  assert.equal(splitA.osos.strongestOpponent.opponent, 'Lockdown U');
  assert.equal(splitA.osos.weakestOpponent.opponent, 'Brick Wall');
  assert.equal(splitA.osos.leagueRelative.classification, 'Tougher than league average');
  assert.equal(splitA.osos.leagueRelative.scoreDeltaFromLeague, 40);
  assert.equal(splitA.osos.leagueRelative.ratingDeltaFromLeague, 8.5);

  assert.equal(splitA.dsos.score, 10);
  assert.equal(splitA.dsos.medianScore, 10);
  assert.equal(splitA.dsos.averageRank, 91);
  assert.equal(splitA.dsos.leagueRelative.classification, 'Softer than league average');

  // Contributions of included games sum exactly to the OSOS score:
  const sumContrib = splitA.osos.opponents.filter(o => o.included).reduce((s, o) => s + o.contribution, 0);
  assert.ok(Math.abs(sumContrib - splitA.osos.score) < 0.05);

  // Excluded missing-rank game stays marked excluded with null contribution:
  const missingRow = splitA.osos.opponents.find(o => o.gameId === 'g6');
  assert.equal(missingRow.included, false);
  assert.equal(missingRow.contribution, null);
  assert.match(missingRow.note, /never treated as zero/i);

  // Two-team comparison clearly separates stronger opposing defenses vs stronger opposing offenses:
  const cmp = compareStrengthOfSchedule({
    sport: 'basketball',
    teamAName: 'Defense-Tested A',
    teamBName: 'Offense-Tested B',
    teamASos: { powerRank: 30, record: '10-2', winPct: 83.3 },
    teamBSos: { powerRank: 32, record: '10-2', winPct: 83.3 },
    gamesA,
    gamesB,
    leagueContext,
    asOf: '2026-11-20T00:00:00Z'
  });

  assert.equal(cmp.splitComparison.tougherOpposingDefenses, 'A');
  assert.equal(cmp.splitComparison.tougherOpposingOffenses, 'B');
  assert.equal(cmp.splitComparison.ososScoreGap, 80);
  assert.equal(cmp.splitComparison.dsosScoreGap, 80);
  // Both teams stay strictly separate, and power-ranking weights are NEVER modified:
  assert.equal(cmp.powerRankingContext.weightsModified, false);
  assert.equal(cmp.powerRankingContext.teamA.ososScore, 90);
  assert.equal(cmp.powerRankingContext.teamA.dsosScore, 10);
  assert.equal(cmp.powerRankingContext.teamB.ososScore, 10);
  assert.equal(cmp.powerRankingContext.teamB.dsosScore, 90);

  // Direct single-component helper call with 0 valid ranks abstains cleanly (null, never 0):
  const emptyComp = computeScheduleComponent({ games: [{ gameId: 'x', status: 'completed', opponent: 'No Rank' }], side: 'osos', totalTeams: 100 });
  assert.equal(emptyComp.score, null);
  assert.equal(emptyComp.includedGames, 0);
  assert.equal(emptyComp.missingOpponents, 1);
});
