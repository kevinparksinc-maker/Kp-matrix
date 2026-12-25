// Pure, deterministic Stage 2 box score math & strict "as-of-date" team aggregation.
// Missing fields remain null and are never coerced to zero.

import { getLeagueConfigById } from '../leagues.js';

export const POSSESSION_FORMULA_VERSION = 'oliver-basketball-0.475-v1';
export const FREE_THROW_POSSESSION_FACTOR = 0.475;

const toNum = v => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const round2 = v => (v === null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const round3 = v => (v === null || !Number.isFinite(v) ? null : Math.round(v * 1000) / 1000);

export function validDateOnly(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return false;
  const [y, m, d] = String(date).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Exact Dean Oliver basketball possession estimate:
 *   Possessions = FGA - ORB + TOV + 0.475 * FTA
 * Returns null if any component is missing.
 */
export function computeOliverPossessions({ fga, orb, turnovers, fta }) {
  const _fga = toNum(fga);
  const _orb = toNum(orb);
  const _tov = toNum(turnovers);
  const _fta = toNum(fta);
  if (_fga === null || _orb === null || _tov === null || _fta === null) return null;
  const poss = _fga - _orb + _tov + FREE_THROW_POSSESSION_FACTOR * _fta;
  return poss > 0 ? round2(poss) : null;
}

/**
 * Offensive or defensive efficiency (points per 100 possessions).
 */
export function computeEfficiency({ points, possessions }) {
  const pts = toNum(points);
  const poss = toNum(possessions);
  if (pts === null || poss === null || poss <= 0) return null;
  return round2((pts / poss) * 100);
}

/**
 * Enrich a pair of normalized opponent box-score rows with possessions & efficiency.
 */
export function enrichGamePair(rowA, rowB) {
  const possA = computeOliverPossessions(rowA);
  const possB = computeOliverPossessions(rowB);
  const a = {
    ...rowA,
    pointsAllowed: toNum(rowB.points),
    possessions: possA,
    oppPossessions: possB,
    offEff: computeEfficiency({ points: rowA.points, possessions: possA }),
    defEff: computeEfficiency({ points: rowB.points, possessions: possB }),
    possessionFormulaVersion: POSSESSION_FORMULA_VERSION
  };
  const b = {
    ...rowB,
    pointsAllowed: toNum(rowA.points),
    possessions: possB,
    oppPossessions: possA,
    offEff: computeEfficiency({ points: rowB.points, possessions: possB }),
    defEff: computeEfficiency({ points: rowA.points, possessions: possA }),
    possessionFormulaVersion: POSSESSION_FORMULA_VERSION
  };
  return [a, b];
}

function sumField(rows, key) {
  let sum = 0;
  let count = 0;
  for (const r of rows) {
    const n = toNum(r[key]);
    if (n !== null) {
      sum += n;
      count++;
    }
  }
  return { sum, count };
}

function ratioPct(numVal, denVal) {
  if (numVal === null || denVal === null || denVal <= 0) return null;
  return round2((numVal / denVal) * 100);
}

/**
 * Strictly aggregate completed box-score rows where gameDate < asOfDate.
 * Guarantees ZERO same-day or future leakage for backtesting and live pregame analysis.
 */
export function aggregateAsOfTeamStats(rows = [], { asOfDate, leagueId = null, window = 'season' } = {}) {
  if (!validDateOnly(asOfDate)) {
    throw Object.assign(new Error('asOfDate must be a valid YYYY-MM-DD calendar date.'), { status: 400 });
  }
  const leagueCfg = leagueId ? getLeagueConfigById(leagueId) : null;
  const regMinutes = leagueCfg?.regulationMinutes ?? 40;

  let excludedFutureGames = 0;
  let excludedIncompleteGames = 0;
  const eligible = [];

  for (const r of rows) {
    if (!r?.completed) {
      excludedIncompleteGames++;
      continue;
    }
    const gDate = String(r.gameDate || '').slice(0, 10);
    if (!validDateOnly(gDate) || gDate >= asOfDate) {
      excludedFutureGames++;
      continue;
    }
    eligible.push(r);
  }

  eligible.sort((a, b) => {
    const cmp = String(b.gameDate).localeCompare(String(a.gameDate));
    if (cmp !== 0) return cmp;
    return Date.parse(b.startsAt || 0) - Date.parse(a.startsAt || 0);
  });

  const windowLimit = window === 'last3' ? 3 : window === 'last5' ? 5 : eligible.length;
  const selected = eligible.slice(0, windowLimit);
  const games = selected.length;

  const dataGaps = [];
  if (!games) {
    dataGaps.push('no_completed_box_scores_before_as_of_date');
    return {
      leagueId,
      regulationMinutes: regMinutes,
      asOfDate,
      window,
      games: 0,
      eligibleGamesBeforeWindow: eligible.length,
      excludedFutureGames,
      excludedIncompleteGames,
      lastGameDate: null,
      possessionFormulaVersion: POSSESSION_FORMULA_VERSION,
      averages: null,
      totals: null,
      efficiency: null,
      shooting: null,
      dataGaps
    };
  }

  const pts = sumField(selected, 'points');
  const ptsAllowed = sumField(selected, 'pointsAllowed');
  const fgm = sumField(selected, 'fgm');
  const fga = sumField(selected, 'fga');
  const twoPm = sumField(selected, 'twoPm');
  const twoPa = sumField(selected, 'twoPa');
  const threePm = sumField(selected, 'threePm');
  const threePa = sumField(selected, 'threePa');
  const ftm = sumField(selected, 'ftm');
  const fta = sumField(selected, 'fta');
  const orb = sumField(selected, 'orb');
  const drb = sumField(selected, 'drb');
  const trb = sumField(selected, 'trb');
  const ast = sumField(selected, 'assists');
  const stl = sumField(selected, 'steals');
  const blk = sumField(selected, 'blocks');
  const tov = sumField(selected, 'turnovers');
  const fouls = sumField(selected, 'fouls');
  const poss = sumField(selected, 'possessions');
  const oppPoss = sumField(selected, 'oppPossessions');
  const mins = sumField(selected, 'minutes');

  const avg = s => (s.count > 0 ? round2(s.sum / s.count) : null);

  // Totals-weighted efficiency (more accurate than unweighted mean of game efficiencies).
  const offEff = poss.count > 0 && poss.sum > 0 && pts.count === poss.count
    ? round2((pts.sum / poss.sum) * 100)
    : (() => {
        const gameEffs = selected.map(r => toNum(r.offEff)).filter(v => v !== null);
        return gameEffs.length ? round2(gameEffs.reduce((a, b) => a + b, 0) / gameEffs.length) : null;
      })();

  const defEff = oppPoss.count > 0 && oppPoss.sum > 0 && ptsAllowed.count === oppPoss.count
    ? round2((ptsAllowed.sum / oppPoss.sum) * 100)
    : (() => {
        const gameEffs = selected.map(r => toNum(r.defEff)).filter(v => v !== null);
        return gameEffs.length ? round2(gameEffs.reduce((a, b) => a + b, 0) / gameEffs.length) : null;
      })();

  const netEff = offEff !== null && defEff !== null ? round2(offEff - defEff) : null;
  const pacePerReg = poss.count > 0 && mins.count === poss.count && mins.sum > 0
    ? round2((poss.sum / mins.sum) * regMinutes)
    : avg(poss);

  const efgPct = fgm.count > 0 && threePm.count === fgm.count && fga.count === fgm.count && fga.sum > 0
    ? round2(((fgm.sum + 0.5 * threePm.sum) / fga.sum) * 100)
    : null;

  const tsDen = fga.count > 0 && fta.count === fga.count ? 2 * (fga.sum + 0.44 * fta.sum) : null;
  const tsPct = tsDen && tsDen > 0 && pts.count === fga.count ? round2((pts.sum / tsDen) * 100) : null;

  if (poss.count < games) dataGaps.push('missing_possessions_some_games');
  if (oppPoss.count < games) dataGaps.push('missing_opponent_possessions_some_games');
  if (twoPa.count < games) dataGaps.push('missing_two_point_splits_some_games');

  return {
    leagueId,
    regulationMinutes: regMinutes,
    asOfDate,
    window,
    games,
    eligibleGamesBeforeWindow: eligible.length,
    excludedFutureGames,
    excludedIncompleteGames,
    lastGameDate: selected[0].gameDate,
    possessionFormulaVersion: POSSESSION_FORMULA_VERSION,
    averages: {
      points: avg(pts),
      pointsAllowed: avg(ptsAllowed),
      possessions: avg(poss),
      oppPossessions: avg(oppPoss),
      pacePerReg,
      fgm: avg(fgm),
      fga: avg(fga),
      twoPm: avg(twoPm),
      twoPa: avg(twoPa),
      threePm: avg(threePm),
      threePa: avg(threePa),
      ftm: avg(ftm),
      fta: avg(fta),
      orb: avg(orb),
      drb: avg(drb),
      trb: avg(trb),
      assists: avg(ast),
      steals: avg(stl),
      blocks: avg(blk),
      turnovers: avg(tov),
      fouls: avg(fouls),
      minutes: avg(mins)
    },
    totals: {
      points: pts.count ? pts.sum : null,
      pointsAllowed: ptsAllowed.count ? ptsAllowed.sum : null,
      possessions: poss.count ? round2(poss.sum) : null,
      oppPossessions: oppPoss.count ? round2(oppPoss.sum) : null,
      fgm: fgm.count ? fgm.sum : null,
      fga: fga.count ? fga.sum : null,
      threePm: threePm.count ? threePm.sum : null,
      threePa: threePa.count ? threePa.sum : null,
      ftm: ftm.count ? ftm.sum : null,
      fta: fta.count ? fta.sum : null,
      orb: orb.count ? orb.sum : null,
      drb: drb.count ? drb.sum : null,
      turnovers: tov.count ? tov.sum : null
    },
    efficiency: {
      offEff,
      defEff,
      netEff,
      turnoverRate: poss.count > 0 && tov.count === poss.count ? ratioPct(tov.sum, poss.sum) : null,
      freeThrowRate: fga.count > 0 && fta.count === fga.count ? round3(fta.sum / fga.sum) : null,
      assistToTurnover: tov.count > 0 && ast.count === tov.count && tov.sum > 0 ? round2(ast.sum / tov.sum) : null
    },
    shooting: {
      fgPct: fgm.count && fga.count === fgm.count ? ratioPct(fgm.sum, fga.sum) : null,
      twoPtPct: twoPm.count && twoPa.count === twoPm.count ? ratioPct(twoPm.sum, twoPa.sum) : null,
      threePtPct: threePm.count && threePa.count === threePm.count ? ratioPct(threePm.sum, threePa.sum) : null,
      ftPct: ftm.count && fta.count === ftm.count ? ratioPct(ftm.sum, fta.sum) : null,
      efgPct,
      tsPct
    },
    dataGaps
  };
}
