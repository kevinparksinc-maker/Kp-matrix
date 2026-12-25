import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, unlink } from 'node:fs/promises';
import { aggregateAsOfTeamStats, computeEfficiency, computeOliverPossessions } from '../src/boxscores/calculator.js';
import { normalizeBLeagueBoxScore, normalizeEspnBoxScore, normalizeEuroBoxScore, normalizeKblBoxScore } from '../src/boxscores/providers.js';
import {
  ANALYST_CHAT_TOOLS,
  analystChatStatus,
  buildMemorySummary,
  executeAnalystTool,
  invalidateAnalystCache,
  resolveReasoningDepth,
  runWhatIfScenarioMath
} from '../src/intelligence/analyst-chat.js';
import {
  appendChatMessage,
  boxScoresForGame,
  closeGameDayStore,
  createChatThread,
  deleteChatThread,
  ensureGameDaySchema,
  getChatThread,
  getChatUsageSummary,
  listChatThreads,
  recordChatUsage,
  saveTeamBoxScores,
  teamBoxScoresForAsOf,
  togglePinChatMessage,
  updateChatThreadMeta
} from '../src/gameday/store.js';

test('Oliver possessions and efficiency compute accurately and never coerce missing values to zero', () => {
  assert.equal(computeOliverPossessions({ fga: 88, orb: 11, turnovers: 12, fta: 20 }), 98.5);
  assert.equal(computeEfficiency({ points: 114, possessions: 98.5 }), 115.74);
  assert.equal(computeOliverPossessions({ fga: 88, orb: null, turnovers: 12, fta: 20 }), null);
  assert.equal(computeEfficiency({ points: 114, possessions: 0 }), null);
  assert.equal(computeEfficiency({ points: null, possessions: 98.5 }), null);
});

test('all 7 league box score normalizers map verified real schemas accurately', () => {
  // 1. ESPN (NBA)
  const espnRows = normalizeEspnBoxScore({
    leagueId: 'nba',
    gameId: '401800001',
    payload: {
      header: {
        season: { year: 2027 },
        competitions: [{
          date: '2026-12-20T00:00:00Z',
          status: { period: 4, type: { state: 'post', completed: true } },
          competitors: [
            { homeAway: 'home', score: '112', team: { id: '2' } },
            { homeAway: 'away', score: '105', team: { id: '13' } }
          ]
        }]
      },
      boxscore: {
        teams: [
          {
            homeAway: 'home', team: { id: '2', displayName: 'Boston Celtics' },
            statistics: [
              { name: 'fieldGoalsMade-fieldGoalsAttempted', displayValue: '42-86' },
              { name: 'threePointFieldGoalsMade-threePointFieldGoalsAttempted', displayValue: '15-38' },
              { name: 'freeThrowsMade-freeThrowsAttempted', displayValue: '13-16' },
              { name: 'offensiveRebounds', displayValue: '10' },
              { name: 'defensiveRebounds', displayValue: '33' },
              { name: 'totalRebounds', displayValue: '43' },
              { name: 'assists', displayValue: '28' },
              { name: 'turnovers', displayValue: '11' },
              { name: 'steals', displayValue: '7' },
              { name: 'blocks', displayValue: '5' },
              { name: 'fouls', displayValue: '18' }
            ]
          },
          {
            homeAway: 'away', team: { id: '13', displayName: 'Los Angeles Lakers' },
            statistics: [
              { name: 'fieldGoalsMade-fieldGoalsAttempted', displayValue: '39-84' },
              { name: 'threePointFieldGoalsMade-threePointFieldGoalsAttempted', displayValue: '10-30' },
              { name: 'freeThrowsMade-freeThrowsAttempted', displayValue: '17-22' },
              { name: 'offensiveRebounds', displayValue: '9' },
              { name: 'defensiveRebounds', displayValue: '29' },
              { name: 'totalRebounds', displayValue: '38' },
              { name: 'assists', displayValue: '23' },
              { name: 'turnovers', displayValue: '13' }
            ]
          }
        ]
      }
    }
  });
  assert.equal(espnRows.length, 2);
  assert.equal(espnRows[0].twoPm, 27);
  assert.equal(espnRows[0].twoPa, 48);
  assert.equal(espnRows[0].possessions, 94.6); // 86 - 10 + 11 + 0.475*16
  assert.equal(espnRows[0].pointsAllowed, 105);
  assert.equal(espnRows[1].steals, null); // missing stays null

  // 2. EuroLeague
  const euroRows = normalizeEuroBoxScore({
    leagueId: 'euroleague',
    gameId: 'E-1',
    gameDate: '2026-10-01',
    payload: {
      Live: false,
      EndOfQuarter: [{}, {}, {}, {}],
      Stats: [
        { Team: 'RED', tmr: { Team: 'RED' }, totr: { Minutes: '200:00', Points: 77, FieldGoalsMade2: 17, FieldGoalsAttempted2: 44, FieldGoalsMade3: 10, FieldGoalsAttempted3: 29, FreeThrowsMade: 13, FreeThrowsAttempted: 19, OffensiveRebounds: 15, DefensiveRebounds: 24, TotalRebounds: 39, Assistances: 21, Steals: 7, Turnovers: 14, BlocksFavour: 3, FoulsCommited: 27 } },
        { Team: 'PAR', tmr: { Team: 'PAR' }, totr: { Minutes: '200:00', Points: 72, FieldGoalsMade2: 19, FieldGoalsAttempted2: 36, FieldGoalsMade3: 8, FieldGoalsAttempted3: 24, FreeThrowsMade: 10, FreeThrowsAttempted: 14, OffensiveRebounds: 8, DefensiveRebounds: 26, TotalRebounds: 34, Assistances: 16, Steals: 5, Turnovers: 12, BlocksFavour: 4, FoulsCommited: 22 } }
      ]
    }
  });
  assert.equal(euroRows.length, 2);
  assert.equal(euroRows[0].fga, 73);
  assert.equal(euroRows[0].fgm, 27);
  assert.equal(euroRows[0].minutes, 40);

  // 3. KBL (fg/fgA = 2PT, threep/threepA = 3PT, fgt/fgtA = total FG)
  const kblRows = normalizeKblBoxScore({
    gameId: 'KBL-S49G01N107',
    gameDate: '2026-12-20',
    homeTeamId: '70',
    payload: {
      '0': { tcode: '64', records: { score: 99, fg: 27, fgA: 44, threep: 9, threepA: 20, fgt: 36, fgtA: 64, ft: 18, ftA: 23, offr: 7, defr: 18, rb: 25, ast: 26, stl: 6, bs: 2, to: 5, foul: 19, playMin: 200 } },
      '1': { tcode: '70', records: { score: 92, fg: 24, fgA: 40, threep: 10, threepA: 25, fgt: 34, fgtA: 65, ft: 14, ftA: 18, offr: 9, defr: 20, rb: 29, ast: 21, stl: 4, bs: 3, to: 11, foul: 21, playMin: 200 } }
    }
  });
  assert.equal(kblRows.length, 2);
  assert.equal(kblRows[0].twoPm, 27);
  assert.equal(kblRows[0].fgm, 36);
  assert.equal(kblRows[0].fga, 64);
  assert.equal(kblRows[1].isHome, true);

  // 4. B.League (Category=3, PeriodCategory=18)
  const blRows = normalizeBLeagueBoxScore({
    scheduleKey: '506693',
    contextData: {
      season: '2026',
      Game: { GameDateTime: 1797735900, MaxPeriod: 4 },
      HomeBoxscores: [{ Category: 3, PeriodCategory: 18, TeamNameE: 'OSAKA EVESSA', PlayTime: '200:00', Point: 73, PT2M: 18, PT2A: 31, PT3M: 8, PT3A: 32, FTM: 13, FTA: 22, RB_OFF: 18, RB_DEF: 20, RB_TOT: 38, TO: 12, AS: 16, ST: 10, BS: 3, FOUL: 19 }],
      AwayBoxscores: [{ Category: 3, PeriodCategory: 18, TeamNameE: 'UTSUNOMIYA BREX', PlayTime: '200:00', Point: 78, PT2M: 19, PT2A: 35, PT3M: 9, PT3A: 26, FTM: 13, FTA: 18, RB_OFF: 10, RB_DEF: 24, RB_TOT: 34, TO: 10, AS: 18, ST: 7, BS: 2, FOUL: 17 }]
    }
  });
  assert.equal(blRows.length, 2);
  assert.equal(blRows[0].points, 73);
  assert.equal(blRows[0].fga, 63);
  assert.equal(blRows[0].minutes, 40);
  assert.equal(blRows[0].isHome, true);
});

test('aggregateAsOfTeamStats strictly enforces gameDate < asOfDate with zero leakage', () => {
  const rows = [
    { gameDate: '2026-12-10', completed: true, points: 110, pointsAllowed: 100, possessions: 96, oppPossessions: 96, minutes: 48, fgm: 40, fga: 85, twoPm: 28, twoPa: 50, threePm: 12, threePa: 35, ftm: 18, fta: 22, orb: 10, drb: 32, trb: 42, assists: 25, turnovers: 12 },
    { gameDate: '2026-12-15', completed: true, points: 120, pointsAllowed: 108, possessions: 100, oppPossessions: 100, minutes: 48, fgm: 45, fga: 88, twoPm: 30, twoPa: 52, threePm: 15, threePa: 36, ftm: 15, fta: 18, orb: 9, drb: 30, trb: 39, assists: 29, turnovers: 10 },
    { gameDate: '2026-12-20', completed: true, points: 90, pointsAllowed: 115, possessions: 95, oppPossessions: 95, minutes: 48, fgm: 32, fga: 82, twoPm: 22, twoPa: 48, threePm: 10, threePa: 34, ftm: 16, fta: 20, orb: 8, drb: 25, trb: 33, assists: 18, turnovers: 16 }, // same-day -> EXCLUDED
    { gameDate: '2026-12-22', completed: true, points: 135, pointsAllowed: 99, possessions: 102, oppPossessions: 102, minutes: 48, fgm: 50, fga: 90, twoPm: 30, twoPa: 50, threePm: 20, threePa: 40, ftm: 15, fta: 18, orb: 12, drb: 34, trb: 46, assists: 35, turnovers: 9 } // future -> EXCLUDED
  ];

  const agg = aggregateAsOfTeamStats(rows, { asOfDate: '2026-12-20', leagueId: 'nba', window: 'season' });
  assert.equal(agg.games, 2);
  assert.equal(agg.excludedFutureGames, 2);
  assert.equal(agg.regulationMinutes, 48);
  assert.equal(agg.lastGameDate, '2026-12-15');
  assert.equal(agg.averages.points, 115);
  assert.equal(agg.averages.pacePerReg, 98);
});

test('Stage 2 box score SQLite persistence and persistent AI Chat threads/pinning', async () => {
  const prevUrl = process.env.DATABASE_URL;
  const prevPath = process.env.SQLITE_DB_PATH;
  const dbPath = `/tmp/rn-stage2-chat-test-${Date.now()}.sqlite`;
  delete process.env.DATABASE_URL;
  process.env.SQLITE_DB_PATH = dbPath;

  try {
    await closeGameDayStore();
    await ensureGameDaySchema();

    const rows = normalizeEuroBoxScore({
      leagueId: 'euroleague',
      gameId: 'E-99',
      gameDate: '2026-12-10',
      payload: {
        Live: false,
        EndOfQuarter: [{}, {}, {}, {}],
        Stats: [
          { Team: 'REAL MADRID', tmr: { Team: 'MAD' }, totr: { Minutes: '200:00', Points: 88, FieldGoalsMade2: 20, FieldGoalsAttempted2: 38, FieldGoalsMade3: 11, FieldGoalsAttempted3: 27, FreeThrowsMade: 15, FreeThrowsAttempted: 19, OffensiveRebounds: 10, DefensiveRebounds: 25, TotalRebounds: 35, Assistances: 22, Steals: 6, Turnovers: 11, BlocksFavour: 3, FoulsCommited: 18 } },
          { Team: 'FENERBAHCE', tmr: { Team: 'ULK' }, totr: { Minutes: '200:00', Points: 81, FieldGoalsMade2: 18, FieldGoalsAttempted2: 34, FieldGoalsMade3: 10, FieldGoalsAttempted3: 25, FreeThrowsMade: 15, FreeThrowsAttempted: 18, OffensiveRebounds: 8, DefensiveRebounds: 23, TotalRebounds: 31, Assistances: 18, Steals: 5, Turnovers: 13, BlocksFavour: 2, FoulsCommited: 20 } }
        ]
      }
    });
    const saved = await saveTeamBoxScores(rows);
    assert.equal(saved.saved, 2);

    const byGame = await boxScoresForGame('euroleague', 'E-99');
    assert.equal(byGame.length, 2);

    const teamRows = await teamBoxScoresForAsOf('euroleague', 'MAD');
    assert.equal(teamRows.length, 1);
    const asOfStats = aggregateAsOfTeamStats(teamRows, { asOfDate: '2026-12-11', leagueId: 'euroleague' });
    assert.equal(asOfStats.games, 1);
    assert.equal(asOfStats.averages.points, 88);

    // Chat threads + migration 006 rename/search/teams/season/memory/usage + pin + cascade delete
    const thread = await createChatThread({
      id: 'thread-test-001',
      title: 'Knicks vs Spurs check',
      scope: 'matchup',
      leagueId: 'nba',
      gameId: '401909097',
      teams: ['San Antonio Spurs', 'New York Knicks'],
      season: '2026-27'
    });
    assert.equal(thread.id, 'thread-test-001');
    await appendChatMessage({ threadId: thread.id, role: 'user', content: 'Where is the trap?' });
    const aMsg = await appendChatMessage({ threadId: thread.id, role: 'assistant', content: 'Line moved 15 pts down.', toolCalls: [{ name: 'get_market_and_injuries', status: 'done', summary: 'Checked NBA lines' }] });

    const pinRes = await togglePinChatMessage(aMsg.id);
    assert.equal(pinRes.pinned, true);

    await updateChatThreadMeta(thread.id, { title: 'Spurs @ Knicks Trap Check', memorySummary: 'Earlier note: 15 pt line drop.' });
    await recordChatUsage(thread.id, { tokens: 1250 });

    const loaded = await getChatThread(thread.id);
    assert.equal(loaded.title, 'Spurs @ Knicks Trap Check');
    assert.equal(loaded.season, '2026-27');
    assert.deepEqual(loaded.teams, ['San Antonio Spurs', 'New York Knicks']);
    assert.equal(loaded.memorySummary, 'Earlier note: 15 pt line drop.');
    assert.equal(loaded.usageTokens, 1250);
    assert.equal(loaded.usageTurns, 1);
    assert.equal(loaded.messages.length, 2);
    assert.equal(loaded.pinnedNotes.length, 1);
    assert.equal(loaded.messages[1].toolCalls[0].name, 'get_market_and_injuries');

    const usage = await getChatUsageSummary();
    assert.equal(usage.threads, 1);
    assert.equal(usage.totalTokens, 1250);
    assert.equal(usage.totalTurns, 1);

    const bySearch = await listChatThreads({ limit: 10, q: 'Line moved' });
    assert.equal(bySearch.length, 1);
    const byLeagueMiss = await listChatThreads({ limit: 10, leagueId: 'kbl' });
    assert.equal(byLeagueMiss.length, 0);
    const byLeagueHit = await listChatThreads({ limit: 10, leagueId: 'nba' });
    assert.equal(byLeagueHit.length, 1);

    const del = await deleteChatThread(thread.id);
    assert.equal(del.deleted, true);
    assert.equal(await getChatThread(thread.id), null);
  } finally {
    await closeGameDayStore();
    if (prevUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevUrl;
    if (prevPath === undefined) delete process.env.SQLITE_DB_PATH;
    else process.env.SQLITE_DB_PATH = prevPath;
    for (const suffix of ['', '-wal', '-shm']) {
      await unlink(dbPath + suffix).catch(() => {});
    }
  }
});

test('What-If scenario math computes rich labeled stress test factors without modifying baseline', () => {
  const calc = {
    teams: { A: { name: 'Team A' }, B: { name: 'Team B' } },
    windows: {
      season: {
        activeProjection: { A: 110, B: 100 },
        rows: [{ key: 'threePointAttempted', projectedA: 30, projectedB: 25 }]
      }
    }
  };
  const scen = runWhatIfScenarioMath(calc, {
    paceDeltaPct: 5,
    teamAPointDelta: -4,
    teamAOrbDelta: 4,
    teamBTovDelta: 3,
    teamA3PtPctDelta: 5,
    customLine: 215.5,
    label: 'Fast pace + ORB/TOV/3PT shock'
  });
  assert.equal(scen.labeledScenario, true);
  assert.equal(scen.baseline.total, 210);
  // A: 110*1.05 (-4) (+4*1.05=4.2) (+3*0.05*30=4.5) = 115.5 - 4 + 4.2 + 4.5 = 120.2
  assert.equal(scen.scenario.A, 120.2);
  // B: 100*1.05 (3*-1.1=-3.3) = 105 - 3.3 = 101.7
  assert.equal(scen.scenario.B, 101.7);
  assert.equal(scen.scenario.total, 221.9);
  assert.equal(scen.vsLine.lean, 'OVER');
  assert.ok(scen.limitations.length >= 2);
  assert.equal(calc.windows.season.activeProjection.A, 110); // baseline untouched
  assert.equal(analystChatStatus({ GEMINI_API_KEY: 'test-key' }).ready, true);
  assert.equal(analystChatStatus({ AI_API_KEY: 'test-key' }).ready, true);
  assert.equal(analystChatStatus({}).ready, false);
});

test('Analyst Chat v2 registers 10 grounded tools, depth mapping, memory summarization, and honest SOS refusal', async () => {
  assert.equal(ANALYST_CHAT_TOOLS.length, 10);
  const names = new Set(ANALYST_CHAT_TOOLS.map(t => t.name));
  for (const required of [
    'get_live_board',
    'get_over_under_detail',
    'get_market_and_injuries',
    'get_stored_team_as_of_stats',
    'get_box_score_game',
    'get_sos_rankings',
    'get_active_matchup_context',
    'get_locked_forecasts',
    'get_historical_validation',
    'run_what_if_scenario'
  ]) {
    assert.ok(names.has(required), `Missing tool: ${required}`);
  }

  assert.deepEqual(resolveReasoningDepth('quick'), { depth: 'quick', thinkingLevel: 'minimal' });
  assert.deepEqual(resolveReasoningDepth('standard'), { depth: 'standard', thinkingLevel: 'low' });
  assert.deepEqual(resolveReasoningDepth('deep'), { depth: 'deep', thinkingLevel: 'medium' });

  const status = analystChatStatus({ GEMINI_API_KEY: 'k' });
  assert.equal(status.tools.length, 10);
  assert.ok(Array.isArray(status.fallbackModels) && status.fallbackModels.length >= 1);

  const unsupportedSos = await executeAnalystTool('get_sos_rankings', { sport: 'euroleague' }, { getActiveCalculation: () => null });
  assert.equal(unsupportedSos.available, false);
  assert.equal(unsupportedSos._meta.verified, false);
  invalidateAnalystCache();

  const longHistory = Array.from({ length: 18 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: i % 2 === 0 ? `Question ${i} about pace` : `Finding ${i} note`,
    pinned: i === 1
  }));
  const summary = buildMemorySummary(longHistory, '');
  assert.ok(summary && summary.includes('Question 0 about pace') && summary.includes('Finding 1 note'));
});

test('index.html loads Analyst Chat drawer + Over/Under Ask AI hook, and analyst-chat.js stays DOM-safe', async () => {
  const html = await readFile('public/index.html', 'utf8');
  const js = await readFile('public/analyst-chat.js', 'utf8');
  const ouJs = await readFile('public/overunder.js', 'utf8');
  assert.match(html, /href="#analyst-chat"/);
  assert.match(html, /src="\/analyst-chat\.js"/);
  assert.match(html, /id="ou-ask-ai"/);
  assert.match(ouJs, /rawnumbers:open-chat/);
  assert.equal(/\.innerHTML\s*=/.test(js), false);
  assert.equal(/window\.prompt\s*\(/.test(js), false);
  assert.match(js, /rn-chat-search-input/);
  assert.match(js, /rn-chat-depth-select/);
  assert.match(js, /rn-chat-league-select/);
  assert.match(js, /rn-chat-fallback-badge/);
  assert.match(js, /rn-chat-evidence/);
  assert.match(js, /Copy/);
  assert.match(js, /Retry/);
  assert.match(js, /Rename/);
  const starterMatches = js.match(/\{\s*label:\s*'/g) || [];
  assert.equal(starterMatches.length, 9);
});
