const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const path = require('path');

const dbPath = process.env.ASSET_TRACKER_DB_PATH || path.join(__dirname, 'data.db');
const db = new Database(dbPath);
db.exec('PRAGMA journal_mode=WAL;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_no TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  category TEXT NOT NULL,
  sub_category TEXT,
  brand TEXT,
  model TEXT,
  serial_no TEXT,
  status TEXT NOT NULL DEFAULT 'in_use',
  assigned_to TEXT,
  location TEXT,
  purchase_date TEXT,
  purchase_price REAL,
  notes TEXT,
  created_by TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS inventories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  started_at TEXT DEFAULT (datetime('now','localtime')),
  finished_at TEXT,
  status TEXT DEFAULT 'active',
  created_by TEXT
);

CREATE TABLE IF NOT EXISTS inventory_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inventory_id INTEGER NOT NULL,
  asset_id INTEGER NOT NULL,
  checked INTEGER DEFAULT 0,
  checked_by TEXT,
  checked_at TEXT,
  note TEXT,
  FOREIGN KEY(inventory_id) REFERENCES inventories(id),
  FOREIGN KEY(asset_id) REFERENCES assets(id)
);

CREATE TABLE IF NOT EXISTS disposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL,
  reason TEXT,
  disposal_date TEXT,
  handled_by TEXT,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  FOREIGN KEY(asset_id) REFERENCES assets(id)
);
`);

try { db.exec('ALTER TABLE assets ADD COLUMN image TEXT'); } catch (e) {}
try { db.exec('ALTER TABLE assets ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1'); } catch (e) {}
try { db.exec('UPDATE assets SET quantity=1 WHERE quantity IS NULL OR quantity < 1'); } catch (e) {}

if (!db.prepare('SELECT id FROM users WHERE username=?').get('admin')) {
  db.prepare('INSERT INTO users (username,password,display_name,role) VALUES (?,?,?,?)')
    .run('admin', bcrypt.hashSync('admin123', 10), 'Admin', 'admin');
  console.log('Default account created: admin / admin123');
}

module.exports = db;
