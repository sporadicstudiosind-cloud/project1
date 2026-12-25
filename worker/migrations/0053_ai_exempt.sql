-- People the owner has exempted from the AI check (text and pictures). Word filters and reports still apply to them.
ALTER TABLE users ADD COLUMN ai_exempt INTEGER NOT NULL DEFAULT 0;
