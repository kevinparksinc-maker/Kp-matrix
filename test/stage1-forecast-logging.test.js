import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { listLeagueConfigs, getLeagueConfigById, mapSportToLeagueId } from '../src/leagues.js';
import { normalizeEspnMarketLines, normalizeEspnInjuries } from '../src/providers/espn.js';
import {
  closeGameDayStore,
  ensureGameDaySchema,
  getStoredLeagueConfigs,
  injurySnapshotsForGame,
  listLockedForecasts,
  lockPrediction,
  marketLinesForGame,
  recordForecastClosingAddendum,
  saveInjurySnapshots,
  saveMarketLines
} from '../src/gameday/store.js';

test('league registry preserves canonical rules for all 7 leagues', () => {
  const leagues = listLeagueConfigs();
  assert.equal(leagues.length, 7);

  const nba = getLeagueConfigById('nba');
  assert.equal(nba.regulationMinutes, 48);
  assert.equal(nba.periods, 4);
  assert.equal(nba.periodMinutes, 12);
  assert.equal(nba.capabilities.pregameInjuries, true);

  const ncaaM = getLeagueConfigById('ncaa_m');
  assert.equal(ncaaM.regulationMinutes, 40);
  assert.equal(ncaaM.periods, 2);
  assert.equal(ncaaM.periodMinutes, 20);

  for (const id of ['ncaa_w', 'euroleague', 'eurocup', 'kbl', 'bleague']) {
    const cfg = getLeagueConfigById(id);
    assert.ok(cfg, `Missing league config for ${id}`);
    assert.equal(cfg.regulationMinutes, 40);
    assert.equal(cfg.periods, 4);
    assert.equal(cfg.periodMinutes, 10);
  }

  assert.equal(mapSportToLeagueId('basketball'), 'ncaa_m');
  assert.equal(mapSportToLeagueId('wcb'), 'ncaa_w');
  assert.equal(mapSportToLeagueId('nba'), 'nba');
  assert.equal(getLeagueConfigById('bleague').capabilities.bettingLines, false);
  assert.equal(getLeagueConfigById('ncaa_w').capabilities.powerIndex, false);
});

test('normalizeEspnMarketLines parses DraftKings pickcenter and leaves OFF/missing as null', () => {
  const observedAt = '2026-12-25T16:00:00.000Z';
  const pickcenter = [
    {
      provider: { name: 'DraftKings' },
      details: 'BOS -4.5',
      overUnder: 226.5,
      overOdds: -110,
      underOdds: -110,
      spread: -4.5,
      homeTeamOdds: { spreadOdds: -108, moneyLine: -185 },
      awayTeamOdds: { spreadOdds: -112, moneyLine: 155 },
      total: {
        over: { open: { line: 'o225.5', odds: '-110' }, close: { line: 'o226.5', odds: 'EVEN' } },
        under: { open: { line: 'u225.5', odds: '-110' }, close: { line: 'u226.5', odds: '-120' } }
      },
      pointSpread: {
        home: { open: { line: '-3.5', odds: '-110' }, close: { line: '-4.5', odds: '-108' } },
        away: { open: { line: '+3.5', odds: '-110' }, close: { line: '+4.5', odds: '-112' } }
      },
      moneyline: {
        home: { open: { odds: 'OFF' }, close: { odds: '-185' } },
        away: { open: { odds: 'OFF' }, close: { odds: '+155' } }
      }
    }
  ];

  const lines = normalizeEspnMarketLines({ sport: 'nba', gameId: '401800001', pickcenter, observedAt });
  assert.equal(lines.length, 8); // total(3) + spread(3) + moneyline(2; opening was OFF/OFF)

  const openTotal = lines.find(l => l.marketType === 'total' && l.phase === 'opening');
  assert.equal(openTotal.lineValue, 225.5);
  assert.equal(openTotal.sideAOdds, -110);
  assert.equal(openTotal.sideBOdds, -110);

  const closeTotal = lines.find(l => l.marketType === 'total' && l.phase === 'closing');
  assert.equal(closeTotal.lineValue, 226.5);
  assert.equal(closeTotal.sideAOdds, 100); // EVEN -> 100
  assert.equal(closeTotal.sideBOdds, -120);

  const openMl = lines.find(l => l.marketType === 'moneyline' && l.phase === 'opening');
  assert.equal(openMl, undefined);

  const curSpread = lines.find(l => l.marketType === 'spread' && l.phase === 'current');
  assert.equal(curSpread.lineValue, -4.5);
  assert.equal(curSpread.details, 'BOS -4.5');

  assert.deepEqual(normalizeEspnMarketLines({ sport: 'nba', gameId: '401800002', pickcenter: [] }), []);
});

test('normalizeEspnInjuries normalizes team/player fields cleanly', () => {
  const capturedAt = '2026-12-25T16:00:00.000Z';
  const startsAt = '2026-12-25T20:00:00.000Z';
  const injuries = [
    {
      team: { id: '2', displayName: 'Boston Celtics' },
      injuries: [
        {
          athlete: { id: '4065648', displayName: 'Jayson Tatum' },
          status: 'Questionable',
          details: { detail: 'Ankle sprain' }
        },
        {
          athlete: { displayName: 'Mystery Player' },
          status: 'Out',
          shortComment: 'Rest'
        }
      ]
    }
  ];

  const rows = normalizeEspnInjuries({ sport: 'nba', gameId: '401800001', injuries, startsAt, capturedAt });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].leagueId, 'nba');
  assert.equal(rows[0].playerId, '4065648');
  assert.equal(rows[0].detail, 'Ankle sprain');
  assert.equal(rows[1].playerId, 'name:mysteryplayer');
  assert.equal(rows[1].detail, 'Rest');
});

test('Stage 1 SQLite schema, immutability triggers, dedup, post-tipoff guard, and append-only addendum', async () => {
  const prevUrl = process.env.DATABASE_URL;
  const prevPath = process.env.SQLITE_DB_PATH;
  const dbPath = `/tmp/rn-stage1-test-${Date.now()}.sqlite`;
  delete process.env.DATABASE_URL;
  process.env.SQLITE_DB_PATH = dbPath;

  try {
    await closeGameDayStore();
    await ensureGameDaySchema();

    // 1. All 7 league configs seeded into DB
    const storedLeagues = await getStoredLeagueConfigs();
    assert.equal(storedLeagues.length, 7);
    assert.equal(storedLeagues.find(l => l.id === 'nba')?.regulationMinutes, 48);

    // 2. Lock immutable forecast atomically with details
    const lockNow = new Date('2026-12-25T16:00:00.000Z');
    const game = {
      provider: 'ESPN Public Scoreboard',
      sport: 'nba',
      league: 'NBA',
      id: '401999111',
      status: 'upcoming',
      startsAt: '2026-12-25T21:00:00.000Z',
      homeTeam: { id: '2', name: 'Boston Celtics' },
      awayTeam: { id: '13', name: 'Los Angeles Lakers' }
    };
    const saved = await lockPrediction({
      game,
      modelVersion: 'opposing-stat-50-50-v1',
      prediction: {
        homeScore: 114.2,
        awayScore: 110.8,
        method: '50/50 opposing stat baseline',
        window: 'season',
        source: { provider: 'ESPN Public Data', retrievedAt: lockNow.toISOString(), window: 'season' }
      },
      details: {
        leagueId: 'nba',
        lineTotal: 224.5,
        lineSpread: -3.5,
        overOdds: -110,
        underOdds: -110,
        spreadHomeOdds: -108,
        spreadAwayOdds: -112,
        moneylineHome: -165,
        moneylineAway: 140,
        lineSource: 'DraftKings',
        linePhase: 'current',
        lineObservedAt: lockNow.toISOString(),
        injurySnapshotCount: 1,
        injuryCapturedAt: lockNow.toISOString(),
        dataGaps: ['closing_line_unavailable'],
        inputs: { window: 'season', modelVersion: 'opposing-stat-50-50-v1' }
      },
      now: lockNow
    });
    assert.ok(saved.id > 0);
    assert.equal(saved.prediction.leagueId, 'nba');
    assert.equal(saved.details.lineTotal, 224.5);

    // 3. Duplicate lock for same game + model version is rejected
    await assert.rejects(
      () => lockPrediction({
        game,
        modelVersion: 'opposing-stat-50-50-v1',
        prediction: { homeScore: 120, awayScore: 100, method: 'attempt overwrite', window: 'season' },
        now: lockNow
      }),
      /already locked|immutable/i
    );

    // 4. SQLite triggers reject UPDATE and DELETE on BOTH prediction and detail tables
    const rawDb = new DatabaseSync(dbPath);
    assert.throws(
      () => rawDb.prepare('UPDATE rn_gameday_predictions SET league = ? WHERE id = ?').run('TAMPERED', saved.id),
      /immutable/i
    );
    assert.throws(
      () => rawDb.prepare('DELETE FROM rn_gameday_predictions WHERE id = ?').run(saved.id),
      /immutable/i
    );
    assert.throws(
      () => rawDb.prepare('UPDATE rn_forecast_details SET line_total = ? WHERE prediction_id = ?').run(999, saved.id),
      /immutable/i
    );
    assert.throws(
      () => rawDb.prepare('DELETE FROM rn_forecast_details WHERE prediction_id = ?').run(saved.id),
      /immutable/i
    );
    rawDb.close();

    // 5. Append-only closing addendum preserves original prediction and input_hash
    await recordForecastClosingAddendum({
      predictionId: saved.id,
      closingTotal: 226.0,
      closingSpread: -4.0,
      closingOverOdds: -105,
      closingUnderOdds: -115,
      closingLineSource: 'DraftKings',
      closingLineObservedAt: '2026-12-25T20:55:00.000Z',
      finalHomeScore: 118,
      finalAwayScore: 111
    });

    const forecasts = await listLockedForecasts({ leagueId: 'nba', limit: 10 });
    assert.equal(forecasts.length, 1);
    assert.equal(forecasts[0].inputHash, saved.inputHash);
    assert.equal(forecasts[0].originalPrediction.homeScore, 114.2);
    assert.equal(forecasts[0].details.lineTotal, 224.5);
    assert.equal(forecasts[0].addendum.closingTotal, 226.0);
    assert.equal(forecasts[0].addendum.finalHomeScore, 118);
    assert.equal(forecasts[0].addendum.finalAwayScore, 111);

    // Negative final score rejected
    await assert.rejects(
      () => recordForecastClosingAddendum({ predictionId: saved.id, finalHomeScore: -5, finalAwayScore: 100 }),
      /nonnegative integers/i
    );

    // 6. Deduplication on market lines
    const sampleLines = [{
      provider: 'ESPN Public Scoreboard',
      leagueId: 'nba',
      gameId: '401999111',
      sportsbook: 'DraftKings',
      marketType: 'total',
      phase: 'opening',
      lineValue: 223.5,
      sideAOdds: -110,
      sideBOdds: -110,
      observedAt: '2026-12-25T15:00:00.000Z'
    }];
    const m1 = await saveMarketLines(sampleLines);
    const m2 = await saveMarketLines(sampleLines);
    assert.deepEqual(m1, { inserted: 1, skipped: 0 });
    assert.deepEqual(m2, { inserted: 0, skipped: 1 });
    assert.equal((await marketLinesForGame('ESPN Public Scoreboard', 'nba', '401999111')).length, 1);

    // 7. Injury snapshots enforce strictly pregame capture & deduplicate
    const injuryRows = [
      {
        provider: 'ESPN Public Scoreboard',
        leagueId: 'nba',
        gameId: '401999111',
        teamId: '2',
        teamName: 'Boston Celtics',
        playerId: 'p1',
        playerName: 'Player One',
        status: 'Questionable',
        detail: 'Knee',
        startsAt: '2026-12-25T21:00:00.000Z',
        capturedAt: '2026-12-25T16:00:00.000Z' // valid pregame
      },
      {
        provider: 'ESPN Public Scoreboard',
        leagueId: 'nba',
        gameId: '401999111',
        teamId: '2',
        teamName: 'Boston Celtics',
        playerId: 'p2',
        playerName: 'Player Two',
        status: 'Out',
        detail: 'Late scratch',
        startsAt: '2026-12-25T21:00:00.000Z',
        capturedAt: '2026-12-25T21:00:00.000Z' // exact tipoff -> rejected
      },
      {
        provider: 'ESPN Public Scoreboard',
        leagueId: 'nba',
        gameId: '401999111',
        teamId: '2',
        teamName: 'Boston Celtics',
        playerId: 'p3',
        playerName: 'Player Three',
        status: 'Out',
        detail: 'Halftime update',
        startsAt: '2026-12-25T21:00:00.000Z',
        capturedAt: '2026-12-25T22:00:00.000Z' // post-tipoff -> rejected
      }
    ];
    const i1 = await saveInjurySnapshots(injuryRows);
    const i2 = await saveInjurySnapshots(injuryRows);
    assert.deepEqual(i1, { inserted: 1, rejectedPostTipoff: 2, skipped: 0 });
    assert.deepEqual(i2, { inserted: 0, rejectedPostTipoff: 2, skipped: 1 });
    assert.equal((await injurySnapshotsForGame('ESPN Public Scoreboard', 'nba', '401999111')).length, 1);
  } finally {
    await closeGameDayStore();
    if (prevUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevUrl;
    if (prevPath === undefined) delete process.env.SQLITE_DB_PATH;
    else process.env.SQLITE_DB_PATH = prevPath;
    const { unlink } = await import('node:fs/promises');
    for (const suffix of ['', '-wal', '-shm']) {
      await unlink(dbPath + suffix).catch(() => {});
    }
  }
});
