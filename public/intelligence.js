// Frontend controller for Raw Numbers Chess-Level Strategic Intelligence.
// Additive module: listens to existing 'rawnumbers:matchup' event without modifying app.js.

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const fmt = v => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 }));

const SECTION_META = [
  ['theMatchup', 'THE MATCHUP'],
  ['theAdvantages', 'THE ADVANTAGES'],
  ['theHiddenMismatch', 'THE HIDDEN MISMATCH'],
  ['theStrategicBattle', 'THE STRATEGIC BATTLE'],
  ['theAiDiscovery', "THE AI'S DISCOVERY"],
  ['theSimulation', 'THE SIMULATION'],
  ['theDisagreement', 'THE DISAGREEMENT'],
  ['theFinalPrediction', 'THE FINAL PREDICTION']
];

const EVIDENCE_TYPE_LABELS = {
  verified_statistics_and_calculations: 'Verified & Calculated',
  calculated_measurements: 'Calculated',
  ai_generated_hypotheses: 'AI Hypothesis',
  simulation_results: 'Simulation Result',
  final_analytical_conclusion: 'Conclusion'
};

let currentMatchup = null;

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status}).`);
  return data;
}

async function refreshRouterStatus() {
  const el = $('intel-router-status');
  if (!el) return;
  try {
    const s = await fetchJson('/api/intelligence/status');
    const provs = (s.providers || []).map(p => p.name).join(', ') || 'Local Tier 1 only';
    const u = s.usage || {};
    el.textContent = `Providers: ${provs} · Today: ${u.dailyCalls ?? 0}/${u.dailyCallLimit ?? 25} calls · $${fmt(u.dailyCostUsd ?? 0)} / $${fmt(u.dailyBudgetUsd ?? 2)} · Cache hits: ${u.cacheHits ?? 0}`;
  } catch (err) {
    el.textContent = `Router status unavailable: ${err.message}`;
  }
}

function renderStrategicOutput(data) {
  const root = $('intel-output');
  if (!root) return;
  const dis = data.disagreement || {};
  const disClass = dis.status === 'analytical_tension' ? 'is-tension' : dis.status === 'analytical_convergence' ? 'is-convergence' : 'is-neutral';
  const u = data.usage || {};
  const complexity = data.complexity || {};

  const depthBanner = data.depthNotice
    ? `<div class="intel-notice${data.depthReduced ? ' is-warn' : ''}">${esc(data.depthNotice)}</div>`
    : '';

  const metaStrip = `
    <div class="intel-meta-grid">
      <div class="intel-meta-chip"><span>Tier Executed</span><strong>${esc(data.executedTier)}</strong><small>${esc(data.provider)} · ${esc(data.model)}</small></div>
      <div class="intel-meta-chip"><span>Complexity</span><strong>${esc(complexity.score ?? '—')}/100</strong><small>${esc(complexity.recommendedTier || '')}</small></div>
      <div class="intel-meta-chip"><span>Cross-Model Check</span><strong>${esc(dis.status === 'analytical_tension' ? 'TENSION' : dis.status === 'analytical_convergence' ? 'CONVERGED' : 'PARTIAL')}</strong><small>${esc(data.cacheHit ? 'Cache hit ($0)' : data.deduplicated ? 'Deduplicated' : `${u.promptTokens ?? 0} in / ${u.completionTokens ?? 0} out tok`)}</small></div>
      <div class="intel-meta-chip"><span>API Cost</span><strong>$${esc(Number(u.estimatedUsd ?? 0).toFixed(4))}</strong><small>Rem. $${esc(Number(u.remainingUsd ?? 0).toFixed(2))} today</small></div>
    </div>
  `;

  const reportCards = SECTION_META.map(([key, title]) => {
    const sec = data.report?.[key];
    if (!sec) return '';
    const badge = EVIDENCE_TYPE_LABELS[sec.evidenceType] || 'Evidence-Based';
    return `
      <article class="intel-section">
        <div class="intel-section-head">
          <h4>${esc(title)}</h4>
          <span class="intel-type-pill">${esc(badge)}</span>
        </div>
        <p>${esc(sec.text)}</p>
        <details class="intel-trace">
          <summary>Traceable evidence (${(sec.evidenceIds || []).length})</summary>
          <p class="provenance">${(sec.evidenceIds || []).map(esc).join(' · ')}</p>
        </details>
      </article>
    `;
  }).join('');

  const m = dis.models || {};
  const cmpRows = [
    ['Original 50/50 Relational Matrix', m.relationalMatrix50_50?.winnerName, m.relationalMatrix50_50?.A, m.relationalMatrix50_50?.B, m.relationalMatrix50_50?.total],
    ['Active Raw Numbers Projection', m.activeRawNumbers?.winnerName, m.activeRawNumbers?.A, m.activeRawNumbers?.B, m.activeRawNumbers?.total],
    ['Independent Strategic AI Model', m.independentStrategicAI?.winnerName, m.independentStrategicAI?.A, m.independentStrategicAI?.B, m.independentStrategicAI?.total],
    ...(m.monteCarlo ? [['Existing Monte Carlo (win rates)', `${m.monteCarlo.winnerName} (${fmt(m.monteCarlo.winRateA)}% / ${fmt(m.monteCarlo.winRateB)}%)`, null, null, m.monteCarlo.meanTotal]] : [])
  ].map(([label, win, a, b, tot]) => `<tr><td>${esc(label)}</td><td>${esc(win || '—')}</td><td>${a == null ? '—' : fmt(a)}</td><td>${b == null ? '—' : fmt(b)}</td><td>${tot == null ? '—' : fmt(tot)}</td></tr>`).join('');

  const hypRows = (data.hypotheses || []).map(h => `
    <tr>
      <td><strong>${esc(h.title)}</strong><div class="intel-sub">${esc(h.conclusion)}</div><div class="intel-caveat">${esc(h.causationNote || '')}</div></td>
      <td><span class="intel-verdict is-${esc(h.verdict)}">${esc(h.verdict)}</span></td>
      <td>${(h.evidence || []).map(e => `<div>${esc(e)}</div>`).join('')}</td>
    </tr>
  `).join('');

  const scenRows = (data.strategicSimulation?.scenarios || []).map(s => `
    <tr>
      <td><strong>${esc(s.name)}</strong><div class="intel-sub">${esc(s.script)}</div></td>
      <td>${esc(s.counterMove)}</td>
      <td>${fmt(s.scoreA)}–${fmt(s.scoreB)}</td>
      <td>${fmt(s.total)}</td>
      <td>${esc(s.favored)}</td>
      <td>${esc(s.ouSignal.replaceAll('_', ' '))}</td>
    </tr>
  `).join('');

  const qRows = (data.questions || []).map(q => `
    <div class="intel-q-item">
      <div class="intel-q-head"><strong>${esc(q.question)}</strong>${q.priority === 'high' ? '<span class="intel-prio">HIGH PRIORITY</span>' : ''}</div>
      <p>${esc(q.finding)}</p>
    </div>
  `).join('');

  root.innerHTML = `
    ${depthBanner}
    ${metaStrip}
    <div class="intel-banner ${disClass}"><strong>${esc(dis.label || 'Model Check')}:</strong> ${esc(dis.summary || '')}</div>
    <div class="intel-report-grid">${reportCards}</div>
    <details class="sos-breakdown" open>
      <summary>Cross-Model Comparison (Original Matrix vs Independent AI)</summary>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Model (none overwrites another)</th><th>Lean / Winner</th><th>${esc(currentMatchup?.teams?.A?.name || 'Team A')}</th><th>${esc(currentMatchup?.teams?.B?.name || 'Team B')}</th><th>Total</th></tr></thead>
          <tbody>${cmpRows}</tbody>
        </table>
      </div>
    </details>
    <details class="sos-breakdown">
      <summary>AI Hypothesis &amp; Discovery Ledger (${(data.hypotheses || []).length} tested)</summary>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Hypothesis &amp; Tested Finding</th><th>Verdict</th><th>Cited Evidence</th></tr></thead>
          <tbody>${hypRows || '<tr><td colspan="3">No testable hypotheses available.</td></tr>'}</tbody>
        </table>
      </div>
    </details>
    <details class="sos-breakdown">
      <summary>Chess-Style Strategic Simulation Matrix (${(data.strategicSimulation?.scenarios || []).length} game scripts &amp; counter-moves)</summary>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Scenario &amp; Script</th><th>Opponent Counter-Move</th><th>Score</th><th>Total</th><th>Edge</th><th>O/U Signal</th></tr></thead>
          <tbody>${scenRows || '<tr><td colspan="6">Insufficient data for scenario matrix.</td></tr>'}</tbody>
        </table>
      </div>
    </details>
    <details class="sos-breakdown">
      <summary>Autonomous Matchup Questions Investigated (${(data.questions || []).length})</summary>
      <div class="intel-q-list">${qRows}</div>
    </details>
  `;
}

async function runAnalysis() {
  if (!currentMatchup?.calculationId) {
    $('intel-status').textContent = 'Calculate a matchup first to run Strategic Intelligence.';
    return;
  }
  const btn = $('intel-run');
  const depth = $('intel-depth')?.value || 'auto';
  const windowId = $('result-window')?.value || 'season';
  const question = $('intel-question')?.value?.trim() || '';
  const accessToken = $('ai-code')?.value || '';

  btn.disabled = true;
  $('intel-status').textContent = depth === 'local'
    ? 'Running Tier 1 autonomous discovery & chess simulation locally ($0)…'
    : 'Running 4-tier Strategic Intelligence pipeline…';
  try {
    const data = await fetchJson('/api/intelligence/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ai-access-token': accessToken },
      body: JSON.stringify({
        calculationId: currentMatchup.calculationId,
        window: windowId,
        depth,
        question
      })
    });
    renderStrategicOutput(data);
    $('intel-status').textContent = data.depthReduced
      ? `Completed via ${data.executedTier} (${data.model}) with honest depth-reduction notice.`
      : `Completed via ${data.executedTier} (${data.provider} · ${data.model})${data.cacheHit ? ' · served from cache' : ''}.`;
    refreshRouterStatus();
  } catch (err) {
    $('intel-status').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}

globalThis.addEventListener('rawnumbers:matchup', ev => {
  currentMatchup = ev.detail || null;
  const runBtn = $('intel-run');
  if (runBtn) runBtn.disabled = !currentMatchup?.calculationId;
  const output = $('intel-output');
  if (output) output.innerHTML = '';
  if (currentMatchup?.teams) {
    $('intel-status').textContent = `Ready to run independent strategic analysis for ${currentMatchup.teams.A.name} vs ${currentMatchup.teams.B.name}.`;
  }
  refreshRouterStatus();
});

$('intel-run')?.addEventListener('click', runAnalysis);
$('result-window')?.addEventListener('change', () => {
  if ($('intel-output')) $('intel-output').innerHTML = '';
  if (currentMatchup?.teams) {
    $('intel-status').textContent = `Window changed to ${$('result-window').value}. Click Run Strategic Intelligence to analyze this window.`;
  }
});

refreshRouterStatus();
