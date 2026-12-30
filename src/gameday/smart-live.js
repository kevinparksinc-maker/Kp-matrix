const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const round = value => finite(value) ? Math.round(Number(value) * 100) / 100 : null;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/**
 * Transparent live projection blend and pattern signals.
 * The margin curve is deliberately a small, disclosed heuristic—not a learned or
 * calibrated coefficient. It never overwrites the original pregame forecast.
 */
export function buildSmartLiveIntelligence({
  sport, homeScore, awayScore, elapsedMinutes, regulationMinutes,
  pregameHome, pregameAway, sportsbookLine = null, snapshots = []
} = {}) {
  const validScore = finite(homeScore) && finite(awayScore) && Number(homeScore) >= 0 && Number(awayScore) >= 0;
  const elapsed = finite(elapsedMinutes) ? Number(elapsedMinutes) : null;
  const regulation = finite(regulationMinutes) && Number(regulationMinutes) > 0 ? Number(regulationMinutes) : null;
  const preHome = finite(pregameHome) ? Number(pregameHome) : null;
  const preAway = finite(pregameAway) ? Number(pregameAway) : null;
  const preTotal = preHome !== null && preAway !== null ? preHome + preAway : null;
  const combined = validScore ? Number(homeScore) + Number(awayScore) : null;
  const rawPaceTotal = combined !== null && elapsed !== null && elapsed > 0 && regulation !== null ? combined / elapsed * regulation : null;
  const progress = elapsed !== null && regulation !== null ? clamp(elapsed / regulation, 0, 1) : null;
  const liveWeight = progress;
  const blendedTotal = rawPaceTotal !== null
    ? preTotal !== null && liveWeight !== null ? preTotal * (1 - liveWeight) + rawPaceTotal * liveWeight : rawPaceTotal
    : null;
  const margin = validScore ? Math.abs(Number(homeScore) - Number(awayScore)) : null;
  const remaining = elapsed !== null && regulation !== null ? Math.max(0, regulation - elapsed) : null;
  const basketball = ['basketball', 'wcb', 'nba', 'euroleague', 'eurocup', 'kbl', 'bleague'].includes(String(sport || '').toLowerCase());
  let marginAdjustment = 0;
  let marginSignal = 'No late-game margin adjustment';
  if (basketball && remaining !== null && margin !== null) {
    if (remaining <= 3 && margin <= 3) {
      marginAdjustment = 0.75;
      marginSignal = 'Close-game foul-risk scenario: +0.75 total points';
    } else if (remaining <= 3 && margin <= 7) {
      marginAdjustment = 0.4;
      marginSignal = 'Close-game foul-risk scenario: +0.40 total points';
    } else if (remaining <= 5 && margin >= 18) {
      marginAdjustment = -0.75;
      marginSignal = 'Blowout slowdown scenario: −0.75 total points';
    } else if (remaining <= 3 && margin >= 12) {
      marginAdjustment = -0.4;
      marginSignal = 'Blowout slowdown scenario: −0.40 total points';
    }
  }
  const adjustedTotal = blendedTotal !== null ? blendedTotal + marginAdjustment : null;

  const rows = (Array.isArray(snapshots) ? snapshots : []).map(row => {
    const intel = row?.payload?.liveIntelligence || row?.liveIntelligence || {};
    const game = row?.payload?.game || row?.game || {};
    const line = finite(row?.line) ? Number(row.line)
      : finite(intel.sportsbookLine) ? Number(intel.sportsbookLine)
      : finite(game?.odds?.overUnder) ? Number(game.odds.overUnder) : null;
    const time = finite(row?.elapsedMinutes) ? Number(row.elapsedMinutes)
      : finite(row?.observedElapsedMinutes) ? Number(row.observedElapsedMinutes)
      : finite(row?.payload?.checkpoint?.observedElapsedMinutes) ? Number(row.payload.checkpoint.observedElapsedMinutes) : null;
    const home = finite(row?.homeScore) ? Number(row.homeScore) : finite(game?.homeTeam?.score) ? Number(game.homeTeam.score) : null;
    const away = finite(row?.awayScore) ? Number(row.awayScore) : finite(game?.awayTeam?.score) ? Number(game.awayTeam.score) : null;
    return { time, home, away, line };
  }).filter(row => row.time !== null).sort((a, b) => a.time - b.time);
  const signals = [];
  if (rows.length >= 3) {
    const a = rows.at(-3), b = rows.at(-2), c = rows.at(-1);
    const firstSpan = b.time - a.time, secondSpan = c.time - b.time;
    if (firstSpan >= 2 && secondSpan >= 2 && [a, b, c].every(row => row.home !== null && row.away !== null)) {
      const firstRate = ((b.home ?? 0) + (b.away ?? 0) - (a.home ?? 0) - (a.away ?? 0)) / firstSpan;
      const secondRate = ((c.home ?? 0) + (c.away ?? 0) - (b.home ?? 0) - (b.away ?? 0)) / secondSpan;
      const delta = secondRate - firstRate;
      if (delta >= 0.75) signals.push({ type: 'accelerating', severity: 'positive', label: 'Scoring pace accelerating', detail: 'The latest observed interval is faster than the prior interval.' });
      else if (delta <= -0.75) signals.push({ type: 'cooling', severity: 'warning', label: 'Scoring pace cooling', detail: 'The latest observed interval is slower than the prior interval.' });
    }
  } else {
    signals.push({ type: 'insufficient_snapshots', severity: 'neutral', label: 'Pattern history building', detail: 'At least three timestamped snapshots with two-minute spacing are needed to compare consecutive scoring intervals.' });
  }
  if (rows.length >= 2) {
    const previous = rows.at(-2), latest = rows.at(-1);
    const span = latest.time - previous.time;
    if (span >= 2 && latest.home !== null && latest.away !== null && previous.home !== null && previous.away !== null) {
      const rate = ((latest.home - previous.home) + (latest.away - previous.away)) / span;
      if (rate >= 4) signals.push({ type: 'hot_run', severity: 'positive', label: 'High-scoring interval', detail: 'Observed combined scoring rate in the latest snapshot interval is elevated.' });
      else if (rate <= 1.5) signals.push({ type: 'scoring_drought', severity: 'warning', label: 'Scoring drought', detail: 'Observed combined scoring rate in the latest snapshot interval is low.' });
    }
  }
  if (basketball && remaining !== null && margin !== null) {
    if (remaining <= 3 && margin <= 7) signals.push({ type: 'foul_game_risk', severity: 'warning', label: 'Late close-game foul risk', detail: 'A close margin late in regulation can increase free-throw opportunities; actual foul state is not available from this signal.' });
    if (remaining <= 5 && margin >= 18) signals.push({ type: 'blowout_risk', severity: 'warning', label: 'Blowout slowdown risk', detail: 'A large late margin can reduce scoring pace; lineup and coaching context are not inferred.' });
  }
  const lineRows = rows.filter(row => row.line !== null);
  const priorLine = lineRows.length ? lineRows.at(-1).line : null;
  const lineMovement = sportsbookLine !== null && priorLine !== null
    ? { previous: priorLine, current: Number(sportsbookLine), change: round(Number(sportsbookLine) - priorLine), direction: Number(sportsbookLine) > priorLine ? 'up' : Number(sportsbookLine) < priorLine ? 'down' : 'unchanged', source: 'observed_snapshots' }
    : { previous: priorLine, current: finite(sportsbookLine) ? Number(sportsbookLine) : null, change: null, direction: 'unavailable', source: 'insufficient_line_observations' };
  if (lineMovement.change !== null && Math.abs(lineMovement.change) >= 1) {
    signals.push({ type: 'line_movement', severity: 'neutral', label: `Total line moved ${lineMovement.direction} ${Math.abs(lineMovement.change).toFixed(1)}`, detail: 'Movement is calculated from observed stored line values; no market cause is inferred.' });
  }
  return {
    rawPaceTotal: round(rawPaceTotal),
    pregameTotal: round(preTotal),
    liveWeight: round(liveWeight),
    pregameWeight: liveWeight === null ? null : round(1 - liveWeight),
    blendedTotal: round(blendedTotal),
    marginAdjustment: round(marginAdjustment),
    adjustedTotal: round(adjustedTotal),
    marginSignal,
    lineMovement,
    signals,
    method: 'Blended total = pregame total × (1 − elapsed-game fraction) + raw live pace projection × elapsed-game fraction. Late-game margin adjustment is a small explicit heuristic, not a calibrated coefficient.',
    limitations: ['Live weight increases linearly with elapsed regulation time; this weighting is not yet empirically calibrated.', 'Late-game foul and blowout adjustments are disclosed heuristics, not observed foul or lineup data.', 'Pattern flags require timestamped snapshots and do not imply causation.']
  };
}
