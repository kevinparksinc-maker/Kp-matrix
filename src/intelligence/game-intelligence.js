// Additive game-intelligence summaries built from the existing Monte Carlo run.
// These are model frequencies, not calibrated real-game probabilities.
const round = value => Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
const pct = (count, trials) => trials > 0 ? round((count / trials) * 100) : null;

const MARGIN_BANDS = [
  { key: "1–3", min: 1, max: 3 },
  { key: "4–6", min: 4, max: 6 },
  { key: "7–9", min: 7, max: 9 },
  { key: "10–14", min: 10, max: 14 },
  { key: "15+", min: 15, max: Infinity }
];

function unavailable(reason, coverage = null) {
  return {
    status: "insufficient_data",
    reason,
    coverage,
    limitations: [
      "Model frequencies are not calibrated real-game probabilities.",
      "The underlying Monte Carlo engine simulates regulation only and does not model overtime or late-game strategy."
    ]
  };
}

export function buildGameIntelligence(monteCarlo, { totalLine = null } = {}) {
  if (monteCarlo?.status !== "available" || !Array.isArray(monteCarlo.jointOutcomes) || !Number.isFinite(monteCarlo.trials) || monteCarlo.trials <= 0) {
    return unavailable(monteCarlo?.reason || "A complete Monte Carlo distribution is not available.", monteCarlo?.coverage || null);
  }

  const outcomes = monteCarlo.jointOutcomes.filter(row =>
    Number.isFinite(row.total) && Number.isFinite(row.margin) &&
    Number.isFinite(row.count) && row.count >= 0
  );
  const representedTrials = outcomes.reduce((sum, row) => sum + row.count, 0);
  if (!outcomes.length || representedTrials !== monteCarlo.trials) {
    return unavailable("The joint outcome distribution is incomplete; no probabilities are displayed.", monteCarlo.coverage || null);
  }

  const countWhere = predicate => outcomes.reduce((sum, row) => sum + (predicate(row) ? row.count : 0), 0);
  const marginBands = MARGIN_BANDS.map(band => ({
    band: band.key,
    teamA: countWhere(row => row.margin >= band.min && row.margin <= band.max),
    teamB: countWhere(row => row.margin <= -band.min && row.margin >= -band.max)
  })).map(row => ({
    ...row,
    teamAPct: pct(row.teamA, monteCarlo.trials),
    teamBPct: pct(row.teamB, monteCarlo.trials)
  }));
  const ties = countWhere(row => row.margin === 0);
  const total = {
    projected: round(monteCarlo.total?.mean),
    p10: round(monteCarlo.total?.p10),
    p90: round(monteCarlo.total?.p90),
    line: Number.isFinite(totalLine) ? totalLine : null,
    difference: Number.isFinite(totalLine) && Number.isFinite(monteCarlo.total?.mean)
      ? round(monteCarlo.total.mean - totalLine) : null,
    overPct: Number.isFinite(totalLine) ? pct(countWhere(row => row.total > totalLine), monteCarlo.trials) : null,
    underPct: Number.isFinite(totalLine) ? pct(countWhere(row => row.total < totalLine), monteCarlo.trials) : null,
    pushPct: Number.isFinite(totalLine) ? pct(countWhere(row => row.total === totalLine), monteCarlo.trials) : null
  };

  const segments = Array.isArray(monteCarlo.segments) ? monteCarlo.segments : [];
  const half = (start, end) => {
    const rows = segments.slice(start, end);
    if (rows.length !== end - start || rows.some(row => !Number.isFinite(row.A) || !Number.isFinite(row.B))) return null;
    return {
      teamA: round(rows.reduce((sum, row) => sum + row.A, 0)),
      teamB: round(rows.reduce((sum, row) => sum + row.B, 0)),
      total: round(rows.reduce((sum, row) => sum + row.A + row.B, 0))
    };
  };
  const firstHalf = half(0, 5);
  const secondHalf = half(5, 10);
  const coverage = monteCarlo.coverage || { A: null, B: null };
  const sparse = [coverage.A, coverage.B].some(value => !Number.isFinite(value) || value < 10);

  return {
    status: "available",
    trials: monteCarlo.trials,
    representedTrials,
    coverage,
    dataQuality: sparse ? "limited_sample" : "sample_available",
    score: {
      teamA: round(monteCarlo.scoreA?.mean),
      teamB: round(monteCarlo.scoreB?.mean),
      projectedMarginA: round(monteCarlo.margin?.mean)
    },
    marginBands,
    tiePct: pct(ties, monteCarlo.trials),
    total,
    halves: {
      method: "Model-derived regulation segments grouped into two 20-minute halves; not observed historical half splits.",
      first: firstHalf,
      second: secondHalf,
      secondHalfTotalChange: firstHalf && secondHalf ? round(secondHalf.total - firstHalf.total) : null
    },
    warnings: [
      ...(sparse ? ["Fewer than ten complete paired historical box scores for at least one team; treat the distribution as especially uncertain."] : []),
      "The model frequencies are descriptive simulation outputs, not calibrated probabilities or betting recommendations.",
      "The existing opposing-stat-50-50-v1 baseline is unchanged."
    ]
  };
}
