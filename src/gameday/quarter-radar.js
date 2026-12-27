import { getPublicLiveScoreboard } from '../providers/espn.js';
import { getQuarterRadarGames, saveGames } from './store.js';

const POLL_MS = 60_000;
const BACKFILL_DAYS = 21;
const BASELINE_DAYS = 60;
const DISPLAY_DAYS = 7;
const MIN_BASELINE_SAMPLES = 25;
const FLAG_Z = 1.5;

let pollTimer = null;
let lastPollAt = null;
let lastPollError = null;
let lastBackfillDate = null;
let polling = false;
let activeGames = 0;
let backfillRunning = false;

function dateInEasternTime(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

function dateOffset(isoDate, offsetDays) {
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + offsetDays));
  return date.toISOString().slice(0, 10);
}

function quarterRows(game) {
  if (!Array.isArray(game?.scoreByPeriod)) return [];
  const currentPeriod = Number(game.period);
  return game.scoreByPeriod
    .filter(row => {
      const period = Number(row.period);
      if (!Number.isInteger(period) || period < 1 || period > 4) return false;
      if (game.status === 'final') return true;
      return game.status === 'live' && Number.isInteger(currentPeriod) && period < currentPeriod;
    })
    .filter(row => row.home !== null && row.home !== undefined && row.away !== null && row.away !== undefined && Number.isFinite(Number(row.home)) && Number.isFinite(Number(row.away)))
    .map(row => ({
      gameId: String(game.id),
      game: game.name || `${game.awayTeam?.name || 'Away'} at ${game.homeTeam?.name || 'Home'}`,
      awayTeam: game.awayTeam?.name || 'Away',
      homeTeam: game.homeTeam?.name || 'Home',
      awayPoints: Number(row.away),
      homePoints: Number(row.home),
      total: Number(row.away) + Number(row.home),
      quarter: Number(row.period),
      startsAt: game.startsAt || game.retrievedAt || null,
      gameDate: String(game.requestedDate || game.startsAt || game.retrievedAt || '').slice(0, 10),
      status: game.status
    }));
}

function meanAndDeviation(values) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return { mean, deviation: Math.sqrt(variance) };
}

export function buildQuarterFlags(games, {
  now = new Date(),
  baselineDays = BASELINE_DAYS,
  displayDays = DISPLAY_DAYS,
  minSamples = MIN_BASELINE_SAMPLES,
  zThreshold = FLAG_Z
} = {}) {
  const cutoff = now.getTime() - displayDays * 86400000;
  const baselineCutoff = now.getTime() - baselineDays * 86400000;
  const scores = (Array.isArray(games) ? games : []).flatMap(quarterRows)
    .filter(row => Number.isFinite(Date.parse(row.startsAt || '')));
  const flags = [];

  for (const row of scores) {
    const startedAt = Date.parse(row.startsAt);
    if (startedAt < cutoff || startedAt > now.getTime() + 86400000) continue;
    const prior = scores.filter(other =>
      other.quarter === row.quarter &&
      other.gameId !== row.gameId &&
      Date.parse(other.startsAt) >= baselineCutoff &&
      Date.parse(other.startsAt) < startedAt
    );
    if (prior.length < minSamples) continue;
    const stats = meanAndDeviation(prior.map(item => item.total));
    if (!Number.isFinite(stats.deviation) || stats.deviation < 0.01) continue;
    const zScore = (row.total - stats.mean) / stats.deviation;
    if (Math.abs(zScore) < zThreshold) continue;
    const direction = zScore > 0 ? 'high' : 'low';
    const magnitude = Math.abs(zScore);
    flags.push({
      ...row,
      direction,
      severity: magnitude >= 2.5 ? 'EXTREME' : magnitude >= 2 ? 'STRONG' : 'UNUSUAL',
      expectedPoints: Number(stats.mean.toFixed(1)),
      difference: Number((row.total - stats.mean).toFixed(1)),
      zScore: Number(zScore.toFixed(2)),
      baselineSamples: prior.length
    });
  }

  flags.sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt) || b.quarter - a.quarter);
  const baseline = {};
  for (let quarter = 1; quarter <= 4; quarter++) {
    const samples = scores.filter(row =>
      row.quarter === quarter &&
      Date.parse(row.startsAt) >= baselineCutoff &&
      Date.parse(row.startsAt) <= now.getTime()
    );
    baseline[`q${quarter}`] = { samples: samples.length, minimum: minSamples };
  }
  return {
    flags,
    baseline,
    sampleGames: new Set(scores.map(row => row.gameId)).size,
    completedQuarters: scores.length
  };
}

async function fetchAndStoreDate(date) {
  const board = await getPublicLiveScoreboard('nba', date);
  const games = Object.values(board.groups || {}).flat();
  if (games.length) await saveGames(games);
  return { games: games.length, live: board.groups?.live?.length || 0 };
}

async function backfillRecentGames() {
  const today = dateInEasternTime();
  if (lastBackfillDate === today || backfillRunning) return;
  backfillRunning = true;
  try {
    // A short historical seed gives the quarter baselines a real sample instead
    // of inventing fixed point cutoffs. Each date is isolated so one feed error
    // does not prevent the remaining dates from being collected.
    const dates = Array.from({ length: BACKFILL_DAYS }, (_, index) => dateOffset(today, index - BACKFILL_DAYS));
    for (const date of dates) {
      try { await fetchAndStoreDate(date); } catch (error) {
        lastPollError = `Historical seed ${date}: ${error.message}`;
      }
    }
    lastBackfillDate = today;
  } finally {
    backfillRunning = false;
  }
}

export async function pollQuarterRadar() {
  if (polling) return { skipped: true };
  polling = true;
  try {
    const today = dateInEasternTime();
    const result = await fetchAndStoreDate(today);
    activeGames = result.live;
    lastPollAt = new Date().toISOString();
    lastPollError = null;
    return { ...result, polledAt: lastPollAt };
  } catch (error) {
    lastPollError = error.message;
    throw error;
  } finally {
    polling = false;
  }
}

export function startQuarterRadar() {
  if (pollTimer) return;
  // Poll today's slate immediately; historical seeding runs alongside it.
  void pollQuarterRadar().catch(error => { lastPollError = error.message; });
  void backfillRecentGames().catch(error => { lastPollError = error.message; });
  pollTimer = setInterval(() => {
    void pollQuarterRadar().catch(error => { lastPollError = error.message; });
  }, POLL_MS);
  pollTimer.unref?.();
}

export async function getQuarterRadar() {
  const games = await getQuarterRadarGames(BASELINE_DAYS);
  const analysis = buildQuarterFlags(games);
  const readyQuarters = Object.values(analysis.baseline).filter(item => item.samples >= item.minimum).length;
  return {
    available: true,
    sport: 'NBA',
    source: 'ESPN Public Scoreboard',
    monitoring: Boolean(pollTimer),
    pollingSeconds: POLL_MS / 1000,
    lastPollAt,
    lastPollError,
    activeGames,
    backfillRunning,
    baselineReady: readyQuarters === 4,
    readyQuarters,
    baseline: analysis.baseline,
    sampleGames: analysis.sampleGames,
    completedQuarters: analysis.completedQuarters,
    highFlags: analysis.flags.filter(flag => flag.direction === 'high'),
    lowFlags: analysis.flags.filter(flag => flag.direction === 'low'),
    flags: analysis.flags
  };
}
