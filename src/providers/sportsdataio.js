const FEEDS = {
  basketball: { league: 'NCAA Basketball · D-I Men', origin: 'https://api.sportsdata.io/v3/cbb', gameModel: 'halves' },
  football: { league: 'NCAA Football · FBS', origin: 'https://api.sportsdata.io/v3/cfb', gameModel: 'quarters' },
  nfl: { league: 'NFL', origin: 'https://api.sportsdata.io/v3/nfl', gameModel: 'quarters' },
  nba: { league: 'NBA', origin: 'https://api.sportsdata.io/v3/nba', gameModel: 'quarters' },
  nhl: { league: 'NHL', origin: 'https://api.sportsdata.io/v3/nhl', gameModel: 'periods' }
};
const cache = new Map();
const inFlight = new Map();
const HISTORICAL_CACHE_MS = 5 * 60 * 1000;
const LIVE_CACHE_MS = 60 * 1000;
const number = x => x !== null && x !== undefined && x !== '' && Number.isFinite(Number(x)) ? Number(x) : null;
const array = data => Array.isArray(data) ? data : null;

export function liveFeedStatus(env = process.env) {
  const keyConfigured = Boolean(env.SPORTSDATAIO_API_KEY);
  const mode = String(env.SPORTSDATAIO_MODE || '').toLowerCase();
  const licenseScope = String(env.SPORTSDATAIO_LICENSE_SCOPE || '').toLowerCase();
  const expresslyAuthorized = env.SPORTSDATAIO_LIVE_AUTHORIZED === 'true';
  const liveReady = keyConfigured && expresslyAuthorized && ['personal', 'commercial'].includes(licenseScope) && mode === 'licensed';
  return {
    provider: 'SportsDataIO', keyConfigured, liveReady,
    authorization: liveReady ? 'authorized-live-feed' : 'not-authorized-for-live-use',
    leagues: Object.fromEntries(Object.entries(FEEDS).map(([sport, feed]) => [sport, feed.league])),
    refreshSeconds: 60,
    notice: liveReady
      ? 'An explicitly authorized live feed is configured. Each endpoint still must pass provider authorization before data are shown.'
      : 'Live feeds are disabled. A configured key alone is not proof of live-data rights; trial/scrambled data are not displayed. Confirm the intended-use license and explicitly configure the authorized live-feed mode.'
  };
}

export function providerStatus(env = process.env) {
  const keyConfigured = Boolean(env.SPORTSDATAIO_API_KEY);
  return { provider: 'SportsDataIO', keyConfigured, mode: env.SPORTSDATAIO_MODE || 'not-connected', leagues: FEEDS,
    notice: keyConfigured ? 'Credentials configured. Provider authorization and data scope must pass endpoint checks before feed records are shown.' : 'No provider key connected. Live stats are unavailable; demo data are synthetic and are not valid matchup records.' };
}

async function getJson(url, { timeoutMs = 12000, retries = 2, cacheKey, cacheMs = HISTORICAL_CACHE_MS } = {}) {
  const key = process.env.SPORTSDATAIO_API_KEY;
  if (!key) throw Object.assign(new Error('SportsDataIO is not connected.'), { status: 503 });
  const parsed = new URL(url);
  if (parsed.origin !== 'https://api.sportsdata.io' || !Object.values(FEEDS).some(({ origin }) => parsed.pathname.startsWith(new URL(origin).pathname + '/')))
    throw Object.assign(new Error('Provider URL is outside the approved SportsDataIO API origins.'), { status: 400 });
  if (cacheKey && cache.has(cacheKey) && Date.now() - cache.get(cacheKey).cachedAt < cacheMs) return { ...cache.get(cacheKey).value, cached: true };
  if (cacheKey && inFlight.has(cacheKey)) return { ...(await inFlight.get(cacheKey)), cached: true };
  const request = (async () => {
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const response = await fetch(parsed, { headers: { 'Ocp-Apim-Subscription-Key': key, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
        if ((response.status === 429 || response.status >= 500) && attempt < retries) { await new Promise(r => setTimeout(r, 300 * 2 ** attempt)); continue; }
        if (response.status === 401 || response.status === 403) throw Object.assign(new Error('SportsDataIO rejected the configured key or this feed is not included in its active subscription.'), { status: response.status });
        if (response.status === 429) throw Object.assign(new Error('SportsDataIO rate limit reached after bounded retries.'), { status: 429 });
        if (!response.ok) throw Object.assign(new Error(`SportsDataIO returned HTTP ${response.status}.`), { status: response.status === 404 ? 404 : 502 });
        const value = { payload: await response.json(), retrievedAt: new Date().toISOString(), provider: 'SportsDataIO', cached: false };
        if (cacheKey) cache.set(cacheKey, { cachedAt: Date.now(), value });
        return value;
      } catch (error) {
        lastError = error;
        if (attempt < retries && (error.name === 'TimeoutError' || error.cause || error.status === 429 || error.status >= 500)) { await new Promise(r => setTimeout(r, 300 * 2 ** attempt)); continue; }
        throw error;
      }
    }
    throw lastError;
  })();
  if (cacheKey) inFlight.set(cacheKey, request);
  try { return await request; }
  finally { if (cacheKey && inFlight.get(cacheKey) === request) inFlight.delete(cacheKey); }
}

function requireLiveAccess(sport) {
  if (!Object.hasOwn(FEEDS, sport)) throw Object.assign(new Error('Choose NCAA men’s basketball, NCAA FBS football, NFL, NBA, or NHL.'), { status: 400 });
  if (!liveFeedStatus().liveReady) throw Object.assign(new Error('Live data are unavailable: an authorized live SportsDataIO license has not been configured. No trial/scrambled or simulated scores are shown.'), { status: 503 });
}

function dateForProvider(isoDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate) || Number.isNaN(Date.parse(`${isoDate}T00:00:00Z`))) throw Object.assign(new Error('Date must be a valid YYYY-MM-DD calendar date.'), { status: 400 });
  const [year, month, day] = isoDate.split('-').map(Number);
  const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  if (month < 1 || month > 12) throw Object.assign(new Error('Date must be a valid YYYY-MM-DD calendar date.'), { status: 400 });
  const checked = new Date(Date.UTC(year, month - 1, day));
  if (checked.getUTCFullYear() !== year || checked.getUTCMonth() !== month - 1 || checked.getUTCDate() !== day) throw Object.assign(new Error('Date must be a valid YYYY-MM-DD calendar date.'), { status: 400 });
  return `${year}-${months[month - 1]}-${String(day).padStart(2, '0')}`;
}

function value(row, keys) { for (const key of keys) if (row?.[key] !== undefined && row[key] !== null) return row[key]; return null; }
function team(row, side) {
  const upper = side[0].toUpperCase() + side.slice(1);
  const name = value(row, [`${upper}TeamName`, `${upper}Team`, `${upper}TeamKey`, `${side}TeamName`, `${side}Team`]);
  const scoreValue = value(row, [`${upper}TeamScore`, `${upper}Score`, `${side}Score`]);
  const logo = value(row, [`${upper}TeamLogoUrl`, `${upper}LogoUrl`, `${side}TeamLogoUrl`]);
  return { id: value(row, [`${upper}TeamID`, `${upper}TeamId`, `${side}TeamID`]) === null ? null : String(value(row, [`${upper}TeamID`, `${upper}TeamId`, `${side}TeamID`])),
    name: name === null ? null : String(name), score: number(scoreValue), logo: logo === null ? null : String(logo) };
}

export function normalizeGame(sport, row, retrievedAt = new Date().toISOString()) {
  if (!Object.hasOwn(FEEDS, sport) || !row || typeof row !== 'object') throw new Error('Unsupported game record.');
  const rawStatus = String(value(row, ['Status', 'GameStatus', 'status']) ?? '').trim();
  const statusLower = rawStatus.toLowerCase();
  let status = 'unknown';
  if (/final|complete|closed/.test(statusLower)) status = 'final';
  else if (/in.?progress|live|half[\s-]?time|overtime/.test(statusLower)) status = 'live';
  else if (/scheduled|pregame|pre.?game|not.?started|delayed/.test(statusLower)) status = 'upcoming';
  else if (/postponed|cancelled|canceled|suspended/.test(statusLower)) status = 'unavailable';
  const period = number(value(row, ['Period', 'Quarter', 'CurrentPeriod', 'CurrentQuarter', 'Half']));
  const clockMinutes = number(value(row, ['TimeRemainingMinutes', 'ClockMinutes', 'MinutesRemaining']));
  const clockSeconds = number(value(row, ['TimeRemainingSeconds', 'ClockSeconds', 'SecondsRemaining']));
  const clockRaw = value(row, ['TimeRemaining', 'Clock', 'GameClock']);
  let clockSecondsValue = null;
  if (clockMinutes !== null && clockSeconds !== null) clockSecondsValue = clockMinutes * 60 + clockSeconds;
  else if (typeof clockRaw === 'string') {
    const m = clockRaw.match(/^(\d{1,2}):(\d{2})$/);
    if (m) clockSecondsValue = Number(m[1]) * 60 + Number(m[2]);
  } else if (number(clockRaw) !== null) clockSecondsValue = number(clockRaw);
  const id = value(row, ['GameID', 'GameId', 'ID', 'Id']);
  const started = value(row, ['DateTimeUTC', 'GameStartTime', 'DateTime', 'StartTime', 'ScheduledTime']);
  const detail = value(row, ['StatusDescription', 'GameStatus', 'StatusText', 'Status']);
  const startTimestamp = started && Number.isFinite(Date.parse(started)) ? new Date(started).toISOString() : null;
  const event = {
    provider: 'SportsDataIO', sport, league: FEEDS[sport].league,
    id: id === null ? null : String(id),
    startsAt: startTimestamp,
    status, statusText: rawStatus || 'Status unavailable', statusDetail: detail ? String(detail) : null,
    period, clock: typeof clockRaw === 'string' ? clockRaw : clockSecondsValue !== null ? `${Math.floor(clockSecondsValue / 60)}:${String(Math.floor(clockSecondsValue % 60)).padStart(2,'0')}` : null,
    clockSeconds: clockSecondsValue,
    homeTeam: team(row, 'home'), awayTeam: team(row, 'away'),
    venue: value(row, ['StadiumDetails', 'Stadium', 'Venue'])?.Name || value(row, ['StadiumName', 'VenueName']) || null,
    scoreByPeriod: value(row, ['QuarterScores', 'PeriodScores', 'LineScore']) || null,
    rawStatus, retrievedAt
  };
  if (!event.id) throw new Error('Provider game record is missing its game ID.');
  return event;
}

export async function getLiveScoreboard(sport, isoDate) {
  const date = dateForProvider(isoDate);
  requireLiveAccess(sport);
  const feed = FEEDS[sport];
  const result = await getJson(`${feed.origin}/scores/json/GamesByDate/${date}`, { cacheKey: `live-board:${sport}:${isoDate}`, cacheMs: LIVE_CACHE_MS });
  if (!array(result.payload)) throw Object.assign(new Error('Live scoreboard returned an unexpected response format.'), { status: 502 });
  return { provider: result.provider, sport, league: feed.league, date: isoDate, retrievedAt: result.retrievedAt, cached: result.cached, games: result.payload.map(row => ({ ...normalizeGame(sport, row, result.retrievedAt), requestedDate: isoDate })) };
}

export async function getLiveGameDetail(sport, gameId) {
  requireLiveAccess(sport);
  if (typeof gameId !== 'string' || !/^\d+$/.test(gameId)) throw Object.assign(new Error('Game ID must be numeric.'), { status: 400 });
  const feed = FEEDS[sport];
  const [boxScore, playByPlay] = await Promise.all([
    getJson(`${feed.origin}/scores/json/BoxScore/${encodeURIComponent(gameId)}`, { cacheKey: `live-box:${sport}:${gameId}`, cacheMs: LIVE_CACHE_MS }).catch(error => ({ unavailable: error.message, status: error.status || 502 })),
    getJson(`${feed.origin}/scores/json/PlayByPlay/${encodeURIComponent(gameId)}`, { cacheKey: `live-pbp:${sport}:${gameId}`, cacheMs: LIVE_CACHE_MS }).catch(error => ({ unavailable: error.message, status: error.status || 502 }))
  ]);
  const retrievedAt = [boxScore.retrievedAt, playByPlay.retrievedAt].filter(Boolean).sort().at(-1) || new Date().toISOString();
  return {
    provider: 'SportsDataIO', sport, gameId, retrievedAt,
    boxScore: boxScore.payload ?? null,
    boxScoreUnavailable: boxScore.unavailable || null,
    playByPlay: playByPlay.payload ?? null,
    playByPlayUnavailable: playByPlay.unavailable || null
  };
}

export async function getCollegeTeams(sport) {
  if (!['football','basketball'].includes(sport)) throw Object.assign(new Error('Choose NCAA FBS football or NCAA D-I men’s basketball.'), { status: 400 });
  const feed = FEEDS[sport];
  const result = await getJson(`${feed.origin}/scores/json/teams`, { cacheKey: `teams:${sport}` });
  if (!Array.isArray(result.payload)) throw Object.assign(new Error('Team endpoint returned an unexpected response format.'), { status: 502 });
  const teams = result.payload.map(row => ({ id: String(row.TeamID ?? row.TeamId ?? row.ID ?? row.Id ?? ''), key: String(row.Key ?? row.Team ?? ''), name: [row.School ?? row.City, row.Name ?? row.Mascot].filter(Boolean).join(' ').trim(), conference: row.Conference ?? null, active: row.Active ?? row.IsActive ?? null, logo: row.TeamLogoUrl ?? row.WikipediaLogoUrl ?? null })).filter(t => t.id && t.name && t.active !== false);
  return { provider: result.provider, league: feed.league, retrievedAt: result.retrievedAt, cached: result.cached, teams };
}

export async function getCollegeTeamGames(sport, season, teamId) {
  if (!['football','basketball'].includes(sport)) throw Object.assign(new Error('Choose NCAA FBS football or NCAA D-I men’s basketball.'), { status: 400 });
  if (!/^\d{4}(?:POST|PRE)?$/.test(String(season)) || !/^\d+$/.test(String(teamId))) throw Object.assign(new Error('Season or team ID is invalid.'), { status: 400 });
  const feed = FEEDS[sport];
  const result = await getJson(`${feed.origin}/scores/json/TeamGameStatsBySeason/${encodeURIComponent(season)}/${encodeURIComponent(teamId)}/all`, { cacheKey: `games:${sport}:${season}:${teamId}` });
  if (!Array.isArray(result.payload)) throw Object.assign(new Error('Team game log endpoint returned an unexpected response format.'), { status: 502 });
  return { provider: result.provider, league: feed.league, season, teamId: String(teamId), retrievedAt: result.retrievedAt, cached: result.cached, games: result.payload };
}
export const providerFeeds = FEEDS;
