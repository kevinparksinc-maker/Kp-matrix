// Transparent game-total points-per-minute scenario math for basketball O/U lines.
const number = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const round = value => value === null || !Number.isFinite(value) ? null : Math.round(value * 100) / 100;

export function buildGameRateLadder({ line, regulationMinutes, currentPoints = 0, elapsedMinutes = 0, rates = [3, 3.5, 4, 4.5] } = {}) {
  const target = number(line), regulation = number(regulationMinutes);
  const points = number(currentPoints), elapsed = number(elapsedMinutes);
  if (target === null || target <= 0 || regulation === null || regulation <= 0 || points === null || points < 0 || elapsed === null || elapsed < 0 || elapsed > regulation) {
    return { available: false, reason: 'Enter a positive total line and regulation minutes; elapsed time and current points must be valid.', scenarios: [], requiredPPM: null, currentPPM: null };
  }
  const remaining = regulation - elapsed;
  const pointsNeeded = target - points;
  const requiredPPM = remaining > 0 ? pointsNeeded / remaining : null;
  const currentPPM = elapsed > 0 ? points / elapsed : null;
  return {
    available: true, line: round(target), regulationMinutes: round(regulation), currentPoints: round(points),
    elapsedMinutes: round(elapsed), remainingMinutes: round(remaining), pointsNeeded: round(pointsNeeded),
    requiredPPM: round(requiredPPM), currentPPM: round(currentPPM),
    scenarios: rates.map(rateValue => {
      const rate = number(rateValue);
      const projectedTotal = rate === null ? null : points + rate * remaining;
      return { rate: round(rate), projectedTotal: round(projectedTotal), differenceFromLine: projectedTotal === null ? null : round(projectedTotal - target) };
    })
  };
}
