CREATE TABLE IF NOT EXISTS rn_league_configs (
  league_id VARCHAR(32) NOT NULL,
  name VARCHAR(80) NOT NULL,
  sport_key VARCHAR(32) NOT NULL,
  regulation_minutes INT NOT NULL,
  periods INT NOT NULL,
  period_minutes INT NOT NULL,
  overtime_minutes INT NOT NULL,
  possession_formula_version VARCHAR(64) NOT NULL,
  possession_formula VARCHAR(160) NOT NULL,
  provider VARCHAR(80) NOT NULL,
  capabilities_json JSON NOT NULL,
  notes TEXT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (league_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rn_market_lines (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  provider VARCHAR(80) NOT NULL,
  league_id VARCHAR(32) NOT NULL,
  provider_game_id VARCHAR(120) NOT NULL,
  sportsbook VARCHAR(80) NULL,
  market_type VARCHAR(24) NOT NULL,
  phase VARCHAR(24) NOT NULL,
  line_value DECIMAL(8,2) NULL,
  side_a_odds INT NULL,
  side_b_odds INT NULL,
  details VARCHAR(160) NULL,
  observed_at DATETIME(3) NOT NULL,
  source_payload JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_rn_market_line (provider, league_id, provider_game_id, market_type, phase, observed_at),
  KEY idx_rn_market_game (league_id, provider_game_id, phase)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rn_injury_snapshots (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  provider VARCHAR(80) NOT NULL,
  league_id VARCHAR(32) NOT NULL,
  provider_game_id VARCHAR(120) NOT NULL,
  team_id VARCHAR(64) NULL,
  team_name VARCHAR(120) NULL,
  player_id VARCHAR(64) NOT NULL,
  player_name VARCHAR(120) NULL,
  status VARCHAR(48) NULL,
  detail TEXT NULL,
  starts_at DATETIME(3) NULL,
  captured_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_rn_injury_snap (provider, league_id, provider_game_id, player_id, captured_at),
  KEY idx_rn_injury_game (league_id, provider_game_id, captured_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rn_forecast_details (
  prediction_id BIGINT UNSIGNED NOT NULL,
  league_id VARCHAR(32) NOT NULL,
  line_total DECIMAL(8,2) NULL,
  line_spread DECIMAL(8,2) NULL,
  over_odds INT NULL,
  under_odds INT NULL,
  spread_home_odds INT NULL,
  spread_away_odds INT NULL,
  moneyline_home INT NULL,
  moneyline_away INT NULL,
  line_source VARCHAR(80) NULL,
  line_phase VARCHAR(24) NULL,
  line_observed_at DATETIME(3) NULL,
  injury_snapshot_count INT NULL,
  injury_captured_at DATETIME(3) NULL,
  data_gaps_json JSON NOT NULL,
  inputs_json JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (prediction_id),
  CONSTRAINT fk_rn_forecast_details_prediction FOREIGN KEY (prediction_id) REFERENCES rn_gameday_predictions(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rn_forecast_closing_addenda (
  prediction_id BIGINT UNSIGNED NOT NULL,
  closing_total DECIMAL(8,2) NULL,
  closing_spread DECIMAL(8,2) NULL,
  closing_over_odds INT NULL,
  closing_under_odds INT NULL,
  closing_spread_home_odds INT NULL,
  closing_spread_away_odds INT NULL,
  closing_moneyline_home INT NULL,
  closing_moneyline_away INT NULL,
  closing_line_source VARCHAR(80) NULL,
  closing_line_observed_at DATETIME(3) NULL,
  final_home_score INT NULL,
  final_away_score INT NULL,
  final_verified_at DATETIME(3) NULL,
  recorded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (prediction_id),
  CONSTRAINT fk_rn_addendum_prediction FOREIGN KEY (prediction_id) REFERENCES rn_gameday_predictions(id)
) ENGINE=InnoDB;
