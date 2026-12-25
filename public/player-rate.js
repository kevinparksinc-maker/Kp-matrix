// Transparent player points-per-minute scenario math. Missing inputs stay unavailable.
const number = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const round = value => value === null || !Number.isFinite(value) ? null : Math.round(value * 100) / 100;

export function buildPlayerRateLadder({ line, expectedMinutes, pointsScored = null, minutesPlayed = 0, rates = [3, 3.5, 4, 4.5] } = {}) {
  const target = number(line);
  const expected = number(expectedMinutes);
  const scored = number(pointsScored);
  const played = number(minutesPlayed);
  if (target === null || target <= 0 || expected === null || expected <= 0 || played === null || played < 0 || played > expected) {
    return { available: false, reason: 'Enter a positive prop line and expected minutes; minutes played must be between zero and expected minutes.', scenarios: [], requiredPPM: null, currentPPM: null };
  }
  const remainingMinutes = expected - played;
  const pointsRemaining = scored === null ? null : target - scored;
  const requiredPPM = scored === null ? target / expected : remainingMinutes > 0 ? pointsRemaining / remainingMinutes : null;
  const currentPPM = scored !== null && played > 0 ? scored / played : null;
  return {
    available: true,
    line: round(target),
    expectedMinutes: round(expected),
    pointsScored: scored === null ? null : round(scored),
    minutesPlayed: round(played),
    remainingMinutes: round(remainingMinutes),
    pointsRemaining: pointsRemaining === null ? null : round(pointsRemaining),
    requiredPPM: round(requiredPPM),
    currentPPM: round(currentPPM),
    scenarios: rates.map(rateValue => {
      const rate = number(rateValue);
      const projectedPoints = rate === null ? null : (scored === null ? rate * expected : scored + rate * remainingMinutes);
      return { rate: round(rate), projectedPoints: round(projectedPoints), differenceFromLine: projectedPoints === null ? null : round(projectedPoints - target) };
    })
  };
}
