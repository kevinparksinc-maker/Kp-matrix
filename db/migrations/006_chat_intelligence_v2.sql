-- Migration 006: Conversational AI Analyst v2 metadata & memory summarization (MySQL mirror)
-- Additive only: preserves all existing rows, forecasts, box scores, and chat threads.

ALTER TABLE rn_chat_threads
  ADD COLUMN teams_json LONGTEXT NULL,
  ADD COLUMN season VARCHAR(32) NULL,
  ADD COLUMN memory_summary LONGTEXT NULL,
  ADD COLUMN usage_tokens INT NOT NULL DEFAULT 0,
  ADD COLUMN usage_turns INT NOT NULL DEFAULT 0;
