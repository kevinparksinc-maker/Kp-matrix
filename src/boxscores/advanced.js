// Derived basketball quarter and positional summaries.
// Inputs must be normalized, provider-backed completed-game records.
// Missing values stay null; no synthetic defaults or cross-league pooling.

const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const numeric = value => finite(value) ? Number(value) : null;
const round = value => finite(value) ? Math.round(Number(value) * 100) / 100 : null;
const average = values => values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
const validDate = value => typeof value === 'string' && /^\\d{4}-\\d{2}-\\d{2}$/.test(value);

function eligibleGames(rows, asOfDate) {
  if (!validDate(asOfDate)) throw new TypeError('asOfDate must be YYYY-MM-DD.');
  return (Array.isArray(rows) ? rows : []).filter(row => row?.completed === true && validDate(row.gameDate) && row.gameDate < asOfDate).sort((a, b) => b.gameDate.localeCompare(a.gameDate));
}
function windows(rows, asOfDate) {
  const eligible = eligibleGames(rows, asOfDate);
  return { season: eligible, last5: eligible.slice(0, 5), last10: eligible.slice(0, 10) };
}
function summarizeQuarter(rows, periodCount) {
  const quarters = Array.from({ length: periodCount }, (_, index) => ({ period: index + 1, pointsFor: [], pointsAgainst: [] }));
  let gamesWithPeriodData = 0;
  for (const game of rows) {
    const periods = Array.isArray(game.periods) ? game.periods : [];
    if (periods.length < periodCount) continue;
    const complete = Array.from({ length: periodCount }, (_, index) => periods.find(item => Number(item.period) === index + 1)).every(period => numeric(period?.pointsFor) !== null && numeric(period?.pointsAgainst) !== null && numeric(period.pointsFor) >= 0 && numeric(period.pointsAgainst) >= 0);
    if (!complete) continue;
    gamesWithPeriodData++;
    for (let index = 0; index < periodCount; index++) {
      const period = periods.find(item => Number(item.period) === index + 1);
      quarters[index].pointsFor.push(Number(period.pointsFor));
      quarters[index].pointsAgainst.push(Number(period.pointsAgainst));
    }
  }
  return { gamesWithPeriodData, quarters: quarters.map(period => ({ period: period.period, pointsFor: average(period.pointsFor), pointsAgainst: average(period.pointsAgainst), scoringDifferential: average(period.pointsFor.map((value, index) => value - period.pointsAgainst[index])), sampleSize: period.pointsFor.length })) };
}
export function summarizeQuarterScoring(rows, { asOfDate, periodCount = 4 } = {}) {
  if (!Number.isInteger(periodCount) || periodCount < 2 || periodCount > 4) throw new TypeError('periodCount must be an integer from 2 through 4.');
  const selected = windows(rows, asOfDate);
  return { asOfDate, periodCount, windows: Object.fromEntries(Object.entries(selected).map(([name, games]) => [name, { eligibleGames: games.length, ...summarizeQuarter(games, periodCount) }])), note: 'Quarter averages include only games with complete period scoring. Missing period data is excluded, not treated as zero.' };
}

const POSITION_MAP = Object.freeze({ PG: 'guard', SG: 'guard', G: 'guard', SF: 'wing', PF: 'frontcourt', F: 'wing', C: 'center' });
function summarizePositions(rows) {
  const groups = new Map();
  for (const row of rows) { const role = POSITION_MAP[String(row.position || '').toUpperCase()]; if (!role) continue; if (!groups.has(role)) groups.set(role, []); groups.get(role).push(row); }
  return Object.fromEntries([...groups.entries()].map(([role, players]) => {
    const metric = key => { const values = players.map(player => numeric(player[key])).filter(value => value !== null && value >= 0); return { average: average(values), playerGameSamples: values.length }; };
    return [role, { points: metric('points'), rebounds: metric('rebounds'), assists: metric('assists'), threePointersMade: metric('threePointersMade'), minutes: metric('minutes'), playerGameSamples: players.length, distinctPlayers: new Set(players.map(player => String(player.playerId || '')).filter(Boolean)).size }];
  }));
}
function latestGameWindow(rows, limit) {
  const gameKeys = [];
  const seen = new Set();
  for (const row of rows) {
    const key = String(row.gameId || row.gameDate);
    if (!seen.has(key)) { seen.add(key); gameKeys.push(key); }
  }
  const selected = new Set(gameKeys.slice(0, limit));
  return rows.filter(row => selected.has(String(row.gameId || row.gameDate)));
}
export function summarizePositionalScoring(rows, { asOfDate } = {}) {
  if (!validDate(asOfDate)) throw new TypeError('asOfDate must be YYYY-MM-DD.');
  const eligible = (Array.isArray(rows) ? rows : []).filter(row => row?.completed === true && validDate(row.gameDate) && row.gameDate < asOfDate).sort((a, b) => b.gameDate.localeCompare(a.gameDate));
  const last5 = latestGameWindow(eligible, 5);
  const last10 = latestGameWindow(eligible, 10);
  const pack = selected => ({ eligibleGames: new Set(selected.map(row => String(row.gameId || row.gameDate))).size, playerGameSamples: selected.length, positions: summarizePositions(selected) });
  return { asOfDate, windows: { season: pack(eligible), last5: pack(last5), last10: pack(last10) }, note: 'Position groups use provider-declared primary positions. Hybrid or unknown positions are omitted until a verified role mapping is available.' };
}
