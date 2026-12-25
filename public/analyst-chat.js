// Interactive Streaming AI Analyst Chat (ChatGPT / Claude style drawer)
// Talks to /api/chat/* with live SSE token streaming, grounded tool-calling activity pills,
// expandable evidence citations, inline rename, history search, copy & retry, reasoning depth,
// league context selector, fallback disclosure badge, persistent SQLite threads, pinned notes,
// stop button, and strictly DOM-escaped markdown (ZERO innerHTML, ZERO window.prompt).

(() => {
  const LEAGUE_OPTIONS = [
    { value: '', label: 'All / General' },
    { value: 'nba', label: 'NBA' },
    { value: 'ncaa_m', label: 'NCAA Men' },
    { value: 'ncaa_w', label: 'NCAA Women' },
    { value: 'euroleague', label: 'EuroLeague' },
    { value: 'eurocup', label: 'EuroCup' },
    { value: 'kbl', label: 'Korean KBL' },
    { value: 'bleague', label: 'Japan B.League' }
  ];

  const STARTERS = [
    { label: 'Find today’s best edges', prompt: 'Check the live board for today across NBA and College and flag the 3 games with the most interesting Over/Under pace gaps or traps. Be honest about missing lines.' },
    { label: 'Check NBA lines & injuries', prompt: 'Check today’s NBA games and pull DraftKings lines and pregame injuries for the first upcoming game. Flag any key injury or line movement.' },
    { label: 'Challenge this matchup', prompt: 'Inspect the active matchup on my screen and play devil’s advocate. Where could the 50/50 baseline or OSOS/DSOS mislead us?' },
    { label: 'What-If: +4% pace', prompt: 'Run a labeled What-If stress test on the active matchup assuming a +4% faster pace. Compare the scenario total to the baseline.' },
    { label: 'Explain OSOS vs DSOS', prompt: 'Compare Offensive Strength of Schedule (OSOS) vs Defensive Strength of Schedule (DSOS) for the active matchup without collapsing them into one score.' },
    { label: 'What-If: ORB & turnovers', prompt: 'Run a labeled What-If stress test where Team A gets +4 offensive rebounds and Team B commits +3 turnovers. Show the factor breakdown and limitations.' },
    { label: 'Compare SOS mismatches', prompt: 'Use get_sos_rankings for nba (or college basketball) to check current toughest schedules and separate offensive vs defensive ratings.' },
    { label: 'Check locked forecasts', prompt: 'Check our immutable locked forecasts and historical validation accuracy. Report exact sample sizes and be honest if data is empty.' },
    { label: 'Inspect international slate', prompt: 'Check today’s live board for Europe, Korea (KBL), and Japan (B.League) and summarize pace or missing-line gaps.' }
  ];

  let activeThreadId = null;
  let activeThreadTitle = 'New Analysis';
  let activeMessages = [];
  let activeContext = null; // { calculationId?, gameId?, leagueId?, sport?, teams?, overUnder? }
  let selectedLeague = '';
  let selectedDepth = 'standard';
  let searchQuery = '';
  let streaming = false;
  let abortCtrl = null;
  let viewMode = 'chat'; // 'chat' | 'pinned' | 'threads'
  let threadsCache = [];
  let chatStatus = null;
  let renamingThreadHeader = false;
  let renamingRowId = null;
  let searchDebounceTimer = null;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  };

  // Safe DOM markdown renderer — ZERO raw innerHTML from model/user text.
  function appendInlineMarkdown(parent, text) {
    const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0;
    let m;
    while ((m = tokenRe.exec(text)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      const tok = m[0];
      if (tok.startsWith('**') && tok.endsWith('**')) {
        parent.appendChild(el('strong', '', tok.slice(2, -2)));
      } else if (tok.startsWith('`') && tok.endsWith('`')) {
        parent.appendChild(el('code', 'rn-chat-code', tok.slice(1, -1)));
      }
      last = m.index + tok.length;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }

  function renderMarkdownSafe(container, rawText) {
    container.textContent = '';
    const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');
    let listEl = null;
    const flushList = () => { listEl = null; };

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        flushList();
        continue;
      }
      if (/^#{1,3}\s+/.test(trimmed)) {
        flushList();
        const headingText = trimmed.replace(/^#{1,3}\s+/, '');
        const h = el('h4', 'rn-chat-h');
        appendInlineMarkdown(h, headingText);
        container.appendChild(h);
        continue;
      }
      if (/^[-*•]\s+/.test(trimmed)) {
        if (!listEl || listEl.tagName !== 'UL') {
          listEl = el('ul', 'rn-chat-list');
          container.appendChild(listEl);
        }
        const li = el('li');
        appendInlineMarkdown(li, trimmed.replace(/^[-*•]\s+/, ''));
        listEl.appendChild(li);
        continue;
      }
      if (/^\d+\.\s+/.test(trimmed)) {
        if (!listEl || listEl.tagName !== 'OL') {
          listEl = el('ol', 'rn-chat-list');
          container.appendChild(listEl);
        }
        const li = el('li');
        appendInlineMarkdown(li, trimmed.replace(/^\d+\.\s+/, ''));
        listEl.appendChild(li);
        continue;
      }
      flushList();
      const p = el('p', 'rn-chat-p');
      appendInlineMarkdown(p, trimmed);
      container.appendChild(p);
    }
  }

  function buildUi() {
    const fab = el('button', 'rn-chat-fab');
    fab.id = 'rn-chat-fab';
    fab.type = 'button';
    fab.setAttribute('aria-label', 'Open AI Analyst Chat');
    fab.appendChild(el('span', 'rn-chat-fab-dot'));
    fab.appendChild(el('span', '', 'Ask AI Analyst'));

    const backdrop = el('div', 'rn-chat-backdrop');
    backdrop.id = 'rn-chat-backdrop';
    backdrop.hidden = true;

    const drawer = el('aside', 'rn-chat-drawer');
    drawer.id = 'rn-chat-drawer';
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-label', 'RAW NUMBERS AI Analyst Chat');
    drawer.hidden = true;

    // Header
    const header = el('div', 'rn-chat-head');
    const titleWrap = el('div', 'rn-chat-title-wrap');
    titleWrap.appendChild(el('span', 'rn-chat-kicker', 'GROUNDED AI ANALYST'));
    const titleRow = el('div', 'rn-chat-title-row');
    titleRow.id = 'rn-chat-title-row';
    const titleEl = el('h3', 'rn-chat-title', 'RAW NUMBERS Chat');
    titleEl.id = 'rn-chat-title';
    const renameBtn = el('button', 'rn-chat-rename-trigger', 'Rename');
    renameBtn.id = 'rn-chat-rename-btn';
    renameBtn.type = 'button';
    renameBtn.hidden = true;
    titleRow.appendChild(titleEl);
    titleRow.appendChild(renameBtn);
    titleWrap.appendChild(titleRow);
    header.appendChild(titleWrap);

    const headBtns = el('div', 'rn-chat-head-btns');
    const newBtn = el('button', 'rn-chat-icon-btn', '+ New');
    newBtn.id = 'rn-chat-new';
    newBtn.type = 'button';
    const closeBtn = el('button', 'rn-chat-icon-btn', '×');
    closeBtn.id = 'rn-chat-close';
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close Analyst Chat');
    headBtns.appendChild(newBtn);
    headBtns.appendChild(closeBtn);
    header.appendChild(headBtns);

    // Sub-nav tabs
    const subBar = el('div', 'rn-chat-subbar');
    const tabChat = el('button', 'rn-chat-tab active', 'Chat');
    tabChat.type = 'button';
    tabChat.dataset.view = 'chat';
    const tabHistory = el('button', 'rn-chat-tab', 'History');
    tabHistory.type = 'button';
    tabHistory.dataset.view = 'threads';
    const tabPinned = el('button', 'rn-chat-tab', 'Pinned');
    tabPinned.type = 'button';
    tabPinned.dataset.view = 'pinned';
    subBar.appendChild(tabChat);
    subBar.appendChild(tabHistory);
    subBar.appendChild(tabPinned);

    // Controls strip: League context + Reasoning depth
    const controlsBar = el('div', 'rn-chat-controls');
    const leagueSel = document.createElement('select');
    leagueSel.id = 'rn-chat-league-select';
    leagueSel.className = 'rn-chat-select';
    leagueSel.setAttribute('aria-label', 'League context filter');
    for (const opt of LEAGUE_OPTIONS) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      leagueSel.appendChild(o);
    }

    const depthSel = document.createElement('select');
    depthSel.id = 'rn-chat-depth-select';
    depthSel.className = 'rn-chat-select';
    depthSel.setAttribute('aria-label', 'Reasoning depth');
    for (const d of [
      { value: 'quick', label: 'Depth: Quick' },
      { value: 'standard', label: 'Depth: Standard' },
      { value: 'deep', label: 'Depth: Deep' }
    ]) {
      const o = document.createElement('option');
      o.value = d.value;
      o.textContent = d.label;
      if (d.value === selectedDepth) o.selected = true;
      depthSel.appendChild(o);
    }
    controlsBar.appendChild(leagueSel);
    controlsBar.appendChild(depthSel);

    const ctxBar = el('div', 'rn-chat-context');
    ctxBar.id = 'rn-chat-context';
    ctxBar.textContent = 'Slate mode · Ask about today’s games, lines, injuries, or calculate a matchup.';

    // Body
    const body = el('div', 'rn-chat-body');
    body.id = 'rn-chat-body';

    // Footer composer
    const composer = el('form', 'rn-chat-composer');
    composer.id = 'rn-chat-form';
    const textarea = document.createElement('textarea');
    textarea.id = 'rn-chat-input';
    textarea.rows = 2;
    textarea.maxLength = 2000;
    textarea.placeholder = 'Ask anything about matchups, pace, lines, injuries, or “what if”…';
    const sendBtn = el('button', 'rn-chat-send', 'Send');
    sendBtn.id = 'rn-chat-send';
    sendBtn.type = 'submit';
    const stopBtn = el('button', 'rn-chat-stop', 'Stop');
    stopBtn.id = 'rn-chat-stop';
    stopBtn.type = 'button';
    stopBtn.hidden = true;
    composer.appendChild(textarea);
    const actions = el('div', 'rn-chat-composer-actions');
    const metaNote = el('span', 'rn-chat-meta-note', 'Reads live app data · Never invents stats');
    metaNote.id = 'rn-chat-meta-note';
    actions.appendChild(metaNote);
    actions.appendChild(stopBtn);
    actions.appendChild(sendBtn);
    composer.appendChild(actions);

    drawer.appendChild(header);
    drawer.appendChild(subBar);
    drawer.appendChild(controlsBar);
    drawer.appendChild(ctxBar);
    drawer.appendChild(body);
    drawer.appendChild(composer);

    document.body.appendChild(fab);
    document.body.appendChild(backdrop);
    document.body.appendChild(drawer);

    fab.addEventListener('click', openDrawer);
    backdrop.addEventListener('click', closeDrawer);
    closeBtn.addEventListener('click', closeDrawer);
    leagueSel.addEventListener('change', () => {
      selectedLeague = leagueSel.value;
      if (activeContext) activeContext.leagueId = selectedLeague || null;
      if (activeThreadId) {
        fetch(`/api/chat/threads/${encodeURIComponent(activeThreadId)}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ leagueId: selectedLeague })
        }).catch(() => {});
      }
      if (viewMode === 'threads') loadThreads().then(renderBody);
      updateContextBar();
    });
    depthSel.addEventListener('change', () => {
      selectedDepth = depthSel.value || 'standard';
    });
    renameBtn.addEventListener('click', () => {
      if (!activeThreadId) return;
      renamingThreadHeader = true;
      renderHeaderTitle();
    });
    newBtn.addEventListener('click', () => {
      activeThreadId = null;
      activeThreadTitle = 'New Analysis';
      activeMessages = [];
      renamingThreadHeader = false;
      viewMode = 'chat';
      syncTabs();
      renderBody();
      textarea.focus();
    });
    for (const btn of [tabChat, tabHistory, tabPinned]) {
      btn.addEventListener('click', async () => {
        viewMode = btn.dataset.view;
        syncTabs();
        if (viewMode === 'threads') await loadThreads();
        renderBody();
      });
    }
    textarea.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        composer.requestSubmit();
      }
    });
    stopBtn.addEventListener('click', () => {
      if (abortCtrl) abortCtrl.abort();
    });
    composer.addEventListener('submit', async e => {
      e.preventDefault();
      const text = textarea.value.trim();
      if (!text || streaming) return;
      textarea.value = '';
      await sendMessage(text);
    });

    // Sync active matchup & game selection events
    window.addEventListener('rawnumbers:matchup-ready', e => {
      const d = e.detail || {};
      activeContext = {
        calculationId: d.calculationId || null,
        sport: d.sport || null,
        leagueId: d.sport === 'nba' ? 'nba' : d.sport === 'wcb' ? 'ncaa_w' : d.sport === 'basketball' ? 'ncaa_m' : selectedLeague || null,
        season: d.season || null,
        teams: d.teams || null
      };
      if (activeContext.leagueId) {
        selectedLeague = activeContext.leagueId;
        leagueSel.value = selectedLeague;
      }
      updateContextBar();
    });
    window.addEventListener('rawnumbers:game-selection', e => {
      const g = e.detail || {};
      if (!g.id && !g.homeTeam) return;
      activeContext = {
        ...(activeContext || {}),
        gameId: g.id ? String(g.id) : null,
        sport: g.sport || activeContext?.sport || null,
        teams: g.homeTeam || g.awayTeam ? { A: g.awayTeam?.name || g.awayTeam, B: g.homeTeam?.name || g.homeTeam } : activeContext?.teams
      };
      updateContextBar();
    });

    // Cross-feature launch event (e.g. Over/Under Hub "Ask AI" button)
    window.addEventListener('rawnumbers:open-chat', e => {
      const d = e.detail || {};
      activeContext = {
        ...(activeContext || {}),
        ...(d.leagueId ? { leagueId: d.leagueId } : {}),
        ...(d.gameId ? { gameId: String(d.gameId) } : {}),
        ...(d.sport ? { sport: d.sport } : {}),
        ...(d.teams ? { teams: d.teams } : {}),
        ...(d.overUnder ? { overUnder: d.overUnder } : {})
      };
      if (d.leagueId && LEAGUE_OPTIONS.some(o => o.value === d.leagueId)) {
        selectedLeague = d.leagueId;
        leagueSel.value = d.leagueId;
      }
      viewMode = 'chat';
      openDrawer();
      if (d.prompt) {
        textarea.value = d.prompt;
        if (d.autoSend) {
          textarea.value = '';
          sendMessage(d.prompt);
        }
      }
    });

    // Hook nav link if present
    document.querySelectorAll('a[href="#analyst-chat"]').forEach(link => {
      link.addEventListener('click', e => {
        e.preventDefault();
        openDrawer();
      });
    });

    // Load status asynchronously
    fetch('/api/chat/status')
      .then(r => r.json())
      .then(s => {
        chatStatus = s;
        const note = document.getElementById('rn-chat-meta-note');
        if (note && s?.model) {
          const toolCount = Array.isArray(s.tools) ? s.tools.length : 0;
          note.textContent = s.ready ? `${s.model} · ${toolCount} live tools · No fabricated stats` : 'Gemini key missing on server';
        }
      })
      .catch(() => {});
  }

  function renderHeaderTitle() {
    const row = document.getElementById('rn-chat-title-row');
    if (!row) return;
    row.textContent = '';

    if (renamingThreadHeader && activeThreadId) {
      const form = el('form', 'rn-chat-inline-rename');
      const input = document.createElement('input');
      input.type = 'text';
      input.maxLength = 140;
      input.value = activeThreadTitle;
      input.className = 'rn-chat-rename-input';
      const saveBtn = el('button', 'rn-chat-rename-save', 'Save');
      saveBtn.type = 'submit';
      const cancelBtn = el('button', 'rn-chat-rename-cancel', 'Cancel');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', () => {
        renamingThreadHeader = false;
        renderHeaderTitle();
      });
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const nextTitle = input.value.trim();
        if (!nextTitle) return;
        await renameThread(activeThreadId, nextTitle);
        renamingThreadHeader = false;
        renderHeaderTitle();
      });
      form.appendChild(input);
      form.appendChild(saveBtn);
      form.appendChild(cancelBtn);
      row.appendChild(form);
      setTimeout(() => { input.focus(); input.select(); }, 20);
      return;
    }

    const titleEl = el('h3', 'rn-chat-title', activeThreadId ? activeThreadTitle : 'RAW NUMBERS Chat');
    titleEl.id = 'rn-chat-title';
    const renameBtn = el('button', 'rn-chat-rename-trigger', 'Rename');
    renameBtn.id = 'rn-chat-rename-btn';
    renameBtn.type = 'button';
    renameBtn.hidden = !activeThreadId;
    renameBtn.addEventListener('click', () => {
      renamingThreadHeader = true;
      renderHeaderTitle();
    });
    row.appendChild(titleEl);
    row.appendChild(renameBtn);
  }

  function updateContextBar() {
    const bar = document.getElementById('rn-chat-context');
    if (!bar) return;
    const leagueTag = selectedLeague ? ` · ${LEAGUE_OPTIONS.find(o => o.value === selectedLeague)?.label || selectedLeague}` : '';
    if (activeContext?.teams?.A && activeContext?.teams?.B) {
      const ouInfo = activeContext?.overUnder?.line ? ` · O/U ${activeContext.overUnder.line}` : '';
      bar.textContent = `Context: ${activeContext.teams.A} vs ${activeContext.teams.B}${activeContext.calculationId ? ' (Matchup loaded)' : ''}${ouInfo}${leagueTag}`;
    } else {
      bar.textContent = `Slate mode${leagueTag} · Ask about today’s games, lines, injuries, or calculate a matchup.`;
    }
  }

  function syncTabs() {
    document.querySelectorAll('.rn-chat-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.view === viewMode);
    });
    renderHeaderTitle();
  }

  async function openDrawer() {
    document.getElementById('rn-chat-drawer').hidden = false;
    document.getElementById('rn-chat-backdrop').hidden = false;
    document.body.classList.add('rn-chat-open');
    updateContextBar();
    renderHeaderTitle();
    renderBody();
    setTimeout(() => document.getElementById('rn-chat-input')?.focus(), 60);
  }

  function closeDrawer() {
    document.getElementById('rn-chat-drawer').hidden = true;
    document.getElementById('rn-chat-backdrop').hidden = true;
    document.body.classList.remove('rn-chat-open');
  }

  async function loadThreads() {
    try {
      const params = new URLSearchParams({ limit: '40' });
      if (selectedLeague) params.set('leagueId', selectedLeague);
      if (searchQuery.trim()) params.set('q', searchQuery.trim());
      const r = await fetch(`/api/chat/threads?${params.toString()}`);
      const data = await r.json();
      threadsCache = Array.isArray(data.threads) ? data.threads : [];
    } catch {
      threadsCache = [];
    }
  }

  async function renameThread(id, title) {
    try {
      const r = await fetch(`/api/chat/threads/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title })
      });
      if (!r.ok) return;
      if (activeThreadId === id) activeThreadTitle = title;
      const found = threadsCache.find(t => t.id === id);
      if (found) found.title = title;
    } catch {}
  }

  async function openThread(id) {
    try {
      const r = await fetch(`/api/chat/threads/${encodeURIComponent(id)}`);
      if (!r.ok) return;
      const t = await r.json();
      activeThreadId = t.id;
      activeThreadTitle = t.title || 'Analysis';
      activeMessages = Array.isArray(t.messages) ? t.messages : [];
      if (t.leagueId && LEAGUE_OPTIONS.some(o => o.value === t.leagueId)) {
        selectedLeague = t.leagueId;
        const sel = document.getElementById('rn-chat-league-select');
        if (sel) sel.value = t.leagueId;
      }
      renamingThreadHeader = false;
      viewMode = 'chat';
      syncTabs();
      updateContextBar();
      renderBody();
    } catch {}
  }

  async function removeThread(id) {
    try {
      await fetch(`/api/chat/threads/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (activeThreadId === id) {
        activeThreadId = null;
        activeThreadTitle = 'New Analysis';
        activeMessages = [];
      }
      await loadThreads();
      renderBody();
    } catch {}
  }

  async function togglePin(msg) {
    if (!msg?.id) return;
    try {
      const r = await fetch(`/api/chat/messages/${msg.id}/pin`, { method: 'POST' });
      const data = await r.json();
      msg.pinned = Boolean(data.pinned);
      renderBody();
    } catch {}
  }

  async function copyMessageText(btn, text) {
    try {
      await navigator.clipboard.writeText(String(text || ''));
      const prev = btn.textContent;
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = prev; }, 1200);
    } catch {
      btn.textContent = 'Copy unavailable';
      setTimeout(() => { btn.textContent = 'Copy'; }, 1400);
    }
  }

  function findPrecedingUserPrompt(msg) {
    const idx = activeMessages.indexOf(msg);
    for (let i = idx - 1; i >= 0; i--) {
      if (activeMessages[i]?.role === 'user' && activeMessages[i].content) {
        return activeMessages[i].content;
      }
    }
    return '';
  }

  function renderMessageNode(msg) {
    const wrap = el('div', `rn-chat-msg is-${msg.role}`);
    if (msg.fallbackUsed) {
      wrap.appendChild(el('div', 'rn-chat-fallback-badge', `Fallback used: ${msg.fallbackFrom || 'primary'} → ${msg.model || 'backup'}${msg.fallbackReason ? ` (${msg.fallbackReason.slice(0, 80)})` : ''}`));
    }
    if (msg.toolCalls?.length) {
      const toolsDiv = el('div', 'rn-chat-tools');
      for (const tc of msg.toolCalls) {
        toolsDiv.appendChild(el('span', `rn-chat-tool-pill ${tc.status === 'error' ? 'is-err' : tc.status === 'calling' ? 'is-busy' : 'is-done'}`, tc.summary || tc.name));
      }
      wrap.appendChild(toolsDiv);
    }
    const bubble = el('div', 'rn-chat-bubble');
    if (msg.role === 'assistant') {
      renderMarkdownSafe(bubble, msg.content || '');
      if (msg.streaming) bubble.appendChild(el('span', 'rn-chat-cursor', '▍'));
    } else {
      bubble.textContent = msg.content || '';
    }
    wrap.appendChild(bubble);

    if (msg.role === 'assistant' && !msg.streaming) {
      if (msg.toolCalls?.length) {
        const det = el('details', 'rn-chat-evidence');
        const sum = el('summary', '', `Evidence sources (${msg.toolCalls.length})`);
        det.appendChild(sum);
        const list = el('div', 'rn-chat-evidence-list');
        for (const tc of msg.toolCalls) {
          const item = el('div', 'rn-chat-evidence-item');
          item.appendChild(el('strong', '', tc.name));
          const metaParts = [];
          if (tc.source) metaParts.push(tc.source);
          if (tc.retrievedAt) metaParts.push(new Date(tc.retrievedAt).toLocaleTimeString());
          if (tc.cached) metaParts.push('cached');
          if (metaParts.length) item.appendChild(el('span', 'rn-chat-evidence-meta', metaParts.join(' · ')));
          if (tc.arguments && Object.keys(tc.arguments).length) {
            item.appendChild(el('code', 'rn-chat-evidence-args', JSON.stringify(tc.arguments)));
          }
          list.appendChild(item);
        }
        det.appendChild(list);
        wrap.appendChild(det);
      }

      const foot = el('div', 'rn-chat-msg-foot');
      if (msg.id) {
        const pinBtn = el('button', `rn-chat-pin-btn ${msg.pinned ? 'is-pinned' : ''}`, msg.pinned ? 'Pinned' : 'Pin note');
        pinBtn.type = 'button';
        pinBtn.addEventListener('click', () => togglePin(msg));
        foot.appendChild(pinBtn);
      }
      const copyBtn = el('button', 'rn-chat-pin-btn', 'Copy');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => copyMessageText(copyBtn, msg.content));
      foot.appendChild(copyBtn);

      const promptToRetry = findPrecedingUserPrompt(msg);
      if (promptToRetry && !streaming) {
        const retryBtn = el('button', 'rn-chat-pin-btn', msg.isError ? 'Retry' : 'Regenerate');
        retryBtn.type = 'button';
        retryBtn.addEventListener('click', () => sendMessage(promptToRetry));
        foot.appendChild(retryBtn);
      }

      if (msg.model) {
        foot.appendChild(el('span', 'rn-chat-model-tag', `${msg.model}${msg.depth ? ` · ${msg.depth}` : ''}`));
      }
      wrap.appendChild(foot);
    }
    return wrap;
  }

  function renderThreadsView(body) {
    const searchWrap = el('div', 'rn-chat-search-wrap');
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'rn-chat-search-input';
    searchInput.placeholder = 'Search saved threads by title or message…';
    searchInput.value = searchQuery;
    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value;
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(async () => {
        await loadThreads();
        renderThreadRows(listWrap);
      }, 220);
    });
    searchWrap.appendChild(searchInput);
    body.appendChild(searchWrap);

    const listWrap = el('div', 'rn-chat-thread-list');
    body.appendChild(listWrap);
    renderThreadRows(listWrap);
  }

  function renderThreadRows(listWrap) {
    listWrap.textContent = '';
    if (!threadsCache.length) {
      listWrap.appendChild(el('p', 'rn-chat-empty', searchQuery ? 'No saved threads match your search.' : 'No saved conversations yet. Start a chat to keep threads here.'));
      return;
    }
    for (const t of threadsCache) {
      const row = el('div', 'rn-chat-thread-row');
      if (renamingRowId === t.id) {
        const form = el('form', 'rn-chat-inline-rename is-row');
        const input = document.createElement('input');
        input.type = 'text';
        input.maxLength = 140;
        input.value = t.title;
        input.className = 'rn-chat-rename-input';
        const saveBtn = el('button', 'rn-chat-rename-save', 'Save');
        saveBtn.type = 'submit';
        const cancelBtn = el('button', 'rn-chat-rename-cancel', 'Cancel');
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', () => {
          renamingRowId = null;
          renderThreadRows(listWrap);
        });
        form.addEventListener('submit', async e => {
          e.preventDefault();
          const nextTitle = input.value.trim();
          if (!nextTitle) return;
          await renameThread(t.id, nextTitle);
          renamingRowId = null;
          renderHeaderTitle();
          renderThreadRows(listWrap);
        });
        form.appendChild(input);
        form.appendChild(saveBtn);
        form.appendChild(cancelBtn);
        row.appendChild(form);
        listWrap.appendChild(row);
        setTimeout(() => { input.focus(); input.select(); }, 20);
        continue;
      }

      const openBtn = el('button', 'rn-chat-thread-open');
      openBtn.type = 'button';
      openBtn.appendChild(el('strong', '', t.title));
      const metaParts = [t.leagueId ? t.leagueId.toUpperCase() : t.scope];
      if (t.usageTurns) metaParts.push(`${t.usageTurns} turn${t.usageTurns === 1 ? '' : 's'}`);
      metaParts.push(new Date(t.updatedAt).toLocaleString());
      openBtn.appendChild(el('small', '', metaParts.join(' · ')));
      openBtn.addEventListener('click', () => openThread(t.id));

      const renBtn = el('button', 'rn-chat-thread-edit', 'Rename');
      renBtn.type = 'button';
      renBtn.addEventListener('click', () => {
        renamingRowId = t.id;
        renderThreadRows(listWrap);
      });

      const delBtn = el('button', 'rn-chat-thread-del', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', () => removeThread(t.id));
      row.appendChild(openBtn);
      row.appendChild(renBtn);
      row.appendChild(delBtn);
      listWrap.appendChild(row);
    }
  }

  function renderBody() {
    const body = document.getElementById('rn-chat-body');
    if (!body) return;
    body.textContent = '';

    if (viewMode === 'threads') {
      renderThreadsView(body);
      return;
    }

    if (viewMode === 'pinned') {
      const pinned = activeMessages.filter(m => m.pinned);
      if (!pinned.length) {
        body.appendChild(el('p', 'rn-chat-empty', 'No pinned notes in this thread yet. Click “Pin note” under any AI reply to save it here.'));
        return;
      }
      for (const m of pinned) body.appendChild(renderMessageNode(m));
      return;
    }

    if (!activeMessages.length) {
      const welcome = el('div', 'rn-chat-welcome');
      welcome.appendChild(el('h4', '', 'Ask me anything about today’s slate or active matchup'));
      welcome.appendChild(el('p', '', 'I inspect live Over/Under boards, DraftKings lines, pregame injuries, box-score as-of stats, SOS/BPI rankings, locked forecasts, historical validation, and run labeled What-If stress tests.'));
      const chips = el('div', 'rn-chat-starters');
      for (const s of STARTERS) {
        const btn = el('button', 'rn-chat-chip', s.label);
        btn.type = 'button';
        btn.addEventListener('click', () => {
          viewMode = 'chat';
          syncTabs();
          sendMessage(s.prompt);
        });
        chips.appendChild(btn);
      }
      welcome.appendChild(chips);
      body.appendChild(welcome);
      return;
    }

    for (const m of activeMessages) {
      body.appendChild(renderMessageNode(m));
    }
    body.scrollTop = body.scrollHeight;
  }

  function setStreamingUi(isBusy) {
    streaming = isBusy;
    const send = document.getElementById('rn-chat-send');
    const stop = document.getElementById('rn-chat-stop');
    const input = document.getElementById('rn-chat-input');
    if (send) send.hidden = isBusy;
    if (stop) stop.hidden = !isBusy;
    if (input) input.disabled = isBusy;
  }

  async function sendMessage(text) {
    if (streaming) return;
    if (chatStatus && !chatStatus.ready) {
      activeMessages.push({ role: 'assistant', isError: true, content: 'AI Analyst Chat is not configured on the server yet (missing GEMINI_API_KEY).' });
      renderBody();
      return;
    }

    const userMsg = { role: 'user', content: text };
    const assistantMsg = { role: 'assistant', content: '', toolCalls: [], streaming: true, depth: selectedDepth };
    activeMessages.push(userMsg, assistantMsg);
    renderBody();

    setStreamingUi(true);
    abortCtrl = new AbortController();

    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: abortCtrl.signal,
        body: JSON.stringify({
          threadId: activeThreadId,
          message: text,
          depth: selectedDepth,
          leagueId: selectedLeague || activeContext?.leagueId || null,
          calculationId: activeContext?.calculationId || null,
          gameId: activeContext?.gameId || null,
          teams: activeContext?.teams ? [activeContext.teams.A, activeContext.teams.B].filter(Boolean) : null,
          season: activeContext?.season || null,
          contextSummary: activeContext
        })
      });

      if (!res.ok || !res.body) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `Request failed (${res.status}).`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() || '';
        for (const block of blocks) {
          let eventName = 'message';
          let dataLine = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
          }
          if (!dataLine) continue;
          let payload;
          try { payload = JSON.parse(dataLine); } catch { continue; }
          if (eventName === 'thread') {
            activeThreadId = payload.id;
            activeThreadTitle = payload.title || activeThreadTitle;
            userMsg.id = payload.userMessageId;
            syncTabs();
          } else if (eventName === 'fallback') {
            assistantMsg.fallbackUsed = true;
            assistantMsg.fallbackFrom = payload.from;
            assistantMsg.model = payload.to;
            assistantMsg.fallbackReason = payload.reason;
            renderBody();
          } else if (eventName === 'tool') {
            const idx = assistantMsg.toolCalls.findIndex(t => t.name === payload.name && t.status === 'calling');
            if (idx >= 0) assistantMsg.toolCalls[idx] = payload;
            else assistantMsg.toolCalls.push(payload);
            renderBody();
          } else if (eventName === 'delta') {
            assistantMsg.content += payload.text || '';
            renderBody();
          } else if (eventName === 'done') {
            assistantMsg.streaming = false;
            assistantMsg.id = payload.message?.id;
            assistantMsg.content = payload.message?.content || assistantMsg.content;
            assistantMsg.toolCalls = payload.message?.toolCalls || assistantMsg.toolCalls;
            assistantMsg.model = payload.model || payload.message?.model || assistantMsg.model;
            assistantMsg.depth = payload.depth || assistantMsg.depth;
            if (payload.fallbackUsed) {
              assistantMsg.fallbackUsed = true;
              assistantMsg.fallbackFrom = payload.fallbackFrom;
              assistantMsg.fallbackReason = payload.fallbackReason;
            }
            renderBody();
          } else if (eventName === 'error') {
            assistantMsg.streaming = false;
            assistantMsg.isError = true;
            assistantMsg.content = assistantMsg.content || `Error: ${payload.error || 'Unable to generate response.'}`;
            renderBody();
          }
        }
      }
    } catch (err) {
      assistantMsg.streaming = false;
      assistantMsg.isError = err?.name !== 'AbortError';
      if (err?.name === 'AbortError') {
        assistantMsg.content = assistantMsg.content || 'Generation stopped.';
      } else {
        assistantMsg.content = `Error: ${err?.message || 'Unable to reach AI Analyst.'}`;
      }
      renderBody();
    } finally {
      assistantMsg.streaming = false;
      setStreamingUi(false);
      abortCtrl = null;
      renderBody();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildUi);
  } else {
    buildUi();
  }
})();
