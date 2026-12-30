import { buildSmartLiveIntelligence } from './smart-live.js';

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const finite = x => typeof x === 'number' && Number.isFinite(x);
const numeric = x => x !== null && x !== undefined && x !== '' && Number.isFinite(Number(x)) ? Number(x) : null;

export const REGULATION = Object.freeze({
  basketball: { minutes: 40, periodMinutes: 20, periods: 2 },
  wcb: { minutes: 40, periodMinutes: 10, periods: 4 },
  nba: { minutes: 48, periodMinutes: 12, periods: 4 },
  euroleague: { minutes: 40, periodMinutes: 10, periods: 4 },
  eurocup: { minutes: 40, periodMinutes: 10, periods: 4 },
  kbl: { minutes: 40, periodMinutes: 10, periods: 4 },
  bleague: { minutes: 40, periodMinutes: 10, periods: 4 },
  football: { minutes: 60, periodMinutes: 15, periods: 4 },
  nfl: { minutes: 60, periodMinutes: 15, periods: 4 },
  nhl: { minutes: 60, periodMinutes: 20, periods: 3 }
});

export function evaluateOverUnder({ awayScore, homeScore, elapsedMinutes, regulationMinutes, line, status = 'live', overtime = false }) {
  const away = score(awayScore);
  const home = score(homeScore);
  const combined = away !== null && home !== null ? away + home : null;
  const reg = numeric(regulationMinutes) !== null && Number(regulationMinutes) > 0 ? Number(regulationMinutes) : null;
  const parsedLine = numeric(line);
  const activeLine = parsedLine !== null && parsedLine > 0 ? parsedLine : null;
  const elapsedRaw = numeric(elapsedMinutes);
  const elapsed = status === 'final' && reg !== null
    ? reg
    : elapsedRaw !== null && elapsedRaw >= 0 && reg !== null
      ? Math.min(elapsedRaw, reg)
      : null;
  const remaining = reg !== null && elapsed !== null ? Math.max(0, reg - elapsed) : null;

  const canPace = !overtime && elapsed !== null && elapsed > 0 && combined !== null && reg !== null;
  const currentPPM = canPace ? combined / elapsed : null;
  const awayPPM = canPace && away !== null ? away / elapsed : null;
  const homePPM = canPace && home !== null ? home / elapsed : null;
  const paceProjection = status === 'final'
    ? combined
    : canPace
      ? currentPPM * reg
      : null;

  const pointsNeeded = activeLine !== null && combined !== null ? activeLine - combined : null;
  const requiredRemainingPPM = status === 'live' && !overtime && activeLine !== null && combined !== null && remaining !== null && remaining > 0
    ? (activeLine - combined) / remaining
    : null;
  const diffFromLine = activeLine !== null && paceProjection !== null && !overtime ? paceProjection - activeLine : null;

  let call = 'NO LINE';
  if (activeLine === null) call = 'ENTER LINE';
  else if (status === 'upcoming') call = 'PENDING';
  else if (overtime && status === 'live') call = 'OVERTIME';
  else if (status === 'final' && combined !== null) {
    call = combined > activeLine ? 'HIT OVER' : combined < activeLine ? 'STAYED UNDER' : 'PUSH';
  } else if (diffFromLine !== null) {
    call = Math.abs(diffFromLine) < 0.05 ? 'PUSH' : diffFromLine > 0 ? 'OVER' : 'UNDER';
  } else if (status === 'live') {
    call = 'CLOCK NEEDED';
  }

  return {
    awayScore: away,
    homeScore: home,
    combinedScore: combined,
    regulationMinutes: reg,
    elapsedMinutes: elapsed,
    remainingMinutes: remaining,
    currentPPM,
    awayPPM,
    homePPM,
    paceProjection,
    line: activeLine,
    pointsNeeded,
    requiredRemainingPPM,
    diffFromLine,
    call,
    paceVsRequired: currentPPM !== null && requiredRemainingPPM !== null ? currentPPM - requiredRemainingPPM : null
  };
}

export function parseClockSeconds(value, minutes, seconds) {
  if (numeric(minutes) !== null && numeric(seconds) !== null) return clamp(Number(minutes) * 60 + Number(seconds), 0, 60 * 60);
  if (numeric(value) !== null) return clamp(Number(value), 0, 60 * 60);
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (match) return Number(match[1]) * 60 + Number(match[2]);
  const mins = value.trim().match(/^(\d+(?:\.\d+)?)\s*(?:min|minutes?)$/i);
  return mins ? Number(mins[1]) * 60 : null;
}

export const MAX_CHECKPOINT_DRIFT_MINUTES = 1.0;
export const MIN_TREND_INTERVAL_MINUTES = 2.0;

export function elapsedRegulationMinutes(game) {
  const config = REGULATION[game.sport];
  if (!config) return null;
  if (game.status === 'final') return config.minutes;
  if (game.status !== 'live') return null;
  const halftime = `${game.statusDetail || ''} ${game.statusText || ''}`.toLowerCase().includes('halftime');
  if (halftime && config.periods !== 3) return config.minutes / 2;
  const period = numeric(game.period);
  const clockSeconds = numeric(game.clockSeconds);
  if (period === null || clockSeconds === null || period < 1) return null;
  const periodIndex = Math.trunc(period);
  if (periodIndex > config.periods) return config.minutes;
  const secondsLeft = clamp(clockSeconds, 0, config.periodMinutes * 60);
  const elapsed = (periodIndex - 1) * config.periodMinutes + config.periodMinutes - secondsLeft / 60;
  return clamp(elapsed, 0, config.minutes);
}

function score(value) {
  const n = numeric(value);
  return n !== null && n >= 0 ? n : null;
}

/**
 * Shared live basketball scoring-rate model. Rolling rates require observed
 * score snapshots spanning each requested window; no interpolation or invented events.
 */
const roundPpm = value => Number.isFinite(value) ? Math.round(value * 100) / 100 : null;

export function buildTeamPpmIntelligence({ homeScore, awayScore, elapsedMinutes, remainingMinutes = null, snapshots = [] } = {}) {
  const isNum = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
  const valid = (snapshots || []).filter(row => row && isNum(row.elapsedMinutes) && isNum(row.homeScore) && isNum(row.awayScore) && Number(row.elapsedMinutes) >= 0 && Number(row.homeScore) >= 0 && Number(row.awayScore) >= 0)
    .map(row => ({ elapsedMinutes: Number(row.elapsedMinutes), homeScore: Number(row.homeScore), awayScore: Number(row.awayScore) })).sort((a, b) => a.elapsedMinutes - b.elapsedMinutes);
  if (isNum(elapsedMinutes) && Number(elapsedMinutes) > 0 && isNum(homeScore) && isNum(awayScore)) valid.push({ elapsedMinutes: Number(elapsedMinutes), homeScore: Number(homeScore), awayScore: Number(awayScore) });
  const byTime = new Map(); for (const row of valid) byTime.set(row.elapsedMinutes, row);
  const rows = [...byTime.values()].sort((a, b) => a.elapsedMinutes - b.elapsedMinutes);
  const elapsed = isNum(elapsedMinutes) && Number(elapsedMinutes) > 0 ? Number(elapsedMinutes) : null;
  const home = isNum(homeScore) ? Number(homeScore) : null;
  const away = isNum(awayScore) ? Number(awayScore) : null;
  const full = elapsed !== null && home !== null && away !== null ? { home: home / elapsed, away: away / elapsed, combined: (home + away) / elapsed } : { home: null, away: null, combined: null };
  const latest = rows.at(-1) || null; const rolling = {};
  for (const windowMinutes of [2, 3, 5]) {
    const base = latest ? [...rows].reverse().find(row => latest.elapsedMinutes - row.elapsedMinutes >= windowMinutes - 1e-9) : null;
    const span = base && latest ? latest.elapsedMinutes - base.elapsedMinutes : null; const usable = Boolean(base && latest && span > 0 && span <= windowMinutes * 1.5);
    rolling[windowMinutes] = { windowMinutes, observedMinutes: usable ? roundPpm(span) : null, home: usable ? roundPpm((latest.homeScore - base.homeScore) / span) : null, away: usable ? roundPpm((latest.awayScore - base.awayScore) / span) : null, combined: usable ? roundPpm(((latest.homeScore - base.homeScore) + (latest.awayScore - base.awayScore)) / span) : null, source: usable ? 'observed_score_snapshots' : 'insufficient_snapshot_spacing' };
  }
  let closure = { trailingTeam: null, deficit: null, pointsPerMinute: null, estimatedMinutesToTie: null, status: 'unavailable' };
  if (rows.length >= 2 && latest && home !== null && away !== null) {
    const prior = [...rows].reverse().find(row => row.elapsedMinutes < latest.elapsedMinutes); const span = prior ? latest.elapsedMinutes - prior.elapsedMinutes : 0;
    const priorDeficit = prior ? Math.abs(prior.homeScore - prior.awayScore) : null; const currentDeficit = Math.abs(home - away);
    const trailingTeam = home === away ? null : home < away ? 'home' : 'away';
    const priorTrailing = prior ? (prior.homeScore < prior.awayScore ? 'home' : prior.homeScore > prior.awayScore ? 'away' : null) : null;
    const closureRate = prior && trailingTeam && priorTrailing === trailingTeam && span > 0 ? (priorDeficit - currentDeficit) / span : null;
    const eta = closureRate > 0 ? currentDeficit / closureRate : null;
    closure = { trailingTeam, deficit: currentDeficit, pointsPerMinute: closureRate === null ? null : roundPpm(closureRate), estimatedMinutesToTie: eta === null ? null : roundPpm(eta), status: closureRate > 0 && remainingMinutes !== null && remainingMinutes !== undefined && Number.isFinite(Number(remainingMinutes)) && eta <= Number(remainingMinutes) ? 'closing_at_observed_rate' : closureRate > 0 ? 'closing_but_time_unfavorable_or_unknown' : closureRate !== null ? 'not_closing' : 'insufficient_observations', observedIntervalMinutes: span || null };
  }
  const previous = rows.length >= 2 ? rows.at(-2) : null;
  const drought = previous && latest ? { homeObservedScorelessMinutes: latest.homeScore === previous.homeScore ? roundPpm(latest.elapsedMinutes - previous.elapsedMinutes) : 0, awayObservedScorelessMinutes: latest.awayScore === previous.awayScore ? roundPpm(latest.elapsedMinutes - previous.elapsedMinutes) : 0, note: 'Scoreless duration is bounded by persisted snapshots, not exact play-by-play event timing.' } : { homeObservedScorelessMinutes: null, awayObservedScorelessMinutes: null, note: 'At least two score snapshots are required.' };
  return { elapsedMinutes: elapsed, fullGame: { home: roundPpm(full.home), away: roundPpm(full.away), combined: roundPpm(full.combined) }, rolling, differential: { homeMinusAway: full.home !== null && full.away !== null ? roundPpm(full.home - full.away) : null, recentHomeMinusAway: rolling[5].home !== null && rolling[5].away !== null ? roundPpm(rolling[5].home - rolling[5].away) : null }, deficitClosure: closure, scoringDrought: drought, snapshotCount: rows.length, limitations: ['Rolling PPM is calculated only when observed snapshots span the requested window.', 'PPM is a scoring-rate measure, not possession-adjusted efficiency.', 'A rising PPM or positive deficit-closure rate is a signal, not proof that a comeback will occur.'] };
}
export function liveIntelligence({ game, pregame, snapshots = [], sportsbookLine = null }) {
  const cfg = REGULATION[game?.sport];
  const home = score(game?.homeTeam?.score);
  const away = score(game?.awayTeam?.score);
  const combined = home !== null && away !== null ? home + away : null;
  const elapsed = elapsedRegulationMinutes(game || {});
  const remaining = cfg && elapsed !== null ? Math.max(0, cfg.minutes - elapsed) : null;
  const complete = game?.status === 'final';
  const statusText = `${game?.statusDetail || ''} ${game?.statusText || ''}`.toLowerCase();
  const overtime = Boolean(cfg && (numeric(game?.period) > cfg.periods || /\b(overtime|ot|shootout)\b/.test(statusText)));
  const targetHome = score(pregame?.homeScore);
  const targetAway = score(pregame?.awayScore);
  const targetTotal = targetHome !== null && targetAway !== null ? targetHome + targetAway : null;
  const parsedLine = numeric(sportsbookLine);
  const activeLine = parsedLine !== null && parsedLine > 0 ? parsedLine : null;
  const referenceTotal = activeLine ?? targetTotal;
  const liveProjectionAllowed = !complete && !overtime && elapsed !== null && elapsed > 0 && home !== null && away !== null;
  const paceHome = liveProjectionAllowed ? home / elapsed : null;
  const paceAway = liveProjectionAllowed ? away / elapsed : null;
  const projectedHome = liveProjectionAllowed ? paceHome * cfg.minutes : complete ? home : null;
  const projectedAway = liveProjectionAllowed ? paceAway * cfg.minutes : complete ? away : null;
  const currentTotal = projectedHome !== null && projectedAway !== null ? projectedHome + projectedAway : null;
  const currentMargin = projectedHome !== null && projectedAway !== null ? projectedHome - projectedAway : null;
  const pregamePace = targetTotal !== null && cfg ? targetTotal / cfg.minutes : null;
  const expectedHomeAtNow = targetHome !== null && elapsed !== null && cfg ? targetHome * elapsed / cfg.minutes : null;
  const expectedAwayAtNow = targetAway !== null && elapsed !== null && cfg ? targetAway * elapsed / cfg.minutes : null;
  const requiredRemainingPace = targetTotal !== null && combined !== null && remaining !== null && remaining > 0 && !overtime && !complete
    ? (targetTotal - combined) / remaining
    : null;
  const pointsRemainingTotal = targetTotal !== null && combined !== null ? targetTotal - combined : null;
  const pointsRemainingToLine = activeLine !== null && combined !== null ? activeLine - combined : null;
  const requiredRemainingPaceForLine = activeLine !== null && combined !== null && remaining !== null && remaining > 0 && !overtime && !complete
    ? (activeLine - combined) / remaining
    : null;
  const projectionDiffFromLine = activeLine !== null && currentTotal !== null && !overtime ? currentTotal - activeLine : null;
  const trend = scoringTrend(snapshots);
  const teamPpm = buildTeamPpmIntelligence({ homeScore: home, awayScore: away, elapsedMinutes: elapsed, remainingMinutes: remaining, snapshots });
  const smartProjection = buildSmartLiveIntelligence({ sport: game?.sport, homeScore: home, awayScore: away, elapsedMinutes: elapsed, regulationMinutes: cfg?.minutes, pregameHome: targetHome, pregameAway: targetAway, sportsbookLine: activeLine, snapshots });

  return {
    status: game?.status || 'unknown', sport: game?.sport || null,
    units: { pace: game?.sport === 'nhl' ? 'goals/minute' : 'points/minute', scores: game?.sport === 'nhl' ? 'goals' : 'points', time: 'regulation minutes' },
    actual: { home, away, combined },
    elapsedRegulationMinutes: elapsed,
    remainingRegulationMinutes: remaining,
    actualScoringPace: !overtime && elapsed !== null && elapsed > 0 && combined !== null ? combined / elapsed : null,
    pregameProjectedScoringPace: pregamePace,
    pointsRemainingToPregameTotal: pointsRemainingTotal,
    requiredRemainingPace,
    sportsbookLine: activeLine,
    pointsRemainingToLine,
    requiredRemainingPaceForLine,
    projectionDiffFromLine,
    referenceTotal,
    projectedFinal: { home: projectedHome, away: projectedAway, total: currentTotal, margin: currentMargin },
    expectedScoreAtCurrentTime: { home: expectedHomeAtNow, away: expectedAwayAtNow,
      total: expectedHomeAtNow !== null && expectedAwayAtNow !== null ? expectedHomeAtNow + expectedAwayAtNow : null },
    deviation: {
      homeOffensePoints: home !== null && expectedHomeAtNow !== null ? home - expectedHomeAtNow : null,
      awayOffensePoints: away !== null && expectedAwayAtNow !== null ? away - expectedAwayAtNow : null,
      homeDefensePointsSaved: away !== null && expectedAwayAtNow !== null ? expectedAwayAtNow - away : null,
      awayDefensePointsSaved: home !== null && expectedHomeAtNow !== null ? expectedHomeAtNow - home : null
    },
    scoringTrend: trend,
    teamPpm,
    smartProjection,
    snapshotCount: Array.isArray(snapshots) ? snapshots.length : 0,
    statisticallyAdjustedProjection: null,
    projectionType: complete ? 'completed_actual_score' : overtime ? 'regulation_pace_projection_unavailable_during_overtime' : 'simple_regulation_pace_extrapolation',
    verifiedAt: game?.retrievedAt || new Date().toISOString(),
    notes: [
      'Simple pace extrapolation is not a statistically adjusted prediction.',
      'Possession efficiency, half splits and contextual adjustments require provider observations and are not inferred when missing.',
      overtime ? 'Regulation-only pace is suppressed during overtime.' : null,
      complete ? 'The completed score is actual, not a live projection.' : null,
      elapsed === 0 ? 'No elapsed regulation time; per-minute rates are unavailable.' : null,
      activeLine !== null ? `Selected Over/Under line: ${activeLine}. Required remaining pace measures what is needed to reach that line exactly.` : null,
      Array.isArray(snapshots) && snapshots.length < 3 ? 'Scoring acceleration/deceleration requires at least 3 persisted snapshots (2 observed intervals).' : null
    ].filter(Boolean)
  };
}

export function scoringTrend(snapshots = [], { minIntervalMinutes = MIN_TREND_INTERVAL_MINUTES } = {}) {
  const minGap = Number.isFinite(Number(minIntervalMinutes)) && Number(minIntervalMinutes) > 0 ? Number(minIntervalMinutes) : MIN_TREND_INTERVAL_MINUTES;
  const valid = snapshots
    .filter(s => s && s.elapsedMinutes !== null && s.elapsedMinutes !== undefined && s.combinedScore !== null && s.combinedScore !== undefined && finite(Number(s.elapsedMinutes)) && finite(Number(s.combinedScore)))
    .map(s => ({ elapsedMinutes: Number(s.elapsedMinutes), combinedScore: Number(s.combinedScore) }))
    .sort((a, b) => a.elapsedMinutes - b.elapsedMinutes);
  if (valid.length < 2) {
    return { direction: null, rateChange: null, minIntervalMinutes: minGap, message: `Not enough observed snapshots to identify acceleration or deceleration (needs intervals >= ${minGap.toFixed(1)} game min).` };
  }
  const latest = valid.at(-1);
  // Find the most recent snapshot at least minGap game minutes before latest.
  let middle = null;
  for (let i = valid.length - 2; i >= 0; i--) {
    if (latest.elapsedMinutes - valid[i].elapsedMinutes >= minGap - 1e-9) {
      middle = valid[i];
      break;
    }
  }
  if (!middle) {
    return { direction: null, rateChange: null, minIntervalMinutes: minGap, message: `Snapshot interval is under ${minGap.toFixed(1)} game minutes; waiting for wider spacing before measuring pace change.` };
  }
  const latestMinutes = latest.elapsedMinutes - middle.elapsedMinutes;
  const latestRate = (latest.combinedScore - middle.combinedScore) / latestMinutes;

  // Find a prior snapshot at least minGap game minutes before middle.
  let earliest = null;
  for (let i = valid.length - 3; i >= 0; i--) {
    if (valid[i].elapsedMinutes < middle.elapsedMinutes && middle.elapsedMinutes - valid[i].elapsedMinutes >= minGap - 1e-9) {
      earliest = valid[i];
      break;
    }
  }
  if (!earliest) {
    return { direction: null, latestRate, latestIntervalMinutes: latestMinutes, rateChange: null, minIntervalMinutes: minGap, message: `One interval (>= ${minGap.toFixed(1)}m) observed; acceleration needs a second prior interval of at least ${minGap.toFixed(1)} game minutes.` };
  }
  const priorMinutes = middle.elapsedMinutes - earliest.elapsedMinutes;
  const priorRate = (middle.combinedScore - earliest.combinedScore) / priorMinutes;
  const change = latestRate - priorRate;
  return {
    direction: change > 0.01 ? 'accelerating' : change < -0.01 ? 'decelerating' : 'steady',
    latestRate,
    previousRate: priorRate,
    rateChange: change,
    latestIntervalMinutes: latestMinutes,
    priorIntervalMinutes: priorMinutes,
    minIntervalMinutes: minGap
  };
}

/**
 * Capture rolling live-score observations between five-minute checkpoints.
 * The bucket key throttles writes to one snapshot per 30 seconds per game.
 */
export function liveSnapshotCheckpoint(game, nowMs = Date.now()) {
  if (game?.status !== 'live' || !['basketball', 'nba', 'wcb'].includes(game.sport)) return null;
  const elapsed = elapsedRegulationMinutes(game);
  if (elapsed === null) return null;
  const bucket = Math.floor(Number(nowMs) / 30000);
  if (!Number.isFinite(bucket)) return null;
  return { key: `live-${bucket}`, targetElapsedMinutes: elapsed, observedElapsedMinutes: elapsed };
}

export function basketballCheckpoint(game) {
  if (game?.sport !== 'basketball') return null;
  const elapsed = elapsedRegulationMinutes(game);
  if (elapsed === null) return null;
  const period = numeric(game.period);
  const statusText = `${game.statusDetail || ''} ${game.statusText || ''}`.toLowerCase();
  if (game.status === 'final' && period === 2) return { key: 'end-regulation', targetElapsedMinutes: 40, observedElapsedMinutes: 40 };
  if (statusText.includes('halftime') && Math.abs(elapsed - 20) <= MAX_CHECKPOINT_DRIFT_MINUTES) {
    return { key: 'halftime', targetElapsedMinutes: 20, observedElapsedMinutes: elapsed };
  }
  if (game.status !== 'live' || elapsed >= 40) return null;
  // Snap to the nearest 5-minute checkpoint ONLY when within ±1.0 game minute so a late
  // snapshot (e.g. 29.8–30.0m) is NEVER saved under an earlier label (like "25-minute").
  const target = Math.round(elapsed / 5) * 5;
  if (target <= 0 || target >= 40) return null;
  if (Math.abs(elapsed - target) > MAX_CHECKPOINT_DRIFT_MINUTES) return null;
  return { key: `reg-${target}-minutes`, targetElapsedMinutes: target, observedElapsedMinutes: elapsed };
}

export function liveCheckpoint(game) {
  if (game?.sport === 'basketball') {
    // Never fall through to 2-minute buckets for NCAA basketball (prevents saving OT or late drift).
    return basketballCheckpoint(game);
  }
  const cfg = REGULATION[game?.sport];
  if (!cfg) return null;
  const elapsed = elapsedRegulationMinutes(game);
  if (elapsed === null) return null;
  if (game.status === 'final') return { key: 'final-score', targetElapsedMinutes: cfg.minutes, observedElapsedMinutes: cfg.minutes };
  const statusText = `${game.statusDetail || ''} ${game.statusText || ''}`.toLowerCase();
  if (statusText.includes('halftime') && cfg.periods !== 3) {
    const half = cfg.minutes / 2;
    return Math.abs(elapsed - half) <= MAX_CHECKPOINT_DRIFT_MINUTES
      ? { key: 'halftime', targetElapsedMinutes: half, observedElapsedMinutes: elapsed }
      : null;
  }
  if (game.status !== 'live' || elapsed >= cfg.minutes) return null;
  // Use floor bucket within tolerance, or nearest when within 0.15m of the next mark, never exceeding drift tolerance.
  const roundedUp = Math.round(elapsed / 2) * 2;
  const bucket = Math.abs(elapsed - roundedUp) <= 0.15 ? roundedUp : Math.floor(elapsed / 2) * 2;
  if (bucket <= 0 || bucket >= cfg.minutes) return null;
  if (Math.abs(elapsed - bucket) > MAX_CHECKPOINT_DRIFT_MINUTES) return null;
  return { key: `reg-${bucket}-minutes`, targetElapsedMinutes: bucket, observedElapsedMinutes: elapsed };
}

export function evaluateForecasts(rows, limit = 10) {
  if (![10, 50, 100, 500, 1000].includes(Number(limit))) throw new Error('Validation limit must be 10, 50, 100, 500, or 1,000 games.');
  const selected = rows.slice(0, Number(limit));
  const settled = selected.filter(row => row.actual && Number.isFinite(Number(row.actual.homeScore)) && Number.isFinite(Number(row.actual.awayScore)));
  const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  const absoluteScoreErrors = settled.flatMap(row => [Math.abs(Number(row.prediction.homeScore) - Number(row.actual.homeScore)), Math.abs(Number(row.prediction.awayScore) - Number(row.actual.awayScore))]);
  const margins = settled.map(row => ({ predicted: Number(row.prediction.homeScore) - Number(row.prediction.awayScore), actual: Number(row.actual.homeScore) - Number(row.actual.awayScore) }));
  const totals = settled.map(row => ({ predicted: Number(row.prediction.homeScore) + Number(row.prediction.awayScore), actual: Number(row.actual.homeScore) + Number(row.actual.awayScore) }));
  const winner = (a, b) => a > b ? 'home' : a < b ? 'away' : 'tie';
  const decisive = settled.filter(row => winner(Number(row.prediction.homeScore), Number(row.prediction.awayScore)) !== 'tie');
  const correct = decisive.filter(row => winner(Number(row.prediction.homeScore), Number(row.prediction.awayScore)) === winner(Number(row.actual.homeScore), Number(row.actual.awayScore))).length;
  const abs = values => mean(values.map(x => Math.abs(x)));
  const group = key => Object.fromEntries([...new Set(settled.map(row => row[key] || 'unavailable'))].map(name => {
    const g = settled.filter(row => (row[key] || 'unavailable') === name);
    return [name, { sampleSize: g.length, scoreMAE: mean(g.flatMap(row => [Math.abs(Number(row.prediction.homeScore) - Number(row.actual.homeScore)), Math.abs(Number(row.prediction.awayScore) - Number(row.actual.awayScore))])), marginMAE: abs(g.map(row => Number(row.prediction.homeScore) - Number(row.prediction.awayScore) - Number(row.actual.homeScore) + Number(row.actual.awayScore))) }];
  }));
  return {
    requestedLimit: Number(limit), availableForecasts: rows.length, settledGames: settled.length,
    winnerCalls: decisive.length, correctWinners: correct, winnerAccuracy: decisive.length ? correct / decisive.length : null,
    meanAbsoluteScoreError: mean(absoluteScoreErrors),
    marginMAE: abs(margins.map(x => x.predicted - x.actual)),
    totalMAE: abs(totals.map(x => x.predicted - x.actual)),
    marginDirectionalBias: mean(margins.map(x => x.predicted - x.actual)),
    bySport: group('sport'), byConference: group('conference'), byMatchupCategory: group('matchupCategory'),
    note: 'Descriptive evaluation of locked forecasts with provider-verified finals. No probability or guaranteed outcome claim.'
  };
}

export function normalizeExperimentalFeatures(features, reference) {
  const enabled = Object.entries(features || {}).filter(([, item]) => item?.enabled && finite(Number(item.weight)) && Number(item.weight) !== 0);
  if (!enabled.length) throw new Error('Choose at least one observed feature with a non-zero weight.');
  let magnitude = enabled.reduce((sum, [, item]) => sum + Math.abs(Number(item.weight)), 0);
  if (!finite(magnitude) || magnitude === 0) throw new Error('Experimental model weights must have non-zero magnitude.');
  const coefficients = Object.fromEntries(enabled.map(([key, item]) => [key, Number(item.weight) / magnitude]));
  for (const key of Object.keys(coefficients)) {
    const stats = reference?.[key];
    if (!stats || !finite(Number(stats.mean)) || !finite(Number(stats.stddev)) || Number(stats.stddev) <= 0) throw new Error(`A verified historical reference distribution is missing for ${key}.`);
  }
  return { coefficients, transform: 'z-score using the supplied pre-cutoff historical mean and standard deviation', normalization: 'sum of absolute coefficients equals 1', reference };
}
