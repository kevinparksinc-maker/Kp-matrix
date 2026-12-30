import { getLiveScoreboard, getLiveGameDetail, liveFeedStatus } from '../providers/sportsdataio.js';
import { getCollegeSchedule, providerStatus as collegeProviderStatus } from '../providers/cfbd.js';
import { getPublicPregameMarketAndInjuries } from '../providers/espn.js';
import { mapSportToLeagueId } from '../leagues.js';
import { basketballCheckpoint, elapsedRegulationMinutes, liveCheckpoint, liveIntelligence, liveSnapshotCheckpoint } from './calculations.js';
import { analysisPacket, findLatestGameById, gamesForDate, latestGame, lockPrediction, predictionForGame, predictionsForGames, saveGames, saveInjurySnapshots, saveMarketLines, saveSnapshot, settleFinal, snapshotsForGame, storageBackend } from './store.js';

const REFRESH_SECONDS = () => Math.max(60, Math.min(300, Number(process.env.GAMEDAY_REFRESH_SECONDS || 60)));
let storeReady = false;
export function setGameDayStoreReady(ready) { storeReady = Boolean(ready); }
const safeStore = async fn => { try { return await fn(); } catch (error) { return { storageError: error.code || 'storage-unavailable' }; } };

export function gameDayStatus(env = process.env) {
  const provider = liveFeedStatus(env);
  const college = collegeProviderStatus(env);
  const liveAvailable = provider.liveReady;
  const backend = storageBackend();
  const capabilities = { schedules: true, scores: true, clockAndPeriod: true, boxScores: true, playByPlay: true, progressionSnapshots: true };
  return { provider, scheduleProvider: college, refreshSeconds: REFRESH_SECONDS(), capabilities,
    features: { schedules: liveAvailable || college.keyConfigured, scores: liveAvailable, clockAndPeriod: liveAvailable, boxScores: liveAvailable, playByPlay: liveAvailable, progressionSnapshots: liveAvailable && storeReady, liveAuthorized: liveAvailable },
    persistence: { configured: true, ready: storeReady, backend }, message: provider.liveReady ? provider.notice : college.keyConfigured ? 'Verified NCAA schedules are available, but authorized live scores are disabled.' : 'Game Day is ready, but verified live data are not enabled.' };
}

function boardGroups(games) {
  const sort = (a, b) => Date.parse(a.startsAt || 0) - Date.parse(b.startsAt || 0);
  return {
    live: games.filter(game => game.status === 'live').sort(sort),
    upcoming: games.filter(game => game.status === 'upcoming').sort(sort),
    final: games.filter(game => game.status === 'final').sort((a, b) => Date.parse(b.startsAt || 0) - Date.parse(a.startsAt || 0)),
    other: games.filter(game => !['live', 'upcoming', 'final'].includes(game.status)).sort(sort)
  };
}

function validDateOnly(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return false;
  const [year, month, day] = String(date).split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

async function decorate(games) {
  if (!games.length) return [];
  const predictions = await predictionsForGames('SportsDataIO', games.map(game => game.id));
  return games.map(game => ({ ...game, pregamePrediction: predictions[game.id] || null }));
}

async function persistAndCapture(games) {
  const errors = [];
  const save = await safeStore(() => saveGames(games));
  if (save?.storageError) errors.push(save.storageError);
  for (const game of games) {
    if (game.status === 'live' || game.status === 'final') {
      const checkpoint = basketballCheckpoint(game) || liveSnapshotCheckpoint(game);
      if (checkpoint) {
        const result = await safeStore(async () => {
          const pregame = await predictionForGame('SportsDataIO', game.id);
          const intelligence = liveIntelligence({ game, pregame });
          return saveSnapshot({ game, checkpoint, pregame, intelligence });
        });
        if (result.storageError) errors.push(result.storageError);
      }
    }
    if (game.status === 'final') {
      const result = await safeStore(() => settleFinal(game));
      if (result.storageError) errors.push(result.storageError);
    }
  }
  return [...new Set(errors)];
}

export async function getGameDay(sport, date, timeZone = 'UTC') {
  const status = gameDayStatus();
  if (!Object.hasOwn(status.provider.leagues, sport)) throw Object.assign(new Error('Choose NCAA men’s basketball, NCAA FBS football, NFL, NBA, or NHL.'), { status: 400 });
  if (!validDateOnly(date)) throw Object.assign(new Error('Choose a valid game date in YYYY-MM-DD format.'), { status: 400 });
  let stored = [], cacheReadFailed = false;
  if (!storeReady) cacheReadFailed = true;
  else try { stored = await gamesForDate(sport, date); } catch { cacheReadFailed = true; }
  if (!status.provider.liveReady) {
    let games = storeReady ? await decorate(stored) : stored;
    let scheduleAvailable = false;
    let scheduleSource = null;
    let scheduleError = null;
    if (!games.length && ['basketball', 'football'].includes(sport) && status.scheduleProvider.keyConfigured) {
      try {
        const schedule = await getCollegeSchedule(sport, date, timeZone);
        games = schedule.games;
        scheduleAvailable = true;
        scheduleSource = schedule.provider;
      } catch (error) {
        scheduleError = error.message;
      }
    }
    const newest = games.length ? Math.max(...games.map(g => Date.parse(g.retrievedAt) || 0)) : 0;
    return { available: games.length > 0, scheduleAvailable: scheduleAvailable || games.some(game => game.scheduleOnly), scheduleSource: scheduleSource || (games.some(game => game.scheduleOnly) ? games.find(game => game.scheduleOnly)?.provider : null), liveAuthorized: false, stale: games.length > 0 && !games.some(game => game.scheduleOnly), staleAgeSeconds: newest ? Math.max(0, Math.floor((Date.now() - newest) / 1000)) : null,
      source: scheduleSource || (games.some(game => game.scheduleOnly) ? games.find(game => game.scheduleOnly)?.provider : 'SportsDataIO'), sport, league: status.provider.leagues[sport], date, retrievedAt: newest ? new Date(newest).toISOString() : null,
      refreshSeconds: status.refreshSeconds, groups: boardGroups(games), unavailableReason: status.message,
      scheduleError, storageWarning: !storeReady || cacheReadFailed ? 'Game Day persistence is unavailable; no cached provider records can be read.' : null };
  }
  try {
    const board = await getLiveScoreboard(sport, date);
    const storageWarnings = storeReady ? await persistAndCapture(board.games) : ['database-unavailable'];
    const games = storeReady ? await decorate(board.games) : board.games.map(game => ({ ...game, pregamePrediction: null }));
    return { available: true, liveAuthorized: true, stale: false, source: board.provider, sport, league: board.league, date,
      retrievedAt: board.retrievedAt, cached: board.cached, refreshSeconds: status.refreshSeconds, groups: boardGroups(games),
      storageWarning: storageWarnings.length ? 'Live scores were received, but one or more records could not be stored or forecasts loaded.' : null };
  } catch (error) {
    const games = storeReady ? await decorate(stored) : stored;
    if (games.length) {
      const newest = Math.max(...games.map(g => Date.parse(g.retrievedAt) || 0));
      return { available: true, liveAuthorized: true, stale: true, staleAgeSeconds: Math.max(0, Math.floor((Date.now() - newest) / 1000)), source: 'SportsDataIO', sport,
        league: status.provider.leagues[sport], date, retrievedAt: new Date(newest).toISOString(), refreshSeconds: status.refreshSeconds,
        groups: boardGroups(games), unavailableReason: error.message, storageWarning: storeReady ? null : 'Game Day persistence is not ready.' };
    }
    return { available: false, liveAuthorized: true, stale: false, source: 'SportsDataIO', sport, league: status.provider.leagues[sport], date,
      retrievedAt: null, refreshSeconds: status.refreshSeconds, groups: boardGroups([]), unavailableReason: error.message, storageWarning: storeReady ? null : 'Game Day persistence is not ready.' };
  }
}

export async function getGameDetail(sport, gameId) {
  const provider = liveFeedStatus();
  if (!Object.hasOwn(provider.leagues, sport)) throw Object.assign(new Error('Unsupported sport.'), { status: 400 });
  if (!provider.liveReady) return { available: false, gameId, sport, boxScore: null, playByPlay: null, unavailableReason: provider.notice };
  if (!storeReady) throw Object.assign(new Error('Game Day storage is not ready; select a game after storage reconnects.'), { status: 503 });
  const game = await latestGame('SportsDataIO', gameId);
  if (!game || game.sport !== sport) throw Object.assign(new Error('Load the game day first. This game is not in the verified provider schedule cache.'), { status: 404 });
  const detail = await getLiveGameDetail(sport, gameId);
  const snapshots = await snapshotsForGame('SportsDataIO', gameId);
  const history = snapshots.map(item => {
    const snapGame = item.game || item.payload?.game;
    const home = snapGame?.homeTeam?.score, away = snapGame?.awayTeam?.score;
    return snapGame ? { elapsedMinutes: elapsedRegulationMinutes(snapGame), homeScore: home !== null && home !== undefined ? Number(home) : null, awayScore: away !== null && away !== undefined ? Number(away) : null, combinedScore: home !== null && home !== undefined && away !== null && away !== undefined ? Number(home) + Number(away) : null, line: item.liveIntelligence?.sportsbookLine ?? item.payload?.liveIntelligence?.sportsbookLine ?? snapGame?.odds?.overUnder ?? null, capturedAt: item.capturedAt } : null;
  }).filter(item => item && Number.isFinite(item.elapsedMinutes) && Number.isFinite(item.combinedScore));
  const pregame = await predictionForGame('SportsDataIO', gameId);
  const intelligence = liveIntelligence({ game, pregame, snapshots: history, sportsbookLine: game.odds?.overUnder ?? null });
  return { available: true, provider: detail.provider, sport, game, pregamePrediction: pregame, boxScore: detail.boxScore,
    boxScoreUnavailable: detail.boxScoreUnavailable, playByPlay: detail.playByPlay, playByPlayUnavailable: detail.playByPlayUnavailable,
    retrievedAt: detail.retrievedAt, intelligence, snapshots, progression: history };
}

function normalizedTeamName(value) { return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

export function matchForecastProjection(game, calculation) {
  const projection = calculation?.windows?.season?.activeProjection ?? calculation?.windows?.season?.projection;
  if (!projection || !Number.isFinite(projection.A) || !Number.isFinite(projection.B))
    throw Object.assign(new Error('The live game teams do not exactly match the teams and point projections in the current matchup calculation.'), { status: 409 });
  const ids = [game?.homeTeam?.id, game?.awayTeam?.id, calculation?.teams?.A?.id, calculation?.teams?.B?.id].map(id => id === null || id === undefined ? '' : String(id));
  let aIsHome;
  if (ids.every(Boolean)) {
    const [homeId, awayId, aId, bId] = ids;
    if (homeId === awayId || aId === bId || ![aId, bId].every(id => id === homeId || id === awayId))
      throw Object.assign(new Error('The live game teams do not exactly match the teams and point projections in the current matchup calculation.'), { status: 409 });
    aIsHome = aId === homeId;
  } else {
    const [homeName, awayName, aName, bName] = [game?.homeTeam?.name, game?.awayTeam?.name, calculation?.teams?.A?.name, calculation?.teams?.B?.name].map(normalizedTeamName);
    if (!homeName || !awayName || homeName === awayName || ![aName, bName].every(name => name === homeName || name === awayName) || aName === bName)
      throw Object.assign(new Error('The live game teams do not exactly match the teams and point projections in the current matchup calculation.'), { status: 409 });
    aIsHome = aName === homeName;
  }
  return { homeScore: aIsHome ? projection.A : projection.B, awayScore: aIsHome ? projection.B : projection.A };
}

function pickMarketLine(marketLines, marketType) {
  const matches = (marketLines || []).filter(l => l.marketType === marketType);
  return matches.find(l => l.phase === 'current')
    || matches.find(l => l.phase === 'opening')
    || matches.find(l => l.phase === 'closing')
    || null;
}

function buildDetailsFromCapture(game, calculation, captured, captureFailed = false) {
  const leagueId = mapSportToLeagueId(game.sport);
  const inputs = {
    modelVersion: 'opposing-stat-50-50-v1',
    window: 'season',
    provider: calculation?.provider || null,
    retrievedAt: calculation?.retrievedAt || null,
    calculationId: calculation?.calculationId || null
  };
  if (captured) {
    const tot = pickMarketLine(captured.marketLines, 'total');
    const sp = pickMarketLine(captured.marketLines, 'spread');
    const ml = pickMarketLine(captured.marketLines, 'moneyline');
    return {
      leagueId,
      lineTotal: tot?.lineValue ?? null,
      lineSpread: sp?.lineValue ?? null,
      overOdds: tot?.sideAOdds ?? null,
      underOdds: tot?.sideBOdds ?? null,
      spreadHomeOdds: sp?.sideAOdds ?? null,
      spreadAwayOdds: sp?.sideBOdds ?? null,
      moneylineHome: ml?.sideAOdds ?? null,
      moneylineAway: ml?.sideBOdds ?? null,
      lineSource: tot?.sportsbook || sp?.sportsbook || ml?.sportsbook || null,
      linePhase: tot?.phase || sp?.phase || ml?.phase || null,
      lineObservedAt: tot?.observedAt || sp?.observedAt || ml?.observedAt || captured.retrievedAt || null,
      injurySnapshotCount: captured.isPregame ? captured.injuries.length : null,
      injuryCapturedAt: captured.isPregame ? captured.retrievedAt : null,
      dataGaps: captured.dataGaps || [],
      inputs
    };
  }
  const fallbackTotal = Number.isFinite(Number(game?.odds?.overUnder)) ? Number(game.odds.overUnder) : null;
  const gaps = [];
  if (captureFailed) gaps.push('market_capture_failed');
  if (fallbackTotal === null) gaps.push('total_line_unavailable');
  gaps.push('spread_line_unavailable', 'injuries_unavailable');
  return {
    leagueId,
    lineTotal: fallbackTotal,
    lineSpread: null,
    overOdds: null,
    underOdds: null,
    spreadHomeOdds: null,
    spreadAwayOdds: null,
    moneylineHome: null,
    moneylineAway: null,
    lineSource: fallbackTotal !== null ? (game?.odds?.provider || null) : null,
    linePhase: fallbackTotal !== null ? 'current' : null,
    lineObservedAt: fallbackTotal !== null ? (game?.retrievedAt || null) : null,
    injurySnapshotCount: null,
    injuryCapturedAt: null,
    dataGaps: gaps,
    inputs
  };
}

export async function lockGameForecast({ gameId, calculationId, getCalculation }) {
  if (!storeReady) throw Object.assign(new Error('Game Day storage is not ready; cannot lock an immutable forecast.'), { status: 503 });
  const game = (await latestGame('SportsDataIO', String(gameId))) || (await findLatestGameById(String(gameId)));
  if (!game) throw Object.assign(new Error('Select a game from a verified upcoming provider schedule before locking a forecast.'), { status: 404 });
  const calculation = getCalculation(calculationId);
  if (!calculation) throw Object.assign(new Error('The 50/50 matchup result is missing or expired. Recalculate the matchup before locking.'), { status: 409 });
  if (calculation.sport !== game.sport) throw Object.assign(new Error('The matchup calculation sport does not match the scheduled game.'), { status: 409 });
  const { homeScore, awayScore } = matchForecastProjection(game, calculation);
  const analysis = await analysisPacket(calculationId);

  let captured = null;
  let captureFailed = false;
  if (game.provider === 'ESPN Public Scoreboard' && ['nba', 'basketball', 'wcb'].includes(game.sport) && /^\d+$/.test(String(game.id))) {
    try {
      captured = await getPublicPregameMarketAndInjuries(game.sport, String(game.id));
      if (captured.marketLines.length) await safeStore(() => saveMarketLines(captured.marketLines));
      if (captured.injuries.length) await safeStore(() => saveInjurySnapshots(captured.injuries));
    } catch {
      captureFailed = true;
    }
  }
  const details = buildDetailsFromCapture(game, calculation, captured, captureFailed);

  const saved = await lockPrediction({
    game,
    modelVersion: 'opposing-stat-50-50-v1',
    prediction: {
      homeScore, awayScore, method: 'For each side, average that team’s scoring production with the opposing team’s points allowed. Original pregame 50/50 baseline; not a calibrated probability.',
      window: 'season',
      source: { provider: calculation.provider, retrievedAt: calculation.retrievedAt, window: 'season' }
    },
    provenance: {
      calculationId,
      analysisId: analysis?.id || null,
      inputSnapshot: { calculationId, modelVersion: 'opposing-stat-50-50-v1', provider: calculation.provider || null, retrievedAt: calculation.retrievedAt || null, window: 'season' },
      simulationSeed: calculation.windows?.season?.monteCarlo?.seed ?? null,
      sourceHash: analysis?.inputHash || null
    },
    details
  });
  return { saved: true, ...saved };
}

export async function persistPublicBoardGames(board) {
  if (!storeReady || !board?.groups) return { storageWarning: 'Game Day persistence is not ready.', settledCount: 0, snapshotCount: 0 };
  const allGames = [...(board.groups.live || []), ...(board.groups.upcoming || []), ...(board.groups.final || []), ...(board.groups.other || [])];
  const provider = board.source || 'ESPN Public Scoreboard';
  const errors = [];
  let snapshotCount = 0;
  let settledCount = 0;

  const save = await safeStore(() => saveGames(allGames));
  if (save?.storageError) errors.push(save.storageError);

  const predictions = await safeStore(() => predictionsForGames(provider, allGames.map(g => g.id)));
  const predMap = predictions && !predictions.storageError ? predictions : {};

  for (const game of allGames) {
    game.pregamePrediction = predMap[String(game.id)] || null;
    if (game.status === 'live' || game.status === 'final') {
      const checkpoint = liveCheckpoint(game) || liveSnapshotCheckpoint(game);
      if (checkpoint) {
        const res = await safeStore(async () => {
          const intel = liveIntelligence({ game, pregame: game.pregamePrediction, sportsbookLine: game.odds?.overUnder ?? null });
          return saveSnapshot({ game, checkpoint, pregame: game.pregamePrediction, intelligence: intel });
        });
        if (res?.saved) snapshotCount++;
        else if (res?.storageError) errors.push(res.storageError);
      }
    }
    if (game.status === 'final') {
      const settled = await safeStore(() => settleFinal(game));
      if (settled?.newlySettled) settledCount += settled.newlySettled;
      else if (settled?.storageError) errors.push(settled.storageError);
    }
  }
  return {
    storageWarning: errors.length ? 'Some live records could not be saved to durable storage.' : null,
    snapshotCount,
    settledCount
  };
}

export async function loadPersistedLiveContext(provider, gameId) {
  if (!storeReady) return { pregame: null, snapshots: [], history: [] };
  const pregame = await predictionForGame(provider, gameId).catch(() => null);
  const rawSnapshots = await snapshotsForGame(provider, gameId).catch(() => []);
  const history = rawSnapshots.map(item => {
    const snapGame = item.game || item.payload?.game;
    const home = item.homeScore ?? snapGame?.homeTeam?.score;
    const away = item.awayScore ?? snapGame?.awayTeam?.score;
    const elapsedMinutes = Number.isFinite(Number(item.elapsedMinutes))
      ? Number(item.elapsedMinutes)
      : snapGame ? elapsedRegulationMinutes(snapGame) : null;
    const combinedScore = Number.isFinite(Number(item.combinedScore))
      ? Number(item.combinedScore)
      : home !== null && home !== undefined && away !== null && away !== undefined ? Number(home) + Number(away) : null;
    return {
      checkpointKey: item.checkpointKey || item.checkpoint?.key || null,
      elapsedMinutes,
      combinedScore,
      homeScore: home !== null && home !== undefined ? Number(home) : null,
      awayScore: away !== null && away !== undefined ? Number(away) : null,
      capturedAt: item.capturedAt
    };
  }).filter(item => Number.isFinite(item.elapsedMinutes) && Number.isFinite(item.combinedScore));
  return { pregame, snapshots: rawSnapshots, history };
}
