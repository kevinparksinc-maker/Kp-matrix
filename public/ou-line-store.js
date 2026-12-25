(() => {
  const STORAGE_KEY = 'rn_ou_shared_lines_v1';
  const LEGACY_KEY = 'rn_ou_custom_lines_v1';

  const SPORT_MAP = {
    basketball: 'cbb',
    college: 'cbb',
    'mens-college-basketball': 'cbb',
    ncaab: 'cbb',
    cbb: 'cbb',
    wcb: 'wcb',
    'womens-college-basketball': 'wcb',
    nba: 'nba',
    nfl: 'nfl',
    football: 'cfb',
    'college-football': 'cfb',
    cfb: 'cfb',
    nhl: 'nhl',
    euroleague: 'eu',
    eurocup: 'eu',
    europe: 'eu',
    eu: 'eu',
    kbl: 'kbl',
    korea: 'kbl',
    bleague: 'bleague',
    japan: 'bleague',
    bl: 'bleague'
  };

  const PREFIX_MAP = [
    [/^NBA-(.+)$/i, 'nba'],
    [/^COLLEGE-(.+)$/i, 'cbb'],
    [/^WCB-(.+)$/i, 'wcb'],
    [/^EU(?:RO(?:LEAGUE|CUP)?)?-(.+)$/i, 'eu'],
    [/^KBL-(.+)$/i, 'kbl'],
    [/^BL(?:EAGUE)?-(.+)$/i, 'bleague'],
    [/^NFL-(.+)$/i, 'nfl'],
    [/^CFB-(.+)$/i, 'cfb'],
    [/^NHL-(.+)$/i, 'nhl']
  ];

  function toNum(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) && n > 0 && n <= 500 ? n : null;
  }

  function canonicalKey(gameOrId, sportHint = null) {
    if (gameOrId && typeof gameOrId === 'object') {
      const hint = gameOrId.sport || gameOrId.leagueGroup || sportHint || '';
      const raw = gameOrId.rawId ?? gameOrId.id ?? '';
      return canonicalKey(String(raw), hint);
    }
    const rawStr = String(gameOrId || '').trim();
    if (!rawStr) return '';
    // Already canonicalized?
    if (/^(cbb|wcb|nba|nfl|cfb|nhl|eu|kbl|bleague):.+$/i.test(rawStr)) {
      const [s, rest] = rawStr.split(':', 2);
      return `${s.toLowerCase()}:${rest}`;
    }
    let sport = SPORT_MAP[String(sportHint || '').toLowerCase()] || null;
    let idPart = rawStr;
    for (const [re, mapped] of PREFIX_MAP) {
      const match = rawStr.match(re);
      if (match) {
        if (!sport) sport = mapped;
        idPart = match[1];
        break;
      }
    }
    return `${sport || 'game'}:${idPart}`;
  }

  function readStore() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeStore(obj) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
    } catch {}
  }

  function migrateLegacy() {
    try {
      const legacyRaw = localStorage.getItem(LEGACY_KEY);
      if (!legacyRaw) return;
      const legacy = JSON.parse(legacyRaw);
      if (!legacy || typeof legacy !== 'object') return;
      const current = readStore();
      let changed = false;
      for (const [oldId, value] of Object.entries(legacy)) {
        const line = toNum(value);
        if (line === null) continue;
        const key = canonicalKey(oldId);
        if (key && current[key] === undefined) {
          current[key] = line;
          changed = true;
        }
      }
      if (changed) writeStore(current);
    } catch {}
  }

  migrateLegacy();

  function getCustomLine(gameOrId, sportHint = null) {
    const key = canonicalKey(gameOrId, sportHint);
    if (!key) return null;
    const store = readStore();
    return toNum(store[key]);
  }

  function setCustomLine(gameOrId, value, sportHint = null) {
    const key = canonicalKey(gameOrId, sportHint);
    if (!key) return null;
    const store = readStore();
    const cleaned = toNum(value);
    if (cleaned === null) delete store[key];
    else store[key] = cleaned;
    writeStore(store);
    try {
      window.dispatchEvent(new CustomEvent('rawnumbers:ou-line-changed', {
        detail: { key, line: cleaned, source: cleaned !== null ? 'Custom' : null }
      }));
    } catch {}
    return cleaned;
  }

  function resolveLine(game) {
    if (!game) return { line: null, source: null, provider: null, key: '' };
    const key = canonicalKey(game);
    const custom = getCustomLine(game);
    if (custom !== null) {
      return { line: custom, source: 'Custom', provider: 'User override', key };
    }
    const book = toNum(game.odds?.overUnder);
    if (book !== null) {
      return { line: book, source: 'Sportsbook', provider: game.odds?.provider || 'Sportsbook', key };
    }
    return { line: null, source: null, provider: null, key };
  }

  window.RawNumbersLineStore = Object.freeze({
    STORAGE_KEY,
    canonicalKey,
    getCustomLine,
    setCustomLine,
    resolveLine,
    getAllCustomLines: () => ({ ...readStore() })
  });
})();
