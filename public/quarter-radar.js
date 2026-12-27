(() => {
  const $ = id => document.getElementById(id);
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  let refreshTimer = null;
  let busy = false;

  async function requestRadar() {
    const response = await fetch('/api/quarter-radar', { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Radar request failed (${response.status}).`);
    return data;
  }

  function formatFlag(flag) {
    const sign = flag.difference > 0 ? '+' : '';
    const gameTime = flag.startsAt && Number.isFinite(Date.parse(flag.startsAt))
      ? new Date(flag.startsAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      : 'Time unavailable';
    const severity = String(flag.severity || 'UNUSUAL').toLowerCase();
    return `<article class="qr-flag ${escapeHtml(flag.direction)}">
      <div class="qr-flag-top"><strong>${escapeHtml(flag.game)}</strong><span class="qr-severity ${escapeHtml(severity)}">${escapeHtml(flag.severity)}</span></div>
      <div class="qr-flag-score"><strong>Q${escapeHtml(flag.quarter)}</strong><b>${escapeHtml(flag.awayPoints)}–${escapeHtml(flag.homePoints)}</b><strong>${escapeHtml(flag.total)} pts</strong></div>
      <div class="qr-flag-meta"><span>Baseline ${escapeHtml(flag.expectedPoints)} pts</span><span>${sign}${escapeHtml(flag.difference)} pts</span><span>z ${escapeHtml(flag.zScore)}</span></div>
      <div class="qr-flag-foot"><span>${escapeHtml(flag.awayTeam)} at ${escapeHtml(flag.homeTeam)}</span><time>${escapeHtml(gameTime)}</time></div>
    </article>`;
  }

  function renderList(target, flags, emptyText) {
    const node = $(target);
    if (!node) return;
    node.innerHTML = flags.length ? flags.map(formatFlag).join('') : `<div class="directory-empty">${escapeHtml(emptyText)}</div>`;
  }

  function render(data) {
    $('qr-live-games').textContent = String(data.activeGames ?? 0);
    $('qr-high-count').textContent = String(data.highFlags?.length ?? 0);
    $('qr-low-count').textContent = String(data.lowFlags?.length ?? 0);
    $('qr-sample-games').textContent = String(data.sampleGames ?? 0);
    renderList('qr-high-list', data.highFlags || [], 'No unusually high quarters detected in the current history window.');
    renderList('qr-low-list', data.lowFlags || [], 'No unusually low quarters detected in the current history window.');

    const samples = Object.entries(data.baseline || {})
      .map(([quarter, info]) => `${quarter.toUpperCase()} ${info.samples}/${info.minimum}`)
      .join(' · ');
    const freshness = data.lastPollAt
      ? `Last poll ${new Date(data.lastPollAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}.`
      : 'Waiting for the first live poll.';
    const state = data.baselineReady
      ? 'Baseline ready for all four quarters.'
      : `Building baseline. Flags appear once each quarter has enough prior samples. ${samples}.`;
    const seeding = data.backfillRunning ? ' Historical seed is still loading.' : '';
    const warning = data.lastPollError ? ` Monitor issue: ${data.lastPollError}` : '';
    $('quarter-radar-status').textContent = `${data.monitoring ? 'Background monitor active.' : 'Background monitor unavailable.'} ${state} ${freshness}${seeding}${warning}`;
  }

  async function refresh() {
    if (busy || document.hidden || !$('quarter-radar-status')) return;
    busy = true;
    const button = $('quarter-radar-refresh');
    if (button) button.disabled = true;
    try {
      render(await requestRadar());
    } catch (error) {
      $('quarter-radar-status').textContent = `Quarter Radar unavailable: ${error.message}`;
    } finally {
      busy = false;
      if (button) button.disabled = false;
    }
  }

  function start() {
    if (!$('quarter-radar-status')) return;
    $('quarter-radar-refresh')?.addEventListener('click', refresh);
    void refresh();
    refreshTimer = setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void refresh();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
