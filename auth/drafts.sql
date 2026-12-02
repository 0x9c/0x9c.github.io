CREATE TABLE IF NOT EXISTS drafts (
  ownerId INTEGER NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL,
  pubDate TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updatedAt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'publishing', 'published')),
  publishAttempt TEXT,
  publishLease INTEGER,
  publishedUrl TEXT,
  PRIMARY KEY (ownerId, id)
);
CREATE INDEX IF NOT EXISTS drafts_owner_updated ON drafts (ownerId, updatedAt DESC, id);

CREATE TABLE IF NOT EXISTS draft_assets (
  id TEXT PRIMARY KEY,
  ownerId INTEGER NOT NULL,
  draftId TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  addedAt TEXT NOT NULL,
  FOREIGN KEY (ownerId, draftId) REFERENCES drafts (ownerId, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS draft_assets_parent ON draft_assets (ownerId, draftId);

CREATE TABLE IF NOT EXISTS draft_asset_chunks (
  assetId TEXT NOT NULL REFERENCES draft_assets(id) ON DELETE CASCADE,
  part INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (assetId, part)
);

CREATE TRIGGER IF NOT EXISTS draft_asset_added AFTER INSERT ON draft_assets BEGIN
  UPDATE drafts SET version = version + 1, updatedAt = NEW.addedAt
  WHERE ownerId = NEW.ownerId AND id = NEW.draftId;
END;
CREATE TRIGGER IF NOT EXISTS draft_asset_removed AFTER DELETE ON draft_assets BEGIN
  UPDATE drafts SET version = version + 1, updatedAt = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE ownerId = OLD.ownerId AND id = OLD.draftId;
END;
