'use strict';

/**
 * Buildnest Solutions — PostgreSQL Connection Pool & Schema Adapter
 * Used automatically when DATABASE_URL is configured (requires `npm install pg`).
 * Supports Supabase, Neon, Render PostgreSQL, AWS RDS, Azure PostgreSQL & Docker.
 */

const fs = require('node:fs');
const path = require('node:path');

let pool = null;
let pgAvailable = false;
let pgVersion = null;
let pgError = null;

function convertPlaceholders(sql) {
  let idx = 0;
  return String(sql).replace(/\?/g, () => `$${++idx}`);
}

function getPool() {
  if (pool) return pool;
  const connStr = process.env.DATABASE_URL;
  if (!connStr) return null;
  let pg;
  try {
    pg = require('pg');
    pgAvailable = true;
  } catch (_) {
    pgAvailable = false;
    pgError = 'Install the PostgreSQL driver with: npm install pg';
    return null;
  }
  const useSsl = connStr.includes('sslmode=require') || process.env.PGSSL === 'true' ||
    (!connStr.includes('localhost') && !connStr.includes('127.0.0.1') && !connStr.includes('@postgres:'));
  pool = new pg.Pool({
    connectionString: connStr,
    ssl: useSsl ? { rejectUnauthorized: process.env.PG_REJECT_UNAUTHORIZED === 'true' } : false,
    max: Number(process.env.PG_POOL_MAX || 12),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 8_000
  });
  pool.on('error', (err) => {
    console.error('[Buildnest PostgreSQL Pool Error]', err.message);
  });
  return pool;
}

async function query(sql, params = []) {
  const p = getPool();
  if (!p) throw new Error(pgError || 'PostgreSQL DATABASE_URL not configured');
  return p.query(convertPlaceholders(sql), params);
}

async function testConnection() {
  const p = getPool();
  if (!p) return { connected: false, reason: pgError || 'DATABASE_URL not set' };
  try {
    const r = await p.query('SELECT version() AS v, current_database() AS db');
    pgVersion = r.rows[0]?.v?.split(' on ')[0] || 'PostgreSQL';
    pgError = null;
    return { connected: true, version: pgVersion, database: r.rows[0]?.db };
  } catch (err) {
    pgError = err.message;
    return { connected: false, reason: err.message };
  }
}

async function applySchema() {
  const p = getPool();
  if (!p) throw new Error(pgError || 'PostgreSQL DATABASE_URL not configured');
  const ddlPath = path.join(__dirname, 'postgres-schema.sql');
  const ddl = fs.readFileSync(ddlPath, 'utf8');
  await p.query(ddl);
  return { ok: true, file: 'db/postgres-schema.sql' };
}

async function getStats() {
  const p = getPool();
  if (!p || !pgVersion) return null;
  const tables = [
    'tenants', 'users', 'sessions', 'projects', 'drawing_sheets',
    'building_elements', 'construction_assemblies', 'price_book',
    'procurement_orders', 'element_comments', 'site_logs', 'audit_logs'
  ];
  const counts = {};
  for (const t of tables) {
    const r = await p.query(`SELECT COUNT(*)::int AS c FROM ${t}`);
    counts[t] = r.rows[0]?.c || 0;
  }
  const sz = await p.query('SELECT pg_database_size(current_database())::bigint AS b');
  return {
    engine: pgVersion,
    file: 'PostgreSQL Server',
    sizeBytes: Number(sz.rows[0]?.b || 0),
    counts
  };
}

async function close() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

function getStatus() {
  return {
    configured: Boolean(process.env.DATABASE_URL),
    driverInstalled: (() => { try { require.resolve('pg'); return true; } catch (_) { return false; } })(),
    pgAvailable,
    connected: Boolean(pgVersion),
    version: pgVersion,
    error: pgError,
    schemaFile: 'db/postgres-schema.sql'
  };
}

module.exports = {
  getPool,
  query,
  testConnection,
  applySchema,
  getStats,
  getStatus,
  close,
  convertPlaceholders
};
