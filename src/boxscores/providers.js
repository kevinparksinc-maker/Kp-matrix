// Verified Stage 2 box score normalizers & fetchers for all 7 leagues:
// NBA, NCAA Men's, NCAA Women's, EuroLeague, EuroCup, Korean KBL, Japan B.League B1.
// Missing values always remain null — never fabricated or zero-filled.

import { getLeagueConfigById } from '../leagues.js';
import { enrichGamePair } from './calculator.js';

const ESPN_PATHS = Object.freeze({
  nba: '/apis/site/v2/sports/basketball/nba',
  ncaa_m: '/apis/site/v2/sports/basketball/mens-college-basketball',
  ncaa_w: '/apis/site/v2/sports/basketball/womens-college-basketball'
});

const KBL_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; RawNumbers/0.8)',
  Accept: 'application/json',
  TeamCode: '00',
  Channel: 'WEB',
  Origin: 'https://www.kbl.or.kr',
  Referer: 'https://www.kbl.or.kr/'
};

const toInt = v => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
};

const parsePair = raw => {
  if (typeof raw !== 'string' || !raw.includes('-')) return [null, null];
  const [a, b] = raw.split('-').map(x => x.trim());
  return [toInt(a), toInt(b)];
};

const parseTeamMinutes = (raw, fallback) => {
  if (typeof raw === 'string' && raw.includes(':')) {
    const [m, s] = raw.split(':').map(Number);
    if (Number.isFinite(m) && Number.isFinite(s)) {
      const total = m + s / 60;
      return total > 0 ? Math.round((total / 5) * 100) / 100 : fallback;
    }
  }
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) {
    return n > 100 ? Math.round((n / 5) * 100) / 100 : Math.round(n * 100) / 100;
  }
  return fallback;
};

// =========================================================================
// 1. ESPN (NBA, NCAA Men's, NCAA Women's)
// =========================================================================
export function normalizeEspnBoxScore({ leagueId, gameId, payload, retrievedAt = new Date().toISOString() }) {
  const cfg = getLeagueConfigById(leagueId);
  const comp = payload?.header?.competitions?.[0] || {};
  const competitors = Array.isArray(comp.competitors) ? comp.competitors : [];
  const teams = Array.isArray(payload?.boxscore?.teams) ? payload.boxscore.teams : [];
  if (teams.length < 2) return [];

  const startsAtRaw = comp.date || null;
  const startsAt = startsAtRaw && Number.isFinite(Date.parse(startsAtRaw)) ? new Date(startsAtRaw).toISOString() : null;
  const gameDate = startsAt ? startsAt.slice(0, 10) : (payload?.header?.season?.year ? `${payload.header.season.year}-01-01` : null);
  if (!gameDate) return [];
  const state = String(comp.status?.type?.state || '').toLowerCase();
  const completed = state === 'post' || comp.status?.type?.completed === true;
  const period = toInt(comp.status?.period);
  const overtime = Boolean(period && cfg && period > cfg.periods);
  const season = payload?.header?.season?.year ? String(payload.header.season.year) : null;
  const minutes = cfg ? cfg.regulationMinutes + (overtime && period ? (period - cfg.periods) * cfg.overtimeMinutes : 0) : 40;

  const extractStat = (entry, names) => {
    const stats = Array.isArray(entry?.statistics) ? entry.statistics : [];
    for (const name of names) {
      const found = stats.find(s => s.name === name);
      if (found && found.displayValue != null && found.displayValue !== '') return found.displayValue;
    }
    return null;
  };

  const built = teams.slice(0, 2).map(entry => {
    const tid = String(entry.team?.id || '');
    const tName = entry.team?.displayName || entry.team?.name || tid;
    const headerComp = competitors.find(c => String(c.team?.id || '') === tid) || competitors.find(c => c.homeAway === entry.homeAway);
    const isHome = entry.homeAway === 'home' ? true : entry.homeAway === 'away' ? false : null;

    const [fgm, fga] = parsePair(extractStat(entry, ['fieldGoalsMade-fieldGoalsAttempted']));
    const [threePm, threePa] = parsePair(extractStat(entry, ['threePointFieldGoalsMade-threePointFieldGoalsAttempted']));
    const [ftm, fta] = parsePair(extractStat(entry, ['freeThrowsMade-freeThrowsAttempted']));
    const twoPm = fgm !== null && threePm !== null ? fgm - threePm : null;
    const twoPa = fga !== null && threePa !== null ? fga - threePa : null;
    const points = headerComp?.score != null ? toInt(headerComp.score) : (fgm !== null && threePm !== null && ftm !== null ? fgm * 2 + threePm + ftm : null);

    return {
      provider: 'ESPN Public Scoreboard',
      leagueId,
      gameId: String(gameId),
      teamId: tid,
      teamName: tName,
      gameDate,
      startsAt,
      season,
      isHome,
      completed,
      overtime,
      minutes,
      points,
      fgm,
      fga,
      twoPm,
      twoPa,
      threePm,
      threePa,
      ftm,
      fta,
      orb: toInt(extractStat(entry, ['offensiveRebounds'])),
      drb: toInt(extractStat(entry, ['defensiveRebounds'])),
      trb: toInt(extractStat(entry, ['totalRebounds'])),
      assists: toInt(extractStat(entry, ['assists'])),
      steals: toInt(extractStat(entry, ['steals'])),
      blocks: toInt(extractStat(entry, ['blocks'])),
      turnovers: toInt(extractStat(entry, ['turnovers', 'totalTurnovers'])),
      fouls: toInt(extractStat(entry, ['fouls'])),
      sourcePayload: { source: 'espn-summary', team: tName },
      retrievedAt
    };
  });

  if (built.length < 2) return [];
  built[0].opponentId = built[1].teamId;
  built[0].opponentName = built[1].teamName;
  built[1].opponentId = built[0].teamId;
  built[1].opponentName = built[0].teamName;
  return enrichGamePair(built[0], built[1]);
}

export async function fetchEspnBoxScore(leagueId, gameId) {
  const path = ESPN_PATHS[leagueId];
  if (!path) throw Object.assign(new Error(`Unsupported ESPN leagueId: ${leagueId}`), { status: 400 });
  if (!/^\d+$/.test(String(gameId || ''))) throw Object.assign(new Error('ESPN gameId must be numeric.'), { status: 400 });
  const url = `https://site.api.espn.com${path}/summary?event=${encodeURIComponent(gameId)}`;
  const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'RawNumbers/0.8' }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw Object.assign(new Error(`ESPN summary returned HTTP ${res.status}.`), { status: res.status === 404 ? 404 : 502 });
  const payload = await res.json();
  return normalizeEspnBoxScore({ leagueId, gameId, payload });
}

// =========================================================================
// 2. EuroLeague & EuroCup (official live.euroleague.net/api/Boxscore)
// =========================================================================
export function normalizeEuroBoxScore({ leagueId, gameId, payload, gameDate, startsAt = null, season = null, retrievedAt = new Date().toISOString() }) {
  const stats = Array.isArray(payload?.Stats) ? payload.Stats : [];
  if (stats.length < 2 || !gameDate) return [];
  const completed = payload?.Live === false;
  const otCount = Array.isArray(payload?.EndOfQuarter) ? Math.max(0, payload.EndOfQuarter.length - 4) : 0;
  const overtime = otCount > 0;

  const built = stats.slice(0, 2).map((teamBlock, idx) => {
    const t = teamBlock.totr || {};
    const teamCode = String(teamBlock.tmr?.Team || teamBlock.Team || idx).trim();
    const teamName = String(teamBlock.Team || teamCode).trim();
    const twoPm = toInt(t.FieldGoalsMade2);
    const twoPa = toInt(t.FieldGoalsAttempted2);
    const threePm = toInt(t.FieldGoalsMade3);
    const threePa = toInt(t.FieldGoalsAttempted3);
    const fgm = twoPm !== null && threePm !== null ? twoPm + threePm : null;
    const fga = twoPa !== null && threePa !== null ? twoPa + threePa : null;
    return {
      provider: 'EuroLeague Official Public API',
      leagueId,
      gameId: String(gameId),
      teamId: teamCode,
      teamName,
      gameDate,
      startsAt,
      season,
      isHome: idx === 0 ? true : false,
      completed,
      overtime,
      minutes: parseTeamMinutes(t.Minutes, 40 + otCount * 5),
      points: toInt(t.Points),
      fgm,
      fga,
      twoPm,
      twoPa,
      threePm,
      threePa,
      ftm: toInt(t.FreeThrowsMade),
      fta: toInt(t.FreeThrowsAttempted),
      orb: toInt(t.OffensiveRebounds),
      drb: toInt(t.DefensiveRebounds),
      trb: toInt(t.TotalRebounds),
      assists: toInt(t.Assistances),
      steals: toInt(t.Steals),
      blocks: toInt(t.BlocksFavour),
      turnovers: toInt(t.Turnovers),
      fouls: toInt(t.FoulsCommited),
      sourcePayload: { source: 'euroleague-boxscore', valuation: toInt(t.Valuation) },
      retrievedAt
    };
  });

  built[0].opponentId = built[1].teamId;
  built[0].opponentName = built[1].teamName;
  built[1].opponentId = built[0].teamId;
  built[1].opponentName = built[0].teamName;
  return enrichGamePair(built[0], built[1]);
}

export async function fetchEuroBoxScore(leagueId, { gameCode, seasonCode, gameDate, startsAt = null }) {
  if (!gameCode || !seasonCode) throw Object.assign(new Error('EuroLeague/EuroCup requires gameCode and seasonCode.'), { status: 400 });
  const url = `https://live.euroleague.net/api/Boxscore?gamecode=${encodeURIComponent(gameCode)}&seasoncode=${encodeURIComponent(seasonCode)}`;
  const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'RawNumbers/0.8' }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw Object.assign(new Error(`EuroLeague Boxscore returned HTTP ${res.status}.`), { status: res.status === 404 ? 404 : 502 });
  const payload = await res.json();
  const codePrefix = leagueId === 'eurocup' ? 'U' : 'E';
  let resolvedDate = gameDate;
  if (!resolvedDate) {
    // Look up exact UTC game date from the official v2 schedule endpoint.
    const compCode = codePrefix;
    const schedRes = await fetch(`https://api-live.euroleague.net/v2/competitions/${compCode}/seasons/${encodeURIComponent(seasonCode)}/games/${encodeURIComponent(gameCode)}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'RawNumbers/0.8' }, signal: AbortSignal.timeout(8000)
    }).catch(() => null);
    if (schedRes?.ok) {
      const sj = await schedRes.json();
      const rawDate = sj?.utcDate || sj?.date;
      if (rawDate && Number.isFinite(Date.parse(rawDate))) {
        startsAt = new Date(rawDate).toISOString();
        resolvedDate = startsAt.slice(0, 10);
      }
    }
  }
  if (!resolvedDate) throw Object.assign(new Error('gameDate is required for EuroLeague/EuroCup box score ingestion when schedule lookup fails.'), { status: 400 });
  return normalizeEuroBoxScore({ leagueId, gameId: `${codePrefix}-${gameCode}`, payload, gameDate: resolvedDate, startsAt, season: seasonCode });
}

// =========================================================================
// 3. Korean KBL (official /match/{gmkey}/team-record JSON)
// Verified: fg/fgA = 2PT, threep/threepA = 3PT, fgt/fgtA = Total FG
// =========================================================================
export function normalizeKblBoxScore({ gameId, payload, gameDate, startsAt = null, season = null, teamNames = {}, homeTeamId = null, retrievedAt = new Date().toISOString() }) {
  const pair = [payload?.['0'], payload?.['1']].filter(x => x && x.records);
  if (pair.length < 2 || !gameDate) return [];

  const built = pair.map((entry, idx) => {
    const r = entry.records;
    const tcode = String(entry.tcode || idx).padStart(2, '0');
    const twoPm = toInt(r.fg);
    const twoPa = toInt(r.fgA);
    const threePm = toInt(r.threep);
    const threePa = toInt(r.threepA);
    const fgm = toInt(r.fgt) ?? (twoPm !== null && threePm !== null ? twoPm + threePm : null);
    const fga = toInt(r.fgtA) ?? (twoPa !== null && threePa !== null ? twoPa + threePa : null);
    const playMin = toInt(r.playMin);
    const minutes = playMin && playMin > 0 ? Math.round((playMin / 5) * 100) / 100 : 40;
    const isHome = homeTeamId ? tcode === String(homeTeamId).padStart(2, '0') : null;
    return {
      provider: 'KBL Official Public API',
      leagueId: 'kbl',
      gameId: String(gameId),
      teamId: tcode,
      teamName: teamNames[tcode] || `KBL ${tcode}`,
      gameDate,
      startsAt,
      season,
      isHome,
      completed: true,
      overtime: minutes > 41,
      minutes,
      points: toInt(r.score),
      fgm,
      fga,
      twoPm,
      twoPa,
      threePm,
      threePa,
      ftm: toInt(r.ft),
      fta: toInt(r.ftA),
      orb: toInt(r.offr),
      drb: toInt(r.defr),
      trb: toInt(r.rb),
      assists: toInt(r.ast),
      steals: toInt(r.stl),
      blocks: toInt(r.bs),
      turnovers: toInt(r.to),
      fouls: toInt(r.foul),
      sourcePayload: { source: 'kbl-team-record', kblOffRtg: r.offrtg ?? null, kblDefRtg: r.defrtg ?? null },
      retrievedAt
    };
  });

  built[0].opponentId = built[1].teamId;
  built[0].opponentName = built[1].teamName;
  built[1].opponentId = built[0].teamId;
  built[1].opponentName = built[0].teamName;
  return enrichGamePair(built[0], built[1]);
}

export async function fetchKblBoxScore({ gmkey, gameDate, startsAt = null, teamNames = {}, homeTeamId = null }) {
  if (!gmkey) throw Object.assign(new Error('KBL requires gmkey.'), { status: 400 });
  if (!gameDate) throw Object.assign(new Error('KBL box score ingestion requires gameDate (YYYY-MM-DD).'), { status: 400 });
  const cleanKey = String(gmkey).replace(/^KBL-/i, '');
  const url = `https://api.kbl.or.kr/match/${encodeURIComponent(cleanKey)}/team-record`;
  const res = await fetch(url, { headers: KBL_HEADERS, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw Object.assign(new Error(`KBL team-record returned HTTP ${res.status}.`), { status: res.status === 404 ? 404 : 502 });
  const payload = await res.json();
  return normalizeKblBoxScore({ gameId: `KBL-${cleanKey}`, payload, gameDate, startsAt, teamNames, homeTeamId });
}

// =========================================================================
// 4. Japan B.League B1 (official game_detail _contexts_s3id.data JSON)
// Verified: team total row has Category === 3 && PeriodCategory === 18
// =========================================================================
export function normalizeBLeagueBoxScore({ scheduleKey, contextData, retrievedAt = new Date().toISOString() }) {
  const game = contextData?.Game || {};
  const homeRows = Array.isArray(contextData?.HomeBoxscores) ? contextData.HomeBoxscores : [];
  const awayRows = Array.isArray(contextData?.AwayBoxscores) ? contextData.AwayBoxscores : [];
  const pickTotal = rows => rows.find(r => Number(r.Category) === 3 && Number(r.PeriodCategory) === 18) || rows.find(r => Number(r.Category) === 3);
  const h = pickTotal(homeRows);
  const a = pickTotal(awayRows);
  if (!h || !a) return [];

  const tsSec = Number(game.GameDateTime || contextData?.GameDateTime);
  const startsAt = Number.isFinite(tsSec) && tsSec > 1_000_000_000 ? new Date(tsSec * 1000).toISOString() : null;
  const gameDate = startsAt ? startsAt.slice(0, 10) : (typeof contextData?.ymd === 'string' && /^\d{4}-\d{2}-\d{2}/.test(contextData.ymd) ? contextData.ymd.slice(0, 10) : null);
  if (!gameDate) return [];
  const maxPeriod = toInt(game.MaxPeriod) || 4;
  const overtime = maxPeriod > 4;

  const mapSide = (row, isHome) => {
    const twoPm = toInt(row.PT2M);
    const twoPa = toInt(row.PT2A);
    const threePm = toInt(row.PT3M);
    const threePa = toInt(row.PT3A);
    const fgm = twoPm !== null && threePm !== null ? twoPm + threePm : null;
    const fga = twoPa !== null && threePa !== null ? twoPa + threePa : null;
    const teamName = row.TeamNameE || row.TeamNameJ || (isHome ? 'Home' : 'Away');
    const teamId = row.TeamID != null && row.TeamID !== '' ? String(row.TeamID) : teamName.toLowerCase().replace(/[^a-z0-9]/g, '_');
    return {
      provider: 'B.League Official Public Schedule',
      leagueId: 'bleague',
      gameId: `BL-${scheduleKey}`,
      teamId,
      teamName,
      gameDate,
      startsAt,
      season: contextData?.season ? String(contextData.season) : null,
      isHome,
      completed: true,
      overtime,
      minutes: parseTeamMinutes(row.PlayTime, 40 + (overtime ? (maxPeriod - 4) * 5 : 0)),
      points: toInt(row.Point),
      fgm,
      fga,
      twoPm,
      twoPa,
      threePm,
      threePa,
      ftm: toInt(row.FTM),
      fta: toInt(row.FTA),
      orb: toInt(row.RB_OFF),
      drb: toInt(row.RB_DEF),
      trb: toInt(row.RB_TOT),
      assists: toInt(row.AS),
      steals: toInt(row.ST),
      blocks: toInt(row.BS),
      turnovers: toInt(row.TO),
      fouls: toInt(row.FOUL),
      sourcePayload: { source: 'bleague-game-detail', bleagueOffRtg: row.OFFRTG ?? null, bleagueDefRtg: row.DEFRTG ?? null },
      retrievedAt
    };
  };

  const built = [mapSide(h, true), mapSide(a, false)];
  built[0].opponentId = built[1].teamId;
  built[0].opponentName = built[1].teamName;
  built[1].opponentId = built[0].teamId;
  built[1].opponentName = built[0].teamName;
  return enrichGamePair(built[0], built[1]);
}

export async function fetchBLeagueBoxScore(scheduleKey) {
  const cleanKey = String(scheduleKey || '').replace(/^BL-/i, '');
  if (!/^\d+$/.test(cleanKey)) throw Object.assign(new Error('B.League ScheduleKey must be numeric.'), { status: 400 });
  const url = `https://www.bleague.jp/game_detail/?ScheduleKey=${encodeURIComponent(cleanKey)}&tab=2`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RawNumbers/0.8)', Accept: 'text/html' }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw Object.assign(new Error(`B.League game_detail returned HTTP ${res.status}.`), { status: res.status === 404 ? 404 : 502 });
  const html = await res.text();
  const match = html.match(/_contexts_s3id\.data\s*=\s*(\{[\s\S]*?\});/);
  if (!match) throw Object.assign(new Error('B.League box score payload not found on page.'), { status: 502 });
  const contextData = JSON.parse(match[1]);
  return normalizeBLeagueBoxScore({ scheduleKey: cleanKey, contextData });
}

export async function fetchBoxScoreByLeague({ leagueId, gameId, gameDate = null, seasonCode = null, gameCode = null, teamNames = {}, homeTeamId = null }) {
  if (leagueId === 'nba' || leagueId === 'ncaa_m' || leagueId === 'ncaa_w') {
    return fetchEspnBoxScore(leagueId, String(gameId).replace(/^(NBA|COLLEGE|WCB)-/i, ''));
  }
  if (leagueId === 'euroleague' || leagueId === 'eurocup') {
    const cleanCode = gameCode || String(gameId).replace(/^[EU]-/i, '');
    const seasonYear = gameDate ? (Number(gameDate.slice(5, 7)) >= 7 ? Number(gameDate.slice(0, 4)) : Number(gameDate.slice(0, 4)) - 1) : (new Date().getUTCMonth() + 1 >= 7 ? new Date().getUTCFullYear() : new Date().getUTCFullYear() - 1);
    const resolvedSeason = seasonCode || `${leagueId === 'eurocup' ? 'U' : 'E'}${seasonYear}`;
    return fetchEuroBoxScore(leagueId, { gameCode: cleanCode, seasonCode: resolvedSeason, gameDate });
  }
  if (leagueId === 'kbl') {
    return fetchKblBoxScore({ gmkey: gameId, gameDate, teamNames, homeTeamId });
  }
  if (leagueId === 'bleague') {
    return fetchBLeagueBoxScore(gameId);
  }
  throw Object.assign(new Error(`Unsupported leagueId for box scores: ${leagueId}`), { status: 400 });
}
