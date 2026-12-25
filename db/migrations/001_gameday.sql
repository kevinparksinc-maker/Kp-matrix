CREATE TABLE IF NOT EXISTS rn_schema_migrations (
  version VARCHAR(64) NOT NULL,
  applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (version)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rn_gameday_games (
  provider VARCHAR(32) NOT NULL,
  provider_game_id VARCHAR(80) NOT NULL,
  sport VARCHAR(24) NOT NULL,
  league VARCHAR(120) NOT NULL,
  game_date DATE NOT NULL,
  starts_at DATETIME(3) NULL,
  status VARCHAR(24) NOT NULL,
  retrieved_at DATETIME(3) NOT NULL,
  payload JSON NOT NULL,
  PRIMARY KEY (provider, provider_game_id),
  KEY idx_rn_games_day (sport, game_date, status),
  KEY idx_rn_games_start (starts_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rn_gameday_predictions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  provider VARCHAR(32) NOT NULL,
  provider_game_id VARCHAR(80) NOT NULL,
  model_version VARCHAR(120) NOT NULL,
  sport VARCHAR(24) NOT NULL,
  league VARCHAR(120) NOT NULL,
  conference VARCHAR(120) NULL,
  matchup_category VARCHAR(120) NULL,
  starts_at DATETIME(3) NOT NULL,
  locked_at DATETIME(3) NOT NULL,
  input_hash CHAR(64) NOT NULL,
  prediction JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_rn_prediction_game_model (provider, provider_game_id, model_version),
  KEY idx_rn_prediction_scope (sport, league, locked_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rn_gameday_snapshots (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  provider VARCHAR(32) NOT NULL,
  provider_game_id VARCHAR(80) NOT NULL,
  checkpoint_key VARCHAR(80) NOT NULL,
  target_elapsed_minutes DECIMAL(8,3) NULL,
  observed_elapsed_minutes DECIMAL(8,3) NULL,
  captured_at DATETIME(3) NOT NULL,
  home_score INT NULL,
  away_score INT NULL,
  payload JSON NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_rn_snapshot_checkpoint (provider, provider_game_id, checkpoint_key),
  KEY idx_rn_snapshot_game_time (provider, provider_game_id, captured_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rn_gameday_results (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  provider VARCHAR(32) NOT NULL,
  provider_game_id VARCHAR(80) NOT NULL,
  prediction_id BIGINT UNSIGNED NOT NULL,
  verified_at DATETIME(3) NOT NULL,
  final_home_score INT NOT NULL,
  final_away_score INT NOT NULL,
  source_payload JSON NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_rn_result_prediction (prediction_id),
  CONSTRAINT fk_rn_result_prediction FOREIGN KEY (prediction_id) REFERENCES rn_gameday_predictions(id),
  KEY idx_rn_result_verified (verified_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rn_formula_experiments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  experiment_name VARCHAR(160) NOT NULL,
  baseline_version VARCHAR(120) NOT NULL,
  candidate_config JSON NOT NULL,
  reference_snapshot JSON NULL,
  evaluation_json JSON NULL,
  evaluation_sample_size INT NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL DEFAULT 'draft',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  evaluated_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY idx_rn_experiment_created (created_at, status)
) ENGINE=InnoDB;
