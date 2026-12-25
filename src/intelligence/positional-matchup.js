// Additive positional matchup intelligence. This module never participates in the
// opposing-stat-50-50-v1 projection; it is a separately reported context layer.

const n = value => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const round = value => value == null || !Number.isFinite(value) ? null : Math.round(value * 100) / 100;
const pct = (made, attempted) => {
  const m = n(made), a = n(attempted);
  return m !== null && a !== null && a > 0 ? (m / a) * 100 : null;
};
const get = (object, path) => String(path).split('.').reduce((value, key) => value?.[key], object);

const FOOTBALL_GROUPS = [
  {
    id: 'quarterback-pass-defense', title: 'Quarterback vs. Pass Defense', sideA: 'Quarterback / pass offense', sideB: 'Pass defense',
    metrics: [
      ['Completion percentage', 'higher', g => pct(get(g, 'stats.completions'), get(g, 'stats.passingattempts')) || pct(get(g, 'stats.completions'), get(g, 'stats.passattempts'))],
      ['Passing yards', 'higher', g => get(g, 'stats.netpassingyards') ?? get(g, 'stats.passingyards')],
      ['Yards per attempt', 'higher', g => { const yards = n(get(g, 'stats.passingyards') ?? get(g, 'stats.netpassingyards')); const attempts = n(get(g, 'stats.passingattempts') ?? get(g, 'stats.passattempts')); return yards !== null && attempts > 0 ? yards / attempts : null; }],
      ['Passing touchdowns', 'higher', g => get(g, 'stats.passingtouchdowns')],
      ['Interception rate', 'lower', g => { const interceptions = n(get(g, 'stats.interceptions')); const attempts = n(get(g, 'stats.passingattempts') ?? get(g, 'stats.passattempts')); return interceptions !== null && attempts > 0 ? interceptions / attempts * 100 : null; }],
      ['Sack rate', 'lower', g => { const sacks = n(get(g, 'stats.sacks')); const attempts = n(get(g, 'stats.passingattempts') ?? get(g, 'stats.passattempts')); return sacks !== null && attempts > 0 ? sacks / (attempts + sacks) * 100 : null; }],
      ['Explosive passing plays', 'higher', g => get(g, 'stats.explosivepasses') ?? get(g, 'stats.passingplays20plus')]
    ]
  },
  {
    id: 'running-back-run-defense', title: 'Running Back vs. Run Defense', sideA: 'Rushing attack', sideB: 'Run defense',
    metrics: [
      ['Rushing attempts', 'higher', g => get(g, 'stats.rushingattempts') ?? get(g, 'stats.rushattempts')],
      ['Rushing yards', 'higher', g => get(g, 'stats.rushingyards') ?? get(g, 'stats.rushyards')],
      ['Yards per carry', 'higher', g => { const yards = n(get(g, 'stats.rushingyards') ?? get(g, 'stats.rushyards')); const attempts = n(get(g, 'stats.rushingattempts') ?? get(g, 'stats.rushattempts')); return yards !== null && attempts > 0 ? yards / attempts : null; }],
      ['Rushing touchdowns', 'higher', g => get(g, 'stats.rushingtouchdowns')],
      ['Explosive runs', 'higher', g => get(g, 'stats.explosiveruns') ?? get(g, 'stats.rushingplays20plus')],
      ['Tackles for loss allowed', 'lower', g => get(g, 'againstStats.tacklesforloss')]
    ]
  },
  {
    id: 'offensive-line-defensive-line', title: 'Offensive Line vs. Defensive Line', sideA: 'Offensive line protection', sideB: 'Defensive line disruption',
    metrics: [
      ['Sacks allowed', 'lower', g => get(g, 'againstStats.sacks')],
      ['Pressure allowed', 'lower', g => get(g, 'againstStats.pressures') ?? get(g, 'againstStats.pressure')],
      ['QB hits allowed', 'lower', g => get(g, 'againstStats.qbhits') ?? get(g, 'againstStats.quarterbackhits')],
      ['Pressure rate allowed', 'lower', g => { const pressure = n(get(g, 'againstStats.pressures') ?? get(g, 'againstStats.pressure')); const attempts = n(get(g, 'againstStats.passingattempts') ?? get(g, 'againstStats.passattempts')); return pressure !== null && attempts > 0 ? pressure / attempts * 100 : null; }],
      ['Run stuffs allowed', 'lower', g => get(g, 'againstStats.runstuffs') ?? get(g, 'againstStats.stuffs')],
      ['Tackles for loss allowed', 'lower', g => get(g, 'againstStats.tacklesforloss')],
      ['Defensive sack production', 'higher', g => get(g, 'stats.sacks')],
      ['Pressure generation', 'higher', g => get(g, 'stats.pressures') ?? get(g, 'stats.pressure')],
      ['QB hits generated', 'higher', g => get(g, 'stats.qbhits') ?? get(g, 'stats.quarterbackhits')],
      ['Pressure rate generated', 'higher', g => { const pressure = n(get(g, 'stats.pressures') ?? get(g, 'stats.pressure')); const attempts = n(get(g, 'stats.passingattempts') ?? get(g, 'stats.passattempts')); return pressure !== null && attempts > 0 ? pressure / attempts * 100 : null; }],
      ['Run stuffs generated', 'higher', g => get(g, 'stats.runstuffs') ?? get(g, 'stats.stuffs')],
      ['Interior disruption', 'higher', g => get(g, 'stats.interiordisruptions')]
    ]
  },
  {
    id: 'receivers-secondary', title: 'Wide Receivers / Tight Ends vs. Secondary', sideA: 'Receiving unit', sideB: 'Secondary coverage',
    metrics: [
      ['Targets', 'higher', g => get(g, 'stats.targets')],
      ['Receptions', 'higher', g => get(g, 'stats.receptions')],
      ['Receiving yards', 'higher', g => get(g, 'stats.receivingyards')],
      ['Yards per reception', 'higher', g => { const yards = n(get(g, 'stats.receivingyards')); const catches = n(get(g, 'stats.receptions')); return yards !== null && catches > 0 ? yards / catches : null; }],
      ['Receiving touchdowns', 'higher', g => get(g, 'stats.receivingtouchdowns')],
      ['Coverage completion percentage allowed', 'lower', g => pct(get(g, 'againstStats.completions'), get(g, 'againstStats.passingattempts'))]
    ]
  },
  {
    id: 'defensive-matchup', title: 'Defensive Matchup Intelligence', sideA: 'Team A defensive units', sideB: 'Team B offensive personnel',
    metrics: [
      ['Opponent passing yards allowed', 'lower', g => get(g, 'againstStats.netpassingyards') ?? get(g, 'againstStats.passingyards')],
      ['Opponent rushing yards allowed', 'lower', g => get(g, 'againstStats.rushingyards') ?? get(g, 'againstStats.rushyards')],
      ['Interceptions produced', 'higher', g => get(g, 'stats.interceptions')],
      ['Sacks produced', 'higher', g => get(g, 'stats.sacks')],
      ['Opponent explosive plays allowed', 'lower', g => get(g, 'againstStats.explosiveplays')]
    ]
  }
];

function values(games, accessor) {
  return games.map(game => n(accessor(game))).filter(value => value !== null);
}

function summarize(games, metric) {
  const data = values(games, metric[2]);
  return { value: data.length ? round(mean(data)) : null, observations: data.length, games: games.length };
}

function matchupScore(offense, defense, direction) {
  if (offense == null || defense == null) return null;
  const denominator = Math.max(Math.abs(offense), Math.abs(defense), 1e-9);
  const signed = direction === 'lower' ? (defense - offense) / denominator : (offense - defense) / denominator;
  return round(Math.max(-1, Math.min(1, signed)) * 100);
}

function confidence(coverage, metricCount) {
  const sample = Math.min(1, coverage / 8);
  const completeness = metricCount ? Math.min(1, metricCount / 4) : 0;
  return Math.round((0.65 * sample + 0.35 * completeness) * 100);
}

function matchupGroup(group, gamesA, gamesB, names) {
  const rows = group.metrics.map(metric => {
    const a = summarize(gamesA, metric);
    const b = summarize(gamesB, metric);
    const scoreA = matchupScore(a.value, b.value, metric[1]);
    const scoreB = matchupScore(b.value, a.value, metric[1]);
    return { metric: metric[0], direction: metric[1], A: a.value, B: b.value, scoreA, scoreB, available: a.value !== null && b.value !== null, coverage: { A: a.observations, B: b.observations } };
  });
  const available = rows.filter(row => row.available);
  const score = available.length ? round(mean(available.map(row => row.scoreA))) : null;
  const advantage = score === null ? 'Unavailable' : Math.abs(score) < 5 ? 'Balanced / canceling' : score > 0 ? names.A : names.B;
  const top = [...available].sort((a, b) => Math.abs(b.scoreA) - Math.abs(a.scoreA))[0];
  const completeness = rows.length ? round(available.length / rows.length * 100) : 0;
  const coverage = Math.min(...rows.map(row => Math.min(row.coverage.A, row.coverage.B)));
  return {
    id: group.id, title: group.title, sideA: group.sideA, sideB: group.sideB, advantage, score, confidence: confidence(Number.isFinite(coverage) ? coverage : 0, available.length),
    dataCompleteness: completeness, playerLevelAvailable: false, metrics: rows,
    explanation: score === null
      ? 'No comparable team-game observations were available for this positional group; no advantage score was manufactured.'
      : `${advantage === 'Balanced / canceling' ? 'The available unit signals largely cancel.' : `${advantage} has the stronger available profile`}${top ? `, led by ${top.metric.toLowerCase()} (${round(top.A)} vs ${round(top.B)}).` : '.'} This is contextual evidence, not a change to the production projection.`,
    limitations: ['The current provider payload is team-game aggregate data; player identities, snap/route counts, assignments, pressure charting, and positional participation are not available.']
  };
}

export function buildPositionalMatchupIntelligence({ sport, gamesA = [], gamesB = [], names = { A: 'Team A', B: 'Team B' } }) {
  if (sport !== 'football') return {
    version: 'positional-matchup-v1', status: 'limited', sport, available: false, teams: names, matchups: [],
    limitations: ['Positional player/unit fields are not present in the current basketball provider payload. The existing basketball relational matrix remains unchanged.'],
    note: 'No positional score is shown until a provider supplies reliable player or positional-group observations.'
  };
  const matchups = FOOTBALL_GROUPS.map(group => matchupGroup(group, gamesA, gamesB, names));
  const available = matchups.filter(item => item.score !== null);
  return {
    version: 'positional-matchup-v1', status: available.length ? 'available' : 'limited', sport, available: available.length > 0, teams: names,
    matchups,
    summary: {
      advantages: available.filter(item => item.score > 5).map(item => item.title),
      disadvantages: available.filter(item => item.score < -5).map(item => item.title),
      canceling: available.filter(item => Math.abs(item.score) <= 5).map(item => item.title),
      reinforcingSignals: available.filter(item => Math.abs(item.score) >= 15).length >= 2
    },
    limitations: ['Player-level matchup evaluation is unavailable without player identities and participation data.', 'Team-game aggregate proxies are descriptive and do not establish causation.', 'Missing metrics are excluded from scores and confidence rather than treated as zero.'],
    note: 'Independent context layer. It does not rewrite, override, or weight the opposing-stat-50-50-v1 baseline.'
  };
}
