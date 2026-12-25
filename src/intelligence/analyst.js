// Independent Strategic Intelligence Engine for Raw Numbers.
// Pure, additive analytical layer: interrogates existing verified statistics,
// generates and tests hypotheses, runs a chess-style game-script simulation,
// and compares conclusions against the untouched Relational Matrix & Monte Carlo.

const num = v => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const round1 = v => (num(v) === null ? null : Math.round(Number(v) * 10) / 10);
const round2 = v => (num(v) === null ? null : Math.round(Number(v) * 100) / 100);
const fmt = v => (num(v) === null ? 'unavailable' : String(round2(v)));

const REPORT_SECTIONS = Object.freeze([
  'theMatchup',
  'theAdvantages',
  'theHiddenMismatch',
  'theStrategicBattle',
  'theAiDiscovery',
  'theSimulation',
  'theDisagreement',
  'theFinalPrediction'
]);

export { REPORT_SECTIONS };

function getRow(windowObj, key) {
  return (windowObj?.rows || []).find(r => r.key === key) || null;
}

function teamSideName(result, side) {
  return result?.teams?.[side]?.name || (side === 'A' ? 'Team A' : 'Team B');
}

function extractMatchupSnapshot(result, selectedWindow = 'season') {
  const w = result?.windows?.[selectedWindow] || result?.windows?.season;
  if (!w) throw Object.assign(new Error('Invalid research window for strategic analysis.'), { status: 400 });
  const nameA = teamSideName(result, 'A');
  const nameB = teamSideName(result, 'B');
  const sport = result?.sport || 'basketball';
  const sos = w.strengthOfSchedule || result?.strengthOfSchedule || null;
  const baseline = w.midpointBaseline || { A: null, B: null, margin: null, total: null };
  const sparseRef = w.sparseMidpointReference || null;
  const activeProj = w.activeProjection || baseline;
  const mc = w.monteCarlo?.status === 'available' ? w.monteCarlo : null;
  const rows = Array.isArray(w.rows) ? w.rows : [];
  const rowMap = Object.fromEntries(rows.map(r => [r.key, r]));

  return {
    sport,
    window: selectedWindow,
    windowLabel: w.label || selectedWindow,
    asOf: result?.asOf || null,
    season: result?.season || null,
    league: result?.league || null,
    nameA,
    nameB,
    gameCounts: w.gameCounts || { A: 0, B: 0 },
    baseline,
    sparseRef,
    activeProj,
    mc,
    sos,
    rows,
    rowMap,
    categories: w.categories || {},
    reconstruction: w.reconstruction || null,
    seasonWindow: result?.windows?.season || null,
    last5Window: result?.windows?.last5 || null,
    last3Window: result?.windows?.last3 || null
  };
}

function rankAdvantages(snap) {
  const items = [];
  for (const r of snap.rows) {
    if (r.favoredTeam !== 'A' && r.favoredTeam !== 'B') continue;
    const scale = r.projectionA !== null && r.projectionB !== null
      ? (Math.abs(r.projectionA) + Math.abs(r.projectionB)) / 2
      : 0;
    const relStrength = scale > 0 && r.advantageMagnitude !== null
      ? (r.advantageMagnitude / scale) * 100
      : r.advantageMagnitude ?? 0;
    items.push({
      key: r.key,
      label: r.label,
      category: r.category,
      unit: r.unit,
      direction: r.direction,
      favoredTeam: r.favoredTeam,
      favoredName: r.favoredTeam === 'A' ? snap.nameA : snap.nameB,
      projectionA: r.projectionA,
      projectionB: r.projectionB,
      offenseA: r.offenseA,
      defenseAllowedA: r.defenseAllowedA,
      offenseB: r.offenseB,
      defenseAllowedB: r.defenseAllowedB,
      favorableDifferential: r.favorableDifferential,
      relativePct: round1(relStrength),
      evidenceId: `${snap.window}.metric.${r.key}`
    });
  }
  const sortByRel = arr => [...arr].sort((x, y) => (y.relativePct ?? 0) - (x.relativePct ?? 0));
  return {
    teamA: sortByRel(items.filter(i => i.favoredTeam === 'A')),
    teamB: sortByRel(items.filter(i => i.favoredTeam === 'B')),
    all: sortByRel(items)
  };
}

function computeScoringChannels(snap, side) {
  if (snap.sport !== 'basketball') return null;
  const twoM = getRow(snap.seasonWindow || { rows: snap.rows }, 'twoPointMade');
  const threeM = getRow(snap.seasonWindow || { rows: snap.rows }, 'threePointMade');
  const ftM = getRow(snap.seasonWindow || { rows: snap.rows }, 'freeThrowsMade');
  const ptsRow = getRow({ rows: snap.rows }, 'points');
  const offKey = side === 'A' ? 'offenseA' : 'offenseB';
  const oppDefKey = side === 'A' ? 'defenseAllowedB' : 'defenseAllowedA';
  const v2 = num(twoM?.[offKey]);
  const v3 = num(threeM?.[offKey]);
  const vF = num(ftM?.[offKey]);
  const pts = num(ptsRow?.[offKey]);
  if (v2 === null || v3 === null || vF === null) return null;
  const p2 = v2 * 2;
  const p3 = v3 * 3;
  const pF = vF;
  const total = p2 + p3 + pF;
  if (total <= 0) return null;
  return {
    twoPtPoints: round1(p2),
    threePtPoints: round1(p3),
    ftPoints: round1(pF),
    twoPtSharePct: round1((p2 / total) * 100),
    threePtSharePct: round1((p3 / total) * 100),
    ftSharePct: round1((pF / total) * 100),
    totalChannelPoints: round1(total),
    reportedPoints: round1(pts),
    oppThreeAllowed: num(threeM?.[oppDefKey]),
    oppTwoAllowed: num(twoM?.[oppDefKey]),
    oppFtAllowed: num(ftM?.[oppDefKey])
  };
}

/**
 * Tier 1 — Autonomous Matchup Questioning.
 * Investigates the core strategic questions PLUS discovers matchup-specific questions from anomalies.
 */
export function investigateQuestions(result, selectedWindow = 'season') {
  const snap = extractMatchupSnapshot(result, selectedWindow);
  const adv = rankAdvantages(snap);
  const topA = adv.teamA[0] || null;
  const topB = adv.teamB[0] || null;
  const sos = snap.sos;
  const rMap = snap.rowMap;
  const pts = rMap.points || null;
  const pace = rMap.possessions || null;
  const tov = rMap.turnovers || null;
  const orb = rMap.offensiveRebounds || null;
  const extra = rMap.extraScoringOpportunities || null;
  const pot = rMap.pointsOffTurnovers || null;
  const ast = rMap.assists || null;
  const chA = computeScoringChannels(snap, 'A');
  const chB = computeScoringChannels(snap, 'B');

  const questions = [];
  const pushQ = (id, category, question, finding, evidenceIds, priority = 'normal') => {
    questions.push({ id, category, question, finding, evidenceIds, priority });
  };

  pushQ(
    'q_strengths',
    'strengths',
    'What does each team do exceptionally well?',
    `${snap.nameA}'s sharpest relative edge is ${topA ? `${topA.label} (${fmt(topA.projectionA)} vs ${fmt(topA.projectionB)}, +${fmt(topA.relativePct)}%)` : 'unavailable'}. ${snap.nameB}'s sharpest relative edge is ${topB ? `${topB.label} (${fmt(topB.projectionB)} vs ${fmt(topB.projectionA)}, +${fmt(topB.relativePct)}%)` : 'unavailable'}.`,
    [topA?.evidenceId, topB?.evidenceId].filter(Boolean)
  );

  const weakestDefA = [...snap.rows]
    .filter(r => num(r.offenseB) !== null && num(r.defenseAllowedA) !== null && r.key !== 'points')
    .sort((x, y) => {
      const dx = x.direction === 'lower' ? x.defenseAllowedA - x.offenseB : x.offenseB - x.defenseAllowedA;
      const dy = y.direction === 'lower' ? y.defenseAllowedA - y.offenseB : y.offenseB - y.defenseAllowedA;
      return dy - dx;
    })[0];
  const weakestDefB = [...snap.rows]
    .filter(r => num(r.offenseA) !== null && num(r.defenseAllowedB) !== null && r.key !== 'points')
    .sort((x, y) => {
      const dx = x.direction === 'lower' ? x.defenseAllowedB - x.offenseA : x.offenseA - x.defenseAllowedB;
      const dy = y.direction === 'lower' ? y.defenseAllowedB - y.offenseA : y.offenseA - y.defenseAllowedB;
      return dy - dx;
    })[0];

  pushQ(
    'q_attack_weakness',
    'offense_vs_defense',
    'Which offensive strengths directly attack the opposing defense’s weaknesses?',
    `${snap.nameA} attacks ${snap.nameB}'s vulnerability in ${weakestDefB ? `${weakestDefB.label} (A off ${fmt(weakestDefB.offenseA)} vs B allowed ${fmt(weakestDefB.defenseAllowedB)})` : 'no verified gap'}. ${snap.nameB} attacks ${snap.nameA}'s vulnerability in ${weakestDefA ? `${weakestDefA.label} (B off ${fmt(weakestDefA.offenseB)} vs A allowed ${fmt(weakestDefA.defenseAllowedA)})` : 'no verified gap'}.`,
    [weakestDefB ? `${snap.window}.metric.${weakestDefB.key}` : null, weakestDefA ? `${snap.window}.metric.${weakestDefA.key}` : null].filter(Boolean),
    'high'
  );

  const leverParts = [];
  if (pace?.projectionA != null && pace?.projectionB != null) leverParts.push(`pace ${fmt(pace.projectionA)}/${fmt(pace.projectionB)} poss`);
  if (orb?.projectionA != null && orb?.projectionB != null) leverParts.push(`ORB ${fmt(orb.projectionA)} vs ${fmt(orb.projectionB)}`);
  if (tov?.projectionA != null && tov?.projectionB != null) leverParts.push(`TO ${fmt(tov.projectionA)} vs ${fmt(tov.projectionB)} (lower is better)`);
  if (extra?.projectionA != null && extra?.projectionB != null) leverParts.push(`extra chances ${fmt(extra.projectionA)} vs ${fmt(extra.projectionB)}`);
  if (pot?.projectionA != null && pot?.projectionB != null) leverParts.push(`pts off TO ${fmt(pot.projectionA)} vs ${fmt(pot.projectionB)}`);
  if (ast?.projectionA != null && ast?.projectionB != null) leverParts.push(`assists ${fmt(ast.projectionA)} vs ${fmt(ast.projectionB)}`);

  pushQ(
    'q_possessions',
    'possession_battle',
    'How do turnovers, rebounding, pace, assists, points off turnovers, and extra possessions influence the matchup?',
    leverParts.length ? leverParts.join(' · ') : 'Possession-level box-score data is unavailable for this sport/window.',
    ['possessions', 'offensiveRebounds', 'turnovers', 'extraScoringOpportunities', 'pointsOffTurnovers', 'assists']
      .filter(k => rMap[k]).map(k => `${snap.window}.metric.${k}`),
    extra?.favorableDifferential != null && Math.abs(extra.favorableDifferential) >= 2 ? 'high' : 'normal'
  );

  const sosFinding = sos
    ? `${sos.headline} OSOS (opposing defenses): ${snap.nameA} ${fmt(sos.A?.osos?.score)} vs ${snap.nameB} ${fmt(sos.B?.osos?.score)}. DSOS (opposing offenses): ${snap.nameA} ${fmt(sos.A?.dsos?.score)} vs ${snap.nameB} ${fmt(sos.B?.dsos?.score)}.`
    : 'Verified Strength of Schedule ranking is unavailable for this matchup.';
  pushQ(
    'q_sos_meaning',
    'schedule_strength',
    'Does strength of schedule (OSOS/DSOS) change the meaning of either team’s statistics or record?',
    sosFinding,
    [`${snap.window}.strengthOfSchedule`],
    sos?.recordMismatchAlert || (sos?.splitComparison?.ososScoreGap ?? 0) >= 10 || (sos?.splitComparison?.dsosScoreGap ?? 0) >= 10 ? 'high' : 'normal'
  );

  const activeMargin = num(snap.activeProj?.margin);
  const favSide = activeMargin === null ? null : activeMargin >= 0 ? 'A' : 'B';
  const dogSide = favSide === 'A' ? 'B' : favSide === 'B' ? 'A' : null;
  const dogName = dogSide === 'A' ? snap.nameA : dogSide === 'B' ? snap.nameB : null;
  const dogTopEdges = dogSide ? adv[dogSide === 'A' ? 'teamA' : 'teamB'].slice(0, 3) : [];
  pushQ(
    'q_underdog_edge',
    'underdog',
    'Is there an underdog advantage that conventional rankings overlook?',
    dogName && dogTopEdges.length
      ? `${dogName} holds measurable edges in: ${dogTopEdges.map(e => `${e.label} (${fmt(dogSide === 'A' ? e.projectionA : e.projectionB)} vs ${fmt(dogSide === 'A' ? e.projectionB : e.projectionA)})`).join(', ')}.`
      : 'No verified underdog edge can be isolated without complete opposing projections.',
    dogTopEdges.map(e => e.evidenceId),
    dogTopEdges.length >= 2 && (dogTopEdges[0]?.relativePct ?? 0) >= 8 ? 'high' : 'normal'
  );

  // Autonomous data-driven bonus questions discovered from actual matchup anomalies:
  if (chA && chB) {
    const depA = chA.threePtSharePct >= 36;
    const depB = chB.threePtSharePct >= 36;
    if (depA || depB) {
      const target = depA ? `${snap.nameA} (${chA.threePtSharePct}% of scoring from 3PT)` : `${snap.nameB} (${chB.threePtSharePct}% of scoring from 3PT)`;
      pushQ(
        'q_discovered_3pt_dependency',
        'discovered_anomaly',
        `Discovered question: Is perimeter scoring dependency a hidden trap for ${depA ? snap.nameA : snap.nameB}?`,
        `${target}. A cold shooting night or aggressive perimeter closeouts could compress scoring sharply compared with interior/free-throw teams.`,
        [`${snap.window}.metric.threePointMade`, `${snap.window}.metric.twoPointMade`],
        'high'
      );
    }
  }

  const l3 = snap.last3Window?.midpointBaseline;
  const ssn = snap.seasonWindow?.midpointBaseline;
  if (l3?.margin != null && ssn?.margin != null && Math.abs(l3.margin - ssn.margin) >= 5) {
    pushQ(
      'q_discovered_window_drift',
      'discovered_anomaly',
      'Discovered question: Why has the recent 3-game trajectory shifted sharply away from the season baseline?',
      `Season 50/50 margin is ${fmt(ssn.margin)} (${snap.nameA}−${snap.nameB}), while the Last-3 margin is ${fmt(l3.margin)} — a ${round1(Math.abs(l3.margin - ssn.margin))}-point shift. Investigate whether schedule quality or shooting variance drove the swing.`,
      ['season.midpoint', 'last3.midpoint'],
      'high'
    );
  }

  const sparse = pts && (pts.coverage?.offA < 4 || pts.coverage?.offB < 4);
  pushQ(
    'q_failure_conditions',
    'falsification',
    'What evidence contradicts the initial prediction and what conditions would cause it to fail?',
    sparse
      ? `Small sample coverage (${pts.coverage?.offA}/${pts.coverage?.offB} games) limits confidence; regression in shooting or foul rate could flip the projection.`
      : `Watch ${topB && favSide === 'A' ? `${snap.nameB}'s edge in ${topB.label}` : topA && favSide === 'B' ? `${snap.nameA}'s edge in ${topA.label}` : 'turnover and shooting variance'}, opponent-tier splits, and tempo shifts as primary invalidators.`,
    [`${snap.window}.coverage`, `${snap.window}.midpoint`],
    sparse ? 'high' : 'normal'
  );

  return questions;
}

/**
 * Tier 1 — Independent Hypothesis Discovery & Quantitative Testing Engine.
 * Formulates matchup-specific theories, tests them quantitatively against real data,
 * compares against Raw Numbers' 50/50 baseline, and labels supported/rejected/inconclusive.
 */
export function discoverAndTestHypotheses(result, selectedWindow = 'season') {
  const snap = extractMatchupSnapshot(result, selectedWindow);
  const hypotheses = [];
  const rMap = snap.rowMap;
  const sos = snap.sos;
  const baseMargin = num(snap.baseline?.margin ?? snap.sparseRef?.margin);

  // H1: Schedule-inflated record / stats hypothesis (OSOS/SOS gap vs scoring margin)
  if (sos) {
    const ososGap = num(sos.splitComparison?.ososScoreGap);
    const dsosGap = num(sos.splitComparison?.dsosScoreGap);
    const aStrong = sos.A?.splits?.vsStrong;
    const bStrong = sos.B?.splits?.vsStrong;
    const aWeak = sos.A?.splits?.vsWeaker;
    const bWeak = sos.B?.splits?.vsWeaker;
    const hasSplitA = aStrong?.scoredGames >= 1 && aWeak?.scoredGames >= 1;
    const hasSplitB = bStrong?.scoredGames >= 1 && bWeak?.scoredGames >= 1;
    const dropA = hasSplitA ? aWeak.margin - aStrong.margin : null;
    const dropB = hasSplitB ? bWeak.margin - bStrong.margin : null;
    const tested = hasSplitA || hasSplitB || ososGap !== null;
    let verdict = 'inconclusive';
    let detail = 'Insufficient opponent-tier game splits to verify whether raw stats are inflated.';
    if (ososGap !== null && ososGap >= 8 && (dropA !== null || dropB !== null)) {
      const softerSide = sos.splitComparison?.tougherOpposingDefenses === 'A' ? 'B' : 'A';
      const softerDrop = softerSide === 'A' ? dropA : dropB;
      const softerName = softerSide === 'A' ? snap.nameA : snap.nameB;
      if (softerDrop !== null && softerDrop >= 12) {
        verdict = 'supported';
        detail = `${softerName} faced softer opposing defenses (OSOS gap ${fmt(ososGap)} pts) and its scoring margin drops by ${fmt(softerDrop)} pts when stepping up vs ${sos.A?.splits?.strongLabel || 'Top 100'} opponents. Correlation is NOT proof of causation, but raw averages likely flatter ${softerName}.`;
      } else if (softerDrop !== null && softerDrop <= 4) {
        verdict = 'rejected';
        detail = `Despite the ${fmt(ososGap)}-pt OSOS gap, ${softerName}'s margin held within ${fmt(softerDrop)} pts against stronger opponents.`;
      } else {
        verdict = 'inconclusive';
        detail = `Moderate OSOS gap (${fmt(ososGap)} pts) and partial tier splits do not definitively separate inflation from true strength.`;
      }
    } else if (dsosGap !== null && dsosGap >= 8) {
      verdict = 'inconclusive';
      detail = `Notable DSOS gap (${fmt(dsosGap)} pts on opposing offenses) — ${sos.splitComparison?.tougherOpposingOffensesName} faced tougher offenses, requiring monitoring of defensive averages.`;
    }
    hypotheses.push({
      id: 'h_schedule_inflation',
      category: 'sos_illusion',
      title: 'Raw scoring stats are distorted by schedule difficulty (SOS / OSOS / DSOS)',
      evidence: [
        `${snap.nameA}: SOS #${sos.A?.sosRank ?? '—'}, OSOS ${fmt(sos.A?.osos?.score)}, DSOS ${fmt(sos.A?.dsos?.score)}`,
        `${snap.nameB}: SOS #${sos.B?.sosRank ?? '—'}, OSOS ${fmt(sos.B?.osos?.score)}, DSOS ${fmt(sos.B?.dsos?.score)}`,
        hasSplitA ? `${snap.nameA} margin drop (weaker→strong): ${fmt(dropA)} pts` : null,
        hasSplitB ? `${snap.nameB} margin drop (weaker→strong): ${fmt(dropB)} pts` : null
      ].filter(Boolean),
      relationship: 'Teams accumulating margins against weaker defenses or offenses can look statistically identical to battle-tested teams in unadjusted 50/50 averages.',
      testable: tested,
      testMetric: { ososGap, dsosGap, marginDropA: round1(dropA), marginDropB: round1(dropB) },
      matrixComparison: 'Original 50/50 Relational Matrix uses unadjusted opposing stats; this hypothesis tests whether schedule tiers contradict equal treatment.',
      verdict,
      conclusion: detail,
      causationNote: 'Observational tier split — correlation does not prove causation.'
    });
  }

  // H2: Extra scoring opportunities (ORB + opp TO) leverage
  const extra = rMap.extraScoringOpportunities;
  const ppp = rMap.pointsPerPossession;
  if (extra && num(extra.favorableDifferential) !== null) {
    const diff = Number(extra.favorableDifferential);
    const avgPpp = ppp && num(ppp.projectionA) !== null && num(ppp.projectionB) !== null
      ? (Number(ppp.projectionA) + Number(ppp.projectionB)) / 2
      : 1.0;
    const estPointSwing = round2(diff * avgPpp);
    const leaderSide = extra.favoredTeam;
    const leaderName = leaderSide === 'A' ? snap.nameA : snap.nameB;
    const baselineFav = baseMargin === null ? null : baseMargin >= 0 ? 'A' : 'B';
    const flipsBaseline = baselineFav && leaderSide !== 'TIE' && leaderSide !== baselineFav;
    const verdict = Math.abs(diff) >= 2.5 ? 'supported' : Math.abs(diff) >= 1.0 ? 'inconclusive' : 'rejected';
    hypotheses.push({
      id: 'h_extra_possessions',
      category: 'possession_leverage',
      title: `${leaderName} creates a hidden possession advantage via offensive boards and turnovers`,
      evidence: [
        `Extra scoring opportunities (ORB + opp TO): ${snap.nameA} ${fmt(extra.projectionA)} vs ${snap.nameB} ${fmt(extra.projectionB)}`,
        `Estimated point swing at ${fmt(avgPpp)} PPP: ${estPointSwing > 0 ? '+' : ''}${fmt(estPointSwing)} pts toward ${snap.nameA}`
      ],
      relationship: 'Extra possessions compound efficiency gaps: even average shot-making wins games when a team generates 3+ more chances per contest.',
      testable: true,
      testMetric: { extraChanceDiff: round2(diff), avgPpp: round2(avgPpp), estPointSwing },
      matrixComparison: flipsBaseline
        ? `Counteracts the 50/50 baseline favorite (${baselineFav === 'A' ? snap.nameA : snap.nameB}) — potential underdog leverage!`
        : 'Reinforces the existing 50/50 scoring direction.',
      verdict,
      conclusion: verdict === 'supported'
        ? `Measurable ${fmt(Math.abs(diff))} extra-chance gap worth roughly ${fmt(Math.abs(estPointSwing))} pts at current efficiency.`
        : verdict === 'inconclusive'
          ? `Modest ${fmt(Math.abs(diff))} extra-chance gap — meaningful only if shooting efficiency stays close.`
          : `Extra-possession differential (${fmt(Math.abs(diff))}) is too small to alter the game script.`,
      causationNote: 'Derived from box-score means; live foul/turnover variance can shift realized extra chances.'
    });
  }

  // H3: Core scoring-channel suppression / dependency (basketball)
  const chA = computeScoringChannels(snap, 'A');
  const chB = computeScoringChannels(snap, 'B');
  if (chA && chB) {
    const depSide = chA.threePtSharePct >= chB.threePtSharePct ? 'A' : 'B';
    const dep = depSide === 'A' ? chA : chB;
    const depName = depSide === 'A' ? snap.nameA : snap.nameB;
    const oppName = depSide === 'A' ? snap.nameB : snap.nameA;
    const threeMRow = rMap.threePointMade;
    const oppSuppresses = threeMRow && num(depSide === 'A' ? threeMRow.defenseAllowedB : threeMRow.defenseAllowedA) !== null && num(depSide === 'A' ? threeMRow.offenseA : threeMRow.offenseB) !== null
      ? Number(depSide === 'A' ? threeMRow.defenseAllowedB : threeMRow.defenseAllowedA) < Number(depSide === 'A' ? threeMRow.offenseA : threeMRow.offenseB)
      : null;
    const verdict = dep.threePtSharePct >= 35 && oppSuppresses === true
      ? 'supported'
      : dep.threePtSharePct < 28
        ? 'rejected'
        : 'inconclusive';
    hypotheses.push({
      id: 'h_scoring_dependency',
      category: 'shooting_dependency',
      title: `${depName} depends heavily on 3-point scoring against ${oppName}'s perimeter profile`,
      evidence: [
        `${depName} scoring mix: ${dep.twoPtSharePct}% 2PT · ${dep.threePtSharePct}% 3PT · ${dep.ftSharePct}% FT`,
        `${oppName} allows ${fmt(dep.oppThreeAllowed)} 3PM/game vs ${depName}'s ${fmt(depSide === 'A' ? threeMRow?.offenseA : threeMRow?.offenseB)} 3PM/game`
      ],
      relationship: 'Heavy perimeter reliance increases scoring variance; facing an opponent that limits made threes compresses upside and raises upset risk.',
      testable: oppSuppresses !== null,
      testMetric: { threePtSharePct: dep.threePtSharePct, oppSuppressesThree: oppSuppresses },
      matrixComparison: '50/50 matrix blends makes/attempts symmetrically without flagging variance risk from single-channel dependency.',
      verdict,
      conclusion: verdict === 'supported'
        ? `${depName} leans on 3PT scoring (${dep.threePtSharePct}%) and ${oppName} historically allows fewer 3PM than ${depName} averages — elevated variance risk.`
        : verdict === 'rejected'
          ? `${depName} does not over-rely on threes (${dep.threePtSharePct}% share).`
          : `Moderate perimeter share (${dep.threePtSharePct}%) without decisive suppression mismatch.`,
      causationNote: 'Channel share reflects historical averages, not guaranteed shot selection tonight.'
    });
  }

  // H4: Recent form vs Season trend divergence
  const l3 = snap.last3Window?.midpointBaseline;
  const ssn = snap.seasonWindow?.midpointBaseline;
  if (l3?.margin != null && ssn?.margin != null) {
    const shift = round2(l3.margin - ssn.margin);
    const absShift = Math.abs(shift);
    const verdict = absShift >= 6 ? 'supported' : absShift >= 3 ? 'inconclusive' : 'rejected';
    const toward = shift > 0 ? snap.nameA : snap.nameB;
    hypotheses.push({
      id: 'h_window_divergence',
      category: 'window_divergence',
      title: 'Recent 3-game form diverges meaningfully from the full-season baseline',
      evidence: [
        `Season 50/50 margin (${snap.nameA}−${snap.nameB}): ${fmt(ssn.margin)} (total ${fmt(ssn.total)})`,
        `Last-3 50/50 margin (${snap.nameA}−${snap.nameB}): ${fmt(l3.margin)} (total ${fmt(l3.total)})`
      ],
      relationship: 'Sharp recent swings can reflect either genuine tactical evolution or small-sample shooting/opponent noise.',
      testable: true,
      testMetric: { seasonMargin: ssn.margin, last3Margin: l3.margin, shift },
      matrixComparison: 'Tests stability across overlapping Raw Numbers windows rather than trusting one window blindly.',
      verdict,
      conclusion: verdict === 'supported'
        ? `Significant ${fmt(absShift)}-pt recent shift toward ${toward} — check Last-3 OSOS/DSOS before assuming the form is sustainable.`
        : verdict === 'inconclusive'
          ? `Modest ${fmt(absShift)}-pt shift toward ${toward}.`
          : `Season and Last-3 baselines align within ${fmt(absShift)} pts — stable matchup profile.`,
      causationNote: 'Last-3 sample is small and overlaps the season window (not independent evidence).'
    });
  }

  // H5: Underdog statistical path hypothesis
  const favSide = baseMargin === null ? null : baseMargin >= 0 ? 'A' : 'B';
  const dogSide = favSide === 'A' ? 'B' : favSide === 'B' ? 'A' : null;
  if (dogSide) {
    const adv = rankAdvantages(snap);
    const dogEdges = adv[dogSide === 'A' ? 'teamA' : 'teamB'];
    const strongDogEdges = dogEdges.filter(e => (e.relativePct ?? 0) >= 6);
    const dogName = dogSide === 'A' ? snap.nameA : snap.nameB;
    const verdict = strongDogEdges.length >= 3 ? 'supported' : strongDogEdges.length >= 1 ? 'inconclusive' : 'rejected';
    hypotheses.push({
      id: 'h_underdog_value',
      category: 'underdog_edge',
      title: `${dogName} holds an overlooked multi-category underdog path`,
      evidence: strongDogEdges.slice(0, 4).map(e => `${e.label}: ${fmt(dogSide === 'A' ? e.projectionA : e.projectionB)} vs ${fmt(dogSide === 'A' ? e.projectionB : e.projectionA)} (+${fmt(e.relativePct)}%)`),
      relationship: 'Underdogs that win multiple independent control/efficiency levers can outperform raw points-based baselines.',
      testable: adv.all.length > 0,
      testMetric: { dogEdgeCount: dogEdges.length, strongDogEdgeCount: strongDogEdges.length },
      matrixComparison: 'Evaluates category breadth against the single-number 50/50 point baseline.',
      verdict,
      conclusion: verdict === 'supported'
        ? `${dogName} holds ${strongDogEdges.length} meaningful statistical advantages despite trailing on the raw scoring baseline.`
        : verdict === 'inconclusive'
          ? `${dogName} has ${strongDogEdges.length} targeted lever(s) worth tracking in upset scripts.`
          : `${dogName} lacks broad statistical leverage against the baseline favorite.`,
      causationNote: 'Category counts are unweighted descriptive indicators, not calibrated win probabilities.'
    });
  }

  return hypotheses;
}

/**
 * Tier 1 — Independent Chess-Style Strategic Simulation.
 * Completely distinct from Monte Carlo: evaluates deterministic counter-move
 * game-script equilibrium across 7 scenarios + O/U implications.
 */
export function runStrategicSimulation(result, selectedWindow = 'season') {
  const snap = extractMatchupSnapshot(result, selectedWindow);
  const rMap = snap.rowMap;
  const baseA = num(snap.baseline?.A ?? snap.sparseRef?.A);
  const baseB = num(snap.baseline?.B ?? snap.sparseRef?.B);

  if (baseA === null || baseB === null) {
    return {
      status: 'insufficient_data',
      method: 'Independent Counter-Move Game-Script Model',
      reason: 'Insufficient verified scoring data to run strategic scenario simulation.',
      scenarios: [],
      independentProjection: { A: null, B: null, margin: null, total: null, winner: null, winnerName: null },
      scoringRange: null
    };
  }

  const adv = rankAdvantages(snap);
  const topA = adv.teamA[0] || null;
  const topB = adv.teamB[0] || null;
  const paceRow = rMap.possessions;
  const extraRow = rMap.extraScoringOpportunities;
  const pppRow = rMap.pointsPerPossession;
  const tovRow = rMap.turnovers;
  const orbRow = rMap.offensiveRebounds;
  const avgPpp = pppRow && num(pppRow.projectionA) !== null && num(pppRow.projectionB) !== null
    ? (Number(pppRow.projectionA) + Number(pppRow.projectionB)) / 2
    : snap.sport === 'football' ? 0.35 : 1.03;

  // Compute independent structural adjustments (NEVER touching production midpointBaseline!)
  const extraDiff = num(extraRow?.favorableDifferential) ?? 0; // positive favors A
  // Bounded counter-move possession leverage adjustment (dampened 45% for opponent adjustments)
  const extraAdj = Math.max(-4.5, Math.min(4.5, extraDiff * avgPpp * 0.45));

  // OSOS/DSOS defensive-context adjustment (strictly bounded, transparent, independent model ONLY)
  const ososGap = snap.sos?.A?.osos?.score != null && snap.sos?.B?.osos?.score != null
    ? Number(snap.sos.A.osos.score) - Number(snap.sos.B.osos.score) // >0 means A faced tougher defenses
    : 0;
  const dsosGap = snap.sos?.A?.dsos?.score != null && snap.sos?.B?.dsos?.score != null
    ? Number(snap.sos.A.dsos.score) - Number(snap.sos.B.dsos.score) // >0 means A faced tougher offenses
    : 0;
  // Every 10 pts on 0–100 OSOS scale → small bounded context nudge (±0.9 pts max ±3.5)
  const ososContextAdjA = Math.max(-3.5, Math.min(3.5, ososGap * 0.09));
  const dsosContextAdjB = Math.max(-3.5, Math.min(3.5, -dsosGap * 0.09));

  // Independent scoring estimate combining baseline + bounded possession leverage + bounded schedule-strength context
  const indepA = round2(baseA + extraAdj * 0.5 + ososContextAdjA);
  const indepB = round2(baseB - extraAdj * 0.5 + dsosContextAdjB);
  const indepMargin = round2(indepA - indepB);
  const indepTotal = round2(indepA + indepB);
  const indepWinner = Math.abs(indepMargin) < 0.25 ? 'TIE' : indepMargin > 0 ? 'A' : 'B';

  const paceDiffPct = paceRow && num(paceRow.offenseA) > 0 && num(paceRow.offenseB) > 0
    ? ((Number(paceRow.offenseA) - Number(paceRow.offenseB)) / ((Number(paceRow.offenseA) + Number(paceRow.offenseB)) / 2)) * 100
    : 0;
  const fastScale = snap.sport === 'football' ? 1.06 : 1.075;
  const slowScale = snap.sport === 'football' ? 0.94 : 0.925;
  const effA = indepA / Math.max(indepA + indepB, 1);
  const swingEdge = Math.max(-3, Math.min(3, paceDiffPct * 0.12));

  const scenarios = [
    {
      id: 'expected_matchup',
      name: 'Expected equilibrium script',
      script: 'Both teams trade their primary weapons and default counters at projected pace.',
      counterMove: `Mutual adjustment caps extra-possession leverage at 45% (${round2(extraAdj)} pts) and reflects OSOS/DSOS context.`,
      scoreA: round1(indepA),
      scoreB: round1(indepB),
      total: round1(indepTotal),
      margin: round1(indepMargin),
      favored: indepWinner === 'TIE' ? 'Even' : indepWinner === 'A' ? snap.nameA : snap.nameB,
      ouSignal: 'baseline'
    },
    {
      id: 'teamA_exploits',
      name: `${snap.nameA} dictates primary mismatch`,
      script: `${snap.nameA} pushes ${topA ? topA.label : 'its top offensive lever'} early.`,
      counterMove: `${snap.nameB}'s counter: force ${topB ? topB.label : 'defensive tempo disruption'} and pack the highest-efficiency zone.`,
      scoreA: round1(indepA + 4.5),
      scoreB: round1(indepB - 2.0),
      total: round1(indepTotal + 2.5),
      margin: round1(indepMargin + 6.5),
      favored: snap.nameA,
      ouSignal: 'leans_over'
    },
    {
      id: 'teamB_exploits',
      name: `${snap.nameB} dictates primary mismatch`,
      script: `${snap.nameB} pushes ${topB ? topB.label : 'its top offensive lever'} early.`,
      counterMove: `${snap.nameA}'s counter: prioritize ${topA ? topA.label : 'ball security and shot-quality control'}.`,
      scoreA: round1(indepA - 2.0),
      scoreB: round1(indepB + 4.5),
      total: round1(indepTotal + 2.5),
      margin: round1(indepMargin - 6.5),
      favored: snap.nameB,
      ouSignal: 'leans_over'
    },
    {
      id: 'tempo_push',
      name: 'Fast-pace / transition script',
      script: 'Possessions expand ~7.5% above projection with quick shots and transition looks.',
      counterMove: 'Trailing team trades defensive rebounding for leak-outs; turnovers rise.',
      scoreA: round1(indepA * fastScale + swingEdge * 0.5),
      scoreB: round1(indepB * fastScale - swingEdge * 0.5),
      total: round1((indepA + indepB) * fastScale),
      margin: round1(indepMargin * fastScale + swingEdge),
      favored: (indepMargin * fastScale + swingEdge) >= 0 ? snap.nameA : snap.nameB,
      ouSignal: 'strong_over'
    },
    {
      id: 'tempo_grind',
      name: 'Slow half-court / grind script',
      script: 'Possessions drop ~7.5% below projection with late-clock looks and heavy defense.',
      counterMove: 'Both coaches shorten rotations and value every offensive board/free throw.',
      scoreA: round1(indepA * slowScale - swingEdge * 0.4),
      scoreB: round1(indepB * slowScale + swingEdge * 0.4),
      total: round1((indepA + indepB) * slowScale),
      margin: round1(indepMargin * slowScale - swingEdge * 0.8),
      favored: (indepMargin * slowScale - swingEdge * 0.8) >= 0 ? snap.nameA : snap.nameB,
      ouSignal: 'strong_under'
    },
    {
      id: 'turnover_rebound_swing',
      name: 'Extra-possession swing (ORB + TO)',
      script: extraDiff >= 0
        ? `${snap.nameA} wins the ORB + turnover battle cleanly and converts extra chances.`
        : `${snap.nameB} wins the ORB + turnover battle cleanly and converts extra chances.`,
      counterMove: `Counter requires disciplined box-outs and cutting unforced giveaways (${tovRow ? `TO baseline ${fmt(tovRow.projectionA)}/${fmt(tovRow.projectionB)}` : 'ball security'}).`,
      scoreA: round1(indepA + (extraDiff >= 0 ? Math.max(2.5, Math.abs(extraAdj) * 1.4) : -2.0)),
      scoreB: round1(indepB + (extraDiff < 0 ? Math.max(2.5, Math.abs(extraAdj) * 1.4) : -2.0)),
      total: round1(indepTotal + (Math.max(2.5, Math.abs(extraAdj) * 1.4) - 2.0)),
      margin: round1(indepMargin + (extraDiff >= 0 ? Math.max(4.5, Math.abs(extraAdj) * 1.4 + 2.0) : -Math.max(4.5, Math.abs(extraAdj) * 1.4 + 2.0))),
      favored: (extraDiff >= 0 ? 1 : -1) > 0 ? snap.nameA : snap.nameB,
      ouSignal: 'slight_over'
    },
    {
      id: 'upset_or_blowout',
      name: indepWinner === 'A' ? `Upset path for ${snap.nameB}` : `Upset path for ${snap.nameA}`,
      script: indepWinner === 'A'
        ? `${snap.nameB} must neutralize ${topA ? topA.label : 'the favorite’s primary edge'} and win possession margin by 4+.`
        : `${snap.nameA} must neutralize ${topB ? topB.label : 'the favorite’s primary edge'} and win possession margin by 4+.`,
      counterMove: 'Favorite counters by drawing fouls, crashing defensively, and avoiding transition turnovers.',
      scoreA: round1(indepWinner === 'A' ? indepA - Math.max(5.5, Math.abs(indepMargin) + 1.5) * 0.55 : indepA + Math.max(5.5, Math.abs(indepMargin) + 1.5) * 0.55),
      scoreB: round1(indepWinner === 'A' ? indepB + Math.max(5.5, Math.abs(indepMargin) + 1.5) * 0.45 : indepB - Math.max(5.5, Math.abs(indepMargin) + 1.5) * 0.45),
      total: round1(indepTotal - 0.5),
      margin: round1(indepWinner === 'A' ? -2.0 : 2.0),
      favored: indepWinner === 'A' ? snap.nameB : snap.nameA,
      ouSignal: 'neutral'
    }
  ];

  const allTotals = scenarios.map(s => s.total).filter(v => v !== null);
  const allA = scenarios.map(s => s.scoreA).filter(v => v !== null);
  const allB = scenarios.map(s => s.scoreB).filter(v => v !== null);

  return {
    status: 'available',
    method: 'Independent Counter-Move Game-Script Model (distinct from Monte Carlo)',
    components: {
      baseline50_50: { A: round2(baseA), B: round2(baseB), margin: round2(baseA - baseB), total: round2(baseA + baseB) },
      extraPossessionAdjustment: round2(extraAdj),
      ososDefenseContextA: round2(ososContextAdjA),
      dsosOffenseContextB: round2(dsosContextAdjB),
      paceShareA: round2(effA * 100),
      avgPppUsed: round2(avgPpp),
      orbRowPresent: Boolean(orbRow)
    },
    independentProjection: {
      A: indepA,
      B: indepB,
      margin: indepMargin,
      total: indepTotal,
      winner: indepWinner,
      winnerName: indepWinner === 'TIE' ? 'Even' : indepWinner === 'A' ? snap.nameA : snap.nameB
    },
    scoringRange: {
      teamA: { low: Math.min(...allA), high: Math.max(...allA) },
      teamB: { low: Math.min(...allB), high: Math.max(...allB) },
      total: { low: Math.min(...allTotals), high: Math.max(...allTotals) }
    },
    scenarios,
    overUnderImplications: {
      fastTotal: scenarios.find(s => s.id === 'tempo_push')?.total ?? null,
      expectedTotal: round1(indepTotal),
      slowTotal: scenarios.find(s => s.id === 'tempo_grind')?.total ?? null,
      spread: round1(Math.max(...allTotals) - Math.min(...allTotals))
    },
    note: 'Independent deterministic counter-move simulation. Never alters Raw Numbers midpointBaseline, activeProjection, or Monte Carlo outputs.'
  };
}

/**
 * Compares the independent strategic model against Raw Numbers' original
 * 50/50 Relational Matrix, active reconstruction projection, and Monte Carlo.
 */
export function compareWithRawNumbers(result, selectedWindow, strategicSim) {
  const snap = extractMatchupSnapshot(result, selectedWindow);
  const ip = strategicSim?.independentProjection;
  const baseMargin = num(snap.baseline?.margin ?? snap.sparseRef?.margin);
  const baseTotal = num(snap.baseline?.total ?? snap.sparseRef?.total);
  const activeMargin = num(snap.activeProj?.margin);
  const activeTotal = num(snap.activeProj?.total);
  const mcFA = num(snap.mc?.frequencies?.A);
  const mcFB = num(snap.mc?.frequencies?.B);

  const sideFromMargin = m => (m === null ? null : Math.abs(m) < 0.25 ? 'TIE' : m > 0 ? 'A' : 'B');
  const matrixWinner = sideFromMargin(baseMargin);
  const activeWinner = sideFromMargin(activeMargin);
  const aiWinner = ip?.winner ?? null;
  const mcWinner = mcFA !== null && mcFB !== null ? (Math.abs(mcFA - mcFB) < 1 ? 'TIE' : mcFA > mcFB ? 'A' : 'B') : null;

  const winnerDisagreesWithMatrix = matrixWinner && aiWinner && matrixWinner !== 'TIE' && aiWinner !== 'TIE' && matrixWinner !== aiWinner;
  const winnerDisagreesWithActive = activeWinner && aiWinner && activeWinner !== 'TIE' && aiWinner !== 'TIE' && activeWinner !== aiWinner;
  const marginGapVsMatrix = baseMargin !== null && ip?.margin != null ? round2(Math.abs(ip.margin - baseMargin)) : null;
  const totalGapVsMatrix = baseTotal !== null && ip?.total != null ? round2(Math.abs(ip.total - baseTotal)) : null;

  const tension = Boolean(winnerDisagreesWithMatrix || winnerDisagreesWithActive || (marginGapVsMatrix !== null && marginGapVsMatrix >= 4.0));
  const status = !aiWinner || (!matrixWinner && !activeWinner)
    ? 'insufficient_data'
    : tension
      ? 'analytical_tension'
      : 'analytical_convergence';

  const drivers = [];
  const comp = strategicSim?.components || {};
  if (Math.abs(num(comp.extraPossessionAdjustment) ?? 0) >= 0.75) {
    drivers.push(`extra-possession leverage (${comp.extraPossessionAdjustment > 0 ? '+' : ''}${comp.extraPossessionAdjustment} pts)`);
  }
  if (Math.abs(num(comp.ososDefenseContextA) ?? 0) >= 0.75 || Math.abs(num(comp.dsosOffenseContextB) ?? 0) >= 0.75) {
    drivers.push(`OSOS/DSOS schedule context (A def-context ${comp.ososDefenseContextA > 0 ? '+' : ''}${comp.ososDefenseContextA}, B off-context ${comp.dsosOffenseContextB > 0 ? '+' : ''}${comp.dsosOffenseContextB})`);
  }
  if (winnerDisagreesWithActive && !winnerDisagreesWithMatrix) {
    drivers.push('reconstruction efficiency differs from raw 50/50 point midpoint');
  }

  const label = status === 'analytical_tension'
    ? 'Analytical tension — systems disagree'
    : status === 'analytical_convergence'
      ? 'Analytical convergence — systems align'
      : 'Insufficient data for cross-model comparison';

  const nameFor = s => (s === 'A' ? snap.nameA : s === 'B' ? snap.nameB : s === 'TIE' ? 'Even' : 'Unavailable');

  return {
    status,
    label,
    winnerDisagreesWithMatrix,
    winnerDisagreesWithActive,
    marginGapVsMatrix,
    totalGapVsMatrix,
    models: {
      relationalMatrix50_50: {
        winner: matrixWinner,
        winnerName: nameFor(matrixWinner),
        A: snap.baseline?.A ?? snap.sparseRef?.A ?? null,
        B: snap.baseline?.B ?? snap.sparseRef?.B ?? null,
        margin: baseMargin,
        total: baseTotal
      },
      activeRawNumbers: {
        winner: activeWinner,
        winnerName: nameFor(activeWinner),
        A: snap.activeProj?.A ?? null,
        B: snap.activeProj?.B ?? null,
        margin: activeMargin,
        total: activeTotal
      },
      monteCarlo: snap.mc ? {
        winner: mcWinner,
        winnerName: nameFor(mcWinner),
        winRateA: mcFA,
        winRateB: mcFB,
        meanTotal: snap.mc.total?.mean ?? null
      } : null,
      independentStrategicAI: {
        winner: aiWinner,
        winnerName: nameFor(aiWinner),
        A: ip?.A ?? null,
        B: ip?.B ?? null,
        margin: ip?.margin ?? null,
        total: ip?.total ?? null
      }
    },
    drivers,
    summary: status === 'analytical_tension'
      ? `Independent AI model (${nameFor(aiWinner)}, ${fmt(ip?.A)}–${fmt(ip?.B)}) diverges from Raw Numbers (${nameFor(activeWinner ?? matrixWinner)}, ${fmt(snap.activeProj?.A ?? snap.baseline?.A)}–${fmt(snap.activeProj?.B ?? snap.baseline?.B)}). Drivers: ${drivers.length ? drivers.join('; ') : 'methodology difference'}. Neither model overwrites the other.`
      : status === 'analytical_convergence'
        ? `Independent AI model (${nameFor(aiWinner)}, ${fmt(ip?.A)}–${fmt(ip?.B)}) aligns with Raw Numbers (${nameFor(activeWinner ?? matrixWinner)}). Margin difference: ${fmt(marginGapVsMatrix)} pts. Remember: correlated models are not independent certainty.`
        : 'Insufficient scoring data to compare models.',
    productionModified: false
  };
}

/**
 * Tier 1 lightweight complexity scorer — decides whether a matchup warrants Tier 3 deep reasoning
 * WITHOUT burning API credits on straightforward games.
 */
export function assessMatchupComplexity(result, selectedWindow, { strategicSim, disagreement, hypotheses } = {}) {
  const snap = extractMatchupSnapshot(result, selectedWindow);
  const reasons = [];
  let score = 0;

  if (disagreement?.status === 'analytical_tension') {
    score += 40;
    reasons.push('Model disagreement (analytical tension) detected');
  }
  if (snap.sos?.recordMismatchAlert) {
    score += 30;
    reasons.push('Similar records with major Strength of Schedule mismatch');
  } else if ((snap.sos?.splitComparison?.ososScoreGap ?? 0) >= 12 || (snap.sos?.splitComparison?.dsosScoreGap ?? 0) >= 12) {
    score += 20;
    reasons.push('Large OSOS or DSOS gap between opponents');
  }
  const margin = num(snap.activeProj?.margin ?? snap.baseline?.margin);
  if (margin !== null && Math.abs(margin) <= 4.5) {
    score += 20;
    reasons.push(`Tight projected margin (${fmt(Math.abs(margin))} pts)`);
  }
  if ((hypotheses || []).some(h => h.category === 'underdog_edge' && h.verdict === 'supported')) {
    score += 20;
    reasons.push('Supported multi-category underdog advantage');
  }
  if ((hypotheses || []).some(h => h.category === 'window_divergence' && h.verdict === 'supported')) {
    score += 15;
    reasons.push('Recent 3-game form diverges sharply from season baseline');
  }
  if (snap.gameCounts.A < 5 || snap.gameCounts.B < 5) {
    score += 15;
    reasons.push('Sparse sample size (<5 completed games)');
  }

  const recommendedTier = score >= 45 ? 'tier3_deep' : 'tier2_analysis';
  return {
    score: Math.min(100, score),
    recommendedTier,
    warrantsDeepReasoning: recommendedTier === 'tier3_deep',
    reasons: reasons.length ? reasons : ['Standard matchup profile — Tier 2 reasoning is sufficient to conserve credits.']
  };
}

/**
 * Produces a complete, evidence-traceable 8-section strategic report deterministically
 * (used as Tier 1 baseline, honest fallback when external LLM APIs are unavailable/budget-capped,
 * and structural reference when verifying Tier 4 LLM synthesis).
 */
export function buildDeterministicStrategicReport(result, selectedWindow, analysis) {
  const snap = extractMatchupSnapshot(result, selectedWindow);
  const adv = rankAdvantages(snap);
  const { questions, hypotheses, strategicSim, disagreement } = analysis;
  const topA = adv.teamA.slice(0, 3);
  const topB = adv.teamB.slice(0, 3);
  const sos = snap.sos;
  const ip = strategicSim?.independentProjection;
  const sr = strategicSim?.scoringRange;
  const supported = hypotheses.filter(h => h.verdict === 'supported');
  const inconclusive = hypotheses.filter(h => h.verdict === 'inconclusive');
  const fast = strategicSim?.scenarios?.find(s => s.id === 'tempo_push');
  const slow = strategicSim?.scenarios?.find(s => s.id === 'tempo_grind');
  const upset = strategicSim?.scenarios?.find(s => s.id === 'upset_or_blowout');
  const hasScore = ip?.A != null && ip?.B != null;

  const makeSec = (text, evidenceIds, evidenceType) => ({
    text,
    evidenceIds: [...new Set(evidenceIds.filter(Boolean))].length ? [...new Set(evidenceIds.filter(Boolean))] : [`${snap.window}.coverage`],
    evidenceType
  });

  return {
    theMatchup: makeSec(
      `[Verified & Calculated] In the ${snap.windowLabel} window (${snap.gameCounts.A} vs ${snap.gameCounts.B} completed games), ${snap.nameA} vs ${snap.nameB} projects to ${fmt(snap.baseline?.A ?? snap.sparseRef?.A)}–${fmt(snap.baseline?.B ?? snap.sparseRef?.B)} on Raw Numbers' untouched 50/50 Relational Matrix baseline (total ${fmt(snap.baseline?.total ?? snap.sparseRef?.total)}). Active Raw Numbers projection: ${fmt(snap.activeProj?.A)}–${fmt(snap.activeProj?.B)}.`,
      [`${snap.window}.midpoint`, `${snap.window}.coverage`, `${snap.window}.reconstruction`],
      'verified_statistics_and_calculations'
    ),
    theAdvantages: makeSec(
      `[Calculated Advantages] ${snap.nameA} leads in ${topA.length ? topA.map(e => `${e.label} (${fmt(e.projectionA)} vs ${fmt(e.projectionB)})`).join(', ') : 'no verified edge'}. ${snap.nameB} leads in ${topB.length ? topB.map(e => `${e.label} (${fmt(e.projectionB)} vs ${fmt(e.projectionA)})`).join(', ') : 'no verified edge'}.`,
      [...topA.map(e => e.evidenceId), ...topB.map(e => e.evidenceId)],
      'calculated_measurements'
    ),
    theHiddenMismatch: makeSec(
      sos
        ? `[Verified SOS/OSOS/DSOS] ${sos.headline} Separate unit difficulty — OSOS (opposing defenses): ${snap.nameA} ${fmt(sos.A?.osos?.score)} vs ${snap.nameB} ${fmt(sos.B?.osos?.score)}; DSOS (opposing offenses): ${snap.nameA} ${fmt(sos.A?.dsos?.score)} vs ${snap.nameB} ${fmt(sos.B?.dsos?.score)}.`
        : '[Unavailable] Verified Strength of Schedule rankings are unavailable for one or both teams, so hidden schedule mismatches cannot be evaluated.',
      [`${snap.window}.strengthOfSchedule`, ...questions.filter(q => q.priority === 'high').flatMap(q => q.evidenceIds).slice(0, 3)],
      'verified_statistics_and_calculations'
    ),
    theStrategicBattle: makeSec(
      strategicSim?.status === 'available'
        ? `[Strategic Counter-Moves] If ${snap.nameA} forces ${topA[0]?.label || 'its primary edge'}, ${snap.nameB}'s counter is ${topB[0]?.label || 'tempo disruption'}. In a fast script total climbs to ${fmt(fast?.total)}; in a slow half-court grind it compresses to ${fmt(slow?.total)}. ${upset ? `${upset.name}: ${upset.script}` : ''}`
        : 'Insufficient scoring data to model counter-move game scripts.',
      [topA[0]?.evidenceId, topB[0]?.evidenceId, `${snap.window}.metric.possessions`, `${snap.window}.metric.extraScoringOpportunities`],
      'simulation_results'
    ),
    theAiDiscovery: makeSec(
      supported.length
        ? `[AI Hypotheses — Tested] Supported: ${supported.map(h => `${h.title} (${h.conclusion})`).join(' | ')}. ${inconclusive.length ? `Inconclusive: ${inconclusive.map(h => h.title).join('; ')}.` : ''} Correlations are never treated as proof of causation.`
        : hypotheses.length
          ? `[AI Hypotheses — Tested] No hypothesis cleared the strong support threshold; ${inconclusive.length} remain inconclusive pending larger/stronger samples (${hypotheses.map(h => h.title).slice(0, 2).join('; ')}).`
          : 'No testable hypotheses could be formed from available fields.',
      [`${snap.window}.coverage`, `${snap.window}.strengthOfSchedule`, `${snap.window}.metric.extraScoringOpportunities`].filter(Boolean),
      'ai_generated_hypotheses'
    ),
    theSimulation: makeSec(
      hasScore
        ? `[Independent Simulation] Counter-move game-script model (distinct from Monte Carlo) projects ${snap.nameA} ${fmt(ip.A)} – ${snap.nameB} ${fmt(ip.B)} (margin ${fmt(ip.margin)}, total ${fmt(ip.total)}). Across all 7 scenarios, scoring ranges span ${fmt(sr.teamA.low)}–${fmt(sr.teamA.high)} (${snap.nameA}), ${fmt(sr.teamB.low)}–${fmt(sr.teamB.high)} (${snap.nameB}), and ${fmt(sr.total.low)}–${fmt(sr.total.high)} combined total (${fmt(strategicSim.overUnderImplications.spread)}-pt O/U swing).`
        : 'Independent strategic simulation abstained due to insufficient verified inputs.',
      [`${snap.window}.midpoint`, `${snap.window}.monteCarlo`],
      'simulation_results'
    ),
    theDisagreement: makeSec(
      `[Cross-Model Check · ${disagreement.label}] ${disagreement.summary} Production Raw Numbers formulas and rankings were NOT modified.`,
      [`${snap.window}.midpoint`, `${snap.window}.reconstruction`, `${snap.window}.monteCarlo`],
      'calculated_measurements'
    ),
    theFinalPrediction: makeSec(
      hasScore
        ? `[Conclusion — Evidence-Based] Independent strategic lean: ${ip.winnerName} (${fmt(ip.A)}–${fmt(ip.B)}, expected total range ${fmt(sr.total.low)}–${fmt(sr.total.high)}). Key drivers: ${disagreement.drivers.length ? disagreement.drivers.join(', ') : '50/50 opposing-stat balance'}. Biggest uncertainty: ${snap.gameCounts.A < 6 || snap.gameCounts.B < 6 ? 'small sample size' : 'shooting/turnover variance and game-script tempo shifts'}. Missing fields remain null and are never estimated.`
        : '[Conclusion — Abstain] Verified data is insufficient to issue an evidence-based prediction.',
      [`${snap.window}.midpoint`, `${snap.window}.strengthOfSchedule`, `${snap.window}.coverage`],
      'final_analytical_conclusion'
    )
  };
}

/**
 * Full Tier 1 deterministic intelligence package (0 external API credits).
 */
export function runTier1Intelligence(result, selectedWindow = 'season') {
  const questions = investigateQuestions(result, selectedWindow);
  const hypotheses = discoverAndTestHypotheses(result, selectedWindow);
  const strategicSim = runStrategicSimulation(result, selectedWindow);
  const disagreement = compareWithRawNumbers(result, selectedWindow, strategicSim);
  const complexity = assessMatchupComplexity(result, selectedWindow, { strategicSim, disagreement, hypotheses });
  const deterministicReport = buildDeterministicStrategicReport(result, selectedWindow, {
    questions,
    hypotheses,
    strategicSim,
    disagreement
  });
  return {
    tier: 'tier1_prep',
    questions,
    hypotheses,
    strategicSim,
    disagreement,
    complexity,
    deterministicReport
  };
}
