// Strength of Schedule (SOS) foundation module.
// Strictly uses verified provider data — never invents missing ranks, records, or adjustments.

const num = value => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const mean = arr => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
const median = arr => {
  if (!arr.length) return null;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const round2 = value => (value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Math.round(Number(value) * 100) / 100);
const round1 = value => (value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Math.round(Number(value) * 10) / 10);

export function parseOrdinalRank(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) return raw;
  const text = String(raw).trim();
  if (!text || text === '-' || text === '—' || /^n\/?a$/i.test(text)) return null;
  const match = text.match(/(\d+)/);
  if (!match) return null;
  const rank = Number(match[1]);
  return Number.isInteger(rank) && rank >= 1 ? rank : null;
}

export function normalizePowerIndexTeam(entry, categoriesMeta = [], sport = 'basketball', source = 'ESPN Power Index') {
  const team = entry?.team || {};
  const id = team.id != null ? String(team.id) : null;
  const name = team.displayName || team.shortDisplayName || team.location || null;
  if (!id && !name) return null;

  const fieldMap = {};
  const rankMap = {};
  for (const cat of entry?.categories || []) {
    const meta = categoriesMeta.find(m => m.name === cat.name);
    const names = meta?.names || [];
    const totals = cat.totals || [];
    const ranks = cat.ranks || [];
    names.forEach((fieldName, idx) => {
      if (totals[idx] !== undefined) fieldMap[`${cat.name}.${fieldName}`] = totals[idx];
      if (fieldMap[fieldName] === undefined && totals[idx] !== undefined) fieldMap[fieldName] = totals[idx];
      if (ranks[idx] !== undefined) rankMap[`${cat.name}.${fieldName}`] = ranks[idx];
      if (rankMap[fieldName] === undefined && ranks[idx] !== undefined) rankMap[fieldName] = ranks[idx];
    });
  }

  const wins = num(fieldMap['bpi.wins'] ?? fieldMap['fpi.numwins'] ?? fieldMap['wins'] ?? fieldMap['numwins']);
  const losses = num(fieldMap['bpi.losses'] ?? fieldMap['fpi.numlosses'] ?? fieldMap['losses'] ?? fieldMap['numlosses']);
  const ties = num(fieldMap['fpi.numties'] ?? fieldMap['numties']) ?? 0;
  const totalGames = wins !== null && losses !== null ? wins + losses + ties : null;
  const winPct = totalGames !== null && totalGames > 0 ? round2(((wins + ties * 0.5) / totalGames) * 100) : null;
  const record = wins !== null && losses !== null ? (ties > 0 ? `${wins}-${losses}-${ties}` : `${wins}-${losses}`) : null;

  const sosRank = parseOrdinalRank(
    sport === 'basketball'
      ? fieldMap['resume.sospastrank']
      : sport === 'football' || sport === 'nfl'
        ? fieldMap['avgsosrank']
        : null
  );
  const sosRemainingRank = parseOrdinalRank(fieldMap['sosremrank'] ?? fieldMap['sosremainingrank']);
  const sosNonConfRank = sport === 'basketball' ? parseOrdinalRank(fieldMap['resume.sosoutofconfpastrank']) : null;
  const sorRank = parseOrdinalRank(
    sport === 'basketball'
      ? fieldMap['resume.sorrank']
      : fieldMap['accomplishmentrank']
  );
  const powerRank = parseOrdinalRank(
    sport === 'football' || sport === 'nfl'
      ? (fieldMap['fpi.fpirank'] ?? fieldMap['fpirank'])
      : (fieldMap['bpi.bpirank'] ?? fieldMap['bpirank'])
  );
  const powerRating = num(
    sport === 'football' || sport === 'nfl'
      ? fieldMap['fpi.fpi'] ?? fieldMap['fpi']
      : fieldMap['bpi.bpi'] ?? fieldMap['bpi']
  );
  const offenseRating = num(fieldMap['bpi.bpioffense'] ?? fieldMap['efficiencies.offefficiency'] ?? fieldMap['offefficiency']);
  const defenseRating = num(fieldMap['bpi.bpidefense'] ?? fieldMap['efficiencies.defefficiency'] ?? fieldMap['defefficiency']);
  const offenseRank = parseOrdinalRank(
    sport === 'football' || sport === 'nfl'
      ? (fieldMap['efficiencies.offefficiencyrank'] ?? fieldMap['offefficiencyrank'])
      : (rankMap['bpi.bpioffense'] ?? rankMap['bpioffense'])
  );
  const defenseRank = parseOrdinalRank(
    sport === 'football' || sport === 'nfl'
      ? (fieldMap['efficiencies.defefficiencyrank'] ?? fieldMap['defefficiencyrank'])
      : (rankMap['bpi.bpidefense'] ?? rankMap['bpidefense'])
  );
  const top50Wins = sport === 'basketball' ? num(fieldMap['resume.top50bpiwins']) : null;
  const top50Losses = sport === 'basketball' ? num(fieldMap['resume.top50bpilosses']) : null;
  const top50Record = top50Wins !== null && top50Losses !== null ? `${top50Wins}-${top50Losses}` : null;
  const gameControlRank = parseOrdinalRank(fieldMap['gamecontrolrank']);
  const ratingSystem = sport === 'football' || sport === 'nfl' ? 'FPI' : 'BPI';
  const unitRatingLabel = sport === 'football' || sport === 'nfl' ? 'ESPN Efficiency' : 'ESPN BPI';

  return {
    id,
    name,
    abbreviation: team.abbreviation || null,
    sport,
    source,
    record,
    wins,
    losses,
    ties: ties > 0 ? ties : null,
    winPct,
    sosRank,
    sosRemainingRank,
    sosNonConfRank,
    sorRank,
    powerRank,
    powerRating: round2(powerRating),
    offenseRating: round2(offenseRating),
    defenseRating: round2(defenseRating),
    offenseRank,
    defenseRank,
    offenseRankDirection: 'lower_is_better',
    defenseRankDirection: 'lower_is_better',
    unitRatingLabel,
    top50Wins,
    top50Losses,
    top50Record,
    gameControlRank,
    ratingSystem
  };
}

export function sosThresholds(sport = 'basketball') {
  if (sport === 'football') return { majorGap: 25, moderateGap: 12, strongCutoff: 35, topTierCutoff: 25, totalTeams: 138, tierLabels: ['Top 25', '26–60', '61–100', '101+'], tierBounds: [25, 60, 100] };
  if (sport === 'nfl') return { majorGap: 10, moderateGap: 5, strongCutoff: 12, topTierCutoff: 10, totalTeams: 32, tierLabels: ['Top 10', '11–20', '21–32'], tierBounds: [10, 20] };
  if (sport === 'nba') return { majorGap: 10, moderateGap: 5, strongCutoff: 12, topTierCutoff: 10, totalTeams: 30, tierLabels: ['Top 10', '11–20', '21–30'], tierBounds: [10, 20] };
  return { majorGap: 45, moderateGap: 20, strongCutoff: 100, topTierCutoff: 50, totalTeams: 365, tierLabels: ['Top 50', '51–100', '101–200', '201+'], tierBounds: [50, 100, 200] };
}

export function classifyOpponentTier(rank, sport = 'basketball') {
  const r = num(rank);
  if (r === null || r < 1) return 'Unranked / Unavailable';
  const cfg = sosThresholds(sport);
  for (let i = 0; i < cfg.tierBounds.length; i++) {
    if (r <= cfg.tierBounds[i]) return cfg.tierLabels[i];
  }
  return cfg.tierLabels[cfg.tierLabels.length - 1];
}

function summarizeSplit(games) {
  const valid = games.filter(g => num(g.points) !== null && num(g.opponentPoints) !== null);
  const wins = valid.filter(g => Number(g.points) > Number(g.opponentPoints)).length;
  const losses = valid.filter(g => Number(g.points) < Number(g.opponentPoints)).length;
  const pf = mean(valid.map(g => Number(g.points)));
  const pa = mean(valid.map(g => Number(g.opponentPoints)));
  const margin = pf !== null && pa !== null ? pf - pa : null;
  const oppRanks = games.map(g => num(g.opponentPowerRank)).filter(r => r !== null && r >= 1);
  return {
    games: games.length,
    scoredGames: valid.length,
    record: valid.length ? `${wins}-${losses}` : null,
    wins: valid.length ? wins : null,
    losses: valid.length ? losses : null,
    pointsFor: round1(pf),
    pointsAgainst: round1(pa),
    margin: round1(margin),
    avgOpponentPowerRank: round1(mean(oppRanks))
  };
}

const percentile = (sorted, p) => {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
};

const stdDev = arr => {
  if (arr.length < 2) return null;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((sum, x) => sum + (x - m) ** 2, 0) / arr.length);
};

/**
 * Normalizes a rank into a consistent 0–100 strength score where higher ALWAYS means stronger opponent.
 * Missing or invalid ranks return null (never converted to zero).
 */
export function normalizeRankToStrengthScore(rank, totalTeams, direction = 'lower_is_better') {
  const r = num(rank);
  const n = num(totalTeams);
  if (r === null || r < 1 || n === null || n < 1) return null;
  if (n === 1) return 100;
  const clamped = Math.min(Math.max(r, 1), n);
  const raw = direction === 'higher_is_better'
    ? ((clamped - 1) / (n - 1)) * 100
    : ((n - clamped) / (n - 1)) * 100;
  return round2(raw);
}

function filterCompletedUniqueGames(games = [], asOf = null) {
  const cutoffMs = asOf ? Date.parse(asOf) : null;
  const hasCutoff = Number.isFinite(cutoffMs);
  const seen = new Set();
  const eligible = [];
  let excludedFutureOrIncomplete = 0;
  let excludedDuplicates = 0;

  for (const g of Array.isArray(games) ? games : []) {
    if (!g || typeof g !== 'object') continue;
    // Exclude non-completed games when status is explicitly provided.
    if (g.status && g.status !== 'completed') {
      excludedFutureOrIncomplete++;
      continue;
    }
    if (hasCutoff && g.date) {
      const ts = Date.parse(g.date);
      if (Number.isFinite(ts) && ts >= cutoffMs) {
        excludedFutureOrIncomplete++;
        continue;
      }
    }
    const key = g.gameId != null && String(g.gameId).trim() !== ''
      ? String(g.gameId)
      : `${g.date || ''}:${g.opponentId || g.opponent || ''}`;
    if (seen.has(key)) {
      excludedDuplicates++;
      continue;
    }
    seen.add(key);
    eligible.push(g);
  }
  return { eligible, excludedFutureOrIncomplete, excludedDuplicates };
}

function classifyStrengthDelta(delta) {
  if (delta === null) return 'Unavailable';
  if (delta >= 5) return 'Tougher than league average';
  if (delta <= -5) return 'Softer than league average';
  return 'Near league average';
}

export function computeScheduleComponent({
  games = [],
  side = 'osos',
  sport = 'basketball',
  totalTeams = null,
  leagueAvgRating = null,
  ratingSystem = null,
  unitRatingLabel = null,
  asOf = null
} = {}) {
  const cfg = sosThresholds(sport);
  const effectiveTotal = num(totalTeams) && num(totalTeams) >= 1 ? Math.round(num(totalTeams)) : cfg.totalTeams;
  const isOsos = side === 'osos';
  const label = isOsos ? 'Offensive Strength of Schedule (OSOS)' : 'Defensive Strength of Schedule (DSOS)';
  const shortLabel = isOsos ? 'OSOS' : 'DSOS';
  const question = isOsos
    ? 'How difficult have the opposing defenses been that this team has faced?'
    : 'How difficult have the opposing offenses been that this team’s defense has had to stop?';
  const opponentUnit = isOsos ? 'defense' : 'offense';

  const { eligible, excludedFutureOrIncomplete, excludedDuplicates } = filterCompletedUniqueGames(games, asOf);

  const enriched = eligible.map(g => {
    const oppOffRank = num(g.opponentOffenseRank);
    const oppDefRank = num(g.opponentDefenseRank);
    const oppOffRating = num(g.opponentOffenseRating);
    const oppDefRating = num(g.opponentDefenseRating);
    const targetRank = isOsos ? oppDefRank : oppOffRank;
    const targetRating = isOsos ? oppDefRating : oppOffRating;
    const direction = (isOsos ? g.opponentDefenseRankDirection : g.opponentOffenseRankDirection) || 'lower_is_better';
    const strengthScore = normalizeRankToStrengthScore(targetRank, effectiveTotal, direction);
    return {
      gameId: g.gameId != null ? String(g.gameId) : null,
      date: g.date || null,
      opponent: g.opponent || 'Unknown opponent',
      opponentId: g.opponentId != null ? String(g.opponentId) : null,
      homeOrAway: g.homeOrAway || null,
      opponentOffenseRank: oppOffRank,
      opponentDefenseRank: oppDefRank,
      opponentOffenseRating: round2(oppOffRating),
      opponentDefenseRating: round2(oppDefRating),
      targetRank,
      targetRating: round2(targetRating),
      rankDirection: direction,
      strengthScore,
      included: strengthScore !== null
    };
  });

  const included = enriched.filter(row => row.included);
  const includedCount = included.length;
  const missingCount = enriched.length - includedCount;
  const weightPct = includedCount > 0 ? round2(100 / includedCount) : null;

  const opponents = enriched.map(row => ({
    ...row,
    weightPct: row.included ? weightPct : null,
    contribution: row.included ? round2(row.strengthScore / includedCount) : null,
    tier: row.targetRank !== null ? classifyOpponentTier(row.targetRank, sport) : 'Unranked / Unavailable',
    note: row.included ? null : `Missing opponent ${opponentUnit} ranking — excluded (never treated as zero)`
  }));

  const scores = included.map(r => r.strengthScore);
  const ranks = included.map(r => r.targetRank);
  const ratings = included.map(r => r.targetRating).filter(v => v !== null);
  const sortedScores = [...scores].sort((a, b) => a - b);

  const rawScore = mean(scores);
  const score = round2(rawScore);
  const medianScore = round2(median(scores));
  const avgRank = round1(mean(ranks));
  const medRank = round1(median(ranks));
  const avgRating = round2(mean(ratings));
  const medRating = round2(median(ratings));

  const strongest = includedCount
    ? [...included].sort((a, b) => b.strengthScore - a.strengthScore || a.targetRank - b.targetRank)[0]
    : null;
  const weakest = includedCount
    ? [...included].sort((a, b) => a.strengthScore - b.strengthScore || b.targetRank - a.targetRank)[0]
    : null;

  const tiers = {};
  for (const tLabel of cfg.tierLabels) tiers[tLabel] = 0;
  for (const row of included) {
    const t = classifyOpponentTier(row.targetRank, sport);
    tiers[t] = (tiers[t] || 0) + 1;
  }
  const byTier = cfg.tierLabels.map(tLabel => ({
    tier: tLabel,
    games: tiers[tLabel] || 0,
    sharePct: includedCount ? round1(((tiers[tLabel] || 0) / includedCount) * 100) : null
  }));
  if (missingCount > 0) {
    byTier.push({
      tier: 'Missing rank',
      games: missingCount,
      sharePct: enriched.length ? round1((missingCount / enriched.length) * 100) : null
    });
  }

  const leagueAvgScore = 50;
  const scoreDeltaFromLeague = rawScore !== null ? round2(rawScore - leagueAvgScore) : null;
  const effectiveLeagueRating = num(leagueAvgRating);
  const ratingDeltaFromLeague = avgRating !== null && effectiveLeagueRating !== null
    ? round2(avgRating - effectiveLeagueRating)
    : null;

  const pickExtreme = row => row ? {
    gameId: row.gameId,
    date: row.date,
    opponent: row.opponent,
    opponentId: row.opponentId,
    rank: row.targetRank,
    rating: row.targetRating,
    strengthScore: row.strengthScore
  } : null;

  return {
    side,
    shortLabel,
    label,
    question,
    opponentUnit,
    ratingSystem: ratingSystem || (sport === 'football' || sport === 'nfl' ? 'FPI' : 'BPI'),
    unitRatingLabel: unitRatingLabel || (sport === 'football' || sport === 'nfl' ? 'ESPN Efficiency' : 'ESPN BPI'),
    totalTeams: effectiveTotal,
    rankDirection: 'lower_is_better',
    weighting: 'equal_game_weight',
    equalWeightPct: weightPct,
    score,
    medianScore,
    averageRank: avgRank,
    medianRank: medRank,
    averageRating: avgRating,
    medianRating: medRating,
    strongestOpponent: pickExtreme(strongest),
    weakestOpponent: pickExtreme(weakest),
    includedGames: includedCount,
    totalCompletedGames: eligible.length,
    missingOpponents: missingCount,
    excludedFutureOrIncomplete,
    excludedDuplicates,
    distribution: {
      minScore: sortedScores.length ? round2(sortedScores[0]) : null,
      p25Score: round2(percentile(sortedScores, 0.25)),
      medianScore,
      p75Score: round2(percentile(sortedScores, 0.75)),
      maxScore: sortedScores.length ? round2(sortedScores[sortedScores.length - 1]) : null,
      stdDevScore: round2(stdDev(scores)),
      byTier
    },
    leagueRelative: {
      leagueAvgScore,
      scoreDeltaFromLeague,
      leagueAvgRating: round2(effectiveLeagueRating),
      ratingDeltaFromLeague,
      classification: classifyStrengthDelta(scoreDeltaFromLeague)
    },
    opponents,
    formula: `${shortLabel} = mean(normalized opponent ${opponentUnit} strength across completed games); normalized score = (N - rank) / (N - 1) × 100 so 100 = #1 toughest and 0 = #N softest.`,
    note: missingCount
      ? `${missingCount} completed game(s) missing opponent ${opponentUnit} rank were excluded rather than treated as zero.`
      : 'All completed games in this sample have verified opponent rankings.'
  };
}

export function summarizeOsosDsos({
  games = [],
  teamSos = null,
  sport = 'basketball',
  totalTeams = null,
  leagueContext = null,
  asOf = null
} = {}) {
  const effectiveTotal = leagueContext?.totalTeams ?? teamSos?.totalTeams ?? totalTeams ?? sosThresholds(sport).totalTeams;
  const ratingSystem = leagueContext?.ratingSystem || teamSos?.ratingSystem || (sport === 'football' || sport === 'nfl' ? 'FPI' : 'BPI');
  const unitRatingLabel = leagueContext?.unitRatingLabel || teamSos?.unitRatingLabel || (sport === 'football' || sport === 'nfl' ? 'ESPN Efficiency' : 'ESPN BPI');
  return {
    osos: computeScheduleComponent({
      games,
      side: 'osos',
      sport,
      totalTeams: effectiveTotal,
      leagueAvgRating: leagueContext?.defenseRatingMean ?? null,
      ratingSystem,
      unitRatingLabel,
      asOf
    }),
    dsos: computeScheduleComponent({
      games,
      side: 'dsos',
      sport,
      totalTeams: effectiveTotal,
      leagueAvgRating: leagueContext?.offenseRatingMean ?? null,
      ratingSystem,
      unitRatingLabel,
      asOf
    })
  };
}

export function summarizeWindowSchedule(games = [], teamSos = null, sport = 'basketball', { leagueContext = null, asOf = null } = {}) {
  const cfg = sosThresholds(sport);
  const effectiveTotal = leagueContext?.totalTeams ?? cfg.totalTeams;
  const validGames = Array.isArray(games) ? games : [];
  const powerRanks = validGames.map(g => num(g.opponentPowerRank)).filter(r => r !== null && r >= 1);
  const nationalRanks = validGames.map(g => num(g.opponentRank)).filter(r => r !== null && r >= 1);
  const oppWinPcts = validGames.map(g => num(g.opponentWinPct)).filter(v => v !== null);
  const oppSosRanks = validGames.map(g => num(g.opponentSosRank)).filter(r => r !== null && r >= 1);

  const tiers = {};
  for (const label of cfg.tierLabels) tiers[label] = [];
  const unknownTier = [];
  const vsStrong = [];
  const vsWeaker = [];

  for (const g of validGames) {
    const pr = num(g.opponentPowerRank);
    if (pr === null || pr < 1) {
      unknownTier.push(g);
      continue;
    }
    const label = classifyOpponentTier(pr, sport);
    if (!tiers[label]) tiers[label] = [];
    tiers[label].push(g);
    if (pr <= cfg.strongCutoff) vsStrong.push(g);
    else vsWeaker.push(g);
  }

  const tierSplits = cfg.tierLabels.map(label => ({ tier: label, ...summarizeSplit(tiers[label]) }));
  if (unknownTier.length) tierSplits.push({ tier: 'Unknown rank', ...summarizeSplit(unknownTier) });

  const scored = validGames.filter(g => num(g.points) !== null && num(g.opponentPoints) !== null);
  const sampleWins = scored.filter(g => Number(g.points) > Number(g.opponentPoints)).length;
  const sampleLosses = scored.filter(g => Number(g.points) < Number(g.opponentPoints)).length;
  const sampleWinPct = scored.length ? round2((sampleWins / scored.length) * 100) : null;

  const { osos, dsos } = summarizeOsosDsos({
    games: validGames,
    teamSos,
    sport,
    totalTeams: effectiveTotal,
    leagueContext,
    asOf
  });

  return {
    sport,
    source: teamSos?.source || null,
    ratingSystem: teamSos?.ratingSystem || (sport === 'football' || sport === 'nfl' ? 'FPI' : 'BPI'),
    unitRatingLabel: teamSos?.unitRatingLabel || (sport === 'football' || sport === 'nfl' ? 'ESPN Efficiency' : 'ESPN BPI'),
    record: teamSos?.record || (scored.length ? `${sampleWins}-${sampleLosses}` : null),
    winPct: teamSos?.winPct ?? sampleWinPct,
    sampleRecord: scored.length ? `${sampleWins}-${sampleLosses}` : null,
    sampleGames: validGames.length,
    sosRank: teamSos?.sosRank ?? null,
    sosRemainingRank: teamSos?.sosRemainingRank ?? null,
    sosNonConfRank: teamSos?.sosNonConfRank ?? null,
    sorRank: teamSos?.sorRank ?? null,
    powerRank: teamSos?.powerRank ?? null,
    powerRating: teamSos?.powerRating ?? null,
    offenseRating: teamSos?.offenseRating ?? null,
    defenseRating: teamSos?.defenseRating ?? null,
    offenseRank: teamSos?.offenseRank ?? null,
    defenseRank: teamSos?.defenseRank ?? null,
    top50Record: teamSos?.top50Record ?? null,
    gameControlRank: teamSos?.gameControlRank ?? null,
    totalTeams: effectiveTotal,
    osos,
    dsos,
    windowOpponents: {
      games: validGames.length,
      rankedPowerGames: powerRanks.length,
      rankedNationalGames: nationalRanks.length,
      avgOpponentPowerRank: round1(mean(powerRanks)),
      medianOpponentPowerRank: round1(median(powerRanks)),
      toughestOpponentRank: powerRanks.length ? Math.min(...powerRanks) : null,
      softestOpponentRank: powerRanks.length ? Math.max(...powerRanks) : null,
      avgOpponentNationalRank: round1(mean(nationalRanks)),
      avgOpponentWinPct: round1(mean(oppWinPcts)),
      avgOpponentSosRank: round1(mean(oppSosRanks)),
      shareVsTopStrongPct: validGames.length && powerRanks.length ? round1((vsStrong.length / validGames.length) * 100) : null
    },
    splits: {
      strongLabel: `Top ${cfg.strongCutoff}`,
      weakerLabel: `${cfg.strongCutoff + 1}+`,
      vsStrong: summarizeSplit(vsStrong),
      vsWeaker: summarizeSplit(vsWeaker),
      byTier: tierSplits
    }
  };
}

function compareSidePair(scoreA, scoreB, rankA, rankB, nameA, nameB, unitLabel) {
  const scoreGap = scoreA !== null && scoreB !== null ? round2(Math.abs(scoreA - scoreB)) : null;
  const rankGap = rankA !== null && rankB !== null ? round1(Math.abs(rankA - rankB)) : null;
  let winner = null;
  if (scoreA !== null && scoreB !== null) {
    winner = Math.abs(scoreA - scoreB) < 0.05 ? 'TIE' : scoreA > scoreB ? 'A' : 'B';
  }
  const winnerName = winner === 'A' ? nameA : winner === 'B' ? nameB : null;
  const loserName = winner === 'A' ? nameB : winner === 'B' ? nameA : null;
  const wScore = winner === 'A' ? scoreA : winner === 'B' ? scoreB : null;
  const lScore = winner === 'A' ? scoreB : winner === 'B' ? scoreA : null;
  const summary = winner === 'TIE'
    ? `Both teams faced comparable opposing ${unitLabel} (${scoreA} vs ${scoreB}).`
    : winnerName
      ? `${winnerName} faced tougher opposing ${unitLabel} (${wScore} vs ${lScore}, +${scoreGap} pts on 0–100 scale${rankGap !== null ? `, ${rankGap} avg rank spots tougher` : ''}) than ${loserName}.`
      : `Opponent ${unitLabel} ranking data is unavailable for one or both teams.`;
  return { winner, winnerName, scoreGap, rankGap, summary };
}

export function compareStrengthOfSchedule({
  sport = 'basketball',
  teamAName = 'Team A',
  teamBName = 'Team B',
  teamASos = null,
  teamBSos = null,
  gamesA = [],
  gamesB = [],
  leagueContext = null,
  season = null,
  asOf = null
}) {
  const cfg = sosThresholds(sport);
  const A = summarizeWindowSchedule(gamesA, teamASos, sport, { leagueContext, asOf });
  const B = summarizeWindowSchedule(gamesB, teamBSos, sport, { leagueContext, asOf });

  const sosGap = A.sosRank !== null && B.sosRank !== null ? Math.abs(A.sosRank - B.sosRank) : null;
  const tougherBySos = sosGap === null || sosGap === 0 ? null : A.sosRank < B.sosRank ? 'A' : 'B';

  const avgRankA = A.windowOpponents.avgOpponentPowerRank;
  const avgRankB = B.windowOpponents.avgOpponentPowerRank;
  const avgOppRankGap = avgRankA !== null && avgRankB !== null ? round1(Math.abs(avgRankA - avgRankB)) : null;
  const tougherInWindow = avgOppRankGap === null || avgOppRankGap < 1 ? null : avgRankA < avgRankB ? 'A' : 'B';

  const winPctGap = A.winPct !== null && B.winPct !== null ? round1(Math.abs(A.winPct - B.winPct)) : null;
  const similarRecord = winPctGap !== null && winPctGap <= 18;

  const effectiveGap = sosGap ?? avgOppRankGap;
  let severity = 'unavailable';
  let label = 'SOS unavailable';
  if (effectiveGap !== null) {
    if (effectiveGap >= cfg.majorGap) {
      severity = 'major';
      label = similarRecord ? 'Similar record · MAJOR SOS gap' : 'MAJOR SOS gap';
    } else if (effectiveGap >= cfg.moderateGap) {
      severity = 'moderate';
      label = similarRecord ? 'Similar record · Moderate SOS gap' : 'Moderate SOS gap';
    } else {
      severity = 'comparable';
      label = 'Comparable schedule strength';
    }
  }

  let headline = 'Verified Strength of Schedule ranking is unavailable for one or both teams.';
  const tougherSide = tougherBySos || tougherInWindow;
  const tougherName = tougherSide === 'A' ? teamAName : tougherSide === 'B' ? teamBName : null;
  const softerName = tougherSide === 'A' ? teamBName : tougherSide === 'B' ? teamAName : null;
  const tougherRank = tougherSide === 'A' ? A.sosRank : tougherSide === 'B' ? B.sosRank : null;
  const softerRank = tougherSide === 'A' ? B.sosRank : tougherSide === 'B' ? A.sosRank : null;

  if (sosGap !== null && tougherName && softerName) {
    const recNote = similarRecord && A.record && B.record
      ? `Both teams carry similar records (${A.record} vs ${B.record}), but the path was not the same: `
      : '';
    if (severity === 'comparable') {
      headline = `${recNote}${teamAName} (#${A.sosRank} SOS) and ${teamBName} (#${B.sosRank} SOS) faced comparable schedule strength (${sosGap} spots apart).`;
    } else {
      headline = `${recNote}${tougherName} played a much tougher schedule (#${tougherRank} SOS) than ${softerName} (#${softerRank} SOS) — a ${sosGap}-spot gap. Raw stats and records should NOT be treated as equal.`;
    }
  } else if (avgOppRankGap !== null && tougherName && softerName) {
    const tAvg = tougherSide === 'A' ? avgRankA : avgRankB;
    const sAvg = tougherSide === 'A' ? avgRankB : avgRankA;
    headline = `In this sample, ${tougherName} faced a tougher average opponent (#${tAvg} ${A.ratingSystem}) than ${softerName} (#${sAvg} ${A.ratingSystem}) — a ${avgOppRankGap}-spot gap.`;
  }

  const recordMismatchAlert = severity === 'major' && similarRecord;

  const defCmp = compareSidePair(A.osos.score, B.osos.score, A.osos.averageRank, B.osos.averageRank, teamAName, teamBName, 'defenses');
  const offCmp = compareSidePair(A.dsos.score, B.dsos.score, A.dsos.averageRank, B.dsos.averageRank, teamAName, teamBName, 'offenses');

  const overallAvgA = A.osos.score !== null && A.dsos.score !== null ? round2((A.osos.score + A.dsos.score) / 2) : null;
  const overallAvgB = B.osos.score !== null && B.dsos.score !== null ? round2((B.osos.score + B.dsos.score) / 2) : null;
  const overallGap = overallAvgA !== null && overallAvgB !== null ? round2(Math.abs(overallAvgA - overallAvgB)) : null;
  const overallWinner = overallGap === null ? tougherSide : overallGap < 0.05 ? 'TIE' : overallAvgA > overallAvgB ? 'A' : 'B';
  const overallWinnerName = overallWinner === 'A' ? teamAName : overallWinner === 'B' ? teamBName : null;

  const splitComparison = {
    teamAName,
    teamBName,
    tougherOpposingDefenses: defCmp.winner,
    tougherOpposingDefensesName: defCmp.winnerName,
    ososScoreGap: defCmp.scoreGap,
    ososRankGap: defCmp.rankGap,
    defensesSummary: defCmp.summary,
    tougherOpposingOffenses: offCmp.winner,
    tougherOpposingOffensesName: offCmp.winnerName,
    dsosScoreGap: offCmp.scoreGap,
    dsosRankGap: offCmp.rankGap,
    offensesSummary: offCmp.summary,
    overallCompetitiveSchedule: {
      teamAAverage: overallAvgA,
      teamBAverage: overallAvgB,
      gap: overallGap,
      tougherTeam: overallWinner,
      tougherTeamName: overallWinnerName,
      summary: overallAvgA !== null && overallAvgB !== null
        ? (overallWinner === 'TIE'
            ? `Equal average of separate OSOS and DSOS scores (${overallAvgA} vs ${overallAvgB}).`
            : `${overallWinnerName} faced the tougher overall competitive schedule (avg of OSOS & DSOS: ${overallWinner === 'A' ? overallAvgA : overallAvgB} vs ${overallWinner === 'A' ? overallAvgB : overallAvgA}; both components remain separate above).`)
        : tougherName
          ? `By provider SOS rank, ${tougherName} faced the tougher overall schedule (#${tougherRank ?? avgRankA} vs #${softerRank ?? avgRankB}).`
          : 'Overall competitive schedule comparison unavailable.'
    }
  };

  const powerRankingContext = {
    weightsModified: false,
    teamA: {
      name: teamAName,
      powerRank: A.powerRank,
      ososScore: A.osos.score,
      ososAverageRank: A.osos.averageRank,
      dsosScore: A.dsos.score,
      dsosAverageRank: A.dsos.averageRank,
      sosRank: A.sosRank
    },
    teamB: {
      name: teamBName,
      powerRank: B.powerRank,
      ososScore: B.osos.score,
      ososAverageRank: B.osos.averageRank,
      dsosScore: B.dsos.score,
      dsosAverageRank: B.dsos.averageRank,
      sosRank: B.sosRank
    },
    note: 'OSOS and DSOS are exposed transparently as additional evidence for the existing power-ranking methodology. No weights or production formulas were modified.'
  };

  return {
    sport,
    season: season ?? leagueContext?.season ?? null,
    asOf: asOf ?? null,
    dataTimestamp: leagueContext?.lastUpdated || leagueContext?.retrievedAt || asOf || null,
    ratingSystem: A.ratingSystem,
    unitRatingLabel: A.unitRatingLabel,
    totalTeams: A.totalTeams,
    severity,
    label,
    recordMismatchAlert,
    similarRecord,
    winPctGap,
    sosGap,
    avgOppRankGap,
    tougherTeam: tougherSide,
    tougherTeamName: tougherName,
    headline,
    A,
    B,
    splitComparison,
    powerRankingContext,
    thresholds: { majorGap: cfg.majorGap, moderateGap: cfg.moderateGap, strongCutoff: cfg.strongCutoff },
    note: 'Real provider Strength of Schedule context (including separate OSOS and DSOS) is displayed alongside—never silently replacing—the raw 50/50 Relational Matrix baseline. Missing ranks stay blank.'
  };
}

export function quickSosMismatch(homeSos, awaySos, sport = 'basketball', homeName = 'Home', awayName = 'Away') {
  if (!homeSos || !awaySos) return null;
  const cfg = sosThresholds(sport);
  const hRank = num(homeSos.sosRank);
  const aRank = num(awaySos.sosRank);
  if (hRank === null || aRank === null) return null;
  const gap = Math.abs(hRank - aRank);
  const tougher = gap === 0 ? null : hRank < aRank ? 'home' : 'away';
  const winPctGap = homeSos.winPct !== null && awaySos.winPct !== null ? Math.abs(homeSos.winPct - awaySos.winPct) : null;
  const similarRecord = winPctGap !== null && winPctGap <= 18;
  const severity = gap >= cfg.majorGap ? 'major' : gap >= cfg.moderateGap ? 'moderate' : 'comparable';
  return {
    gap,
    tougher,
    tougherName: tougher === 'home' ? homeName : tougher === 'away' ? awayName : null,
    severity,
    similarRecord,
    recordMismatchAlert: severity === 'major' && similarRecord,
    summary: tougher
      ? `${tougher === 'home' ? homeName : awayName} SOS #${tougher === 'home' ? hRank : aRank} vs #${tougher === 'home' ? aRank : hRank} (${gap} spots tougher)`
      : `Equal SOS #${hRank}`
  };
}
