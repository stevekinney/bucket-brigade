CREATE TABLE assets (
	key TEXT PRIMARY KEY,
	content_type TEXT NOT NULL,
	size INTEGER NOT NULL,
	name TEXT,
	uploaded_at INTEGER NOT NULL,
	view_count INTEGER NOT NULL DEFAULT 0,
	last_viewed_at INTEGER
);

CREATE INDEX assets_uploaded_at ON assets (uploaded_at DESC, key);

CREATE TABLE views (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	key TEXT NOT NULL REFERENCES assets (key) ON DELETE CASCADE,
	viewed_at INTEGER NOT NULL,
	variant TEXT,
	host TEXT,
	referrer TEXT,
	user_agent TEXT,
	country TEXT,
	region TEXT,
	city TEXT,
	timezone TEXT,
	latitude TEXT,
	longitude TEXT,
	colo TEXT,
	asn INTEGER,
	as_organization TEXT
);

CREATE INDEX views_key_viewed_at ON views (key, viewed_at DESC);
