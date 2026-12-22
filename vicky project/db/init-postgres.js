'use strict';

/**
 * CLI helper: Initializes all 13 tables & RLS inside a PostgreSQL database
 * defined by DATABASE_URL (supports local PostgreSQL, Docker, Supabase, Neon, Render).
 *
 * Usage:
 *   npm install pg
 *   set DATABASE_URL=postgres://user:pass@localhost:5432/buildnest_solutions
 *   npm run db:init:pg
 */

const fs = require('node:fs');
const path = require('node:path');

// Load .env if present
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  for (const raw of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    if (k && process.env[k] === undefined) process.env[k] = v;
  }
}

const pg = require('./postgres');

(async () => {
  console.log('\nBuildnest Solutions — PostgreSQL Initializer\n');
  const conn = await pg.testConnection();
  if (!conn.connected) {
    console.error('  ERROR: Could not connect to PostgreSQL:', conn.reason);
    console.error('  Make sure DATABASE_URL is set and `npm install pg` has been run.\n');
    process.exitCode = 1;
    return;
  }
  console.log(`  Connected : ${conn.version} (DB: ${conn.database})`);
  await pg.applySchema();
  const stats = await pg.getStats();
  console.log(`  Schema OK : All 12+ tables & RLS enabled from db/postgres-schema.sql`);
  console.log(`  DB Size   : ${stats.sizeBytes} bytes\n`);
  await pg.close();
})().catch((err) => {
  console.error('  FAILED:', err.message);
  process.exitCode = 1;
});
