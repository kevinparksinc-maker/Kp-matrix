const number = value => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export const FORMULA = 'Projected Stat = Offensive Stat − ((Offensive Stat − Opposing Defensive Allowance) ÷ 2)';

export function projectedStat(offensiveStat, opposingDefensiveAllowance) {
  const offense = number(offensiveStat);
  const defense = number(opposingDefensiveAllowance);
  if (offense === null || defense === null) return null;
  return offense - ((offense - defense) / 2);
}

export function round(value) {
  return value === null || !Number.isFinite(value) ? null : Math.round(value * 100) / 100;
}

export function calculateRows({ sport, teamAName = 'Team A', teamBName = 'Team B', rows = [] }) {
  if (!['football', 'basketball'].includes(sport)) {
    throw Object.assign(new Error('Choose football or basketball.'), { status: 400 });
  }
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 50) {
    throw Object.assign(new Error('Enter at least one corresponding statistic.'), { status: 400 });
  }
  const calculatedRows = rows.map((row, index) => {
    const label = String(row?.label || '').trim();
    if (!label) throw Object.assign(new Error(`Statistic ${index + 1} needs a name.`), { status: 400 });
    const offenseA = number(row.offenseA);
    const defenseB = number(row.defenseB);
    const offenseB = number(row.offenseB);
    const defenseA = number(row.defenseA);
    if ([offenseA, defenseB, offenseB, defenseA].some(value => value === null)) {
      throw Object.assign(new Error(`Enter all four values for ${label}.`), { status: 400 });
    }
    const projectionA = projectedStat(offenseA, defenseB);
    const projectionB = projectedStat(offenseB, defenseA);
    const difference = projectionA - projectionB;
    return {
      key: String(row.key || label.toLowerCase().replace(/[^a-z0-9]+/g, '-')),
      label,
      unit: String(row.unit || 'stat units'),
      offenseA: round(offenseA),
      defenseB: round(defenseB),
      offenseB: round(offenseB),
      defenseA: round(defenseA),
      projectionA: round(projectionA),
      projectionB: round(projectionB),
      differential: round(difference),
      advantage: Math.abs(difference) < 0.005 ? 'Tie' : difference > 0 ? teamAName : teamBName
    };
  });
  const scoreRow = calculatedRows.find(row => row.key === 'points' || /points|score|scoring/i.test(row.label));
  const scoreA = scoreRow?.projectionA ?? null;
  const scoreB = scoreRow?.projectionB ?? null;
  return {
    sport,
    teams: { A: teamAName, B: teamBName },
    rows: calculatedRows,
    score: {
      A: scoreA,
      B: scoreB,
      winner: scoreA === null || scoreB === null ? null : Math.abs(scoreA - scoreB) < 0.005 ? 'Tie' : scoreA > scoreB ? teamAName : teamBName,
      margin: scoreA === null || scoreB === null ? null : round(Math.abs(scoreA - scoreB)),
      total: scoreA === null || scoreB === null ? null : round(scoreA + scoreB)
    },
    formula: FORMULA
  };
}
