import mysql from 'mysql2/promise';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { listLeagueConfigs, mapSportToLeagueId } from '../leagues.js';

let pool;
let sqliteDb;
let activeBackend = null; // 'mysql' | 'sqlite'
let migrationReady = false;

const defaultSqlitePath = fileURLToPath(new URL('../../data/raw-numbers.sqlite', import.meta.url));
const migrationPaths = [
  ['001_gameday', fileURLToPath(new URL('../../db/migrations/001_gameday.sql', import.meta.url))],
  ['002_v07_evidence', fileURLToPath(new URL('../../db/migrations/002_v07_evidence.sql', import.meta.url))],
  ['004_stage1_forecast_logging', fileURLToPath(new URL('../../db/migrations/004_stage1_forecast_logging.sql', import.meta.url))],
  ['005_stage2_box_scores_and_chat', fileURLToPath(new URL('../../db/migrations/005_stage2_box_scores_and_chat.sql', import.meta.url))],
  ['006_chat_intelligence_v2', fileURLToPath(new URL('../../db/migrations/006_chat_intelligence_v2.sql', import.meta.url))]
];

const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS rn_schema_migrations (
  version TEXT NOT NULL PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS rn_gameday_games (
  provider TEXT NOT NULL,
  provider_game_id TEXT NOT NULL,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  game_date TEXT NOT NULL,
  starts_at TEXT,
  status TEXT NOT NULL,
  retrieved_at TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (provider, provider_game_id)
);
CREATE INDEX IF NOT EXISTS idx_rn_games_day ON rn_gameday_games (sport, game_date, status);
CREATE INDEX IF NOT EXISTS idx_rn_games_start ON rn_gameday_games (starts_at);

CREATE TABLE IF NOT EXISTS rn_gameday_predictions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  provider_game_id TEXT NOT NULL,
  model_version TEXT NOT NULL,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  conference TEXT,
  matchup_category TEXT,
  starts_at TEXT NOT NULL,
  locked_at TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  prediction TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (provider, provider_game_id, model_version)
);
CREATE INDEX IF NOT EXISTS idx_rn_prediction_scope ON rn_gameday_predictions (sport, league, locked_at);

CREATE TABLE IF NOT EXISTS rn_gameday_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  provider_game_id TEXT NOT NULL,
  checkpoint_key TEXT NOT NULL,
  target_elapsed_minutes REAL,
  observed_elapsed_minutes REAL,
  captured_at TEXT NOT NULL,
  home_score INTEGER,
  away_score INTEGER,
  payload TEXT NOT NULL,
  UNIQUE (provider, provider_game_id, checkpoint_key)
);
CREATE INDEX IF NOT EXISTS idx_rn_snapshot_game_time ON rn_gameday_snapshots (provider, provider_game_id, captured_at);

CREATE TABLE IF NOT EXISTS rn_gameday_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  provider_game_id TEXT NOT NULL,
  prediction_id INTEGER NOT NULL,
  verified_at TEXT NOT NULL,
  final_home_score INTEGER NOT NULL,
  final_away_score INTEGER NOT NULL,
  source_payload TEXT NOT NULL,
  UNIQUE (prediction_id),
  FOREIGN KEY (prediction_id) REFERENCES rn_gameday_predictions(id)
);
CREATE INDEX IF NOT EXISTS idx_rn_result_verified ON rn_gameday_results (verified_at);

CREATE TABLE IF NOT EXISTS rn_formula_experiments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_name TEXT NOT NULL,
  baseline_version TEXT NOT NULL,
  candidate_config TEXT NOT NULL,
  reference_snapshot TEXT,
  evaluation_json TEXT,
  evaluation_sample_size INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  evaluated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_rn_experiment_created ON rn_formula_experiments (created_at, status);

CREATE TABLE IF NOT EXISTS rn_model_versions (
  version TEXT NOT NULL PRIMARY KEY,
  model_name TEXT NOT NULL,
  formula_description TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS rn_analysis_packets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  calculation_id TEXT NOT NULL UNIQUE,
  sport TEXT NOT NULL,
  season TEXT,
  provider TEXT,
  model_version TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  packet TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_rn_analysis_created ON rn_analysis_packets (created_at);

CREATE TABLE IF NOT EXISTS rn_simulation_packets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  analysis_id INTEGER NOT NULL,
  research_window TEXT NOT NULL,
  simulation_version TEXT NOT NULL,
  seed TEXT,
  trials INTEGER NOT NULL,
  packet TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (analysis_id, research_window),
  FOREIGN KEY (analysis_id) REFERENCES rn_analysis_packets(id)
);
CREATE INDEX IF NOT EXISTS idx_rn_simulation_created ON rn_simulation_packets (created_at);

CREATE TABLE IF NOT EXISTS rn_ai_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  analysis_id INTEGER NOT NULL,
  research_window TEXT NOT NULL,
  model TEXT NOT NULL,
  evidence_hash TEXT NOT NULL,
  evidence TEXT NOT NULL,
  report TEXT,
  status TEXT NOT NULL,
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (analysis_id) REFERENCES rn_analysis_packets(id)
);
CREATE INDEX IF NOT EXISTS idx_rn_ai_analysis_window ON rn_ai_reports (analysis_id, research_window, created_at);

CREATE TABLE IF NOT EXISTS rn_forecast_provenance (
  prediction_id INTEGER NOT NULL PRIMARY KEY,
  calculation_id TEXT,
  analysis_id INTEGER,
  input_snapshot TEXT NOT NULL,
  simulation_seed TEXT,
  source_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (prediction_id) REFERENCES rn_gameday_predictions(id),
  FOREIGN KEY (analysis_id) REFERENCES rn_analysis_packets(id)
);

CREATE TABLE IF NOT EXISTS rn_league_configs (
  league_id TEXT NOT NULL PRIMARY KEY,
  name TEXT NOT NULL,
  sport_key TEXT NOT NULL,
  regulation_minutes INTEGER NOT NULL,
  periods INTEGER NOT NULL,
  period_minutes INTEGER NOT NULL,
  overtime_minutes INTEGER NOT NULL,
  possession_formula_version TEXT NOT NULL,
  possession_formula TEXT NOT NULL,
  provider TEXT NOT NULL,
  capabilities_json TEXT NOT NULL,
  notes TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS rn_market_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  league_id TEXT NOT NULL,
  provider_game_id TEXT NOT NULL,
  sportsbook TEXT,
  market_type TEXT NOT NULL,
  phase TEXT NOT NULL,
  line_value REAL,
  side_a_odds INTEGER,
  side_b_odds INTEGER,
  details TEXT,
  observed_at TEXT NOT NULL,
  source_payload TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (provider, league_id, provider_game_id, market_type, phase, observed_at)
);
CREATE INDEX IF NOT EXISTS idx_rn_market_game ON rn_market_lines (league_id, provider_game_id, phase);

CREATE TABLE IF NOT EXISTS rn_injury_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  league_id TEXT NOT NULL,
  provider_game_id TEXT NOT NULL,
  team_id TEXT,
  team_name TEXT,
  player_id TEXT NOT NULL,
  player_name TEXT,
  status TEXT,
  detail TEXT,
  starts_at TEXT,
  captured_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (provider, league_id, provider_game_id, player_id, captured_at)
);
CREATE INDEX IF NOT EXISTS idx_rn_injury_game ON rn_injury_snapshots (league_id, provider_game_id, captured_at);

CREATE TABLE IF NOT EXISTS rn_forecast_details (
  prediction_id INTEGER NOT NULL PRIMARY KEY,
  league_id TEXT NOT NULL,
  line_total REAL,
  line_spread REAL,
  over_odds INTEGER,
  under_odds INTEGER,
  spread_home_odds INTEGER,
  spread_away_odds INTEGER,
  moneyline_home INTEGER,
  moneyline_away INTEGER,
  line_source TEXT,
  line_phase TEXT,
  line_observed_at TEXT,
  injury_snapshot_count INTEGER,
  injury_captured_at TEXT,
  data_gaps_json TEXT NOT NULL,
  inputs_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (prediction_id) REFERENCES rn_gameday_predictions(id)
);

CREATE TABLE IF NOT EXISTS rn_forecast_closing_addenda (
  prediction_id INTEGER NOT NULL PRIMARY KEY,
  closing_total REAL,
  closing_spread REAL,
  closing_over_odds INTEGER,
  closing_under_odds INTEGER,
  closing_spread_home_odds INTEGER,
  closing_spread_away_odds INTEGER,
  closing_moneyline_home INTEGER,
  closing_moneyline_away INTEGER,
  closing_line_source TEXT,
  closing_line_observed_at TEXT,
  final_home_score INTEGER,
  final_away_score INTEGER,
  final_verified_at TEXT,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (prediction_id) REFERENCES rn_gameday_predictions(id)
);

CREATE TRIGGER IF NOT EXISTS trg_rn_predictions_no_update
BEFORE UPDATE ON rn_gameday_predictions
BEGIN
  SELECT RAISE(ABORT, 'Locked forecasts are immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_rn_predictions_no_delete
BEFORE DELETE ON rn_gameday_predictions
BEGIN
  SELECT RAISE(ABORT, 'Locked forecasts are immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_rn_forecast_details_no_update
BEFORE UPDATE ON rn_forecast_details
BEGIN
  SELECT RAISE(ABORT, 'Locked forecast details are immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_rn_forecast_details_no_delete
BEFORE DELETE ON rn_forecast_details
BEGIN
  SELECT RAISE(ABORT, 'Locked forecast details are immutable');
END;

CREATE TABLE IF NOT EXISTS rn_team_box_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  league_id TEXT NOT NULL,
  provider_game_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  team_name TEXT NOT NULL,
  opponent_id TEXT,
  opponent_name TEXT,
  game_date TEXT NOT NULL,
  starts_at TEXT,
  season TEXT,
  is_home INTEGER,
  completed INTEGER NOT NULL DEFAULT 1,
  overtime INTEGER NOT NULL DEFAULT 0,
  minutes REAL,
  points INTEGER,
  points_allowed INTEGER,
  fgm INTEGER,
  fga INTEGER,
  two_pm INTEGER,
  two_pa INTEGER,
  three_pm INTEGER,
  three_pa INTEGER,
  ftm INTEGER,
  fta INTEGER,
  orb INTEGER,
  drb INTEGER,
  trb INTEGER,
  assists INTEGER,
  steals INTEGER,
  blocks INTEGER,
  turnovers INTEGER,
  fouls INTEGER,
  possessions REAL,
  opp_possessions REAL,
  off_eff REAL,
  def_eff REAL,
  possession_formula_version TEXT NOT NULL,
  source_payload TEXT,
  retrieved_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (provider, league_id, provider_game_id, team_id)
);
CREATE INDEX IF NOT EXISTS idx_rn_boxscore_asof ON rn_team_box_scores (league_id, team_id, game_date);
CREATE INDEX IF NOT EXISTS idx_rn_boxscore_date ON rn_team_box_scores (league_id, game_date);

CREATE TABLE IF NOT EXISTS rn_chat_threads (
  id TEXT NOT NULL PRIMARY KEY,
  title TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'slate',
  league_id TEXT,
  game_id TEXT,
  calculation_id TEXT,
  context_summary_json TEXT,
  teams_json TEXT,
  season TEXT,
  memory_summary TEXT,
  usage_tokens INTEGER NOT NULL DEFAULT 0,
  usage_turns INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_rn_chat_threads_updated ON rn_chat_threads (updated_at);

CREATE TABLE IF NOT EXISTS rn_chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  tool_calls_json TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  interaction_id TEXT,
  model TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (thread_id) REFERENCES rn_chat_threads(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_rn_chat_messages_thread ON rn_chat_messages (thread_id, id);
`;

export function storageBackend() {
  return activeBackend || (process.env.DATABASE_URL ? 'mysql' : 'sqlite');
}

export function isStoreReady() {
  return migrationReady;
}

function useMysql() {
  return Boolean(process.env.DATABASE_URL);
}

function mysqlPool() {
  if (!pool) {
    pool = mysql.createPool({
      uri: process.env.DATABASE_URL,
      timezone: 'Z',
      waitForConnections: true,
      connectionLimit: 5,
      queueLimit: 40,
      enableKeepAlive: true
    });
  }
  return pool;
}

function getSqlite() {
  if (!sqliteDb) {
    throw Object.assign(new Error('SQLite durable storage is not initialized yet.'), { status: 503 });
  }
  return sqliteDb;
}

function jsonValue(value) { return typeof value === 'string' ? value : JSON.stringify(value); }
function dateOnly(iso) { return String(iso || '').slice(0, 10); }
function toSqlDate(iso) { return iso ? new Date(iso).toISOString().slice(0, 23).replace('T', ' ') : null; }
function toIsoDate(value) { return value ? new Date(value).toISOString() : null; }
function fromJson(value) {
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return null; }
  }
  return value;
}
function sha256(value) { return createHash('sha256').update(jsonValue(value)).digest('hex'); }

function isDuplicateError(error) {
  return error?.code === 'ER_DUP_ENTRY' || /UNIQUE constraint failed/i.test(String(error?.message || ''));
}

export async function ensureGameDaySchema() {
  if (migrationReady) return true;
  if (useMysql()) {
    const connection = mysqlPool();
    await connection.query('CREATE TABLE IF NOT EXISTS rn_schema_migrations (version VARCHAR(64) NOT NULL, applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY (version)) ENGINE=InnoDB');
    for (const [version, migrationPath] of migrationPaths) {
      const [applied] = await connection.execute('SELECT version FROM rn_schema_migrations WHERE version=?', [version]);
      if (applied.length) continue;
      const statements = (await readFile(migrationPath, 'utf8')).split(';').map(x => x.trim()).filter(Boolean);
      for (const statement of statements) await connection.query(statement);
      await connection.execute('INSERT INTO rn_schema_migrations(version) VALUES (?)', [version]);
    }
    await connection.query('SELECT 1');
    activeBackend = 'mysql';
    migrationReady = true;
    return true;
  }

  const dbPath = process.env.SQLITE_DB_PATH || defaultSqlitePath;
  if (dbPath !== ':memory:') {
    await mkdir(path.dirname(dbPath), { recursive: true });
  }
  sqliteDb = new DatabaseSync(dbPath);
  sqliteDb.exec('PRAGMA journal_mode = WAL;');
  sqliteDb.exec('PRAGMA foreign_keys = ON;');
  sqliteDb.exec(SQLITE_SCHEMA);
  const check = sqliteDb.prepare('SELECT version FROM rn_schema_migrations WHERE version = ?');
  const mark = sqliteDb.prepare('INSERT OR IGNORE INTO rn_schema_migrations (version) VALUES (?)');
  // Ensure additive migration 006 columns exist on pre-existing SQLite rn_chat_threads tables.
  const threadCols = new Set(sqliteDb.prepare('PRAGMA table_info(rn_chat_threads)').all().map(c => c.name));
  const addColIfMissing = (col, ddl) => { if (!threadCols.has(col)) sqliteDb.exec(`ALTER TABLE rn_chat_threads ADD COLUMN ${ddl}`); };
  addColIfMissing('teams_json', 'teams_json TEXT');
  addColIfMissing('season', 'season TEXT');
  addColIfMissing('memory_summary', 'memory_summary TEXT');
  addColIfMissing('usage_tokens', 'usage_tokens INTEGER NOT NULL DEFAULT 0');
  addColIfMissing('usage_turns', 'usage_turns INTEGER NOT NULL DEFAULT 0');
  for (const version of ['001_gameday', '002_v07_evidence', '003_v08_sqlite_parity', '004_stage1_forecast_logging', '005_stage2_box_scores_and_chat', '006_chat_intelligence_v2']) {
    if (!check.get(version)) mark.run(version);
  }
  // Seed canonical league rules & capability registry (7 leagues).
  const upsertLeague = sqliteDb.prepare(`INSERT INTO rn_league_configs
    (league_id,name,sport_key,regulation_minutes,periods,period_minutes,overtime_minutes,possession_formula_version,possession_formula,provider,capabilities_json,notes,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(league_id) DO UPDATE SET
      name=excluded.name, sport_key=excluded.sport_key, regulation_minutes=excluded.regulation_minutes,
      periods=excluded.periods, period_minutes=excluded.period_minutes, overtime_minutes=excluded.overtime_minutes,
      possession_formula_version=excluded.possession_formula_version, possession_formula=excluded.possession_formula,
      provider=excluded.provider, capabilities_json=excluded.capabilities_json, notes=excluded.notes, updated_at=excluded.updated_at`);
  const seededAt = new Date().toISOString();
  for (const cfg of listLeagueConfigs()) {
    upsertLeague.run(
      cfg.id, cfg.name, cfg.sportKey, cfg.regulationMinutes, cfg.periods, cfg.periodMinutes,
      cfg.overtimeMinutes, cfg.possessionFormulaVersion, cfg.possessionFormula, cfg.provider,
      JSON.stringify(cfg.capabilities), cfg.notes, seededAt
    );
  }
  // Register the immutable baseline model version if absent.
  sqliteDb.prepare(`INSERT OR IGNORE INTO rn_model_versions (version, model_name, formula_description, metadata)
    VALUES (?, ?, ?, ?)`).run(
    'opposing-stat-50-50-v1',
    'RAW NUMBERS Relational Matrix 50/50 Baseline',
    'Projected Stat = Offensive Stat - ((Offensive Stat - Opposing Defensive Allowance) / 2)',
    JSON.stringify({ immutable: true, coreEngine: 'opposing-stat-matrix' })
  );
  activeBackend = 'sqlite';
  migrationReady = true;
  return true;
}

export async function saveGames(games) {
  if (!Array.isArray(games) || !games.length) return;
  if (activeBackend === 'mysql') {
    const connection = mysqlPool();
    for (const game of games) {
      if (!game?.id || !game.sport || !game.retrievedAt) continue;
      const startsAt = game.startsAt || game.retrievedAt;
      await connection.execute(`INSERT INTO rn_gameday_games
        (provider,provider_game_id,sport,league,game_date,starts_at,status,retrieved_at,payload)
        VALUES (?,?,?,?,?,?,?,?,?)
        ON DUPLICATE KEY UPDATE league=VALUES(league),game_date=VALUES(game_date),starts_at=VALUES(starts_at),status=VALUES(status),retrieved_at=VALUES(retrieved_at),payload=VALUES(payload)`,
      [game.provider || 'SportsDataIO', String(game.id), game.sport, game.league || game.sport, game.requestedDate || dateOnly(startsAt), toSqlDate(startsAt), game.status || 'unknown', toSqlDate(game.retrievedAt), jsonValue(game)]);
    }
    return;
  }
  const stmt = getSqlite().prepare(`INSERT INTO rn_gameday_games
    (provider,provider_game_id,sport,league,game_date,starts_at,status,retrieved_at,payload)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(provider,provider_game_id) DO UPDATE SET
      league=excluded.league, game_date=excluded.game_date, starts_at=excluded.starts_at,
      status=excluded.status, retrieved_at=excluded.retrieved_at, payload=excluded.payload`);
  for (const game of games) {
    if (!game?.id || !game.sport || !game.retrievedAt) continue;
    const startsAt = game.startsAt || game.retrievedAt;
    stmt.run(
      game.provider || 'SportsDataIO',
      String(game.id),
      game.sport,
      game.league || game.sport,
      game.requestedDate || dateOnly(startsAt),
      toIsoDate(startsAt),
      game.status || 'unknown',
      toIsoDate(game.retrievedAt),
      jsonValue(game)
    );
  }
}

export async function gamesForDate(sport, date) {
  if (activeBackend === 'mysql') {
    const [rows] = await mysqlPool().execute('SELECT payload,retrieved_at FROM rn_gameday_games WHERE sport=? AND game_date=? ORDER BY starts_at,provider_game_id', [sport, date]);
    return rows.map(row => ({ ...fromJson(row.payload), retrievedAt: new Date(row.retrieved_at).toISOString() }));
  }
  const rows = getSqlite().prepare('SELECT payload,retrieved_at FROM rn_gameday_games WHERE sport=? AND game_date=? ORDER BY starts_at,provider_game_id').all(sport, date);
  return rows.map(row => ({ ...fromJson(row.payload), retrievedAt: toIsoDate(row.retrieved_at) }));
}

export async function getQuarterRadarGames(days = 60) {
  const windowDays = Math.max(7, Math.min(120, Number(days) || 60));
  const since = new Date(Date.now() - windowDays * 86400000).toISOString().slice(0, 10);
  if (activeBackend === 'mysql') {
    const [rows] = await mysqlPool().execute(
      "SELECT payload,retrieved_at FROM rn_gameday_games WHERE provider='ESPN Public Scoreboard' AND sport='nba' AND game_date>=? ORDER BY starts_at,provider_game_id",
      [since]
    );
    return rows.map(row => ({ ...fromJson(row.payload), retrievedAt: new Date(row.retrieved_at).toISOString() }));
  }
  const rows = getSqlite().prepare(
    "SELECT payload,retrieved_at FROM rn_gameday_games WHERE provider='ESPN Public Scoreboard' AND sport='nba' AND game_date>=? ORDER BY starts_at,provider_game_id"
  ).all(since);
  return rows.map(row => ({ ...fromJson(row.payload), retrievedAt: toIsoDate(row.retrieved_at) }));
}

export async function latestGame(provider, gameId) {
  if (activeBackend === 'mysql') {
    const [rows] = await mysqlPool().execute('SELECT payload FROM rn_gameday_games WHERE provider=? AND provider_game_id=? LIMIT 1', [provider, String(gameId)]);
    return rows.length ? fromJson(rows[0].payload) : null;
  }
  const row = getSqlite().prepare('SELECT payload FROM rn_gameday_games WHERE provider=? AND provider_game_id=? LIMIT 1').get(provider, String(gameId));
  return row ? fromJson(row.payload) : null;
}

export async function findLatestGameById(gameId) {
  if (activeBackend === 'mysql') {
    const [rows] = await mysqlPool().execute('SELECT payload FROM rn_gameday_games WHERE provider_game_id=? ORDER BY retrieved_at DESC LIMIT 1', [String(gameId)]);
    return rows.length ? fromJson(rows[0].payload) : null;
  }
  const row = getSqlite().prepare('SELECT payload FROM rn_gameday_games WHERE provider_game_id=? ORDER BY retrieved_at DESC LIMIT 1').get(String(gameId));
  return row ? fromJson(row.payload) : null;
}

export async function lockPrediction({ game, prediction, modelVersion, conference = null, matchupCategory = null, provenance = null, details = null, now = new Date() }) {
  if (!game?.id || game.status !== 'upcoming' || !game.startsAt || Date.parse(game.startsAt) <= now.getTime()) {
    throw Object.assign(new Error('Forecasts can only be locked for a verified upcoming game before its scheduled start.'), { status: 409 });
  }
  const homeScore = Number(prediction?.homeScore);
  const awayScore = Number(prediction?.awayScore);
  if (![homeScore, awayScore].every(x => Number.isFinite(x) && x >= 0)) {
    throw Object.assign(new Error('Forecast must include nonnegative projected scores for both home and away teams.'), { status: 400 });
  }
  const provider = game.provider || 'SportsDataIO';
  const leagueId = details?.leagueId || mapSportToLeagueId(game.sport) || String(game.sport || 'unknown');
  const immutable = {
    gameId: String(game.id),
    leagueId,
    homeTeam: game.homeTeam,
    awayTeam: game.awayTeam,
    homeScore,
    awayScore,
    total: homeScore + awayScore,
    margin: homeScore - awayScore,
    method: prediction.method,
    window: prediction.window || prediction.source?.window || 'season',
    source: prediction.source || null,
    modelVersion,
    lockedAt: now.toISOString()
  };
  const inputHash = sha256(immutable);
  const normDetails = details ? {
    leagueId,
    lineTotal: details.lineTotal ?? null,
    lineSpread: details.lineSpread ?? null,
    overOdds: details.overOdds ?? null,
    underOdds: details.underOdds ?? null,
    spreadHomeOdds: details.spreadHomeOdds ?? null,
    spreadAwayOdds: details.spreadAwayOdds ?? null,
    moneylineHome: details.moneylineHome ?? null,
    moneylineAway: details.moneylineAway ?? null,
    lineSource: details.lineSource ?? null,
    linePhase: details.linePhase ?? null,
    lineObservedAt: details.lineObservedAt ?? null,
    injurySnapshotCount: details.injurySnapshotCount ?? null,
    injuryCapturedAt: details.injuryCapturedAt ?? null,
    dataGaps: Array.isArray(details.dataGaps) ? [...new Set(details.dataGaps.filter(Boolean))] : [],
    inputs: details.inputs ?? null
  } : null;

  if (activeBackend === 'mysql') {
    const connection = await mysqlPool().getConnection();
    try {
      await connection.query('START TRANSACTION');
      const [result] = await connection.execute(`INSERT INTO rn_gameday_predictions
        (provider,provider_game_id,model_version,sport,league,conference,matchup_category,starts_at,locked_at,input_hash,prediction)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [
        provider, String(game.id), modelVersion, game.sport, game.league || game.sport, conference, matchupCategory,
        toSqlDate(game.startsAt), toSqlDate(now.toISOString()), inputHash, jsonValue(immutable)
      ]);
      if (provenance) {
        await connection.execute(`INSERT INTO rn_forecast_provenance
          (prediction_id,calculation_id,analysis_id,input_snapshot,simulation_seed,source_hash)
          VALUES (?,?,?,?,?,?)`, [
          result.insertId, provenance.calculationId || null, provenance.analysisId || null,
          jsonValue(provenance.inputSnapshot || immutable),
          provenance.simulationSeed == null ? null : String(provenance.simulationSeed),
          provenance.sourceHash || null
        ]);
      }
      if (normDetails) {
        await connection.execute(`INSERT INTO rn_forecast_details
          (prediction_id,league_id,line_total,line_spread,over_odds,under_odds,spread_home_odds,spread_away_odds,moneyline_home,moneyline_away,line_source,line_phase,line_observed_at,injury_snapshot_count,injury_captured_at,data_gaps_json,inputs_json)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
          result.insertId, normDetails.leagueId, normDetails.lineTotal, normDetails.lineSpread,
          normDetails.overOdds, normDetails.underOdds, normDetails.spreadHomeOdds, normDetails.spreadAwayOdds,
          normDetails.moneylineHome, normDetails.moneylineAway, normDetails.lineSource, normDetails.linePhase,
          normDetails.lineObservedAt ? toSqlDate(normDetails.lineObservedAt) : null,
          normDetails.injurySnapshotCount, normDetails.injuryCapturedAt ? toSqlDate(normDetails.injuryCapturedAt) : null,
          jsonValue(normDetails.dataGaps), normDetails.inputs ? jsonValue(normDetails.inputs) : null
        ]);
      }
      await connection.query('COMMIT');
      return { id: Number(result.insertId), prediction: immutable, inputHash, details: normDetails, provenance: provenance ? { calculationId: provenance.calculationId || null, analysisId: provenance.analysisId || null } : null };
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => {});
      if (isDuplicateError(error)) {
        throw Object.assign(new Error('An original forecast is already locked for this game and model version; it cannot be overwritten.'), { status: 409 });
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  const database = getSqlite();
  database.exec('BEGIN IMMEDIATE');
  try {
    const info = database.prepare(`INSERT INTO rn_gameday_predictions
      (provider,provider_game_id,model_version,sport,league,conference,matchup_category,starts_at,locked_at,input_hash,prediction)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      provider, String(game.id), modelVersion, game.sport, game.league || game.sport, conference, matchupCategory,
      toIsoDate(game.startsAt), now.toISOString(), inputHash, jsonValue(immutable)
    );
    const id = Number(info.lastInsertRowid);
    if (provenance) {
      database.prepare(`INSERT INTO rn_forecast_provenance
        (prediction_id,calculation_id,analysis_id,input_snapshot,simulation_seed,source_hash)
        VALUES (?,?,?,?,?,?)`).run(
        id, provenance.calculationId || null, provenance.analysisId || null,
        jsonValue(provenance.inputSnapshot || immutable),
        provenance.simulationSeed == null ? null : String(provenance.simulationSeed),
        provenance.sourceHash || null
      );
    }
    if (normDetails) {
      database.prepare(`INSERT INTO rn_forecast_details
        (prediction_id,league_id,line_total,line_spread,over_odds,under_odds,spread_home_odds,spread_away_odds,moneyline_home,moneyline_away,line_source,line_phase,line_observed_at,injury_snapshot_count,injury_captured_at,data_gaps_json,inputs_json)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, normDetails.leagueId, normDetails.lineTotal, normDetails.lineSpread,
        normDetails.overOdds, normDetails.underOdds, normDetails.spreadHomeOdds, normDetails.spreadAwayOdds,
        normDetails.moneylineHome, normDetails.moneylineAway, normDetails.lineSource, normDetails.linePhase,
        normDetails.lineObservedAt ? toIsoDate(normDetails.lineObservedAt) : null,
        normDetails.injurySnapshotCount, normDetails.injuryCapturedAt ? toIsoDate(normDetails.injuryCapturedAt) : null,
        jsonValue(normDetails.dataGaps), normDetails.inputs ? jsonValue(normDetails.inputs) : null
      );
    }
    database.exec('COMMIT');
    return { id, prediction: immutable, inputHash, details: normDetails, provenance: provenance ? { calculationId: provenance.calculationId || null, analysisId: provenance.analysisId || null } : null };
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch {}
    if (isDuplicateError(error)) {
      throw Object.assign(new Error('An original forecast is already locked for this game and model version; it cannot be overwritten.'), { status: 409 });
    }
    throw error;
  }
}

export async function predictionForGame(provider, gameId) {
  if (activeBackend === 'mysql') {
    const [rows] = await mysqlPool().execute(`SELECT id,model_version,prediction,locked_at FROM rn_gameday_predictions WHERE provider=? AND provider_game_id=? ORDER BY locked_at LIMIT 1`, [provider, String(gameId)]);
    return rows.length ? { id: Number(rows[0].id), modelVersion: rows[0].model_version, lockedAt: new Date(rows[0].locked_at).toISOString(), ...fromJson(rows[0].prediction) } : null;
  }
  const row = getSqlite().prepare(`SELECT id,model_version,prediction,locked_at FROM rn_gameday_predictions WHERE provider=? AND provider_game_id=? ORDER BY locked_at LIMIT 1`).get(provider, String(gameId));
  return row ? { id: Number(row.id), modelVersion: row.model_version, lockedAt: toIsoDate(row.locked_at), ...fromJson(row.prediction) } : null;
}

export async function predictionsForGames(provider, gameIds) {
  const ids = [...new Set(gameIds.map(String).filter(Boolean))];
  if (!ids.length) return {};
  const placeholders = ids.map(() => '?').join(',');
  if (activeBackend === 'mysql') {
    const [rows] = await mysqlPool().execute(`SELECT id,provider_game_id,model_version,prediction,locked_at FROM rn_gameday_predictions WHERE provider=? AND provider_game_id IN (${placeholders}) ORDER BY locked_at`, [provider, ...ids]);
    return Object.fromEntries(rows.map(row => [row.provider_game_id, { id: Number(row.id), modelVersion: row.model_version, lockedAt: new Date(row.locked_at).toISOString(), ...fromJson(row.prediction) }]));
  }
  const rows = getSqlite().prepare(`SELECT id,provider_game_id,model_version,prediction,locked_at FROM rn_gameday_predictions WHERE provider=? AND provider_game_id IN (${placeholders}) ORDER BY locked_at`).all(provider, ...ids);
  return Object.fromEntries(rows.map(row => [row.provider_game_id, { id: Number(row.id), modelVersion: row.model_version, lockedAt: toIsoDate(row.locked_at), ...fromJson(row.prediction) }]));
}

export async function saveSnapshot({ game, checkpoint, detail = null, pregame = null, intelligence = null, now = new Date() }) {
  if (!game?.id || !checkpoint?.key) return { saved: false, reason: 'no-checkpoint' };
  const targetMin = Number(checkpoint.targetElapsedMinutes);
  const obsMin = Number(checkpoint.observedElapsedMinutes);
  if (String(checkpoint.key).startsWith('reg-') && Number.isFinite(targetMin) && Number.isFinite(obsMin) && Math.abs(obsMin - targetMin) > 1.0) {
    return { saved: false, reason: 'checkpoint-drift-too-large', checkpoint: checkpoint.key };
  }
  const payload = { game, checkpoint, detail, pregamePrediction: pregame, liveIntelligence: intelligence, source: { provider: game.provider, retrievedAt: game.retrievedAt } };
  const rawHomeScore = game.homeTeam?.score;
  const rawAwayScore = game.awayTeam?.score;
  const homeScore = rawHomeScore !== null && rawHomeScore !== undefined && Number.isInteger(Number(rawHomeScore)) ? Number(rawHomeScore) : null;
  const awayScore = rawAwayScore !== null && rawAwayScore !== undefined && Number.isInteger(Number(rawAwayScore)) ? Number(rawAwayScore) : null;
  const provider = game.provider || 'SportsDataIO';
  if (activeBackend === 'mysql') {
    const [result] = await mysqlPool().execute(`INSERT IGNORE INTO rn_gameday_snapshots
      (provider,provider_game_id,checkpoint_key,target_elapsed_minutes,observed_elapsed_minutes,captured_at,home_score,away_score,payload)
      VALUES (?,?,?,?,?,?,?,?,?)`, [
      provider, String(game.id), checkpoint.key, checkpoint.targetElapsedMinutes,
      checkpoint.observedElapsedMinutes, toSqlDate(now.toISOString()), homeScore, awayScore, jsonValue(payload)
    ]);
    return { saved: result.affectedRows === 1, checkpoint: checkpoint.key };
  }
  const info = getSqlite().prepare(`INSERT OR IGNORE INTO rn_gameday_snapshots
    (provider,provider_game_id,checkpoint_key,target_elapsed_minutes,observed_elapsed_minutes,captured_at,home_score,away_score,payload)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(
    provider, String(game.id), checkpoint.key, checkpoint.targetElapsedMinutes,
    checkpoint.observedElapsedMinutes, now.toISOString(), homeScore, awayScore, jsonValue(payload)
  );
  return { saved: Number(info.changes) === 1, checkpoint: checkpoint.key };
}

export async function snapshotsForGame(provider, gameId) {
  if (activeBackend === 'mysql') {
    const [rows] = await mysqlPool().execute('SELECT payload,captured_at FROM rn_gameday_snapshots WHERE provider=? AND provider_game_id=? ORDER BY observed_elapsed_minutes,captured_at', [provider, String(gameId)]);
    return rows.map(row => ({ ...fromJson(row.payload), capturedAt: new Date(row.captured_at).toISOString() }));
  }
  const rows = getSqlite().prepare('SELECT payload,captured_at,observed_elapsed_minutes,home_score,away_score,checkpoint_key FROM rn_gameday_snapshots WHERE provider=? AND provider_game_id=? ORDER BY observed_elapsed_minutes,captured_at').all(provider, String(gameId));
  return rows.map(row => ({
    ...fromJson(row.payload),
    checkpointKey: row.checkpoint_key,
    elapsedMinutes: row.observed_elapsed_minutes,
    combinedScore: row.home_score !== null && row.away_score !== null ? Number(row.home_score) + Number(row.away_score) : null,
    homeScore: row.home_score,
    awayScore: row.away_score,
    capturedAt: toIsoDate(row.captured_at)
  }));
}

export async function settleFinal(game, now = new Date()) {
  if (
    game?.status !== 'final' ||
    game.homeTeam?.score === null || game.homeTeam?.score === undefined ||
    game.awayTeam?.score === null || game.awayTeam?.score === undefined ||
    !Number.isInteger(Number(game.homeTeam.score)) ||
    !Number.isInteger(Number(game.awayTeam.score))
  ) {
    return { settled: false, reason: 'verified-final-score-unavailable' };
  }
  const provider = game.provider || 'SportsDataIO';
  const home = Number(game.homeTeam.score);
  const away = Number(game.awayTeam.score);

  if (activeBackend === 'mysql') {
    const [predictions] = await mysqlPool().execute('SELECT id FROM rn_gameday_predictions WHERE provider=? AND provider_game_id=? ORDER BY locked_at', [provider, String(game.id)]);
    let settled = 0;
    for (const prediction of predictions) {
      const [result] = await mysqlPool().execute(`INSERT IGNORE INTO rn_gameday_results
        (provider,provider_game_id,prediction_id,verified_at,final_home_score,final_away_score,source_payload)
        VALUES (?,?,?,?,?,?,?)`, [provider, String(game.id), prediction.id, toSqlDate(now.toISOString()), home, away, jsonValue(game)]);
      settled += Number(result.affectedRows === 1);
    }
    return { settled: settled > 0, predictions: predictions.length, newlySettled: settled };
  }

  const database = getSqlite();
  const predictions = database.prepare('SELECT id FROM rn_gameday_predictions WHERE provider=? AND provider_game_id=? ORDER BY locked_at').all(provider, String(game.id));
  const insert = database.prepare(`INSERT OR IGNORE INTO rn_gameday_results
    (provider,provider_game_id,prediction_id,verified_at,final_home_score,final_away_score,source_payload)
    VALUES (?,?,?,?,?,?,?)`);
  let settled = 0;
  for (const prediction of predictions) {
    const info = insert.run(provider, String(game.id), prediction.id, now.toISOString(), home, away, jsonValue(game));
    settled += Number(Number(info.changes) === 1);
  }
  return { settled: settled > 0, predictions: predictions.length, newlySettled: settled };
}

export async function validationRows({ sport = null, limit = 10 } = {}) {
  const safeLimit = [10, 50, 100, 500, 1000].includes(Number(limit)) ? Number(limit) : 10;
  let query = `SELECT p.id,p.sport,p.league,p.conference,p.matchup_category,p.model_version,p.prediction,p.locked_at,
      r.final_home_score,r.final_away_score,r.verified_at
    FROM rn_gameday_predictions p JOIN rn_gameday_results r ON r.prediction_id=p.id`;
  const params = [];
  if (sport) { query += ' WHERE p.sport=?'; params.push(sport); }
  query += ` ORDER BY p.locked_at DESC LIMIT ${safeLimit}`;

  const rawRows = activeBackend === 'mysql'
    ? (await mysqlPool().execute(query, params))[0]
    : getSqlite().prepare(query).all(...params);

  return rawRows.map(row => {
    const pred = fromJson(row.prediction) || {};
    return {
      sport: row.sport,
      league: row.league,
      conference: row.conference,
      matchupCategory: row.matchup_category,
      modelVersion: row.model_version,
      window: pred.window || pred.source?.window || 'season',
      prediction: pred,
      actual: { homeScore: Number(row.final_home_score), awayScore: Number(row.final_away_score), verifiedAt: toIsoDate(row.verified_at) }
    };
  });
}

export async function createExperiment({ name, baselineVersion, candidate, referenceSnapshot = null }) {
  if (typeof name !== 'string' || !name.trim() || name.length > 160) {
    throw Object.assign(new Error('Experiment name is required and must be at most 160 characters.'), { status: 400 });
  }
  if (activeBackend === 'mysql') {
    const [result] = await mysqlPool().execute(`INSERT INTO rn_formula_experiments
      (experiment_name,baseline_version,candidate_config,reference_snapshot,status)
      VALUES (?,?,?,?, 'draft')`, [name.trim(), baselineVersion, jsonValue(candidate), referenceSnapshot ? jsonValue(referenceSnapshot) : null]);
    return { id: Number(result.insertId), status: 'draft', promotion: 'not-promoted' };
  }
  const info = getSqlite().prepare(`INSERT INTO rn_formula_experiments
    (experiment_name,baseline_version,candidate_config,reference_snapshot,status)
    VALUES (?,?,?,?, 'draft')`).run(name.trim(), baselineVersion, jsonValue(candidate), referenceSnapshot ? jsonValue(referenceSnapshot) : null);
  return { id: Number(info.lastInsertRowid), status: 'draft', promotion: 'not-promoted' };
}

export async function getExperimentById(id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId < 1) return null;
  const query = 'SELECT id,experiment_name,baseline_version,candidate_config,reference_snapshot,evaluation_json,evaluation_sample_size,status,created_at,evaluated_at FROM rn_formula_experiments WHERE id=? LIMIT 1';
  const row = activeBackend === 'mysql'
    ? (await mysqlPool().execute(query, [numId]))[0]?.[0]
    : getSqlite().prepare(query).get(numId);
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.experiment_name,
    baselineVersion: row.baseline_version,
    candidate: fromJson(row.candidate_config),
    reference: fromJson(row.reference_snapshot),
    evaluation: fromJson(row.evaluation_json),
    sampleSize: Number(row.evaluation_sample_size),
    status: row.status,
    createdAt: toIsoDate(row.created_at),
    evaluatedAt: row.evaluated_at ? toIsoDate(row.evaluated_at) : null
  };
}

export async function recordExperimentEvaluation(id, evaluation) {
  const sampleSize = Number(evaluation?.sampleSize || 0);
  const status = sampleSize > 0 ? 'evaluated-not-promoted' : 'insufficient-data';
  if (activeBackend === 'mysql') {
    const [result] = await mysqlPool().execute(`UPDATE rn_formula_experiments SET evaluation_json=?,evaluation_sample_size=?,status=?,evaluated_at=CURRENT_TIMESTAMP(3) WHERE id=?`,
      [jsonValue(evaluation), sampleSize, status, Number(id)]);
    return { updated: result.affectedRows === 1, promoted: false, status };
  }
  const info = getSqlite().prepare(`UPDATE rn_formula_experiments SET evaluation_json=?,evaluation_sample_size=?,status=?,evaluated_at=? WHERE id=?`)
    .run(jsonValue(evaluation), sampleSize, status, new Date().toISOString(), Number(id));
  return { updated: Number(info.changes) === 1, promoted: false, status };
}

export async function listExperiments() {
  const query = 'SELECT id,experiment_name,baseline_version,candidate_config,reference_snapshot,evaluation_json,evaluation_sample_size,status,created_at,evaluated_at FROM rn_formula_experiments ORDER BY created_at DESC LIMIT 100';
  const rows = activeBackend === 'mysql'
    ? (await mysqlPool().execute(query))[0]
    : getSqlite().prepare(query).all();
  return rows.map(row => ({
    id: Number(row.id),
    name: row.experiment_name,
    baselineVersion: row.baseline_version,
    candidate: fromJson(row.candidate_config),
    reference: fromJson(row.reference_snapshot),
    evaluation: fromJson(row.evaluation_json),
    sampleSize: Number(row.evaluation_sample_size),
    status: row.status,
    createdAt: toIsoDate(row.created_at),
    evaluatedAt: row.evaluated_at ? toIsoDate(row.evaluated_at) : null
  }));
}

export async function saveAnalysisPacket({ calculationId, result, modelVersion = 'opposing-stat-50-50-v1' }) {
  if (!calculationId || !result?.sport) throw Object.assign(new Error('A calculation ID and completed result are required.'), { status: 400 });
  const packet = { calculationId, result, provenance: { provider: result.provider || null, season: result.season || null, modelVersion } };
  const inputHash = sha256(packet);

  if (activeBackend === 'mysql') {
    const connection = mysqlPool();
    const [existing] = await connection.execute('SELECT id,input_hash FROM rn_analysis_packets WHERE calculation_id=? LIMIT 1', [calculationId]);
    if (existing.length && existing[0].input_hash !== inputHash) throw Object.assign(new Error('The calculation ID is immutable and cannot be associated with a different evidence packet.'), { status: 409 });
    if (!existing.length) await connection.execute(`INSERT INTO rn_analysis_packets
      (calculation_id,sport,season,provider,model_version,input_hash,packet)
      VALUES (?,?,?,?,?,?,?)`, [calculationId, result.sport, result.season || null, result.provider || null, modelVersion, inputHash, jsonValue(packet)]);
    const [rows] = await connection.execute('SELECT id FROM rn_analysis_packets WHERE calculation_id=?', [calculationId]);
    const analysisId = Number(rows[0].id);
    for (const researchWindow of ['season', 'last5', 'last3']) {
      const simulation = result.windows?.[researchWindow]?.monteCarlo;
      if (!simulation) continue;
      await connection.execute(`INSERT IGNORE INTO rn_simulation_packets
        (analysis_id,research_window,simulation_version,seed,trials,packet)
        VALUES (?,?,?,?,?,?)`,
      [analysisId, researchWindow, simulation.version || 'unknown', simulation.seed == null ? null : String(simulation.seed), Number(simulation.trials || 0), jsonValue(simulation)]);
    }
    return { analysisId, calculationId, inputHash };
  }

  const database = getSqlite();
  const existing = database.prepare('SELECT id,input_hash FROM rn_analysis_packets WHERE calculation_id=? LIMIT 1').get(calculationId);
  if (existing && existing.input_hash !== inputHash) {
    throw Object.assign(new Error('The calculation ID is immutable and cannot be associated with a different evidence packet.'), { status: 409 });
  }
  if (!existing) {
    database.prepare(`INSERT INTO rn_analysis_packets
      (calculation_id,sport,season,provider,model_version,input_hash,packet)
      VALUES (?,?,?,?,?,?,?)`).run(calculationId, result.sport, result.season || null, result.provider || null, modelVersion, inputHash, jsonValue(packet));
  }
  const row = database.prepare('SELECT id FROM rn_analysis_packets WHERE calculation_id=?').get(calculationId);
  const analysisId = Number(row.id);
  const insertSim = database.prepare(`INSERT OR IGNORE INTO rn_simulation_packets
    (analysis_id,research_window,simulation_version,seed,trials,packet)
    VALUES (?,?,?,?,?,?)`);
  for (const researchWindow of ['season', 'last5', 'last3']) {
    const simulation = result.windows?.[researchWindow]?.monteCarlo;
    if (!simulation) continue;
    insertSim.run(analysisId, researchWindow, simulation.version || 'unknown', simulation.seed == null ? null : String(simulation.seed), Number(simulation.trials || 0), jsonValue(simulation));
  }
  return { analysisId, calculationId, inputHash };
}

export async function analysisPacket(calculationId) {
  if (activeBackend === 'mysql') {
    const [rows] = await mysqlPool().execute('SELECT id,calculation_id,model_version,input_hash,packet,created_at FROM rn_analysis_packets WHERE calculation_id=? LIMIT 1', [calculationId]);
    if (!rows.length) return null;
    const row = rows[0];
    const [simulations] = await mysqlPool().execute('SELECT research_window,simulation_version,seed,trials,packet FROM rn_simulation_packets WHERE analysis_id=? ORDER BY research_window', [row.id]);
    return { id: Number(row.id), calculationId: row.calculation_id, modelVersion: row.model_version, inputHash: row.input_hash, packet: fromJson(row.packet), simulations: simulations.map(item => ({ window: item.research_window, version: item.simulation_version, seed: item.seed == null ? null : Number(item.seed), trials: Number(item.trials), packet: fromJson(item.packet) })), createdAt: new Date(row.created_at).toISOString() };
  }
  const database = getSqlite();
  const row = database.prepare('SELECT id,calculation_id,model_version,input_hash,packet,created_at FROM rn_analysis_packets WHERE calculation_id=? LIMIT 1').get(calculationId);
  if (!row) return null;
  const simulations = database.prepare('SELECT research_window,simulation_version,seed,trials,packet FROM rn_simulation_packets WHERE analysis_id=? ORDER BY research_window').all(row.id);
  return { id: Number(row.id), calculationId: row.calculation_id, modelVersion: row.model_version, inputHash: row.input_hash, packet: fromJson(row.packet), simulations: simulations.map(item => ({ window: item.research_window, version: item.simulation_version, seed: item.seed == null ? null : Number(item.seed), trials: Number(item.trials), packet: fromJson(item.packet) })), createdAt: toIsoDate(row.created_at) };
}

export async function saveAiReport({ calculationId, researchWindow, model, evidence, report = null, status = 'available', errorMessage = null }) {
  const analysis = await analysisPacket(calculationId);
  if (!analysis) throw Object.assign(new Error('Analysis packet is not persisted; calculate the matchup again.'), { status: 404 });
  if (activeBackend === 'mysql') {
    const [result] = await mysqlPool().execute(`INSERT INTO rn_ai_reports
      (analysis_id,research_window,model,evidence_hash,evidence,report,status,error_message)
      VALUES (?,?,?,?,?,?,?,?)`, [analysis.id, researchWindow, model, sha256(evidence), jsonValue(evidence), report ? jsonValue(report) : null, status, errorMessage]);
    return { id: Number(result.insertId), analysisId: analysis.id, researchWindow, model, status };
  }
  const info = getSqlite().prepare(`INSERT INTO rn_ai_reports
    (analysis_id,research_window,model,evidence_hash,evidence,report,status,error_message)
    VALUES (?,?,?,?,?,?,?,?)`).run(analysis.id, researchWindow, model, sha256(evidence), jsonValue(evidence), report ? jsonValue(report) : null, status, errorMessage);
  return { id: Number(info.lastInsertRowid), analysisId: analysis.id, researchWindow, model, status };
}

export async function aiReportsForAnalysis(calculationId) {
  const analysis = await analysisPacket(calculationId);
  if (!analysis) return [];
  const query = 'SELECT id,research_window,model,evidence_hash,evidence,report,status,error_message,created_at FROM rn_ai_reports WHERE analysis_id=? ORDER BY created_at DESC';
  const rows = activeBackend === 'mysql'
    ? (await mysqlPool().execute(query, [analysis.id]))[0]
    : getSqlite().prepare(query).all(analysis.id);
  return rows.map(row => ({ id: Number(row.id), window: row.research_window, model: row.model, evidenceHash: row.evidence_hash, evidence: fromJson(row.evidence), report: fromJson(row.report), status: row.status, error: row.error_message, createdAt: toIsoDate(row.created_at) }));
}

// =========================================================================
// Stage 1 — Append-Only Market Lines, Pregame Injury Snapshots, Addenda
// =========================================================================
export async function getStoredLeagueConfigs() {
  if (activeBackend === 'mysql') {
    const [rows] = await mysqlPool().execute('SELECT * FROM rn_league_configs ORDER BY league_id');
    return rows.map(r => ({
      id: r.league_id, name: r.name, sportKey: r.sport_key,
      regulationMinutes: Number(r.regulation_minutes), periods: Number(r.periods),
      periodMinutes: Number(r.period_minutes), overtimeMinutes: Number(r.overtime_minutes),
      possessionFormulaVersion: r.possession_formula_version, possessionFormula: r.possession_formula,
      provider: r.provider, capabilities: fromJson(r.capabilities_json) || {}, notes: r.notes
    }));
  }
  const rows = getSqlite().prepare('SELECT * FROM rn_league_configs ORDER BY league_id').all();
  return rows.map(r => ({
    id: r.league_id, name: r.name, sportKey: r.sport_key,
    regulationMinutes: Number(r.regulation_minutes), periods: Number(r.periods),
    periodMinutes: Number(r.period_minutes), overtimeMinutes: Number(r.overtime_minutes),
    possessionFormulaVersion: r.possession_formula_version, possessionFormula: r.possession_formula,
    provider: r.provider, capabilities: fromJson(r.capabilities_json) || {}, notes: r.notes
  }));
}

export async function saveMarketLines(lines = []) {
  if (!Array.isArray(lines) || !lines.length) return { inserted: 0, skipped: 0 };
  let inserted = 0;
  let skipped = 0;
  if (activeBackend === 'mysql') {
    const connection = mysqlPool();
    for (const l of lines) {
      if (!l?.provider || !l.leagueId || !l.gameId || !l.marketType || !l.phase || !l.observedAt) { skipped++; continue; }
      const [res] = await connection.execute(`INSERT IGNORE INTO rn_market_lines
        (provider,league_id,provider_game_id,sportsbook,market_type,phase,line_value,side_a_odds,side_b_odds,details,observed_at,source_payload)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, [
        l.provider, l.leagueId, String(l.gameId), l.sportsbook || null, l.marketType, l.phase,
        l.lineValue ?? null, l.sideAOdds ?? null, l.sideBOdds ?? null, l.details || null,
        toSqlDate(l.observedAt), l.sourcePayload ? jsonValue(l.sourcePayload) : null
      ]);
      if (res.affectedRows === 1) inserted++; else skipped++;
    }
    return { inserted, skipped };
  }
  const stmt = getSqlite().prepare(`INSERT OR IGNORE INTO rn_market_lines
    (provider,league_id,provider_game_id,sportsbook,market_type,phase,line_value,side_a_odds,side_b_odds,details,observed_at,source_payload)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const l of lines) {
    if (!l?.provider || !l.leagueId || !l.gameId || !l.marketType || !l.phase || !l.observedAt) { skipped++; continue; }
    const info = stmt.run(
      l.provider, l.leagueId, String(l.gameId), l.sportsbook || null, l.marketType, l.phase,
      l.lineValue ?? null, l.sideAOdds ?? null, l.sideBOdds ?? null, l.details || null,
      toIsoDate(l.observedAt), l.sourcePayload ? jsonValue(l.sourcePayload) : null
    );
    if (Number(info.changes) === 1) inserted++; else skipped++;
  }
  return { inserted, skipped };
}

export async function marketLinesForGame(provider, leagueId, gameId) {
  const query = `SELECT provider,league_id,provider_game_id,sportsbook,market_type,phase,line_value,side_a_odds,side_b_odds,details,observed_at
    FROM rn_market_lines WHERE provider=? AND league_id=? AND provider_game_id=? ORDER BY observed_at ASC`;
  const rows = activeBackend === 'mysql'
    ? (await mysqlPool().execute(query, [provider, leagueId, String(gameId)]))[0]
    : getSqlite().prepare(query).all(provider, leagueId, String(gameId));
  return rows.map(r => ({
    provider: r.provider, leagueId: r.league_id, gameId: r.provider_game_id,
    sportsbook: r.sportsbook, marketType: r.market_type, phase: r.phase,
    lineValue: r.line_value === null ? null : Number(r.line_value),
    sideAOdds: r.side_a_odds === null ? null : Number(r.side_a_odds),
    sideBOdds: r.side_b_odds === null ? null : Number(r.side_b_odds),
    details: r.details, observedAt: toIsoDate(r.observed_at)
  }));
}

export async function saveInjurySnapshots(snapshots = []) {
  if (!Array.isArray(snapshots) || !snapshots.length) return { inserted: 0, rejectedPostTipoff: 0, skipped: 0 };
  let inserted = 0;
  let rejectedPostTipoff = 0;
  let skipped = 0;
  const isPostTip = s => s.startsAt && s.capturedAt && Date.parse(s.capturedAt) >= Date.parse(s.startsAt);
  if (activeBackend === 'mysql') {
    const connection = mysqlPool();
    for (const s of snapshots) {
      if (!s?.provider || !s.leagueId || !s.gameId || !s.playerId || !s.capturedAt) { skipped++; continue; }
      if (isPostTip(s)) { rejectedPostTipoff++; continue; }
      const [res] = await connection.execute(`INSERT IGNORE INTO rn_injury_snapshots
        (provider,league_id,provider_game_id,team_id,team_name,player_id,player_name,status,detail,starts_at,captured_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [
        s.provider, s.leagueId, String(s.gameId), s.teamId ? String(s.teamId) : null, s.teamName || null,
        String(s.playerId), s.playerName || null, s.status || null, s.detail || null,
        s.startsAt ? toSqlDate(s.startsAt) : null, toSqlDate(s.capturedAt)
      ]);
      if (res.affectedRows === 1) inserted++; else skipped++;
    }
    return { inserted, rejectedPostTipoff, skipped };
  }
  const stmt = getSqlite().prepare(`INSERT OR IGNORE INTO rn_injury_snapshots
    (provider,league_id,provider_game_id,team_id,team_name,player_id,player_name,status,detail,starts_at,captured_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  for (const s of snapshots) {
    if (!s?.provider || !s.leagueId || !s.gameId || !s.playerId || !s.capturedAt) { skipped++; continue; }
    if (isPostTip(s)) { rejectedPostTipoff++; continue; }
    const info = stmt.run(
      s.provider, s.leagueId, String(s.gameId), s.teamId ? String(s.teamId) : null, s.teamName || null,
      String(s.playerId), s.playerName || null, s.status || null, s.detail || null,
      s.startsAt ? toIsoDate(s.startsAt) : null, toIsoDate(s.capturedAt)
    );
    if (Number(info.changes) === 1) inserted++; else skipped++;
  }
  return { inserted, rejectedPostTipoff, skipped };
}

export async function injurySnapshotsForGame(provider, leagueId, gameId) {
  const query = `SELECT provider,league_id,provider_game_id,team_id,team_name,player_id,player_name,status,detail,starts_at,captured_at
    FROM rn_injury_snapshots WHERE provider=? AND league_id=? AND provider_game_id=? ORDER BY captured_at DESC, team_name, player_name`;
  const rows = activeBackend === 'mysql'
    ? (await mysqlPool().execute(query, [provider, leagueId, String(gameId)]))[0]
    : getSqlite().prepare(query).all(provider, leagueId, String(gameId));
  return rows.map(r => ({
    provider: r.provider, leagueId: r.league_id, gameId: r.provider_game_id,
    teamId: r.team_id, teamName: r.team_name, playerId: r.player_id, playerName: r.player_name,
    status: r.status, detail: r.detail,
    startsAt: r.starts_at ? toIsoDate(r.starts_at) : null,
    capturedAt: toIsoDate(r.captured_at)
  }));
}

export async function recordForecastClosingAddendum({
  predictionId,
  closingTotal = null,
  closingSpread = null,
  closingOverOdds = null,
  closingUnderOdds = null,
  closingSpreadHomeOdds = null,
  closingSpreadAwayOdds = null,
  closingMoneylineHome = null,
  closingMoneylineAway = null,
  closingLineSource = null,
  closingLineObservedAt = null,
  finalHomeScore = null,
  finalAwayScore = null,
  finalVerifiedAt = null
}) {
  const id = Number(predictionId);
  if (!Number.isInteger(id) || id < 1) throw Object.assign(new Error('Valid predictionId is required.'), { status: 400 });
  const nowIso = new Date().toISOString();
  const hasFinal = finalHomeScore !== null && finalAwayScore !== null;
  if (hasFinal && (!Number.isInteger(Number(finalHomeScore)) || !Number.isInteger(Number(finalAwayScore)) || Number(finalHomeScore) < 0 || Number(finalAwayScore) < 0)) {
    throw Object.assign(new Error('Final scores must be nonnegative integers.'), { status: 400 });
  }

  if (activeBackend === 'mysql') {
    await mysqlPool().execute(`INSERT INTO rn_forecast_closing_addenda
      (prediction_id,closing_total,closing_spread,closing_over_odds,closing_under_odds,closing_spread_home_odds,closing_spread_away_odds,closing_moneyline_home,closing_moneyline_away,closing_line_source,closing_line_observed_at,final_home_score,final_away_score,final_verified_at,recorded_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE
        closing_total=COALESCE(VALUES(closing_total),closing_total),
        closing_spread=COALESCE(VALUES(closing_spread),closing_spread),
        closing_over_odds=COALESCE(VALUES(closing_over_odds),closing_over_odds),
        closing_under_odds=COALESCE(VALUES(closing_under_odds),closing_under_odds),
        closing_spread_home_odds=COALESCE(VALUES(closing_spread_home_odds),closing_spread_home_odds),
        closing_spread_away_odds=COALESCE(VALUES(closing_spread_away_odds),closing_spread_away_odds),
        closing_moneyline_home=COALESCE(VALUES(closing_moneyline_home),closing_moneyline_home),
        closing_moneyline_away=COALESCE(VALUES(closing_moneyline_away),closing_moneyline_away),
        closing_line_source=COALESCE(VALUES(closing_line_source),closing_line_source),
        closing_line_observed_at=COALESCE(VALUES(closing_line_observed_at),closing_line_observed_at),
        final_home_score=COALESCE(VALUES(final_home_score),final_home_score),
        final_away_score=COALESCE(VALUES(final_away_score),final_away_score),
        final_verified_at=COALESCE(VALUES(final_verified_at),final_verified_at),
        updated_at=VALUES(updated_at)`, [
      id, closingTotal, closingSpread, closingOverOdds, closingUnderOdds,
      closingSpreadHomeOdds, closingSpreadAwayOdds, closingMoneylineHome, closingMoneylineAway,
      closingLineSource, closingLineObservedAt ? toSqlDate(closingLineObservedAt) : null,
      hasFinal ? Number(finalHomeScore) : null, hasFinal ? Number(finalAwayScore) : null,
      hasFinal ? toSqlDate(finalVerifiedAt || nowIso) : null, toSqlDate(nowIso), toSqlDate(nowIso)
    ]);
    return { predictionId: id, updatedAt: nowIso, originalModified: false };
  }

  getSqlite().prepare(`INSERT INTO rn_forecast_closing_addenda
    (prediction_id,closing_total,closing_spread,closing_over_odds,closing_under_odds,closing_spread_home_odds,closing_spread_away_odds,closing_moneyline_home,closing_moneyline_away,closing_line_source,closing_line_observed_at,final_home_score,final_away_score,final_verified_at,recorded_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(prediction_id) DO UPDATE SET
      closing_total=COALESCE(excluded.closing_total,closing_total),
      closing_spread=COALESCE(excluded.closing_spread,closing_spread),
      closing_over_odds=COALESCE(excluded.closing_over_odds,closing_over_odds),
      closing_under_odds=COALESCE(excluded.closing_under_odds,closing_under_odds),
      closing_spread_home_odds=COALESCE(excluded.closing_spread_home_odds,closing_spread_home_odds),
      closing_spread_away_odds=COALESCE(excluded.closing_spread_away_odds,closing_spread_away_odds),
      closing_moneyline_home=COALESCE(excluded.closing_moneyline_home,closing_moneyline_home),
      closing_moneyline_away=COALESCE(excluded.closing_moneyline_away,closing_moneyline_away),
      closing_line_source=COALESCE(excluded.closing_line_source,closing_line_source),
      closing_line_observed_at=COALESCE(excluded.closing_line_observed_at,closing_line_observed_at),
      final_home_score=COALESCE(excluded.final_home_score,final_home_score),
      final_away_score=COALESCE(excluded.final_away_score,final_away_score),
      final_verified_at=COALESCE(excluded.final_verified_at,final_verified_at),
      updated_at=excluded.updated_at`).run(
    id, closingTotal, closingSpread, closingOverOdds, closingUnderOdds,
    closingSpreadHomeOdds, closingSpreadAwayOdds, closingMoneylineHome, closingMoneylineAway,
    closingLineSource, closingLineObservedAt ? toIsoDate(closingLineObservedAt) : null,
    hasFinal ? Number(finalHomeScore) : null, hasFinal ? Number(finalAwayScore) : null,
    hasFinal ? toIsoDate(finalVerifiedAt || nowIso) : null, nowIso, nowIso
  );
  return { predictionId: id, updatedAt: nowIso, originalModified: false };
}

export async function listLockedForecasts({ leagueId = null, limit = 50 } = {}) {
  const safeLimit = Math.max(1, Math.min(500, Number.isInteger(Number(limit)) ? Number(limit) : 50));
  const params = [];
  let where = '';
  if (leagueId) {
    where = 'WHERE COALESCE(d.league_id, p.sport) = ?';
    params.push(String(leagueId));
  }
  const query = `SELECT
      p.id, p.provider, p.provider_game_id, p.model_version, p.sport, p.league,
      p.starts_at, p.locked_at, p.input_hash, p.prediction,
      d.league_id AS detail_league_id, d.line_total, d.line_spread, d.over_odds, d.under_odds,
      d.spread_home_odds, d.spread_away_odds, d.moneyline_home, d.moneyline_away,
      d.line_source, d.line_phase, d.line_observed_at, d.injury_snapshot_count, d.injury_captured_at, d.data_gaps_json,
      a.closing_total, a.closing_spread, a.closing_over_odds, a.closing_under_odds,
      a.closing_spread_home_odds, a.closing_spread_away_odds, a.closing_moneyline_home, a.closing_moneyline_away,
      a.closing_line_source, a.closing_line_observed_at, a.final_home_score, a.final_away_score, a.final_verified_at,
      r.final_home_score AS settled_home_score, r.final_away_score AS settled_away_score, r.verified_at AS settled_verified_at
    FROM rn_gameday_predictions p
    LEFT JOIN rn_forecast_details d ON d.prediction_id = p.id
    LEFT JOIN rn_forecast_closing_addenda a ON a.prediction_id = p.id
    LEFT JOIN rn_gameday_results r ON r.prediction_id = p.id
    ${where}
    ORDER BY p.locked_at DESC LIMIT ${safeLimit}`;

  const rows = activeBackend === 'mysql'
    ? (await mysqlPool().execute(query, params))[0]
    : getSqlite().prepare(query).all(...params);

  return rows.map(row => ({
    id: Number(row.id),
    provider: row.provider,
    gameId: row.provider_game_id,
    leagueId: row.detail_league_id || mapSportToLeagueId(row.sport),
    modelVersion: row.model_version,
    sport: row.sport,
    league: row.league,
    startsAt: toIsoDate(row.starts_at),
    lockedAt: toIsoDate(row.locked_at),
    inputHash: row.input_hash,
    immutable: true,
    originalPrediction: fromJson(row.prediction),
    details: row.detail_league_id ? {
      lineTotal: row.line_total === null ? null : Number(row.line_total),
      lineSpread: row.line_spread === null ? null : Number(row.line_spread),
      overOdds: row.over_odds === null ? null : Number(row.over_odds),
      underOdds: row.under_odds === null ? null : Number(row.under_odds),
      spreadHomeOdds: row.spread_home_odds === null ? null : Number(row.spread_home_odds),
      spreadAwayOdds: row.spread_away_odds === null ? null : Number(row.spread_away_odds),
      moneylineHome: row.moneyline_home === null ? null : Number(row.moneyline_home),
      moneylineAway: row.moneyline_away === null ? null : Number(row.moneyline_away),
      lineSource: row.line_source,
      linePhase: row.line_phase,
      lineObservedAt: row.line_observed_at ? toIsoDate(row.line_observed_at) : null,
      injurySnapshotCount: row.injury_snapshot_count === null ? null : Number(row.injury_snapshot_count),
      injuryCapturedAt: row.injury_captured_at ? toIsoDate(row.injury_captured_at) : null,
      dataGaps: fromJson(row.data_gaps_json) || []
    } : null,
    addendum: (row.closing_total !== null || row.closing_spread !== null || row.final_home_score !== null || row.settled_home_score !== null) ? {
      closingTotal: row.closing_total === null ? null : Number(row.closing_total),
      closingSpread: row.closing_spread === null ? null : Number(row.closing_spread),
      closingOverOdds: row.closing_over_odds === null ? null : Number(row.closing_over_odds),
      closingUnderOdds: row.closing_under_odds === null ? null : Number(row.closing_under_odds),
      closingSpreadHomeOdds: row.closing_spread_home_odds === null ? null : Number(row.closing_spread_home_odds),
      closingSpreadAwayOdds: row.closing_spread_away_odds === null ? null : Number(row.closing_spread_away_odds),
      closingMoneylineHome: row.closing_moneyline_home === null ? null : Number(row.closing_moneyline_home),
      closingMoneylineAway: row.closing_moneyline_away === null ? null : Number(row.closing_moneyline_away),
      closingLineSource: row.closing_line_source,
      closingLineObservedAt: row.closing_line_observed_at ? toIsoDate(row.closing_line_observed_at) : null,
      finalHomeScore: row.final_home_score !== null ? Number(row.final_home_score) : (row.settled_home_score !== null ? Number(row.settled_home_score) : null),
      finalAwayScore: row.final_away_score !== null ? Number(row.final_away_score) : (row.settled_away_score !== null ? Number(row.settled_away_score) : null),
      finalVerifiedAt: row.final_verified_at ? toIsoDate(row.final_verified_at) : (row.settled_verified_at ? toIsoDate(row.settled_verified_at) : null)
    } : null
  }));
}

// =========================================================================
// Stage 2 — Durable Team Box Scores & Strict As-Of-Date Queries
// =========================================================================
function mapBoxScoreRow(r) {
  return {
    provider: r.provider,
    leagueId: r.league_id,
    gameId: r.provider_game_id,
    teamId: r.team_id,
    teamName: r.team_name,
    opponentId: r.opponent_id,
    opponentName: r.opponent_name,
    gameDate: r.game_date,
    startsAt: r.starts_at ? toIsoDate(r.starts_at) : null,
    season: r.season,
    isHome: r.is_home === null || r.is_home === undefined ? null : Boolean(r.is_home),
    completed: Boolean(r.completed),
    overtime: Boolean(r.overtime),
    minutes: r.minutes === null ? null : Number(r.minutes),
    points: r.points === null ? null : Number(r.points),
    pointsAllowed: r.points_allowed === null ? null : Number(r.points_allowed),
    fgm: r.fgm === null ? null : Number(r.fgm),
    fga: r.fga === null ? null : Number(r.fga),
    twoPm: r.two_pm === null ? null : Number(r.two_pm),
    twoPa: r.two_pa === null ? null : Number(r.two_pa),
    threePm: r.three_pm === null ? null : Number(r.three_pm),
    threePa: r.three_pa === null ? null : Number(r.three_pa),
    ftm: r.ftm === null ? null : Number(r.ftm),
    fta: r.fta === null ? null : Number(r.fta),
    orb: r.orb === null ? null : Number(r.orb),
    drb: r.drb === null ? null : Number(r.drb),
    trb: r.trb === null ? null : Number(r.trb),
    assists: r.assists === null ? null : Number(r.assists),
    steals: r.steals === null ? null : Number(r.steals),
    blocks: r.blocks === null ? null : Number(r.blocks),
    turnovers: r.turnovers === null ? null : Number(r.turnovers),
    fouls: r.fouls === null ? null : Number(r.fouls),
    possessions: r.possessions === null ? null : Number(r.possessions),
    oppPossessions: r.opp_possessions === null ? null : Number(r.opp_possessions),
    offEff: r.off_eff === null ? null : Number(r.off_eff),
    defEff: r.def_eff === null ? null : Number(r.def_eff),
    possessionFormulaVersion: r.possession_formula_version,
    retrievedAt: toIsoDate(r.retrieved_at)
  };
}

export async function saveTeamBoxScores(rows = []) {
  if (!Array.isArray(rows) || !rows.length) return { saved: 0 };
  let saved = 0;
  const cols = `(provider,league_id,provider_game_id,team_id,team_name,opponent_id,opponent_name,game_date,starts_at,season,is_home,completed,overtime,minutes,points,points_allowed,fgm,fga,two_pm,two_pa,three_pm,three_pa,ftm,fta,orb,drb,trb,assists,steals,blocks,turnovers,fouls,possessions,opp_possessions,off_eff,def_eff,possession_formula_version,source_payload,retrieved_at)`;
  const toParams = (r, isMysql) => [
    r.provider, r.leagueId, String(r.gameId), String(r.teamId), String(r.teamName || r.teamId),
    r.opponentId ? String(r.opponentId) : null, r.opponentName || null, String(r.gameDate).slice(0, 10),
    r.startsAt ? (isMysql ? toSqlDate(r.startsAt) : toIsoDate(r.startsAt)) : null,
    r.season || null, r.isHome === null || r.isHome === undefined ? null : (r.isHome ? 1 : 0),
    r.completed ? 1 : 0, r.overtime ? 1 : 0, r.minutes ?? null,
    r.points ?? null, r.pointsAllowed ?? null, r.fgm ?? null, r.fga ?? null,
    r.twoPm ?? null, r.twoPa ?? null, r.threePm ?? null, r.threePa ?? null,
    r.ftm ?? null, r.fta ?? null, r.orb ?? null, r.drb ?? null, r.trb ?? null,
    r.assists ?? null, r.steals ?? null, r.blocks ?? null, r.turnovers ?? null, r.fouls ?? null,
    r.possessions ?? null, r.oppPossessions ?? null, r.offEff ?? null, r.defEff ?? null,
    r.possessionFormulaVersion || 'oliver-basketball-0.475-v1',
    r.sourcePayload ? jsonValue(r.sourcePayload) : null,
    isMysql ? toSqlDate(r.retrievedAt || new Date().toISOString()) : toIsoDate(r.retrievedAt || new Date().toISOString())
  ];

  if (activeBackend === 'mysql') {
    const conn = mysqlPool();
    for (const r of rows) {
      if (!r?.provider || !r.leagueId || !r.gameId || !r.teamId || !r.gameDate) continue;
      await conn.execute(`INSERT INTO rn_team_box_scores ${cols}
        VALUES (${Array(39).fill('?').join(',')})
        ON DUPLICATE KEY UPDATE
          points=VALUES(points), points_allowed=VALUES(points_allowed),
          completed=VALUES(completed), overtime=VALUES(overtime), minutes=VALUES(minutes),
          fgm=VALUES(fgm), fga=VALUES(fga), two_pm=VALUES(two_pm), two_pa=VALUES(two_pa),
          three_pm=VALUES(three_pm), three_pa=VALUES(three_pa), ftm=VALUES(ftm), fta=VALUES(fta),
          orb=VALUES(orb), drb=VALUES(drb), trb=VALUES(trb), assists=VALUES(assists),
          steals=VALUES(steals), blocks=VALUES(blocks), turnovers=VALUES(turnovers), fouls=VALUES(fouls),
          possessions=VALUES(possessions), opp_possessions=VALUES(opp_possessions),
          off_eff=VALUES(off_eff), def_eff=VALUES(def_eff), retrieved_at=VALUES(retrieved_at)`, toParams(r, true));
      saved++;
    }
    return { saved };
  }

  const stmt = getSqlite().prepare(`INSERT INTO rn_team_box_scores ${cols}
    VALUES (${Array(39).fill('?').join(',')})
    ON CONFLICT(provider, league_id, provider_game_id, team_id) DO UPDATE SET
      points=excluded.points, points_allowed=excluded.points_allowed,
      completed=excluded.completed, overtime=excluded.overtime, minutes=excluded.minutes,
      fgm=excluded.fgm, fga=excluded.fga, two_pm=excluded.two_pm, two_pa=excluded.two_pa,
      three_pm=excluded.three_pm, three_pa=excluded.three_pa, ftm=excluded.ftm, fta=excluded.fta,
      orb=excluded.orb, drb=excluded.drb, trb=excluded.trb, assists=excluded.assists,
      steals=excluded.steals, blocks=excluded.blocks, turnovers=excluded.turnovers, fouls=excluded.fouls,
      possessions=excluded.possessions, opp_possessions=excluded.opp_possessions,
      off_eff=excluded.off_eff, def_eff=excluded.def_eff, retrieved_at=excluded.retrieved_at`);
  for (const r of rows) {
    if (!r?.provider || !r.leagueId || !r.gameId || !r.teamId || !r.gameDate) continue;
    stmt.run(...toParams(r, false));
    saved++;
  }
  return { saved };
}

export async function boxScoresForGame(leagueId, gameId) {
  const query = `SELECT * FROM rn_team_box_scores WHERE league_id=? AND provider_game_id=? ORDER BY is_home DESC, team_name ASC`;
  const rows = activeBackend === 'mysql'
    ? (await mysqlPool().execute(query, [String(leagueId), String(gameId)]))[0]
    : getSqlite().prepare(query).all(String(leagueId), String(gameId));
  return rows.map(mapBoxScoreRow);
}

export async function teamBoxScoresForAsOf(leagueId, teamId, { includeAllForAudit = true } = {}) {
  const query = includeAllForAudit
    ? `SELECT * FROM rn_team_box_scores WHERE league_id=? AND (team_id=? OR LOWER(team_name)=LOWER(?)) ORDER BY game_date DESC`
    : `SELECT * FROM rn_team_box_scores WHERE league_id=? AND team_id=? ORDER BY game_date DESC`;
  const params = includeAllForAudit
    ? [String(leagueId), String(teamId), String(teamId)]
    : [String(leagueId), String(teamId)];
  const rows = activeBackend === 'mysql'
    ? (await mysqlPool().execute(query, params))[0]
    : getSqlite().prepare(query).all(...params);
  return rows.map(mapBoxScoreRow);
}

// =========================================================================
// Interactive AI Analyst Chat — Persistent Threads, Messages & Pinned Notes
// =========================================================================
function mapThreadRow(r) {
  return {
    id: r.id,
    title: r.title,
    scope: r.scope,
    leagueId: r.league_id,
    gameId: r.game_id,
    calculationId: r.calculation_id,
    contextSummary: fromJson(r.context_summary_json) || null,
    teams: fromJson(r.teams_json) || null,
    season: r.season || null,
    memorySummary: r.memory_summary || null,
    usageTokens: Number(r.usage_tokens || 0),
    usageTurns: Number(r.usage_turns || 0),
    createdAt: toIsoDate(r.created_at),
    updatedAt: toIsoDate(r.updated_at)
  };
}

function mapMessageRow(r) {
  return {
    id: Number(r.id),
    threadId: r.thread_id,
    role: r.role,
    content: r.content,
    toolCalls: fromJson(r.tool_calls_json) || [],
    pinned: Boolean(r.pinned),
    interactionId: r.interaction_id || null,
    model: r.model || null,
    createdAt: toIsoDate(r.created_at)
  };
}

export async function createChatThread({ id, title = 'New Analysis', scope = 'slate', leagueId = null, gameId = null, calculationId = null, contextSummary = null, teams = null, season = null }) {
  const nowIso = new Date().toISOString();
  const safeTitle = String(title || 'New Analysis').trim().slice(0, 180) || 'New Analysis';
  const safeScope = ['matchup', 'slate', 'live'].includes(scope) ? scope : 'slate';
  const ctxJson = contextSummary ? jsonValue(contextSummary) : null;
  const teamsJson = teams ? jsonValue(teams) : null;
  const safeSeason = season ? String(season).slice(0, 32) : null;
  if (activeBackend === 'mysql') {
    await mysqlPool().execute(
      `INSERT INTO rn_chat_threads (id,title,scope,league_id,game_id,calculation_id,context_summary_json,teams_json,season,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [id, safeTitle, safeScope, leagueId, gameId, calculationId, ctxJson, teamsJson, safeSeason, toSqlDate(nowIso), toSqlDate(nowIso)]
    );
  } else {
    getSqlite().prepare(
      `INSERT INTO rn_chat_threads (id,title,scope,league_id,game_id,calculation_id,context_summary_json,teams_json,season,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).run(id, safeTitle, safeScope, leagueId, gameId, calculationId, ctxJson, teamsJson, safeSeason, nowIso, nowIso);
  }
  return { id, title: safeTitle, scope: safeScope, leagueId, gameId, calculationId, contextSummary, teams, season: safeSeason, memorySummary: null, usageTokens: 0, usageTurns: 0, createdAt: nowIso, updatedAt: nowIso };
}

export async function listChatThreads({ limit = 30, gameId = null, calculationId = null, leagueId = null, q = null } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30));
  const clauses = [];
  const params = [];
  if (gameId) { clauses.push('game_id=?'); params.push(String(gameId)); }
  if (calculationId) { clauses.push('calculation_id=?'); params.push(String(calculationId)); }
  if (leagueId) { clauses.push('league_id=?'); params.push(String(leagueId)); }
  if (q && String(q).trim()) {
    const like = `%${String(q).trim().slice(0, 120)}%`;
    clauses.push('(LOWER(title) LIKE LOWER(?) OR LOWER(COALESCE(teams_json,\'\')) LIKE LOWER(?) OR LOWER(COALESCE(memory_summary,\'\')) LIKE LOWER(?) OR EXISTS (SELECT 1 FROM rn_chat_messages m WHERE m.thread_id = rn_chat_threads.id AND LOWER(m.content) LIKE LOWER(?)))');
    params.push(like, like, like, like);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const query = `SELECT * FROM rn_chat_threads ${where} ORDER BY updated_at DESC LIMIT ${safeLimit}`;
  const rows = activeBackend === 'mysql'
    ? (await mysqlPool().execute(query, params))[0]
    : getSqlite().prepare(query).all(...params);
  return rows.map(mapThreadRow);
}

export async function getChatThread(threadId) {
  const qThread = 'SELECT * FROM rn_chat_threads WHERE id=? LIMIT 1';
  const qMsgs = 'SELECT * FROM rn_chat_messages WHERE thread_id=? ORDER BY id ASC';
  if (activeBackend === 'mysql') {
    const [tRows] = await mysqlPool().execute(qThread, [String(threadId)]);
    if (!tRows.length) return null;
    const [mRows] = await mysqlPool().execute(qMsgs, [String(threadId)]);
    const messages = mRows.map(mapMessageRow);
    return { ...mapThreadRow(tRows[0]), messages, pinnedNotes: messages.filter(m => m.pinned) };
  }
  const tRow = getSqlite().prepare(qThread).get(String(threadId));
  if (!tRow) return null;
  const mRows = getSqlite().prepare(qMsgs).all(String(threadId));
  const messages = mRows.map(mapMessageRow);
  return { ...mapThreadRow(tRow), messages, pinnedNotes: messages.filter(m => m.pinned) };
}

export async function updateChatThreadMeta(threadId, { title = null, calculationId = null, gameId = null, leagueId = null, contextSummary = null, teams = null, season = null, memorySummary = null, scope = null } = {}) {
  const nowIso = new Date().toISOString();
  const sets = ['updated_at=?'];
  const params = [activeBackend === 'mysql' ? toSqlDate(nowIso) : nowIso];
  if (title !== null) { sets.push('title=?'); params.push(String(title).trim().slice(0, 180) || 'Analysis'); }
  if (scope !== null && ['matchup', 'slate', 'live'].includes(scope)) { sets.push('scope=?'); params.push(scope); }
  if (calculationId !== null) { sets.push('calculation_id=?'); params.push(calculationId || null); }
  if (gameId !== null) { sets.push('game_id=?'); params.push(gameId || null); }
  if (leagueId !== null) { sets.push('league_id=?'); params.push(leagueId || null); }
  if (contextSummary !== null) { sets.push('context_summary_json=?'); params.push(contextSummary ? jsonValue(contextSummary) : null); }
  if (teams !== null) { sets.push('teams_json=?'); params.push(teams ? jsonValue(teams) : null); }
  if (season !== null) { sets.push('season=?'); params.push(season ? String(season).slice(0, 32) : null); }
  if (memorySummary !== null) { sets.push('memory_summary=?'); params.push(String(memorySummary).slice(0, 3000)); }
  params.push(String(threadId));
  const sql = `UPDATE rn_chat_threads SET ${sets.join(', ')} WHERE id=?`;
  if (activeBackend === 'mysql') await mysqlPool().execute(sql, params);
  else getSqlite().prepare(sql).run(...params);
  return { id: String(threadId), updatedAt: nowIso };
}

export async function recordChatUsage(threadId, { tokens = 0 } = {}) {
  const safeTokens = Math.max(0, Math.round(Number(tokens) || 0));
  const sql = 'UPDATE rn_chat_threads SET usage_tokens = usage_tokens + ?, usage_turns = usage_turns + 1 WHERE id=?';
  if (activeBackend === 'mysql') await mysqlPool().execute(sql, [safeTokens, String(threadId)]);
  else getSqlite().prepare(sql).run(safeTokens, String(threadId));
}

export async function getChatUsageSummary() {
  if (activeBackend === 'mysql') {
    const [tRows] = await mysqlPool().execute('SELECT COUNT(*) AS threads, COALESCE(SUM(usage_tokens),0) AS tokens, COALESCE(SUM(usage_turns),0) AS turns FROM rn_chat_threads');
    const [mRows] = await mysqlPool().execute('SELECT COUNT(*) AS messages, COALESCE(SUM(pinned),0) AS pinned FROM rn_chat_messages');
    return { threads: Number(tRows[0].threads), messages: Number(mRows[0].messages), pinnedNotes: Number(mRows[0].pinned), totalTokens: Number(tRows[0].tokens), totalTurns: Number(tRows[0].turns) };
  }
  const t = getSqlite().prepare('SELECT COUNT(*) AS threads, COALESCE(SUM(usage_tokens),0) AS tokens, COALESCE(SUM(usage_turns),0) AS turns FROM rn_chat_threads').get();
  const m = getSqlite().prepare('SELECT COUNT(*) AS messages, COALESCE(SUM(pinned),0) AS pinned FROM rn_chat_messages').get();
  return { threads: Number(t.threads), messages: Number(m.messages), pinnedNotes: Number(m.pinned), totalTokens: Number(t.tokens), totalTurns: Number(t.turns) };
}

export async function deleteChatThread(threadId) {
  if (activeBackend === 'mysql') {
    const [res] = await mysqlPool().execute('DELETE FROM rn_chat_threads WHERE id=?', [String(threadId)]);
    return { deleted: res.affectedRows > 0 };
  }
  const info = getSqlite().prepare('DELETE FROM rn_chat_threads WHERE id=?').run(String(threadId));
  return { deleted: Number(info.changes) > 0 };
}

export async function appendChatMessage({ threadId, role, content, toolCalls = [], interactionId = null, model = null }) {
  if (!['user', 'assistant'].includes(role)) throw Object.assign(new Error('Invalid chat role.'), { status: 400 });
  const nowIso = new Date().toISOString();
  const toolJson = Array.isArray(toolCalls) && toolCalls.length ? jsonValue(toolCalls) : null;
  if (activeBackend === 'mysql') {
    const [res] = await mysqlPool().execute(
      `INSERT INTO rn_chat_messages (thread_id,role,content,tool_calls_json,pinned,interaction_id,model,created_at) VALUES (?,?,?,?,0,?,?,?)`,
      [String(threadId), role, String(content || ''), toolJson, interactionId, model, toSqlDate(nowIso)]
    );
    await mysqlPool().execute('UPDATE rn_chat_threads SET updated_at=? WHERE id=?', [toSqlDate(nowIso), String(threadId)]);
    return { id: Number(res.insertId), threadId: String(threadId), role, content: String(content || ''), toolCalls, pinned: false, interactionId, model, createdAt: nowIso };
  }
  const info = getSqlite().prepare(
    `INSERT INTO rn_chat_messages (thread_id,role,content,tool_calls_json,pinned,interaction_id,model,created_at) VALUES (?,?,?,?,0,?,?,?)`
  ).run(String(threadId), role, String(content || ''), toolJson, interactionId, model, nowIso);
  getSqlite().prepare('UPDATE rn_chat_threads SET updated_at=? WHERE id=?').run(nowIso, String(threadId));
  return { id: Number(info.lastInsertRowid), threadId: String(threadId), role, content: String(content || ''), toolCalls, pinned: false, interactionId, model, createdAt: nowIso };
}

export async function togglePinChatMessage(messageId) {
  const id = Number(messageId);
  if (!Number.isInteger(id) || id < 1) throw Object.assign(new Error('Valid message ID is required.'), { status: 400 });
  if (activeBackend === 'mysql') {
    const [rows] = await mysqlPool().execute('SELECT id, pinned FROM rn_chat_messages WHERE id=? LIMIT 1', [id]);
    if (!rows.length) throw Object.assign(new Error('Chat message not found.'), { status: 404 });
    const next = rows[0].pinned ? 0 : 1;
    await mysqlPool().execute('UPDATE rn_chat_messages SET pinned=? WHERE id=?', [next, id]);
    return { id, pinned: Boolean(next) };
  }
  const row = getSqlite().prepare('SELECT id, pinned FROM rn_chat_messages WHERE id=? LIMIT 1').get(id);
  if (!row) throw Object.assign(new Error('Chat message not found.'), { status: 404 });
  const next = row.pinned ? 0 : 1;
  getSqlite().prepare('UPDATE rn_chat_messages SET pinned=? WHERE id=?').run(next, id);
  return { id, pinned: Boolean(next) };
}

export async function closeGameDayStore() {
  if (pool) { await pool.end(); pool = null; }
  if (sqliteDb) { sqliteDb.close(); sqliteDb = null; }
  activeBackend = null;
  migrationReady = false;
}
