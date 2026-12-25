// Interactive streaming AI Analyst Chat built on @google/genai Interactions API.
// Uses gemini-helium as the fast default (honoring process.env.AI_CHAT_MODEL) with 10 real
// server-side grounded function tools reading RAW NUMBERS data, short-TTL evidence caching,
// reasoning depth control, context summarization, token usage tracking, and explicit
// disclosed fallback when the primary model returns 404/429/503.
// Strictly preserves existing baseline models and never invents stats/odds/probabilities.

import { GoogleGenAI } from '@google/genai';
import { getPublicPowerIndex, getPublicPregameMarketAndInjuries } from '../providers/espn.js';
import { getAllOverUnderBoard } from '../providers/international.js';
import { aggregateAsOfTeamStats, validDateOnly } from '../boxscores/calculator.js';
import { getLeagueConfigById } from '../leagues.js';
import { evaluateForecasts } from '../gameday/calculations.js';
import { boxScoresForGame, listLockedForecasts, teamBoxScoresForAsOf, validationRows } from '../gameday/store.js';
import { DEEP_UNDERSTANDING_ENHANCEMENT } from './enhancement-layer.js';

export const DEFAULT_CHAT_MODEL = 'gemini-helium';
export const FALLBACK_CHAT_MODELS = Object.freeze(['gemini-3-flash-preview', 'gemini-3.5-flash-lite']);
const MAX_TOOL_ROUNDS = 4;
const MAX_HISTORY_MESSAGES = 14;
const TOOL_CACHE_TTL_MS = 45_000;
const TOOL_CACHE_MAX_ENTRIES = 120;

export const DEPTH_THINKING_LEVEL = Object.freeze({
  quick: 'minimal',
  standard: 'low',
  deep: 'medium'
});

let cachedClient = null;
let cachedKey = '';
const toolResultCache = new Map();
const toolInFlight = new Map();

export function invalidateAnalystCache() {
  toolResultCache.clear();
}

export function resolveReasoningDepth(raw) {
  const key = String(raw || 'standard').toLowerCase();
  if (key === 'quick' || key === 'minimal') return { depth: 'quick', thinkingLevel: DEPTH_THINKING_LEVEL.quick };
  if (key === 'deep' || key === 'medium' || key === 'high') return { depth: 'deep', thinkingLevel: DEPTH_THINKING_LEVEL.deep };
  return { depth: 'standard', thinkingLevel: DEPTH_THINKING_LEVEL.standard };
}

function getChatModel(env = process.env) {
  const configured = typeof env.AI_CHAT_MODEL === 'string' && env.AI_CHAT_MODEL.trim() ? env.AI_CHAT_MODEL.trim() : '';
  return configured || DEFAULT_CHAT_MODEL;
}

function getGeminiKey(env = process.env) {
  return String(env.GEMINI_API_KEY || env.AI_API_KEY || env.GOOGLE_API_KEY || '').trim();
}

function getGenAiClient(env = process.env) {
  const key = getGeminiKey(env);
  if (!key) return null;
  if (!cachedClient || cachedKey !== key) {
    cachedClient = new GoogleGenAI({
      apiKey: key,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    });
    cachedKey = key;
  }
  return cachedClient;
}

function redactError(err, env = process.env) {
  let msg = typeof err?.message === 'string' ? err.message : String(err || 'AI request failed.');
  const key = getGeminiKey(env);
  if (key && key.length >= 6) msg = msg.split(key).join('[REDACTED]');
  msg = msg.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]');
  if (err?.status === 401 || err?.status === 403) {
    return 'API key was rejected. Check the configured Gemini secret in Settings > Secrets.';
  }
  if (err?.status === 429) {
    return 'AI rate or quota limit reached (HTTP 429). Wait a moment and try again.';
  }
  return msg.slice(0, 260);
}

function isFallbackEligibleError(err) {
  const status = Number(err?.status || err?.statusCode || 0);
  if ([404, 429, 503].includes(status)) return true;
  const msg = String(err?.message || '').toLowerCase();
  return /\b(404|429|503)\b|model.+not found|overloaded|unavailable|quota/.test(msg);
}

export function analystChatStatus(env = process.env) {
  const keyReady = Boolean(getGeminiKey(env));
  const model = getChatModel(env);
  return {
    available: true,
    ready: keyReady,
    provider: 'Google Gemini',
    model,
    fallbackModels: [...FALLBACK_CHAT_MODELS],
    depths: ['quick', 'standard', 'deep'],
    streaming: true,
    toolCalling: true,
    cacheTtlMs: TOOL_CACHE_TTL_MS,
    tools: ANALYST_CHAT_TOOLS.map(t => t.name),
    message: keyReady
      ? `Interactive Analyst Chat ready (${model}, streaming + ${ANALYST_CHAT_TOOLS.length} live data tools).`
      : 'A Gemini API key is not configured on the server.'
  };
}

export const ANALYST_CHAT_TOOLS = Object.freeze([
  {
    type: 'function',
    name: 'get_live_board',
    description: 'Fetch real live, upcoming, and final basketball games and Over/Under pace metrics for a given date and league group.',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Calendar date in YYYY-MM-DD format. Defaults to today UTC.' },
        league: { type: 'string', description: 'One of: all, nba, college, europe, korea, japan.' }
      }
    }
  },
  {
    type: 'function',
    name: 'get_over_under_detail',
    description: 'Inspect Over/Under live pace detail for a specific game or team query (score, elapsed time, current PPM, sportsbook line, projected final, diff, verdict) plus active Monte Carlo total distribution when loaded.',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Calendar date YYYY-MM-DD. Defaults to today UTC.' },
        league: { type: 'string', description: 'One of: all, nba, college, europe, korea, japan.' },
        query: { type: 'string', description: 'Game ID or team name substring to focus on.' }
      },
      required: ['query']
    }
  },
  {
    type: 'function',
    name: 'get_market_and_injuries',
    description: 'Fetch real ESPN DraftKings opening/current/closing betting lines (total, spread, moneyline) and point-in-time pregame injury reports for a specific ESPN game.',
    parameters: {
      type: 'object',
      properties: {
        sport: { type: 'string', description: 'One of: nba, basketball (NCAA Men), wcb (NCAA Women).' },
        gameId: { type: 'string', description: 'Numeric ESPN event/game ID.' }
      },
      required: ['sport', 'gameId']
    }
  },
  {
    type: 'function',
    name: 'get_stored_team_as_of_stats',
    description: 'Read durable Stage 2 box-score-derived team stats (Oliver possessions, Off/Def/Net Eff, pace, shooting splits, turnovers) using strict game_date < asOfDate filtering.',
    parameters: {
      type: 'object',
      properties: {
        leagueId: { type: 'string', description: 'One of: nba, ncaa_m, ncaa_w, euroleague, eurocup, kbl, bleague.' },
        teamId: { type: 'string', description: 'Team ID or exact team name.' },
        asOfDate: { type: 'string', description: 'Cutoff date YYYY-MM-DD (only games strictly before this date are included).' },
        window: { type: 'string', description: 'One of: season, last5, last3.' }
      },
      required: ['leagueId', 'teamId', 'asOfDate']
    }
  },
  {
    type: 'function',
    name: 'get_box_score_game',
    description: 'Fetch persisted Stage 2 team box-score rows for a single completed game across NBA, NCAA M/W, EuroLeague, EuroCup, KBL, or B.League.',
    parameters: {
      type: 'object',
      properties: {
        leagueId: { type: 'string', description: 'One of: nba, ncaa_m, ncaa_w, euroleague, eurocup, kbl, bleague.' },
        gameId: { type: 'string', description: 'Stored game ID (e.g. 401800001, E2026-1, KBL-S49G01N107, 506693).' }
      },
      required: ['leagueId', 'gameId']
    }
  },
  {
    type: 'function',
    name: 'get_sos_rankings',
    description: 'Fetch real ESPN BPI/FPI Strength of Schedule (SOS), SOR, power rank, offensive rating, and defensive rating for supported leagues (nba, basketball, football, nfl). Explicitly marks unsupported leagues (NCAA W, EuroLeague, EuroCup, KBL, B.League) as unavailable.',
    parameters: {
      type: 'object',
      properties: {
        sport: { type: 'string', description: 'One of: nba, basketball (NCAA Men), football, nfl, wcb, euroleague, eurocup, kbl, bleague.' },
        teamQuery: { type: 'string', description: 'Optional team name or ID to filter for (returns top 15 by SOS rank if omitted).' }
      },
      required: ['sport']
    }
  },
  {
    type: 'function',
    name: 'get_active_matchup_context',
    description: 'Read the currently calculated matchup on the user screen (teams, 50/50 baseline projections, OSOS/DSOS, Monte Carlo win/total/margin percentiles, and key splits).',
    parameters: {
      type: 'object',
      properties: {
        window: { type: 'string', description: 'One of: season, last5, last3.' }
      }
    }
  },
  {
    type: 'function',
    name: 'get_locked_forecasts',
    description: 'Read immutable pregame locked forecasts and any recorded closing lines / verified final scores from durable storage.',
    parameters: {
      type: 'object',
      properties: {
        leagueId: { type: 'string', description: 'Optional league filter: nba, ncaa_m, ncaa_w, euroleague, eurocup, kbl, bleague.' },
        limit: { type: 'number', description: 'Maximum rows (1-25).' }
      }
    }
  },
  {
    type: 'function',
    name: 'get_historical_validation',
    description: 'Read settled historical forecast accuracy (score MAE, margin MAE, total MAE, winner accuracy, sample size) from durable storage, optionally filtered by sport.',
    parameters: {
      type: 'object',
      properties: {
        sport: { type: 'string', description: 'Optional sport filter: nba, basketball, wcb, football, nfl.' },
        limit: { type: 'number', description: 'Sample limit (10, 50, 100, 500, or 1000).' }
      }
    }
  },
  {
    type: 'function',
    name: 'run_what_if_scenario',
    description: 'Run a clearly labeled hypothetical basketball stress test against the active matchup projection (pace %, offensive rebounds, turnovers, 3PT%, or direct point shifts) without modifying any baseline or saved forecast.',
    parameters: {
      type: 'object',
      properties: {
        teamAPointDelta: { type: 'number', description: 'Direct scoring shift for Team A (e.g. -4.5 for missing starter).' },
        teamBPointDelta: { type: 'number', description: 'Direct scoring shift for Team B.' },
        paceDeltaPct: { type: 'number', description: 'Hypothetical pace change percentage (-25 to +25, e.g. 4 means +4% faster game).' },
        teamAOrbDelta: { type: 'number', description: 'Hypothetical offensive rebound swing for Team A (-15 to +15).' },
        teamBOrbDelta: { type: 'number', description: 'Hypothetical offensive rebound swing for Team B (-15 to +15).' },
        teamATovDelta: { type: 'number', description: 'Hypothetical turnover swing for Team A (-15 to +15; positive hurts Team A).' },
        teamBTovDelta: { type: 'number', description: 'Hypothetical turnover swing for Team B (-15 to +15; positive hurts Team B).' },
        teamA3PtPctDelta: { type: 'number', description: 'Hypothetical 3-point percentage shift for Team A (percentage points, e.g. -5).' },
        teamB3PtPctDelta: { type: 'number', description: 'Hypothetical 3-point percentage shift for Team B (percentage points, e.g. +4).' },
        customLine: { type: 'number', description: 'Optional Over/Under line to compare the scenario total against.' },
        label: { type: 'string', description: 'Short label explaining the stress test assumption.' }
      }
    }
  }
]);

function tagSource(payload, meta = {}) {
  return {
    ...payload,
    _meta: {
      source: meta.source || 'RAW NUMBERS server',
      retrievedAt: meta.retrievedAt || new Date().toISOString(),
      leagueId: meta.leagueId ?? null,
      season: meta.season ?? null,
      gameId: meta.gameId ?? null,
      verified: meta.verified !== false
    }
  };
}

function summarizeCalculationForChat(calc, window = 'season') {
  if (!calc) return { available: false, reason: 'No active matchup calculation is loaded in this session yet.' };
  const w = calc.windows?.[window] || calc.windows?.season;
  if (!w) return { available: false, reason: `Window "${window}" is unavailable in the active calculation.` };
  const proj = w.activeProjection ?? w.projection ?? null;
  const mc = w.monteCarlo?.status === 'available' ? {
    trials: w.monteCarlo.trials,
    scoreAMean: w.monteCarlo.scoreA?.mean ?? null,
    scoreBMean: w.monteCarlo.scoreB?.mean ?? null,
    totalMean: w.monteCarlo.total?.mean ?? null,
    totalP10: w.monteCarlo.total?.p10 ?? null,
    totalP90: w.monteCarlo.total?.p90 ?? null,
    marginMean: w.monteCarlo.margin?.mean ?? null,
    marginMin: w.monteCarlo.margin?.min ?? null,
    marginMax: w.monteCarlo.margin?.max ?? null,
    winShareA_pct: w.monteCarlo.frequencies?.A ?? null,
    winShareB_pct: w.monteCarlo.frequencies?.B ?? null,
    tieShare_pct: w.monteCarlo.frequencies?.tie ?? null
  } : null;
  const keyRows = (w.rows || [])
    .filter(r => ['points', 'possessions', 'pointsPerPossession', 'turnovers', 'offensiveRebounds', 'threePointMade', 'threePointAttempted', 'freeThrowsAttempted', 'fieldGoalsMade', 'fieldGoalsAttempted'].includes(r.key))
    .map(r => ({
      stat: r.label || r.key,
      aOff: r.teamAOffense ?? r.aOffense ?? null,
      bDef: r.teamBDefense ?? r.bDefense ?? null,
      aProj: r.projectedA ?? null,
      bOff: r.teamBOffense ?? r.bOffense ?? null,
      aDef: r.teamADefense ?? r.aDefense ?? null,
      bProj: r.projectedB ?? null
    }));
  return {
    available: true,
    sport: calc.sport,
    league: calc.league,
    season: calc.season,
    provider: calc.provider,
    window,
    teams: {
      A: { id: calc.teams?.A?.id, name: calc.teams?.A?.name },
      B: { id: calc.teams?.B?.id, name: calc.teams?.B?.name }
    },
    baseline50_50: proj ? {
      A: proj.A,
      B: proj.B,
      total: Number.isFinite(proj.A) && Number.isFinite(proj.B) ? Math.round((proj.A + proj.B) * 100) / 100 : null,
      marginA: Number.isFinite(proj.A) && Number.isFinite(proj.B) ? Math.round((proj.A - proj.B) * 100) / 100 : null
    } : null,
    sample: w.sample || null,
    strengthOfSchedule: calc.strengthOfSchedule || w.strengthOfSchedule || null,
    monteCarlo: mc,
    keyMatchupRows: keyRows,
    dataGaps: w.warnings || []
  };
}

function clampNum(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(min, Math.min(max, n));
}

function extractThreePtAttemptBaseline(calc, side) {
  const rows = calc?.windows?.season?.rows || [];
  const row = rows.find(r => r.key === 'threePointAttempted');
  if (!row) return null;
  const val = side === 'A' ? (row.projectedA ?? row.teamAOffense ?? row.aOffense) : (row.projectedB ?? row.teamBOffense ?? row.bOffense);
  return Number.isFinite(Number(val)) && Number(val) > 0 ? Number(val) : null;
}

/**
 * Computes a clearly labeled hypothetical stress test without mutating baseline or forecasts.
 * Standard basketball stress-test heuristics used ONLY for labeled scenario exploration:
 * - Offensive rebound swing: ~ +1.05 pts per extra ORB (second-chance opportunity approximation).
 * - Turnover swing: ~ -1.10 pts per extra turnover (lost possession + transition risk approximation).
 * - 3PT% swing: 3 * (deltaPct / 100) * 3PA (uses team's observed 3PA if available, otherwise 28 for basketball fallback labeled clearly).
 */
export function runWhatIfScenarioMath(calc, args = {}) {
  const w = calc?.windows?.season;
  const proj = w?.activeProjection ?? w?.projection;
  if (!proj || !Number.isFinite(proj.A) || !Number.isFinite(proj.B)) {
    return { available: false, reason: 'Calculate a matchup first to run a labeled What-If stress test.' };
  }
  const pacePct = clampNum(args.paceDeltaPct, -25, 25);
  const deltaA = clampNum(args.teamAPointDelta, -30, 30);
  const deltaB = clampNum(args.teamBPointDelta, -30, 30);
  const orbA = clampNum(args.teamAOrbDelta, -15, 15);
  const orbB = clampNum(args.teamBOrbDelta, -15, 15);
  const tovA = clampNum(args.teamATovDelta, -15, 15);
  const tovB = clampNum(args.teamBTovDelta, -15, 15);
  const tpA = clampNum(args.teamA3PtPctDelta, -25, 25);
  const tpB = clampNum(args.teamB3PtPctDelta, -25, 25);
  const paceFactor = 1 + pacePct / 100;

  const obs3PaA = extractThreePtAttemptBaseline(calc, 'A');
  const obs3PaB = extractThreePtAttemptBaseline(calc, 'B');
  const used3PaA = obs3PaA ?? 28;
  const used3PaB = obs3PaB ?? 28;

  const orbPtsA = orbA * 1.05;
  const orbPtsB = orbB * 1.05;
  const tovPtsA = tovA * -1.1;
  const tovPtsB = tovB * -1.1;
  const tpPtsA = tpA !== 0 ? 3 * (tpA / 100) * used3PaA : 0;
  const tpPtsB = tpB !== 0 ? 3 * (tpB / 100) * used3PaB : 0;

  const baseA = proj.A;
  const baseB = proj.B;
  const baseTotal = baseA + baseB;
  const scenA = Math.round((baseA * paceFactor + deltaA + orbPtsA + tovPtsA + tpPtsA) * 100) / 100;
  const scenB = Math.round((baseB * paceFactor + deltaB + orbPtsB + tovPtsB + tpPtsB) * 100) / 100;
  const scenTotal = Math.round((scenA + scenB) * 100) / 100;
  const scenMarginA = Math.round((scenA - scenB) * 100) / 100;
  const customLine = Number.isFinite(Number(args.customLine)) && Number(args.customLine) > 0 ? Number(args.customLine) : null;

  const limitations = [
    'HYPOTHETICAL STRESS TEST — does NOT modify the opposing-stat-50-50-v1 baseline or locked forecasts.'
  ];
  if (orbA || orbB || tovA || tovB) {
    limitations.push('ORB (+1.05 pts/reb) and TOV (-1.10 pts/TOV) are illustrative basketball heuristics, not empirically fitted league weights.');
  }
  if ((tpA && obs3PaA === null) || (tpB && obs3PaB === null)) {
    limitations.push('3PT% shock used an illustrative 28 3PA assumption because game-level 3PA was unavailable on this matchup.');
  }

  return {
    available: true,
    labeledScenario: true,
    warning: 'HYPOTHETICAL STRESS TEST — does NOT modify the locked baseline model or stored forecasts.',
    label: String(args.label || 'Custom scenario').slice(0, 100),
    assumptions: {
      paceDeltaPct: pacePct,
      teamAPointDelta: deltaA,
      teamBPointDelta: deltaB,
      teamAOrbDelta: orbA,
      teamBOrbDelta: orbB,
      teamATovDelta: tovA,
      teamBTovDelta: tovB,
      teamA3PtPctDelta: tpA,
      teamB3PtPctDelta: tpB,
      customLine
    },
    factorBreakdownPts: {
      A: {
        pace: Math.round((baseA * paceFactor - baseA) * 100) / 100,
        orb: Math.round(orbPtsA * 100) / 100,
        turnovers: Math.round(tovPtsA * 100) / 100,
        threePointPct: Math.round(tpPtsA * 100) / 100,
        direct: Math.round(deltaA * 100) / 100
      },
      B: {
        pace: Math.round((baseB * paceFactor - baseB) * 100) / 100,
        orb: Math.round(orbPtsB * 100) / 100,
        turnovers: Math.round(tovPtsB * 100) / 100,
        threePointPct: Math.round(tpPtsB * 100) / 100,
        direct: Math.round(deltaB * 100) / 100
      }
    },
    teams: { A: calc.teams?.A?.name || 'Team A', B: calc.teams?.B?.name || 'Team B' },
    baseline: {
      A: Math.round(baseA * 100) / 100,
      B: Math.round(baseB * 100) / 100,
      total: Math.round(baseTotal * 100) / 100,
      marginA: Math.round((baseA - baseB) * 100) / 100
    },
    scenario: { A: scenA, B: scenB, total: scenTotal, marginA: scenMarginA },
    deltaVsBaseline: {
      A: Math.round((scenA - baseA) * 100) / 100,
      B: Math.round((scenB - baseB) * 100) / 100,
      total: Math.round((scenTotal - baseTotal) * 100) / 100
    },
    vsLine: customLine !== null ? {
      line: customLine,
      baselineDiff: Math.round((baseTotal - customLine) * 100) / 100,
      scenarioDiff: Math.round((scenTotal - customLine) * 100) / 100,
      lean: scenTotal > customLine ? 'OVER' : scenTotal < customLine ? 'UNDER' : 'PUSH'
    } : null,
    limitations
  };
}

export function buildMemorySummary(historyMessages = [], existingSummary = '') {
  if (!Array.isArray(historyMessages) || historyMessages.length <= MAX_HISTORY_MESSAGES) {
    return existingSummary || null;
  }
  const older = historyMessages.slice(0, historyMessages.length - MAX_HISTORY_MESSAGES);
  const userQs = [];
  const pinnedFindings = [];
  for (const m of older) {
    const snippet = String(m?.content || '').replace(/\s+/g, ' ').trim();
    if (!snippet) continue;
    if (m.role === 'user') userQs.push(snippet.slice(0, 110));
    if (m.role === 'assistant' && m.pinned) pinnedFindings.push(snippet.slice(0, 180));
  }
  const parts = [];
  if (existingSummary) parts.push(existingSummary.slice(0, 500));
  if (userQs.length) parts.push(`Earlier questions: ${userQs.slice(-6).join(' | ')}`);
  if (pinnedFindings.length) parts.push(`Pinned earlier notes: ${pinnedFindings.slice(-3).join(' | ')}`);
  return parts.length ? parts.join('\n').slice(0, 1200) : null;
}

function toolSummaryLabel(name, args = {}) {
  switch (name) {
    case 'get_live_board': return `Checked live ${args.league || 'all-league'} board (${args.date || 'today'})`;
    case 'get_over_under_detail': return `Inspected O/U pace for "${args.query || 'game'}"`;
    case 'get_market_and_injuries': return `Checked ${String(args.sport || '').toUpperCase()} lines & injuries (#${args.gameId})`;
    case 'get_stored_team_as_of_stats': return `Read box-score as-of stats for ${args.teamId} (< ${args.asOfDate})`;
    case 'get_box_score_game': return `Loaded stored box score ${args.leagueId} #${args.gameId}`;
    case 'get_sos_rankings': return `Checked SOS/BPI rankings (${args.sport}${args.teamQuery ? `: ${args.teamQuery}` : ''})`;
    case 'get_active_matchup_context': return `Inspected active matchup (${args.window || 'season'})`;
    case 'get_locked_forecasts': return `Checked immutable locked forecasts${args.leagueId ? ` (${args.leagueId})` : ''}`;
    case 'get_historical_validation': return `Checked historical validation${args.sport ? ` (${args.sport})` : ''}`;
    case 'run_what_if_scenario': return `Ran What-If stress test${args.label ? `: ${args.label}` : ''}`;
    default: return `Executed ${name}`;
  }
}

function isCacheableTool(name) {
  return ['get_live_board', 'get_over_under_detail', 'get_market_and_injuries', 'get_stored_team_as_of_stats', 'get_box_score_game', 'get_sos_rankings', 'get_locked_forecasts', 'get_historical_validation'].includes(name);
}

async function runToolUncached(name, args, { getActiveCalculation }) {
  switch (name) {
    case 'get_live_board': {
      const date = validDateOnly(args.date) ? args.date : new Date().toISOString().slice(0, 10);
      const league = ['all', 'nba', 'college', 'europe', 'korea', 'japan'].includes(String(args.league || 'all').toLowerCase())
        ? String(args.league || 'all').toLowerCase()
        : 'all';
      const board = await getAllOverUnderBoard({ isoDate: date, league });
      const compactGames = (board.games || []).slice(0, 25).map(g => ({
        id: g.rawId || g.id,
        sport: g.sport,
        league: g.league,
        status: g.status,
        statusText: g.statusText,
        away: `${g.awayTeam?.name || 'Away'}${g.awayTeam?.score != null ? ` ${g.awayTeam.score}` : ''}`,
        home: `${g.homeTeam?.name || 'Home'}${g.homeTeam?.score != null ? ` ${g.homeTeam.score}` : ''}`,
        totalScore: g.overUnder?.totalScore ?? null,
        line: g.odds?.overUnder ?? null,
        currentPPM: g.overUnder?.currentPPM ?? null,
        projectedFinal: g.overUnder?.projectedFinal ?? null,
        diff: g.overUnder?.diff ?? null,
        verdict: g.overUnder?.verdict ?? null
      }));
      return tagSource(
        { date, league, totals: board.totals, gamesReturned: compactGames.length, games: compactGames },
        { source: 'RAW NUMBERS multi-league Over/Under board', retrievedAt: board.retrievedAt, leagueId: league }
      );
    }
    case 'get_over_under_detail': {
      const date = validDateOnly(args.date) ? args.date : new Date().toISOString().slice(0, 10);
      const league = ['all', 'nba', 'college', 'europe', 'korea', 'japan'].includes(String(args.league || 'all').toLowerCase())
        ? String(args.league || 'all').toLowerCase()
        : 'all';
      const q = String(args.query || '').trim().toLowerCase();
      if (!q) return { error: 'Provide a game ID or team name query.' };
      const board = await getAllOverUnderBoard({ isoDate: date, league });
      const matches = (board.games || []).filter(g => {
        const hay = `${g.id} ${g.rawId || ''} ${g.league || ''} ${g.awayTeam?.name || ''} ${g.homeTeam?.name || ''} ${g.awayTeam?.abbreviation || ''} ${g.homeTeam?.abbreviation || ''}`.toLowerCase();
        return hay.includes(q);
      }).slice(0, 5);
      const activeCalc = getActiveCalculation();
      const mcTotal = activeCalc?.windows?.season?.monteCarlo?.status === 'available'
        ? activeCalc.windows.season.monteCarlo.total
        : null;
      return tagSource({
        date,
        query: args.query,
        matchCount: matches.length,
        games: matches.map(g => ({
          id: g.rawId || g.id,
          league: g.league,
          sport: g.sport,
          status: g.status,
          statusText: g.statusText,
          elapsedMinutes: g.elapsedMinutes ?? g.overUnder?.elapsedMinutes ?? null,
          regulationMinutes: g.regulationMinutes ?? null,
          away: { name: g.awayTeam?.name, score: g.awayTeam?.score ?? null, sosRank: g.awayTeam?.sos?.sosRank ?? null },
          home: { name: g.homeTeam?.name, score: g.homeTeam?.score ?? null, sosRank: g.homeTeam?.sos?.sosRank ?? null },
          sportsbookLine: g.odds?.overUnder ?? null,
          lineProvider: g.odds?.provider ?? null,
          overUnder: g.overUnder || null
        })),
        activeMonteCarloTotal: mcTotal
      }, { source: 'RAW NUMBERS Over/Under pace detail', retrievedAt: board.retrievedAt, leagueId: league });
    }
    case 'get_market_and_injuries': {
      const sport = String(args.sport || '').toLowerCase();
      const gameId = String(args.gameId || '').replace(/^(NBA|COLLEGE|WCB)-/i, '');
      if (!['nba', 'basketball', 'wcb'].includes(sport) || !/^\d+$/.test(gameId)) {
        return { error: 'Provide sport (nba, basketball, or wcb) and a numeric ESPN gameId.' };
      }
      const data = await getPublicPregameMarketAndInjuries(sport, gameId);
      return tagSource({
        leagueId: data.leagueId,
        gameId: data.gameId,
        status: data.status,
        startsAt: data.startsAt,
        isPregame: data.isPregame,
        marketLines: data.marketLines.map(l => ({ market: l.marketType, phase: l.phase, line: l.lineValue, sideAOdds: l.sideAOdds, sideBOdds: l.sideBOdds, sportsbook: l.sportsbook })),
        injuries: data.injuries.slice(0, 20).map(i => ({ team: i.teamName, player: i.playerName, status: i.status, detail: i.detail })),
        dataGaps: data.dataGaps
      }, { source: 'ESPN Public Summary (DraftKings + injuries)', leagueId: data.leagueId, gameId: data.gameId });
    }
    case 'get_stored_team_as_of_stats': {
      const leagueId = String(args.leagueId || '').toLowerCase();
      if (!getLeagueConfigById(leagueId)) return { error: `Unsupported leagueId: ${leagueId}` };
      if (!validDateOnly(args.asOfDate)) return { error: 'asOfDate must be YYYY-MM-DD.' };
      const window = ['season', 'last5', 'last3'].includes(args.window) ? args.window : 'season';
      const rows = await teamBoxScoresForAsOf(leagueId, String(args.teamId || ''));
      const agg = aggregateAsOfTeamStats(rows, { asOfDate: args.asOfDate, leagueId, window });
      return tagSource(agg, { source: 'SQLite rn_team_box_scores (strict game_date < asOfDate)', leagueId });
    }
    case 'get_box_score_game': {
      const leagueId = String(args.leagueId || '').toLowerCase();
      const gameId = String(args.gameId || '').trim();
      if (!getLeagueConfigById(leagueId) || !gameId) return { error: 'Provide a valid leagueId and gameId.' };
      const rows = await boxScoresForGame(leagueId, gameId);
      if (!rows.length) {
        return tagSource({ found: false, leagueId, gameId, reason: 'No stored Stage 2 box score found for this game yet. Ingest it via POST /api/boxscores/ingest first.' }, { source: 'SQLite rn_team_box_scores', leagueId, gameId, verified: false });
      }
      return tagSource({ found: true, count: rows.length, rows }, { source: 'SQLite rn_team_box_scores', leagueId, gameId });
    }
    case 'get_sos_rankings': {
      const sport = String(args.sport || '').toLowerCase();
      const supported = ['nba', 'basketball', 'football', 'nfl'];
      if (!supported.includes(sport)) {
        return tagSource({
          available: false,
          sport,
          reason: `Official ESPN BPI/FPI Strength of Schedule rankings are unavailable for "${sport}". Supported SOS feeds: nba, basketball (NCAA Men), football, nfl. Do not fabricate SOS ranks.`
        }, { source: 'ESPN Power Index capability check', leagueId: sport, verified: false });
      }
      const index = await getPublicPowerIndex(sport);
      if (!index) {
        return tagSource({ available: false, sport, reason: 'ESPN Power Index feed is temporarily unavailable.' }, { source: 'ESPN Power Index', leagueId: sport, verified: false });
      }
      const q = String(args.teamQuery || '').trim().toLowerCase();
      const filtered = q
        ? (index.teams || []).filter(t => `${t.id} ${t.name} ${t.abbreviation || ''}`.toLowerCase().includes(q))
        : [...(index.teams || [])].filter(t => Number.isFinite(t.sosRank)).sort((a, b) => a.sosRank - b.sosRank).slice(0, 15);
      return tagSource({
        available: true,
        sport: index.sport,
        season: index.season,
        lastUpdated: index.lastUpdated,
        matchedCount: filtered.length,
        teams: filtered.slice(0, 20).map(t => ({
          id: t.id,
          name: t.name,
          record: t.record,
          sosRank: t.sosRank,
          sorRank: t.sorRank,
          powerRank: t.powerRank,
          powerRating: t.powerRating,
          offenseRating: t.offenseRating,
          offenseRank: t.offenseRank,
          defenseRating: t.defenseRating,
          defenseRank: t.defenseRank,
          note: 'Separate offensive & defensive ratings — do not treat as interchangeable.'
        }))
      }, { source: index.source || 'ESPN Power Index', retrievedAt: index.retrievedAt, season: index.season, leagueId: index.sport });
    }
    case 'get_active_matchup_context': {
      const window = ['season', 'last5', 'last3'].includes(args.window) ? args.window : 'season';
      return tagSource(summarizeCalculationForChat(getActiveCalculation(), window), { source: 'Active session calculation (opposing-stat-50-50-v1)' });
    }
    case 'get_locked_forecasts': {
      const leagueId = args.leagueId && getLeagueConfigById(args.leagueId) ? String(args.leagueId).toLowerCase() : null;
      const limit = Math.max(1, Math.min(25, Number(args.limit) || 10));
      const list = await listLockedForecasts({ leagueId, limit });
      return tagSource({ count: list.length, forecasts: list }, { source: 'SQLite immutable rn_gameday_predictions', leagueId });
    }
    case 'get_historical_validation': {
      const allowedLimits = [10, 50, 100, 500, 1000];
      const reqLim = Number(args.limit) || 50;
      const limit = allowedLimits.find(l => l >= reqLim) || 50;
      const sport = args.sport ? String(args.sport).toLowerCase() : null;
      const rows = await validationRows({ sport, limit });
      if (!rows.length) {
        return tagSource({ available: false, settledGames: 0, sport, reason: 'No settled historical forecasts exist in SQLite yet. Lock pregame forecasts and settle final scores to build calibration data.' }, { source: 'SQLite validation store', leagueId: sport, verified: false });
      }
      const report = evaluateForecasts(rows, limit);
      return tagSource({
        available: true,
        sport,
        sampleSize: report.settledGames,
        scoreMAE: report.meanAbsoluteScoreError,
        marginMAE: report.marginMAE,
        totalMAE: report.totalMAE,
        winnerAccuracy: report.winnerAccuracy,
        modelVersion: 'opposing-stat-50-50-v1'
      }, { source: 'SQLite settled forecast evaluation', leagueId: sport });
    }
    case 'run_what_if_scenario': {
      return tagSource(runWhatIfScenarioMath(getActiveCalculation(), args), { source: 'Labeled hypothetical What-If simulator (read-only)' });
    }
    default:
      return { error: `Unknown tool: ${name}` };
  }
}

export async function executeAnalystTool(name, rawArgs, { getActiveCalculation, bypassCache = false }) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const cacheable = !bypassCache && isCacheableTool(name);
  const cacheKey = cacheable ? `${name}:${JSON.stringify(args)}` : '';

  if (cacheable) {
    const hit = toolResultCache.get(cacheKey);
    if (hit && Date.now() - hit.savedAt < TOOL_CACHE_TTL_MS) {
      return { ...hit.value, _cached: true };
    }
    if (toolInFlight.has(cacheKey)) {
      return toolInFlight.get(cacheKey);
    }
  }

  const run = (async () => {
    try {
      const value = await runToolUncached(name, args, { getActiveCalculation });
      if (cacheable && !value?.error) {
        if (toolResultCache.size >= TOOL_CACHE_MAX_ENTRIES) {
          toolResultCache.delete(toolResultCache.keys().next().value);
        }
        toolResultCache.set(cacheKey, { value, savedAt: Date.now() });
      }
      return value;
    } catch (err) {
      return { error: redactError(err) };
    } finally {
      if (cacheable) toolInFlight.delete(cacheKey);
    }
  })();

  if (cacheable) toolInFlight.set(cacheKey, run);
  return run;
}

function buildSystemInstruction(contextSummary, memorySummary = '') {
  const ctxBlock = contextSummary
    ? `\nACTIVE SCREEN CONTEXT:\n${JSON.stringify(contextSummary).slice(0, 1800)}\n`
    : '';
  const memBlock = memorySummary
    ? `\nEARLIER THREAD MEMORY SUMMARY:\n${String(memorySummary).slice(0, 1200)}\n`
    : '';
  return `You are RAW NUMBERS Analyst — a sharp, curious, skeptical sports research partner inside the RAW NUMBERS app (think ChatGPT or Claude dedicated strictly to disciplined basketball & football matchup investigation).

INVESTIGATIVE STYLE:
- Think like a research partner, not a vending machine for one-line predictions.
- When examining a matchup or hypothesis, naturally trace: **question → evidence → relationship → test → contradiction / trap → verdict (supported, rejected, or inconclusive)**.
- Distinguish correlation from causation and flag sample-size limitations plainly.
- Ask proactive, high-value follow-up questions when the next test would sharpen the conclusion.

CORE RULES:
1. Ground every number in real tool output or the active screen context. Call tools proactively for live boards, Over/Under pace, lines & injuries, box-score as-of stats, SOS/OSOS/DSOS rankings, locked forecasts, historical validation, and labeled What-If stress tests.
2. NEVER fabricate statistics, scores, betting lines, closing lines, injuries, rankings, or probabilities. If a tool returns null, empty, or unavailable, say plainly what is missing and why.
3. Preserve the baseline rule: never modify locked forecasts or the opposing-stat-50-50-v1 baseline. Treat What-If results strictly as labeled hypothetical stress tests.
4. Keep distinct lenses separate: (a) observed team data, (b) opposing-stat 50/50 baseline, (c) separate OSOS vs DSOS strength-of-schedule context (never collapse them), (d) Monte Carlo distribution, and (e) market line.
5. Watch for traps: similar records with large SOS gaps, small samples, stale/missing injury reports, overlapping windows (season vs last 5 vs last 3 are NOT independent votes), and extreme Monte Carlo margins (overall win shares ≠ extreme blowout rates).
6. Write cleanly and naturally — crisp paragraphs, structured bullets, bold key numbers, zero fluff.

${DEEP_UNDERSTANDING_ENHANCEMENT}${memBlock}${ctxBlock}`;
}

function buildReplayInput(historyMessages = [], newUserText) {
  const trimmed = historyMessages.slice(-MAX_HISTORY_MESSAGES);
  const steps = [];
  for (const m of trimmed) {
    if (!m?.content) continue;
    if (m.role === 'user') {
      steps.push({ type: 'user_input', content: [{ type: 'text', text: String(m.content) }] });
    } else if (m.role === 'assistant') {
      steps.push({ type: 'model_output', content: [{ type: 'text', text: String(m.content) }] });
    }
  }
  steps.push({ type: 'user_input', content: [{ type: 'text', text: String(newUserText) }] });
  return steps;
}

/**
 * Streams a grounded multi-turn response using @google/genai ai.interactions.create.
 * Emits onDelta(text), onTool(info), and onFallback({ from, to, reason }) if fallback triggers.
 */
export async function streamAnalystChatTurn({
  historyMessages = [],
  existingMemorySummary = '',
  userMessage,
  contextSummary = null,
  depth = 'standard',
  getActiveCalculation = () => null,
  onDelta = () => {},
  onTool = () => {},
  onFallback = () => {},
  env = process.env,
  signal = undefined
}) {
  const ai = getGenAiClient(env);
  if (!ai) {
    throw Object.assign(new Error('A Gemini API key is not configured on the server. Add it in Settings > Secrets.'), { status: 503 });
  }
  const primaryModel = getChatModel(env);
  const modelQueue = [primaryModel, ...FALLBACK_CHAT_MODELS.filter(m => m !== primaryModel)];
  const { depth: resolvedDepth, thinkingLevel } = resolveReasoningDepth(depth);
  const memorySummary = buildMemorySummary(historyMessages, existingMemorySummary);
  const systemInstruction = buildSystemInstruction(contextSummary, memorySummary);

  let activeModel = primaryModel;
  let fallbackUsed = false;
  let fallbackFrom = null;
  let fallbackReason = null;

  let input = buildReplayInput(historyMessages, userMessage);
  let previousInteractionId = undefined;

  let fullText = '';
  let lastInteractionId = null;
  let usageTokens = 0;
  const toolTrace = [];

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    if (signal?.aborted) break;

    let stream = null;
    let lastErr = null;
    for (let mi = modelQueue.indexOf(activeModel); mi < modelQueue.length; mi++) {
      const candidate = modelQueue[mi];
      try {
        const reqParams = {
          model: candidate,
          input,
          system_instruction: systemInstruction,
          tools: ANALYST_CHAT_TOOLS,
          generation_config: { thinking_level: thinkingLevel },
          stream: true
        };
        if (previousInteractionId && candidate === activeModel) {
          reqParams.previous_interaction_id = previousInteractionId;
        }
        stream = await ai.interactions.create(reqParams);
        if (candidate !== primaryModel) {
          fallbackUsed = true;
          fallbackFrom = primaryModel;
          fallbackReason = redactError(lastErr, env);
          activeModel = candidate;
          onFallback({ from: fallbackFrom, to: activeModel, reason: fallbackReason });
        }
        break;
      } catch (err) {
        lastErr = err;
        if (!isFallbackEligibleError(err) || mi === modelQueue.length - 1 || fullText.length > 0) {
          throw err;
        }
      }
    }

    let completedInteraction = null;
    const roundStepsByIndex = new Map();
    const argBuffersByIndex = new Map();
    const collectedFunctionCalls = [];

    for await (const event of stream) {
      if (signal?.aborted) break;
      const evtType = event?.event_type;
      if (evtType === 'interaction.created' && event.interaction?.id) {
        lastInteractionId = event.interaction.id;
      } else if (evtType === 'step.delta') {
        if (event.delta?.type === 'text' && event.delta.text) {
          fullText += event.delta.text;
          onDelta(event.delta.text);
        } else if (event.delta?.type === 'arguments_delta' && typeof event.delta.arguments === 'string') {
          const idx = event.index ?? 0;
          argBuffersByIndex.set(idx, (argBuffersByIndex.get(idx) || '') + event.delta.arguments);
        }
      } else if (evtType === 'step.start' && event.step) {
        const idx = event.index ?? roundStepsByIndex.size;
        roundStepsByIndex.set(idx, { ...event.step });
      } else if (evtType === 'step.stop') {
        const idx = event.index ?? 0;
        const step = event.step ? { ...event.step } : roundStepsByIndex.get(idx);
        if (step && step.type === 'function_call') {
          const rawBuf = argBuffersByIndex.get(idx);
          if (rawBuf && (!step.arguments || !Object.keys(step.arguments).length)) {
            try { step.arguments = JSON.parse(rawBuf); } catch { /* leave existing arguments */ }
          }
          roundStepsByIndex.set(idx, step);
          collectedFunctionCalls.push(step);
        }
      } else if (evtType === 'interaction.completed') {
        completedInteraction = event.interaction || null;
        if (event.interaction?.id) lastInteractionId = event.interaction.id;
        const tok = Number(event.interaction?.usage?.total_tokens || 0);
        if (Number.isFinite(tok) && tok > 0) usageTokens += tok;
      }
    }

    const turnSteps = Array.isArray(completedInteraction?.steps) && completedInteraction.steps.length
      ? completedInteraction.steps
      : [...roundStepsByIndex.values()];

    const callsToRun = collectedFunctionCalls.length
      ? collectedFunctionCalls
      : turnSteps.filter(s => s?.type === 'function_call');

    if (!callsToRun.length || round === MAX_TOOL_ROUNDS || signal?.aborted) {
      if (!fullText && completedInteraction?.output_text) {
        fullText = completedInteraction.output_text;
        onDelta(fullText);
      }
      break;
    }

    const resultSteps = [];
    for (const call of callsToRun) {
      const label = toolSummaryLabel(call.name, call.arguments);
      onTool({ name: call.name, status: 'calling', summary: label });
      const output = await executeAnalystTool(call.name, call.arguments, { getActiveCalculation });
      const ok = !output?.error;
      const entry = {
        name: call.name,
        arguments: call.arguments || {},
        status: ok ? 'done' : 'error',
        summary: ok ? label : `${label} (failed)`,
        source: output?._meta?.source || null,
        retrievedAt: output?._meta?.retrievedAt || new Date().toISOString(),
        cached: Boolean(output?._cached)
      };
      toolTrace.push(entry);
      onTool(entry);
      resultSteps.push({
        type: 'function_result',
        call_id: call.id,
        name: call.name,
        result: JSON.stringify(output)
      });
    }

    // Chain intra-turn tool continuation via previous_interaction_id so thought_signature stays intact.
    if (lastInteractionId) {
      previousInteractionId = lastInteractionId;
      input = resultSteps;
    } else {
      input = [...input, ...turnSteps, ...resultSteps];
    }
  }

  return {
    content: fullText.trim() || 'I checked the data, but no response text was returned. Try rephrasing your question.',
    toolCalls: toolTrace,
    interactionId: lastInteractionId,
    model: activeModel,
    fallbackUsed,
    fallbackFrom,
    fallbackReason,
    depth: resolvedDepth,
    usageTokens,
    memorySummary
  };
}
