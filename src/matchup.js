import { monteCarloMatchup } from './montecarlo.js';
import { reconstructMatchup } from './reconstruction.js';
import { FORMULA, projectedStat, round } from './calculator.js';
import { compareStrengthOfSchedule } from './sos.js';
import { buildPositionalMatchupIntelligence } from './intelligence/positional-matchup.js';
import { buildLossPatternIntelligence } from './intelligence/loss-patterns.js';

const WINDOWS = { season: 'Season', last5: 'Last 5', last3: 'Last 3' };
const number = value => typeof value === 'number' && Number.isFinite(value) ? value : typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const pct = (made, attempted) => number(made) !== null && number(attempted) > 0 ? number(made) / number(attempted) * 100 : null;
const parseRate = value => {
  if (typeof value !== 'string') return null;
  const match = value.match(/^\s*(\d+(?:\.\d+)?)\s*[-/]\s*(\d+(?:\.\d+)?)\s*$/);
  return match && Number(match[2]) > 0 ? Number(match[1]) / Number(match[2]) * 100 : null;
};

const FOOTBALL = [
  ['points', 'Points', 'points/game', 'higher', (game, side) => side === 'for' ? game.points : game.opponentPoints, 'Producer'],
  ['passYards', 'Passing yards', 'yards/game', 'higher', (game, side, stats) => stats.netpassingyards ?? stats.passingyards, 'Producer'],
  ['rushYards', 'Rushing yards', 'yards/game', 'higher', (game, side, stats) => stats.rushingyards ?? stats.rushyards, 'Producer'],
  ['totalYards', 'Total yards', 'yards/game', 'higher', (game, side, stats) => stats.totalyards, 'Producer'],
  ['thirdDownPct', 'Third-down conversion', '%', 'higher', (game, side, stats) => parseRate(stats.thirddowneff), 'Controller'],
  ['fourthDownPct', 'Fourth-down conversion', '%', 'higher', (game, side, stats) => parseRate(stats.fourthdowneff), 'Controller'],
  ['turnovers', 'Turnovers committed / forced', 'per game · lower is better', 'lower', (game, side, stats) => stats.turnovers, 'Controller'],
  ['sacks', 'Sacks', 'per game', 'higher', (game, side, stats) => stats.sacks, 'Enforcer'],
  ['interceptions', 'Interceptions', 'per game', 'higher', (game, side, stats) => stats.interceptions, 'Enforcer'],
  ['passingTouchdowns', 'Passing touchdowns', 'per game', 'higher', (game, side, stats) => stats.passingtouchdowns, 'Producer'],
  ['rushingTouchdowns', 'Rushing touchdowns', 'per game', 'higher', (game, side, stats) => stats.rushingtouchdowns, 'Producer']
];

const BASKETBALL = [
  ['points', 'Points', 'points/game', 'higher', (game, side) => side === 'for' ? game.points : game.opponentPoints, 'Producer'],
  ['fieldGoalsMade', 'Field goals made', 'per game', 'higher', (game, side, stats) => stats.fieldGoals?.made, 'Producer'],
  ['fieldGoalsAttempted', 'Field-goal attempts', 'per game', 'higher', (game, side, stats) => stats.fieldGoals?.attempted, 'Producer'],
  ['fieldGoalPct', 'Field-goal percentage', '%', 'higher', (game, side, stats) => stats.fieldGoals?.pct ?? pct(stats.fieldGoals?.made, stats.fieldGoals?.attempted), 'Producer'],
  ['effectiveFgPct', 'Effective field-goal percentage', '%', 'higher', (game, side, stats) => stats.fourFactors?.effectiveFieldGoalPct, 'Producer'],
  ['twoPointMade', 'Two-pointers made', 'per game', 'higher', (game, side, stats) => stats.twoPointFieldGoals?.made, 'Producer'],
  ['twoPointAttempted', 'Two-point attempts', 'per game', 'higher', (game, side, stats) => stats.twoPointFieldGoals?.attempted, 'Producer'],
  ['twoPointPct', 'Two-point percentage', '%', 'higher', (game, side, stats) => stats.twoPointFieldGoals?.pct ?? pct(stats.twoPointFieldGoals?.made, stats.twoPointFieldGoals?.attempted), 'Producer'],
  ['threePointMade', 'Three-pointers made', 'per game', 'higher', (game, side, stats) => stats.threePointFieldGoals?.made, 'Producer'],
  ['threePointAttempted', 'Three-point attempts', 'per game', 'higher', (game, side, stats) => stats.threePointFieldGoals?.attempted, 'Producer'],
  ['threePointPct', 'Three-point percentage', '%', 'higher', (game, side, stats) => stats.threePointFieldGoals?.pct ?? pct(stats.threePointFieldGoals?.made, stats.threePointFieldGoals?.attempted), 'Producer'],
  ['freeThrowsMade', 'Free throws made', 'per game', 'higher', (game, side, stats) => stats.freeThrows?.made, 'Producer'],
  ['freeThrowsAttempted', 'Free-throw attempts', 'per game', 'higher', (game, side, stats) => stats.freeThrows?.attempted, 'Producer'],
  ['freeThrowPct', 'Free-throw percentage', '%', 'higher', (game, side, stats) => stats.freeThrows?.pct ?? pct(stats.freeThrows?.made, stats.freeThrows?.attempted), 'Producer'],
  ['possessions', 'Possessions / tempo', 'possessions/game', 'higher', (game, side, stats) => stats.possessions, 'Controller'],
  ['offensiveRebounds', 'Offensive rebounds', 'per game', 'higher', (game, side, stats) => stats.rebounds?.offensive, 'Controller'],
  ['offensiveReboundPct', 'Offensive-rebound percentage', '%', 'higher', (game, side, stats) => stats.fourFactors?.offensiveReboundPct, 'Controller'],
  ['defensiveRebounds', 'Defensive rebounds', 'per game', 'higher', (game, side, stats) => stats.rebounds?.defensive, 'Controller'],
  ['rebounds', 'Total rebounds', 'per game', 'higher', (game, side, stats) => stats.rebounds?.total, 'Controller'],
  ['assists', 'Assists', 'per game', 'higher', (game, side, stats) => stats.assists, 'Controller'],
  ['turnovers', 'Turnovers committed / forced', 'per game · lower is better', 'lower', (game, side, stats) => stats.turnovers?.total, 'Controller'],
  ['turnoverPct', 'Turnover percentage', '% · lower is better', 'lower', (game, side, stats) => stats.fourFactors?.turnoverRatio, 'Controller'],
  ['steals', 'Steals / defensive pressure', 'per game', 'higher', (game, side, stats) => stats.steals, 'Enforcer'],
  ['blocks', 'Blocks / defensive pressure', 'per game', 'higher', (game, side, stats) => stats.blocks, 'Enforcer'],
  ['fouls', 'Personal fouls', 'per game · lower is better', 'lower', (game, side, stats) => stats.fouls?.total, 'Enforcer'],
  ['pointsOffTurnovers', 'Points off turnovers', 'per game', 'higher', (game, side, stats) => stats.pointsOffTurnovers ?? stats.turnoverPoints, 'Producer'],
  ['fastBreakPoints', 'Fast-break points', 'per game', 'higher', (game, side, stats) => stats.fastBreakPoints, 'Producer'],
  ['pointsInPaint', 'Points in the paint', 'per game', 'higher', (game, side, stats) => stats.pointsInPaint, 'Producer'],
  ['extraScoringOpportunities', 'Extra scoring opportunities (ORB + opp. TO)', 'per game', 'higher', (game, side, stats) => {
    const opp = side === 'for' ? game.againstStats || {} : game.stats || {};
    const orb = number(stats.rebounds?.offensive);
    const oppTo = number(opp.turnovers?.total);
    return orb !== null && oppTo !== null ? orb + oppTo : null;
  }, 'Controller'],
  ['pointsPerPossession', 'Points per possession', 'points/poss.', 'higher', (game, side, stats) => {
    const points = side === 'for' ? game.points : game.opponentPoints;
    return number(points) !== null && number(stats.possessions) > 0 ? number(points) / number(stats.possessions) : null;
  }, 'Producer']
];

export function order(games = [], cutoff, historical = false) {
  const now = Date.parse(cutoff);
  if (!Number.isFinite(now)) throw new Error('Valid as-of cutoff required');
  const seen = new Set();
  return [...games].filter(game => {
    const timestamp = Date.parse(game.date || '');
    return game.status === 'completed' && Number.isFinite(timestamp) && timestamp < now && (!historical || (Number.isFinite(Date.parse(game.availableAt)) && Date.parse(game.availableAt) >= timestamp && Date.parse(game.availableAt) <= now));
  }).sort((a, b) => Date.parse(b.date || 0) - Date.parse(a.date || 0)).filter(g=>{if(!g.gameId||seen.has(String(g.gameId)))return false;seen.add(String(g.gameId));return true;});
}

function valueFor(game, side, accessor) {
  if (accessor.length < 3) return number(accessor(game, side));
  return number(accessor(game, side, side === 'for' ? game.stats || {} : game.againstStats || {}));
}

function summarize(games, metrics) {
  return Object.fromEntries(metrics.map(([key, , , , accessor]) => {
    const offense = games.map(game => valueFor(game, 'for', accessor));
    const allowance = games.map(game => valueFor(game, 'against', accessor));
    const availableOffense = offense.filter(value => value !== null);
    const availableAllowance = allowance.filter(value => value !== null);
    return [key, { offense: availableOffense.length ? mean(availableOffense) : null, allowance: availableAllowance.length ? mean(availableAllowance) : null, offenseGames: availableOffense.length, allowanceGames: availableAllowance.length }];
  }));
}

function buildRows(a, b, metrics) {
  return metrics.map(([key, label, unit, direction, accessor, category]) => {
    const offenseA = a[key].offense, defenseAllowedA = a[key].allowance;
    const offenseB = b[key].offense, defenseAllowedB = b[key].allowance;
    const projectionA = projectedStat(offenseA, defenseAllowedB);
    const projectionB = projectedStat(offenseB, defenseAllowedA);
    const rawDifferential = projectionA !== null && projectionB !== null ? projectionA - projectionB : null;
    const favorableDifferential = rawDifferential === null ? null : direction === 'lower' ? -rawDifferential : rawDifferential;
    const epsilon = 1e-6;
    const favoredTeam = favorableDifferential === null ? null : Math.abs(favorableDifferential) < epsilon ? 'TIE' : favorableDifferential > 0 ? 'A' : 'B';
    return { key, label, unit, direction, category, offenseA: round(offenseA), defenseAllowedA: round(defenseAllowedA), offenseB: round(offenseB), defenseAllowedB: round(defenseAllowedB), projectionA: round(projectionA), projectionB: round(projectionB), rawDifferential: round(rawDifferential), favorableDifferential: round(favorableDifferential), advantageMagnitude: round(favorableDifferential === null ? null : Math.abs(favorableDifferential)), favoredTeam, gapA: round(offenseA !== null && defenseAllowedB !== null ? offenseA - defenseAllowedB : null), gapB: round(offenseB !== null && defenseAllowedA !== null ? offenseB - defenseAllowedA : null), coverage: { offA: a[key].offenseGames, defA: a[key].allowanceGames, offB: b[key].offenseGames, defB: b[key].allowanceGames } };
  });
}

function categorySummary(rows, names) {
  return Object.fromEntries(['Producer', 'Controller', 'Enforcer'].map(category => {
    const eligible = rows.filter(row => row.category === category && row.favorableDifferential !== null);
    const independent = eligible.filter(row => ['pointsPerPossession','twoPointPct','threePointPct','freeThrowPct','offensiveReboundPct','turnoverPct','assists','steals','blocks','fouls','passYards','rushYards','thirdDownPct','fourthDownPct','turnovers','sacks','interceptions'].includes(row.key) && !(row.key==='turnovers' && eligible.some(r=>r.key==='turnoverPct')));
    const scaled = independent.map(row => { const scale = (Math.abs(row.projectionA)+Math.abs(row.projectionB))/2; return scale > 0 ? row.favorableDifferential/scale : 0; });
    const score = scaled.length ? 100*mean(scaled) : null;
    return [category, { winner: score === null ? null : Math.abs(score) < 1e-6 ? 'Tie' : score > 0 ? names.A : names.B, metrics: scaled.length, score: round(score), method: 'Mean signed relative difference (% of paired midpoint); descriptive, not national percentile' }];
  }));
}

function strength(games) { const ranks=games.map(g=>g.opponentRank).filter(r=>Number.isInteger(r)&&r>=1); return {games:games.length,rankedGames:ranks.length,averageNationalRank:round(mean(ranks)),bestNationalRank:ranks.length?Math.min(...ranks):null,weakestNationalRank:ranks.length?Math.max(...ranks):null}; }

export function compareTeamGames({ sport, teamA, teamB, retrievedAt = new Date().toISOString(), asOf, tempo, behavior }) {
  if (!['football', 'basketball'].includes(sport)) throw Object.assign(new Error('Choose NCAA FBS football or NCAA Division I men’s basketball.'), { status: 400 });
  const metrics = sport === 'football' ? FOOTBALL : BASKETBALL;
  const cutoff = asOf || retrievedAt;
  const gamesA = order(teamA.games, cutoff, Boolean(asOf)), gamesB = order(teamB.games, cutoff, Boolean(asOf));
  const windows = {};
  for (const [id, label] of Object.entries(WINDOWS)) {
    const sampleA = id === 'season' ? gamesA : gamesA.slice(0, id === 'last5' ? 5 : 3);
    const sampleB = id === 'season' ? gamesB : gamesB.slice(0, id === 'last5' ? 5 : 3);
    const summaryA = summarize(sampleA, metrics), summaryB = summarize(sampleB, metrics);
    const rows = buildRows(summaryA, summaryB, metrics);
    const points = rows.find(row => row.key === 'points');
    const enoughPointData = points.coverage.offA >= 3 && points.coverage.defB >= 3 && points.coverage.offB >= 3 && points.coverage.defA >= 3;
    const scoreARaw = enoughPointData ? projectedStat(summaryA.points.offense, summaryB.points.allowance) : null;
    const scoreBRaw = enoughPointData ? projectedStat(summaryB.points.offense, summaryA.points.allowance) : null;
    const scoreA = round(scoreARaw), scoreB = round(scoreBRaw);
    const reconstruction = sport === 'basketball' ? reconstructMatchup(sampleA, sampleB) : null;
    const baseline = { A: scoreA, B: scoreB, margin: round(scoreARaw !== null && scoreBRaw !== null ? scoreARaw - scoreBRaw : null), total: round(scoreARaw !== null && scoreBRaw !== null ? scoreARaw + scoreBRaw : null), method: FORMULA };
    const activeProjection = sport === 'basketball' ? reconstruction?.projection ?? { A:null,B:null,margin:null,total:null,method:'Reconstruction unavailable; midpoint shown separately' } : baseline;
    const strengthOfSchedule = compareStrengthOfSchedule({
      sport,
      teamAName: teamA.teamName || 'Team A',
      teamBName: teamB.teamName || 'Team B',
      teamASos: teamA.sos || null,
      teamBSos: teamB.sos || null,
      gamesA: sampleA,
      gamesB: sampleB,
      leagueContext: teamA.sosLeagueContext || teamB.sosLeagueContext || null,
      season: teamA.season || teamB.season || null,
      asOf: cutoff
    });
    windows[id] = {
      monteCarlo: sport === 'basketball' ? monteCarloMatchup(sampleA,sampleB) : null,
      sparseMidpointReference: { A: points.projectionA, B: points.projectionB, margin: round(points.projectionA !== null && points.projectionB !== null ? points.projectionA - points.projectionB : null), total: round(points.projectionA !== null && points.projectionB !== null ? points.projectionA + points.projectionB : null), coverage: points.coverage, status: enoughPointData ? 'available' : 'sparse_reference_only' },
      reconstruction, unfilteredGameCounts: asOf ? null : { A: (teamA.games||[]).filter(g=>g.status==='completed'&&Date.parse(g.date)<Date.parse(cutoff)).length, B: (teamB.games||[]).filter(g=>g.status==='completed'&&Date.parse(g.date)<Date.parse(cutoff)).length }, midpointBaseline: baseline, activeProjection,
      unfilteredReference: asOf ? null : { A: summarize((teamA.games||[]).filter(g=>g.status==='completed'&&Date.parse(g.date)<Date.parse(cutoff)).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).slice(0,id==='season'?undefined:id==='last5'?5:3),metrics), B: summarize((teamB.games||[]).filter(g=>g.status==='completed'&&Date.parse(g.date)<Date.parse(cutoff)).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).slice(0,id==='season'?undefined:id==='last5'?5:3),metrics) },
      opponentStrength: { A: strength(sampleA), B: strength(sampleB) },
      strengthOfSchedule,
      label,
      gameCounts: { A: sampleA.length, B: sampleB.length },
      rows,
      categories: categorySummary(rows, { A: teamA.teamName, B: teamB.teamName }),
      lossPatternIntelligence: buildLossPatternIntelligence({ sport, gamesA: sampleA, gamesB: sampleB, names: { A: teamA.teamName || 'Team A', B: teamB.teamName || 'Team B' } }),
      positionalMatchupIntelligence: buildPositionalMatchupIntelligence({
        sport,
        gamesA: sampleA,
        gamesB: sampleB,
        names: { A: teamA.teamName || 'Team A', B: teamB.teamName || 'Team B' }
      }),
      sample: { A: sampleA.length, B: sampleB.length, qualifyingRule: 'All completed provider-recorded games before the cutoff are eligible. National rank is optional descriptive context and never excludes a game.' },
      dataSource: teamA.provider,
      rankingSource: teamA.rankingSource || teamB.rankingSource || null,
      projection: activeProjection,
      assessment: activeProjection.A !== null && activeProjection.B !== null ? (sport==='basketball'?'reconstructed_scoring_available':'scoring_baseline_available') : 'insufficient_data'
    };
  }
  return { sport, provider: teamA.provider, league: teamA.league, season: teamA.season, retrievedAt, asOf: cutoff, tempo: asOf ? null : tempo ?? null, behavior: asOf ? null : behavior ?? null, teams: { A: { id: teamA.teamId, name: teamA.teamName }, B: { id: teamB.teamId, name: teamB.teamName } }, opponentStrength: windows.season.opponentStrength, strengthOfSchedule: windows.season.strengthOfSchedule, lossPatternIntelligence: windows.season.lossPatternIntelligence, windows, formula: FORMULA, disclaimer: 'Midpoint matrix is preserved as a comparison. Basketball activeProjection uses reconstructed scoring; missing data are not replaced with zero. Historical replay requires archived rankings and availability timestamps. Category balances are descriptive, not league ratings.' };
}
