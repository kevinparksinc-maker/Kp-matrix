import { liveIntelligence, parseClockSeconds } from '../gameday/calculations.js';
import { normalizePowerIndexTeam, quickSosMismatch, summarizeOsosDsos } from '../sos.js';

const ESPN_ORIGIN = 'https://site.api.espn.com';
const FEEDS = Object.freeze({
  basketball: {
    league: 'NCAA Basketball · D-I Men',
    path: '/apis/site/v2/sports/basketball/mens-college-basketball',
    query: 'groups=50&limit=300'
  },
  football: {
    league: 'NCAA Football · FBS',
    path: '/apis/site/v2/sports/football/college-football',
    query: 'groups=80&limit=200'
  },
  nfl: {
    league: 'NFL',
    path: '/apis/site/v2/sports/football/nfl',
    query: 'limit=100'
  },
  nba: {
    league: 'NBA',
    path: '/apis/site/v2/sports/basketball/nba',
    query: 'limit=100'
  },
  nhl: {
    league: 'NHL',
    path: '/apis/site/v2/sports/hockey/nhl',
    query: 'limit=100'
  }
});

const CACHE_MS = 30 * 1000;
const DETAIL_CACHE_MS = 30 * 1000;
const cache = new Map();
const inFlight = new Map();

const toNumber = value => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export function publicFeedStatus() {
  return {
    provider: 'ESPN Public Scoreboard',
    keyRequired: false,
    available: true,
    mode: 'public-live-feed',
    leagues: Object.fromEntries(Object.entries(FEEDS).map(([sport, feed]) => [sport, feed.league])),
    refreshSeconds: 30,
    notice: 'Free public scoreboard feed (no API key required). Availability, latency, and coverage depend on the public endpoint.'
  };
}

function validDateOnly(isoDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || ''))) return false;
  const [year, month, day] = String(isoDate).split('-').map(Number);
  const checked = new Date(Date.UTC(year, month - 1, day));
  return checked.getUTCFullYear() === year && checked.getUTCMonth() === month - 1 && checked.getUTCDate() === day;
}

function compactDate(isoDate) {
  if (!validDateOnly(isoDate)) throw Object.assign(new Error('Date must be a valid YYYY-MM-DD calendar date.'), { status: 400 });
  return isoDate.replaceAll('-', '');
}

async function fetchJson(urlString, { cacheKey, cacheMs = CACHE_MS, timeoutMs = 10000, retries = 1 } = {}) {
  const url = new URL(urlString);
  if (url.origin !== ESPN_ORIGIN || !Object.values(FEEDS).some(feed => url.pathname.startsWith(feed.path + '/'))) {
    throw Object.assign(new Error('URL is outside the allowed public scoreboard origin.'), { status: 400 });
  }
  if (cacheKey && cache.has(cacheKey) && Date.now() - cache.get(cacheKey).cachedAt < cacheMs) {
    return { ...cache.get(cacheKey).value, cached: true };
  }
  if (cacheKey && inFlight.has(cacheKey)) {
    return { ...(await inFlight.get(cacheKey)), cached: true };
  }
  const request = (async () => {
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const response = await fetch(url, {
          headers: { Accept: 'application/json', 'User-Agent': 'RawNumbers/0.7' },
          signal: AbortSignal.timeout(timeoutMs)
        });
        if ((response.status === 429 || response.status >= 500) && attempt < retries) {
          await new Promise(resolve => setTimeout(resolve, 250 * 2 ** attempt));
          continue;
        }
        if (!response.ok) {
          throw Object.assign(new Error(`Public scoreboard returned HTTP ${response.status}.`), { status: response.status === 404 ? 404 : 502 });
        }
        const payload = await response.json();
        const value = { payload, retrievedAt: new Date().toISOString(), provider: 'ESPN Public Scoreboard', cached: false };
        if (cacheKey) cache.set(cacheKey, { cachedAt: Date.now(), value });
        return value;
      } catch (error) {
        lastError = error;
        if (attempt < retries && (error.name === 'TimeoutError' || error.cause)) {
          await new Promise(resolve => setTimeout(resolve, 250 * 2 ** attempt));
          continue;
        }
        throw error;
      }
    }
    throw lastError;
  })();
  if (cacheKey) inFlight.set(cacheKey, request);
  try { return await request; }
  finally { if (cacheKey && inFlight.get(cacheKey) === request) inFlight.delete(cacheKey); }
}

function safeHttpsUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function normalizeTeam(competitor, status) {
  const team = competitor?.team || {};
  const rawScore = competitor?.score;
  const showScore = status !== 'upcoming' && rawScore !== undefined && rawScore !== null && rawScore !== '';
  const score = showScore ? toNumber(rawScore) : null;
  const record = Array.isArray(competitor?.records) ? competitor.records.find(r => r.type === 'total' || r.name === 'overall')?.summary || null : null;
  const rank = toNumber(competitor?.curatedRank?.current);
  return {
    id: team.id === null || team.id === undefined ? null : String(team.id),
    name: team.displayName || team.shortDisplayName || team.name || null,
    abbreviation: team.abbreviation || null,
    score,
    logo: safeHttpsUrl(team.logo || team.logos?.[0]?.href),
    record,
    rank: rank !== null && rank >= 1 && rank <= 25 ? rank : null
  };
}

function normalizeStatus(statusObj) {
  const type = statusObj?.type || {};
  const state = String(type.state || '').toLowerCase();
  const description = String(type.shortDetail || type.detail || type.description || '').trim();
  const lowered = description.toLowerCase();
  if (/postponed|canceled|cancelled|suspended/.test(lowered)) return { status: 'unavailable', statusText: description || 'Unavailable', statusDetail: type.detail || description || null };
  if (state === 'in') return { status: 'live', statusText: description || 'Live', statusDetail: type.detail || description || null };
  if (state === 'post' || type.completed === true) return { status: 'final', statusText: description || 'Final', statusDetail: type.detail || description || null };
  if (state === 'pre') return { status: 'upcoming', statusText: description || 'Scheduled', statusDetail: type.detail || description || null };
  return { status: 'unknown', statusText: description || 'Status unavailable', statusDetail: type.detail || null };
}

function normalizeLinescores(competitors) {
  const home = competitors.find(c => c.homeAway === 'home');
  const away = competitors.find(c => c.homeAway === 'away');
  const max = Math.max(home?.linescores?.length || 0, away?.linescores?.length || 0);
  if (!max) return null;
  const rows = Array.from({ length: max }, (_, index) => {
    const awayEntry = away?.linescores?.[index];
    const homeEntry = home?.linescores?.[index];
    return {
      period: index + 1,
      away: toNumber(awayEntry?.value ?? awayEntry?.displayValue),
      home: toNumber(homeEntry?.value ?? homeEntry?.displayValue)
    };
  });
  return rows.some(row => row.away !== null || row.home !== null) ? rows : null;
}

function extractOdds(competition) {
  const raw = Array.isArray(competition?.odds) ? competition.odds.find(o => o && (o.overUnder != null || o.details)) : null;
  if (!raw) return null;
  const overUnder = toNumber(raw.overUnder);
  return {
    overUnder: overUnder !== null && overUnder > 0 ? overUnder : null,
    details: raw.details || null,
    provider: raw.provider?.name || 'Public sportsbook feed'
  };
}

export function attachLiveMetrics(game, pregame = null, snapshots = [], sportsbookLine = null) {
  const effectiveLine = sportsbookLine ?? game?.odds?.overUnder ?? null;
  const intel = liveIntelligence({ game, pregame, snapshots, sportsbookLine: effectiveLine });
  const elapsed = intel.elapsedRegulationMinutes;
  const homePace = intel.actual.home !== null && elapsed !== null && elapsed > 0 && intel.projectionType !== 'regulation_pace_projection_unavailable_during_overtime'
    ? intel.actual.home / elapsed
    : null;
  const awayPace = intel.actual.away !== null && elapsed !== null && elapsed > 0 && intel.projectionType !== 'regulation_pace_projection_unavailable_during_overtime'
    ? intel.actual.away / elapsed
    : null;
  return {
    ...game,
    liveMetrics: {
      elapsedRegulationMinutes: elapsed,
      remainingRegulationMinutes: intel.remainingRegulationMinutes,
      actualScoringPace: intel.actualScoringPace,
      homePace,
      awayPace,
      projectedFinal: intel.projectedFinal,
      requiredRemainingPace: intel.requiredRemainingPace,
      sportsbookLine: intel.sportsbookLine,
      pointsRemainingToLine: intel.pointsRemainingToLine,
      requiredRemainingPaceForLine: intel.requiredRemainingPaceForLine,
      projectionDiffFromLine: intel.projectionDiffFromLine,
      projectionType: intel.projectionType,
      notes: intel.notes
    }
  };
}

export function normalizeEspnEvent(sport, event, retrievedAt = new Date().toISOString()) {
  if (!Object.hasOwn(FEEDS, sport) || !event || typeof event !== 'object') {
    throw new Error('Unsupported public scoreboard event.');
  }
  const competition = event.competitions?.[0] || {};
  const competitors = Array.isArray(competition.competitors) ? competition.competitors : [];
  const homeComp = competitors.find(c => c.homeAway === 'home') || competitors[0];
  const awayComp = competitors.find(c => c.homeAway === 'away') || competitors[1];
  const id = event.id ?? competition.id;
  if (id === null || id === undefined || id === '') throw new Error('Event is missing its ID.');

  const statusObj = event.status || competition.status || {};
  const { status, statusText, statusDetail } = normalizeStatus(statusObj);
  const period = toNumber(statusObj.period);
  const clockText = typeof statusObj.displayClock === 'string' && statusObj.displayClock.trim()
    ? statusObj.displayClock.trim()
    : null;
  const numericClock = toNumber(statusObj.clock);
  const clockSeconds = numericClock !== null
    ? Math.max(0, numericClock)
    : parseClockSeconds(clockText);
  const startRaw = event.date || competition.date;
  const startsAt = startRaw && Number.isFinite(Date.parse(startRaw)) ? new Date(startRaw).toISOString() : null;
  const broadcast = Array.isArray(competition.broadcasts)
    ? competition.broadcasts.flatMap(b => Array.isArray(b.names) ? b.names : []).filter(Boolean).join(', ') || null
    : null;
  const odds = extractOdds(competition);

  const base = {
    provider: 'ESPN Public Scoreboard',
    sport,
    league: FEEDS[sport].league,
    id: String(id),
    startsAt,
    status,
    statusText,
    statusDetail,
    period: period !== null && period >= 1 ? period : null,
    clock: clockText,
    clockSeconds,
    homeTeam: normalizeTeam(homeComp, status),
    awayTeam: normalizeTeam(awayComp, status),
    venue: competition.venue?.fullName || null,
    broadcast,
    odds,
    scoreByPeriod: normalizeLinescores(competitors),
    rawStatus: statusObj.type?.name || statusText,
    retrievedAt
  };
  return attachLiveMetrics(base);
}

function summarizeBoxScore(summary) {
  const teams = summary?.boxscore?.teams;
  if (!Array.isArray(teams) || !teams.length) return null;
  return teams.map(entry => ({
    team: entry.team?.displayName || entry.team?.name || 'Team',
    abbreviation: entry.team?.abbreviation || null,
    homeAway: entry.homeAway || null,
    stats: (Array.isArray(entry.statistics) ? entry.statistics : []).slice(0, 20).map(stat => ({
      label: stat.label || stat.name || 'Stat',
      value: stat.displayValue ?? stat.value ?? '—'
    }))
  }));
}

function summarizePlays(summary) {
  const plays = summary?.plays;
  if (!Array.isArray(plays) || !plays.length) return null;
  return plays.slice(-30).reverse().map(play => ({
    id: play.id || null,
    period: play.period?.displayValue || play.period?.number || null,
    clock: play.clock?.displayValue || null,
    text: play.text || play.shortText || null,
    awayScore: toNumber(play.awayScore),
    homeScore: toNumber(play.homeScore),
    scoringPlay: Boolean(play.scoringPlay)
  }));
}

function groupGames(games) {
  const byStartAsc = (a, b) => Date.parse(a.startsAt || 0) - Date.parse(b.startsAt || 0);
  const byStartDesc = (a, b) => Date.parse(b.startsAt || 0) - Date.parse(a.startsAt || 0);
  return {
    live: games.filter(g => g.status === 'live').sort(byStartAsc),
    upcoming: games.filter(g => g.status === 'upcoming').sort(byStartAsc),
    final: games.filter(g => g.status === 'final').sort(byStartDesc),
    other: games.filter(g => !['live', 'upcoming', 'final'].includes(g.status)).sort(byStartAsc)
  };
}

export async function getPublicLiveScoreboard(sport, isoDate) {
  const feed = FEEDS[sport];
  if (!feed) throw Object.assign(new Error('Choose NCAA men’s basketball, NCAA FBS football, NFL, NBA, or NHL.'), { status: 400 });
  const dateParam = compactDate(isoDate);
  const url = `${ESPN_ORIGIN}${feed.path}/scoreboard?dates=${dateParam}&${feed.query}`;
  const [result, powerIndex] = await Promise.all([
    fetchJson(url, { cacheKey: `espn-board:${sport}:${isoDate}`, cacheMs: CACHE_MS }),
    getPublicPowerIndex(sport)
  ]);
  const events = Array.isArray(result.payload?.events) ? result.payload.events : [];
  const games = [];
  for (const event of events) {
    try {
      const normalized = attachGameSos({ ...normalizeEspnEvent(sport, event, result.retrievedAt), requestedDate: isoDate }, powerIndex);
      games.push(normalized);
    } catch {
      // Skip malformed event records rather than failing the whole board.
    }
  }
  return {
    available: true,
    liveAuthorized: false,
    publicLive: true,
    stale: false,
    source: 'ESPN Public Scoreboard',
    sosSource: powerIndex?.source || null,
    sport,
    league: feed.league,
    date: isoDate,
    retrievedAt: result.retrievedAt,
    cached: result.cached,
    refreshSeconds: 30,
    groups: groupGames(games),
    notice: 'Live scores provided via the free public ESPN scoreboard feed (no API key required).'
  };
}

function safeTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return 'America/New_York';
  try {
    Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return tz;
  } catch {
    return 'America/New_York';
  }
}

function localDateInZone(isoTimestamp, timeZone = 'America/New_York') {
  const ms = Date.parse(isoTimestamp || '');
  if (!Number.isFinite(ms)) return null;
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: safeTimeZone(timeZone),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

export async function getPublicFeaturedScoreboard(sport, { timeZone = 'America/New_York' } = {}) {
  const feed = FEEDS[sport];
  if (!feed) throw Object.assign(new Error('Choose NCAA men’s basketball, NCAA FBS football, NFL, NBA, or NHL.'), { status: 400 });
  const url = `${ESPN_ORIGIN}${feed.path}/scoreboard?${feed.query}`;
  const [result, powerIndex] = await Promise.all([
    fetchJson(url, { cacheKey: `espn-featured:${sport}`, cacheMs: 60 * 1000 }),
    getPublicPowerIndex(sport)
  ]);
  const events = Array.isArray(result.payload?.events) ? result.payload.events : [];
  const games = [];
  const dateSet = new Set();
  const tz = safeTimeZone(timeZone);
  for (const event of events) {
    try {
      const normalized = attachGameSos(normalizeEspnEvent(sport, event, result.retrievedAt), powerIndex);
      const localDay = localDateInZone(normalized.startsAt, tz);
      if (localDay) dateSet.add(localDay);
      games.push(normalized);
    } catch {
      // Skip malformed event records rather than failing the whole board.
    }
  }
  const featuredDates = [...dateSet].sort();
  return {
    available: true,
    liveAuthorized: false,
    publicLive: true,
    mode: 'featured',
    stale: false,
    source: 'ESPN Public Scoreboard',
    sosSource: powerIndex?.source || null,
    sport,
    league: feed.league,
    date: featuredDates[0] || null,
    featuredDates,
    retrievedAt: result.retrievedAt,
    cached: result.cached,
    refreshSeconds: 60,
    groups: groupGames(games),
    notice: 'Showing ESPN’s current featured slate (e.g., bowl season or next active game window).'
  };
}

export async function getPublicLiveCounts(isoDate, { timeZone = 'America/New_York' } = {}) {
  const dateParam = compactDate(isoDate);
  const tz = safeTimeZone(timeZone);
  const sportsKeys = Object.keys(FEEDS);

  const entries = await Promise.all(sportsKeys.map(async sport => {
    const feed = FEEDS[sport];
    try {
      const url = `${ESPN_ORIGIN}${feed.path}/scoreboard?dates=${dateParam}&${feed.query}`;
      const result = await fetchJson(url, { cacheKey: `espn-board:${sport}:${isoDate}`, cacheMs: CACHE_MS });
      const events = Array.isArray(result.payload?.events) ? result.payload.events : [];
      let live = 0;
      let upcoming = 0;
      let final = 0;
      for (const ev of events) {
        const st = normalizeStatus(ev?.status || ev?.competitions?.[0]?.status || {}).status;
        if (st === 'live') live++;
        else if (st === 'upcoming') upcoming++;
        else if (st === 'final') final++;
      }
      const total = live + upcoming + final;
      let featuredCount = null;
      let featuredNextDate = null;
      let featuredNextCount = 0;

      // When a sport has 0 games on the requested date, inspect ESPN's default featured scoreboard once
      // so the UI can jump straight to the next real game date with zero guessing.
      if (total === 0) {
        try {
          const featUrl = `${ESPN_ORIGIN}${feed.path}/scoreboard?${feed.query}`;
          const featRes = await fetchJson(featUrl, { cacheKey: `espn-featured:${sport}`, cacheMs: 120 * 1000 });
          const featEvents = Array.isArray(featRes.payload?.events) ? featRes.payload.events : [];
          featuredCount = featEvents.length;
          const byDate = new Map();
          for (const ev of featEvents) {
            const d = localDateInZone(ev?.date || ev?.competitions?.[0]?.date, tz);
            if (!d) continue;
            byDate.set(d, (byDate.get(d) || 0) + 1);
          }
          const sortedDates = [...byDate.keys()].sort();
          featuredNextDate = sortedDates.find(d => d > isoDate) || sortedDates.find(d => d >= isoDate) || sortedDates[0] || null;
          if (featuredNextDate) featuredNextCount = byDate.get(featuredNextDate) || 0;
        } catch {
          // Non-fatal: next-date hint stays null if upstream default feed fails.
        }
      }

      return [sport, {
        sport,
        league: feed.league,
        available: true,
        live,
        upcoming,
        final,
        total,
        featuredCount,
        featuredNextDate,
        featuredNextCount,
        error: null
      }];
    } catch (err) {
      return [sport, {
        sport,
        league: feed.league,
        available: false,
        live: 0,
        upcoming: 0,
        final: 0,
        total: 0,
        featuredCount: null,
        featuredNextDate: null,
        featuredNextCount: 0,
        error: err.message || 'Scoreboard unavailable'
      }];
    }
  }));

  const sports = Object.fromEntries(entries);
  const values = Object.values(sports);
  const totals = {
    live: values.reduce((s, v) => s + v.live, 0),
    upcoming: values.reduce((s, v) => s + v.upcoming, 0),
    final: values.reduce((s, v) => s + v.final, 0),
    all: values.reduce((s, v) => s + v.total, 0)
  };
  const liveSports = values.filter(v => v.live > 0).sort((a, b) => b.live - a.live || b.total - a.total).map(v => v.sport);
  const activeSports = values.filter(v => v.total > 0).sort((a, b) => b.live - a.live || b.upcoming - a.upcoming || b.total - a.total).map(v => v.sport);

  return {
    available: true,
    source: 'ESPN Public Scoreboard',
    date: isoDate,
    timeZone: tz,
    retrievedAt: new Date().toISOString(),
    totals,
    sports,
    liveSports,
    activeSports
  };
}

export async function getPublicLiveDetail(sport, gameId, { pregame = null, snapshots = [], sportsbookLine = null } = {}) {
  const feed = FEEDS[sport];
  if (!feed) throw Object.assign(new Error('Unsupported sport.'), { status: 400 });
  if (typeof gameId !== 'string' || !/^\d+$/.test(gameId)) {
    throw Object.assign(new Error('Game ID must be numeric.'), { status: 400 });
  }
  const url = `${ESPN_ORIGIN}${feed.path}/summary?event=${encodeURIComponent(gameId)}`;
  const [result, powerIndex] = await Promise.all([
    fetchJson(url, { cacheKey: `espn-detail:${sport}:${gameId}`, cacheMs: DETAIL_CACHE_MS }),
    getPublicPowerIndex(sport)
  ]);
  const summary = result.payload || {};
  const headerCompetition = summary.header?.competitions?.[0];
  let game = null;
  if (headerCompetition) {
    game = normalizeEspnEvent(sport, { id: gameId, date: headerCompetition.date, status: headerCompetition.status, competitions: [headerCompetition] }, result.retrievedAt);
  } else {
    game = {
      provider: 'ESPN Public Scoreboard',
      sport,
      league: feed.league,
      id: gameId,
      status: 'unknown',
      statusText: 'Status unavailable',
      homeTeam: { name: 'Home', score: null },
      awayTeam: { name: 'Away', score: null },
      retrievedAt: result.retrievedAt
    };
  }
  const pickcenterOdds = Array.isArray(summary.pickcenter) ? summary.pickcenter.find(p => p && p.overUnder != null) : null;
  if (!game.odds?.overUnder && pickcenterOdds) {
    const ou = toNumber(pickcenterOdds.overUnder);
    if (ou !== null && ou > 0) {
      game.odds = {
        overUnder: ou,
        details: pickcenterOdds.details || game.odds?.details || null,
        provider: pickcenterOdds.provider?.name || 'ESPN pickcenter'
      };
    }
  }
  const effectiveLine = sportsbookLine ?? game.odds?.overUnder ?? null;
  game = attachGameSos(attachLiveMetrics(game, pregame, snapshots, effectiveLine), powerIndex);
  const boxScore = summarizeBoxScore(summary);
  const playByPlay = summarizePlays(summary);
  const intelligence = liveIntelligence({ game, pregame, snapshots, sportsbookLine: effectiveLine });
  return {
    available: true,
    publicLive: true,
    provider: 'ESPN Public Scoreboard',
    sosSource: powerIndex?.source || null,
    sport,
    gameId,
    game,
    pregamePrediction: pregame,
    boxScore,
    boxScoreUnavailable: boxScore ? null : 'No box score returned for this game yet.',
    playByPlay,
    playByPlayUnavailable: playByPlay ? null : 'No play-by-play returned for this game yet.',
    retrievedAt: result.retrievedAt,
    intelligence,
    snapshots,
    progression: snapshots
  };
}

// =========================================================================
// Public college team directory, rankings, and exact game box-score loaders
// Used automatically by Pregame Analysis when CFBD_API_KEY is not configured.
// =========================================================================

const DIRECTORY_CACHE_MS = 60 * 60 * 1000;
const BOXSCORE_CACHE_MS = 15 * 60 * 1000;

function normalizedTeamKey(value) {
  return String(value || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
}

function parseMadeAttempted(value) {
  if (typeof value !== 'string') return { made: null, attempted: null, pct: null };
  const match = value.trim().match(/^(\d+)\s*[-/]\s*(\d+)$/);
  if (!match) return { made: null, attempted: null, pct: null };
  const made = Number(match[1]);
  const attempted = Number(match[2]);
  if (!Number.isFinite(made) || !Number.isFinite(attempted)) return { made: null, attempted: null, pct: null };
  return { made, attempted, pct: attempted > 0 ? Math.round((made / attempted) * 1000) / 10 : null };
}

function statMapFromArray(stats = []) {
  const map = new Map();
  for (const s of Array.isArray(stats) ? stats : []) {
    if (s?.name) map.set(String(s.name), s.displayValue ?? s.value ?? null);
  }
  return map;
}

export function normalizeEspnBasketballStats(statsArray = [], oppStatsArray = []) {
  const map = statMapFromArray(statsArray);
  const oppMap = statMapFromArray(oppStatsArray);
  const fg = parseMadeAttempted(map.get('fieldGoalsMade-fieldGoalsAttempted'));
  const tp = parseMadeAttempted(map.get('threePointFieldGoalsMade-threePointFieldGoalsAttempted'));
  const ft = parseMadeAttempted(map.get('freeThrowsMade-freeThrowsAttempted'));

  const twoMade = fg.made !== null && tp.made !== null && fg.made >= tp.made ? fg.made - tp.made : null;
  const twoAttempted = fg.attempted !== null && tp.attempted !== null && fg.attempted >= tp.attempted ? fg.attempted - tp.attempted : null;
  const twoPct = twoMade !== null && twoAttempted !== null && twoAttempted > 0
    ? Math.round((twoMade / twoAttempted) * 1000) / 10
    : null;

  const orb = toNumber(map.get('offensiveRebounds'));
  const drb = toNumber(map.get('defensiveRebounds'));
  const oppDrb = toNumber(oppMap.get('defensiveRebounds'));
  const totalRebounds = toNumber(map.get('totalRebounds')) ?? (orb !== null && drb !== null ? orb + drb : null);
  const turnovers = toNumber(map.get('totalTurnovers') ?? map.get('turnovers'));
  const assists = toNumber(map.get('assists'));
  const steals = toNumber(map.get('steals'));
  const blocks = toNumber(map.get('blocks'));
  const fouls = toNumber(map.get('fouls'));
  const pointsOffTurnovers = toNumber(map.get('turnoverPoints'));
  const fastBreakPoints = toNumber(map.get('fastBreakPoints'));
  const pointsInPaint = toNumber(map.get('pointsInPaint'));

  // Standard Dean Oliver possession estimate from exact box-score counts (never inferred if missing).
  const possessions = fg.attempted !== null && orb !== null && turnovers !== null && ft.attempted !== null
    ? Math.round((fg.attempted - orb + turnovers + 0.475 * ft.attempted) * 100) / 100
    : null;

  const efgPct = fg.made !== null && tp.made !== null && fg.attempted !== null && fg.attempted > 0
    ? Math.round(((fg.made + 0.5 * tp.made) / fg.attempted) * 1000) / 10
    : null;
  const orbPct = orb !== null && oppDrb !== null && orb + oppDrb > 0
    ? Math.round((orb / (orb + oppDrb)) * 1000) / 10
    : null;
  const turnoverRatio = turnovers !== null && possessions !== null && possessions > 0
    ? Math.round((turnovers / possessions) * 1000) / 10
    : null;

  return {
    fieldGoals: fg,
    twoPointFieldGoals: { made: twoMade, attempted: twoAttempted, pct: twoPct },
    threePointFieldGoals: tp,
    freeThrows: ft,
    rebounds: { offensive: orb, defensive: drb, total: totalRebounds },
    assists,
    steals,
    blocks,
    turnovers: { total: turnovers },
    fouls: { total: fouls },
    pointsOffTurnovers,
    fastBreakPoints,
    pointsInPaint,
    possessions,
    fourFactors: {
      effectiveFieldGoalPct: efgPct,
      offensiveReboundPct: orbPct,
      turnoverRatio
    }
  };
}

export function normalizeEspnFootballStats(statsArray = []) {
  const map = statMapFromArray(statsArray);
  const pick = key => map.has(key) ? map.get(key) : null;
  return {
    netpassingyards: toNumber(pick('netPassingYards')),
    rushingyards: toNumber(pick('rushingYards')),
    totalyards: toNumber(pick('totalYards')),
    thirddowneff: pick('thirdDownEff'),
    fourthdowneff: pick('fourthDownEff'),
    turnovers: toNumber(pick('turnovers')),
    sacks: toNumber(pick('sacks')),
    interceptions: toNumber(pick('interceptions')),
    passingtouchdowns: toNumber(pick('passingTouchdowns')),
    rushingtouchdowns: toNumber(pick('rushingTouchdowns')),
    firstdowns: toNumber(pick('firstDowns')),
    fumbleslost: toNumber(pick('fumblesLost'))
  };
}

export async function getPublicCollegeTeams(sport) {
  if (!['basketball', 'football'].includes(sport)) {
    throw Object.assign(new Error('Choose NCAA FBS football or NCAA Division I men’s basketball.'), { status: 400 });
  }
  const feed = FEEDS[sport];
  const now = new Date();
  const season = sport === 'basketball'
    ? (now.getUTCMonth() >= 6 ? now.getUTCFullYear() + 1 : now.getUTCFullYear())
    : now.getUTCFullYear();
  const query = sport === 'basketball' ? 'limit=500' : 'groups=80&limit=1000';
  const url = `${ESPN_ORIGIN}${feed.path}/teams?${query}`;
  const result = await fetchJson(url, { cacheKey: `espn-teams:${sport}:${season}`, cacheMs: DIRECTORY_CACHE_MS });
  const rawTeams = result.payload?.sports?.[0]?.leagues?.[0]?.teams || [];
  const teams = rawTeams.map(entry => {
    const t = entry?.team || entry;
    return {
      id: String(t.id ?? ''),
      key: String(t.abbreviation ?? ''),
      name: String(t.displayName || t.shortDisplayName || t.name || ''),
      providerName: String(t.displayName || t.location || ''),
      conference: t.groups?.shortName || t.conference?.name || null,
      logo: safeHttpsUrl(t.logos?.[0]?.href || t.logo),
      active: true
    };
  }).filter(t => t.id && t.name).sort((a, b) => a.name.localeCompare(b.name));
  return {
    provider: 'ESPN Public Data',
    league: feed.league,
    season,
    retrievedAt: result.retrievedAt,
    cached: result.cached,
    teams
  };
}

const POWER_INDEX_FEEDS = Object.freeze({
  basketball: { url: 'https://site.web.api.espn.com/apis/fitt/v3/sports/basketball/mens-college-basketball/powerindex?limit=400', source: 'ESPN BPI / Resume Power Index' },
  football: { url: 'https://site.web.api.espn.com/apis/fitt/v3/sports/football/college-football/powerindex?limit=200', source: 'ESPN FPI / Resume Power Index' },
  nfl: { url: 'https://site.web.api.espn.com/apis/fitt/v3/sports/football/nfl/powerindex?limit=50', source: 'ESPN NFL FPI Power Index' },
  nba: { url: 'https://site.web.api.espn.com/apis/fitt/v3/sports/basketball/nba/powerindex?limit=50', source: 'ESPN NBA BPI Power Index' }
});

export async function getPublicPowerIndex(sport) {
  const cfg = POWER_INDEX_FEEDS[sport];
  if (!cfg) return null;
  const cacheKey = `espn-powerindex:${sport}`;
  if (cache.has(cacheKey) && Date.now() - cache.get(cacheKey).cachedAt < DIRECTORY_CACHE_MS) {
    return cache.get(cacheKey).value;
  }
  if (inFlight.has(cacheKey)) return inFlight.get(cacheKey);
  const req = (async () => {
    try {
      const response = await fetch(cfg.url, {
        headers: { Accept: 'application/json', 'User-Agent': 'RawNumbers/0.8' },
        signal: AbortSignal.timeout(9000)
      });
      if (!response.ok) return null;
      const payload = await response.json();
      const catsMeta = Array.isArray(payload?.categories) ? payload.categories : [];
      const rawTeams = Array.isArray(payload?.teams) ? payload.teams : [];
      const byId = new Map();
      const byName = new Map();
      const teams = [];
      for (const entry of rawTeams) {
        const parsed = normalizePowerIndexTeam(entry, catsMeta, sport, cfg.source);
        if (!parsed) continue;
        teams.push(parsed);
        if (parsed.id) byId.set(parsed.id, parsed);
        if (parsed.name) byName.set(normalizedTeamKey(parsed.name), parsed);
        const loc = entry?.team?.location;
        if (loc) {
          const locKey = normalizedTeamKey(loc);
          if (!byName.has(locKey)) byName.set(locKey, parsed);
        }
        if (entry?.team?.shortDisplayName) {
          const sKey = normalizedTeamKey(entry.team.shortDisplayName);
          if (!byName.has(sKey)) byName.set(sKey, parsed);
        }
      }
      const offRatings = teams.map(t => t.offenseRating).filter(v => typeof v === 'number' && Number.isFinite(v));
      const defRatings = teams.map(t => t.defenseRating).filter(v => typeof v === 'number' && Number.isFinite(v));
      const avg = arr => arr.length ? Math.round((arr.reduce((s, v) => s + v, 0) / arr.length) * 100) / 100 : null;
      const retrievedAt = new Date().toISOString();
      const leagueContext = {
        sport,
        season: payload?.currentSeason?.year || null,
        totalTeams: teams.length,
        ratingSystem: sport === 'football' || sport === 'nfl' ? 'FPI' : 'BPI',
        unitRatingLabel: sport === 'football' || sport === 'nfl' ? 'ESPN Efficiency' : 'ESPN BPI',
        offenseRatingMean: avg(offRatings),
        defenseRatingMean: avg(defRatings),
        offenseRankedCount: teams.filter(t => t.offenseRank !== null).length,
        defenseRankedCount: teams.filter(t => t.defenseRank !== null).length,
        lastUpdated: payload?.lastUpdated || null,
        retrievedAt
      };
      const value = {
        sport,
        source: cfg.source,
        season: payload?.currentSeason?.year || null,
        lastUpdated: payload?.lastUpdated || null,
        retrievedAt,
        count: teams.length,
        leagueContext,
        teams,
        byId,
        byName
      };
      cache.set(cacheKey, { cachedAt: Date.now(), value });
      return value;
    } catch {
      return null;
    }
  })();
  inFlight.set(cacheKey, req);
  try { return await req; }
  finally { if (inFlight.get(cacheKey) === req) inFlight.delete(cacheKey); }
}

export function lookupTeamSos(powerIndex, teamId, teamName) {
  if (!powerIndex) return null;
  if (teamId != null && powerIndex.byId?.has(String(teamId))) return powerIndex.byId.get(String(teamId));
  if (teamName) {
    const key = normalizedTeamKey(teamName);
    if (powerIndex.byName?.has(key)) return powerIndex.byName.get(key);
  }
  return null;
}

function attachGameSos(game, powerIndex) {
  if (!game || !powerIndex) return game;
  const homeSos = lookupTeamSos(powerIndex, game.homeTeam?.id, game.homeTeam?.name);
  const awaySos = lookupTeamSos(powerIndex, game.awayTeam?.id, game.awayTeam?.name);
  if (!homeSos && !awaySos) return game;
  const sosComparison = quickSosMismatch(homeSos, awaySos, game.sport, game.homeTeam?.name || 'Home', game.awayTeam?.name || 'Away');
  return {
    ...game,
    homeTeam: game.homeTeam ? { ...game.homeTeam, sos: homeSos || null } : game.homeTeam,
    awayTeam: game.awayTeam ? { ...game.awayTeam, sos: awaySos || null } : game.awayTeam,
    sosComparison
  };
}

export async function getPublicTeamRanks(sport) {
  if (!['basketball', 'football'].includes(sport)) return { source: null, retrievedAt: null, ranks: new Map() };
  const feed = FEEDS[sport];
  const url = `${ESPN_ORIGIN}${feed.path}/rankings`;
  try {
    const result = await fetchJson(url, { cacheKey: `espn-ranks:${sport}`, cacheMs: DIRECTORY_CACHE_MS });
    const poll = (result.payload?.rankings || []).find(r => /ap/i.test(r.name || '')) || result.payload?.rankings?.[0];
    const ranks = new Map();
    for (const item of poll?.ranks || []) {
      const rank = toNumber(item.current);
      const t = item.team || {};
      if (!Number.isInteger(rank) || rank < 1) continue;
      for (const candidate of [t.displayName, t.location, t.nickname, [t.location, t.name].filter(Boolean).join(' ')]) {
        if (candidate) ranks.set(normalizedTeamKey(candidate), rank);
      }
      if (t.id != null) ranks.set(`id:${String(t.id)}`, rank);
    }
    return {
      source: poll?.name ? `ESPN ${poll.name}` : 'ESPN Public Rankings',
      retrievedAt: result.retrievedAt,
      ranks
    };
  } catch {
    return { source: null, retrievedAt: null, ranks: new Map() };
  }
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await fn(items[index], index);
    }
  }
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () => worker());
  await Promise.all(workers);
  return results;
}

export async function getPublicCollegeTeamGames(sport, season, teamId, teamName) {
  if (!['basketball', 'football'].includes(sport)) {
    throw Object.assign(new Error('Choose NCAA FBS football or NCAA Division I men’s basketball.'), { status: 400 });
  }
  const requestedSeason = String(season || '');
  if (!/^\d{4}$/.test(requestedSeason) || !/^\d+$/.test(String(teamId || ''))) {
    throw Object.assign(new Error('Season or team ID is invalid. Send a four-digit season and numeric team ID.'), { status: 400 });
  }
  const feed = FEEDS[sport];
  const scheduleUrls = sport === 'football'
    ? [
        `${ESPN_ORIGIN}${feed.path}/teams/${teamId}/schedule?season=${requestedSeason}&seasontype=2`,
        `${ESPN_ORIGIN}${feed.path}/teams/${teamId}/schedule?season=${requestedSeason}&seasontype=3`
      ]
    : [`${ESPN_ORIGIN}${feed.path}/teams/${teamId}/schedule?season=${requestedSeason}`];

  const scheduleResults = await Promise.all(
    scheduleUrls.map((url, idx) =>
      fetchJson(url, { cacheKey: `espn-sched:${sport}:${requestedSeason}:${teamId}:${idx}`, cacheMs: BOXSCORE_CACHE_MS })
        .catch(() => ({ payload: { events: [] }, retrievedAt: new Date().toISOString() }))
    )
  );
  const retrievedAt = scheduleResults[0]?.retrievedAt || new Date().toISOString();
  const seenEvents = new Set();
  const completedEvents = [];
  for (const res of scheduleResults) {
    for (const ev of res.payload?.events || []) {
      const id = String(ev?.id || '');
      if (!id || seenEvents.has(id)) continue;
      const comp = ev.competitions?.[0];
      if (!comp?.status?.type?.completed) continue;
      seenEvents.add(id);
      completedEvents.push(ev);
    }
  }
  // Keep latest 18 completed games sorted newest first to stay fast & respectful of the public endpoint
  completedEvents.sort((a, b) => Date.parse(b.date || 0) - Date.parse(a.date || 0));
  const targetEvents = completedEvents.slice(0, 18);

  const [rankingData, powerIndex] = await Promise.all([
    getPublicTeamRanks(sport),
    getPublicPowerIndex(sport)
  ]);

  const games = await mapWithConcurrency(targetEvents, 6, async ev => {
    const eventId = String(ev.id);
    const comp = ev.competitions?.[0] || {};
    const competitors = Array.isArray(comp.competitors) ? comp.competitors : [];
    const ownComp = competitors.find(c => String(c.team?.id) === String(teamId)) || competitors[0];
    const oppComp = competitors.find(c => String(c.team?.id) !== String(teamId)) || competitors[1];
    const ownScore = toNumber(ownComp?.score?.value ?? ownComp?.score);
    const oppScore = toNumber(oppComp?.score?.value ?? oppComp?.score);
    const oppName = oppComp?.team?.displayName || oppComp?.team?.shortDisplayName || null;
    const oppId = oppComp?.team?.id != null ? String(oppComp.team.id) : null;
    const opponentRank = (oppId && rankingData.ranks.get(`id:${oppId}`)) || rankingData.ranks.get(normalizedTeamKey(oppName)) || null;
    const oppSos = lookupTeamSos(powerIndex, oppId, oppName);

    let stats = {};
    let againstStats = {};
    let gameMinutes = sport === 'basketball' ? 40 : 60;
    try {
      const sumRes = await fetchJson(
        `${ESPN_ORIGIN}${feed.path}/summary?event=${encodeURIComponent(eventId)}`,
        { cacheKey: `espn-detail:${sport}:${eventId}`, cacheMs: BOXSCORE_CACHE_MS }
      );
      const boxTeams = sumRes.payload?.boxscore?.teams || [];
      const ownBox = boxTeams.find(b => String(b.team?.id) === String(teamId));
      const oppBox = boxTeams.find(b => String(b.team?.id) !== String(teamId));
      if (sport === 'basketball') {
        stats = ownBox ? normalizeEspnBasketballStats(ownBox.statistics, oppBox?.statistics) : {};
        againstStats = oppBox ? normalizeEspnBasketballStats(oppBox.statistics, ownBox?.statistics) : {};
        const headerPeriod = toNumber(sumRes.payload?.header?.competitions?.[0]?.status?.period);
        if (headerPeriod && headerPeriod > 2) gameMinutes = 40 + (headerPeriod - 2) * 5;
      } else {
        stats = ownBox ? normalizeEspnFootballStats(ownBox.statistics) : {};
        againstStats = oppBox ? normalizeEspnFootballStats(oppBox.statistics) : {};
      }
    } catch {
      // Missing box score stays empty/null — never invented.
    }

    return {
      gameId: eventId,
      date: ev.date || comp.date || null,
      status: 'completed',
      opponent: oppName,
      opponentId: oppId,
      opponentRank: Number.isInteger(opponentRank) ? opponentRank : null,
      opponentPowerRank: oppSos?.powerRank ?? null,
      opponentPowerRating: oppSos?.powerRating ?? null,
      opponentOffenseRank: oppSos?.offenseRank ?? null,
      opponentDefenseRank: oppSos?.defenseRank ?? null,
      opponentOffenseRating: oppSos?.offenseRating ?? null,
      opponentDefenseRating: oppSos?.defenseRating ?? null,
      opponentOffenseRankDirection: oppSos?.offenseRankDirection || 'lower_is_better',
      opponentDefenseRankDirection: oppSos?.defenseRankDirection || 'lower_is_better',
      opponentRatingSystem: oppSos?.unitRatingLabel || powerIndex?.leagueContext?.unitRatingLabel || null,
      opponentSosRank: oppSos?.sosRank ?? null,
      opponentRecord: oppSos?.record ?? null,
      opponentWinPct: oppSos?.winPct ?? null,
      rankContext: Number.isInteger(opponentRank) ? 'provider-national-rank' : oppSos?.powerRank ? 'provider-power-rank' : 'unranked-or-rank-unavailable',
      points: ownScore,
      opponentPoints: oppScore,
      homeOrAway: ownComp?.homeAway === 'home' ? 'Home' : ownComp?.homeAway === 'away' ? 'Away' : null,
      gameMinutes,
      stats,
      againstStats
    };
  });

  const rankedGames = games.map(g => g.opponentRank).filter(r => Number.isInteger(r) && r >= 1);
  const teamRank = rankingData.ranks.get(`id:${teamId}`) || rankingData.ranks.get(normalizedTeamKey(teamName)) || null;
  const teamSos = lookupTeamSos(powerIndex, teamId, teamName);
  const splitSos = summarizeOsosDsos({
    games,
    teamSos,
    sport,
    totalTeams: powerIndex?.count ?? null,
    leagueContext: powerIndex?.leagueContext || null,
    asOf: retrievedAt
  });
  return {
    provider: 'ESPN Public Data',
    league: feed.league,
    season: requestedSeason,
    teamId: String(teamId),
    retrievedAt,
    cached: false,
    rankingSource: rankingData.source || powerIndex?.source || null,
    rankingRetrievedAt: rankingData.retrievedAt,
    sosSource: powerIndex?.source || null,
    sosLeagueContext: powerIndex?.leagueContext || null,
    sos: teamSos,
    teamRank,
    qualification: 'All completed ESPN public box-score games before cutoff are eligible. Missing statistics remain null and are never converted to zero. National rank and Strength of Schedule (including separate OSOS and DSOS) are real provider context.',
    opponentStrength: {
      games: games.length,
      rankedGames: rankedGames.length,
      averageNationalRank: rankedGames.length ? Math.round((rankedGames.reduce((sum, r) => sum + r, 0) / rankedGames.length) * 100) / 100 : null,
      bestNationalRank: rankedGames.length ? Math.min(...rankedGames) : null,
      weakestNationalRank: rankedGames.length ? Math.max(...rankedGames) : null,
      sosRank: teamSos?.sosRank ?? null,
      sorRank: teamSos?.sorRank ?? null,
      powerRank: teamSos?.powerRank ?? null,
      offenseRank: teamSos?.offenseRank ?? null,
      defenseRank: teamSos?.defenseRank ?? null,
      ososScore: splitSos.osos.score,
      ososAverageRank: splitSos.osos.averageRank,
      dsosScore: splitSos.dsos.score,
      dsosAverageRank: splitSos.dsos.averageRank,
      record: teamSos?.record ?? null
    },
    games
  };
}

function parseOddsInt(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().toUpperCase();
  if (!s || s === 'OFF' || s === '—' || s === '-') return null;
  if (s === 'EVEN' || s === 'EV') return 100;
  const n = Number(s.replace(/^[+]/, ''));
  return Number.isFinite(n) ? Math.round(n) : null;
}

function parseLineNumber(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().replace(/^[ouOU]\s*/, '');
  if (!s || s.toUpperCase() === 'OFF' || s === '—' || s === '-') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function normalizeEspnMarketLines({ sport, gameId, pickcenter = [], observedAt = new Date().toISOString() }) {
  const leagueId = sport === 'basketball' ? 'ncaa_m' : sport === 'wcb' ? 'ncaa_w' : sport;
  const pc = Array.isArray(pickcenter) ? pickcenter.find(p => p && (p.total || p.pointSpread || p.overUnder != null || p.spread != null)) : null;
  if (!pc) return [];
  const sportsbook = pc.provider?.name || 'ESPN pickcenter';
  const lines = [];
  const push = (marketType, phase, lineValue, sideAOdds, sideBOdds, details = null) => {
    if (lineValue === null && sideAOdds === null && sideBOdds === null) return;
    lines.push({
      provider: 'ESPN Public Scoreboard',
      leagueId,
      gameId: String(gameId),
      sportsbook,
      marketType,
      phase,
      lineValue,
      sideAOdds,
      sideBOdds,
      details,
      observedAt,
      sourcePayload: { provider: sportsbook }
    });
  };

  // Total (Over/Under): opening, current, closing
  const totOpenLine = parseLineNumber(pc.total?.over?.open?.line);
  if (totOpenLine !== null) {
    push('total', 'opening', totOpenLine, parseOddsInt(pc.total?.over?.open?.odds), parseOddsInt(pc.total?.under?.open?.odds));
  }
  const totCloseLine = parseLineNumber(pc.total?.over?.close?.line);
  if (totCloseLine !== null) {
    push('total', 'closing', totCloseLine, parseOddsInt(pc.total?.over?.close?.odds), parseOddsInt(pc.total?.under?.close?.odds));
  }
  const totCur = parseLineNumber(pc.overUnder);
  if (totCur !== null) {
    push('total', 'current', totCur, parseOddsInt(pc.overOdds), parseOddsInt(pc.underOdds));
  }

  // Spread (home perspective)
  const spOpen = parseLineNumber(pc.pointSpread?.home?.open?.line);
  if (spOpen !== null) {
    push('spread', 'opening', spOpen, parseOddsInt(pc.pointSpread?.home?.open?.odds), parseOddsInt(pc.pointSpread?.away?.open?.odds));
  }
  const spClose = parseLineNumber(pc.pointSpread?.home?.close?.line);
  if (spClose !== null) {
    push('spread', 'closing', spClose, parseOddsInt(pc.pointSpread?.home?.close?.odds), parseOddsInt(pc.pointSpread?.away?.close?.odds));
  }
  const spCur = parseLineNumber(pc.spread);
  if (spCur !== null) {
    push('spread', 'current', spCur, parseOddsInt(pc.homeTeamOdds?.spreadOdds), parseOddsInt(pc.awayTeamOdds?.spreadOdds), pc.details || null);
  }

  // Moneyline (sideA = home, sideB = away)
  const mlOpenH = parseOddsInt(pc.moneyline?.home?.open?.odds);
  const mlOpenA = parseOddsInt(pc.moneyline?.away?.open?.odds);
  if (mlOpenH !== null || mlOpenA !== null) push('moneyline', 'opening', null, mlOpenH, mlOpenA);
  const mlCloseH = parseOddsInt(pc.moneyline?.home?.close?.odds);
  const mlCloseA = parseOddsInt(pc.moneyline?.away?.close?.odds);
  if (mlCloseH !== null || mlCloseA !== null) push('moneyline', 'closing', null, mlCloseH, mlCloseA);
  const mlCurH = parseOddsInt(pc.homeTeamOdds?.moneyLine);
  const mlCurA = parseOddsInt(pc.awayTeamOdds?.moneyLine);
  if (mlCurH !== null || mlCurA !== null) push('moneyline', 'current', null, mlCurH, mlCurA);

  return lines;
}

export function normalizeEspnInjuries({ sport, gameId, injuries = [], startsAt = null, capturedAt = new Date().toISOString() }) {
  const leagueId = sport === 'basketball' ? 'ncaa_m' : sport === 'wcb' ? 'ncaa_w' : sport;
  const rows = [];
  for (const teamBlock of Array.isArray(injuries) ? injuries : []) {
    const teamId = teamBlock?.team?.id != null ? String(teamBlock.team.id) : null;
    const teamName = teamBlock?.team?.displayName || teamBlock?.team?.shortDisplayName || null;
    for (const item of Array.isArray(teamBlock?.injuries) ? teamBlock.injuries : []) {
      const ath = item?.athlete || {};
      const playerId = ath.id != null ? String(ath.id) : ath.displayName ? `name:${normalizedTeamKey(ath.displayName)}` : null;
      if (!playerId) continue;
      rows.push({
        provider: 'ESPN Public Scoreboard',
        leagueId,
        gameId: String(gameId),
        teamId,
        teamName,
        playerId,
        playerName: ath.displayName || ath.shortName || null,
        status: item.status || item.type?.description || null,
        detail: item.details?.detail || item.details?.type || item.longComment || item.shortComment || null,
        startsAt,
        capturedAt
      });
    }
  }
  return rows;
}

export async function getPublicPregameMarketAndInjuries(sport, gameId) {
  const feedPath = sport === 'wcb'
    ? '/apis/site/v2/sports/basketball/womens-college-basketball'
    : FEEDS[sport]?.path;
  if (!feedPath) {
    throw Object.assign(new Error('Unsupported ESPN sport for market/injury capture.'), { status: 400 });
  }
  if (!/^\d+$/.test(String(gameId || ''))) {
    throw Object.assign(new Error('A numeric ESPN game ID is required.'), { status: 400 });
  }
  const url = `${ESPN_ORIGIN}${feedPath}/summary?event=${encodeURIComponent(gameId)}`;
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'RawNumbers/0.8' },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    throw Object.assign(new Error(`ESPN summary returned HTTP ${response.status}.`), { status: response.status === 404 ? 404 : 502 });
  }
  const payload = await response.json();
  const retrievedAt = new Date().toISOString();
  const comp = payload?.header?.competitions?.[0] || {};
  const startsAtRaw = comp.date || payload?.header?.competitions?.[0]?.date || null;
  const startsAt = startsAtRaw && Number.isFinite(Date.parse(startsAtRaw)) ? new Date(startsAtRaw).toISOString() : null;
  const state = String(comp.status?.type?.state || '').toLowerCase();
  const isPregame = state === 'pre' && startsAt && Date.parse(retrievedAt) < Date.parse(startsAt);
  const leagueId = sport === 'basketball' ? 'ncaa_m' : sport === 'wcb' ? 'ncaa_w' : sport;

  const marketLines = normalizeEspnMarketLines({ sport, gameId, pickcenter: payload?.pickcenter, observedAt: retrievedAt });
  const rawInjuries = normalizeEspnInjuries({ sport, gameId, injuries: payload?.injuries, startsAt, capturedAt: retrievedAt });
  const dataGaps = [];
  if (!marketLines.some(l => l.marketType === 'total')) dataGaps.push('total_line_unavailable');
  if (!marketLines.some(l => l.marketType === 'spread')) dataGaps.push('spread_line_unavailable');
  if (!marketLines.some(l => l.phase === 'closing')) dataGaps.push('closing_line_unavailable');
  if (!isPregame) dataGaps.push('injuries_not_pregame_point_in_time');
  else if (!rawInjuries.length) dataGaps.push('injuries_unavailable');

  return {
    leagueId,
    sport,
    gameId: String(gameId),
    provider: 'ESPN Public Scoreboard',
    status: state === 'post' ? 'final' : state === 'in' ? 'live' : 'upcoming',
    startsAt,
    isPregame,
    retrievedAt,
    marketLines,
    injuries: isPregame ? rawInjuries : [],
    rawInjuryCount: rawInjuries.length,
    dataGaps
  };
}

export const publicFeedLeagues = FEEDS;
