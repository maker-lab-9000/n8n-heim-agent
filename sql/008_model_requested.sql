-- Investigation model router: the model asked for (Telegram @name, a models.investigator choice); NULL = the default.
-- A queued investigation resumes on it.

ALTER TABLE investigations ADD COLUMN IF NOT EXISTS model_requested text;
