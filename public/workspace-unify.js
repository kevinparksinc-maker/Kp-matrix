// Unified Multi-Page Workspace Router & Coordinator for RAW NUMBERS
// Splits the long scrolling dashboard into focused, hash-routed pages WITHOUT breaking
// existing DOM IDs, app.js hidden states, event buses, or tests.
// Includes active nav highlighting, live Active Context Strip, cross-page handoffs,
// and one-click "Continue in AI Chat" buttons. Strictly DOM-safe (zero innerHTML).

(() => {
  const PAGE_GROUPS = {
    'over-under': ['over-under'],
    'gameday': ['gameday'],
    'pregame-analysis': ['pregame-analysis', 'result'],
    'simulation-lab': ['simulation-lab'],
    'live-intelligence': ['live-intelligence'],
    'historical-validation': ['historical-validation'],
    'formula-lab': ['formula-lab']
  };

  const ALL_SECTION_IDS = Object.values(PAGE_GROUPS).flat();
  const DEFAULT_PAGE = 'over-under';

  const ALIAS_TO_PAGE = {
    'over-under': { page: 'over-under' },
    'gameday': { page: 'gameday' },
    'pregame-analysis': { page: 'pregame-analysis' },
    'independent-matchup-intelligence': { page: 'pregame-analysis', anchor: 'independent-matchup-intelligence' },
    'result': { page: 'pregame-analysis', anchor: 'result' },
    'ai-panel': { page: 'pregame-analysis', anchor: 'ai-panel' },
    'strategic-intelligence': { page: 'pregame-analysis', anchor: 'strategic-intelligence' },
    'simulation-lab': { page: 'simulation-lab' },
    'live-intelligence': { page: 'live-intelligence' },
    'historical-validation': { page: 'historical-validation' },
    'formula-lab': { page: 'formula-lab' }
  };

  const state = {
    currentPage: DEFAULT_PAGE,
    teams: null,
    sport: null,
    leagueId: null,
    window: 'season',
    calculationId: null,
    gameId: null,
    overUnderLine: null,
    source: null
  };

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  };

  function ensureSimEmptyCard() {
    let card = document.getElementById('rn-sim-empty-card');
    if (card) return card;
    const sim = document.getElementById('simulation-lab');
    if (!sim) return null;
    card = el('section', 'card rn-sim-empty-card rn-page-hidden');
    card.id = 'rn-sim-empty-card';
    card.setAttribute('aria-labelledby', 'rn-sim-empty-title');

    const kick = el('p', 'kicker', 'SIMULATION LAB');
    const title = el('h2', '', 'No basketball simulation loaded yet');
    title.id = 'rn-sim-empty-title';
    const desc = el('p', 'section-intro', 'Pick two teams in Pregame Analysis (or click a Game Day matchup) to run the transparent Monte Carlo possession reconstruction and inspect every simulated segment here.');
    const btn = el('button', 'button', 'Go to Pregame Analysis');
    btn.type = 'button';
    btn.style.marginTop = '16px';
    btn.addEventListener('click', () => showPage('pregame-analysis', { updateHash: true }));

    card.appendChild(kick);
    card.appendChild(title);
    card.appendChild(desc);
    card.appendChild(btn);
    sim.insertAdjacentElement('afterend', card);
    return card;
  }

  function updateNavActive(activeHrefId) {
    const links = document.querySelectorAll('.primary-nav a[href^="#"]');
    for (const a of links) {
      const targetId = a.getAttribute('href').slice(1);
      if (targetId === 'analyst-chat') continue;
      const isCurrent = targetId === activeHrefId;
      a.classList.toggle('is-active', isCurrent);
      if (isCurrent) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
  }

  function showPage(rawId, { updateHash = false, anchor = null, navId = null } = {}) {
    const mapped = ALIAS_TO_PAGE[rawId] || { page: DEFAULT_PAGE };
    const pageId = PAGE_GROUPS[mapped.page] ? mapped.page : DEFAULT_PAGE;
    const scrollTargetId = anchor || mapped.anchor || null;
    const showIds = new Set(PAGE_GROUPS[pageId]);
    state.currentPage = pageId;

    document.body.classList.add('rn-paged-mode');

    for (const id of ALL_SECTION_IDS) {
      const section = document.getElementById(id);
      if (!section) continue;
      const onThisPage = showIds.has(id);
      section.classList.toggle('rn-page-hidden', !onThisPage);
      if (onThisPage) {
        section.classList.remove('rn-page-enter');
        void section.offsetWidth;
        section.classList.add('rn-page-enter');
      }
    }

    // Friendly fallback card when user visits Simulation Lab before a basketball matchup is calculated.
    const simSection = document.getElementById('simulation-lab');
    const simEmpty = ensureSimEmptyCard();
    if (simEmpty) {
      const showFallback = pageId === 'simulation-lab' && (!simSection || simSection.hidden);
      simEmpty.classList.toggle('rn-page-hidden', !showFallback);
    }

    updateNavActive(navId || (scrollTargetId === 'independent-matchup-intelligence' ? 'independent-matchup-intelligence' : pageId));

    if (updateHash) {
      const nextHash = `#${scrollTargetId || pageId}`;
      if (window.location.hash !== nextHash) {
        history.pushState(null, '', nextHash);
      }
    }

    if (scrollTargetId) {
      const target = document.getElementById(scrollTargetId);
      if (target && !target.hidden) {
        window.dispatchEvent(new CustomEvent('rawnumbers:page-shown', { detail: { page: pageId, anchor: scrollTargetId } }));
        setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
        return;
      }
    }

    window.dispatchEvent(new CustomEvent('rawnumbers:page-shown', { detail: { page: pageId, anchor: null } }));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function renderContextStrip() {
    const strip = document.getElementById('rn-context-strip');
    if (!strip) return;
    strip.textContent = '';

    const left = el('div', 'rn-ctx-main');
    const dot = el('span', `rn-ctx-dot ${state.teams?.A && state.teams?.B ? 'is-active' : ''}`);
    left.appendChild(dot);

    if (state.teams?.A && state.teams?.B) {
      const label = el('span', 'rn-ctx-text');
      label.appendChild(el('strong', '', `${state.teams.A} vs ${state.teams.B}`));
      const meta = [];
      if (state.leagueId) meta.push(state.leagueId.toUpperCase());
      else if (state.sport) meta.push(state.sport.toUpperCase());
      if (state.calculationId) meta.push(`Matchup (${state.window})`);
      if (state.overUnderLine) meta.push(`O/U ${state.overUnderLine}`);
      if (meta.length) label.appendChild(document.createTextNode(` · ${meta.join(' · ')}`));
      left.appendChild(label);
    } else {
      left.appendChild(el('span', 'rn-ctx-text is-muted', 'Active workspace: pick any page tab above — your selected game stays connected across tabs.'));
    }

    const actions = el('div', 'rn-ctx-actions');
    const addJump = (text, onClick, isPrimary = false) => {
      const btn = el('button', `rn-ctx-btn${isPrimary ? ' is-primary' : ''}`, text);
      btn.type = 'button';
      btn.addEventListener('click', onClick);
      actions.appendChild(btn);
    };

    if (state.calculationId) {
      addJump('Result', () => showPage('pregame-analysis', { updateHash: true, anchor: 'result' }));
      addJump('Sim Lab', () => showPage('simulation-lab', { updateHash: true }));
    } else {
      addJump('Pregame', () => showPage('pregame-analysis', { updateHash: true }));
    }
    addJump('Over/Under', () => showPage('over-under', { updateHash: true }));
    addJump('Ask AI', () => {
      const prompt = state.teams?.A && state.teams?.B
        ? `Summarize the key tension and most important stats to watch for ${state.teams.A} vs ${state.teams.B}${state.calculationId ? ` (${state.window} window)` : ''}.`
        : '';
      window.dispatchEvent(new CustomEvent('rawnumbers:open-chat', {
        detail: {
          leagueId: state.leagueId || '',
          gameId: state.gameId || null,
          sport: state.sport || null,
          teams: state.teams || null,
          prompt,
          autoSend: false
        }
      }));
    }, true);

    strip.appendChild(left);
    strip.appendChild(actions);
  }

  function buildContextStrip() {
    const nav = document.querySelector('.primary-nav');
    if (!nav || document.getElementById('rn-context-strip')) return;
    const strip = el('div', 'rn-context-strip');
    strip.id = 'rn-context-strip';
    strip.setAttribute('aria-live', 'polite');
    nav.insertAdjacentElement('afterend', strip);
    renderContextStrip();
  }

  function bindNavBehavior() {
    const links = [...document.querySelectorAll('.primary-nav a[href^="#"]')];
    for (const link of links) {
      const rawId = link.getAttribute('href').slice(1);
      if (rawId === 'analyst-chat') continue;
      link.addEventListener('click', e => {
        e.preventDefault();
        showPage(rawId, { updateHash: true, navId: rawId });
      });
    }

    // Intercept internal anchor links inside cards (e.g. "↑ Open Independent Matchup Intelligence")
    document.querySelectorAll('a.imi-jump-link[href^="#"]').forEach(link => {
      link.addEventListener('click', e => {
        e.preventDefault();
        const rawId = link.getAttribute('href').slice(1);
        showPage(rawId, { updateHash: true });
      });
    });

    window.addEventListener('hashchange', () => {
      const rawId = window.location.hash.replace(/^#/, '');
      if (!rawId || rawId === 'analyst-chat') return;
      if (ALIAS_TO_PAGE[rawId]) {
        showPage(rawId, { updateHash: false });
      }
    });
  }

  function extractSnippet(id, maxLen = 420) {
    const node = document.getElementById(id);
    if (!node) return '';
    return String(node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
  }

  function bindAiHandoffs() {
    const wire = (btnId, sourceLabel, snippetId) => {
      const btn = document.getElementById(btnId);
      if (!btn) return;
      btn.addEventListener('click', () => {
        const teamsLabel = state.teams?.A && state.teams?.B ? `${state.teams.A} vs ${state.teams.B}` : 'the active matchup';
        const snippet = extractSnippet(snippetId, 340);
        const prompt = snippet
          ? `Let’s dig deeper into the ${sourceLabel} findings for ${teamsLabel} (${state.window} window): "${snippet}…" What is the biggest flaw, hidden connection, or follow-up check I should run?`
          : `Analyze ${teamsLabel} (${state.window} window) from the ${sourceLabel} angle and flag any OSOS/DSOS mismatches, contradictions, or traps.`;
        window.dispatchEvent(new CustomEvent('rawnumbers:open-chat', {
          detail: {
            leagueId: state.leagueId || '',
            gameId: state.gameId || null,
            sport: state.sport || null,
            teams: state.teams || null,
            prompt,
            autoSend: false
          }
        }));
      });
    };

    wire('ai-open-chat', 'AI Reasoning Intelligence', 'ai-report');
    wire('imi-open-chat', '5-Layer Independent Intelligence (Kryptonite)', 'imi-output');
    wire('intel-open-chat', 'Chess-Level Strategic Intelligence', 'intel-output');
  }

  function bindEvents() {
    window.addEventListener('rawnumbers:matchup-ready', e => {
      const d = e.detail || {};
      state.calculationId = d.calculationId || state.calculationId;
      state.sport = d.sport || state.sport;
      state.window = d.window || state.window || 'season';
      state.leagueId = d.sport === 'nba' ? 'nba' : d.sport === 'wcb' ? 'ncaa_w' : d.sport === 'basketball' ? 'ncaa_m' : state.leagueId;
      if (d.teams?.A && d.teams?.B) state.teams = { A: d.teams.A, B: d.teams.B };
      state.source = 'matchup';
      renderContextStrip();
      // If user is currently viewing Simulation Lab and calculation completed, hide empty card.
      if (state.currentPage === 'simulation-lab') {
        const simSection = document.getElementById('simulation-lab');
        const simEmpty = document.getElementById('rn-sim-empty-card');
        if (simEmpty && simSection) simEmpty.classList.toggle('rn-page-hidden', !simSection.hidden);
      }
    });

    window.addEventListener('rawnumbers:matchup', e => {
      const r = e.detail || {};
      if (!r.teams?.A?.name && !r.teams?.B?.name) return;
      state.calculationId = r.calculationId || state.calculationId;
      state.sport = r.sport || state.sport;
      state.window = document.getElementById('result-window')?.value || state.window || 'season';
      state.leagueId = r.sport === 'nba' ? 'nba' : r.sport === 'wcb' ? 'ncaa_w' : r.sport === 'basketball' ? 'ncaa_m' : state.leagueId;
      state.teams = { A: r.teams.A.name, B: r.teams.B.name };
      state.source = 'matchup';
      renderContextStrip();
    });

    window.addEventListener('rawnumbers:game-selection', e => {
      const g = e.detail || {};
      const away = g.awayTeam?.name || g.awayTeam;
      const home = g.homeTeam?.name || g.homeTeam;
      if (away && home) state.teams = { A: String(away), B: String(home) };
      if (g.id) state.gameId = String(g.id);
      if (g.sport) state.sport = g.sport;
      state.leagueId = g.leagueId || (g.sport === 'nba' ? 'nba' : g.sport === 'wcb' ? 'ncaa_w' : g.sport === 'basketball' ? 'ncaa_m' : state.leagueId);
      if (g.odds?.overUnder) state.overUnderLine = g.odds.overUnder;
      state.source = 'gameday';
      renderContextStrip();
      // Automatically switch to Pregame & AI page when user sends a game into Pregame Analysis.
      if (['basketball', 'football'].includes(g.sport)) {
        showPage('pregame-analysis', { updateHash: true });
      }
    });

    window.addEventListener('rawnumbers:open-chat', e => {
      const d = e.detail || {};
      if (d.teams?.A && d.teams?.B) state.teams = { A: d.teams.A, B: d.teams.B };
      if (d.leagueId) state.leagueId = d.leagueId;
      if (d.gameId) state.gameId = String(d.gameId);
      if (d.overUnder?.line) state.overUnderLine = d.overUnder.line;
      renderContextStrip();
    });

    window.addEventListener('rawnumbers:open-gameday', e => {
      const d = e.detail || {};
      showPage('gameday', { updateHash: true });
      if (d.sport || d.date || d.mode) {
        window.dispatchEvent(new CustomEvent('rawnumbers:gameday-select', { detail: d }));
      }
    });

    window.addEventListener('rawnumbers:live-counts', e => {
      const totals = e.detail?.totals || {};
      const liveCount = Number(totals.live) || 0;
      const gamedayLink = document.querySelector('.primary-nav a[href="#gameday"]');
      if (!gamedayLink) return;
      let badge = gamedayLink.querySelector('.nav-live-badge');
      if (liveCount > 0) {
        if (!badge) {
          badge = el('span', 'nav-live-badge', String(liveCount));
          badge.title = `${liveCount} live game${liveCount === 1 ? '' : 's'} right now`;
          gamedayLink.appendChild(badge);
        } else {
          badge.textContent = String(liveCount);
          badge.title = `${liveCount} live game${liveCount === 1 ? '' : 's'} right now`;
        }
      } else if (badge) {
        badge.remove();
      }
    });

    document.getElementById('result-window')?.addEventListener('change', e => {
      state.window = e.target.value || 'season';
      renderContextStrip();
    });
  }

  function init() {
    window.RawNumbersNav = { showPage };
    buildContextStrip();
    bindNavBehavior();
    bindAiHandoffs();
    bindEvents();

    const initialHash = window.location.hash.replace(/^#/, '');
    const startPage = ALIAS_TO_PAGE[initialHash] ? initialHash : DEFAULT_PAGE;
    showPage(startPage, { updateHash: false });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
