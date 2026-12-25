// Frontend controller for Independent Matchup Intelligence (5-layer engine).
// Additive module: runs strictly on user request, never automatically on page load.

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const fmt = v => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 }));

let currentMatchup = null;

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status}).`);
  return data;
}

async function refreshImiStatus() {
  const el = $('imi-provider-status');
  if (!el) return;
  try {
    const s = await fetchJson('/api/independent-intelligence/status');
    el.textContent = s.ready
      ? `${s.provider} · ${s.model} · Ready (runs only when you click Run)`
      : `${s.provider || 'AI'} · Structured local mode (Gemini key not ready)`;
  } catch (err) {
    el.textContent = `Status unavailable: ${err.message}`;
  }
}

function renderList(items, emptyText = 'None identified.') {
  if (!items || !items.length) return `<p class="imi-muted">${esc(emptyText)}</p>`;
  return `<ul class="imi-list">${items.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`;
}

function renderClaims(claims, emptyText = 'None returned.') {
  if (!claims || !claims.length) return `<p class="imi-muted">${esc(emptyText)}</p>`;
  return `<ul class="imi-list">${claims.map(c => `<li>${esc(c.text)}${c.evidenceIds?.length ? ` <small class="imi-ev">[${c.evidenceIds.map(esc).join(', ')}]</small>` : ''}</li>`).join('')}</ul>`;
}

function renderImiReport(data) {
  const root = $('imi-output');
  if (!root) return;
  const { layer1, layer2, layer3, layer4, layer5 } = data;
  const nameA = data.teams?.A?.name || 'Team A';
  const nameB = data.teams?.B?.name || 'Team B';

  // 1. Statistical Evidence
  const statRows = (layer1.selectedStats || []).filter(s => s.available).slice(0, 24).map(s => `
    <tr>
      <td>${esc(s.label)}</td>
      <td>${fmt(s.offenseA)}</td>
      <td>${fmt(s.defenseAllowedB)}</td>
      <td>${fmt(s.projectionA)}</td>
      <td>${fmt(s.offenseB)}</td>
      <td>${fmt(s.defenseAllowedA)}</td>
      <td>${fmt(s.projectionB)}</td>
    </tr>
  `).join('');
  const missingHtml = layer1.missingFields?.length
    ? `<div class="imi-missing"><strong>Missing fields (kept null, never zero):</strong> ${layer1.missingFields.map(m => `${esc(m.label)} (${esc(m.reason)})`).join(' · ')}</div>`
    : `<p class="imi-ok">All core statistical fields in the ${esc(layer1.selectedWindow)} window have verified coverage.</p>`;

  // 2. Relational Advantages
  const advHtml = `
    <div class="imi-two-col">
      <div class="imi-subcard">
        <h5>${esc(nameA)} — Offensive &amp; Defensive Edges</h5>
        <p class="imi-subhead">Offensive edges</p>
        ${renderList(layer5.offensiveAdvantages?.teamA, 'No clear offensive edge.')}
        <p class="imi-subhead">Defensive edges</p>
        ${renderList(layer5.defensiveAdvantages?.teamA, 'No clear defensive edge.')}
      </div>
      <div class="imi-subcard">
        <h5>${esc(nameB)} — Offensive &amp; Defensive Edges</h5>
        <p class="imi-subhead">Offensive edges</p>
        ${renderList(layer5.offensiveAdvantages?.teamB, 'No clear offensive edge.')}
        <p class="imi-subhead">Defensive edges</p>
        ${renderList(layer5.defensiveAdvantages?.teamB, 'No clear defensive edge.')}
      </div>
    </div>
    ${layer2.conflictingEvidence?.length ? `<div class="imi-conflicts"><strong>Conflicting statistical evidence:</strong>${renderList(layer2.conflictingEvidence.map(c => `${c.title}: ${c.description}`))}</div>` : ''}
  `;

  // 3. Kryptonite Statistics
  const kryptCards = (layer2.kryptoniteStatistics || []).map(k => `
    <article class="imi-krypt is-${esc(k.severity)}">
      <div class="imi-krypt-head">
        <strong>${esc(k.attackerName)} → ${esc(k.defenderName)}: ${esc(k.metricLabel)}</strong>
        <span class="imi-badge is-${esc(k.severity)}">${esc(k.severity)} kryptonite</span>
      </div>
      <p>${esc(k.explanation)}</p>
      <div class="imi-krypt-meta">
        <div><strong>Evidence:</strong> ${k.supportingEvidence.map(esc).join(' · ')}</div>
        <div><strong>Reverse check:</strong> ${esc(k.reverseRelationship)}</div>
        <div class="imi-muted"><strong>Limitations:</strong> ${esc(k.limitations)}</div>
      </div>
    </article>
  `).join('');

  // 4. Independent AI Findings
  const aiMeta = `<p class="imi-muted">${esc(layer3.statusNote || '')} · Source: <strong>${esc(layer3.provider)} (${esc(layer3.model)})</strong> · Independent lean: <strong>${esc(layer3.independentWinner === 'A' ? nameA : layer3.independentWinner === 'B' ? nameB : layer3.independentWinner)}</strong>${data.cacheHit ? ' · cached' : data.deduplicated ? ' · deduplicated' : ''}</p>`;
  const findingsHtml = `
    ${aiMeta}
    <p class="imi-lead">${esc(layer3.independentLeanReason || '')}</p>
    <div class="imi-three-col">
      <div class="imi-subcard"><h5>Verified Facts</h5>${renderClaims(layer3.verifiedFacts)}</div>
      <div class="imi-subcard"><h5>Interpretations</h5>${renderClaims(layer3.interpretations)}</div>
      <div class="imi-subcard"><h5>Hypotheses &amp; Speculation</h5>${renderClaims(layer3.hypothesesOrSpeculation)}</div>
    </div>
    <div class="imi-two-col">
      <div class="imi-subcard"><h5>Hidden Advantages</h5>${renderList(layer3.hiddenAdvantages)}</div>
      <div class="imi-subcard"><h5>Contradictions &amp; Traps</h5>${renderList(layer3.contradictionsAndTraps)}</div>
    </div>
  `;

  // 5. Convergence Analysis
  const convClass = layer4.status === 'convergence' ? 'is-ok' : layer4.status === 'disagreement' ? 'is-disagree' : 'is-mixed';
  const sysRows = (layer4.systems || []).map(s => `
    <tr><td>${esc(s.label)}</td><td><strong>${esc(s.winnerName)}</strong></td><td>${esc(s.detail)}</td></tr>
  `).join('');

  // 6. Final Matchup Assessment (11-point practical report)
  const fmtAdv = (label, side) => {
    const a = side?.teamA?.length ? `${nameA}: ${side.teamA.join('; ')}` : `${nameA}: none isolated`;
    const b = side?.teamB?.length ? `${nameB}: ${side.teamB.join('; ')}` : `${nameB}: none isolated`;
    return `${a} | ${b}`;
  };
  const kryptSummary = (layer5.kryptoniteStatistics || []).length
    ? layer5.kryptoniteStatistics.map(k => `${k.attackerName} → ${k.defenderName}: ${k.metricLabel} (${k.severity})`).join(' | ')
    : 'No Kryptonite Statistic crossed threshold in this window.';
  const finalItems = [
    ['1. Overall Statistical Matchup', layer5.overallMatchup],
    ['2. Offensive Advantages', fmtAdv('Offense', layer5.offensiveAdvantages)],
    ['3. Defensive Advantages', fmtAdv('Defense', layer5.defensiveAdvantages)],
    ['4. Kryptonite Statistics', kryptSummary],
    ['5. Most Important Statistical Relationships', (layer5.keyRelationships || []).join(' | ') || 'None isolated beyond baseline.'],
    ['6. Strength of Schedule Context (OSOS / DSOS)', layer5.sosContext],
    ['7. Independent AI Findings', layer5.independentAiFindings],
    ['8. Monte Carlo Comparison', layer5.monteCarloComparison],
    ['9. Convergence & Disagreement', layer5.convergenceAndDisagreement],
    ['10. Potential Game-Changing Conditions', (layer5.gameChangingConditions || []).join(' | ')],
    ['11. Final Evidence-Based Assessment', layer5.finalAssessment]
  ].map(([t, body]) => `<div class="imi-final-row"><strong>${esc(t)}</strong><p>${esc(body)}</p></div>`).join('');

  root.innerHTML = `
    <div class="imi-flow">${(data.workflow || []).map(step => `<span>${esc(step)}</span>`).join(' → ')}</div>

    <details class="sos-breakdown" open>
      <summary>Statistical Evidence (${esc(layer1.selectedWindow)} window · makes/attempts preserved)</summary>
      ${missingHtml}
      <div class="table-wrap">
        <table>
          <thead><tr><th>Stat</th><th>${esc(nameA)} Off</th><th>${esc(nameB)} Def Allow</th><th>${esc(nameA)} Proj</th><th>${esc(nameB)} Off</th><th>${esc(nameA)} Def Allow</th><th>${esc(nameB)} Proj</th></tr></thead>
          <tbody>${statRows || '<tr><td colspan="7">No verified statistical rows available.</td></tr>'}</tbody>
        </table>
      </div>
    </details>

    <section class="imi-block">
      <h4>Relational Advantages</h4>
      ${advHtml}
    </section>

    <section class="imi-block">
      <h4>Kryptonite Statistics (${(layer2.kryptoniteStatistics || []).length} detected)</h4>
      ${kryptCards || '<p class="imi-muted">No clear strength-versus-weakness Kryptonite Statistic crossed threshold in this window.</p>'}
    </section>

    <section class="imi-block">
      <h4>Independent AI Findings</h4>
      ${findingsHtml}
    </section>

    <section class="imi-block">
      <h4>Convergence Analysis</h4>
      <div class="imi-conv-banner ${convClass}"><strong>${esc(layer4.label)}</strong> · Existing statistical calculations were NOT overwritten.</div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>System</th><th>Lean / Signal</th><th>Key Evidence</th></tr></thead>
          <tbody>${sysRows}</tbody>
        </table>
      </div>
      <div class="imi-two-col">
        <div class="imi-subcard"><h5>Shared Evidence (Agreement)</h5>${renderList(layer4.sharedEvidence, 'No multi-system convergence isolated.')}</div>
        <div class="imi-subcard"><h5>Disagreements &amp; Tensions</h5>${renderList((layer4.disagreements || []).map(d => `${d.between}: ${d.detail}`), 'No active disagreements flagged.')}</div>
      </div>
    </section>

    <section class="imi-block imi-final-card">
      <h4>Final Matchup Assessment</h4>
      ${finalItems}
    </section>
  `;
}

async function runImi() {
  if (!currentMatchup?.calculationId) {
    $('imi-status').textContent = 'Calculate a matchup first to run Independent Matchup Intelligence.';
    return;
  }
  const btn = $('imi-run');
  const windowId = $('result-window')?.value || 'season';
  const question = $('imi-question')?.value?.trim() || '';
  const useAi = $('imi-use-ai')?.checked !== false;
  const accessToken = $('ai-code')?.value || '';

  btn.disabled = true;
  $('imi-status').textContent = useAi
    ? 'Running 5-layer Independent Matchup Intelligence via configured Gemini provider…'
    : 'Running local 5-layer statistical & Kryptonite analysis…';
  try {
    const data = await fetchJson('/api/independent-intelligence/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ai-access-token': accessToken },
      body: JSON.stringify({ calculationId: currentMatchup.calculationId, window: windowId, question, useAi })
    });
    renderImiReport(data);
    $('imi-status').textContent = `Completed (${data.layer3?.provider} · ${data.layer3?.model})${data.cacheHit ? ' · served from cache' : ''}.`;
  } catch (err) {
    $('imi-status').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

globalThis.addEventListener('rawnumbers:matchup', ev => {
  currentMatchup = ev.detail || null;
  const btn = $('imi-run');
  if (btn) btn.disabled = !currentMatchup?.calculationId;
  const out = $('imi-output');
  if (out) out.innerHTML = '';
  if (currentMatchup?.teams) {
    $('imi-status').textContent = `Ready for ${currentMatchup.teams.A.name} vs ${currentMatchup.teams.B.name}. Click Run Independent Intelligence when you want to analyze.`;
  }
  refreshImiStatus();
});

$('imi-run')?.addEventListener('click', runImi);
$('result-window')?.addEventListener('change', () => {
  if ($('imi-output')) $('imi-output').innerHTML = '';
  if (currentMatchup?.teams) {
    $('imi-status').textContent = `Window changed to ${$('result-window').value}. Click Run Independent Intelligence to analyze this window.`;
  }
});

refreshImiStatus();
