const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const fmt = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value).toFixed(2).replace(/\.00$/, '') : '—';
let teams = [];
let currentSeason = '';
let lastResult = null;
let aiConfig = null;
let reportEpoch = 0;
const aiReports = new Map();
let simulationLabData = null;

async function json(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function setTeams(list) {
  teams = list;
  const options = '<option value="">Choose an opponent</option>' + list.map(team => `<option value="${esc(team.id)}">${esc(team.name)}${team.conference ? ` · ${esc(team.conference)}` : ''}</option>`).join('');
  $('team-a').innerHTML = options;
  $('team-b').innerHTML = options;
}
function normalizeTeamName(value) { return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

function normalizeReal(result, windowId) {
  const window = result.windows?.[windowId];
  if (!window) throw new Error(`The provider returned no ${windowId} calculation.`);
  return { window, teams: { A: result.teams.A.name, B: result.teams.B.name }, score: { A: window.projection.A, B: window.projection.B, winner: window.projection.A == null || window.projection.B == null ? null : window.projection.A === window.projection.B ? 'Tie' : window.projection.A > window.projection.B ? result.teams.A.name : result.teams.B.name, margin: window.projection.A == null || window.projection.B == null ? null : Math.abs(window.projection.A - window.projection.B), total: window.projection.total }, formula: result.formula };
}

function renderResult(result) {
  const windowId = $('result-window').value;
  const normalized = normalizeReal(result, windowId);
  const { window, teams: names, score, formula } = normalized;
  $('result').hidden = false;
  $('result-title').textContent = `${names.A} vs ${names.B}`;
  const strength = window.opponentStrength || {};
  const strengthText = side => strength[side]?.averageNationalRank == null ? `${side} ${strength[side]?.games || 0} games; no ranked-opponent context` : `${side} ${strength[side]?.games || 0} games (${strength[side]?.rankedGames || 0} ranked-context games); opponent avg national rank ${fmt(strength[side].averageNationalRank)} (best ${strength[side].bestNationalRank}, weakest ${strength[side].weakestNationalRank})`;
  $('result-source').textContent = `${window.dataSource} · ${result.league} · season ${result.season} · ${window.label} sample A ${window.sample.A}, B ${window.sample.B}. ${window.sample.qualifyingRule} Ranking source: ${window.rankingSource || 'provider ranking feed'}. ${strengthText('A')}; ${strengthText('B')}.`;
  renderStrengthOfSchedule(window.strengthOfSchedule || result.strengthOfSchedule, names, window.label);
  $('score-a-label').textContent = names.A;
  $('score-b-label').textContent = names.B;
  $('score-a').textContent = fmt(score.A);
  $('score-b').textContent = fmt(score.B);
  $('winner').textContent = score.winner || 'Unavailable';
  $('margin').textContent = score.margin == null ? 'Score unavailable' : `Margin ${fmt(score.margin)}`;
  $('total').textContent = fmt(score.total);
  $('result-formula').textContent = formula;
  const midpoint = window.midpointBaseline || window.sparseMidpointReference || {};
  $('projection-source').textContent = score.A == null
    ? `Primary projection unavailable. Original 50/50 matrix baseline: ${names.A} ${fmt(midpoint.A)} · ${names.B} ${fmt(midpoint.B)} · total ${fmt(midpoint.total)}${window.sparseMidpointReference?.status==='sparse_reference_only'?' (sparse sample)':''}.`
    : result.sport === 'basketball'
      ? `Original 50/50 matrix baseline: ${names.A} ${fmt(midpoint.A)} – ${fmt(midpoint.B)} ${names.B} (total ${fmt(midpoint.total)}). Separate possession-reconstruction projection shown above: ${fmt(score.A)} – ${fmt(score.B)}.`
      : `Primary projection: original opposing-stat 50/50 matrix baseline (${names.A} ${fmt(score.A)} – ${fmt(score.B)} ${names.B}, total ${fmt(score.total)}).`;
  for(const [id,value] of Object.entries({'head-ao':names.A+' offense','head-bd':names.B+' allowance','head-ap':names.A+' projected','head-bo':names.B+' offense','head-ad':names.A+' allowance','head-bp':names.B+' projected'}))$(id).textContent=value;
  resetReasoning(result,windowId);
  renderEngine(result, window, names);
  renderPositionalIntelligence(window, names);
  renderSimulationLab(window.monteCarlo, names);
  const outcomeRun = $('outcome-run');
  if (outcomeRun) outcomeRun.onclick = () => countOutcomes(window.monteCarlo);
  if ($('ai-auto')?.checked && aiReady() && (!aiConfig.accessCodeRequired || $('ai-code')?.value)) void requestReasoning({ automatic: true });
  $('category-results').innerHTML = Object.entries(window.categories || {}).map(([category, summary]) => `<div class="category-card"><span>${esc(category)}</span><strong>${esc(summary.winner ?? 'Unavailable')}</strong><small>${summary.metrics} selected metrics · relative balance ${fmt(summary.score)}%</small></div>`).join('');
  let previousCategory = '';
  $('result-rows').innerHTML = window.rows.map(row => {
    const heading = previousCategory !== row.category ? `<tr class="category-row"><th colspan="8">${esc(row.category)}</th></tr>` : '';
    previousCategory = row.category;
    const advantage = row.favoredTeam === 'A' ? names.A : row.favoredTeam === 'B' ? names.B : row.favoredTeam === 'TIE' ? 'Tie' : '—';
    return `${heading}<tr><td><strong>${esc(row.label)}</strong><small>${esc(row.unit || 'stat units')}</small></td><td>${fmt(row.offenseA)}</td><td>${fmt(row.defenseAllowedB)}</td><td class="projected">${fmt(row.projectionA)}</td><td>${fmt(row.offenseB)}</td><td>${fmt(row.defenseAllowedA)}</td><td class="projected">${fmt(row.projectionB)}</td><td>${esc(advantage)}</td></tr>`;
  }).join('');
  globalThis.dispatchEvent(new CustomEvent('rawnumbers:matchup', { detail: result }));
  window.dispatchEvent(new CustomEvent('rawnumbers:matchup-ready', {
    detail: {
      calculationId: result.calculationId || null,
      sport: result.sport || null,
      season: result.season || null,
      window: windowId,
      teams: { A: result.teams?.A?.name || null, B: result.teams?.B?.name || null }
    }
  }));
}


function renderStrengthOfSchedule(sos, names, windowLabel) {
  const root = $('sos-foundation');
  if (!root) return;
  if (!sos) { root.innerHTML = ''; return; }
  const a = sos.A || {};
  const b = sos.B || {};
  const wa = a.windowOpponents || {};
  const wb = b.windowOpponents || {};
  const totalTeams = sos.totalTeams;
  const ratingSystem = sos.ratingSystem || 'BPI';
  const unitLabel = sos.unitRatingLabel || `ESPN ${ratingSystem}`;
  const rankText = (r, total) => r == null ? 'Unavailable' : `#${r}${total ? ` of ${total}` : ''}`;
  const pctText = v => v == null ? '—' : `${fmt(v)}%`;
  const signedNum = v => v == null ? '—' : `${v > 0 ? '+' : ''}${fmt(v)}`;
  const row = (label, av, bv) => `<tr><td>${esc(label)}</td><td>${esc(av)}</td><td>${esc(bv)}</td></tr>`;
  const extremeText = ex => !ex ? 'Unavailable' : `${ex.opponent} (${rankText(ex.rank)}${ex.rating != null ? ` · ${signedNum(ex.rating)}` : ''} · ${fmt(ex.strengthScore)}/100)`;
  const tierDistText = comp => {
    const tiers = comp?.distribution?.byTier || [];
    if (!tiers.length) return 'Unavailable';
    return tiers.filter(t => t.games > 0).map(t => `${t.tier}: ${t.games}`).join(' · ') || 'No games';
  };
  const renderComponentCard = (title, subtitle, sideKey, total) => {
    const ca = a[sideKey];
    const cb = b[sideKey];
    if (!ca && !cb) return '';
    const unitWord = sideKey === 'osos' ? 'defense' : 'offense';
    const relText = comp => {
      if (!comp?.leagueRelative || comp.leagueRelative.scoreDeltaFromLeague == null) return 'Unavailable';
      const r = comp.leagueRelative;
      const ratingNote = r.ratingDeltaFromLeague != null ? ` (${signedNum(r.ratingDeltaFromLeague)} vs ${fmt(r.leagueAvgRating)} lg avg)` : '';
      return `${signedNum(r.scoreDeltaFromLeague)} pts vs lg 50 · ${r.classification}${ratingNote}`;
    };
    const compRows = [
      row(`${sideKey.toUpperCase()} score (0–100, higher = tougher)`, ca?.score == null ? 'Unavailable' : fmt(ca.score), cb?.score == null ? 'Unavailable' : fmt(cb.score)),
      row('Median opponent strength (0–100)', ca?.medianScore == null ? 'Unavailable' : fmt(ca.medianScore), cb?.medianScore == null ? 'Unavailable' : fmt(cb.medianScore)),
      row(`Avg opponent ${unitWord} rank`, ca?.averageRank == null ? 'Unavailable' : `#${fmt(ca.averageRank)}`, cb?.averageRank == null ? 'Unavailable' : `#${fmt(cb.averageRank)}`),
      row(`Median opponent ${unitWord} rank`, ca?.medianRank == null ? 'Unavailable' : `#${fmt(ca.medianRank)}`, cb?.medianRank == null ? 'Unavailable' : `#${fmt(cb.medianRank)}`),
      row(`Avg opponent ${unitLabel} (${unitWord})`, ca?.averageRating == null ? 'Unavailable' : fmt(ca.averageRating), cb?.averageRating == null ? 'Unavailable' : fmt(cb.averageRating)),
      row('Strongest opponent faced', extremeText(ca?.strongestOpponent), extremeText(cb?.strongestOpponent)),
      row('Weakest opponent faced', extremeText(ca?.weakestOpponent), extremeText(cb?.weakestOpponent)),
      row('Included / missing opponents', `${ca?.includedGames ?? 0} incl. / ${ca?.missingOpponents ?? 0} missing`, `${cb?.includedGames ?? 0} incl. / ${cb?.missingOpponents ?? 0} missing`),
      row('Equal weight per included game', ca?.equalWeightPct == null ? '—' : `${fmt(ca.equalWeightPct)}%`, cb?.equalWeightPct == null ? '—' : `${fmt(cb.equalWeightPct)}%`),
      row('Distribution by tier', tierDistText(ca), tierDistText(cb)),
      row('Relative to league', relText(ca), relText(cb))
    ];
    return `
      <div class="sos-subcard sos-unit-card">
        <div class="sos-unit-head">
          <h4>${esc(title)}</h4>
          <small>${esc(subtitle)}</small>
        </div>
        <table><thead><tr><th>Measurement</th><th>${esc(names.A)}</th><th>${esc(names.B)}</th></tr></thead><tbody>${compRows.join('')}</tbody></table>
        <p class="sos-card-meta">Scale: 0–100 normalized from 1–${esc(total ?? 'N')} (100 = #1 toughest ${esc(unitWord)}).</p>
      </div>
    `;
  };

  const renderOpponentBreakdown = (teamName, sideObj) => {
    const ososOpps = sideObj?.osos?.opponents || [];
    const dsosOpps = sideObj?.dsos?.opponents || [];
    if (!ososOpps.length && !dsosOpps.length) return '';
    const byKey = new Map();
    for (const o of ososOpps) {
      const k = `${o.gameId || ''}:${o.opponentId || o.opponent}`;
      byKey.set(k, { base: o, osos: o, dsos: null });
    }
    for (const d of dsosOpps) {
      const k = `${d.gameId || ''}:${d.opponentId || d.opponent}`;
      const cur = byKey.get(k) || { base: d, osos: null, dsos: null };
      cur.dsos = d;
      byKey.set(k, cur);
    }
    const rowsHtml = [...byKey.values()].map(({ base, osos: oRow, dsos: dRow }) => {
      const offRank = base.opponentOffenseRank != null ? `#${base.opponentOffenseRank}` : '—';
      const offRat = base.opponentOffenseRating != null ? ` (${fmt(base.opponentOffenseRating)})` : '';
      const defRank = base.opponentDefenseRank != null ? `#${base.opponentDefenseRank}` : '—';
      const defRat = base.opponentDefenseRating != null ? ` (${fmt(base.opponentDefenseRating)})` : '';
      const oCell = oRow?.included ? `${fmt(oRow.strengthScore)} · +${fmt(oRow.contribution)} (${fmt(oRow.weightPct)}%)` : 'Excluded (missing)';
      const dCell = dRow?.included ? `${fmt(dRow.strengthScore)} · +${fmt(dRow.contribution)} (${fmt(dRow.weightPct)}%)` : 'Excluded (missing)';
      return `<tr><td>${esc(base.opponent)}${base.homeOrAway ? ` <small class="sos-ha">${esc(base.homeOrAway)}</small>` : ''}</td><td>${esc(offRank + offRat)}</td><td>${esc(defRank + defRat)}</td><td>${esc(oCell)}</td><td>${esc(dCell)}</td></tr>`;
    }).join('');
    return `
      <details class="sos-breakdown">
        <summary>${esc(teamName)} opponent-by-opponent OSOS &amp; DSOS breakdown (${byKey.size} completed games)</summary>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Opponent</th><th>Opp. Off Rank (${esc(unitLabel)})</th><th>Opp. Def Rank (${esc(unitLabel)})</th><th>OSOS Strength · Contrib.</th><th>DSOS Strength · Contrib.</th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <p class="sos-footnote">OSOS sums opposing defense contributions; DSOS sums opposing offense contributions. Equal game weighting across included completed games; missing rankings are excluded rather than treated as zero.</p>
      </details>
    `;
  };

  const splitCmp = sos.splitComparison;
  const splitStrip = splitCmp ? `
    <div class="sos-split-strip">
      <div class="sos-split-pill"><span>Stronger opposing defenses (OSOS)</span><strong>${esc(splitCmp.tougherOpposingDefenses === 'TIE' ? 'Tie' : splitCmp.tougherOpposingDefensesName || 'Unavailable')}</strong><small>${esc(splitCmp.defensesSummary || '')}</small></div>
      <div class="sos-split-pill"><span>Stronger opposing offenses (DSOS)</span><strong>${esc(splitCmp.tougherOpposingOffenses === 'TIE' ? 'Tie' : splitCmp.tougherOpposingOffensesName || 'Unavailable')}</strong><small>${esc(splitCmp.offensesSummary || '')}</small></div>
      <div class="sos-split-pill"><span>Overall competitive schedule</span><strong>${esc(splitCmp.overallCompetitiveSchedule?.tougherTeam === 'TIE' ? 'Tie' : splitCmp.overallCompetitiveSchedule?.tougherTeamName || 'Unavailable')}</strong><small>${esc(splitCmp.overallCompetitiveSchedule?.summary || '')}</small></div>
    </div>
  ` : '';

  const prc = sos.powerRankingContext;
  const prcHtml = prc ? `<div class="sos-prc"><strong>Power-ranking context (weights unchanged):</strong> ${esc(prc.teamA.name)} ${esc(ratingSystem)} #${esc(prc.teamA.powerRank ?? '—')} · OSOS ${esc(prc.teamA.ososScore ?? '—')} · DSOS ${esc(prc.teamA.dsosScore ?? '—')} &nbsp;|&nbsp; ${esc(prc.teamB.name)} ${esc(ratingSystem)} #${esc(prc.teamB.powerRank ?? '—')} · OSOS ${esc(prc.teamB.ososScore ?? '—')} · DSOS ${esc(prc.teamB.dsosScore ?? '—')}. <span>${esc(prc.note)}</span></div>` : '';

  const roadRows = [
    row('Overall record', a.record || '—', b.record || '—'),
    row('SOS played rank (lower = tougher)', rankText(a.sosRank, totalTeams), rankText(b.sosRank, totalTeams)),
    row('Non-conference SOS rank', rankText(a.sosNonConfRank, totalTeams), rankText(b.sosNonConfRank, totalTeams)),
    row('Remaining SOS rank', rankText(a.sosRemainingRank, totalTeams), rankText(b.sosRemainingRank, totalTeams)),
    row('Strength of Record (SOR)', rankText(a.sorRank, totalTeams), rankText(b.sorRank, totalTeams)),
    row(`${ratingSystem} rank`, rankText(a.powerRank, totalTeams), rankText(b.powerRank, totalTeams)),
    ...(a.top50Record || b.top50Record ? [row('vs Top-50 record', a.top50Record || '—', b.top50Record || '—')] : []),
    row(`${windowLabel} avg opponent ${ratingSystem} rank`, wa.avgOpponentPowerRank == null ? 'Unavailable' : `#${fmt(wa.avgOpponentPowerRank)}`, wb.avgOpponentPowerRank == null ? 'Unavailable' : `#${fmt(wb.avgOpponentPowerRank)}`),
    row(`${windowLabel} avg opponent win%`, pctText(wa.avgOpponentWinPct), pctText(wb.avgOpponentWinPct)),
    row(`${windowLabel} games vs ${a.splits?.strongLabel || 'Top 100'}`, wa.shareVsTopStrongPct == null ? '—' : `${fmt(wa.shareVsTopStrongPct)}%`, wb.shareVsTopStrongPct == null ? '—' : `${fmt(wb.shareVsTopStrongPct)}%`)
  ];
  const splitCell = s => !s || !s.scoredGames ? 'No games' : `${s.record} · ${fmt(s.pointsFor)}–${fmt(s.pointsAgainst)} (${s.margin >= 0 ? '+' : ''}${fmt(s.margin)})`;
  const tierLabels = (a.splits?.byTier || []).map(t => t.tier);
  const tierRows = [
    row(`vs ${a.splits?.strongLabel || 'Top 100'}`, splitCell(a.splits?.vsStrong), splitCell(b.splits?.vsStrong)),
    row(`vs ${a.splits?.weakerLabel || '101+'}`, splitCell(a.splits?.vsWeaker), splitCell(b.splits?.vsWeaker)),
    ...tierLabels.map((tier, idx) => row(`Tier: ${tier}`, splitCell(a.splits?.byTier?.[idx]), splitCell(b.splits?.byTier?.[idx])))
  ];
  const tsNote = sos.dataTimestamp ? ` · Data as of ${new Date(sos.dataTimestamp).toLocaleString()}` : '';
  root.innerHTML = `
    <div class="sos-head">
      <div>
        <p class="kicker">STRENGTH OF SCHEDULE · OSOS / DSOS &amp; ROAD TO RECORD (${esc(windowLabel)})</p>
        <h3>Who each team actually played — separate offensive &amp; defensive difficulty</h3>
      </div>
      <span class="sos-badge is-${esc(sos.severity || 'unavailable')}">${esc(sos.label || 'SOS context')}</span>
    </div>
    <div class="sos-banner is-${esc(sos.severity || 'unavailable')}">${esc(sos.headline || '')}</div>
    ${splitStrip}
    <div class="sos-tables">
      ${renderComponentCard('Offensive Strength of Schedule (OSOS)', 'Quality of opposing defenses faced', 'osos', totalTeams)}
      ${renderComponentCard('Defensive Strength of Schedule (DSOS)', 'Quality of opposing offenses faced', 'dsos', totalTeams)}
    </div>
    ${renderOpponentBreakdown(names.A, a)}
    ${renderOpponentBreakdown(names.B, b)}
    ${prcHtml}
    <div class="sos-tables sos-tables-secondary">
      <div class="sos-subcard">
        <h4>Schedule &amp; Resume Comparison</h4>
        <table><thead><tr><th>Metric</th><th>${esc(names.A)}</th><th>${esc(names.B)}</th></tr></thead><tbody>${roadRows.join('')}</tbody></table>
      </div>
      <div class="sos-subcard">
        <h4>${esc(windowLabel)} Splits by Opponent Strength</h4>
        <table><thead><tr><th>Opponent tier</th><th>${esc(names.A)} (W-L · PF–PA · margin)</th><th>${esc(names.B)} (W-L · PF–PA · margin)</th></tr></thead><tbody>${tierRows.join('')}</tbody></table>
      </div>
    </div>
    <p class="sos-footnote">${esc(sos.note || '')} Source: ${esc(a.source || b.source || 'ESPN Power Index (when available)')}${esc(tsNote)}.</p>
  `;
}

function renderEngine(result,w,names) {
 const root=$('engine-detail');
 if(result.sport!=='basketball'){root.innerHTML='';return;}
 const r=w.reconstruction||{},sim=r.simulation||{},tempo=result.tempo||{},behavior=result.behavior||{};
 const sideTempo=(side)=>{const x=tempo[side];return x&&x.rank!=null?`${esc(names[side])}: ${tempo.complete?'National':'Available-team'} tempo #${fmt(x.rank)} of ${fmt(x.n)} · ${fmt(x.pace)} poss/40 · ${fmt(x.percentile)}th percentile · ${fmt(x.games)} games`:`${esc(names[side])}: tempo ranking unavailable`;};
 const metric=(label,a,b)=>`<tr><td>${esc(label)}</td><td>${fmt(a)}</td><td>${fmt(b)}</td></tr>`;
 const table=(rows)=>`<div class="table-wrap"><table><thead><tr><th>Measurement</th><th>${esc(names.A)}</th><th>${esc(names.B)}</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
 const a=r.baseline?.A,b=r.baseline?.B,m=w.sparseMidpointReference||w.midpointBaseline||{};
 const rows=[metric('Original points midpoint (reference only)',m.A,m.B),metric('All-game points average (reference only)',w.unfilteredReference?.A?.points?.offense,w.unfilteredReference?.B?.points?.offense),metric('All-game pace average',w.rows.find(x=>x.key==='possessions')?.offenseA,w.rows.find(x=>x.key==='possessions')?.offenseB),metric('Opponent pace average',w.rows.find(x=>x.key==='possessions')?.defenseAllowedA,w.rows.find(x=>x.key==='possessions')?.defenseAllowedB),metric('Expected shared possessions',a?.possessions,b?.possessions),metric('Turnovers',a?.turnovers,b?.turnovers),metric('Offensive rebounds',a?.offensiveRebounds,b?.offensiveRebounds),metric('2PT attempts',a?.twoAttempts,b?.twoAttempts),metric('2PT conversion (%)',a?100*a.rates.twoPct:null,b?100*b.rates.twoPct:null),metric('2PT makes',a?.twoMade,b?.twoMade),metric('3PT attempts',a?.threeAttempts,b?.threeAttempts),metric('3PT conversion (%)',a?100*a.rates.threePct:null,b?100*b.rates.threePct:null),metric('3PT makes',a?.threeMade,b?.threeMade),metric('FT attempts',a?.freeAttempts,b?.freeAttempts),metric('FT conversion (%)',a?100*a.rates.ftPct:null,b?100*b.rates.ftPct:null),metric('FT makes',a?.freeMade,b?.freeMade),metric('Points per possession',a?.pointsPerPossession,b?.pointsPerPossession),metric('Reconstructed score',a?.points,b?.points)];
 const range=(d)=>d?`${fmt(d.p10)}–${fmt(d.p90)} (mean ${fmt(d.mean)}, median ${fmt(d.median)})`:'Unavailable';
 const behaviorSide=side=>{const x=behavior[side];return `<div><strong>${esc(names[side])}</strong><p>${fmt(x?.available)} recent completed games verified · ${esc(x?.status||'unavailable')}</p>${(x?.samples||[]).map(s=>`<details><summary>${esc(s.opponent)} (${s.opponentRank == null ? 'rank unavailable' : `#${fmt(s.opponentRank)}`}, ${esc(s.proxy)}) · ${esc(s.status)}</summary><p>Best scoring run ${fmt(s.bestScoringRun)} · largest allowed run ${fmt(s.worstAllowedRun)} · longest drought ${fmt(s.longestScoringDroughtSeconds)} sec</p>${Object.entries(s.periods||{}).map(([period,h])=>`<p>Period ${esc(period)}: ${fmt(h.points)}–${fmt(h.allowed)} · estimated possessions ${fmt(h.estimatedPossessions)} · turnovers ${fmt(h.turnovers)} · fouls ${fmt(h.fouls)} · offensive rebounds ${fmt(h.offensiveRebounds)}</p>`).join('')}</details>`).join('')}</div>`;};
 root.innerHTML=`<section class="engine-panel"><h3>Tempo intelligence</h3><p>${sideTempo('A')}</p><p>${sideTempo('B')}</p><small>${esc(tempo.source||tempo.reason||'National pace feed unavailable')} · coverage ${fmt(tempo.coverage)}/${fmt(tempo.directorySize)}</small></section><section class="engine-panel"><h3>Possession reconstruction</h3><p>Original midpoint reference: ${esc(names.A)} ${fmt(m.A)} · ${esc(names.B)} ${fmt(m.B)} · Total ${fmt(m.total)}${m.status==='sparse_reference_only'?' · sparse sample, reference only':''}</p><p>Complete paired box scores: ${fmt(r.coverage?.A)} / ${fmt(r.coverage?.B)} · ${esc(r.status||'unavailable')}</p><p>${esc(r.method||'')}</p>${table(rows)}<p>${(r.warnings||[]).map(esc).join(' ')}</p></section><section class="engine-panel"><h3>Automatic empirical variance</h3><p>${fmt(sim.scenarios)} paired scenarios · no manual variance controls</p><p>${esc(names.A)} score: ${range(sim.scoreA)}<br>${esc(names.B)} score: ${range(sim.scoreB)}<br>Signed A−B margin: ${range(sim.margin)}<br>Total: ${range(sim.total)}</p><p>Scenario frequencies: A ${fmt(sim.frequencies?.A)}% · B ${fmt(sim.frequencies?.B)}% · tie ${fmt(sim.frequencies?.tie)}%</p><small>Descriptive 10th–90th percentile ranges, not calibrated probabilities or prediction intervals.</small></section>${renderMonteCarlo(w.monteCarlo,names)}<section class="engine-panel"><h3>Competitive behavior</h3><p>${esc(behavior.note||'Comparable play-by-play unavailable')}</p>${behaviorSide('A')}${behaviorSide('B')}</section>`;
}

function renderPositionalIntelligence(windowData, names) {
 const root=$('positional-intelligence'), intelligence=windowData?.positionalMatchupIntelligence;
 if(!root||!intelligence)return;
 root.hidden=false;
 const groups=intelligence.matchups||[], scored=groups.filter(group=>group.score!==null);
 $('positional-status').textContent=intelligence.available?`${scored.length} scored groups`:'Data-limited';
 $('positional-summary').innerHTML=intelligence.available?`<div class="positional-pill"><span>Available advantages</span><strong>${esc(intelligence.summary.advantages.join(' · ')||'None identified')}</strong></div><div class="positional-pill"><span>Canceling strengths</span><strong>${esc(intelligence.summary.canceling.join(' · ')||'None identified')}</strong></div><div class="positional-pill"><span>Reinforcing signals</span><strong>${intelligence.summary.reinforcingSignals?'Multiple groups reinforce':'Not established'}</strong></div>`:'<div class="positional-pill"><span>Availability</span><strong>No reliable positional score yet</strong></div>';
 $('positional-groups').innerHTML=groups.map(group=>{const rows=group.metrics.map(metric=>`<tr><td>${esc(metric.metric)}<small>${metric.direction==='lower'?'lower is better':'higher is better'}</small></td><td class="${metric.A==null?'metric-unavailable':''}">${fmt(metric.A)}<small>${metric.coverage.A} obs.</small></td><td class="${metric.B==null?'metric-unavailable':''}">${fmt(metric.B)}<small>${metric.coverage.B} obs.</small></td></tr>`).join('');return `<article class="positional-group"><div class="positional-group-head"><h4>${esc(group.title)}</h4><p>${esc(group.sideA)} vs. ${esc(group.sideB)}</p></div><div class="positional-score"><span>Advantage score</span><strong>${group.score==null?'Unavailable':`${esc(group.advantage)} · ${fmt(group.score)}`}</strong><span class="positional-badge ${group.score==null?'warn':''}">${group.score==null?'No score':`Confidence ${group.confidence}% · Complete ${group.dataCompleteness}%`}</span></div><div class="table-wrap"><table><thead><tr><th>Metric</th><th>${esc(names.A)}</th><th>${esc(names.B)}</th></tr></thead><tbody>${rows}</tbody></table></div><p class="positional-explanation">${esc(group.explanation)}</p></article>`;}).join('');
 $('positional-limitations').textContent=`${intelligence.note||''} ${intelligence.limitations?.join(' ')||''}`;
}

function histogram(bins,label){
 if(!bins?.length)return '';
 const max=Math.max(...bins.map(b=>b.count));
 return `<details class="histogram"><summary>${esc(label)} distribution</summary>${bins.map(b=>`<div class="hist-row"><span>${fmt(b.lower)} to ${fmt(b.upper)}</span><div class="hist-track"><div class="hist-fill" style="width:${100*b.count/max}%"></div></div><span>${fmt(b.count)}</span></div>`).join('')}</details>`;
}
function renderMonteCarlo(mc,names){
 if(mc?.status!=='available')return `<section class="engine-panel"><h3>Simulation Lab · Monte Carlo</h3><p>${esc(mc?.reason||'Simulation unavailable')}</p><p>Complete paired historical games: ${fmt(mc?.coverage?.A)} / ${fmt(mc?.coverage?.B)}</p></section>`;
 const row=(label,d)=>`<tr><td>${esc(label)}</td><td>${fmt(d.mean)}</td><td>${fmt(d.median)}</td><td>${fmt(d.standardDeviation)}</td><td>${fmt(d.p10)}–${fmt(d.p90)}</td></tr>`;
 return `<section class="engine-panel"><h3>Simulation Lab · Monte Carlo</h3><p><strong>${mc.trials.toLocaleString()} simulated regulation games</strong> · ${mc.historicalPairs} historical profile pairs · seed ${mc.seed}</p><p>${esc(mc.method)}</p><div class="table-wrap"><table class="compact-table"><thead><tr><th>Measurement</th><th>Mean</th><th>Median</th><th>SD</th><th>10th–90th</th></tr></thead><tbody>${row(names.A+' points',mc.scoreA)}${row(names.B+' points',mc.scoreB)}${row('Signed A−B margin',mc.margin)}${row('Total',mc.total)}${row('Shared possessions',mc.pace)}</tbody></table></div><p>Regulation outcomes: ${esc(names.A)} ${fmt(mc.frequencies.A)}% (${mc.counts.A}) · ${esc(names.B)} ${fmt(mc.frequencies.B)}% (${mc.counts.B}) · ties ${fmt(mc.frequencies.tie)}% (${mc.counts.tie})</p>${histogram(mc.histograms.margin,'Signed A−B margin')}${histogram(mc.histograms.total,'Total score')}${histogram(mc.histograms.scoreA,names.A+' score')}${histogram(mc.histograms.scoreB,names.B+' score')}${renderJointOutcomeExplorer(mc,names)}<p class="provenance">${mc.warnings.map(esc).join(' ')}</p></section>`;
}
function renderJointOutcomeExplorer(mc,names){
 if(!mc.jointOutcomes?.length)return '';
 return `<details class="joint-outcome"><summary>Joint total / margin frequency explorer</summary><p>Count fixed regulation simulation outcomes in a score range and minimum signed ${esc(names.A)} minus ${esc(names.B)} margin. Inputs only filter the completed simulation and never change it.</p><div class="controls"><label>Minimum total<input id="outcome-low" type="number" step="1" value="${Math.floor(mc.total.p10)}"></label><label>Maximum total<input id="outcome-high" type="number" step="1" value="${Math.ceil(mc.total.p90)}"></label><label>Minimum margin<input id="outcome-margin" type="number" step="1" value="${Math.floor(mc.margin.p10)}"></label></div><button id="outcome-run" type="button" class="button secondary">Count simulated outcomes</button><p id="outcome-count" role="status"></p></details>`;
}
function countOutcomes(mc){
 const values=['outcome-low','outcome-high','outcome-margin'].map(id => $(id)?.value ?? '');
 const [low,high,margin]=values.map(Number);
 if(values.some(value => value==='') || ![low,high,margin].every(Number.isFinite) || low>high){ $('outcome-count').textContent='Enter a valid score range and margin.'; return; }
 const count=mc.jointOutcomes.filter(outcome => outcome.total>=low && outcome.total<=high && outcome.margin>=margin).reduce((sum,outcome)=>sum+outcome.count,0);
 $('outcome-count').textContent=`${count.toLocaleString()} of ${mc.trials.toLocaleString()} regulation simulations (${fmt(100*count/mc.trials)}%). Uncalibrated model frequency, not observed probability.`;
}
function simulationMetric(value) { return value == null ? '—' : fmt(value); }
function renderRepresentativeGame(game, names) {
  if (!game) { $('simulation-game-detail').innerHTML = '<div class="directory-empty">Select a representative game.</div>'; return; }
  const sideLine = (label, side) => `<div><strong>${esc(label)}</strong> poss ${simulationMetric(side.possessions)} · 2PA/2PM ${simulationMetric(side.twoAttempts)}/${simulationMetric(side.twoMakes)} · 3PA/3PM ${simulationMetric(side.threeAttempts)}/${simulationMetric(side.threeMakes)} · FTA/FTM ${simulationMetric(side.freeThrowAttempts)}/${simulationMetric(side.freeThrowMakes)} · TO ${simulationMetric(side.turnovers)} · ORB ${simulationMetric(side.offensiveRebounds)} · points ${simulationMetric(side.points)}</div>`;
  const rows = game.timeline.map(row => `<tr><td>${esc(row.minutes)}</td><td>${sideLine(names.A,row.A)}${sideLine(names.B,row.B)}</td><td>${simulationMetric(row.cumulativeScore.A)}–${simulationMetric(row.cumulativeScore.B)}</td><td>${simulationMetric(row.margin)}</td><td>${esc(row.scoringRun.leader)} +${simulationMetric(row.scoringRun.points)}</td><td>${simulationMetric(row.pacePer40)}</td><td>${simulationMetric(row.paceChange)}</td></tr>`).join('');
  $('simulation-game-detail').innerHTML = `<p><strong>${esc(names.A)} ${simulationMetric(game.final.A)} – ${simulationMetric(game.final.B)} ${esc(names.B)}</strong> · ${esc(game.label)} · deterministic trial ${esc(game.trial)} · ${simulationMetric(game.possessions)} shared possessions.</p><div class="table-wrap"><table class="compact-table"><thead><tr><th>Segment</th><th>Chronological possession ledger (simulated)</th><th>Cumulative score</th><th>Margin</th><th>Segment scoring differential</th><th>Estimated pace / 40</th><th>Pace change</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
function renderSimulationLab(mc, names) {
  const section = $('simulation-lab');
  if (!section) return;
  section.hidden = false;
  if (mc?.status !== 'available' || !mc.transparency) { $('simulation-lab-content').innerHTML = `<div class="directory-empty">${esc(mc?.reason || 'Transparent simulation is unavailable for this matchup.')}</div>`; return; }
  simulationLabData = { mc, names };
  const options = Object.entries(mc.transparency.representativeGames || {}).map(([key, game]) => `<option value="${esc(key)}">${esc(key.replaceAll('_', ' '))} · ${simulationMetric(game.final.A)}–${simulationMetric(game.final.B)}</option>`).join('');
  const metricLabels = { possessions:'Possessions', twoAttempts:'2-point attempts', twoMakes:'2-point makes', threeAttempts:'3-point attempts', threeMakes:'3-point makes', freeThrowAttempts:'Free-throw attempts', freeThrowMakes:'Free-throw makes', turnovers:'Turnovers', offensiveRebounds:'Offensive rebounds', points:'Points' };
  const summary = value => `${simulationMetric(value.mean)} mean · ${simulationMetric(value.standardDeviation)} SD · ${simulationMetric(value.median)} median · p10–p90 ${simulationMetric(value.p10)}–${simulationMetric(value.p90)}`;
  const segmentRows = mc.transparency.segments.flatMap(row => Object.entries(metricLabels).map(([key,label]) => `<tr><td>${esc(row.minutes)}</td><td>${esc(label)}</td><td>${summary(row.A[key])}</td><td>${summary(row.B[key])}</td></tr>`)).join('');
  $('simulation-lab-content').innerHTML = `<section class="engine-panel"><h3>Process audit</h3><p>${esc(mc.transparency.audit.process.join(' → '))}</p><p>Seed ${esc(mc.seed)} · ${esc(mc.transparency.audit.regulationSegments)} regulation segments × ${esc(mc.transparency.audit.segmentMinutes)} minutes · ${esc(mc.trials.toLocaleString())} trials.</p><p class="provenance">${mc.transparency.audit.limitations.map(esc).join(' ')}</p></section><section class="engine-panel"><h3>Aggregate segment distributions</h3><p>Each row is a distribution from the underlying trials; thresholds only change the view, never the simulation.</p><div class="table-wrap"><table class="compact-table"><thead><tr><th>Segment</th><th>Measurement</th><th>${esc(names.A)} mean · median · p10–p90</th><th>${esc(names.B)} mean · median · p10–p90</th></tr></thead><tbody>${segmentRows}</tbody></table></div></section><section class="engine-panel"><h3>Representative simulated games</h3><label><span>Inspect a deterministic model reconstruction</span><select id="simulation-game-picker">${options}</select></label><div id="simulation-game-detail"></div></section>`;
  const picker = $('simulation-game-picker');
  picker?.addEventListener('change', () => renderRepresentativeGame(simulationLabData.mc.transparency.representativeGames[picker.value], names));
  if (picker) renderRepresentativeGame(simulationLabData.mc.transparency.representativeGames[picker.value], names);
}
const labels={conclusion:'Conclusion',matchupDynamics:'How the forces interact',conflictingEvidence:'Conflicting evidence',reversalConditions:'What could change the outcome',limitations:'Data limitations'};
function showReport(data){
 const v=data.verification;
 const banner=v?`<div class="feed-state${v.warnings?.length?' warning':''}" role="status"><strong>Claim check:</strong> ${v.warnings?.length?`Passed with ${v.warnings.length} warning(s) (${esc(v.checkedClaims)} claim(s) checked)`:`Verified against computed values (${esc(v.checkedClaims)} claim(s) checked)`}${v.warnings?.length?`<ul class="live-note-list">${v.warnings.map(w=>`<li>${esc(w.message)}</li>`).join('')}</ul>`:''}</div>`:'';
 $('ai-report').innerHTML=banner+Object.entries(labels).map(([id,label])=>{const section=data.report[id];return `<div class="ai-section"><h4>${esc(label)}</h4><p>${esc(section.text)}</p><details><summary>Supporting evidence</summary><p class="provenance">${section.evidenceIds.map(esc).join(' · ')}</p></details></div>`;}).join('');
 $('ai-provider').textContent=`${data.provider||aiConfig?.provider||'AI provider'} · ${data.model} · Inference returned and passed claim verification`;
 $('ai-status').textContent=`${data.model} · ${data.selectedWindow} · ${data.question?'Question: '+data.question+' · ':''}${data.notice}`;
 $('ai-generate').textContent='Regenerate Intelligence Report';
 }
function aiReady(){return Boolean(aiConfig?.ready ?? (aiConfig?.configured && (!aiConfig.accessCodeRequired || aiConfig.accessCodeConfigured)));}
function resetReasoning(result,windowId){
 reportEpoch++;$('ai-report').innerHTML='';$('ai-matchup').textContent=`${result.teams.A.name} vs ${result.teams.B.name} · ${windowId}`;$('ai-generate').textContent='Generate Intelligence Report';$('ai-generate').disabled=!aiReady();
 $('ai-status').textContent=aiReady()?'Ready to request a genuine AI report.':'AI unavailable: check provider configuration and access settings.';
 const cached=aiReports.get(`${result.calculationId}:${windowId}:`);if(cached)showReport(cached);
}
async function requestReasoning({automatic=false}={}){
 if(!lastResult||!aiReady())return;
 const epoch=++reportEpoch,result=lastResult,windowId=$('result-window').value,question=automatic?'':$('ai-question').value.trim(),key=`${result.calculationId}:${windowId}:${question}`;
 $('ai-generate').disabled=true;$('ai-status').textContent='Analyzing the statistical evidence…';
 try{const data=await json('/api/reasoning',{method:'POST',headers:{'content-type':'application/json','x-ai-access-token':$('ai-code')?.value||''},body:JSON.stringify({calculationId:result.calculationId,window:windowId,question,force:true})});
  if(aiReports.size>=30)aiReports.delete(aiReports.keys().next().value);aiReports.set(key,data);if(epoch===reportEpoch)showReport(data);
 }catch(e){if(epoch===reportEpoch)$('ai-status').textContent=e.message;}
 finally{if(epoch===reportEpoch)$('ai-generate').disabled=false;}
}
$('ai-generate').addEventListener('click',()=>requestReasoning());
$('ai-refresh').addEventListener('click',()=>loadAIStatus({verify:true}));

async function loadAIStatus({verify=false}={}){
 try{
  if(verify){$('ai-refresh').disabled=true;$('ai-provider').textContent='Testing live Gemini API connectivity…';}
  aiConfig=await json(verify?'/api/reasoning/status?verify=true':'/api/reasoning/status');
  $('ai-code-label').hidden=!aiConfig.accessCodeRequired;
  if(verify){
   if(aiConfig.ok&&aiConfig.reachable){
    const modelNote=aiConfig.fallbackUsed?`${aiConfig.model} (fallback from ${aiConfig.configuredModel})`:aiConfig.model;
    $('ai-provider').textContent=`${aiConfig.provider||'Google Gemini'} · ${modelNote} · Live connection verified (${aiConfig.latencyMs}ms)`;
    if(aiReady()&&lastResult)$('ai-status').textContent=`Live API verified at ${new Date(aiConfig.checkedAt).toLocaleTimeString()}. Ready to generate a genuine AI report.`;
   }else{
    $('ai-provider').textContent=`${aiConfig.provider||'AI provider'} · ${aiConfig.model||'No model configured'} · Connection check failed`;
    $('ai-status').textContent=aiConfig.error||'AI connectivity check failed.';
   }
  }else{
   $('ai-provider').textContent=`${aiConfig.provider||'AI provider'} · ${aiConfig.model||'No model configured'} · ${aiReady()?'Ready · Click Check AI configuration to verify live':'Not ready'}`;
  }
  if(lastResult&&!verify)resetReasoning(lastResult,$('result-window').value);
  else if(lastResult)$('ai-generate').disabled=!aiReady();
 }catch(error){$('ai-provider').textContent=`AI status unavailable: ${error.message}`;}
 finally{if($('ai-refresh'))$('ai-refresh').disabled=false;}
}

async function loadTeams() {
  $('directory-status').textContent = 'Loading…';
  $('real-status').textContent = 'Retrieving the current-season team directory…';
  try {
    const data = await json(`/api/teams?sport=${encodeURIComponent($('sport').value)}`);
    const season = String(data.season ?? '');
    if (!/^\d{4}$/.test(season)) throw new Error(`Provider returned an invalid season value: ${season || 'blank'}.`);
    currentSeason = season;
    $('season-label').textContent = season;
    setTeams(data.teams || []);
    $('directory-status').textContent = `${data.teams.length} opponents loaded`;
    $('real-status').textContent = `${data.provider} · ${data.league} · current season ${season}. Select both opponents and calculate.`;
  } catch (error) {
    currentSeason = '';
    setTeams([]);
    $('season-label').textContent = 'Unavailable';
    $('directory-status').textContent = 'Feed unavailable';
    $('real-status').textContent = `Automatic retrieval failed: ${error.message}`;
  }
}

async function calculateReal() {
  const a = teams.find(team => String(team.id) === $('team-a').value);
  const b = teams.find(team => String(team.id) === $('team-b').value);
  if (!a || !b) { $('real-status').textContent = 'Select two different opponents first.'; return; }
  if (a.id === b.id) { $('real-status').textContent = 'Choose two different opponents.'; return; }
  if (!/^\d{4}$/.test(currentSeason)) { $('real-status').textContent = 'The current season is not available from the provider yet. Reload the team directory and try again.'; return; }
  lastResult=null;reportEpoch++;$('ai-report').innerHTML='';$('ai-generate').disabled=true;$('ai-matchup').textContent='Calculating new matchup…';$('ai-status').textContent='';
  $('real-status').textContent = 'Retrieving current-season, last-five and last-three statistics…';
  try {
    const params = new URLSearchParams({ sport: $('sport').value, season: currentSeason, teamAId: a.id, teamAName: a.providerName || a.name, teamBId: b.id, teamBName: b.providerName || b.name });
    lastResult = await json(`/api/matchup?${params}`);
    renderResult(lastResult);
    $('real-status').textContent = 'Calculation complete. Scoring and variance are model-derived; check coverage and warnings.';
  } catch (error) { $('real-status').textContent = `Automatic retrieval failed: ${error.message}`;$('ai-matchup').textContent='AI report unavailable: matchup calculation failed.'; }
}

$('calculate-real').addEventListener('click', calculateReal);
$('result-window').addEventListener('change', () => { if (lastResult) renderResult(lastResult); });
$('sport').addEventListener('change', loadTeams);
window.addEventListener('rawnumbers:game-selection', async event => {
  const game = event.detail || {};
  if (!['basketball', 'football'].includes(game.sport)) return;
  $('sport').value = game.sport;
  await loadTeams();
  const findTeam = name => teams.find(team => [team.name, team.providerName, team.key].some(candidate => normalizeTeamName(candidate) === normalizeTeamName(name)));
  const away = findTeam(game.awayTeam?.name), home = findTeam(game.homeTeam?.name);
  if (!away || !home) {
    $('real-status').textContent = `This fixture is verified, but one or both teams are not in the current ${game.sport} directory. Refresh the directory before calculating.`;
    $('pregame-analysis').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  $('team-a').value = away.id;
  $('team-b').value = home.id;
  $('real-status').textContent = `${game.awayTeam.name} at ${game.homeTeam.name} loaded from Game Day. Running the matchup calculation automatically…`;
  $('pregame-analysis').scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (game.autoCalculate !== false) {
    await calculateReal();
    if (lastResult && !$('simulation-lab')?.hidden) $('simulation-lab')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else if (lastResult) $('result')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});

(async () => {
  try {
    const provider = await json('/api/provider');
    $('provider-status').textContent = provider.keyConfigured
      ? 'CFBD key feed ready'
      : provider.publicCollegeFeed?.available
        ? 'ESPN public feed ready'
        : 'Provider key unavailable';
  } catch { $('provider-status').textContent = 'Provider unavailable'; }
  await loadAIStatus();
  await loadTeams();
})();
