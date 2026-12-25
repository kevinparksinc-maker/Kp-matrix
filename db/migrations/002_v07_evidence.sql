CREATE TABLE IF NOT EXISTS rn_model_versions (
  version VARCHAR(120) NOT NULL,
  model_name VARCHAR(160) NOT NULL,
  formula_description TEXT NOT NULL,
  metadata JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (version)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rn_analysis_packets (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  calculation_id CHAR(36) NOT NULL,
  sport VARCHAR(24) NOT NULL,
  season VARCHAR(16) NULL,
  provider VARCHAR(80) NULL,
  model_version VARCHAR(120) NOT NULL,
  input_hash CHAR(64) NOT NULL,
  packet JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_rn_analysis_calculation (calculation_id),
  KEY idx_rn_analysis_created (created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rn_simulation_packets (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  analysis_id BIGINT UNSIGNED NOT NULL,
  research_window VARCHAR(24) NOT NULL,
  simulation_version VARCHAR(120) NOT NULL,
  seed BIGINT UNSIGNED NULL,
  trials INT NOT NULL,
  packet JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_rn_simulation_analysis_window (analysis_id, research_window),
  CONSTRAINT fk_rn_simulation_analysis FOREIGN KEY (analysis_id) REFERENCES rn_analysis_packets(id),
  KEY idx_rn_simulation_created (created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rn_ai_reports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  analysis_id BIGINT UNSIGNED NOT NULL,
  research_window VARCHAR(24) NOT NULL,
  model VARCHAR(160) NOT NULL,
  evidence_hash CHAR(64) NOT NULL,
  evidence JSON NOT NULL,
  report JSON NULL,
  status VARCHAR(32) NOT NULL,
  error_message TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT fk_rn_ai_analysis FOREIGN KEY (analysis_id) REFERENCES rn_analysis_packets(id),
  KEY idx_rn_ai_analysis_window (analysis_id, research_window, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rn_forecast_provenance (
  prediction_id BIGINT UNSIGNED NOT NULL,
  calculation_id CHAR(36) NULL,
  analysis_id BIGINT UNSIGNED NULL,
  input_snapshot JSON NOT NULL,
  simulation_seed BIGINT UNSIGNED NULL,
  source_hash CHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (prediction_id),
  CONSTRAINT fk_rn_provenance_prediction FOREIGN KEY (prediction_id) REFERENCES rn_gameday_predictions(id),
  CONSTRAINT fk_rn_provenance_analysis FOREIGN KEY (analysis_id) REFERENCES rn_analysis_packets(id)
) ENGINE=InnoDB;
