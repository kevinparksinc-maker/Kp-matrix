import { evaluateOverUnder, parseClockSeconds, REGULATION } from '../gameday/calculations.js';
import { getPublicLiveScoreboard } from './espn.js';

const CACHE_MS = 30 * 1000;
const cache = new Map();
const inFlight = new Map();

const KBL_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; RawNumbers/0.8)',
  Accept: 'application/json',
  TeamCode: '00',
  Channel: 'WEB',
  Origin: 'https://www.kbl.or.kr',
  Referer: 'https://www.kbl.or.kr/'
};

// Verified official KBL team codes -> English names (native Korean name kept as subtitle).
const KBL_ENGLISH_NAMES = Object.freeze({
  '06': 'Suwon KT Sonicboom',
  '10': 'Ulsan Hyundai Mobis Phoebus',
  '16': 'Wonju DB Promy',
  '35': 'Seoul Samsung Thunders',
  '50': 'Changwon LG Sakers',
  '55': 'Seoul SK Knights',
  '60': 'Busan KCC Egis',
  '64': 'Daegu KOGAS Pegasus',
  '66': 'Goyang Sono Skygunners',
  '70': 'Anyang JungKwanJang Red Boosters'
});

// Verified official B.League B1 club logo slugs -> English names (native Japanese kept as subtitle).
const BLEAGUE_ENGLISH_NAMES = Object.freeze({
  ac: 'Altiri Chiba',
  an: 'Akita Northern Happinets',
  at: 'Alvark Tokyo',
  bw: 'Shinshu Brave Warriors',
  cj: 'Chiba Jets',
  gc: 'Gunma Crane Thunders',
  hd: 'Hiroshima Dragonflies',
  ir: 'Ibaraki Robots',
  kb: 'Kawasaki Brave Thunders',
  kh: 'Kyoto Hannaryz',
  lh: 'Levanga Hokkaido',
  ls: 'Shiga Lakes',
  ns: 'Kobe Storks',
  nv: 'Nagasaki Velca',
  oe: 'Osaka Evessa',
  rg: 'Ryukyu Golden Kings',
  se: 'Sendai 89ers',
  sg: 'Saga Ballooners',
  sm: 'SeaHorses Mikawa',
  sr: 'Sun Rockers Shibuya',
  ss: 'Shimane Susanoo Magic',
  tg: 'Toyama Grouses',
  ub: 'Utsunomiya Brex',
  yb: 'Yokohama B-Corsairs'
});

const toNum = value => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

function validDateOnly(isoDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || ''))) return false;
  const [y, m, d] = String(isoDate).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function defaultIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function seasonYearForEuro(isoDate) {
  const [y, m] = isoDate.split('-').map(Number);
  return m >= 7 ? y : y - 1;
}

async function cachedCall(key, ttlMs, fn) {
  const now = Date.now();
  if (cache.has(key) && now - cache.get(key).at < ttlMs) return cache.get(key).value;
  if (inFlight.has(key)) return inFlight.get(key);
  const p = (async () => {
    const value = await fn();
    cache.set(key, { at: Date.now(), value });
    return value;
  })();
  inFlight.set(key, p);
  try { return await p; }
  finally { if (inFlight.get(key) === p) inFlight.delete(key); }
}

function safeHttps(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' ? u.href : null;
  } catch { return null; }
}

function attachOverUnder(game) {
  const cfg = REGULATION[game.sport] || { minutes: game.regulationMinutes || 40 };
  const line = game.odds?.overUnder ?? null;
  const overtime = Boolean(game.overtime || (cfg.periods && toNum(game.period) > cfg.periods) || /\b(ot|overtime)\b/i.test(`${game.statusText || ''}`));
  const elapsed = game.elapsedMinutes ?? null;
  const ou = evaluateOverUnder({
    awayScore: game.awayTeam?.score,
    homeScore: game.homeTeam?.score,
    elapsedMinutes: elapsed,
    regulationMinutes: cfg.minutes,
    line,
    status: game.status,
    overtime
  });
  return {
    ...game,
    regulationMinutes: cfg.minutes,
    overtime,
    overUnder: ou
  };
}

// =========================================================================
// 1. European League: EuroLeague + EuroCup (official public v2 JSON API)
// =========================================================================
async function fetchEuroCompetition(code, label, isoDate) {
  const seasonYear = seasonYearForEuro(isoDate);
  const seasonCode = `${code}${seasonYear}`;
  const url = `https://api-live.euroleague.net/v2/competitions/${code}/seasons/${seasonCode}/games`;
  const retrievedAt = new Date().toISOString();
  const payload = await cachedCall(`euro:${code}:${seasonCode}`, 60 * 1000, async () => {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'RawNumbers/0.8' },
      signal: AbortSignal.timeout(9000)
    });
    if (!res.ok) throw new Error(`${label} returned HTTP ${res.status}.`);
    return res.json();
  });

  const rows = (Array.isArray(payload?.data) ? payload.data : []).filter(g => {
    const d1 = String(g.date || '').slice(0, 10);
    const d2 = String(g.utcDate || '').slice(0, 10);
    return d1 === isoDate || d2 === isoDate;
  });

  const nowMs = Date.now();
  const games = await Promise.all(rows.map(async g => {
    const homeScore = toNum(g.local?.score);
    const awayScore = toNum(g.road?.score);
    const hasScore = (homeScore !== null && homeScore > 0) || (awayScore !== null && awayScore > 0);
    const tipMs = Date.parse(g.utcDate || g.date || '');
    let status = g.played ? 'final' : hasScore ? 'live' : (Number.isFinite(tipMs) && nowMs >= tipMs && nowMs - tipMs < 4 * 3600 * 1000 ? 'live' : 'upcoming');
    let period = null;
    let clock = null;
    let elapsedMinutes = status === 'final' ? 40 : null;
    let liveHome = status === 'upcoming' ? null : homeScore;
    let liveAway = status === 'upcoming' ? null : awayScore;
    let statusText = status === 'final' ? 'Final' : status === 'live' ? 'Live' : 'Scheduled';
    let overtime = false;

    const partialsLocal = g.local?.partials || {};
    const partialsRoad = g.road?.partials || {};
    const scoreByPeriod = [1, 2, 3, 4]
      .map(q => ({ period: q, away: toNum(partialsRoad[`partials${q}`]), home: toNum(partialsLocal[`partials${q}`]) }))
      .filter(p => (p.away ?? 0) > 0 || (p.home ?? 0) > 0);

    // For live or recently started games, pull the lightweight official Header JSON for exact quarter & clock.
    if (status === 'live' && g.gameCode != null) {
      try {
        const hdr = await cachedCall(`euro-hdr:${seasonCode}:${g.gameCode}`, 20 * 1000, async () => {
          const r = await fetch(`https://live.euroleague.net/api/Header?gamecode=${encodeURIComponent(g.gameCode)}&seasoncode=${encodeURIComponent(seasonCode)}`, {
            headers: { Accept: 'application/json', 'User-Agent': 'RawNumbers/0.8' },
            signal: AbortSignal.timeout(5000)
          });
          if (!r.ok) return null;
          return r.json();
        });
        if (hdr) {
          const hA = toNum(hdr.ScoreA);
          const hB = toNum(hdr.ScoreB);
          if (hA !== null) liveHome = hA;
          if (hB !== null) liveAway = hB;
          const q = toNum(hdr.Quarter);
          const remSec = parseClockSeconds(hdr.RemainingPartialTime);
          if (hdr.Live === true) {
            status = 'live';
            if (q && q >= 1) {
              period = q;
              overtime = q > 4;
              if (overtime) {
                elapsedMinutes = 40;
                statusText = `OT${q - 4}${hdr.RemainingPartialTime ? ` · ${hdr.RemainingPartialTime}` : ''}`;
              } else {
                const secLeft = remSec !== null ? Math.min(600, Math.max(0, remSec)) : 0;
                elapsedMinutes = Math.max(0, Math.min(40, (q - 1) * 10 + (10 - secLeft / 60)));
                statusText = `Q${q}${hdr.RemainingPartialTime ? ` · ${hdr.RemainingPartialTime}` : ''}`;
              }
            }
            clock = hdr.RemainingPartialTime || null;
          } else if (hdr.Live === false && ((liveHome ?? 0) > 0 || (liveAway ?? 0) > 0) && hdr.Quarter === '') {
            status = 'final';
            elapsedMinutes = 40;
            statusText = 'Final';
          }
        }
      } catch {
        // Keep base v2 data if Header temporarily fails.
      }
    }

    return attachOverUnder({
      id: `${code}-${g.gameCode ?? g.id}`,
      sport: code === 'E' ? 'euroleague' : 'eurocup',
      leagueGroup: 'europe',
      league: label,
      provider: 'EuroLeague Official Public API',
      startsAt: Number.isFinite(tipMs) ? new Date(tipMs).toISOString() : null,
      status,
      statusText,
      period,
      clock,
      elapsedMinutes,
      overtime,
      homeTeam: {
        id: String(g.local?.club?.code || ''),
        name: g.local?.club?.name || g.local?.club?.abbreviatedName || 'Home',
        abbreviation: g.local?.club?.tvCode || g.local?.club?.code || null,
        score: status === 'upcoming' ? null : liveHome,
        logo: safeHttps(g.local?.club?.images?.crest)
      },
      awayTeam: {
        id: String(g.road?.club?.code || ''),
        name: g.road?.club?.name || g.road?.club?.abbreviatedName || 'Away',
        abbreviation: g.road?.club?.tvCode || g.road?.club?.code || null,
        score: status === 'upcoming' ? null : liveAway,
        logo: safeHttps(g.road?.club?.images?.crest)
      },
      venue: g.venue?.name || null,
      odds: null,
      scoreByPeriod: scoreByPeriod.length ? scoreByPeriod : null,
      retrievedAt
    });
  }));

  return games;
}

export async function getEuropeanScoreboard(isoDate = defaultIsoDate()) {
  const [elRes, ecRes] = await Promise.allSettled([
    fetchEuroCompetition('E', 'EuroLeague', isoDate),
    fetchEuroCompetition('U', 'EuroCup', isoDate)
  ]);
  const games = [
    ...(elRes.status === 'fulfilled' ? elRes.value : []),
    ...(ecRes.status === 'fulfilled' ? ecRes.value : [])
  ];
  const errors = [
    elRes.status === 'rejected' ? `EuroLeague: ${elRes.reason?.message || 'unavailable'}` : null,
    ecRes.status === 'rejected' ? `EuroCup: ${ecRes.reason?.message || 'unavailable'}` : null
  ].filter(Boolean);
  return {
    available: elRes.status === 'fulfilled' || ecRes.status === 'fulfilled',
    leagueGroup: 'europe',
    label: 'European League (EuroLeague & EuroCup)',
    source: 'EuroLeague Official Public API',
    games,
    error: errors.length ? errors.join(' · ') : null,
    retrievedAt: new Date().toISOString()
  };
}

// =========================================================================
// 2. Korean League: KBL (official public api.kbl.or.kr JSON)
// =========================================================================
function parseKblClock(game) {
  const qRaw = String(game.playingQuarter || '').trim().toUpperCase();
  if (Number(game.isEnded) === 1 || qRaw === 'X') {
    return { status: 'final', statusText: 'Final', period: null, clock: null, elapsedMinutes: 40, overtime: false };
  }
  if (Number(game.isStarted) !== 1) {
    const startStr = String(game.gameStart || '');
    const hhmm = startStr.length === 4 ? `${startStr.slice(0, 2)}:${startStr.slice(2)}` : '';
    return { status: 'upcoming', statusText: hhmm ? `${hhmm} KST` : 'Scheduled', period: null, clock: null, elapsedMinutes: null, overtime: false };
  }
  // Live KBL playingQuarter examples: "1Q", "2Q", "3Q", "4Q", "OT1", "H"
  if (/^(HT|HALF|H)$/.test(qRaw)) {
    return { status: 'live', statusText: 'Halftime', period: 2, clock: '0:00', elapsedMinutes: 20, overtime: false };
  }
  const qMatch = qRaw.match(/(\d)/);
  if (/OT/.test(qRaw)) {
    const n = qMatch ? Number(qMatch[1]) : 1;
    return { status: 'live', statusText: `OT${n}`, period: 4 + n, clock: null, elapsedMinutes: 40, overtime: true };
  }
  if (qMatch) {
    const q = Number(qMatch[1]);
    return { status: 'live', statusText: `Q${q} Live`, period: q, clock: null, elapsedMinutes: Math.min(40, (q - 1) * 10 + 5), overtime: false };
  }
  return { status: 'live', statusText: 'Live', period: null, clock: null, elapsedMinutes: null, overtime: false };
}

export async function getKblScoreboard(isoDate = defaultIsoDate()) {
  const compact = isoDate.replaceAll('-', '');
  const retrievedAt = new Date().toISOString();
  try {
    const payload = await cachedCall(`kbl:${compact}`, CACHE_MS, async () => {
      const res = await fetch(`https://api.kbl.or.kr/match/list?fromDate=${compact}&toDate=${compact}`, {
        headers: KBL_HEADERS,
        signal: AbortSignal.timeout(9000)
      });
      if (!res.ok) throw new Error(`KBL feed returned HTTP ${res.status}.`);
      return res.json();
    });
    const list = Array.isArray(payload) ? payload : [];
    const games = list.map(g => {
      const st = parseKblClock(g);
      const start = String(g.gameStart || '0000').padStart(4, '0');
      const isoStart = `${isoDate}T${start.slice(0, 2)}:${start.slice(2)}:00+09:00`;
      const startsAt = Number.isFinite(Date.parse(isoStart)) ? new Date(isoStart).toISOString() : null;
      const tH = String(g.tcodeH || '').padStart(2, '0');
      const tA = String(g.tcodeA || '').padStart(2, '0');
      return attachOverUnder({
        id: `KBL-${g.gmkey || g.gameNo}`,
        sport: 'kbl',
        leagueGroup: 'korea',
        league: 'Korean League · KBL',
        provider: 'KBL Official Public API',
        startsAt,
        status: st.status,
        statusText: st.statusText,
        period: st.period,
        clock: st.clock,
        elapsedMinutes: st.elapsedMinutes,
        clockEstimated: st.status === 'live' && st.clock === null,
        overtime: st.overtime,
        homeTeam: {
          id: tH,
          name: KBL_ENGLISH_NAMES[tH] || g.tnameFH || g.tnameH || 'Home',
          nativeName: g.tnameFH || g.tnameH || null,
          abbreviation: (g.logoH || '').toUpperCase() || null,
          score: st.status === 'upcoming' ? null : toNum(g.scoreH),
          logo: null
        },
        awayTeam: {
          id: tA,
          name: KBL_ENGLISH_NAMES[tA] || g.tnameFA || g.tnameA || 'Away',
          nativeName: g.tnameFA || g.tnameA || null,
          abbreviation: (g.logoA || '').toUpperCase() || null,
          score: st.status === 'upcoming' ? null : toNum(g.scoreA),
          logo: null
        },
        venue: g.stadiumnameEn || g.stadiumnameF || null,
        odds: null,
        scoreByPeriod: null,
        retrievedAt
      });
    });
    return {
      available: true,
      leagueGroup: 'korea',
      label: 'Korean League (KBL)',
      source: 'KBL Official Public API',
      games,
      error: null,
      retrievedAt
    };
  } catch (err) {
    return {
      available: false,
      leagueGroup: 'korea',
      label: 'Korean League (KBL)',
      source: 'KBL Official Public API',
      games: [],
      error: err.message || 'KBL public feed unavailable.',
      retrievedAt
    };
  }
}

// =========================================================================
// 3. Japan League: B.League B1 (official bleague.jp schedule HTML parser)
// =========================================================================
function decodeEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export async function getBLeagueScoreboard(isoDate = defaultIsoDate()) {
  const [y, m, d] = isoDate.split('-');
  const retrievedAt = new Date().toISOString();
  try {
    const html = await cachedCall(`bleague:${isoDate}`, CACHE_MS, async () => {
      const url = `https://www.bleague.jp/schedule/?tab=1&year=${Number(y)}&mon=${Number(m)}&day=${Number(d)}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RawNumbers/0.8)', Accept: 'text/html' },
        signal: AbortSignal.timeout(9000)
      });
      if (!res.ok) throw new Error(`B.League schedule returned HTTP ${res.status}.`);
      return res.text();
    });

    const b1Start = html.indexOf('id="schedule-b1"');
    const slice = b1Start >= 0 ? html.slice(b1Start) : html;
    const ulEnd = slice.indexOf('</ul>');
    const section = ulEnd >= 0 ? slice.slice(0, ulEnd) : slice;
    const cards = section.split(/<li class="list-item" id="/).slice(1);

    const games = cards.map(chunk => {
      const id = chunk.match(/^(\d+)"/)?.[1];
      if (!id) return null;
      const homeLogoMatch = chunk.match(/class="team home"[\s\S]*?\/logo\/\d+\/s\/([a-z0-9_]+)\.png"[^>]*alt="([^"]*)"/i);
      const awayLogoMatch = chunk.match(/class="team away"[\s\S]*?\/logo\/\d+\/s\/([a-z0-9_]+)\.png"[^>]*alt="([^"]*)"/i);
      const homeSlug = (homeLogoMatch?.[1] || '').toLowerCase();
      const awaySlug = (awayLogoMatch?.[1] || '').toLowerCase();
      const homeJp = decodeEntities(homeLogoMatch?.[2] || chunk.match(/class="team home"[\s\S]*?<span class="team-name">([^<]+)<\/span>/i)?.[1] || 'Home');
      const awayJp = decodeEntities(awayLogoMatch?.[2] || chunk.match(/class="team away"[\s\S]*?<span class="team-name">([^<]+)<\/span>/i)?.[1] || 'Away');
      const homeScore = toNum(chunk.match(/home-score[^>]*>\s*<span>(\d+)<\/span>/i)?.[1]);
      const awayScore = toNum(chunk.match(/away-score[^>]*>\s*<span>(\d+)<\/span>/i)?.[1]);
      const timeMatch = chunk.match(/<span>(\d{1,2}:\d{2})<\/span>/);
      const tipTime = timeMatch?.[1] || null;
      const isoStart = tipTime ? `${isoDate}T${tipTime.padStart(5, '0')}:00+09:00` : null;
      const startsAt = isoStart && Number.isFinite(Date.parse(isoStart)) ? new Date(isoStart).toISOString() : null;
      const stateText = decodeEntities(chunk.match(/class="info-scorestate"[\s\S]*?<\/div>/i)?.[0]?.replace(/<[^>]+>/g, ' ') || '');
      const hasScores = homeScore !== null && awayScore !== null;
      const isFinal = /試合終了|FINAL|レポート/i.test(stateText) || (chunk.includes('click_schedule_report') && hasScores);
      const isLive = !isFinal && (/LIVE|試合速報|Q\d|ハーフ|HT|OT/i.test(stateText) || (hasScores && !chunk.includes('click_schedule_highlights')));
      const status = isFinal ? 'final' : isLive ? 'live' : 'upcoming';
      const qMatch = stateText.match(/(\d)\s*Q/i);
      const isHT = /ハーフ|HT/i.test(stateText);
      const isOT = /OT|延長/i.test(stateText);
      const period = isHT ? 2 : isOT ? 5 : qMatch ? Number(qMatch[1]) : null;
      const elapsedMinutes = status === 'final' ? 40 : isHT ? 20 : isOT ? 40 : qMatch ? Math.min(40, (Number(qMatch[1]) - 1) * 10 + 5) : null;
      const statusText = status === 'final'
        ? 'Final'
        : isHT
          ? 'Halftime'
          : isOT
            ? 'OT Live'
            : qMatch
              ? `Q${qMatch[1]} Live`
              : status === 'live'
                ? 'Live'
                : tipTime
                  ? `${tipTime} JST`
                  : 'Scheduled';
      const homeLogoUrl = chunk.match(/class="team home"[\s\S]*?<img src="(https:\/\/[^"]+)"/i)?.[1] || null;
      const awayLogoUrl = chunk.match(/class="team away"[\s\S]*?<img src="(https:\/\/[^"]+)"/i)?.[1] || null;

      return attachOverUnder({
        id: `BL-${id}`,
        sport: 'bleague',
        leagueGroup: 'japan',
        league: 'Japan League · B.League B1',
        provider: 'B.League Official Public Schedule',
        startsAt,
        status,
        statusText,
        period,
        clock: null,
        elapsedMinutes,
        clockEstimated: status === 'live' && !isHT,
        overtime: isOT,
        homeTeam: {
          id: homeSlug || homeJp,
          name: BLEAGUE_ENGLISH_NAMES[homeSlug] || homeJp,
          nativeName: homeJp,
          abbreviation: homeSlug ? homeSlug.toUpperCase() : null,
          score: status === 'upcoming' ? null : homeScore,
          logo: safeHttps(homeLogoUrl)
        },
        awayTeam: {
          id: awaySlug || awayJp,
          name: BLEAGUE_ENGLISH_NAMES[awaySlug] || awayJp,
          nativeName: awayJp,
          abbreviation: awaySlug ? awaySlug.toUpperCase() : null,
          score: status === 'upcoming' ? null : awayScore,
          logo: safeHttps(awayLogoUrl)
        },
        venue: null,
        odds: null,
        scoreByPeriod: null,
        retrievedAt
      });
    }).filter(Boolean);

    return {
      available: true,
      leagueGroup: 'japan',
      label: 'Japan League (B.League B1)',
      source: 'B.League Official Public Schedule',
      games,
      error: null,
      retrievedAt
    };
  } catch (err) {
    return {
      available: false,
      leagueGroup: 'japan',
      label: 'Japan League (B.League B1)',
      source: 'B.League Official Public Schedule',
      games: [],
      error: err.message || 'B.League public schedule unavailable.',
      retrievedAt
    };
  }
}

// =========================================================================
// 4. Unified ESPN wrapper for NBA + College (Men's)
// =========================================================================
function mapEspnBoardToOverUnder(board, leagueGroup, leagueLabel) {
  const all = [
    ...(board?.groups?.live || []),
    ...(board?.groups?.upcoming || []),
    ...(board?.groups?.final || [])
  ];
  return all.map(g => attachOverUnder({
    id: `${leagueGroup.toUpperCase()}-${g.id}`,
    rawId: g.id,
    sport: g.sport,
    leagueGroup,
    league: leagueLabel || g.league,
    provider: g.provider || 'ESPN Public Scoreboard',
    startsAt: g.startsAt,
    status: g.status,
    statusText: g.statusText,
    period: g.period,
    clock: g.clock,
    elapsedMinutes: g.liveMetrics?.elapsedRegulationMinutes ?? null,
    overtime: g.liveMetrics?.projectionType === 'regulation_pace_projection_unavailable_during_overtime',
    homeTeam: g.homeTeam,
    awayTeam: g.awayTeam,
    venue: g.venue,
    odds: g.odds,
    sosComparison: g.sosComparison || null,
    scoreByPeriod: g.scoreByPeriod,
    retrievedAt: g.retrievedAt
  }));
}

async function fetchEspnWomenCollege(isoDate) {
  const compact = isoDate.replaceAll('-', '');
  const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/womens-college-basketball/scoreboard?dates=${compact}&groups=50&limit=100`;
  const retrievedAt = new Date().toISOString();
  const payload = await cachedCall(`espn-wcb:${isoDate}`, CACHE_MS, async () => {
    const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'RawNumbers/0.8' }, signal: AbortSignal.timeout(9000) });
    if (!res.ok) throw new Error(`Women's college scoreboard returned HTTP ${res.status}.`);
    return res.json();
  });
  const events = Array.isArray(payload?.events) ? payload.events : [];
  return events.map(ev => {
    const comp = ev.competitions?.[0] || {};
    const competitors = comp.competitors || [];
    const home = competitors.find(c => c.homeAway === 'home') || competitors[0];
    const away = competitors.find(c => c.homeAway === 'away') || competitors[1];
    const type = ev.status?.type || {};
    const state = String(type.state || '').toLowerCase();
    const status = state === 'in' ? 'live' : state === 'post' || type.completed ? 'final' : 'upcoming';
    const period = toNum(ev.status?.period);
    const clock = ev.status?.displayClock || null;
    const clockSec = toNum(ev.status?.clock) ?? parseClockSeconds(clock);
    const halftime = /halftime/i.test(String(type.detail || type.shortDetail || ''));
    const overtime = Boolean(period && period > 4);
    let elapsedMinutes = status === 'final' ? 40 : null;
    if (status === 'live') {
      if (halftime) elapsedMinutes = 20;
      else if (overtime) elapsedMinutes = 40;
      else if (period && clockSec !== null) elapsedMinutes = Math.max(0, Math.min(40, (period - 1) * 10 + (10 - Math.min(600, Math.max(0, clockSec)) / 60)));
    }
    const rawOdds = Array.isArray(comp.odds) ? comp.odds.find(o => o && o.overUnder != null) : null;
    const overUnder = rawOdds ? toNum(rawOdds.overUnder) : null;
    const maxPeriods = Math.max(home?.linescores?.length || 0, away?.linescores?.length || 0);
    const parsedPeriods = maxPeriods > 0
      ? Array.from({ length: maxPeriods }, (_, idx) => ({
          period: idx + 1,
          away: toNum(away?.linescores?.[idx]?.value ?? away?.linescores?.[idx]?.displayValue),
          home: toNum(home?.linescores?.[idx]?.value ?? home?.linescores?.[idx]?.displayValue)
        }))
      : null;
    const scoreByPeriod = parsedPeriods && parsedPeriods.some(p => p.away !== null || p.home !== null) ? parsedPeriods : null;
    return attachOverUnder({
      id: `WCB-${ev.id}`,
      rawId: String(ev.id),
      sport: 'wcb',
      leagueGroup: 'college',
      league: "College · NCAA Women's",
      provider: 'ESPN Public Scoreboard',
      startsAt: ev.date && Number.isFinite(Date.parse(ev.date)) ? new Date(ev.date).toISOString() : null,
      status,
      statusText: String(type.shortDetail || type.detail || status),
      period: period && period >= 1 ? period : null,
      clock,
      elapsedMinutes,
      overtime,
      homeTeam: {
        id: String(home?.team?.id || ''),
        name: home?.team?.displayName || home?.team?.shortDisplayName || 'Home',
        abbreviation: home?.team?.abbreviation || null,
        score: status === 'upcoming' ? null : toNum(home?.score),
        logo: safeHttps(home?.team?.logo || home?.team?.logos?.[0]?.href)
      },
      awayTeam: {
        id: String(away?.team?.id || ''),
        name: away?.team?.displayName || away?.team?.shortDisplayName || 'Away',
        abbreviation: away?.team?.abbreviation || null,
        score: status === 'upcoming' ? null : toNum(away?.score),
        logo: safeHttps(away?.team?.logo || away?.team?.logos?.[0]?.href)
      },
      venue: comp.venue?.fullName || null,
      odds: overUnder !== null && overUnder > 0 ? { overUnder, details: rawOdds.details || null, provider: rawOdds.provider?.name || 'ESPN odds' } : null,
      scoreByPeriod,
      retrievedAt
    });
  });
}

export async function getAllOverUnderBoard({ isoDate = defaultIsoDate(), league = 'all' } = {}) {
  const date = validDateOnly(isoDate) ? isoDate : defaultIsoDate();
  const scope = String(league || 'all').toLowerCase();
  const want = name => scope === 'all' || scope === name;

  const tasks = [];
  if (want('nba')) {
    tasks.push((async () => {
      try {
        const board = await getPublicLiveScoreboard('nba', date);
        return { key: 'nba', label: 'NBA', available: true, source: board.source, games: mapEspnBoardToOverUnder(board, 'nba', 'NBA'), error: null };
      } catch (e) {
        return { key: 'nba', label: 'NBA', available: false, source: 'ESPN Public Scoreboard', games: [], error: e.message };
      }
    })());
  }
  if (want('college')) {
    tasks.push((async () => {
      const [men, women] = await Promise.allSettled([
        getPublicLiveScoreboard('basketball', date),
        fetchEspnWomenCollege(date)
      ]);
      const menGames = men.status === 'fulfilled' ? mapEspnBoardToOverUnder(men.value, 'college', "College · NCAA Men's") : [];
      const womenGames = women.status === 'fulfilled' ? women.value : [];
      return {
        key: 'college',
        label: 'College (NCAA M/W)',
        available: men.status === 'fulfilled' || women.status === 'fulfilled',
        source: 'ESPN Public Scoreboard',
        games: [...menGames, ...womenGames],
        error: [men.status === 'rejected' ? men.reason?.message : null, women.status === 'rejected' ? women.reason?.message : null].filter(Boolean).join(' · ') || null
      };
    })());
  }
  if (want('europe')) {
    tasks.push((async () => {
      const eu = await getEuropeanScoreboard(date);
      return { key: 'europe', label: eu.label, available: eu.available, source: eu.source, games: eu.games, error: eu.error };
    })());
  }
  if (want('korea')) {
    tasks.push((async () => {
      const kr = await getKblScoreboard(date);
      return { key: 'korea', label: kr.label, available: kr.available, source: kr.source, games: kr.games, error: kr.error };
    })());
  }
  if (want('japan')) {
    tasks.push((async () => {
      const jp = await getBLeagueScoreboard(date);
      return { key: 'japan', label: jp.label, available: jp.available, source: jp.source, games: jp.games, error: jp.error };
    })());
  }

  const results = await Promise.all(tasks);
  const rankStatus = { live: 0, upcoming: 1, final: 2 };
  const games = results
    .flatMap(r => r.games)
    .sort((a, b) => {
      const sa = rankStatus[a.status] ?? 3;
      const sb = rankStatus[b.status] ?? 3;
      if (sa !== sb) return sa - sb;
      if (a.status === 'final') return Date.parse(b.startsAt || 0) - Date.parse(a.startsAt || 0);
      return Date.parse(a.startsAt || 0) - Date.parse(b.startsAt || 0);
    });

  const leagues = Object.fromEntries(results.map(r => [r.key, {
    label: r.label,
    available: r.available,
    source: r.source,
    total: r.games.length,
    live: r.games.filter(g => g.status === 'live').length,
    upcoming: r.games.filter(g => g.status === 'upcoming').length,
    final: r.games.filter(g => g.status === 'final').length,
    error: r.error
  }]));

  return {
    available: results.some(r => r.available),
    date,
    league: scope,
    retrievedAt: new Date().toISOString(),
    refreshSeconds: 30,
    totals: {
      all: games.length,
      live: games.filter(g => g.status === 'live').length,
      upcoming: games.filter(g => g.status === 'upcoming').length,
      final: games.filter(g => g.status === 'final').length
    },
    leagues,
    games,
    notice: 'Live & final scores come directly from free public league feeds (ESPN, EuroLeague, KBL, B.League). Over/Under calls reflect simple regulation pace vs. posted or entered line — never fabricated odds or guaranteed outcomes.'
  };
}
