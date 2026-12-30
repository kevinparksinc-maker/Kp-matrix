import { buildGameRateLadder } from './game-rate-ladder.js';
(() => {
  const $ = id => document.getElementById(id);
  if (!$('over-under')) return;

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  const f1 = v => (num(v) !== null ? Number(v).toFixed(1) : '—');
  const f2 = v => (num(v) !== null ? Number(v).toFixed(2) : '—');
  const signed = v => {
    const n = num(v);
    if (n === null) return '—';
    return `${n > 0 ? '+' : ''}${n.toFixed(1)}`;
  };
  const signed2 = v => {
    const n = num(v);
    if (n === null) return '—';
    return `${n > 0 ? '+' : ''}${n.toFixed(2)}`;
  };

  const STORAGE_CLOCKS = 'rn_ou_custom_elapsed_v1';
  const loadMap = key => {
    try {
      const raw = JSON.parse(localStorage.getItem(key) || '{}');
      return raw && typeof raw === 'object' ? raw : {};
    } catch { return {}; }
  };
  const saveMap = (key, obj) => {
    try { localStorage.setItem(key, JSON.stringify(obj)); } catch {}
  };

  const lineStore = () => window.RawNumbersLineStore || null;
  const customElapsed = loadMap(STORAGE_CLOCKS);

  function resolveLineInfo(game) {
    const store = lineStore();
    if (store) return store.resolveLine(game);
    const book = num(game?.odds?.overUnder);
    const valid = book !== null && book > 0 ? book : null;
    return { line: valid, source: valid !== null ? 'Sportsbook' : null, provider: valid !== null ? (game?.odds?.provider || 'Sportsbook') : null, key: String(game?.id || '') };
  }

  let boardData = null;
  let activeLeague = 'all';
  let selectedGameId = null;
  let loadedExactElapsed = null;
  let manualElapsedDirty = false;
  let manualOverride = false;
  let refreshTimer = null;
  let busy = false;

  function localIsoDate() {
    const d = new Date();
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 10);
  }

  function calcOU({ awayScore, homeScore, elapsedMinutes, regulationMinutes, line, status = 'live', overtime = false }) {
    const away = num(awayScore);
    const home = num(homeScore);
    const combined = away !== null && home !== null ? away + home : null;
    const reg = num(regulationMinutes) || 40;
    const activeLine = num(line) !== null && Number(line) > 0 ? Number(line) : null;
    const elapsedRaw = num(elapsedMinutes);
    const elapsed = status === 'final' ? reg : elapsedRaw !== null && elapsedRaw >= 0 ? Math.min(elapsedRaw, reg) : null;
    const remaining = elapsed !== null ? Math.max(0, reg - elapsed) : null;
    const canPace = !overtime && elapsed !== null && elapsed > 0 && combined !== null;
    const currentPPM = canPace ? combined / elapsed : null;
    const awayPPM = canPace && away !== null ? away / elapsed : null;
    const homePPM = canPace && home !== null ? home / elapsed : null;
    const paceProjection = status === 'final' ? combined : canPace ? currentPPM * reg : null;
    const projectedAway = status === 'final' ? away : canPace && away !== null ? awayPPM * reg : null;
    const projectedHome = status === 'final' ? home : canPace && home !== null ? homePPM * reg : null;
    const pointsNeeded = activeLine !== null && combined !== null ? activeLine - combined : null;
    const requiredRemainingPPM = status === 'live' && !overtime && activeLine !== null && combined !== null && remaining !== null && remaining > 0
      ? (activeLine - combined) / remaining
      : null;
    const diffFromLine = activeLine !== null && paceProjection !== null && !overtime ? paceProjection - activeLine : null;
    const lineImpliedPPM = activeLine !== null ? activeLine / reg : null;
    const paceGap = currentPPM !== null && requiredRemainingPPM !== null ? currentPPM - requiredRemainingPPM : null;

    let call = 'ENTER LINE';
    let tone = 'is-neutral';
    if (activeLine === null) {
      call = 'ENTER LINE';
      tone = 'is-neutral';
    } else if (status === 'upcoming') {
      call = 'PREGAME';
      tone = 'is-pending';
    } else if (overtime && status === 'live') {
      call = 'OVERTIME';
      tone = 'is-push';
    } else if (status === 'final' && combined !== null) {
      if (combined > activeLine) { call = 'HIT OVER'; tone = 'is-over'; }
      else if (combined < activeLine) { call = 'STAYED UNDER'; tone = 'is-under'; }
      else { call = 'PUSH'; tone = 'is-push'; }
    } else if (diffFromLine !== null) {
      if (Math.abs(diffFromLine) < 0.05) { call = 'PUSH'; tone = 'is-push'; }
      else if (diffFromLine > 0) { call = 'OVER'; tone = 'is-over'; }
      else { call = 'UNDER'; tone = 'is-under'; }
    } else if (status === 'live') {
      call = 'SET CLOCK';
      tone = 'is-pending';
    }

    return {
      away, home, combined, reg, elapsed, remaining,
      currentPPM, awayPPM, homePPM,
      paceProjection, projectedAway, projectedHome,
      activeLine, lineImpliedPPM, pointsNeeded,
      requiredRemainingPPM, diffFromLine, paceGap,
      call, tone
    };
  }

  function findGame(id) {
    if (!id) return null;
    return (boardData?.games || []).find(g => g.id === id) || null;
  }

  function effectiveGameOU(game) {
    const info = resolveLineInfo(game);
    const elapsedVal = customElapsed[game.id] ?? game.elapsedMinutes ?? game.overUnder?.elapsedMinutes ?? null;
    return calcOU({
      awayScore: game.awayTeam?.score,
      homeScore: game.homeTeam?.score,
      elapsedMinutes: elapsedVal,
      regulationMinutes: game.regulationMinutes || 40,
      line: info.line,
      status: game.status,
      overtime: game.overtime
    });
  }

  function updateSummaryStrip() {
    if (!boardData?.leagues) return;
    const entries = Object.entries(boardData.leagues);
    const items = entries.map(([, info]) => {
      const state = info.available
        ? `${info.total} games${info.live ? ` (${info.live} live)` : ''}`
        : `unavailable (${info.error || 'upstream error'})`;
      return `<div class="item"><b>${esc(info.label)}:</b> ${esc(state)} · <span>${esc(info.source)}</span></div>`;
    });
    $('ou-feed-summary').innerHTML = items.join('');
    $('ou-cnt-all').textContent = String(boardData.totals?.all ?? 0);
    for (const k of ['nba', 'college', 'europe', 'korea', 'japan']) {
      const el = $(`ou-cnt-${k}`);
      if (el) el.textContent = String(boardData.leagues?.[k]?.total ?? 0);
    }
    const liveTotal = boardData.totals?.live ?? 0;
    $('ou-live-badge').textContent = liveTotal > 0 ? `${liveTotal} LIVE · ${boardData.totals?.all || 0} TOTAL` : `${boardData.totals?.all || 0} GAMES TODAY`;
  }

  function filteredGames() {
    const list = boardData?.games || [];
    const statusFilter = $('ou-status-filter').value;
    const query = $('ou-search').value.trim().toLowerCase();
    return list.filter(g => {
      if (activeLeague !== 'all' && g.leagueGroup !== activeLeague) return false;
      if (statusFilter !== 'all' && g.status !== statusFilter) return false;
      if (query) {
        const hay = `${g.league} ${g.awayTeam?.name || ''} ${g.awayTeam?.nativeName || ''} ${g.homeTeam?.name || ''} ${g.homeTeam?.nativeName || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }

  function rowHtml(g) {
    const ou = effectiveGameOU(g);
    const away = g.awayTeam || {};
    const home = g.homeTeam || {};
    const statusCls = g.status === 'live' ? 'is-live' : g.status === 'final' ? 'is-final' : 'is-upcoming';
    const timeLabel = g.status === 'upcoming'
      ? (g.startsAt ? new Date(g.startsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : g.statusText)
      : (g.statusText || g.status);
    const awayNative = away.nativeName && away.nativeName !== away.name ? `<small>${esc(away.nativeName)}</small>` : '';
    const homeNative = home.nativeName && home.nativeName !== home.name ? `<small>${esc(home.nativeName)}</small>` : '';
    const hasScore = ou.combined !== null;
    const scoreCell = hasScore
      ? `<strong>${esc(away.score)} – ${esc(home.score)}</strong><small>Total: ${esc(ou.combined)}</small>`
      : `<span class="ou-muted">—</span>`;
    const customElVal = customElapsed[g.id] ?? '';
    const clockHint = g.clockEstimated ? ' (est.)' : '';
    const clockCell = g.status === 'live'
      ? `${ou.elapsed !== null ? `<strong>${f1(ou.elapsed)}m</strong><small>${f1(ou.remaining)}m left${clockHint}</small>` : `<small>No clock</small>`}
         <input class="ou-inline-input ou-clock-input" type="number" min="0" max="${esc(ou.reg)}" step="0.5" data-ou-elapsed="${esc(g.id)}" placeholder="min" title="Optional: override elapsed minutes" value="${esc(customElVal)}">`
      : g.status === 'final'
        ? `<strong>${esc(ou.reg)}m</strong><small>Final</small>`
        : `<small>${esc(ou.reg)}m reg</small>`;
    const lineInfo = resolveLineInfo(g);
    const lineVal = lineInfo.line ?? '';
    const postedTag = lineInfo.source === 'Sportsbook'
      ? `<small>Sportsbook${lineInfo.provider && lineInfo.provider !== 'Sportsbook' ? ` · ${esc(lineInfo.provider)}` : ''}</small>`
      : lineInfo.source === 'Custom'
        ? `<small>Custom</small>`
        : `<small>Type line</small>`;
    const reqNote = ou.requiredRemainingPPM !== null
      ? (ou.requiredRemainingPPM < 0 ? 'Line hit!' : `${f2(ou.requiredRemainingPPM)} /m`)
      : '—';
    const diffClass = num(ou.diffFromLine) === null ? '' : ou.diffFromLine > 0.05 ? 'ou-pos' : ou.diffFromLine < -0.05 ? 'ou-neg' : '';
    const selectedCls = g.id === selectedGameId ? 'is-selected' : '';

    const awaySosTag = away.sos?.sosRank ? `<small class="ou-sos-sub">SOS #${esc(away.sos.sosRank)}</small>` : '';
    const homeSosTag = home.sos?.sosRank ? `<small class="ou-sos-sub">SOS #${esc(home.sos.sosRank)}</small>` : '';
    const sosGapTag = g.sosComparison && (g.sosComparison.severity === 'major' || g.sosComparison.severity === 'moderate')
      ? `<span class="sos-mini-pill is-${esc(g.sosComparison.severity)}">SOS gap ${esc(g.sosComparison.gap)}</span>`
      : '';
    return `<tr class="ou-clickable-row ${selectedCls}" data-ou-row="${esc(g.id)}" tabindex="0" aria-selected="${g.id === selectedGameId ? 'true' : 'false'}" title="Click to load ${esc(away.name)} @ ${esc(home.name)} into the calculator">
      <td><span class="ou-league-tag">${esc(g.league)}</span><span class="ou-state ${statusCls}">${g.status === 'live' ? '<i class="live-dot"></i>' : ''}${esc(timeLabel)}</span>${sosGapTag}</td>
      <td class="ou-matchup"><div><strong>${esc(away.name)}</strong>${awayNative}${awaySosTag}</div><div class="ou-at">@ <strong>${esc(home.name)}</strong>${homeNative}${homeSosTag}</div><span class="ou-load-hint">${g.id === selectedGameId ? 'Loaded above ↑' : 'Click to load ↑'}</span></td>
      <td class="ou-num">${scoreCell}</td>
      <td class="ou-num">${clockCell}</td>
      <td class="ou-num"><strong>${f2(ou.currentPPM)}</strong><small>pts/min</small></td>
      <td class="ou-line-cell"><input class="ou-inline-input" type="number" min="1" max="500" step="0.5" data-ou-line="${esc(g.id)}" placeholder="e.g. ${ou.reg === 48 ? '224.5' : '158.5'}" value="${esc(lineVal)}">${postedTag}</td>
      <td class="ou-num">${ou.pointsNeeded !== null ? `<strong>${f1(ou.pointsNeeded)}</strong><small>${ou.pointsNeeded <= 0 ? 'Reached' : 'to line'}</small>` : '—'}</td>
      <td class="ou-num"><strong>${reqNote}</strong></td>
      <td class="ou-num"><strong>${f1(ou.paceProjection)}</strong><small>${g.status === 'final' ? 'Actual' : 'Pace'}</small></td>
      <td class="ou-num ${diffClass}"><strong>${signed(ou.diffFromLine)}</strong></td>
      <td class="ou-verdict-cell"><span class="ou-badge ${ou.tone}">${esc(ou.call)}</span></td>
    </tr>`;
  }

  function renderTable() {
    const games = filteredGames();
    if (!games.length) {
      $('ou-tbody').innerHTML = `<tr><td colspan="11" class="ou-empty">No games match this filter for ${esc($('ou-date').value || 'today')}. Try switching to "All Leagues" or picking another date, or use the Instant Over/Under Calculator above.</td></tr>`;
      return;
    }
    $('ou-tbody').innerHTML = games.map(rowHtml).join('');
    attachRowListeners();
  }

  function syncSelectedRowHighlight() {
    document.querySelectorAll('tr[data-ou-row]').forEach(tr => {
      const active = tr.dataset.ouRow === selectedGameId;
      tr.classList.toggle('is-selected', active);
      tr.setAttribute('aria-selected', active ? 'true' : 'false');
      const hint = tr.querySelector('.ou-load-hint');
      if (hint) hint.textContent = active ? 'Loaded above ↑' : 'Click to load ↑';
    });
  }

  function updateSingleRow(gameId) {
    const game = findGame(gameId);
    const tr = document.querySelector(`tr[data-ou-row="${CSS.escape(gameId)}"]`);
    if (!game || !tr) return;
    const ou = effectiveGameOU(game);
    const tds = tr.querySelectorAll('td');
    if (tds.length < 11) return;
    tds[4].innerHTML = `<strong>${f2(ou.currentPPM)}</strong><small>pts/min</small>`;
    tds[6].innerHTML = ou.pointsNeeded !== null ? `<strong>${f1(ou.pointsNeeded)}</strong><small>${ou.pointsNeeded <= 0 ? 'Reached' : 'to line'}</small>` : '—';
    const reqNote = ou.requiredRemainingPPM !== null ? (ou.requiredRemainingPPM < 0 ? 'Line hit!' : `${f2(ou.requiredRemainingPPM)} /m`) : '—';
    tds[7].innerHTML = `<strong>${reqNote}</strong>`;
    tds[8].innerHTML = `<strong>${f1(ou.paceProjection)}</strong><small>${game.status === 'final' ? 'Actual' : 'Pace'}</small>`;
    const diffClass = num(ou.diffFromLine) === null ? '' : ou.diffFromLine > 0.05 ? 'ou-pos' : ou.diffFromLine < -0.05 ? 'ou-neg' : '';
    tds[9].className = `ou-num ${diffClass}`;
    tds[9].innerHTML = `<strong>${signed(ou.diffFromLine)}</strong>`;
    tds[10].innerHTML = `<span class="ou-badge ${ou.tone}">${esc(ou.call)}</span>`;
    const lineInput = tr.querySelector('[data-ou-line]');
    if (lineInput && document.activeElement !== lineInput) {
      const info = resolveLineInfo(game);
      lineInput.value = info.line ?? '';
    }
    const lineTag = tds[5]?.querySelector('small');
    if (lineTag) {
      const info = resolveLineInfo(game);
      lineTag.textContent = info.source === 'Sportsbook'
        ? `Sportsbook${info.provider && info.provider !== 'Sportsbook' ? ` · ${info.provider}` : ''}`
        : info.source === 'Custom'
          ? 'Custom'
          : 'Type line';
    }
  }

  function loadGameIntoCalculator(game, { scroll = true, focusLine = false } = {}) {
    if (!game) return;
    selectedGameId = game.id;
    manualOverride = false;
    manualElapsedDirty = false;

    const reg = Number(game.regulationMinutes) || 40;
    const awayName = game.awayTeam?.name || 'Away / Team A';
    const homeName = game.homeTeam?.name || 'Home / Team B';
    const lineInfo = resolveLineInfo(game);
    const savedLine = lineInfo.line ?? '';
    const exactElapsedRaw = customElapsed[game.id] ?? game.elapsedMinutes ?? game.overUnder?.elapsedMinutes ?? null;
    loadedExactElapsed = exactElapsedRaw !== null && num(exactElapsedRaw) !== null ? Number(exactElapsedRaw) : null;

    $('ou-calc-league').value = reg === 48 ? '48' : '40';
    $('ou-calc-away-label').textContent = `${awayName} score`;
    $('ou-calc-home-label').textContent = `${homeName} score`;
    $('ou-calc-away').value = game.awayTeam?.score ?? '';
    $('ou-calc-home').value = game.homeTeam?.score ?? '';
    $('ou-calc-period').value = game.period && game.period >= 1 && game.period <= 4 ? game.period : '';
    $('ou-calc-clock').value = game.clock || '';
    $('ou-calc-elapsed').value = loadedExactElapsed !== null ? loadedExactElapsed.toFixed(1) : '';
    $('ou-calc-line').value = savedLine;

    const statusBadge = game.status === 'live'
      ? `LIVE · ${game.statusText || 'In Progress'}`
      : game.status === 'final'
        ? `FINAL`
        : game.startsAt
          ? `UPCOMING · ${new Date(game.startsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
          : (game.statusText || 'UPCOMING');
    const lineMeta = lineInfo.source === 'Custom'
      ? ` · Active O/U: ${lineInfo.line} (Custom · synced across tabs)`
      : lineInfo.source === 'Sportsbook'
        ? ` · Active O/U: ${lineInfo.line} (Sportsbook${lineInfo.provider && lineInfo.provider !== 'Sportsbook' ? ` · ${lineInfo.provider}` : ''})`
        : '';

    $('ou-calc-kicker').textContent = `LOADED GAME · ${game.league} · ${statusBadge}`;
    $('ou-calc-heading').textContent = `${awayName} @ ${homeName}`;
    $('ou-calc-meta').textContent = `Source: ${game.provider || 'Public feed'} · ${reg} min regulation · verified ${game.retrievedAt ? new Date(game.retrievedAt).toLocaleTimeString() : 'just now'}${lineMeta}`;
    $('ou-calc-sync').hidden = false;
    const pregameBtn = $('ou-open-pregame');
    if (pregameBtn) {
      const canLoadPregame = game.sport === 'basketball' || game.sport === 'football';
      pregameBtn.hidden = !canLoadPregame;
      pregameBtn.title = canLoadPregame ? 'Load these teams into Pregame Analysis & run the matchup' : '';
    }

    renderPeriodsStrip(game);
    syncSelectedRowHighlight();
    updateCalculator({ statusHint: game.status, overtime: Boolean(game.overtime), game });

    if (scroll) {
      $('ou-calc-panel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (focusLine && !savedLine) {
      setTimeout(() => $('ou-calc-line').focus(), scroll ? 280 : 0);
    }
  }

  function renderPeriodsStrip(game) {
    const box = $('ou-calc-periods');
    const periods = game?.scoreByPeriod;
    if (!Array.isArray(periods) || !periods.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    const awayLabel = game.awayTeam?.abbreviation || game.awayTeam?.name || 'Away';
    const homeLabel = game.homeTeam?.abbreviation || game.homeTeam?.name || 'Home';
    const items = periods.map(p => {
      const tot = (num(p.away) ?? 0) + (num(p.home) ?? 0);
      return `<div class="ou-period-chip"><span>P${esc(p.period)}</span><b>${esc(p.away ?? '—')}–${esc(p.home ?? '—')}</b><small>${esc(tot)} pts</small></div>`;
    }).join('');
    box.innerHTML = `<div class="ou-period-label">Scoring by period (${esc(awayLabel)} – ${esc(homeLabel)}):</div><div class="ou-period-row">${items}</div>`;
    box.hidden = false;
  }

  function attachRowListeners() {
    document.querySelectorAll('tr[data-ou-row]').forEach(tr => {
      tr.addEventListener('click', event => {
        if (event.target.closest('input, button, select, a')) return;
        const game = findGame(tr.dataset.ouRow);
        if (game) loadGameIntoCalculator(game, { scroll: true, focusLine: true });
      });
      tr.addEventListener('keydown', event => {
        if ((event.key === 'Enter' || event.key === ' ') && !event.target.closest('input')) {
          event.preventDefault();
          const game = findGame(tr.dataset.ouRow);
          if (game) loadGameIntoCalculator(game, { scroll: true, focusLine: true });
        }
      });
    });

    document.querySelectorAll('[data-ou-line]').forEach(input => {
      input.addEventListener('input', () => {
        const id = input.dataset.ouLine;
        const game = findGame(id);
        const val = input.value.trim();
        const store = lineStore();
        if (store) store.setCustomLine(game || id, val || null);
        updateSingleRow(id);
        if (id === selectedGameId) {
          $('ou-calc-line').value = val || (game ? (resolveLineInfo(game).line ?? '') : '');
          updateCalculator();
        }
      });
    });

    document.querySelectorAll('[data-ou-elapsed]').forEach(input => {
      input.addEventListener('input', () => {
        const id = input.dataset.ouElapsed;
        const val = input.value.trim();
        if (!val) delete customElapsed[id];
        else if (num(val) !== null && Number(val) >= 0) customElapsed[id] = Number(val);
        saveMap(STORAGE_CLOCKS, customElapsed);
        updateSingleRow(id);
        if (id === selectedGameId) {
          const game = findGame(id);
          const nextExact = customElapsed[id] ?? game?.elapsedMinutes ?? game?.overUnder?.elapsedMinutes ?? null;
          loadedExactElapsed = nextExact !== null && num(nextExact) !== null ? Number(nextExact) : null;
          manualElapsedDirty = Boolean(val);
          $('ou-calc-elapsed').value = loadedExactElapsed !== null ? (val || loadedExactElapsed.toFixed(1)) : '';
          updateCalculator();
        }
      });
    });
  }

  const SPORT_SHORT = Object.freeze({
    basketball: 'NCAA Hoops',
    football: 'NCAA FB',
    nfl: 'NFL',
    nba: 'NBA',
    nhl: 'NHL'
  });

  function browserTz() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York'; }
    catch { return 'America/New_York'; }
  }

  function renderCrossSportBridge(counts, date) {
    const box = $('ou-cross-sport-bar');
    if (!box) return;
    box.textContent = '';
    if (!counts?.available || !counts?.sports) {
      box.hidden = true;
      return;
    }
    window.dispatchEvent(new CustomEvent('rawnumbers:live-counts', { detail: counts }));

    const otherActive = ['football', 'nfl', 'nhl']
      .map(key => counts.sports[key])
      .filter(info => info && info.total > 0);
    const hasLiveOther = otherActive.some(info => info.live > 0);
    const nbaEmpty = (boardData?.leagues?.nba?.total ?? 0) === 0 && counts.sports.nba?.featuredNextDate;
    const collegeEmpty = (boardData?.leagues?.college?.total ?? 0) === 0 && counts.sports.basketball?.featuredNextDate;

    if (!otherActive.length && !nbaEmpty && !collegeEmpty) {
      box.hidden = true;
      return;
    }

    box.className = `rn-live-bridge${hasLiveOther ? ' is-live' : ''}`;
    const text = document.createElement('div');
    text.className = 'rn-live-bridge-text';
    const parts = [];
    if (otherActive.length) {
      const summary = otherActive.map(info => `${SPORT_SHORT[info.sport]} (${info.live > 0 ? `${info.live} LIVE · ` : ''}${info.total} today)`).join(', ');
      parts.push(`${hasLiveOther ? 'Live on Game Day:' : 'Also on Game Day:'} ${summary}.`);
    }
    if (nbaEmpty || collegeEmpty) {
      const nextNotes = [];
      if (nbaEmpty) nextNotes.push(`NBA returns ${counts.sports.nba.featuredNextDate} (${counts.sports.nba.featuredNextCount} games)`);
      if (collegeEmpty) nextNotes.push(`NCAA Hoops returns ${counts.sports.basketball.featuredNextDate} (${counts.sports.basketball.featuredNextCount}+ games)`);
      parts.push(`Basketball note for ${date}: ${nextNotes.join(' · ')}.`);
    }
    text.textContent = parts.join(' ');

    const actions = document.createElement('div');
    actions.className = 'rn-live-bridge-actions';
    for (const info of otherActive) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rn-bridge-btn';
      btn.textContent = info.live > 0 ? `Open ${SPORT_SHORT[info.sport]} (${info.live} LIVE)` : `Open ${SPORT_SHORT[info.sport]} (${info.total})`;
      btn.addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('rawnumbers:open-gameday', { detail: { sport: info.sport, date } }));
      });
      actions.appendChild(btn);
    }
    if (nbaEmpty) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rn-bridge-btn';
      btn.textContent = `View NBA ${counts.sports.nba.featuredNextDate}`;
      btn.addEventListener('click', () => {
        $('ou-date').value = counts.sports.nba.featuredNextDate;
        void loadBoard();
      });
      actions.appendChild(btn);
    }
    if (collegeEmpty && counts.sports.basketball.featuredNextDate !== counts.sports.nba?.featuredNextDate) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rn-bridge-btn';
      btn.textContent = `View NCAA Hoops ${counts.sports.basketball.featuredNextDate}`;
      btn.addEventListener('click', () => {
        $('ou-date').value = counts.sports.basketball.featuredNextDate;
        void loadBoard();
      });
      actions.appendChild(btn);
    }

    box.append(text, actions);
    box.hidden = false;
  }

  async function loadBoard() {
    if (busy || document.hidden) return;
    busy = true;
    $('ou-refresh').disabled = true;
    const date = $('ou-date').value || localIsoDate();
    $('ou-status').textContent = 'Refreshing NBA, College, European, Korean (KBL), and Japan (B.League) boards…';
    try {
      const [ouRes, countsRes] = await Promise.allSettled([
        fetch(`/api/over-under?league=all&date=${encodeURIComponent(date)}`).then(async r => {
          const d = await r.json();
          if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
          return d;
        }),
        fetch(`/api/live-board/counts?date=${encodeURIComponent(date)}&timeZone=${encodeURIComponent(browserTz())}`).then(r => r.ok ? r.json() : null)
      ]);
      if (ouRes.status !== 'fulfilled') throw ouRes.reason;
      const data = ouRes.value;
      boardData = data;
      updateSummaryStrip();
      renderTable();
      renderCrossSportBridge(countsRes.status === 'fulfilled' ? countsRes.value : null, date);

      // Keep the loaded game synced live automatically unless the user edited numbers manually.
      if (selectedGameId) {
        const updated = findGame(selectedGameId);
        if (updated && !manualOverride) {
          loadGameIntoCalculator(updated, { scroll: false, focusLine: false });
        }
      }

      const updatedTime = data.retrievedAt ? new Date(data.retrievedAt).toLocaleTimeString() : 'now';
      $('ou-status').textContent = `${data.totals?.all || 0} basketball games loaded across 7 leagues (${data.totals?.live || 0} live · ${data.totals?.final || 0} final · ${data.totals?.upcoming || 0} upcoming). Click any row to load it above. Verified ${updatedTime}.`;
    } catch (err) {
      $('ou-status').textContent = `Could not refresh Over/Under board: ${err.message}`;
    } finally {
      busy = false;
      $('ou-refresh').disabled = false;
    }
  }

  function parseClockToRemainingSec(text) {
    const m = String(text || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  function buildInsightHtml(ou, game, status) {
    const awayName = game?.awayTeam?.name || 'Away / Team A';
    const homeName = game?.homeTeam?.name || 'Home / Team B';
    const lines = [];

    if (status === 'upcoming') {
      if (ou.activeLine !== null) {
        lines.push(`<strong>Pregame hurdle:</strong> To hit the <b>OVER</b> on <b>${f1(ou.activeLine)}</b> in ${ou.reg} regulation minutes, ${esc(awayName)} and ${esc(homeName)} must average <b>${f2(ou.lineImpliedPPM)} pts/min combined</b> (${f1(ou.lineImpliedPPM * (ou.reg === 48 ? 12 : 10))} pts per quarter).`);
      } else {
        lines.push(`Enter the sportsbook Over/Under line above to calculate the exact combined points/min hurdle before tip-off.`);
      }
      return `<div class="ou-insight-body">${lines.map(l => `<p>${l}</p>`).join('')}<small class="ou-muted">Analytical pace breakdown only — not a guaranteed outcome or wagering recommendation.</small></div>`;
    }

    if (status === 'final') {
      if (ou.activeLine !== null && ou.combined !== null) {
        const margin = Math.abs(ou.combined - ou.activeLine);
        const resultWord = ou.combined > ou.activeLine ? 'OVER' : ou.combined < ou.activeLine ? 'UNDER' : 'PUSH';
        lines.push(`<strong>Final result:</strong> ${esc(awayName)} (${ou.away}) + ${esc(homeName)} (${ou.home}) = <b>${ou.combined} pts</b> — finished <b>${resultWord}</b> vs. <b>${f1(ou.activeLine)}</b>${margin > 0 ? ` by <b>${f1(margin)} pts</b>` : ''} (${f2(ou.currentPPM)} avg pts/min).`);
      } else if (ou.combined !== null) {
        lines.push(`Final combined total is <b>${ou.combined} pts</b> (${f2(ou.currentPPM)} pts/min). Enter a closing line above to check OVER vs. UNDER.`);
      }
      return `<div class="ou-insight-body">${lines.map(l => `<p>${l}</p>`).join('')}<small class="ou-muted">Verified final score pace summary.</small></div>`;
    }

    // Live game breakdown
    if (ou.combined !== null && ou.currentPPM !== null) {
      const pregameHome = num(game?.pregamePrediction?.homeScore);
      const pregameAway = num(game?.pregamePrediction?.awayScore);
      const pregameTotal = pregameHome !== null && pregameAway !== null ? pregameHome + pregameAway : null;
      const liveWeight = ou.elapsed !== null && ou.reg > 0 ? Math.max(0, Math.min(1, ou.elapsed / ou.reg)) : null;
      const blended = pregameTotal !== null && liveWeight !== null
        ? pregameTotal * (1 - liveWeight) + ou.paceProjection * liveWeight
        : ou.paceProjection;
      const scoreMargin = Math.abs(ou.home - ou.away);
      let marginAdjustment = 0;
      let marginContext = 'No late-game margin adjustment';
      if (ou.remaining !== null && ou.remaining <= 3 && scoreMargin <= 3) {
        marginAdjustment = 0.75;
        marginContext = 'Close-game foul-risk scenario';
      } else if (ou.remaining !== null && ou.remaining <= 3 && scoreMargin <= 7) {
        marginAdjustment = 0.4;
        marginContext = 'Close-game foul-risk scenario';
      } else if (ou.remaining !== null && ou.remaining <= 5 && scoreMargin >= 18) {
        marginAdjustment = -0.75;
        marginContext = 'Blowout slowdown scenario';
      } else if (ou.remaining !== null && ou.remaining <= 3 && scoreMargin >= 12) {
        marginAdjustment = -0.4;
        marginContext = 'Blowout slowdown scenario';
      }
      const adjusted = blended !== null ? blended + marginAdjustment : null;
      lines.push(`<strong>Smart projection:</strong> ${pregameTotal !== null && liveWeight !== null ? `pregame ${f1(pregameTotal)} × ${f1((1 - liveWeight) * 100)}% + live pace ${f1(ou.paceProjection)} × ${f1(liveWeight * 100)}%` : 'No usable locked pregame total; using raw live pace'} = <b>${f1(blended)}</b>. ${marginContext}: <b>${marginAdjustment > 0 ? '+' : ''}${f1(marginAdjustment)} pts</b>; adjusted total <b>${f1(adjusted)}</b>.`);
    }
      lines.push(`<strong>Current pace split:</strong> ${esc(awayName)} <b>${ou.away} pts</b> (${f2(ou.awayPPM)}/m, proj ${f1(ou.projectedAway)}) · ${esc(homeName)} <b>${ou.home} pts</b> (${f2(ou.homePPM)}/m, proj ${f1(ou.projectedHome)}) · Combined <b>${ou.combined} pts</b> at <b>${f2(ou.currentPPM)} pts/min</b>.`);
    }
    if (ou.activeLine !== null && ou.pointsNeeded !== null && ou.remaining !== null && ou.remaining > 0) {
      if (ou.pointsNeeded <= 0) {
        lines.push(`<strong>Line already crossed:</strong> The game is already at <b>${ou.combined} pts</b>, which is <b>${f1(Math.abs(ou.pointsNeeded))} pts OVER</b> the ${f1(ou.activeLine)} line with <b>${f1(ou.remaining)} min</b> left.`);
      } else {
        const compare = ou.paceGap !== null
          ? (ou.paceGap > 0.01
              ? `current pace is <b>${signed2(ou.paceGap)} pts/min faster</b> than required (leans <b>OVER</b>)`
              : ou.paceGap < -0.01
                ? `current pace is <b>${f2(Math.abs(ou.paceGap))} pts/min slower</b> than required (leans <b>UNDER</b>)`
                : `current pace matches the exact requirement`)
          : '';
        const per5 = ou.requiredRemainingPPM * Math.min(5, ou.remaining);
        const windowLabel = ou.remaining >= 5 ? 'every 5 minutes' : `the final ${f1(ou.remaining)} minutes`;
        lines.push(`<strong>What it takes to hit OVER ${f1(ou.activeLine)}:</strong> Both teams need <b>${f1(ou.pointsNeeded)} more pts</b> in <b>${f1(ou.remaining)} min</b> — a required rate of <b>${f2(ou.requiredRemainingPPM)} pts/min</b> (≈ <b>${f1(per5)} pts</b> in ${windowLabel}). Right now, ${compare}.`);
      }
    } else if (ou.combined !== null && ou.activeLine === null) {
      lines.push(`<strong>Enter your O/U number above</strong> to instantly see points needed, required PPM for the remaining ${f1(ou.remaining)} min, and the OVER / UNDER call.`);
    }

    if (lines.length) {
      return `<div class="ou-insight-body">${lines.map(l => `<p>${l}</p>`).join('')}<small class="ou-muted">Simple regulation pace evidence only (no adjustments for foul trouble, timeouts, or late-game intentional fouling). Not a guaranteed outcome or wagering recommendation.</small></div>`;
    }
    return '';
  }

  function updateCalculator({ statusHint = null, overtime = false, game = null } = {}) {
    const activeGame = game || findGame(selectedGameId);
    const reg = Number($('ou-calc-league').value) || 40;
    const periodLen = reg === 48 ? 12 : 10;
    const away = num($('ou-calc-away').value);
    const home = num($('ou-calc-home').value);
    const line = num($('ou-calc-line').value);
    const explicitElapsed = num($('ou-calc-elapsed').value);
    const period = num($('ou-calc-period').value);
    const clockSec = parseClockToRemainingSec($('ou-calc-clock').value);

    let elapsed = null;
    if (!manualElapsedDirty && loadedExactElapsed !== null && activeGame) {
      // Use the exact unrounded clock from the feed so projections never drift from rounding.
      elapsed = loadedExactElapsed;
    } else if (explicitElapsed !== null) {
      elapsed = explicitElapsed;
    } else if (period !== null && period >= 1 && period <= 4 && clockSec !== null) {
      const clampedSec = Math.min(periodLen * 60, Math.max(0, clockSec));
      elapsed = (Math.trunc(period) - 1) * periodLen + (periodLen - clampedSec / 60);
    }

    const effectiveStatus = statusHint
      || (activeGame && !manualOverride ? activeGame.status : null)
      || (elapsed !== null && elapsed >= reg ? 'final' : (away === null && home === null ? 'upcoming' : 'live'));

    const ou = calcOU({
      awayScore: away,
      homeScore: home,
      elapsedMinutes: elapsed,
      regulationMinutes: reg,
      line,
      status: effectiveStatus,
      overtime: overtime || Boolean(activeGame && !manualOverride && activeGame.overtime)
    });

    $('ouc-total').textContent = ou.combined !== null ? String(ou.combined) : '—';
    $('ouc-split').textContent = ou.away !== null && ou.home !== null ? `${ou.away} / ${ou.home}` : 'team split';
    $('ouc-ppm').textContent = f2(ou.currentPPM);
    $('ouc-ppm-note').textContent = ou.elapsed !== null ? `${f1(ou.elapsed)}m elapsed` : 'pts / min';
    $('ouc-proj').textContent = f1(ou.paceProjection);
    $('ouc-proj-note').textContent = effectiveStatus === 'final' ? 'actual final' : 'simple reg pace';
    $('ouc-diff').textContent = signed(ou.diffFromLine);
    $('ouc-diff').className = num(ou.diffFromLine) === null ? '' : ou.diffFromLine > 0.05 ? 'ou-pos' : ou.diffFromLine < -0.05 ? 'ou-neg' : '';
    $('ouc-need').textContent = ou.pointsNeeded !== null ? f1(ou.pointsNeeded) : '—';
    $('ouc-rem').textContent = ou.remaining !== null ? `${f1(ou.remaining)}m left` : '— min left';
    $('ouc-req').textContent = ou.requiredRemainingPPM !== null ? (ou.requiredRemainingPPM < 0 ? 'HIT' : f2(ou.requiredRemainingPPM)) : (effectiveStatus === 'upcoming' && ou.lineImpliedPPM !== null ? f2(ou.lineImpliedPPM) : '—');
    $('ouc-req-note').textContent = effectiveStatus === 'upcoming' && ou.lineImpliedPPM !== null
      ? 'implied full-game'
      : ou.currentPPM !== null && ou.requiredRemainingPPM !== null
        ? (ou.currentPPM > ou.requiredRemainingPPM ? 'pace beats req' : 'pace trails req')
        : 'to hit line';

    const v = $('ou-calc-verdict');
    const detail = ou.diffFromLine !== null && (ou.call === 'OVER' || ou.call === 'UNDER')
      ? `${ou.call} (${signed(ou.diffFromLine)})`
      : ou.call;
    v.textContent = detail;
    v.className = `ou-verdict ${ou.tone}`;

    const insightEl = $('ou-calc-insight');
    const html = buildInsightHtml(ou, activeGame, effectiveStatus);
    if (html) {
      insightEl.innerHTML = html;
      insightEl.hidden = false;
    } else {
      insightEl.innerHTML = '';
      insightEl.hidden = true;
    }
  }


  function updatePlayerRateLab() {
    const output = $('ou-player-rate-output');
    if (!output) return;
    const result = buildGameRateLadder({
      line: $('ou-player-line').value,
      regulationMinutes: $('ou-player-minutes').value,
      currentPoints: $('ou-player-scored').value,
      elapsedMinutes: $('ou-player-played').value
    });
    if (!result.available) {
      output.textContent = 'Enter a positive game total line, regulation length, current combined points, and valid elapsed minutes.';
      return;
    }
    const matchup = $('ou-player-name').value.trim();
    const required = result.requiredPPM === null ? '—' : result.requiredPPM.toFixed(2);
    const current = result.currentPPM === null ? '—' : result.currentPPM.toFixed(2);
    output.innerHTML = `<div><strong>${matchup ? `${esc(matchup)} · ` : ''}Required pace: ${required} PPM</strong> · Current pace: ${current} PPM · ${result.pointsNeeded.toFixed(1)} points needed in ${result.remainingMinutes.toFixed(1)} minutes</div>
      <div class="ou-player-rate-grid">${result.scenarios.map(row => `<div class="ou-metric"><span>${row.rate.toFixed(1)} PPM</span><strong>${row.projectedTotal.toFixed(1)}</strong><small>${row.differenceFromLine >= 0 ? '+' : ''}${row.differenceFromLine.toFixed(1)} vs line</small></div>`).join('')}</div>`;
  }
  for (const id of ['ou-player-name', 'ou-player-line', 'ou-player-minutes', 'ou-player-scored', 'ou-player-played']) {
    $(id)?.addEventListener('input', updatePlayerRateLab);
  }

  $('ou-date').value = localIsoDate();
  document.querySelectorAll('.ou-league-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      activeLeague = btn.dataset.ouLeague;
      document.querySelectorAll('.ou-league-chip').forEach(b => {
        const active = b.dataset.ouLeague === activeLeague;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      renderTable();
    });
  });

  $('ou-date').addEventListener('change', loadBoard);
  $('ou-refresh').addEventListener('click', loadBoard);
  $('ou-status-filter').addEventListener('change', renderTable);
  $('ou-search').addEventListener('input', renderTable);

  for (const id of ['ou-calc-league', 'ou-calc-away', 'ou-calc-home']) {
    $(id).addEventListener('input', () => {
      if (selectedGameId) manualOverride = true;
      updateCalculator();
    });
    $(id).addEventListener('change', () => {
      if (selectedGameId) manualOverride = true;
      updateCalculator();
    });
  }
  for (const eventName of ['input', 'change']) {
    $('ou-calc-elapsed').addEventListener(eventName, () => {
      if (selectedGameId) manualOverride = true;
      manualElapsedDirty = true;
      updateCalculator();
    });
  }
  for (const id of ['ou-calc-period', 'ou-calc-clock']) {
    $(id).addEventListener('input', () => {
      if (selectedGameId) manualOverride = true;
      manualElapsedDirty = true;
      if ($('ou-calc-period').value && $('ou-calc-clock').value.includes(':')) $('ou-calc-elapsed').value = '';
      updateCalculator();
    });
    $(id).addEventListener('change', () => {
      if (selectedGameId) manualOverride = true;
      manualElapsedDirty = true;
      if ($('ou-calc-period').value && $('ou-calc-clock').value.includes(':')) $('ou-calc-elapsed').value = '';
      updateCalculator();
    });
  }
  $('ou-calc-line').addEventListener('input', () => {
    const val = $('ou-calc-line').value.trim();
    if (selectedGameId) {
      const game = findGame(selectedGameId);
      const store = lineStore();
      if (store) store.setCustomLine(game || selectedGameId, val || null);
      updateSingleRow(selectedGameId);
    }
    updateCalculator();
  });

  window.addEventListener('rawnumbers:ou-line-changed', event => {
    const changedKey = event.detail?.key;
    if (!changedKey || !boardData?.games?.length) return;
    const store = lineStore();
    for (const g of boardData.games) {
      if (store && store.canonicalKey(g) === changedKey) {
        updateSingleRow(g.id);
        if (g.id === selectedGameId) {
          const info = resolveLineInfo(g);
          const input = $('ou-calc-line');
          if (input && document.activeElement !== input) input.value = info.line ?? '';
          updateCalculator();
        }
      }
    }
  });

  $('ou-calc-sync').addEventListener('click', () => {
    const game = findGame(selectedGameId);
    if (game) loadGameIntoCalculator(game, { scroll: false, focusLine: false });
  });

  const askAiBtn = $('ou-ask-ai');
  if (askAiBtn) {
    askAiBtn.addEventListener('click', () => {
      const game = findGame(selectedGameId);
      const reg = Number($('ou-calc-league').value) || 40;
      const away = num($('ou-calc-away').value);
      const home = num($('ou-calc-home').value);
      const line = num($('ou-calc-line').value);
      const elapsed = loadedExactElapsed ?? num($('ou-calc-elapsed').value);
      const ou = calcOU({ awayScore: away, homeScore: home, elapsedMinutes: elapsed, regulationMinutes: reg, line, status: game?.status || 'live', overtime: Boolean(game?.overtime) });
      const awayName = game?.awayTeam?.name || 'Away Team';
      const homeName = game?.homeTeam?.name || 'Home Team';
      const leagueId = game?.leagueId || (game?.sport === 'nba' ? 'nba' : game?.sport === 'wcb' ? 'ncaa_w' : game?.sport === 'basketball' ? 'ncaa_m' : game?.leagueGroup === 'korea' ? 'kbl' : game?.leagueGroup === 'japan' ? 'bleague' : '');
      const prompt = game
        ? `Analyze the Over/Under pace for ${awayName} @ ${homeName} (${game.league}, status: ${game.statusText || game.status}${ou.combined !== null ? `, score ${ou.away}-${ou.home}` : ''}${ou.elapsed !== null ? `, ${f1(ou.elapsed)}m elapsed` : ''}${ou.currentPPM !== null ? `, ${f2(ou.currentPPM)} pts/min` : ''}${ou.activeLine !== null ? `, O/U line ${f1(ou.activeLine)}` : ', no line set'}). Check if lines/injuries or SOS explain any gap, and flag traps.`
        : `Help me analyze an Over/Under pace scenario (${reg}m regulation${ou.combined !== null ? `, score ${ou.away}-${ou.home}` : ''}${ou.activeLine !== null ? `, line ${f1(ou.activeLine)}` : ''}${ou.currentPPM !== null ? `, ${f2(ou.currentPPM)} pts/min` : ''}). What context should I verify next?`;
      window.dispatchEvent(new CustomEvent('rawnumbers:open-chat', {
        detail: {
          leagueId,
          gameId: game?.rawId || game?.id || null,
          sport: game?.sport || null,
          teams: game ? { A: awayName, B: homeName } : null,
          overUnder: { combined: ou.combined, currentPPM: ou.currentPPM, projectedFinal: ou.paceProjection, line: ou.activeLine, verdict: ou.call },
          prompt,
          autoSend: false
        }
      }));
    });
  }

  const pregameBtn = $('ou-open-pregame');
  if (pregameBtn) {
    pregameBtn.addEventListener('click', () => {
      const game = findGame(selectedGameId);
      if (!game || !['basketball', 'football'].includes(game.sport)) return;
      window.dispatchEvent(new CustomEvent('rawnumbers:game-selection', { detail: { ...game, autoCalculate: true } }));
    });
  }

  $('ou-calc-clear').addEventListener('click', () => {
    selectedGameId = null;
    loadedExactElapsed = null;
    manualElapsedDirty = false;
    manualOverride = false;
    $('ou-calc-kicker').textContent = 'INSTANT OVER / UNDER CALCULATOR';
    $('ou-calc-heading').textContent = 'Click any game row below — or plug in scores manually';
    $('ou-calc-meta').textContent = 'Select any NBA, College, European, Korean (KBL), or Japan (B.League) game in the table to auto-fill its teams, score, clock, elapsed time, and Over/Under line.';
    $('ou-calc-away-label').textContent = 'Away / Team A score';
    $('ou-calc-home-label').textContent = 'Home / Team B score';
    $('ou-calc-sync').hidden = true;
    if (pregameBtn) pregameBtn.hidden = true;
    $('ou-calc-periods').hidden = true;
    $('ou-calc-periods').innerHTML = '';
    for (const id of ['ou-calc-away', 'ou-calc-home', 'ou-calc-period', 'ou-calc-clock', 'ou-calc-elapsed', 'ou-calc-line']) $(id).value = '';
    syncSelectedRowHighlight();
    updateCalculator();
  });

  updateCalculator();
  void loadBoard();
  refreshTimer = setInterval(loadBoard, 30 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void loadBoard();
  });
})();
