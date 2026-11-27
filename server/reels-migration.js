module.exports = db => db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS social_reels (
      id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
      person TEXT NOT NULL, description TEXT NOT NULL, cover TEXT NOT NULL, alt TEXT NOT NULL,
      position INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('published','hidden','archived')),
      authorized INTEGER NOT NULL CHECK(authorized IN (0,1)),
      demo INTEGER NOT NULL DEFAULT 0 CHECK(demo IN (0,1)),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_by TEXT NOT NULL,
      CHECK(status != 'published' OR authorized = 1)
    );
    CREATE TABLE IF NOT EXISTS social_reels_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      title TEXT NOT NULL, subtitle TEXT NOT NULL, followers TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_by TEXT
    );
    CREATE TABLE IF NOT EXISTS social_reels_media (
      id TEXT PRIMARY KEY, format TEXT NOT NULL CHECK(format = 'webp'),
      size INTEGER NOT NULL CHECK(size > 0 AND size <= 5242880),
      width INTEGER NOT NULL CHECK(width BETWEEN 1 AND 1600),
      height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 1600),
      content BLOB NOT NULL CHECK(length(content) = size),
      created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS social_reels_cover_idx ON social_reels(cover);
    INSERT OR IGNORE INTO social_reels_settings (id, enabled, title, subtitle, followers)
    VALUES (1, 1, 'Quem passa por aqui', 'Grandes personalidades. Uma experiência à altura.', 'Cerca de 25 mil seguidores');
  `);
  const columns = new Set(db.pragma("table_info(social_reels)").map(column => column.name));
  for (const field of ["crop_x", "crop_y"]) {
    if (!columns.has(field)) db.exec(`ALTER TABLE social_reels ADD COLUMN ${field} INTEGER NOT NULL DEFAULT 50 CHECK(${field} BETWEEN 0 AND 100)`);
  }
}).immediate();
