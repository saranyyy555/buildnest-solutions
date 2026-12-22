'use strict';

const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');
const { DATA_DIR, ensureDataDir } = require('./crypto');

const DB_PATH = process.env.SQLITE_DB_PATH
  ? path.resolve(process.env.SQLITE_DB_PATH)
  : path.join(DATA_DIR, 'buildnest.db');

const UPLOADS_DIR = path.join(DATA_DIR, 'encrypted_drawings');

let dbInstance = null;

function getDb() {
  if (dbInstance) return dbInstance;
  ensureDataDir();
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  initSchema(db);
  dbInstance = db;
  return db;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      plan TEXT NOT NULL DEFAULT 'enterprise',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('ADMIN','ESTIMATOR','ENGINEER','PROCUREMENT','VIEWER')),
      title TEXT,
      avatar_color TEXT NOT NULL DEFAULT '#29c5f6',
      is_active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (tenant_id, email)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      ip_address TEXT,
      user_agent TEXT,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      client_name_enc TEXT NOT NULL,
      client_contact_enc TEXT,
      location TEXT NOT NULL,
      building_type TEXT NOT NULL,
      units TEXT NOT NULL DEFAULT 'imperial',
      currency TEXT NOT NULL DEFAULT 'USD',
      floors_count INTEGER NOT NULL DEFAULT 3,
      trades_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'AI drafted',
      confidence_pct REAL NOT NULL DEFAULT 94.0,
      due_date TEXT,
      scope_notes_enc TEXT,
      cost_params_json TEXT NOT NULL DEFAULT '{}',
      created_by TEXT REFERENCES users(id),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS project_members (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      permission TEXT NOT NULL DEFAULT 'edit' CHECK (permission IN ('view','edit','approve','admin')),
      PRIMARY KEY (project_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS drawing_sheets (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      sheet_number TEXT NOT NULL,
      title TEXT NOT NULL,
      discipline TEXT NOT NULL,
      floor_level INTEGER NOT NULL DEFAULT 1,
      revision TEXT NOT NULL DEFAULT 'Rev A',
      file_name TEXT,
      mime_type TEXT,
      storage_path TEXT,
      sha256_hash TEXT,
      byte_size INTEGER DEFAULT 0,
      scale_label TEXT DEFAULT '1/4" = 1''-0"',
      scale_factor REAL DEFAULT 1.0,
      uploaded_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS building_elements (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      sheet_id TEXT REFERENCES drawing_sheets(id) ON DELETE SET NULL,
      element_code TEXT NOT NULL,
      category TEXT NOT NULL,
      discipline TEXT NOT NULL,
      name TEXT NOT NULL,
      floor_level INTEGER NOT NULL DEFAULT 1,
      pos_x REAL NOT NULL DEFAULT 0,
      pos_y REAL NOT NULL DEFAULT 0,
      pos_z REAL NOT NULL DEFAULT 0,
      dim_w REAL NOT NULL DEFAULT 10,
      dim_h REAL NOT NULL DEFAULT 10,
      dim_d REAL NOT NULL DEFAULT 0.5,
      color_hex TEXT NOT NULL DEFAULT '#38bdf8',
      material_spec TEXT,
      unit TEXT NOT NULL DEFAULT 'SF',
      unit_rate REAL NOT NULL DEFAULT 0,
      labour_hrs_unit REAL NOT NULL DEFAULT 0,
      wastage_pct REAL NOT NULL DEFAULT 5.0,
      confidence_pct REAL NOT NULL DEFAULT 95.0,
      review_status TEXT NOT NULL DEFAULT 'ai_detected' CHECK (review_status IN ('ai_detected','verified','flagged')),
      metadata_json TEXT NOT NULL DEFAULT '{}',
      updated_by TEXT REFERENCES users(id),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS construction_assemblies (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      base_unit TEXT NOT NULL,
      description TEXT,
      items_json TEXT NOT NULL DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS procurement_orders (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      po_number TEXT NOT NULL,
      vendor_name TEXT NOT NULL,
      sku_code TEXT,
      material_name TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit TEXT NOT NULL,
      unit_price REAL NOT NULL,
      stage TEXT NOT NULL,
      delivery_eta TEXT,
      notes_enc TEXT,
      approved_by TEXT REFERENCES users(id),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS price_book (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      sku_code TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      unit TEXT NOT NULL,
      base_rate REAL NOT NULL,
      wastage_pct REAL NOT NULL DEFAULT 5.0,
      supplier TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS element_comments (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      element_id TEXT NOT NULL REFERENCES building_elements(id) ON DELETE CASCADE,
      user_id TEXT REFERENCES users(id),
      user_name TEXT NOT NULL,
      user_role TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'comment' CHECK (kind IN ('comment','rfi')),
      body_enc TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS site_logs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      log_date TEXT NOT NULL,
      phase_name TEXT NOT NULL,
      weather TEXT DEFAULT 'Clear',
      crew_size INTEGER NOT NULL DEFAULT 0,
      progress_pct REAL NOT NULL DEFAULT 0,
      expense_amount REAL NOT NULL DEFAULT 0,
      notes_enc TEXT,
      created_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id TEXT,
      user_id TEXT,
      user_email TEXT,
      action TEXT NOT NULL,
      resource_type TEXT,
      resource_id TEXT,
      details_json TEXT NOT NULL DEFAULT '{}',
      ip_address TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_elements_project ON building_elements(tenant_id, project_id, floor_level);
    CREATE INDEX IF NOT EXISTS idx_sheets_project ON drawing_sheets(tenant_id, project_id);
    CREATE INDEX IF NOT EXISTS idx_audit_tenant ON audit_logs(tenant_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);
  `);
}

function getDbStats() {
  const db = getDb();
  const tables = [
    'tenants',
    'users',
    'sessions',
    'projects',
    'drawing_sheets',
    'building_elements',
    'construction_assemblies',
    'procurement_orders',
    'price_book',
    'element_comments',
    'site_logs',
    'clients',
    'vendors',
    'trades_db',
    'schedule_tasks',
    'quotes_vault',
    'bids',
    'finance_models',
    'shared_docs',
    'audit_logs'
  ];
  const counts = {};
  for (const t of tables) {
    counts[t] = db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
  }
  const fileSize = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
  return {
    engine: process.env.DATABASE_URL ? 'SQLite (WAL active) / PostgreSQL ready' : 'SQLite 3 (WAL mode, Foreign Keys ON)',
    file: path.basename(DB_PATH),
    sizeBytes: fileSize,
    counts
  };
}

function logAudit(entry) {
  const db = getDb();
  db.prepare(`
    INSERT INTO audit_logs (tenant_id, user_id, user_email, action, resource_type, resource_id, details_json, ip_address)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.tenantId || null,
    entry.userId || null,
    entry.userEmail || null,
    entry.action,
    entry.resourceType || null,
    entry.resourceId || null,
    JSON.stringify(entry.details || {}),
    entry.ip || '127.0.0.1'
  );
}

module.exports = {
  getDb,
  getDbStats,
  logAudit,
  DB_PATH,
  UPLOADS_DIR
};
