import { unitRating } from '../normalized.js';
import { selectComparable, analyzePlays } from '../behavior.js';
const SOURCES = {
  football: {
    origin: 'https://api.collegefootballdata.com',
    label: 'CollegeFootballData',
    league: 'NCAA Football · FBS',
    defaultSeason: 2026
  },
  basketball: {
    origin: 'https://api.collegebasketballdata.com',
    label: 'CollegeBasketballData',
    league: 'NCAA Basketball · D-I Men',
    defaultSeason: 2027
  }
};
const cache = new Map();
const CACHE_MS = 5 * 60 * 1000;

export function currentSeason(sport, now = new Date()) {
  const year = now.getUTCFullYear();
  if (sport === 'basketball') return now.getUTCMonth() >= 6 ? year + 1 : year;
  if (sport === 'football') return year;
  throw Object.assign(new Error('Choose NCAA FBS football or NCAA Division I men’s basketball.'), { status: 400 });
}

export function providerStatus(env = process.env) {
  const keyConfigured = Boolean(env.CFBD_API_KEY);
  return {
    provider: 'CollegeFootballData + CollegeBasketballData',
    keyConfigured,
    mode: keyConfigured ? 'free-key-configured' : 'not-connected',
    leagues: Object.fromEntries(Object.entries(SOURCES).map(([sport, source]) => [sport, source.league])),
    notice: keyConfigured
      ? 'Free-key connection configured. Directory and game-stat endpoints are checked on request. Live-scoreboard endpoints are not included in the free tier.'
      : 'No free provider key configured. Live stats are unavailable; the demo remains synthetic and separate.'
  };
}

function asArray(data, candidates = []) {
  if (Array.isArray(data)) return data;
  for (const name of candidates) if (Array.isArray(data?.[name])) return data[name];
  return null;
}

const number = value => typeof value === 'number' && Number.isFinite(value) ? value : typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : null;

async function getJson(sport, route, cacheKey) {
  const source = SOURCES[sport];
  if (!source) throw Object.assign(new Error('Choose NCAA FBS football or NCAA Division I men’s basketball.'), { status: 400 });
  const key = process.env.CFBD_API_KEY;
  if (!key) throw Object.assign(new Error('Free college data provider key is not connected.'), { status: 503 });
  const url = new URL(route, source.origin);
  if (url.origin !== source.origin) throw Object.assign(new Error('Provider URL is outside the approved API origin.'), { status: 400 });
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < CACHE_MS) return { ...cached.value, cached: true };
  let response;
  try {
    response = await fetch(url, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  } catch (error) {
    throw Object.assign(new Error('Could not reach the college data provider. Try again shortly.'), { status: 502, cause: error });
  }
  if (response.status === 401 || response.status === 403) throw Object.assign(new Error('The free provider rejected the configured key or the requested endpoint is outside its access tier.'), { status: response.status });
  if (response.status === 429) throw Object.assign(new Error('The free provider call limit was reached. Cached data remain available until their cache expires.'), { status: 429 });
  if (!response.ok) throw Object.assign(new Error(`The college data provider returned HTTP ${response.status}.`), { status: 502 });
  const payload = await response.json();
  const value = { payload, retrievedAt: new Date().toISOString(), provider: source.label, cached: false };
  cache.set(cacheKey, { cachedAt: Date.now(), value });
  return value;
}

function normalizeFootballTeam(row) {
  return {
    id: String(row.id ?? ''),
    key: String(row.abbreviation ?? row.school ?? ''),
    name: [row.school, row.mascot].filter(Boolean).join(' ').trim(),
    providerName: String(row.school ?? ''),
    conference: row.conference ?? null,
    active: true
  };
}

function normalizeBasketballTeam(row) {
  return {
    id: String(row.id ?? ''),
    key: String(row.abbreviation ?? row.shortDisplayName ?? row.school ?? ''),
    name: String(row.displayName || [row.school, row.mascot].filter(Boolean).join(' ') || row.school || ''),
    providerName: String(row.school ?? ''),
    conference: row.conference ?? null,
    active: true
  };
}

export async function getCollegeTeams(sport) {
  const source = SOURCES[sport];
  if (!source) throw Object.assign(new Error('Choose NCAA FBS football or NCAA Division I men’s basketball.'), { status: 400 });
  const season = currentSeason(sport);
  const route = sport === 'football' ? `/teams/fbs?year=${season}` : `/teams/directory?season=${season}`;
  const result = await getJson(sport, route, `teams:${sport}:${season}`);
  const rows = sport === 'football' ? asArray(result.payload) : asArray(result.payload, ['teams', 'directory']);
  if (!rows) throw Object.assign(new Error('Provider team directory returned an unexpected response format.'), { status: 502 });
  const normalize = sport === 'football' ? normalizeFootballTeam : normalizeBasketballTeam;
  const teams = rows.map(normalize).filter(team => team.id && team.name);
  return { provider: result.provider, league: source.league, season, retrievedAt: result.retrievedAt, cached: result.cached, teams };
}

function normalizedName(value) {
  return String(value || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
}

function rankRows(sport, payload) {
  const pollRows = Array.isArray(payload) ? payload.flatMap(week => Array.isArray(week?.polls) ? week.polls.flatMap(poll => Array.isArray(poll?.ranks) ? poll.ranks : []) : []) : [];
  const rows = pollRows.length ? pollRows : asArray(payload, ['ratings', 'rankings', 'teams', 'data']) || [];
  const normalized = rows.map(row => ({
    name: row.team || row.school || row.name || row.teamName,
    rank: number(row.rank ?? row.ranking ?? row.nationalRank ?? row.netRank ?? row.srsRank),
    rating: number(row.rating ?? row.srs ?? row.sp ?? row.elo)
  })).filter(row => row.name);
  const explicit = normalized.filter(row => row.rank !== null);
  if (explicit.length) return explicit.filter(row => Number.isInteger(row.rank) && row.rank >= 1);
  if (sport === 'basketball') return normalized.filter(row => row.rating !== null).sort((a, b) => b.rating - a.rating).map((row, index) => ({ name: row.name, rank: index + 1 }));
  return [];
}

async function getTeamRanks(sport, season) {
  const route = sport === 'basketball' ? `/ratings/srs?season=${season}` : `/ratings/sp?year=${season}`;
  let result;
  try {
    result = await getJson(sport, route, `ranks:${sport}:${season}`);
  } catch (error) {
    if (sport !== 'football') throw error;
    result = await getJson(sport, `/rankings?year=${season}`, `poll-ranks:${sport}:${season}`);
  }
  const rows = rankRows(sport, result.payload);
  if (!rows.length) throw Object.assign(new Error('The provider returned no national team rankings for the current season.'), { status: 502 });
  return {
    source: `${result.provider} ${sport==='basketball'?'SRS':'SP/poll'}`,
    retrievedAt: result.retrievedAt,
    ranks: new Map(rows.map(row => [normalizedName(row.name), row.rank]))
  };
}

function normalizeFootballGame(row, selectedTeam, metadata = {}) {
  const teamBox = (row.teams || []).find(x => x.team === selectedTeam.name) || (row.teams || [])[0] || {};
  const otherTeam = (row.teams || []).find(x => x.team !== teamBox.team) || {};
  const stats = Array.isArray(teamBox.stats) ? teamBox.stats : [];
  const statMap = Object.fromEntries(stats.map(x => [String(x.category || x.statType || '').toLowerCase(), x.stat ?? x.value ?? null]));
  return {
    gameId: String(row.id ?? metadata.id ?? ''),
    date: metadata.startDate ?? null,
    status: metadata.completed ? 'completed' : 'not completed',
    opponent: otherTeam.team ?? null,
    points: teamBox.points ?? null,
    opponentPoints: otherTeam.points ?? null,
    homeOrAway: teamBox.homeAway ?? null,
    stats: statMap,
    againstStats: Object.fromEntries((otherTeam.stats || []).map(x => [String(x.category || x.statType || '').toLowerCase(), x.stat ?? x.value ?? null]))
  };
}

function normalizeBasketballGame(row) {
  const stats = row.teamStats || {};
  const rawStatus = String(row.status ?? row.gameStatus ?? '').toLowerCase();
  const status = ['final', 'completed', 'complete', 'closed', 'postgame', 'post-game'].includes(rawStatus)
    ? 'completed'
    : rawStatus || 'provider-recorded';
  return {
    gameId: String(row.gameId ?? ''),
    date: row.startDate ?? null,
    opponent: row.opponent ?? null,
    points: stats.points?.total ?? null,
    opponentPoints: row.opponentStats?.points?.total ?? null,
    homeOrAway: row.isHome === true ? 'Home' : row.isHome === false ? 'Away' : null,
    status,
    stats,
    againstStats: row.opponentStats || {}
  };
}

export async function getCollegeTeamGames(sport, season, teamId, teamName) {
  const source = SOURCES[sport];
  if (!source) throw Object.assign(new Error('Choose NCAA FBS football or NCAA Division I men’s basketball.'), { status: 400 });
  const requestedSeason = String(season);
  if (!/^\d{4}$/.test(requestedSeason) || !/^\d+$/.test(String(teamId))) throw Object.assign(new Error('Season or team ID is invalid. The app must send a four-digit season and numeric provider team ID.'), { status: 400 });
  if (typeof teamName !== 'string' || teamName.length < 1 || teamName.length > 160) throw Object.assign(new Error('Select a team from the provider directory first.'), { status: 400 });
  const query = sport === 'football'
    ? `year=${encodeURIComponent(requestedSeason)}&team=${encodeURIComponent(teamName)}&classification=fbs`
    : `season=${encodeURIComponent(requestedSeason)}&team=${encodeURIComponent(teamName)}`;
  const route = `/games/teams?${query}`;
  const result = await getJson(sport, route, `games:${sport}:${season}:${teamId}`);
  const rows = asArray(result.payload);
  if (!rows) throw Object.assign(new Error('Provider game-stat endpoint returned an unexpected response format.'), { status: 502 });
  let games;
  if (sport === 'football') {
    const schedules = await getJson(sport, `/games?year=${encodeURIComponent(requestedSeason)}&team=${encodeURIComponent(teamName)}&classification=fbs`, `schedule:${sport}:${season}:${teamId}`);
    const scheduleRows = asArray(schedules.payload);
    if (!scheduleRows) throw Object.assign(new Error('Provider game schedule returned an unexpected response format.'), { status: 502 });
    const byId = new Map(scheduleRows.map(game => [String(game.id), game]));
    games = rows.map(row => normalizeFootballGame(row, { name: teamName }, byId.get(String(row.id)) || {}));
  } else {
    const finals = await getJson(sport, `/games?${query}&status=final`, `finals:${sport}:${season}:${teamId}`);
    const finalRows = asArray(finals.payload);
    if (!finalRows) throw Object.assign(new Error('Provider final-game feed invalid.'), {status:502});
    const finalIds = new Set(finalRows.filter(g=>String(g.status).toLowerCase()==='final').map(g=>String(g.id)));
    games = rows.filter(row=>row.teamId==null||String(row.teamId)===String(teamId)).map(row=>({...normalizeBasketballGame(row), status: finalIds.has(String(row.gameId))?'completed':'unverified', gameMinutes: number(row.gameMinutes)}));
  }
  let rankingData;
  try {
    rankingData = await getTeamRanks(sport, requestedSeason);
  } catch {
    rankingData = { source: null, retrievedAt: null, ranks: new Map() };
  }
  const qualifiedGames = games.map(game => {
    const opponentRank = rankingData.ranks.get(normalizedName(game.opponent));
    return { ...game, opponentRank, rankContext: Number.isInteger(opponentRank) ? 'provider-national-rank' : 'unranked-or-rank-unavailable' };
  });
  const rankedGames = qualifiedGames.map(game => game.opponentRank).filter(rank => Number.isInteger(rank) && rank >= 1);
  const opponentStrength = { games: qualifiedGames.length, rankedGames: rankedGames.length, averageNationalRank: rankedGames.length ? Math.round((rankedGames.reduce((sum, rank) => sum + rank, 0) / rankedGames.length) * 100) / 100 : null, bestNationalRank: rankedGames.length ? Math.min(...rankedGames) : null, weakestNationalRank: rankedGames.length ? Math.max(...rankedGames) : null };
  return { provider: result.provider, league: source.league, season: requestedSeason, teamId: String(teamId), retrievedAt: result.retrievedAt, cached: result.cached, rankingSource: rankingData.source, rankingRetrievedAt: rankingData.retrievedAt, teamRank: rankingData.ranks.get(normalizedName(teamName)) ?? null, qualification: 'All completed provider-recorded games with valid timestamps are eligible. National rank is optional descriptive context and never excludes a game.', opponentStrength, games: qualifiedGames };
}

function validTimeZone(timeZone) {
  try { new Intl.DateTimeFormat('en-US', { timeZone }).format(); return timeZone; }
  catch { return 'UTC'; }
}

function localMidnightUtc(isoDate, timeZone) {
  const zone = validTimeZone(timeZone);
  const target = Date.UTC(...isoDate.split('-').map(Number).map((value, index) => index === 1 ? value - 1 : value));
  let guess = target;
  for (let attempt = 0; attempt < 2; attempt++) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(guess)).filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
    const displayed = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute, parts.second);
    guess = target - (displayed - guess);
  }
  return guess;
}

export function dateOnlyInTimeZone(value, timeZone = 'UTC') {
  const timestamp = Date.parse(value || '');
  if (!Number.isFinite(timestamp)) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: validTimeZone(timeZone), year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(timestamp)).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function scheduledTeam(id, name) {
  return { id: id === null || id === undefined || id === '' ? null : String(id), name: name ? String(name) : null, score: null, logo: null };
}

export function normalizeScheduledGame(sport, row, retrievedAt = new Date().toISOString()) {
  if (!['football', 'basketball'].includes(sport) || !row || typeof row !== 'object') throw new Error('Unsupported schedule record.');
  const startsAt = row.startDate || row.startTime || row.startTimeUtc || row.startDateUtc || row.date;
  const startTimestamp = Date.parse(startsAt || '');
  if (!Number.isFinite(startTimestamp)) throw new Error('Schedule record is missing a valid start time.');
  const id = row.id ?? row.gameId ?? row.gameID;
  if (id === null || id === undefined || id === '') throw new Error('Schedule record is missing its game ID.');
  const homeName = row.homeTeam ?? row.homeSchool ?? row.homeTeamName ?? row.home;
  const awayName = row.awayTeam ?? row.awaySchool ?? row.awayTeamName ?? row.away;
  if (!homeName || !awayName) throw new Error('Schedule record is missing both team names.');
  return {
    provider: sport === 'football' ? SOURCES.football.label : SOURCES.basketball.label,
    sport,
    league: SOURCES[sport].league,
    id: String(id),
    startsAt: new Date(startTimestamp).toISOString(),
    status: 'upcoming',
    statusText: 'Scheduled',
    statusDetail: 'Verified schedule only; live scores are not authorized.',
    period: null,
    clock: null,
    clockSeconds: null,
    homeTeam: scheduledTeam(row.homeTeamId ?? row.homeId, homeName),
    awayTeam: scheduledTeam(row.awayTeamId ?? row.awayId, awayName),
    venue: row.venue ?? null,
    scoreByPeriod: null,
    rawStatus: 'scheduled',
    retrievedAt,
    scheduleOnly: true
  };
}

export async function getCollegeSchedule(sport, isoDate, timeZone = 'UTC') {
  if (!['football', 'basketball'].includes(sport)) throw Object.assign(new Error('Schedule-only college fallback supports NCAA FBS football and NCAA Division I men’s basketball.'), { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate))) throw Object.assign(new Error('Schedule date must be YYYY-MM-DD.'), { status: 400 });
  const season = currentSeason(sport);
  const startUtc = localMidnightUtc(isoDate, timeZone);
  const endUtc = localMidnightUtc(isoDate, timeZone) + 86_399_999;
  const route = sport === 'basketball'
    ? `/games?startDateRange=${encodeURIComponent(new Date(startUtc).toISOString())}&endDateRange=${encodeURIComponent(new Date(endUtc).toISOString())}&season=${season}`
    : `/games?year=${season}&classification=fbs`;
  const result = await getJson(sport, route, `schedule-board:${sport}:${isoDate}:${season}`);
  const rows = asArray(result.payload);
  if (!rows) throw Object.assign(new Error('College schedule returned an unexpected response format.'), { status: 502 });
  const games = rows.flatMap(row => {
    try {
      return dateOnlyInTimeZone(row.startDate || row.startTime || row.startTimeUtc || row.startDateUtc || row.date, timeZone) === isoDate ? [normalizeScheduledGame(sport, row, result.retrievedAt)] : [];
    } catch { return []; }
  });
  return { provider: result.provider, league: SOURCES[sport].league, sport, date: isoDate, season, retrievedAt: result.retrievedAt, cached: result.cached, games };
}

export const providerFeeds = SOURCES;

export async function getBasketballTempo(season,teamIds) {
 try {
  const result=await getJson('basketball',`/stats/team/season?season=${encodeURIComponent(season)}`,`tempo:${season}`);
  const rows=asArray(result.payload)||[];
  const directory=await getCollegeTeams('basketball');
  if(String(directory.season)!==String(season))return {status:'unavailable',reason:'Current D-I directory does not match season'};
  const ids=new Set(directory.teams.map(t=>String(t.id)));
  const eligible=[...new Map(rows.filter(r=>ids.has(String(r.teamId))&&number(r.games)>0&&number(r.pace)>0).map(r=>[String(r.teamId),r])).values()];
  const distribution=eligible.map(r=>number(r.pace));
  const byId=id=>{const r=eligible.find(x=>String(x.teamId)===String(id));return r?{pace:r.pace,games:r.games,...unitRating(number(r.pace),distribution)}:null;};
  return {status:eligible.length>=10?'available':'insufficient_data',source:'CBBD /stats/team/season · unfiltered season pace per 40 minutes',retrievedAt:result.retrievedAt,coverage:eligible.length,directorySize:ids.size,complete:eligible.length===ids.size,A:byId(teamIds[0]),B:byId(teamIds[1])};
 } catch(e) {return {status:'unavailable',reason:'Provider tempo feed unavailable or access denied'};}
}
export async function getBasketballBehavior(a,b,cutoff) {
 const side=async (team,opponent)=>{
  const selected=selectComparable(team.games.filter(g=>Date.parse(g.date)<Date.parse(cutoff)),opponent.teamRank);
  const samples=await Promise.all(selected.map(async g=>{
   const meta={gameId:g.gameId,opponent:g.opponent,opponentRank:g.opponentRank ?? null,targetRank:opponent.teamRank,proxy:Number.isInteger(g.opponentRank)&&Number.isInteger(opponent.teamRank)?(g.opponentRank<opponent.teamRank?'stronger':g.opponentRank>opponent.teamRank?'weaker':'equal'):'rank unavailable'};
   try{const result=await getJson('basketball',`/plays/game/${encodeURIComponent(g.gameId)}`,`plays:${g.gameId}`);return {...meta,...analyzePlays(result.payload,g,team.teamId)};}catch(e){return {...meta,status:'unavailable'};}
  }));
  const available=samples.filter(s=>s.status==='available').length;
  return {targetRank:opponent.teamRank,available,samples,status:available>=2?'available':'sparse',selection:'Up to three recent completed games; available national rank is used only to order contextual comparables and never to exclude a game'};
 };
 const [A,B]=await Promise.all([side(a,b),side(b,a)]);return {A,B,source:'CBBD /plays/game/{gameId}',note:'Descriptive play-by-play behavior, separate from box-score variance model.'};
}
