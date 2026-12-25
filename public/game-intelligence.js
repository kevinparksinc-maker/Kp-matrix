const byId = id => document.getElementById(id);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number = value => value == null || !Number.isFinite(Number(value)) ? '—' : Number(value).toFixed(1).replace(/\.0$/, '');
let activeCalculationId = null;
let requestSequence = 0;

async function loadGameIntelligence() {
  const output = byId('game-intelligence-output');
  if (!output || !activeCalculationId) return;
  const sequence = ++requestSequence;
  const lineRaw = byId('gi-total-line')?.value ?? '';
  const windowId = byId('result-window')?.value || 'season';
  const params = new URLSearchParams({ calculationId: activeCalculationId, window: windowId });
  if (lineRaw.trim()) params.set('totalLine', lineRaw);
  output.innerHTML = '<p class="provenance">Calculating score and margin distributions from the saved simulation…</p>';
  try {
    const response = await fetch('/api/game-intelligence?' + params.toString());
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Game intelligence is unavailable.');
    if (sequence !== requestSequence) return;
    if (data.status !== 'available') {
      output.innerHTML = '<p class="provenance">' + escapeHtml(data.reason || 'Insufficient data for this analysis.') + '</p>';
      return;
    }
    const names = window.__rawNumbersTeamNames || { A: 'Team A', B: 'Team B' };
    const marginRows = data.marginBands.map(row =>
      '<tr><td>' + escapeHtml(row.band) + '</td><td>' + number(row.teamAPct) + '%</td><td>' + number(row.teamBPct) + '%</td></tr>'
    ).join('');
    const total = data.total;
    const lineHtml = total.line == null
      ? '<p class="provenance">Enter a sportsbook total above to compare model frequencies with the line.</p>'
      : '<div class="table-wrap"><table class="compact-table"><tbody>' +
        '<tr><th>Market line</th><td>' + number(total.line) + '</td></tr>' +
        '<tr><th>Model total</th><td>' + number(total.projected) + ' · range ' + number(total.p10) + '–' + number(total.p90) + '</td></tr>' +
        '<tr><th>Projection minus line</th><td>' + number(total.difference) + '</td></tr>' +
        '<tr><th>Model Over frequency</th><td>' + number(total.overPct) + '%</td></tr>' +
        '<tr><th>Model Under frequency</th><td>' + number(total.underPct) + '%</td></tr>' +
        '<tr><th>Push frequency</th><td>' + number(total.pushPct) + '%</td></tr>' +
        '</tbody></table></div>';
    const half = data.halves;
    const halvesHtml = half.first && half.second
      ? '<div class="table-wrap"><table class="compact-table"><thead><tr><th>Model segment</th><th>' + escapeHtml(names.A) + '</th><th>' + escapeHtml(names.B) + '</th><th>Total</th></tr></thead><tbody>' +
        '<tr><td>First 20 minutes</td><td>' + number(half.first.teamA) + '</td><td>' + number(half.first.teamB) + '</td><td>' + number(half.first.total) + '</td></tr>' +
        '<tr><td>Second 20 minutes</td><td>' + number(half.second.teamA) + '</td><td>' + number(half.second.teamB) + '</td><td>' + number(half.second.total) + '</td></tr>' +
        '</tbody></table></div><p class="provenance">' + escapeHtml(half.method) + '</p>'
      : '<p class="provenance">Half-segment distribution unavailable.</p>';
    output.innerHTML =
      '<div class="score-grid">' +
      '<div class="score"><span>' + escapeHtml(names.A) + ' projected</span><strong>' + number(data.score.teamA) + '</strong></div>' +
      '<div class="score"><span>' + escapeHtml(names.B) + ' projected</span><strong>' + number(data.score.teamB) + '</strong></div>' +
      '<div class="score"><span>Projected total</span><strong>' + number(total.projected) + '</strong></div>' +
      '<div class="score"><span>Model tie frequency</span><strong>' + number(data.tiePct) + '%</strong></div>' +
      '</div>' +
      '<h4>Winning-margin distribution</h4><p class="provenance">Signed margin bands from ' + number(data.trials) + ' regulation simulations. Percentages are model frequencies.</p>' +
      '<div class="table-wrap"><table class="compact-table"><thead><tr><th>Winning margin</th><th>' + escapeHtml(names.A) + '</th><th>' + escapeHtml(names.B) + '</th></tr></thead><tbody>' + marginRows + '</tbody></table></div>' +
      '<h4>Over / Under comparison</h4>' + lineHtml +
      '<h4>Half-by-half model segments</h4>' + halvesHtml +
      '<p class="provenance">Data quality: ' + escapeHtml(data.dataQuality) + ' · Historical paired box-score coverage: ' + number(data.coverage.A) + ' / ' + number(data.coverage.B) + '.</p>' +
      '<ul class="live-note-list">' + data.warnings.map(item => '<li>' + escapeHtml(item) + '</li>').join('') + '</ul>';
  } catch (error) {
    if (sequence === requestSequence) output.innerHTML = '<p class="provenance">' + escapeHtml(error.message) + '</p>';
  }
}

window.addEventListener('rawnumbers:matchup', event => {
  const result = event.detail;
  activeCalculationId = result?.calculationId || null;
  window.__rawNumbersTeamNames = { A: result?.teams?.A?.name || 'Team A', B: result?.teams?.B?.name || 'Team B' };
  if (activeCalculationId) void loadGameIntelligence();
});
byId('gi-total-line')?.addEventListener('input', () => {
  if (activeCalculationId) void loadGameIntelligence();
});
byId('result-window')?.addEventListener('change', () => {
  if (activeCalculationId) void loadGameIntelligence();
});
