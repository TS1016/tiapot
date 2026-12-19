// SQLite 資料庫：存帳號綁定、菜雞名單、Elo、比賽快取、經濟系統等
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

fs.mkdirSync(path.dirname(path.resolve(config.dbPath)), { recursive: true });
const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS guild_settings (
  guild_id TEXT PRIMARY KEY,
  report_channel TEXT, voice_blue TEXT, voice_red TEXT, voice_lobby TEXT,
  dj_role TEXT, pranks_enabled INTEGER DEFAULT 1, chicken_daily_limit INTEGER DEFAULT 5,
  daily_image INTEGER DEFAULT 1, chicken_role TEXT, birthday_role TEXT
);
CREATE TABLE IF NOT EXISTS links (
  user_id TEXT PRIMARY KEY, puuid TEXT NOT NULL, game_name TEXT, tag_line TEXT,
  autolive INTEGER DEFAULT 0, autolive_guild TEXT, autolive_voice INTEGER DEFAULT 0, created INTEGER
);
CREATE TABLE IF NOT EXISTS link_pending (
  user_id TEXT PRIMARY KEY, puuid TEXT, game_name TEXT, tag_line TEXT, icon_id INTEGER, old_icon INTEGER, expires INTEGER
);
CREATE TABLE IF NOT EXISTS matches_cache (match_id TEXT PRIMARY KEY, json TEXT, ts INTEGER);
CREATE TABLE IF NOT EXISTS user_matches (
  puuid TEXT, match_id TEXT, champ_id INTEGER, champ TEXT, role TEXT, win INTEGER,
  kills INTEGER, deaths INTEGER, assists INTEGER, cs INTEGER, vision INTEGER, duration INTEGER,
  penta INTEGER, queue INTEGER, ts INTEGER, team_id INTEGER, opp_champ_id INTEGER, items TEXT,
  PRIMARY KEY (puuid, match_id)
);
CREATE INDEX IF NOT EXISTS um_ts ON user_matches(ts);
CREATE TABLE IF NOT EXISTS matchups (match_id TEXT, champ_id INTEGER, role TEXT, opp_champ_id INTEGER, win INTEGER, PRIMARY KEY (match_id, champ_id));
CREATE TABLE IF NOT EXISTS builds (match_id TEXT, champ_id INTEGER, role TEXT, items TEXT, win INTEGER, PRIMARY KEY (match_id, champ_id));
CREATE TABLE IF NOT EXISTS rank_state (puuid TEXT PRIMARY KEY, tier TEXT, rank TEXT, lp INTEGER, wins INTEGER, losses INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS lp_history (puuid TEXT, ts INTEGER, tier TEXT, rank TEXT, lp INTEGER);
CREATE TABLE IF NOT EXISTS elo (guild_id TEXT, user_id TEXT, rating REAL DEFAULT 1000, games INTEGER DEFAULT 0, wins INTEGER DEFAULT 0, PRIMARY KEY (guild_id, user_id));
CREATE TABLE IF NOT EXISTS manual_score (guild_id TEXT, user_id TEXT, score REAL, PRIMARY KEY (guild_id, user_id));
CREATE TABLE IF NOT EXISTS custom_games (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT, blue TEXT, red TEXT, winner TEXT, ts INTEGER);
CREATE TABLE IF NOT EXISTS chicken (guild_id TEXT, puuid TEXT, riot_id TEXT, added_by TEXT, reason TEXT, created INTEGER, last_report INTEGER, PRIMARY KEY (guild_id, puuid));
CREATE TABLE IF NOT EXISTS chicken_votes (guild_id TEXT, puuid TEXT, user_id TEXT, reason TEXT, ts INTEGER, PRIMARY KEY (guild_id, puuid, user_id));
CREATE TABLE IF NOT EXISTS playlists (guild_id TEXT, name TEXT, tracks TEXT, created_by TEXT, PRIMARY KEY (guild_id, name));
CREATE TABLE IF NOT EXISTS prank_optin (guild_id TEXT, user_id TEXT, PRIMARY KEY (guild_id, user_id));
CREATE TABLE IF NOT EXISTS nick_restore (guild_id TEXT, user_id TEXT, original TEXT, expires INTEGER, PRIMARY KEY (guild_id, user_id));
CREATE TABLE IF NOT EXISTS economy (
  guild_id TEXT, user_id TEXT, coins INTEGER DEFAULT 0, last_daily TEXT, xp INTEGER DEFAULT 0, level INTEGER DEFAULT 0,
  title TEXT, color_role TEXT, last_xp INTEGER DEFAULT 0, PRIMARY KEY (guild_id, user_id)
);
CREATE TABLE IF NOT EXISTS game_points (guild_id TEXT, user_id TEXT, points INTEGER DEFAULT 0, PRIMARY KEY (guild_id, user_id));
CREATE TABLE IF NOT EXISTS quotes (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT, author_id TEXT, content TEXT, added_by TEXT, ts INTEGER);
CREATE TABLE IF NOT EXISTS birthdays (guild_id TEXT, user_id TEXT, mmdd TEXT, PRIMARY KEY (guild_id, user_id));
CREATE TABLE IF NOT EXISTS reminders (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT, channel_id TEXT, user_id TEXT, text TEXT, due INTEGER, done INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS schedules (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT, channel_id TEXT, message_id TEXT, title TEXT, due INTEGER, creator TEXT, reminded INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS schedule_rsvp (schedule_id INTEGER, user_id TEXT, status TEXT, PRIMARY KEY (schedule_id, user_id));
CREATE TABLE IF NOT EXISTS prediction_stats (guild_id TEXT, user_id TEXT, total INTEGER DEFAULT 0, correct INTEGER DEFAULT 0, PRIMARY KEY (guild_id, user_id));
CREATE TABLE IF NOT EXISTS goals (guild_id TEXT, user_id TEXT, tier TEXT, deadline INTEGER, achieved INTEGER DEFAULT 0, PRIMARY KEY (guild_id, user_id));
CREATE TABLE IF NOT EXISTS achievements (puuid TEXT, code TEXT, ts INTEGER, PRIMARY KEY (puuid, code));
CREATE TABLE IF NOT EXISTS asks (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT, user_id TEXT, question TEXT, ts INTEGER);
CREATE TABLE IF NOT EXISTS autoreplies (guild_id TEXT, keyword TEXT, response TEXT, PRIMARY KEY (guild_id, keyword));
CREATE TABLE IF NOT EXISTS pet (guild_id TEXT PRIMARY KEY, name TEXT, level INTEGER DEFAULT 1, xp INTEGER DEFAULT 0, hunger INTEGER DEFAULT 50, sick INTEGER DEFAULT 0, loss_streak INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`);

const stmtCache = new Map();
function prep(sql) {
  if (!stmtCache.has(sql)) stmtCache.set(sql, db.prepare(sql));
  return stmtCache.get(sql);
}

module.exports = {
  db,
  get: (sql, ...p) => prep(sql).get(...p),
  all: (sql, ...p) => prep(sql).all(...p),
  run: (sql, ...p) => prep(sql).run(...p),
  settings(guildId) {
    let s = prep('SELECT * FROM guild_settings WHERE guild_id = ?').get(guildId);
    if (!s) {
      prep('INSERT INTO guild_settings (guild_id) VALUES (?)').run(guildId);
      s = prep('SELECT * FROM guild_settings WHERE guild_id = ?').get(guildId);
    }
    return s;
  },
  setSetting(guildId, key, value) {
    module.exports.settings(guildId);
    const allowed = ['report_channel', 'voice_blue', 'voice_red', 'voice_lobby', 'dj_role', 'pranks_enabled',
      'chicken_daily_limit', 'daily_image', 'chicken_role', 'birthday_role'];
    if (!allowed.includes(key)) throw new Error('bad setting');
    db.prepare(`UPDATE guild_settings SET ${key} = ? WHERE guild_id = ?`).run(value, guildId);
  },
  meta(key, value) {
    if (value === undefined) return prep('SELECT value FROM meta WHERE key = ?').get(key)?.value;
    prep('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
  },
  link(userId) {
    return prep('SELECT * FROM links WHERE user_id = ?').get(userId);
  },
  economy(guildId, userId) {
    prep('INSERT OR IGNORE INTO economy (guild_id, user_id) VALUES (?, ?)').run(guildId, userId);
    return prep('SELECT * FROM economy WHERE guild_id = ? AND user_id = ?').get(guildId, userId);
  },
  addCoins(guildId, userId, n) {
    module.exports.economy(guildId, userId);
    prep('UPDATE economy SET coins = coins + ? WHERE guild_id = ? AND user_id = ?').run(n, guildId, userId);
  },
  addPoints(guildId, userId, n) {
    prep('INSERT INTO game_points (guild_id, user_id, points) VALUES (?, ?, ?) ON CONFLICT(guild_id, user_id) DO UPDATE SET points = points + excluded.points').run(guildId, userId, n);
  },
  optedIn(guildId, userId) {
    return !!prep('SELECT 1 FROM prank_optin WHERE guild_id = ? AND user_id = ?').get(guildId, userId);
  },
};
