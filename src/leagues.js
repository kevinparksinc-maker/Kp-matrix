// Canonical league rules and verified provider capability registry.
// Strictly preserves league-specific rules; never substitutes another league's numbers.

export const LEAGUE_IDS = Object.freeze([
  'nba',
  'ncaa_m',
  'ncaa_w',
  'euroleague',
  'eurocup',
  'kbl',
  'bleague'
]);

export const LEAGUE_CONFIGS = Object.freeze({
  nba: {
    id: 'nba',
    name: 'NBA',
    shortName: 'NBA',
    sportKey: 'nba',
    regulationMinutes: 48,
    periods: 4,
    periodMinutes: 12,
    overtimeMinutes: 5,
    possessionFormulaVersion: 'oliver-basketball-0.475-v1',
    possessionFormula: 'FGA - ORB + TOV + 0.475 * FTA',
    freeThrowFactor: 0.475,
    provider: 'ESPN Public API',
    capabilities: {
      teamDirectory: true,
      currentStats: true,
      boxScores: true,
      finalScores: true,
      bettingLines: true,
      closingLines: true,
      pregameInjuries: true,
      historicalInjuries: false,
      powerIndex: true
    },
    notes: 'ESPN returns opening/closing DraftKings lines via pickcenter and live/upcoming injury lists (no historical pre-tip injury archive; must capture before tipoff).'
  },
  ncaa_m: {
    id: 'ncaa_m',
    name: "NCAA Men's Basketball",
    shortName: 'NCAA M',
    sportKey: 'basketball',
    regulationMinutes: 40,
    periods: 2,
    periodMinutes: 20,
    overtimeMinutes: 5,
    possessionFormulaVersion: 'oliver-basketball-0.475-v1',
    possessionFormula: 'FGA - ORB + TOV + 0.475 * FTA',
    freeThrowFactor: 0.475,
    provider: 'ESPN Public API',
    capabilities: {
      teamDirectory: true,
      currentStats: true,
      boxScores: true,
      finalScores: true,
      bettingLines: true,
      closingLines: true,
      pregameInjuries: false,
      historicalInjuries: false,
      powerIndex: true
    },
    notes: 'ESPN returns DraftKings opening/closing lines and box scores; injuries endpoint is typically empty for college basketball.'
  },
  ncaa_w: {
    id: 'ncaa_w',
    name: "NCAA Women's Basketball",
    shortName: 'NCAA W',
    sportKey: 'wcb',
    regulationMinutes: 40,
    periods: 4,
    periodMinutes: 10,
    overtimeMinutes: 5,
    possessionFormulaVersion: 'oliver-basketball-0.475-v1',
    possessionFormula: 'FGA - ORB + TOV + 0.475 * FTA',
    freeThrowFactor: 0.475,
    provider: 'ESPN Public API',
    capabilities: {
      teamDirectory: true,
      currentStats: true,
      boxScores: true,
      finalScores: true,
      bettingLines: true,
      closingLines: true,
      pregameInjuries: false,
      historicalInjuries: false,
      powerIndex: false
    },
    notes: 'ESPN powerindex returns HTTP 400 for WCB; OSOS/DSOS efficiency must be derived directly from stored box scores. Injuries unavailable.'
  },
  euroleague: {
    id: 'euroleague',
    name: 'EuroLeague',
    shortName: 'EuroLeague',
    sportKey: 'euroleague',
    regulationMinutes: 40,
    periods: 4,
    periodMinutes: 10,
    overtimeMinutes: 5,
    possessionFormulaVersion: 'oliver-basketball-0.475-v1',
    possessionFormula: 'FGA - ORB + TOV + 0.475 * FTA',
    freeThrowFactor: 0.475,
    provider: 'EuroLeague Official Public API',
    capabilities: {
      teamDirectory: true,
      currentStats: false,
      boxScores: true,
      finalScores: true,
      bettingLines: false,
      closingLines: false,
      pregameInjuries: false,
      historicalInjuries: false,
      powerIndex: false
    },
    notes: 'Official API returns full team/player box scores (2P/3P/FT M/A, ORB, DRB, AST, STL, TO, BLK, fouls). No betting lines, closing lines, or injuries.'
  },
  eurocup: {
    id: 'eurocup',
    name: 'EuroCup',
    shortName: 'EuroCup',
    sportKey: 'eurocup',
    regulationMinutes: 40,
    periods: 4,
    periodMinutes: 10,
    overtimeMinutes: 5,
    possessionFormulaVersion: 'oliver-basketball-0.475-v1',
    possessionFormula: 'FGA - ORB + TOV + 0.475 * FTA',
    freeThrowFactor: 0.475,
    provider: 'EuroLeague Official Public API',
    capabilities: {
      teamDirectory: true,
      currentStats: false,
      boxScores: true,
      finalScores: true,
      bettingLines: false,
      closingLines: false,
      pregameInjuries: false,
      historicalInjuries: false,
      powerIndex: false
    },
    notes: 'Identical official API schema to EuroLeague. No betting lines, closing lines, or injuries.'
  },
  kbl: {
    id: 'kbl',
    name: 'Korean KBL',
    shortName: 'KBL',
    sportKey: 'kbl',
    regulationMinutes: 40,
    periods: 4,
    periodMinutes: 10,
    overtimeMinutes: 5,
    possessionFormulaVersion: 'oliver-basketball-0.475-v1',
    possessionFormula: 'FGA - ORB + TOV + 0.475 * FTA',
    freeThrowFactor: 0.475,
    provider: 'KBL Official Public API',
    capabilities: {
      teamDirectory: false,
      currentStats: false,
      boxScores: true,
      finalScores: true,
      bettingLines: false,
      closingLines: false,
      pregameInjuries: false,
      historicalInjuries: false,
      powerIndex: false
    },
    notes: 'Official /match/{gmkey}/team-record JSON verified (2PT fg/fgA, 3PT threep/threepA, total fgt/fgtA, FT, ORB/DRB, AST, STL, BLK, TO, fouls). No betting lines, closing lines, or injuries.'
  },
  bleague: {
    id: 'bleague',
    name: 'Japan B.League B1',
    shortName: 'B.League',
    sportKey: 'bleague',
    regulationMinutes: 40,
    periods: 4,
    periodMinutes: 10,
    overtimeMinutes: 5,
    possessionFormulaVersion: 'oliver-basketball-0.475-v1',
    possessionFormula: 'FGA - ORB + TOV + 0.475 * FTA',
    freeThrowFactor: 0.475,
    provider: 'B.League Official Public Schedule',
    capabilities: {
      teamDirectory: false,
      currentStats: false,
      boxScores: true,
      finalScores: true,
      bettingLines: false,
      closingLines: false,
      pregameInjuries: false,
      historicalInjuries: false,
      powerIndex: false
    },
    notes: 'Official game_detail _contexts_s3id.data HomeBoxscores/AwayBoxscores totals (Category=3, PeriodCategory=18) verified. No betting lines, closing lines, or injuries.'
  }
});

export function listLeagueConfigs() {
  return LEAGUE_IDS.map(id => LEAGUE_CONFIGS[id]);
}

export function getLeagueConfigById(leagueId) {
  return LEAGUE_CONFIGS[String(leagueId || '').toLowerCase()] || null;
}

export function mapSportToLeagueId(sport) {
  const key = String(sport || '').toLowerCase();
  if (key === 'basketball' || key === 'ncaa_m' || key === 'mcb') return 'ncaa_m';
  if (key === 'wcb' || key === 'ncaa_w') return 'ncaa_w';
  if (key === 'nba') return 'nba';
  if (key === 'euroleague') return 'euroleague';
  if (key === 'eurocup') return 'eurocup';
  if (key === 'kbl') return 'kbl';
  if (key === 'bleague') return 'bleague';
  return key || null;
}
