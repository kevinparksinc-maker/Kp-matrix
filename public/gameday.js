const $ = id => document.getElementById(id);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const hasNumber = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const oneDecimal = value => hasNumber(value) ? Number(value).toFixed(1) : 'Unavailable';
const twoDecimals = value => hasNumber(value) ? Number(value).toFixed(2) : '—';
const shortTime = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'Time unavailable';

let currentBoard = null;
let currentStatus = null;
let activeCategory = 'live';
let selectedGame = null;
let refreshTimer = null;
let countdownTimer = null;
let nextRefreshAt = 0;
let boardBusy = false;
let savedMatchup = null;
let lastStatusSummary = '';
let hasAutoSelected = false;
let boardMode = 'date';
let pendingBoardRefresh = null;
let latestCounts = null;
let userPickedSport = false;
let autoSwitchNote = '';
const SPORT_LABELS = Object.freeze({
  basketball: 'NCAA Hoops',
  nba: 'NBA',
  nfl: 'NFL',
  football: 'NCAA FB',
  nhl: 'NHL'
});
const autoLocking = new Set();
const lineStore = () => window.RawNumbersLineStore || null;
function resolveGameLine(game) {
  const store = lineStore();
  if (store) return store.resolveLine(game);
  const book = hasNumber(game?.odds?.overUnder) && Number(game.odds.overUnder) > 0 ? Number(game.odds.overUnder) : null;
  return { line: book, source: book !== null ? 'Sportsbook' : null, provider: book !== null ? (game?.odds?.provider || 'Sportsbook') : null, key: String(game?.id || '') };
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers || {}) } });
  let data;
  try { data = await response.json(); } catch { throw new Error(`Request failed (${response.status}); the server did not return JSON.`); }
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

function localDate() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}
function browserTimeZone() { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
function ageText(retrievedAt) {
  const ms = Date.parse(retrievedAt || '');
  if (!Number.isFinite(ms)) return 'Update time unavailable';
  const age = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  return age < 60 ? `${age}s ago` : age < 3600 ? `${Math.floor(age / 60)}m ago` : `${Math.floor(age / 3600)}h ago`;
}
function periodText(game) {
  if (game.status === 'final') return game.statusText || 'Final';
  if (game.status === 'upcoming') return game.startsAt ? shortTime(game.startsAt) : 'Scheduled';
  if (game.period === null || game.period === undefined) return game.statusText || 'Period unavailable';
  const sport = game.sport;
  const p = Number(game.period);
  const label = sport === 'basketball'
    ? (p <= 2 ? 'Half' : 'OT')
    : sport === 'nhl'
      ? (p <= 3 ? 'Period' : 'OT')
      : (p <= 4 ? 'Qtr' : 'OT');
  const num = label === 'OT' && ((sport === 'basketball' && p > 2) || (sport === 'nhl' && p > 3) || (!['basketball', 'nhl'].includes(sport) && p > 4))
    ? p - (sport === 'basketball' ? 2 : sport === 'nhl' ? 3 : 4)
    : p;
  return `${label} ${num}${game.clock ? ` · ${game.clock}` : ''}`;
}
function safeLogo(value) {
  try { const url = new URL(value); return url.protocol === 'https:' ? url.href : null; } catch { return null; }
}
function scoreText(team) { return hasNumber(team?.score) ? String(team.score) : '—'; }
function scoreLine(game, side) {
  const team = game[`${side}Team`] || {};
  const logo = safeLogo(team.logo);
  const rank = hasNumber(team.rank) ? `#${team.rank} ` : '';
  const sosRank = hasNumber(team.sos?.sosRank) ? `SOS #${team.sos.sosRank}` : '';
  const metaParts = [team.record || team.sos?.record || null, sosRank || null].filter(Boolean);
  const record = metaParts.length ? `<span class="game-team-meta">(${escapeHtml(metaParts.join(' · '))})</span>` : '';
  return `<div class="game-side">${logo ? `<img src="${escapeHtml(logo)}" alt="" loading="lazy">` : '<span aria-hidden="true"></span>'}<b>${escapeHtml(rank)}${escapeHtml(team.name || `${side === 'home' ? 'Home' : 'Away'} name unavailable`)}${record}</b><span class="game-score">${escapeHtml(scoreText(team))}</span></div>`;
}
function forecastLabel(forecast) {
  if (!forecast || !hasNumber(forecast.homeScore) || !hasNumber(forecast.awayScore)) return 'No saved pregame projection';
  const h = forecast.homeTeam?.name || 'Home', a = forecast.awayTeam?.name || 'Away';
  const margin = hasNumber(forecast.margin) ? Number(forecast.margin) : Number(forecast.homeScore) - Number(forecast.awayScore);
  const total = hasNumber(forecast.total) ? Number(forecast.total) : Number(forecast.homeScore) + Number(forecast.awayScore);
  return `Pregame ${h} ${oneDecimal(forecast.homeScore)} – ${oneDecimal(forecast.awayScore)} ${a} · margin ${oneDecimal(margin)} · total ${oneDecimal(total)}`;
}
function paceUnit(sport) { return sport === 'nhl' ? 'goals/m' : 'pts/m'; }
function cardMetricsStrip(game) {
  const m = game.liveMetrics || {};
  const unit = paceUnit(game.sport);
  const isOT = m.projectionType === 'regulation_pace_projection_unavailable_during_overtime';

  if (game.status === 'live') {
    const elapsedText = hasNumber(m.elapsedRegulationMinutes) ? `${Number(m.elapsedRegulationMinutes).toFixed(1)}m elapsed` : 'Clock pending';
    const ppm = isOT ? 'OT' : hasNumber(m.actualScoringPace) ? twoDecimals(m.actualScoringPace) : '—';
    const ppmNote = isOT ? 'Reg pace paused' : hasNumber(m.elapsedRegulationMinutes) && Number(m.elapsedRegulationMinutes) === 0 ? '0m elapsed' : unit;
    const split = !isOT && hasNumber(m.awayPace) && hasNumber(m.homePace)
      ? `${twoDecimals(m.awayPace)} / ${twoDecimals(m.homePace)}`
      : '—';
    const splitNote = `${game.awayTeam?.abbreviation || 'AWY'} / ${game.homeTeam?.abbreviation || 'HME'} ${unit}`;
    const proj = m.projectedFinal || {};
    const projText = !isOT && hasNumber(proj.total) ? `${oneDecimal(proj.total)}` : isOT ? 'OT' : '—';
    const projSub = !isOT && hasNumber(proj.away) && hasNumber(proj.home)
      ? `${Math.round(proj.away)}–${Math.round(proj.home)} pace`
      : elapsedText;
    return `<span class="card-live-metrics">
      <span class="card-metric"><span>Pts / Min</span><strong>${escapeHtml(ppm)}</strong><small>${escapeHtml(ppmNote)}</small></span>
      <span class="card-metric"><span>Pace Split</span><strong>${escapeHtml(split)}</strong><small>${escapeHtml(splitNote)}</small></span>
      <span class="card-metric"><span>Proj Final</span><strong>${escapeHtml(projText)}</strong><small>${escapeHtml(projSub)}</small></span>
    </span>`;
  }

  if (game.status === 'final') {
    const away = hasNumber(game.awayTeam?.score) ? Number(game.awayTeam.score) : null;
    const home = hasNumber(game.homeTeam?.score) ? Number(game.homeTeam.score) : null;
    const total = away !== null && home !== null ? away + home : null;
    const avgPpm = hasNumber(m.actualScoringPace) ? twoDecimals(m.actualScoringPace) : '—';
    const split = hasNumber(m.awayPace) && hasNumber(m.homePace) ? `${twoDecimals(m.awayPace)} / ${twoDecimals(m.homePace)}` : '—';
    return `<span class="card-live-metrics is-final">
      <span class="card-metric"><span>Final Total</span><strong>${escapeHtml(total !== null ? String(total) : '—')}</strong><small>${escapeHtml(game.sport === 'nhl' ? 'goals' : 'points')}</small></span>
      <span class="card-metric"><span>Reg Avg Pace</span><strong>${escapeHtml(avgPpm)}</strong><small>${escapeHtml(unit)}</small></span>
      <span class="card-metric"><span>Pace Split</span><strong>${escapeHtml(split)}</strong><small>${escapeHtml(`${game.awayTeam?.abbreviation || 'AWY'} / ${game.homeTeam?.abbreviation || 'HME'}`)}</small></span>
    </span>`;
  }

  const extras = [game.broadcast, game.venue].filter(Boolean);
  return extras.length
    ? `<span class="game-card-upcoming-meta">${extras.map(item => `<span>${escapeHtml(item)}</span>`).join('')}</span>`
    : '';
}
function gameCard(game) {
  const forecast = game.pregamePrediction;
  const status = game.statusText || game.status || 'Status unavailable';
  const isLive = game.status === 'live';
  const isFinal = game.status === 'final';
  const statusClass = isLive ? 'game-status is-live' : isFinal ? 'game-status is-final' : 'game-status';
  const statusInner = isLive ? `<span class="live-dot" aria-hidden="true"></span>${escapeHtml(status)}` : escapeHtml(status);
  const time = isLive ? periodText(game) : game.startsAt ? shortTime(game.startsAt) : 'Start time unavailable';
  const hasForecast = Boolean(forecast);
  const sosTag = game.sosComparison && (game.sosComparison.severity === 'major' || game.sosComparison.severity === 'moderate')
    ? `<span class="sos-card-pill is-${escapeHtml(game.sosComparison.severity)}">${escapeHtml(game.sosComparison.recordMismatchAlert ? '⚠ Similar record · SOS gap' : 'SOS gap')}: ${escapeHtml(game.sosComparison.gap)} spots</span>`
    : '';
  return `<button class="game-card" type="button" data-game-id="${escapeHtml(game.id)}" aria-pressed="${selectedGame?.id === game.id ? 'true' : 'false'}">
    <span class="game-card-top"><span class="${statusClass}">${statusInner}</span><span>${escapeHtml(time)}</span></span>
    <span class="game-teams">${scoreLine(game, 'away')}${scoreLine(game, 'home')}</span>
    ${sosTag}
    ${cardMetricsStrip(game)}
    <span class="game-card-foot"><span>${escapeHtml(hasForecast ? `Saved · ${shortTime(forecast.lockedAt)}` : game.broadcast || (isLive ? 'Live public feed' : isFinal ? 'Final result' : 'No original forecast'))}</span><span class="open-label">${isLive ? 'Live detail ↗' : 'Open + run analysis ↗'}</span></span>
    ${hasForecast ? `<span class="game-card-foot"><span class="game-pregame">${escapeHtml(forecastLabel(forecast))}</span><span>${escapeHtml(ageText(game.retrievedAt))}</span></span>` : `<span class="game-card-foot"><span class="game-pregame">${escapeHtml(game.league || 'Scoreboard')}</span><span>${escapeHtml(ageText(game.retrievedAt))}</span></span>`}
  </button>`;
}
function setStatus(message, kind = '') {
  const status = $('gameday-status');
  status.className = `feed-state${kind ? ` ${kind}` : ''}`;
  status.textContent = message;
}
function selectBoardCategory(category) {
  activeCategory = category;
  document.querySelectorAll('.board-tab').forEach(item => {
    const active = item.dataset.board === category;
    item.classList.toggle('active', active);
    item.setAttribute('aria-selected', active ? 'true' : 'false');
  });
}
function syncSportChips(sport) {
  document.querySelectorAll('.sport-chip').forEach(btn => {
    const active = btn.dataset.sport === sport;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}
function currentGames() {
  if (!currentBoard?.groups) return [];
  const main = currentBoard.groups[activeCategory] || [];
  if (activeCategory === 'live' && currentBoard.groups.other?.length) return [...main, ...currentBoard.groups.other];
  return main;
}
function renderSportCounts(counts) {
  if (!counts?.sports) return;
  latestCounts = counts;
  document.querySelectorAll('.sport-chip').forEach(btn => {
    const sport = btn.dataset.sport;
    const info = counts.sports[sport];
    if (!info) return;
    const label = SPORT_LABELS[sport] || sport.toUpperCase();
    btn.classList.toggle('has-live', info.live > 0);
    btn.textContent = '';
    if (info.live > 0) {
      const dot = document.createElement('span');
      dot.className = 'live-dot';
      dot.setAttribute('aria-hidden', 'true');
      btn.appendChild(dot);
    }
    btn.appendChild(document.createTextNode(label));
    const badge = document.createElement('span');
    badge.className = 'sport-chip-count';
    badge.textContent = info.live > 0 ? `${info.live} LIVE` : String(info.total);
    btn.appendChild(badge);
    const titleParts = [`${info.league}: ${info.live} live, ${info.upcoming} upcoming, ${info.final} final`];
    if (info.total === 0 && info.featuredNextDate) titleParts.push(`next slate ${info.featuredNextDate}`);
    btn.title = titleParts.join(' · ');
  });
  window.dispatchEvent(new CustomEvent('rawnumbers:live-counts', { detail: counts }));
}
function switchToSport(sport, { date = null, mode = 'date', isUser = true } = {}) {
  if (!sport) return;
  if (isUser) {
    userPickedSport = true;
    autoSwitchNote = '';
  }
  $('gameday-sport').value = sport;
  if (date) $('gameday-date').value = date;
  boardMode = mode;
  syncFeaturedButton();
  syncSportChips(sport);
  selectedGame = null;
  hasAutoSelected = false;
  $('gameday-detail').hidden = true;
  void refreshBoard({ autoSelect: true });
}
function syncFeaturedButton() {
  const btn = $('gameday-featured');
  if (!btn) return;
  const active = boardMode === 'featured';
  btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  btn.textContent = active ? 'Back to selected date' : 'ESPN Featured Slate';
}
function renderLiveBridge() {
  const box = $('gameday-live-bridge');
  if (!box) return;
  box.textContent = '';
  const currentSport = $('gameday-sport').value;
  const otherLive = (latestCounts?.liveSports || []).filter(s => s !== currentSport);
  const currentInfo = latestCounts?.sports?.[currentSport];

  if (boardMode === 'featured') {
    box.className = 'rn-live-bridge';
    const text = document.createElement('div');
    text.className = 'rn-live-bridge-text';
    text.textContent = `Showing ESPN’s featured slate for ${SPORT_LABELS[currentSport] || currentSport} (full active window / bowl slate).`;
    const actions = document.createElement('div');
    actions.className = 'rn-live-bridge-actions';
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'rn-bridge-btn';
    back.textContent = `Return to ${$('gameday-date').value || localDate()}`;
    back.addEventListener('click', () => switchToSport(currentSport, { mode: 'date', isUser: true }));
    actions.appendChild(back);
    box.append(text, actions);
    box.hidden = false;
    return;
  }

  if (autoSwitchNote || otherLive.length) {
    const hasLive = otherLive.length > 0 || (currentInfo?.live || 0) > 0;
    box.className = `rn-live-bridge${hasLive ? ' is-live' : ''}`;
    const text = document.createElement('div');
    text.className = 'rn-live-bridge-text';
    if (autoSwitchNote) {
      text.textContent = autoSwitchNote;
    } else {
      const summary = otherLive.map(s => `${SPORT_LABELS[s] || s} (${latestCounts.sports[s].live} live)`).join(', ');
      text.textContent = `Live right now in other sports: ${summary}.`;
    }
    const actions = document.createElement('div');
    actions.className = 'rn-live-bridge-actions';
    for (const s of (latestCounts?.activeSports || [])) {
      if (s === currentSport) continue;
      const info = latestCounts.sports[s];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rn-bridge-btn';
      btn.textContent = info.live > 0 ? `${SPORT_LABELS[s] || s} (${info.live} LIVE)` : `${SPORT_LABELS[s] || s} (${info.total})`;
      btn.addEventListener('click', () => switchToSport(s, { mode: 'date', isUser: true }));
      actions.appendChild(btn);
    }
    const hoopsInfo = latestCounts?.sports?.basketball;
    if (autoSwitchNote && hoopsInfo?.total === 0 && hoopsInfo?.featuredNextDate) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rn-bridge-btn';
      btn.textContent = `NCAA Hoops next: ${hoopsInfo.featuredNextDate}`;
      btn.addEventListener('click', () => switchToSport('basketball', { date: hoopsInfo.featuredNextDate, mode: 'date', isUser: true }));
      actions.appendChild(btn);
    }
    box.append(text, actions);
    box.hidden = false;
    return;
  }

  box.hidden = true;
}
async function refreshCounts() {
  try {
    const date = $('gameday-date').value || localDate();
    const counts = await requestJson(`/api/live-board/counts?date=${encodeURIComponent(date)}&timeZone=${encodeURIComponent(browserTimeZone())}`);
    if (counts?.available) {
      renderSportCounts(counts);
      renderLiveBridge();
    }
    return counts;
  } catch {
    return null;
  }
}
function renderBoard() {
  for (const category of ['live', 'upcoming', 'final']) $(`count-${category}`).textContent = String(currentBoard?.groups?.[category]?.length || 0);
  const games = currentGames();
  if (games.length) {
    $('gameday-games').innerHTML = games.map(gameCard).join('');
    document.querySelectorAll('.game-card').forEach(button => button.addEventListener('click', () => openGame(button.dataset.gameId, { userInitiated: true })));
    return;
  }
  const container = $('gameday-games');
  container.textContent = '';
  const box = document.createElement('div');
  box.className = 'directory-empty gameday-smart-empty';
  const sport = $('gameday-sport').value;
  const date = $('gameday-date').value || localDate();
  const totalForSport = ['live', 'upcoming', 'final'].reduce((sum, c) => sum + (currentBoard?.groups?.[c]?.length || 0), 0);
  const msg = document.createElement('div');
  if (totalForSport > 0) {
    msg.textContent = `No ${activeCategory} games for ${SPORT_LABELS[sport] || sport} on ${date}. Check the other populated tab above.`;
    box.appendChild(msg);
  } else if (!currentBoard?.liveAuthorized && !currentBoard?.publicLive) {
    msg.textContent = !currentBoard?.liveAuthorized && ['live', 'final'].includes(activeCategory)
      ? 'Authorized SportsDataIO live/final data are disabled. No synthetic games are substituted.'
      : 'No verified schedule provider is available. No synthetic games are substituted.';
    box.appendChild(msg);
  } else {
    const info = latestCounts?.sports?.[sport];
    const parts = [`No ${SPORT_LABELS[sport] || sport} games are scheduled on ${date} in ESPN’s public scoreboard.`];
    if (info?.featuredNextDate) parts.push(`Next real slate: ${info.featuredNextDate} (${info.featuredNextCount} game${info.featuredNextCount === 1 ? '' : 's'}).`);
    if (info?.featuredCount) parts.push(`ESPN’s featured view currently has ${info.featuredCount} game${info.featuredCount === 1 ? '' : 's'}.`);
    msg.textContent = parts.join(' ');
    box.appendChild(msg);

    const actions = document.createElement('div');
    actions.className = 'gameday-smart-empty-actions';
    for (const s of (latestCounts?.activeSports || [])) {
      if (s === sport) continue;
      const other = latestCounts.sports[s];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rn-bridge-btn';
      btn.textContent = other.live > 0 ? `Switch to ${SPORT_LABELS[s] || s} (${other.live} LIVE)` : `Switch to ${SPORT_LABELS[s] || s} (${other.total} today)`;
      btn.addEventListener('click', () => switchToSport(s, { mode: 'date', isUser: true }));
      actions.appendChild(btn);
    }
    if (info?.featuredNextDate) {
      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'rn-bridge-btn';
      nextBtn.textContent = `Jump to ${info.featuredNextDate}`;
      nextBtn.addEventListener('click', () => switchToSport(sport, { date: info.featuredNextDate, mode: 'date', isUser: true }));
      actions.appendChild(nextBtn);
    }
    if (info?.featuredCount > 0 || boardMode === 'date') {
      const featBtn = document.createElement('button');
      featBtn.type = 'button';
      featBtn.className = 'rn-bridge-btn';
      featBtn.textContent = `View ESPN Featured Slate${info?.featuredCount ? ` (${info.featuredCount})` : ''}`;
      featBtn.addEventListener('click', () => switchToSport(sport, { mode: 'featured', isUser: true }));
      actions.appendChild(featBtn);
    }
    if (actions.childNodes.length) box.appendChild(actions);
  }
  container.appendChild(box);
}
function renderProviderStatus(status) {
  if (!status) return;
  currentStatus = status;
  const p = status.provider || {};
  const pub = status.publicFeed || {};
  const schedule = status.scheduleProvider || {};
  const isLicensed = Boolean(p.liveReady);
  const isPublic = !isLicensed && Boolean(pub.available);

  const lines = [];
  if (isLicensed) {
    lines.push(`<div class="item"><b>Active live feed:</b> Licensed SportsDataIO (${escapeHtml(Object.values(p.leagues || {}).join(' · '))}).</div>`);
  } else if (isPublic) {
    lines.push(`<div class="item"><b>Active live feed:</b> ${escapeHtml(pub.provider || 'ESPN Public Scoreboard')} (free public feed, no API key required) · refreshes every ${escapeHtml(pub.refreshSeconds || 30)}s.</div>`);
    lines.push(`<div class="item"><b>Coverage:</b> ${escapeHtml(Object.values(pub.leagues || {}).join(' · '))} · real scores, period/clock, points per minute, box score, and play-by-play.</div>`);
  } else {
    lines.push(`<div class="item"><b>Live provider:</b> No live feed available. ${escapeHtml(p.notice || '')}</div>`);
  }
  const backendLabel = status.persistence?.ready
    ? `ready (${(status.persistence.backend || 'sqlite').toUpperCase()})`
    : status.persistence?.configured
      ? 'configured but unavailable'
      : 'not configured';
  lines.push(`<div class="item"><b>Optional upgrades & storage:</b> SportsDataIO licensed feed (${p.keyConfigured ? 'key set, live mode off' : 'not configured'}) · NCAA schedule/stats CFBD (${schedule.keyConfigured ? 'ready' : 'using free ESPN Public Data fallback'}) · Durable database storage: ${escapeHtml(backendLabel)}.</div>`);
  lines.push(`<div class="item"><b>Transparency:</b> Unofficial public feed availability depends on the upstream endpoint. No synthetic or fabricated scores are ever substituted.</div>`);
  $('provider-detail').innerHTML = lines.join('');

  if (isLicensed) {
    $('mode-label').textContent = 'LICENSED LIVE FEED';
    $('mode-label').previousElementSibling.style.background = '#22c55e';
    $('mode-label').previousElementSibling.style.boxShadow = '0 0 0 4px #dcfce7';
  } else if (isPublic) {
    $('mode-label').textContent = 'LIVE PUBLIC FEED';
    $('mode-label').previousElementSibling.style.background = '#22c55e';
    $('mode-label').previousElementSibling.style.boxShadow = '0 0 0 4px #dcfce7';
  } else {
    $('mode-label').textContent = p.keyConfigured ? 'LIVE FEED DISABLED' : 'NO LIVE FEED';
    $('mode-label').previousElementSibling.style.background = '#e5ae5c';
    $('mode-label').previousElementSibling.style.boxShadow = '0 0 0 4px #fff4df';
  }
}
function updateCountdownStatus() {
  if (!lastStatusSummary || !nextRefreshAt) return;
  const remaining = Math.max(0, Math.ceil((nextRefreshAt - Date.now()) / 1000));
  const statusEl = $('gameday-status');
  if (statusEl && !boardBusy && !document.hidden) {
    statusEl.textContent = `${lastStatusSummary} Next update in ${remaining}s.`;
  }
}
async function refreshBoard({ autoSelect = false } = {}) {
  if (document.hidden) return;
  if (boardBusy) {
    pendingBoardRefresh = { autoSelect: Boolean(autoSelect || pendingBoardRefresh?.autoSelect) };
    return;
  }
  boardBusy = true;
  $('gameday-refresh').disabled = true;
  try {
    const sport = $('gameday-sport').value;
    syncSportChips(sport);
    syncFeaturedButton();
    const date = $('gameday-date').value || localDate();
    const modeQuery = boardMode === 'featured' ? '&mode=featured' : '';
    const board = await requestJson(`/api/live-board?sport=${encodeURIComponent(sport)}&date=${encodeURIComponent(date)}&timeZone=${encodeURIComponent(browserTimeZone())}${modeQuery}`);
    currentBoard = board;
    const populatedCategory = ['live', 'upcoming', 'final'].find(category => board.groups?.[category]?.length);
    if (!hasAutoSelected || !currentGames().length) {
      if (populatedCategory) selectBoardCategory(populatedCategory);
    }
    renderBoard();
    renderLiveBridge();

    const liveCount = board.groups?.live?.length || 0;
    const upCount = board.groups?.upcoming?.length || 0;
    const finalCount = board.groups?.final?.length || 0;
    const sourceLabel = board.source || 'ESPN Public Scoreboard';
    const freshness = board.retrievedAt ? `Updated ${shortTime(board.retrievedAt)} (${ageText(board.retrievedAt)}).` : 'No timestamp available.';
    const counts = `${liveCount} live · ${upCount} upcoming · ${finalCount} final.`;
    const details = [
      `Source: ${sourceLabel}${board.league ? ` · ${board.league}` : ''}.`,
      counts,
      freshness,
      board.stale ? `STALE${board.staleAgeSeconds !== null ? ` by ${board.staleAgeSeconds}s` : ''}.` : null,
      board.scheduleError ? `Schedule fallback error: ${board.scheduleError}` : null
    ].filter(Boolean).join(' ');
    lastStatusSummary = `${details}${board.unavailableReason ? ` ${board.unavailableReason}` : ''}`;
    setStatus(lastStatusSummary, board.stale || (!board.liveAuthorized && !board.publicLive) ? 'warning' : '');
    updateCountdownStatus();

    const allGames = Object.values(board.groups || {}).flat();
    if (selectedGame) {
      const updated = allGames.find(g => String(g.id) === String(selectedGame.id));
      if (updated) {
        selectedGame = updated;
        renderSelectedCard();
        // Refresh the open game's detail & live intelligence silently on auto-refresh
        if (!autoSelect) void openGame(selectedGame.id, { userInitiated: false, silent: true });
      }
    }
    if ((autoSelect || !hasAutoSelected) && populatedCategory) {
      const firstGame = board.groups[populatedCategory]?.[0];
      if (firstGame) {
        hasAutoSelected = true;
        await openGame(firstGame.id, { userInitiated: false });
      }
    }
  } catch (error) {
    lastStatusSummary = '';
    setStatus(`Could not load live scoreboard. ${error.message}`, 'error');
  } finally {
    boardBusy = false;
    $('gameday-refresh').disabled = false;
    if (pendingBoardRefresh) {
      const next = pendingBoardRefresh;
      pendingBoardRefresh = null;
      void refreshBoard(next);
    }
  }
}
function renderSelectedCard() {
  document.querySelectorAll('.game-card').forEach(button => button.setAttribute('aria-pressed', button.dataset.gameId === String(selectedGame?.id) ? 'true' : 'false'));
}
async function findNextGameDate() {
  const button = $('gameday-next-games');
  const sport = $('gameday-sport').value;
  const selected = $('gameday-date').value || localDate();
  const start = new Date(`${selected}T12:00:00Z`);
  if (!Number.isFinite(start.getTime())) return;
  button.disabled = true;
  button.textContent = 'Finding games…';
  boardMode = 'date';
  syncFeaturedButton();
  try {
    const hintedDate = latestCounts?.sports?.[sport]?.featuredNextDate;
    if (hintedDate && hintedDate > selected) {
      $('gameday-date').value = hintedDate;
      selectedGame = null;
      hasAutoSelected = false;
      $('gameday-detail').hidden = true;
      await refreshCounts();
      await refreshBoard({ autoSelect: true });
      lastStatusSummary = `Showing the next game date: ${hintedDate}.`;
      setStatus(lastStatusSummary, '');
      return;
    }
    for (let offset = 1; offset <= 14; offset++) {
      const date = new Date(start.getTime() + offset * 86400000).toISOString().slice(0, 10);
      const board = await requestJson(`/api/live-board?sport=${encodeURIComponent(sport)}&date=${encodeURIComponent(date)}&timeZone=${encodeURIComponent(browserTimeZone())}`);
      if (['live', 'upcoming', 'final'].some(category => board.groups?.[category]?.length)) {
        $('gameday-date').value = date;
        selectedGame = null;
        hasAutoSelected = false;
        $('gameday-detail').hidden = true;
        await refreshCounts();
        await refreshBoard({ autoSelect: true });
        lastStatusSummary = `Showing the next game date: ${date}.`;
        setStatus(lastStatusSummary, '');
        return;
      }
    }
    setStatus('No verified fixtures were returned in the next 14 days. No synthetic games are substituted.', 'warning');
  } catch (error) {
    setStatus(`Could not find the next game date. ${error.message}`, 'error');
  } finally {
    button.disabled = false;
    button.textContent = 'Next day with games';
  }
}
function startRefresh() {
  clearInterval(refreshTimer);
  clearInterval(countdownTimer);
  const seconds = Math.max(30, Math.min(300, Number($('gameday-interval').value) || 30));
  nextRefreshAt = Date.now() + seconds * 1000;
  refreshTimer = setInterval(() => {
    nextRefreshAt = Date.now() + seconds * 1000;
    void refreshBoard();
  }, seconds * 1000);
  countdownTimer = setInterval(updateCountdownStatus, 1000);
}
function statCard(label, value, note = '') {
  return `<div class="live-stat"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b>${note ? `<small>${escapeHtml(note)}</small>` : ''}</div>`;
}
function progressionChart(rows, pregame) {
  const usable = (rows || []).filter(row => hasNumber(row.elapsedMinutes) && hasNumber(row.combinedScore)).sort((a, b) => Number(a.elapsedMinutes) - Number(b.elapsedMinutes));
  if (!usable.length) return '<div class="directory-empty">No persisted score snapshots are available for this game yet. Configure database persistence to record live score trajectories; no synthetic points are drawn.</div>';
  const target = hasNumber(pregame?.total) ? Number(pregame.total) : hasNumber(pregame?.homeScore) && hasNumber(pregame?.awayScore) ? Number(pregame.homeScore) + Number(pregame.awayScore) : null;
  if (target === null) return '<div class="directory-empty">Actual snapshots exist, but no immutable original total is available for the expected-progression line.</div>';
  const w = 800, h = 260, left = 52, right = 24, top = 22, bottom = 34;
  const maxY = Math.max(target, ...usable.map(row => Number(row.combinedScore)), 1) * 1.08;
  const x = minute => left + (Math.max(0, Math.min(40, Number(minute))) / 40) * (w - left - right);
  const y = points => h - bottom - (Math.max(0, Number(points)) / maxY) * (h - top - bottom);
  const actualPoints = [{ elapsedMinutes: 0, combinedScore: 0 }, ...usable].map(row => `${x(row.elapsedMinutes)},${y(row.combinedScore)}`).join(' ');
  const expectedPoints = [{ elapsedMinutes: 0, combinedScore: 0 }, ...usable.map(row => ({ elapsedMinutes: row.elapsedMinutes, combinedScore: target * Number(row.elapsedMinutes) / 40 }))].map(row => `${x(row.elapsedMinutes)},${y(row.combinedScore)}`).join(' ');
  const ticks = [0, 10, 20, 30, 40].map(minute => `<line x1="${x(minute)}" y1="${top}" x2="${x(minute)}" y2="${h-bottom}" stroke="#303431"/><text x="${x(minute)}" y="${h-11}" text-anchor="middle">${minute}m</text>`).join('');
  return `<svg class="progression-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Observed combined score and expected linear progression from the original pregame total"><text x="10" y="14">Combined points</text>${ticks}<polyline points="${expectedPoints}" fill="none" stroke="#c4ed66" stroke-width="2" stroke-dasharray="6 5"/><polyline points="${actualPoints}" fill="none" stroke="#8dc2f3" stroke-width="3"/>${usable.map(row => `<circle cx="${x(row.elapsedMinutes)}" cy="${y(row.combinedScore)}" r="3.5" fill="#8dc2f3"><title>${escapeHtml(row.elapsedMinutes)} regulation minutes, score ${escapeHtml(row.combinedScore)}</title></circle>`).join('')}</svg><div class="progression-key"><span class="actual-key">Observed combined score</span><span class="expected-key">Expected linear progression to pregame total</span></div><p class="fine">Expected line is a linear pacing reference, not a statistically adjusted in-game prediction. Each plotted observation is taken from a persisted provider snapshot.</p>`;
}
function jsonPayload(data, unavailable) {
  if (unavailable) return `<div class="directory-empty">${escapeHtml(unavailable)}</div>`;
  if (data === null || data === undefined) return '<div class="directory-empty">No provider record returned for this feed.</div>';
  return `<pre class="raw-data">${escapeHtml(JSON.stringify(data, null, 2))}</pre>`;
}
function renderBoxScore(data, unavailable) {
  if (unavailable) return `<div class="directory-empty">${escapeHtml(unavailable)}</div>`;
  if (!data) return '<div class="directory-empty">No box score returned for this game yet.</div>';
  if (Array.isArray(data) && data.length && Array.isArray(data[0]?.stats)) {
    return `<div class="boxscore-grid">${data.map(entry => {
      const rows = (entry.stats || []).map(stat => `<tr><td>${escapeHtml(stat.label)}</td><td>${escapeHtml(stat.value)}</td></tr>`).join('');
      return `<div class="boxscore-card"><h5><span>${escapeHtml(entry.team)}</span><span>${escapeHtml(entry.homeAway ? entry.homeAway.toUpperCase() : '')}</span></h5><table><tbody>${rows || '<tr><td colspan="2">No team stats posted yet.</td></tr>'}</tbody></table></div>`;
    }).join('')}</div>`;
  }
  return jsonPayload(data, unavailable);
}
function renderPlayByPlay(data, unavailable) {
  if (unavailable) return `<div class="directory-empty">${escapeHtml(unavailable)}</div>`;
  if (!data) return '<div class="directory-empty">No play-by-play returned for this game yet.</div>';
  if (Array.isArray(data) && data.length && ('text' in data[0] || 'clock' in data[0])) {
    return `<ul class="pbp-list">${data.map(play => {
      const clockLabel = [play.period, play.clock].filter(Boolean).join(' · ') || '—';
      const hasScore = hasNumber(play.awayScore) && hasNumber(play.homeScore);
      return `<li class="pbp-item${play.scoringPlay ? ' is-score' : ''}"><span class="pbp-clock">${escapeHtml(clockLabel)}</span><span>${escapeHtml(play.text || 'Play update')}</span>${hasScore ? `<span class="pbp-score">${escapeHtml(play.awayScore)}–${escapeHtml(play.homeScore)}</span>` : ''}</li>`;
    }).join('')}</ul>`;
  }
  return jsonPayload(data, unavailable);
}
function renderPeriodScores(periods, game) {
  if (!Array.isArray(periods) || !periods.length) return '';
  const headers = periods.map(p => `<th>P${escapeHtml(p.period)}</th>`).join('');
  const awayRow = periods.map(p => `<td>${escapeHtml(p.away ?? '—')}</td>`).join('');
  const homeRow = periods.map(p => `<td>${escapeHtml(p.home ?? '—')}</td>`).join('');
  return `<h4>Score by period</h4><div class="table-wrap"><table style="min-width:0"><thead><tr><th>Team</th>${headers}<th>Total</th></tr></thead><tbody><tr><td>${escapeHtml(game.awayTeam?.name || 'Away')}</td>${awayRow}<td><strong>${escapeHtml(scoreText(game.awayTeam))}</strong></td></tr><tr><td>${escapeHtml(game.homeTeam?.name || 'Home')}</td>${homeRow}<td><strong>${escapeHtml(scoreText(game.homeTeam))}</strong></td></tr></tbody></table></div>`;
}
function useInAnalysisButton(game) {
  return ['basketball', 'football'].includes(game?.sport) && game?.homeTeam?.name && game?.awayTeam?.name
    ? '<button id="use-game-analysis" class="button" type="button">Run this matchup in Pregame Analysis</button>'
    : '';
}
function dispatchGameSelection(game) {
  if (!game) return;
  window.dispatchEvent(new CustomEvent('rawnumbers:game-selection', { detail: { ...game, autoCalculate: true } }));
}
function renderSnapshotsTable(rows = []) {
  if (!Array.isArray(rows) || !rows.length) {
    return '<div class="directory-empty">No persisted checkpoints captured for this game yet. Snapshots save automatically as games progress and remain available after completion.</div>';
  }
  const body = rows.map(row => `<tr>
    <td>${escapeHtml(row.checkpointKey || '—')}</td>
    <td>${hasNumber(row.elapsedMinutes) ? `${Number(row.elapsedMinutes).toFixed(1)}m` : '—'}</td>
    <td>${escapeHtml(row.awayScore ?? '—')} – ${escapeHtml(row.homeScore ?? '—')}</td>
    <td><strong>${escapeHtml(row.combinedScore ?? '—')}</strong></td>
    <td>${row.capturedAt ? escapeHtml(new Date(row.capturedAt).toLocaleTimeString()) : '—'}</td>
  </tr>`).join('');
  return `<div class="table-wrap"><table style="min-width:0"><thead><tr><th>Checkpoint</th><th>Elapsed</th><th>Away – Home</th><th>Combined</th><th>Captured</th></tr></thead><tbody>${body}</tbody></table></div>`;
}
function renderGameSosBlock(game) {
  const awaySos = game.awayTeam?.sos;
  const homeSos = game.homeTeam?.sos;
  if (!awaySos && !homeSos) return '';
  const cmp = game.sosComparison;
  const banner = cmp
    ? `<div class="sos-banner is-${escapeHtml(cmp.severity)}"><strong>${escapeHtml(cmp.recordMismatchAlert ? 'Similar record · MAJOR SOS gap' : cmp.severity === 'major' ? 'MAJOR SOS gap' : cmp.severity === 'moderate' ? 'Moderate SOS gap' : 'Comparable schedule strength')}</strong> — ${escapeHtml(cmp.summary)}</div>`
    : '';
  const fmtRank = v => hasNumber(v) ? `#${v}` : '—';
  const row = (label, a, h) => `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(a)}</td><td>${escapeHtml(h)}</td></tr>`;
  return `<section class="sos-detail-box"><h4>Strength of Schedule context</h4>${banner}<div class="table-wrap"><table style="min-width:0"><thead><tr><th>Metric</th><th>${escapeHtml(game.awayTeam?.name || 'Away')}</th><th>${escapeHtml(game.homeTeam?.name || 'Home')}</th></tr></thead><tbody>${row('Record', awaySos?.record || game.awayTeam?.record || '—', homeSos?.record || game.homeTeam?.record || '—')}${row('SOS Played Rank (lower = tougher)', fmtRank(awaySos?.sosRank), fmtRank(homeSos?.sosRank))}${row('Strength of Record (SOR)', fmtRank(awaySos?.sorRank), fmtRank(homeSos?.sorRank))}${row(`${awaySos?.ratingSystem || homeSos?.ratingSystem || 'BPI'} Rank`, fmtRank(awaySos?.powerRank), fmtRank(homeSos?.powerRank))}${row('Non-Conf SOS Rank', fmtRank(awaySos?.sosNonConfRank), fmtRank(homeSos?.sosNonConfRank))}${row('vs Top-50 Record', awaySos?.top50Record || '—', homeSos?.top50Record || '—')}</tbody></table></div></section>`;
}
function detailSummary(game) {
  const pregame = game.pregamePrediction;
  const m = game.liveMetrics || game.intelligence || {};
  const unit = paceUnit(game.sport);
  const score = `${game.awayTeam?.name || 'Away'} ${scoreText(game.awayTeam)} · ${game.homeTeam?.name || 'Home'} ${scoreText(game.homeTeam)}`;
  const forecast = forecastLabel(pregame);
  const storeReady = Boolean(currentStatus?.persistence?.ready);
  const canLock = storeReady && game.status === 'upcoming' && savedMatchup?.calculationId && savedMatchup?.teams;
  const ppmVal = hasNumber(m.actualScoringPace) ? `${twoDecimals(m.actualScoringPace)} ${unit}` : 'Unavailable';
  const resolved = resolveGameLine(game);
  const displayLine = hasNumber(resolved.line) ? resolved.line : (hasNumber(m.sportsbookLine) ? Number(m.sportsbookLine) : null);
  const displaySource = hasNumber(resolved.line) ? resolved.source : (hasNumber(m.sportsbookLine) ? 'Sportsbook' : null);
  const ouVal = displayLine !== null
    ? `${oneDecimal(displayLine)} (${displaySource}${resolved.source === 'Sportsbook' && resolved.provider ? ` · ${resolved.provider}` : ''})`
    : 'Not posted';
  return `<div class="detail-title-row"><div><span class="eyebrow">${escapeHtml(game.league || 'LIVE GAME')} · ${escapeHtml(game.provider || 'ESPN Public Scoreboard')}</span><h3>${escapeHtml(game.awayTeam?.name || 'Away team unavailable')} at ${escapeHtml(game.homeTeam?.name || 'Home team unavailable')}</h3><p class="fine">${escapeHtml(game.statusText || game.status)} · ${escapeHtml(periodText(game))} · verified ${escapeHtml(new Date(game.retrievedAt).toLocaleString())}</p></div><div class="detail-actions">${useInAnalysisButton(game)}${canLock && !pregame ? '<button id="lock-forecast" class="button" type="button">Lock current 50/50 projection</button>' : ''}</div></div><div class="detail-sides">${escapeHtml(score)}</div><div class="feed-state">${escapeHtml(forecast)}${pregame ? ` · immutable original saved ${escapeHtml(new Date(pregame.lockedAt).toLocaleString())}` : game.status === 'upcoming' ? ' · No original forecast is locked yet. Run Pregame Analysis first to lock it before start.' : ' · Live stats are shown independently from pregame forecasts.'}</div>${renderGameSosBlock(game)}<div class="detail-stats-grid">${statCard('Game state', game.statusText || game.status)}${statCard('Period / clock', periodText(game))}${statCard('Combined scoring pace', ppmVal, hasNumber(m.elapsedRegulationMinutes) ? `${Number(m.elapsedRegulationMinutes).toFixed(1)} min elapsed` : '')}${statCard('Over / Under line', ouVal, displaySource === 'Custom' ? 'Synced across all tabs' : (game.odds?.details || ''))}</div>${renderPeriodScores(game.scoreByPeriod, game)}<h4>Team box score</h4>${renderBoxScore(game.boxScore, game.boxScoreUnavailable)}<h4>Latest play-by-play</h4>${renderPlayByPlay(game.playByPlay, game.playByPlayUnavailable)}`;
}
function renderIntelligence(payload) {
  const game = payload.game;
  const intel = payload.intelligence || {};
  const actual = intel.actual || {};
  const projected = intel.projectedFinal || {};
  const target = payload.pregamePrediction;
  const expected = intel.expectedScoreAtCurrentTime || {};
  const deviations = intel.deviation || {};
  const trend = intel.scoringTrend || {};
  const smart = intel.smartProjection || {};
  const unit = paceUnit(payload.sport || game.sport);
  const elapsed = intel.elapsedRegulationMinutes;
  const awayPace = hasNumber(actual.away) && hasNumber(elapsed) && Number(elapsed) > 0 ? Number(actual.away) / Number(elapsed) : null;
  const homePace = hasNumber(actual.home) && hasNumber(elapsed) && Number(elapsed) > 0 ? Number(actual.home) / Number(elapsed) : null;
  const resolved = resolveGameLine(game);
  const activeLineValue = hasNumber(resolved.line) ? resolved.line : (hasNumber(intel.sportsbookLine) ? Number(intel.sportsbookLine) : null);
  const activeLineSource = hasNumber(resolved.line) ? resolved.source : (hasNumber(intel.sportsbookLine) ? 'Sportsbook' : null);
  const activeLine = activeLineValue !== null ? activeLineValue : '';
  const lineSubtext = activeLineSource === 'Custom'
    ? 'Custom (synced across tabs)'
    : activeLineSource === 'Sportsbook'
      ? `Sportsbook${resolved.provider && resolved.provider !== 'Sportsbook' ? ` · ${resolved.provider}` : ''}`
      : 'Enter a line below to calculate';
  const diffFromLine = hasNumber(intel.projectionDiffFromLine) ? `${Number(intel.projectionDiffFromLine) >= 0 ? '+' : ''}${oneDecimal(intel.projectionDiffFromLine)}` : 'Unavailable';
  const rows = [
    statCard('Current score', `${actual.away ?? '—'} away · ${actual.home ?? '—'} home`, `Combined: ${actual.combined ?? '—'}`),
    statCard('Period / clock', periodText(game), hasNumber(elapsed) ? `${Number(elapsed).toFixed(1)}m elapsed · ${oneDecimal(intel.remainingRegulationMinutes)}m left` : ''),
    statCard('Actual combined scoring pace', `${twoDecimals(intel.actualScoringPace)} ${unit}`, 'Observed total ÷ elapsed regulation minutes'),
    statCard(`${game.awayTeam?.abbreviation || 'Away'} / ${game.homeTeam?.abbreviation || 'Home'} pace`, `${twoDecimals(awayPace)} / ${twoDecimals(homePace)} ${unit}`, 'Team score ÷ elapsed regulation minutes'),
    statCard('Selected Over / Under line', activeLineValue !== null ? oneDecimal(activeLineValue) : 'Not set', lineSubtext),
    statCard('Points needed to reach O/U', oneDecimal(intel.pointsRemainingToLine), 'Selected line − current combined score'),
    statCard('Required PPM for remaining time', hasNumber(intel.requiredRemainingPaceForLine) ? `${twoDecimals(intel.requiredRemainingPaceForLine)} ${unit}` : 'Unavailable', 'Points needed ÷ remaining regulation min'),
    statCard('Simple pace projection (total)', oneDecimal(projected.total), intel.projectionType === 'completed_actual_score' ? 'Actual final score' : 'Simple pace extrapolation (not adjusted)'),
    statCard('Projection vs. O/U line', diffFromLine, 'Simple projected total − selected line'),
    statCard('Simple away / home extrapolation', `${oneDecimal(projected.away)} – ${oneDecimal(projected.home)}`, 'Not a statistically adjusted projection'),
    statCard('Statistically adjusted projection', 'Not applied', 'Simple pace only; no adjustment claimed'),
    statCard('Original pregame total', target ? oneDecimal(target.total ?? (Number(target.homeScore) + Number(target.awayScore))) : 'None locked', target ? 'Immutable pregame forecast' : 'Lock before start'),
    statCard('Required PPM to pregame total', hasNumber(intel.requiredRemainingPace) ? `${twoDecimals(intel.requiredRemainingPace)} ${unit}` : 'Unavailable', 'Original pregame target'),
    statCard('Expected home / away score now', `${oneDecimal(expected.home)} / ${oneDecimal(expected.away)}`, 'Linear progress vs. locked forecast'),
    statCard('Home / away offensive deviation', `${oneDecimal(deviations.homeOffensePoints)} / ${oneDecimal(deviations.awayOffensePoints)}`, 'Actual − expected points'),
    statCard('Scoring acceleration', trend.direction || 'Insufficient snapshots', trend.rateChange === null || trend.rateChange === undefined ? trend.message || 'Needs at least 3 snapshots' : `${oneDecimal(trend.rateChange)} ${unit} rate change`),
    statCard(`${game.awayTeam?.abbreviation || 'Away'} rolling 5m PPM`, hasNumber(intel.teamPpm?.rolling?.[5]?.away) ? twoDecimals(intel.teamPpm.rolling[5].away) : 'Unavailable', `Observed ${oneDecimal(intel.teamPpm?.rolling?.[5]?.observedMinutes)} game minutes`),
    statCard(`${game.homeTeam?.abbreviation || 'Home'} rolling 5m PPM`, hasNumber(intel.teamPpm?.rolling?.[5]?.home) ? twoDecimals(intel.teamPpm.rolling[5].home) : 'Unavailable', `Observed ${oneDecimal(intel.teamPpm?.rolling?.[5]?.observedMinutes)} game minutes`),
    statCard('Combined rolling 5m PPM', hasNumber(intel.teamPpm?.rolling?.[5]?.combined) ? twoDecimals(intel.teamPpm.rolling[5].combined) : 'Unavailable', 'Both teams combined · observed snapshots'),
    statCard('PPM differential (away − home)', hasNumber(intel.teamPpm?.differential?.recentHomeMinusAway) ? twoDecimals(-intel.teamPpm.differential.recentHomeMinusAway) : 'Unavailable', 'Positive favors away scoring rate'),
    statCard('Comeback closure rate', hasNumber(intel.teamPpm?.deficitClosure?.pointsPerMinute) ? `${twoDecimals(intel.teamPpm.deficitClosure.pointsPerMinute)} pts/min` : 'Unavailable', intel.teamPpm?.deficitClosure?.status || 'Insufficient observations'),
    statCard('Estimated minutes to tie', hasNumber(intel.teamPpm?.deficitClosure?.estimatedMinutesToTie) ? oneDecimal(intel.teamPpm.deficitClosure.estimatedMinutesToTie) : 'Unavailable', 'Extrapolates only the latest observed deficit-closure rate'),
    statCard('Persisted snapshots', String(payload.progression?.length || 0), `Backend: ${(payload.persistenceBackend || currentStatus?.persistence?.backend || 'sqlite').toUpperCase()}`),
    statCard('Last verified timestamp', payload.retrievedAt ? new Date(payload.retrievedAt).toLocaleTimeString() : 'Unavailable', payload.retrievedAt ? new Date(payload.retrievedAt).toLocaleDateString() : '')
  ];
  const notes = (intel.notes || []).map(note => `<li>${escapeHtml(note)}</li>`).join('');
  const smartSignalsHtml = (smart.signals || []).map(signal => `<div class="mode-chip">${escapeHtml(signal.label)} · ${escapeHtml(signal.detail)}</div>`).join('');
  const smartProjectionHtml = `<section class="sos-detail-box smart-live-panel"><h4>Smart Live Projection · blended pregame + observed pace</h4><div class="detail-stats-grid">${statCard('Raw live pace total', oneDecimal(smart.rawPaceTotal), 'Unblended linear pace')}${statCard('Original pregame total', oneDecimal(smart.pregameTotal), 'Reference forecast; not overwritten')}${statCard('Live / pregame weighting', smart.liveWeight !== null && smart.liveWeight !== undefined ? `${oneDecimal(Number(smart.liveWeight) * 100)}% / ${oneDecimal(Number(smart.pregameWeight) * 100)}%` : 'Unavailable', 'Live weight increases with elapsed game time')}${statCard('Blended projection', oneDecimal(smart.blendedTotal), 'Before late-game margin adjustment')}${statCard('Margin adjustment', smart.marginAdjustment === null || smart.marginAdjustment === undefined ? '—' : (Number(smart.marginAdjustment) > 0 ? '+' : '') + oneDecimal(smart.marginAdjustment), smart.marginSignal || 'No margin adjustment')}${statCard('Adjusted projected total', oneDecimal(smart.adjustedTotal), 'Transparent heuristic; not calibrated')}</div><p class="fine">${escapeHtml(smart.method || 'Smart projection unavailable.')}</p><div class="controls">${smartSignalsHtml || '<span class="fine">No pattern flags currently supported by the available snapshots.</span>'}</div><p class="fine">Line movement: ${smart.lineMovement?.direction === 'unavailable' ? 'Unavailable — insufficient stored line observations' : `${oneDecimal(smart.lineMovement?.previous)} → ${oneDecimal(smart.lineMovement?.current)} (${smart.lineMovement?.change > 0 ? '+' : ''}${oneDecimal(smart.lineMovement?.change)})`}</p><ul class="live-note-list">${(smart.limitations || []).map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul></section>`;

  const sourceName = payload.provider || game.provider || 'ESPN Public Scoreboard';
  $('live-intelligence-content').innerHTML = `<div class="detail-title-row"><div><span class="eyebrow">LIVE INTELLIGENCE · ${escapeHtml(payload.sport || game.sport)}</span><h3>${escapeHtml(game.awayTeam?.name || 'Away')} at ${escapeHtml(game.homeTeam?.name || 'Home')}</h3><p class="fine">${escapeHtml(game.statusText || game.status)} · ${escapeHtml(periodText(game))} · verified ${escapeHtml(new Date(payload.retrievedAt).toLocaleString())}</p></div></div>
  <form id="live-line-form" class="controls" style="grid-template-columns:minmax(180px,240px) auto auto;margin:10px 0">
    <label><span>Over / Under line${activeLineSource ? ` (${escapeHtml(activeLineSource)})` : ''}</span><input id="live-ou-input" type="number" step="0.5" min="0.5" max="500" placeholder="e.g. 145.5" value="${escapeHtml(activeLine)}"></label>
    <button class="button" type="submit">Apply O/U line</button>
    <button id="live-ou-clear" class="button secondary" type="button">${activeLineSource === 'Custom' ? 'Reset to Sportsbook' : 'Clear'}</button>
  </form>
  <div class="formula-note">Simple regulation pace = (current combined score ÷ elapsed regulation minutes) × regulation minutes. Required PPM = (Over/Under line − current score) ÷ remaining minutes. Neither formula is statistically adjusted. Acceleration requires at least 3 persisted snapshots (2 spaced intervals ≥ 2.0 game minutes).</div>
  ${smartProjectionHtml}
  <div class="controls"><button id="live-ai-interpret" class="button" type="button">Run 2027 AI Game Interpretation</button><span class="fine">Uses the observed score, clock, PPM and snapshot evidence shown below.</span></div>
  <div class="detail-stats-grid">${rows.join('')}</div><section class="sos-detail-box"><h4>Live Comeback Radar · observed scoring rates</h4><p class="fine">${escapeHtml(intel.teamPpm?.deficitClosure?.status || 'Insufficient observed snapshots')} · trailing side: ${escapeHtml(intel.teamPpm?.deficitClosure?.trailingTeam || 'not established')} · deficit: ${escapeHtml(intel.teamPpm?.deficitClosure?.deficit ?? '—')} points. This is a rate-based scenario, not a win probability.</p><div class="table-wrap"><table style="min-width:0"><thead><tr><th>Rate window</th><th>${escapeHtml(game.awayTeam?.name || 'Away')}</th><th>${escapeHtml(game.homeTeam?.name || 'Home')}</th><th>Combined</th><th>Observed minutes</th></tr></thead><tbody>${[2,3,5].map(w => { const r = intel.teamPpm?.rolling?.[w] || {}; return '<tr><td>' + w + 'm</td><td>' + (hasNumber(r.away) ? twoDecimals(r.away) : '—') + '</td><td>' + (hasNumber(r.home) ? twoDecimals(r.home) : '—') + '</td><td>' + (hasNumber(r.combined) ? twoDecimals(r.combined) : '—') + '</td><td>' + (hasNumber(r.observedMinutes) ? oneDecimal(r.observedMinutes) : '—') + '</td></tr>'; }).join('')}</tbody></table></div><p class="fine">Scoreless intervals: away ${escapeHtml(intel.teamPpm?.scoringDrought?.awayObservedScorelessMinutes ?? '—')}m · home ${escapeHtml(intel.teamPpm?.scoringDrought?.homeObservedScorelessMinutes ?? '—')}m. ${escapeHtml(intel.teamPpm?.scoringDrought?.note || '')}</p></section>${renderPeriodScores(game.scoreByPeriod, game)}<h4>Progression: observed versus expected</h4>${progressionChart(payload.progression, target)}<h4>Persisted snapshots (available after game completion)</h4>${renderSnapshotsTable(payload.progression)}<ul class="live-note-list">${notes}</ul><p class="fine">Game ${escapeHtml(game.id)} · source ${escapeHtml(sourceName)} · actual score ${escapeHtml(actual.away ?? 'unavailable')} away / ${escapeHtml(actual.home ?? 'unavailable')} home. No causal explanation is inferred from the trend.</p>`;
  $('live-intelligence-empty').hidden = true;
  $('live-line-form')?.addEventListener('submit', event => {
    event.preventDefault();
    const val = $('live-ou-input').value.trim();
    const store = lineStore();
    if (store) store.setCustomLine(game, val || null);
    else void openGame(game.id, { userInitiated: false, silent: true });
  });
  $('live-ai-interpret')?.addEventListener('click', () => {
    const ppm = intel.teamPpm || {};
    const rolling = ppm.rolling || {};
    const closure = ppm.deficitClosure || {};
    const awayName = game.awayTeam?.name || 'Away team';
    const homeName = game.homeTeam?.name || 'Home team';
    const prompt = [
      'Act as the Stat Matrix 2027 live basketball analyst. Produce a detailed, evidence-grounded interpretation, not a betting guarantee and not private chain-of-thought.',
      'Explain the observable game state, both teams\' scoring rates, combined PPM, recent rolling PPM, PPM differential, scoring drought evidence, deficit-closure rate, estimated tie time if available, remaining game time, and the live total projection versus the selected line.',
      'Separate VERIFIED OBSERVATIONS, CALCULATED MEASUREMENTS, CONDITIONAL SCENARIOS, and UNKNOWN / MISSING DATA. Show the formulas and arithmetic behind important derived values. Identify evidence supporting and contradicting a comeback. Explain what would need to continue or change for the trailing team to catch up.',
      'Do not invent possessions, play-by-play events, injuries, foul context, player availability, odds, or probabilities. Do not call a rate extrapolation a calibrated win probability. If snapshots are too sparse for a rolling window, say so.',
      'Game: ' + awayName + ' ' + String(actual.away ?? 'unavailable') + ' at ' + homeName + ' ' + String(actual.home ?? 'unavailable') + '.',
      'State: ' + String(game.statusText || game.status) + '; period/clock: ' + periodText(game) + '; elapsed regulation minutes: ' + String(elapsed ?? 'unavailable') + '; remaining regulation minutes: ' + String(intel.remainingRegulationMinutes ?? 'unavailable') + '.',
      'Full-game PPM: away ' + String(ppm.fullGame?.away ?? 'unavailable') + ', home ' + String(ppm.fullGame?.home ?? 'unavailable') + ', combined ' + String(ppm.fullGame?.combined ?? 'unavailable') + '.',
      'Rolling 2-minute PPM: ' + JSON.stringify(rolling[2] || null) + '. Rolling 3-minute PPM: ' + JSON.stringify(rolling[3] || null) + '. Rolling 5-minute PPM: ' + JSON.stringify(rolling[5] || null) + '.',
      'PPM differential: ' + JSON.stringify(ppm.differential || null) + '. Deficit closure: ' + JSON.stringify(closure) + '. Scoring drought: ' + JSON.stringify(ppm.scoringDrought || null) + '.',
      'Simple pace projected final: ' + JSON.stringify(projected) + '. Selected total line: ' + String(activeLineValue ?? 'not set') + '. Observed snapshots: ' + String(payload.progression?.length || 0) + '.',
      'Smart blended projection and late-game adjustment: ' + JSON.stringify(intel.smartProjection || null) + '. Explain the transparent weighting, margin heuristic, line movement evidence, and pattern flags; do not present heuristic adjustments as calibrated probabilities.',
      'Finish with a plain-language read, the strongest supporting evidence, the strongest counter-signal, and the key data limitation.'
    ].join('\n');
    const leagueId = game.sport === 'basketball' ? 'ncaa_m' : game.sport === 'wcb' ? 'ncaa_w' : game.sport;
    window.dispatchEvent(new CustomEvent('rawnumbers:open-chat', {
      detail: {
        leagueId,
        gameId: game.rawId || game.id || null,
        sport: game.sport || null,
        teams: { A: awayName, B: homeName },
        overUnder: { combined: actual.combined, currentPPM: intel.actualScoringPace, projectedFinal: projected.total, line: activeLineValue },
        prompt,
        autoSend: true
      }
    }));
  });
  $('live-ou-clear')?.addEventListener('click', () => {
    const store = lineStore();
    if (store) store.setCustomLine(game, null);
    else void openGame(game.id, { userInitiated: false, silent: true });
  });
}
async function openGame(id, { userInitiated = false, silent = false } = {}) {
  const game = Object.values(currentBoard?.groups || {}).flat().find(item => String(item.id) === String(id));
  if (!game) return;
  selectedGame = game;
  renderSelectedCard();
  if (userInitiated) dispatchGameSelection(game);
  $('gameday-detail').hidden = false;
  if (!silent) {
    $('gameday-detail').innerHTML = '<div class="feed-state">Loading live game detail, box score and play-by-play…</div>';
    $('live-intelligence-empty').hidden = false;
    $('live-intelligence-content').innerHTML = '<div class="feed-state">Loading live scoring pace and game intelligence…</div>';
  }
  try {
    const customLine = lineStore()?.getCustomLine(game) ?? null;
    const lineQuery = hasNumber(customLine) ? `&totalLine=${encodeURIComponent(customLine)}` : '';
    const detail = await requestJson(`/api/live-board/detail?sport=${encodeURIComponent(game.sport)}&gameId=${encodeURIComponent(game.id)}${lineQuery}`);
    if (!detail.available) {
      $('gameday-detail').innerHTML = `<div class="feed-state warning">${escapeHtml(detail.unavailableReason || 'Verified provider detail is unavailable.')}</div>${useInAnalysisButton(game)}<p class="fine">This schedule record can still be loaded into Pregame Analysis.</p>`;
      $('use-game-analysis')?.addEventListener('click', () => dispatchGameSelection(game));
      $('live-intelligence-content').innerHTML = `<div class="directory-empty">${escapeHtml(detail.unavailableReason || 'Live detail is unavailable. No simulated information is displayed.')}</div>`;
      $('live-intelligence-empty').hidden = true;
      return;
    }
    const mergedPeriods = Array.isArray(detail.game?.scoreByPeriod) && detail.game.scoreByPeriod.length
      ? detail.game.scoreByPeriod
      : (Array.isArray(game.scoreByPeriod) && game.scoreByPeriod.length ? game.scoreByPeriod : null);
    const mergedGame = {
      ...game,
      ...detail.game,
      ...detail,
      scoreByPeriod: mergedPeriods,
      odds: detail.game?.odds || game.odds || null,
      liveMetrics: detail.game?.liveMetrics || game.liveMetrics
    };
    const mergedDetail = {
      ...detail,
      game: {
        ...game,
        ...detail.game,
        scoreByPeriod: mergedPeriods,
        odds: detail.game?.odds || game.odds || null
      }
    };
    $('gameday-detail').innerHTML = detailSummary(mergedGame);
    renderIntelligence(mergedDetail);
    $('use-game-analysis')?.addEventListener('click', () => dispatchGameSelection(mergedGame));
    $('lock-forecast')?.addEventListener('click', lockForecast);
  } catch (error) {
    if (!silent) {
      $('gameday-detail').innerHTML = `<div class="feed-state warning">Game detail is unavailable: ${escapeHtml(error.message)}</div>`;
      $('live-intelligence-content').innerHTML = `<div class="directory-empty">Could not load live intelligence: ${escapeHtml(error.message)}</div>`;
    }
  }
  $('live-intelligence-empty').hidden = true;
}
async function lockForecast() {
  const button = $('lock-forecast');
  if (!button || !selectedGame || !savedMatchup?.calculationId) return;
  button.disabled = true;
  try {
    const result = await requestJson('/api/gameday/forecast', { method: 'POST', body: JSON.stringify({ gameId: selectedGame.id, calculationId: savedMatchup.calculationId }) });
    lastStatusSummary = `Original 50/50 forecast saved immutably for this upcoming game. Total ${oneDecimal(result.prediction?.total)}; margin ${oneDecimal(result.prediction?.margin)}.`;
    setStatus(lastStatusSummary, '');
    await refreshBoard();
    if (selectedGame) await openGame(selectedGame.id, { userInitiated: false });
  } catch (error) {
    button.disabled = false;
    setStatus(`Forecast was not locked: ${error.message}`, 'warning');
  }
}

function normalizeTeamName(value) { return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
async function autoLockEligibleForecasts(result = savedMatchup) {
  if (!currentStatus?.persistence?.ready || !result?.calculationId || !result?.teams?.A?.name || !result?.teams?.B?.name) return;
  const matchupNames = new Set([normalizeTeamName(result.teams.A.name), normalizeTeamName(result.teams.B.name)]);
  if (matchupNames.has('')) return;
  const candidates = (currentBoard.groups?.upcoming || []).filter(game => {
    if (game.pregamePrediction || autoLocking.has(String(game.id))) return false;
    return game.status === 'upcoming' && new Set([normalizeTeamName(game.homeTeam?.name), normalizeTeamName(game.awayTeam?.name)]).size === 2 &&
      [normalizeTeamName(game.homeTeam?.name), normalizeTeamName(game.awayTeam?.name)].every(name => matchupNames.has(name));
  });
  for (const game of candidates) {
    autoLocking.add(String(game.id));
    try {
      const saved = await requestJson('/api/gameday/forecast', { method: 'POST', body: JSON.stringify({ gameId: game.id, calculationId: result.calculationId }) });
      lastStatusSummary = `Original 50/50 forecast was automatically locked before start for ${game.awayTeam?.name || 'away team'} at ${game.homeTeam?.name || 'home team'}. Projected total ${oneDecimal(saved.prediction?.total)}; margin ${oneDecimal(saved.prediction?.margin)}.`;
      setStatus(lastStatusSummary, '');
      await refreshBoard();
    } catch (error) {
      autoLocking.delete(String(game.id));
      if (!/already locked/i.test(error.message)) setStatus(`The matching pregame forecast could not be locked: ${error.message}`, 'warning');
    }
  }
}

function historyBreakdown(title, groups = {}) {
  const entries = Object.entries(groups);
  if (!entries.length) return `<div class="item"><b>${escapeHtml(title)}:</b> No settled records.</div>`;
  return `<div class="item"><b>${escapeHtml(title)}</b><div class="history-cohort-list">${entries.map(([name, group]) => `<div class="history-cohort"><span>${escapeHtml(name)}</span><span>n=${escapeHtml(group.sampleSize)} · score MAE ${escapeHtml(oneDecimal(group.scoreMAE))} · margin MAE ${escapeHtml(oneDecimal(group.marginMAE))}</span></div>`).join('')}</div></div>`;
}
function historyGameTable(rows = []) {
  if (!rows.length) return '';
  const winner = (home, away, homeName, awayName) => Number(home) === Number(away) ? 'Tie' : Number(home) > Number(away) ? homeName : awayName;
  const lines = rows.map(row => {
    const p = row.prediction || {}, a = row.actual || {};
    const homeName = p.homeTeam?.name || 'Home', awayName = p.awayTeam?.name || 'Away';
    if (![p.homeScore, p.awayScore, a.homeScore, a.awayScore].every(hasNumber)) return '';
    const predictedMargin = Number(p.homeScore) - Number(p.awayScore), actualMargin = Number(a.homeScore) - Number(a.awayScore);
    const predictedTotal = Number(p.homeScore) + Number(p.awayScore), actualTotal = Number(a.homeScore) + Number(a.awayScore);
    const scoreError = (Math.abs(Number(p.homeScore) - Number(a.homeScore)) + Math.abs(Number(p.awayScore) - Number(a.awayScore))) / 2;
    return `<tr><td>${escapeHtml(homeName)} vs ${escapeHtml(awayName)}<small>${escapeHtml(row.sport)} · ${escapeHtml(row.league || 'League unavailable')} · ${escapeHtml(new Date(p.lockedAt || a.verifiedAt).toLocaleDateString())}</small></td><td>${escapeHtml(oneDecimal(p.homeScore))} – ${escapeHtml(oneDecimal(p.awayScore))}</td><td>${escapeHtml(oneDecimal(a.homeScore))} – ${escapeHtml(oneDecimal(a.awayScore))}</td><td>${escapeHtml(winner(p.homeScore, p.awayScore, homeName, awayName))} / ${escapeHtml(winner(a.homeScore, a.awayScore, homeName, awayName))}</td><td>${escapeHtml(oneDecimal(scoreError))}</td><td>${escapeHtml(oneDecimal(predictedMargin - actualMargin))}</td><td>${escapeHtml(oneDecimal(predictedTotal - actualTotal))}</td></tr>`;
  }).filter(Boolean).join('');
  return `<table><thead><tr><th>Matchup</th><th>Projected score</th><th>Verified final</th><th>Predicted / actual winner</th><th>Mean absolute score error</th><th>Margin error</th><th>Total error</th></tr></thead><tbody>${lines || '<tr><td colspan="7">No score rows are available.</td></tr>'}</tbody></table>`;
}

async function loadHistory() {
  const limit = $('history-limit').value;
  const sport = $('history-sport').value;
  $('history-status').textContent = 'Loading forecasts settled against provider-verified finals…';
  try {
    const params = new URLSearchParams({ limit });
    if (sport) params.set('sport', sport);
    const response = await requestJson(`/api/gameday/history?${params}`);
    const report = response.report || {};
    $('history-status').textContent = response.available ? `Requested latest ${report.requestedLimit} eligible settled games. ${report.settledGames} verified forecasts in this sample; unmatched or unsettled forecasts are not counted.` : response.unavailableReason || 'Historical validation is unavailable.';
    if (!report.settledGames) {
      $('history-results').innerHTML = '<div class="directory-empty">No prospectively locked and provider-settled forecasts are available. This is an empty sample, not a zero-accuracy result.</div>';
      $('history-breakdowns').innerHTML = '';
      $('history-games').hidden = true;
      return;
    }
    const percent = hasNumber(report.winnerAccuracy) ? `${(100 * Number(report.winnerAccuracy)).toFixed(1)}%` : 'Unavailable';
    const metrics = [
      ['Settled sample size', report.settledGames, `of ${report.requestedLimit} requested`],
      ['Winner accuracy', percent, `${report.correctWinners} / ${report.winnerCalls} decisive calls`],
      ['Mean absolute score error', oneDecimal(report.meanAbsoluteScoreError), 'points per team score'],
      ['Margin MAE', oneDecimal(report.marginMAE), 'points'],
      ['Total MAE', oneDecimal(report.totalMAE), 'points'],
      ['Directional margin bias', oneDecimal(report.marginDirectionalBias), 'positive means home-margin overprojection'],
      ['Model version', response.modelVersion || 'opposing-stat-50-50-v1', 'baseline forecasts only'],
      ['Verification basis', 'Provider finals', 'No unverified outcomes']
    ];
    $('history-results').innerHTML = metrics.map(([label, value, note]) => `<div class="history-metric"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b><small>${escapeHtml(note)}</small></div>`).join('') + `<p class="fine">${escapeHtml(report.note || 'Descriptive validation of original locked forecasts; no guaranteed-outcome claim.')}</p>`;
    $('history-breakdowns').innerHTML = historyBreakdown('By formula / model version', report.byModelVersion) + historyBreakdown('By statistical window', report.byWindow) + historyBreakdown('By sport', report.bySport) + historyBreakdown('By conference', report.byConference) + historyBreakdown('By matchup category', report.byMatchupCategory);
    $('history-games').innerHTML = historyGameTable(response.rows || []);
    $('history-games').hidden = !(response.rows || []).length;
  } catch (error) {
    $('history-status').textContent = `Historical report unavailable: ${error.message}`;
    $('history-results').innerHTML = '<div class="directory-empty">No metrics are shown until persistence and verified settlement records are available.</div>';
    $('history-breakdowns').innerHTML = '';
    $('history-games').hidden = true;
  }
}
async function evaluateExperiment(id, button) {
  button.disabled = true;
  try {
    const res = await requestJson('/api/gameday/experiments/evaluate', { method: 'POST', body: JSON.stringify({ id }) });
    $('experiment-status').className = 'feed-state warning';
    $('experiment-status').textContent = `Experiment #${id} evaluated in isolation (sample ${res.evaluation?.sampleSize ?? 0}). Status: ${res.status}. Production matrix remains untouched.`;
    await loadExperiments();
  } catch (error) {
    $('experiment-status').className = 'feed-state error';
    $('experiment-status').textContent = `Evaluation failed: ${error.message}`;
    button.disabled = false;
  }
}
async function loadExperiments() {
  try {
    const data = await requestJson('/api/gameday/experiments');
    $('experiment-list').innerHTML = data.experiments?.length ? data.experiments.map(item => {
      const features = Object.entries(item.candidate?.features || {}).map(([k, v]) => `${k} (${v.weight})`).join(', ') || 'No features';
      const evalInfo = item.evaluation
        ? `<br><span class="muted">Last test: sample ${escapeHtml(item.evaluation.sampleSize)} · baseline score MAE ${escapeHtml(oneDecimal(item.evaluation.baselineMetrics?.scoreMAE))} · ${escapeHtml(item.evaluation.note || '')}</span>`
        : '';
      return `<div class="experiment-item"><div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap"><div><b>${escapeHtml(item.name)}</b> · ${escapeHtml(item.status)}<br><span class="muted">Baseline: ${escapeHtml(item.baselineVersion)} · saved ${escapeHtml(new Date(item.createdAt).toLocaleString())} · storage ${(data.backend || 'sqlite').toUpperCase()}</span><br><span class="muted">Inputs: ${escapeHtml(features)}</span>${evalInfo}<br><span class="muted">Isolated draft — never auto-promoted.</span></div><button type="button" class="button secondary small eval-exp-btn" data-exp-id="${escapeHtml(item.id)}">Test vs. history</button></div></div>`;
    }).join('') : `<p>No candidate drafts have been saved yet (durable ${(data.backend || 'sqlite').toUpperCase()} storage ready).</p>`;
    document.querySelectorAll('.eval-exp-btn').forEach(btn => btn.addEventListener('click', () => void evaluateExperiment(Number(btn.dataset.expId), btn)));
  } catch (error) {
    $('experiment-list').innerHTML = `<div class="directory-error">Experiments cannot be read: ${escapeHtml(error.message)}. Durable database storage is required.</div>`;
  }
}
async function saveExperiment(event) {
  event.preventDefault();
  const button = $('experiment-save');
  button.disabled = true;
  const name = $('experiment-name').value.trim();
  const features = {};
  for (const checkbox of document.querySelectorAll('[data-feature]')) {
    if (!checkbox.checked) continue;
    const key = checkbox.dataset.feature;
    const weightInput = document.querySelector(`[data-weight="${CSS.escape(key)}"]`);
    const reasonInput = document.querySelector(`[data-rationale="${CSS.escape(key)}"]`);
    const weight = Number(weightInput?.value);
    const justification = reasonInput?.value.trim() || '';
    if (!Number.isFinite(weight) || weight === 0 || justification.length < 8) {
      $('experiment-status').className = 'feed-state warning';
      $('experiment-status').textContent = `For ${key}, enter a non-zero finite draft weight and a clear justification of at least eight characters.`;
      button.disabled = false;
      return;
    }
    features[key] = { enabled: true, weight, justification };
  }
  if (!Object.keys(features).length) {
    $('experiment-status').className = 'feed-state warning';
    $('experiment-status').textContent = 'Select at least one feature. The baseline is unchanged.';
    button.disabled = false;
    return;
  }
  try {
    const result = await requestJson('/api/gameday/experiments', { method: 'POST', body: JSON.stringify({ name, baselineVersion: 'opposing-stat-50-50-v1', candidate: { features, status: 'draft', purpose: 'separate experimental formula; no score output until historical standardization and out-of-sample evaluation are implemented' } }) });
    $('experiment-status').className = 'feed-state warning';
    $('experiment-status').textContent = `Draft ${result.id} saved separately. It has not been normalized against a verified historical reference, evaluated, or promoted.`;
    $('experiment-form').reset();
    await loadExperiments();
  } catch (error) {
    $('experiment-status').className = 'feed-state error';
    $('experiment-status').textContent = `Draft was not saved: ${error.message}`;
  } finally {
    button.disabled = false;
  }
}

for (const tab of document.querySelectorAll('.board-tab')) tab.addEventListener('click', () => {
  selectBoardCategory(tab.dataset.board);
  renderBoard();
});
for (const chip of document.querySelectorAll('.sport-chip')) chip.addEventListener('click', () => {
  const sport = chip.dataset.sport;
  if ($('gameday-sport').value === sport && boardMode === 'date') return;
  switchToSport(sport, { mode: 'date', isUser: true });
});
$('gameday-refresh').addEventListener('click', () => {
  const seconds = Math.max(30, Math.min(300, Number($('gameday-interval').value) || 30));
  nextRefreshAt = Date.now() + seconds * 1000;
  void refreshCounts();
  void refreshBoard();
});
$('gameday-next-games').addEventListener('click', findNextGameDate);
$('gameday-featured')?.addEventListener('click', () => {
  boardMode = boardMode === 'featured' ? 'date' : 'featured';
  userPickedSport = true;
  autoSwitchNote = '';
  selectedGame = null;
  hasAutoSelected = false;
  $('gameday-detail').hidden = true;
  syncFeaturedButton();
  void refreshBoard({ autoSelect: true });
});
$('gameday-sport').addEventListener('change', () => {
  switchToSport($('gameday-sport').value, { mode: 'date', isUser: true });
});
$('gameday-date').addEventListener('change', () => {
  boardMode = 'date';
  autoSwitchNote = '';
  syncFeaturedButton();
  selectedGame = null;
  hasAutoSelected = false;
  $('gameday-detail').hidden = true;
  void refreshCounts();
  void refreshBoard({ autoSelect: true });
});
$('gameday-interval').addEventListener('change', startRefresh);
$('history-refresh').addEventListener('click', loadHistory);
$('history-limit').addEventListener('change', loadHistory);
$('history-sport').addEventListener('change', loadHistory);
$('experiment-form').addEventListener('submit', saveExperiment);
window.addEventListener('rawnumbers:gameday-select', event => {
  const d = event.detail || {};
  switchToSport(d.sport || $('gameday-sport').value, { date: d.date || null, mode: d.mode || 'date', isUser: true });
  if (d.date) void refreshCounts();
});
window.addEventListener('rawnumbers:page-shown', event => {
  if (event.detail?.page === 'gameday') {
    void refreshCounts();
    void refreshBoard();
  }
});
window.addEventListener('rawnumbers:matchup', event => { savedMatchup = event.detail; void autoLockEligibleForecasts(event.detail); });
window.addEventListener('rawnumbers:ou-line-changed', event => {
  if (!selectedGame) return;
  const activeKey = lineStore()?.canonicalKey(selectedGame);
  if (activeKey && event.detail?.key === activeKey) {
    void openGame(selectedGame.id, { userInitiated: false, silent: true });
  }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) { void refreshCounts(); void refreshBoard(); } });

(async function initializeGameDay() {
  const today = localDate();
  $('gameday-date').value = today;
  syncSportChips($('gameday-sport').value);
  let counts = null;
  try {
    const [status, fetchedCounts] = await Promise.all([
      requestJson('/api/gameday/status'),
      refreshCounts()
    ]);
    renderProviderStatus(status);
    counts = fetchedCounts;
  } catch (error) {
    setStatus(`Game Day status could not be loaded: ${error.message}`, 'warning');
  }
  // If default sport (NCAA Hoops) has 0 games today and another sport is live/playing today, switch right to it.
  const defaultSport = $('gameday-sport').value;
  if (!userPickedSport && counts?.available && (counts.sports?.[defaultSport]?.total || 0) === 0 && counts.activeSports?.length) {
    const best = counts.activeSports[0];
    const bestInfo = counts.sports[best];
    $('gameday-sport').value = best;
    syncSportChips(best);
    autoSwitchNote = `No ${SPORT_LABELS[defaultSport] || defaultSport} games on ${today} — switched automatically to ${SPORT_LABELS[best] || best} (${bestInfo.live > 0 ? `${bestInfo.live} LIVE · ` : ''}${bestInfo.total} today).`;
  }
  await Promise.all([refreshBoard({ autoSelect: true }), loadHistory(), loadExperiments()]);
  startRefresh();
})();
