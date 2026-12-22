'use strict';

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { URL } = require('node:url');

const { getDb, getDbStats, logAudit, UPLOADS_DIR } = require('./db/database');
const postgres = require('./db/postgres');
const { initErpSchema, seedErpData } = require('./db/erp-extensions');
const { handleErpRoutes } = require('./db/erp-routes');
const { seedDatabase, seedExtensions } = require('./db/seed');
const {
  encryptText, decryptText, encryptBuffer, decryptBuffer,
  hashPassword, verifyPassword, generateSessionToken, hashToken,
  generateCsrfToken, sha256Hex, randomId, KEY_FINGERPRINT
} = require('./db/crypto');

// Zero-dependency .env file loader (existing process.env values take precedence)
(function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) process.env[key] = val;
    }
  } catch (_) {}
})();

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

function getLanUrls() {
  const urls = [`http://127.0.0.1:${PORT}`];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.')) {
        urls.push(`http://${n.address}:${PORT}`);
      }
    }
  }
  return urls;
}
const COOKIE_SECURE_ENV = process.env.COOKIE_SECURE;
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours
const PUBLIC_DIR = path.join(__dirname, 'public');

function safeJsonParse(str, fallback) {
  try { return JSON.parse(str); } catch (_) { return fallback; }
}

// Initialize SQL database and seed demo enterprise data if empty
getDb();
initErpSchema(getDb());
seedDatabase();
seedExtensions();
seedErpData(getDb());

// Cleanup expired sessions periodically
setInterval(() => {
  try {
    getDb().prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  } catch (_) {}
}, 15 * 60 * 1000).unref();

// In-memory rate limiter for auth endpoints (brute-force protection)
const loginAttempts = new Map();
function isRateLimited(key, maxAttempts = 12, windowMs = 60_000) {
  const now = Date.now();
  const entry = loginAttempts.get(key) || { count: 0, resetAt: now + windowMs };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + windowMs;
  }
  entry.count += 1;
  loginAttempts.set(key, entry);
  return entry.count > maxAttempts;
}

// Live multi-user SSE subscribers keyed by tenantId
const sseClients = new Map();
function broadcastTenant(tenantId, eventType, payload) {
  const set = sseClients.get(tenantId);
  if (!set || set.size === 0) return;
  const frame = `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of set) {
    try { res.write(frame); } catch (_) { set.delete(res); }
  }
}

// MIME map
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.woff2': 'font/woff2'
};

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self';"
  );
}

function sendJson(res, status, data, extraHeaders = {}) {
  setSecurityHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const map = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try { map[k] = decodeURIComponent(v); } catch (_) { map[k] = v; }
  }
  return map;
}

function isSecureRequest(req) {
  if (COOKIE_SECURE_ENV === 'true') return true;
  if (COOKIE_SECURE_ENV === 'false') return false;
  return req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || '127.0.0.1';
}

function readJsonBody(req, maxBytes = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (msg, statusCode) => {
      if (settled) return;
      settled = true;
      const err = new Error(msg);
      err.statusCode = statusCode;
      reject(err);
    };
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        fail('Payload too large', 413);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      if (total === 0) { settled = true; return resolve({}); }
      try {
        settled = true;
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_) {
        const err = new Error('Invalid JSON payload');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', (e) => fail(e.message || 'Stream error', 400));
  });
}

function getAuthSession(req) {
  const cookies = parseCookies(req);
  let rawToken = cookies.bns_session || null;
  if (!rawToken) {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) rawToken = auth.slice(7).trim();
  }
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const db = getDb();
  const row = db.prepare(`
    SELECT s.token_hash, s.user_id, s.tenant_id, s.expires_at,
           u.full_name, u.email, u.role, u.title, u.avatar_color, u.is_active,
           t.name AS tenant_name, t.plan AS tenant_plan
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    JOIN tenants t ON t.id = s.tenant_id
    WHERE s.token_hash = ?
  `).get(tokenHash);
  if (!row || !row.is_active || row.expires_at < Date.now()) {
    if (row) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return {
    tokenHash,
    csrfToken: generateCsrfToken(tokenHash),
    user: {
      id: row.user_id,
      tenantId: row.tenant_id,
      tenantName: row.tenant_name,
      tenantPlan: row.tenant_plan,
      fullName: row.full_name,
      email: row.email,
      role: row.role,
      title: row.title,
      avatarColor: row.avatar_color
    }
  };
}

function requireAuth(req, res, allowedRoles = null) {
  const session = getAuthSession(req);
  if (!session) {
    sendError(res, 401, 'Authentication required');
    return null;
  }
  // CSRF check for mutating requests authenticated via cookie
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const headerCsrf = req.headers['x-csrf-token'];
    if (headerCsrf !== session.csrfToken) {
      sendError(res, 403, 'Invalid CSRF token');
      return null;
    }
  }
  if (allowedRoles && !allowedRoles.includes(session.user.role)) {
    sendError(res, 403, `Role ${session.user.role} lacks permission for this action`);
    return null;
  }
  return session;
}

function buildCookieHeader(token, maxAgeSec, req = null) {
  const parts = [
    `bns_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSec}`
  ];
  if (req && isSecureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

function computeElementQuantity(el) {
  const w = Number(el.dim_w) || 0;
  const h = Number(el.dim_h) || 0;
  const d = Number(el.dim_d) || 0;
  switch (el.category) {
    case 'wall': return Math.max(w, d); // LF
    case 'beam':
    case 'plumbing':
    case 'hvac':
    case 'electrical':
      return el.unit === 'EA' ? 1 : Math.max(w, h, d);
    case 'slab': return w * h * d; // CF
    case 'finish':
    case 'roof':
      return el.unit === 'LF' ? Math.max(w, d) : w * d; // SF
    case 'column':
    case 'door':
    case 'window':
    default:
      return 1;
  }
}

function formatProject(row, db) {
  const els = db.prepare('SELECT category, unit, dim_w, dim_h, dim_d, unit_rate, labour_hrs_unit, wastage_pct, review_status FROM building_elements WHERE project_id = ? AND tenant_id = ?')
    .all(row.id, row.tenant_id);
  let totalMaterialCost = 0;
  let totalLabourHours = 0;
  let verifiedCount = 0;
  for (const el of els) {
    const netQty = computeElementQuantity(el);
    const grossQty = netQty * (1 + (Number(el.wastage_pct) || 0) / 100);
    totalMaterialCost += grossQty * (Number(el.unit_rate) || 0);
    totalLabourHours += netQty * (Number(el.labour_hrs_unit) || 0);
    if (el.review_status === 'verified') verifiedCount += 1;
  }
  let costParams = { labourRate: 68, equipmentPct: 6, transportPct: 3.5, taxPct: 8.25, overheadPct: 10, profitPct: 12, scenario: 'average' };
  try { costParams = { ...costParams, ...JSON.parse(row.cost_params_json || '{}') }; } catch (_) {}
  const labourCost = totalLabourHours * (costParams.labourRate || 68);
  const direct = totalMaterialCost + labourCost;
  const equipment = direct * ((costParams.equipmentPct || 0) / 100);
  const transport = totalMaterialCost * ((costParams.transportPct || 0) / 100);
  const subtotal = direct + equipment + transport;
  const overhead = subtotal * ((costParams.overheadPct || 0) / 100);
  const profit = (subtotal + overhead) * ((costParams.profitPct || 0) / 100);
  const tax = (totalMaterialCost + transport) * ((costParams.taxPct || 0) / 100);
  const estimateTotal = subtotal + overhead + profit + tax;

  const sheetCount = db.prepare('SELECT COUNT(*) AS c FROM drawing_sheets WHERE project_id = ? AND tenant_id = ?').get(row.id, row.tenant_id).c;

  return {
    id: row.id,
    code: row.code,
    name: row.name,
    clientName: decryptText(row.client_name_enc),
    clientContact: decryptText(row.client_contact_enc),
    location: row.location,
    buildingType: row.building_type,
    units: row.units,
    currency: row.currency,
    floorsCount: row.floors_count,
    trades: JSON.parse(row.trades_json || '[]'),
    status: row.status,
    confidencePct: row.confidence_pct,
    dueDate: row.due_date,
    scopeNotes: decryptText(row.scope_notes_enc),
    costParams,
    elementCount: els.length,
    verifiedCount,
    sheetCount,
    estimateTotal: Math.round(estimateTotal),
    materialCost: Math.round(totalMaterialCost),
    labourCost: Math.round(labourCost),
    updatedAt: row.updated_at,
    createdAt: row.created_at
  };
}

function safeTrim(val, max = 200) {
  return String(val ?? '').trim().slice(0, max);
}

// ============================================================================
// HTTP API Router
// ============================================================================
async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;
  const method = req.method;
  const db = getDb();
  const ip = getClientIp(req);

  // Public health check
  if (pathname === '/api/health' && (method === 'GET' || method === 'HEAD')) {
    const payload = JSON.stringify({
      ok: true,
      brand: 'Buildnest Solutions',
      db: getDbStats().engine,
      postgres: postgres.getStatus(),
      uptimeSec: Math.round(process.uptime())
    });
    setSecurityHeaders(res);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(method === 'HEAD' ? undefined : payload);
  }

  // Device / Local Network share links
  if (pathname === '/api/network' && method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    const urls = getLanUrls();
    return sendJson(res, 200, {
      port: PORT,
      host: HOST,
      localUrl: urls[0],
      lanUrls: urls.slice(1),
      allUrls: urls
    });
  }

  // ---- AUTH: Login ----
  if (pathname === '/api/auth/login' && method === 'POST') {
    if (isRateLimited(`login:${ip}`, 15, 60_000)) {
      return sendError(res, 429, 'Too many login attempts. Please wait a minute.');
    }
    const body = await readJsonBody(req);
    const email = safeTrim(body.email, 190).toLowerCase();
    const password = String(body.password || '');
    if (!email || !password) return sendError(res, 400, 'Email and password are required');

    const user = db.prepare(`
      SELECT u.*, t.name AS tenant_name, t.plan AS tenant_plan
      FROM users u JOIN tenants t ON t.id = u.tenant_id
      WHERE LOWER(u.email) = ? LIMIT 1
    `).get(email);

    if (!user || !user.is_active || !verifyPassword(password, user.password_hash)) {
      logAudit({
        tenantId: user?.tenant_id || null, userEmail: email,
        action: 'AUTH_LOGIN_FAILED', resourceType: 'session', ip
      });
      return sendError(res, 401, 'Invalid email or password');
    }

    const rawToken = generateSessionToken();
    const tokenHash = hashToken(rawToken);
    db.prepare(`
      INSERT INTO sessions (token_hash, user_id, tenant_id, ip_address, user_agent, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(tokenHash, user.id, user.tenant_id, ip, safeTrim(req.headers['user-agent'], 200), Date.now() + SESSION_TTL_MS);
    db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(user.id);

    logAudit({
      tenantId: user.tenant_id, userId: user.id, userEmail: user.email,
      action: 'AUTH_LOGIN_SUCCESS', resourceType: 'session', resourceId: user.id, ip
    });

    return sendJson(res, 200, {
      user: {
        id: user.id, tenantId: user.tenant_id, tenantName: user.tenant_name, tenantPlan: user.tenant_plan,
        fullName: user.full_name, email: user.email, role: user.role, title: user.title, avatarColor: user.avatar_color
      },
      csrfToken: generateCsrfToken(tokenHash)
    }, { 'Set-Cookie': buildCookieHeader(rawToken, SESSION_TTL_MS / 1000, req) });
  }

  // ---- AUTH: Register new user (joins workspace tenant with VIEWER/ESTIMATOR or creates own) ----
  if (pathname === '/api/auth/register' && method === 'POST') {
    if (isRateLimited(`reg:${ip}`, 8, 60_000)) {
      return sendError(res, 429, 'Too many registration requests.');
    }
    const body = await readJsonBody(req);
    const fullName = safeTrim(body.fullName, 120);
    const email = safeTrim(body.email, 190).toLowerCase();
    const password = String(body.password || '');
    const title = safeTrim(body.title || 'Project Team Member', 80);

    if (!fullName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return sendError(res, 400, 'Please enter a valid full name and email address');
    }
    if (password.length < 8) {
      return sendError(res, 400, 'Password must be at least 8 characters');
    }

    const tenantId = 'ten_buildnest_hq';
    const exists = db.prepare('SELECT id FROM users WHERE tenant_id = ? AND LOWER(email) = ?').get(tenantId, email);
    if (exists) return sendError(res, 409, 'An account with this email already exists');

    // New self-registered accounts default to ESTIMATOR so they can collaborate safely (never self-assign ADMIN)
    const userId = randomId('usr');
    const role = 'ESTIMATOR';
    const colors = ['#29c5f6', '#38bdf8', '#10b981', '#a78bfa', '#f59e0b'];
    const avatarColor = colors[Math.floor(Math.random() * colors.length)];
    db.prepare(`
      INSERT INTO users (id, tenant_id, full_name, email, password_hash, role, title, avatar_color)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, tenantId, fullName, email, hashPassword(password), role, title, avatarColor);

    // Grant membership to existing projects
    const prjs = db.prepare('SELECT id FROM projects WHERE tenant_id = ?').all(tenantId);
    const insMem = db.prepare('INSERT OR IGNORE INTO project_members (project_id, user_id, permission) VALUES (?, ?, ?)');
    for (const p of prjs) insMem.run(p.id, userId, 'edit');

    const rawToken = generateSessionToken();
    const tokenHash = hashToken(rawToken);
    db.prepare(`
      INSERT INTO sessions (token_hash, user_id, tenant_id, ip_address, user_agent, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(tokenHash, userId, tenantId, ip, safeTrim(req.headers['user-agent'], 200), Date.now() + SESSION_TTL_MS);

    logAudit({
      tenantId, userId, userEmail: email,
      action: 'USER_REGISTERED', resourceType: 'user', resourceId: userId, details: { role }, ip
    });

    const tenant = db.prepare('SELECT name, plan FROM tenants WHERE id = ?').get(tenantId);
    return sendJson(res, 201, {
      user: { id: userId, tenantId, tenantName: tenant.name, tenantPlan: tenant.plan, fullName, email, role, title, avatarColor },
      csrfToken: generateCsrfToken(tokenHash)
    }, { 'Set-Cookie': buildCookieHeader(rawToken, SESSION_TTL_MS / 1000, req) });
  }

  // ---- AUTH: Session info ----
  if (pathname === '/api/auth/me' && method === 'GET') {
    const session = getAuthSession(req);
    if (!session) return sendJson(res, 200, { user: null });
    return sendJson(res, 200, { user: session.user, csrfToken: session.csrfToken });
  }

  // ---- AUTH: Logout ----
  if (pathname === '/api/auth/logout' && method === 'POST') {
    const session = getAuthSession(req);
    if (session) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(session.tokenHash);
      logAudit({
        tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
        action: 'AUTH_LOGOUT', resourceType: 'session', ip
      });
    }
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildCookieHeader('', 0, req) });
  }

  // ---- LIVE SSE STREAM (Multi-user sync) ----
  if (pathname === '/api/events' && method === 'GET') {
    const session = getAuthSession(req);
    if (!session) return sendError(res, 401, 'Authentication required');
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive'
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ user: session.user.fullName, role: session.user.role, onlineAt: new Date().toISOString() })}\n\n`);
    const tid = session.user.tenantId;
    if (!sseClients.has(tid)) sseClients.set(tid, new Set());
    sseClients.get(tid).add(res);
    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch (_) {}
    }, 25_000);
    req.on('close', () => {
      clearInterval(heartbeat);
      const set = sseClients.get(tid);
      if (set) set.delete(res);
    });
    return;
  }

  // ---- PROJECTS ----
  if (pathname === '/api/projects' && method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    const rows = db.prepare('SELECT * FROM projects WHERE tenant_id = ? ORDER BY updated_at DESC').all(session.user.tenantId);
    return sendJson(res, 200, { projects: rows.map((r) => formatProject(r, db)) });
  }

  if (pathname === '/api/projects' && method === 'POST') {
    const session = requireAuth(req, res, ['ADMIN', 'ESTIMATOR', 'ENGINEER']);
    if (!session) return;
    const body = await readJsonBody(req);
    const name = safeTrim(body.name, 140);
    const clientName = safeTrim(body.clientName || 'Confidential Client', 120);
    const location = safeTrim(body.location || 'Austin, TX', 120);
    if (!name) return sendError(res, 400, 'Project name is required');

    const id = randomId('prj');
    const code = `BNS-2026-${String(Math.floor(100 + Math.random() * 899))}`;
    const floors = Math.min(Math.max(parseInt(body.floorsCount, 10) || 2, 1), 6);
    const buildingType = safeTrim(body.buildingType || 'Commercial Mid-Rise', 64);
    const units = body.units === 'metric' ? 'metric' : 'imperial';
    const currency = safeTrim(body.currency || 'USD', 8).toUpperCase();
    const trades = Array.isArray(body.trades) && body.trades.length ? body.trades.slice(0, 12).map((t) => safeTrim(t, 32)) : ['Concrete', 'Framing', 'Doors & Windows', 'Plumbing', 'HVAC', 'Electrical'];

    db.prepare(`
      INSERT INTO projects (
        id, tenant_id, code, name, client_name_enc, client_contact_enc, location,
        building_type, units, currency, floors_count, trades_json, status, confidence_pct,
        due_date, scope_notes_enc, cost_params_json, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AI drafted', 93.5, ?, ?, ?, ?)
    `).run(
      id, session.user.tenantId, code, name,
      encryptText(clientName),
      encryptText(safeTrim(body.clientContact || '', 160)),
      location, buildingType, units, currency, floors,
      JSON.stringify(trades),
      safeTrim(body.dueDate || '2027-01-31', 20),
      encryptText(safeTrim(body.scopeNotes || 'Initial project scope encrypted with AES-256-GCM.', 1000)),
      JSON.stringify({ labourRate: 68, equipmentPct: 6, transportPct: 3.5, taxPct: 8.25, overheadPct: 10, profitPct: 12, scenario: 'average' }),
      session.user.id
    );

    // Seed default sheets & starter 3D structure so the new project immediately renders in 2D & 3D!
    const sheetDefs = [
      { key: 'A101', num: 'A-101', title: 'Ground Floor Plan', disc: 'Architectural', floor: 1 },
      { key: 'S101', num: 'S-101', title: 'Structural Foundation & Frame', disc: 'Structural', floor: 1 },
      { key: 'M101', num: 'M-101', title: 'Mechanical & Plumbing Layout', disc: 'Mechanical', floor: 1 },
      { key: 'E101', num: 'E-101', title: 'Electrical Distribution Plan', disc: 'Electrical', floor: 1 }
    ];
    const sheetIds = {};
    const insS = db.prepare(`INSERT INTO drawing_sheets (id, tenant_id, project_id, sheet_number, title, discipline, floor_level, revision, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'Rev A', ?)`);
    for (const s of sheetDefs) {
      const sid = `${id}_sht_${s.key}`;
      sheetIds[s.key] = sid;
      insS.run(sid, session.user.tenantId, id, s.num, s.title, s.disc, s.floor, session.user.id);
    }

    const insEl = db.prepare(`
      INSERT INTO building_elements (
        id, tenant_id, project_id, sheet_id, element_code, category, discipline, name,
        floor_level, pos_x, pos_y, pos_z, dim_w, dim_h, dim_d, color_hex,
        material_spec, unit, unit_rate, labour_hrs_unit, wastage_pct,
        confidence_pct, review_status, metadata_json, updated_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const w = 36, d = 24, fh = 11;
    insEl.run(randomId('el'), session.user.tenantId, id, sheetIds.S101, 'FND-01', 'slab', 'Structural Framing', 'Reinforced Foundation Slab', 1, 0, -0.6, 0, w + 2, 1.2, d + 2, '#4b5e7a', '4000 PSI Concrete Mat', 'CF', 11.5, 0.04, 7, 98, 'verified', '{}', session.user.id);
    for (let f = 1; f <= floors; f++) {
      const by = (f - 1) * fh;
      insEl.run(randomId('el'), session.user.tenantId, id, sheetIds.A101, `EW-L${f}-N`, 'wall', 'Exterior Envelope', `L${f} North Exterior Wall`, f, 0, by + 5, -d / 2 + 0.35, w, 10, 0.7, '#334e7a', '6" Stud Wall + Cladding', 'LF', 46, 0.38, 8, 95, 'ai_detected', '{}', session.user.id);
      insEl.run(randomId('el'), session.user.tenantId, id, sheetIds.A101, `EW-L${f}-S`, 'wall', 'Exterior Envelope', `L${f} South Exterior Wall`, f, 0, by + 5, d / 2 - 0.35, w, 10, 0.7, '#334e7a', '6" Stud Wall + Cladding', 'LF', 46, 0.38, 8, 95, 'ai_detected', '{}', session.user.id);
      insEl.run(randomId('el'), session.user.tenantId, id, sheetIds.A101, `EW-L${f}-W`, 'wall', 'Exterior Envelope', `L${f} West Exterior Wall`, f, -w / 2 + 0.35, by + 5, 0, 0.7, 10, d, '#334e7a', '6" Stud Wall + Cladding', 'LF', 46, 0.38, 8, 95, 'ai_detected', '{}', session.user.id);
      insEl.run(randomId('el'), session.user.tenantId, id, sheetIds.A101, `EW-L${f}-E`, 'wall', 'Exterior Envelope', `L${f} East Exterior Wall`, f, w / 2 - 0.35, by + 5, 0, 0.7, 10, d, '#334e7a', '6" Stud Wall + Cladding', 'LF', 46, 0.38, 8, 95, 'ai_detected', '{}', session.user.id);
      insEl.run(randomId('el'), session.user.tenantId, id, sheetIds.A101, `FLR-L${f}`, 'finish', 'Architectural Finishes', `L${f} Commercial Flooring`, f, 0, by + 0.1, 0, w - 1.2, 0.2, d - 1.2, '#1f4e5f', 'Commercial Porcelain Tile', 'SF', 6.4, 0.08, 10, 96, 'ai_detected', '{}', session.user.id);
      insEl.run(randomId('el'), session.user.tenantId, id, sheetIds.M101, `HVAC-L${f}`, 'hvac', 'HVAC', `L${f} Supply Trunk Duct`, f, 0, by + 9.2, 0, w - 6, 1.0, 2.0, '#22c55e', '22 Ga Galvanized Duct', 'LF', 42, 0.35, 6, 93, 'ai_detected', '{}', session.user.id);
      insEl.run(randomId('el'), session.user.tenantId, id, sheetIds.E101, `ELC-L${f}`, 'electrical', 'Electrical', `L${f} Lighting Conduit Run`, f, 0, by + 9.5, -4, w - 6, 0.35, 0.6, '#facc15', '1" EMT Conduit', 'LF', 14.5, 0.14, 7, 94, 'ai_detected', '{}', session.user.id);
    }
    insEl.run(randomId('el'), session.user.tenantId, id, sheetIds.S101, 'ROOF-01', 'roof', 'Exterior Envelope', 'Insulated TPO Roof Deck', floors + 1, 0, floors * fh + 0.3, 0, w + 1, 0.8, d + 1, '#1e3a5f', '60-mil TPO Membrane', 'SF', 9.8, 0.09, 10, 97, 'verified', '{}', session.user.id);

    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'PROJECT_CREATED', resourceType: 'project', resourceId: id, details: { name, code, floors }, ip
    });

    const created = formatProject(db.prepare('SELECT * FROM projects WHERE id = ?').get(id), db);
    broadcastTenant(session.user.tenantId, 'project_updated', { projectId: id, by: session.user.fullName, action: 'created' });
    return sendJson(res, 201, { project: created });
  }

  // ---- SINGLE PROJECT DETAIL (with sheets, elements, assemblies) ----
  const projMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)$/);
  if (projMatch) {
    const projectId = projMatch[1];
    if (method === 'GET') {
      const session = requireAuth(req, res);
      if (!session) return;
      const row = db.prepare('SELECT * FROM projects WHERE id = ? AND tenant_id = ?').get(projectId, session.user.tenantId);
      if (!row) return sendError(res, 404, 'Project not found');
      const sheets = db.prepare('SELECT id, sheet_number, title, discipline, floor_level, revision, file_name, mime_type, sha256_hash, byte_size, scale_label, scale_factor, created_at FROM drawing_sheets WHERE project_id = ? AND tenant_id = ? ORDER BY sheet_number ASC')
        .all(projectId, session.user.tenantId);
      const elements = db.prepare('SELECT * FROM building_elements WHERE project_id = ? AND tenant_id = ? ORDER BY floor_level ASC, category ASC, element_code ASC')
        .all(projectId, session.user.tenantId)
        .map((e) => ({ ...e, metadata: JSON.parse(e.metadata_json || '{}'), computedQty: computeElementQuantity(e) }));
      const assemblies = db.prepare('SELECT * FROM construction_assemblies WHERE tenant_id = ?')
        .all(session.user.tenantId)
        .map((a) => ({ ...a, items: JSON.parse(a.items_json || '[]') }));
      return sendJson(res, 200, { project: formatProject(row, db), sheets, elements, assemblies });
    }

    if (method === 'PATCH') {
      const session = requireAuth(req, res, ['ADMIN', 'ESTIMATOR', 'ENGINEER']);
      if (!session) return;
      const row = db.prepare('SELECT * FROM projects WHERE id = ? AND tenant_id = ?').get(projectId, session.user.tenantId);
      if (!row) return sendError(res, 404, 'Project not found');
      const body = await readJsonBody(req);
      const allowedStatuses = ['AI drafted', 'In review', 'Sent', 'Won'];
      const status = body.status && allowedStatuses.includes(body.status) ? body.status : row.status;
      const name = body.name ? safeTrim(body.name, 140) : row.name;
      const location = body.location ? safeTrim(body.location, 120) : row.location;
      const clientNameEnc = body.clientName ? encryptText(safeTrim(body.clientName, 120)) : row.client_name_enc;
      const prevParams = safeJsonParse(row.cost_params_json, {});
      let costParamsObj = prevParams;
      if (body.costParams && typeof body.costParams === 'object') {
        const cp = body.costParams;
        costParamsObj = {
          labourRate: Math.max(0, Number(cp.labourRate ?? prevParams.labourRate ?? 68)),
          equipmentPct: Math.min(Math.max(0, Number(cp.equipmentPct ?? prevParams.equipmentPct ?? 6)), 100),
          transportPct: Math.min(Math.max(0, Number(cp.transportPct ?? prevParams.transportPct ?? 3.5)), 100),
          taxPct: Math.min(Math.max(0, Number(cp.taxPct ?? prevParams.taxPct ?? 8.25)), 50),
          overheadPct: Math.min(Math.max(0, Number(cp.overheadPct ?? prevParams.overheadPct ?? 10)), 100),
          profitPct: Math.min(Math.max(0, Number(cp.profitPct ?? prevParams.profitPct ?? 12)), 100),
          scenario: ['low', 'average', 'high'].includes(cp.scenario) ? cp.scenario : (prevParams.scenario || 'average')
        };
      }
      const scopeNotesEnc = body.scopeNotes !== undefined ? encryptText(safeTrim(body.scopeNotes, 1000)) : row.scope_notes_enc;
      db.prepare(`UPDATE projects SET name = ?, location = ?, client_name_enc = ?, status = ?, cost_params_json = ?, scope_notes_enc = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`)
        .run(name, location, clientNameEnc, status, JSON.stringify(costParamsObj), scopeNotesEnc, projectId, session.user.tenantId);
      logAudit({
        tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
        action: 'PROJECT_UPDATED', resourceType: 'project', resourceId: projectId, details: { status, name }, ip
      });
      broadcastTenant(session.user.tenantId, 'project_updated', { projectId, by: session.user.fullName });
      return sendJson(res, 200, { project: formatProject(db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId), db) });
    }

    if (method === 'DELETE') {
      const session = requireAuth(req, res, ['ADMIN']);
      if (!session) return;
      const row = db.prepare('SELECT id, code, name FROM projects WHERE id = ? AND tenant_id = ?').get(projectId, session.user.tenantId);
      if (!row) return sendError(res, 404, 'Project not found');
      const sheets = db.prepare('SELECT storage_path FROM drawing_sheets WHERE project_id = ? AND tenant_id = ?').all(projectId, session.user.tenantId);
      for (const s of sheets) {
        if (s.storage_path) {
          const fp = path.join(UPLOADS_DIR, path.basename(s.storage_path));
          try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
        }
      }
      db.prepare('DELETE FROM projects WHERE id = ? AND tenant_id = ?').run(projectId, session.user.tenantId);
      logAudit({
        tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
        action: 'PROJECT_DELETED', resourceType: 'project', resourceId: projectId, details: { code: row.code, name: row.name }, ip
      });
      broadcastTenant(session.user.tenantId, 'project_updated', { projectId, by: session.user.fullName, action: 'deleted' });
      return sendJson(res, 200, { ok: true });
    }
  }

  // ---- BUILDING ELEMENTS (2D Takeoff <-> 3D Studio <-> BOQ single source of truth) ----
  const elemAddMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/elements$/);
  if (elemAddMatch && method === 'POST') {
    const session = requireAuth(req, res, ['ADMIN', 'ESTIMATOR', 'ENGINEER']);
    if (!session) return;
    const projectId = elemAddMatch[1];
    const prj = db.prepare('SELECT id FROM projects WHERE id = ? AND tenant_id = ?').get(projectId, session.user.tenantId);
    if (!prj) return sendError(res, 404, 'Project not found');
    const b = await readJsonBody(req);
    const id = randomId('el');
    const category = safeTrim(b.category || 'wall', 32);
    const discipline = safeTrim(b.discipline || 'Interior Walls', 32);
    const name = safeTrim(b.name || `New ${category}`, 120);
    const code = safeTrim(b.elementCode || `${category.slice(0, 3).toUpperCase()}-${Math.floor(100 + Math.random() * 899)}`, 32);
    db.prepare(`
      INSERT INTO building_elements (
        id, tenant_id, project_id, sheet_id, element_code, category, discipline, name,
        floor_level, pos_x, pos_y, pos_z, dim_w, dim_h, dim_d, color_hex,
        material_spec, unit, unit_rate, labour_hrs_unit, wastage_pct,
        confidence_pct, review_status, metadata_json, updated_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, session.user.tenantId, projectId, b.sheetId || null, code, category, discipline, name,
      parseInt(b.floorLevel, 10) || 1,
      Number(b.posX) || 0, Number(b.posY) || 5, Number(b.posZ) || 0,
      Math.max(0.2, Number(b.dimW) || 10), Math.max(0.2, Number(b.dimH) || 10), Math.max(0.2, Number(b.dimD) || 0.6),
      safeTrim(b.colorHex || '#29c5f6', 16),
      safeTrim(b.materialSpec || 'User-measured assembly', 200),
      safeTrim(b.unit || 'LF', 16),
      Math.max(0, Number(b.unitRate) || 32),
      Math.max(0, Number(b.labourHrsUnit) || 0.25),
      Math.min(Math.max(Number(b.wastagePct) || 5, 0), 50),
      100, 'verified', JSON.stringify(b.metadata || {}), session.user.id
    );
    db.prepare("UPDATE projects SET updated_at = datetime('now') WHERE id = ?").run(projectId);
    const created = db.prepare('SELECT * FROM building_elements WHERE id = ?').get(id);
    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'ELEMENT_CREATED', resourceType: 'building_element', resourceId: id, details: { projectId, code, name }, ip
    });
    broadcastTenant(session.user.tenantId, 'elements_changed', { projectId, elementId: id, by: session.user.fullName });
    return sendJson(res, 201, { element: { ...created, metadata: JSON.parse(created.metadata_json || '{}'), computedQty: computeElementQuantity(created) } });
  }

  const elemMatch = pathname.match(/^\/api\/elements\/([a-zA-Z0-9_-]+)$/);
  if (elemMatch) {
    const elId = elemMatch[1];
    if (method === 'PATCH') {
      const session = requireAuth(req, res, ['ADMIN', 'ESTIMATOR', 'ENGINEER']);
      if (!session) return;
      const existing = db.prepare('SELECT * FROM building_elements WHERE id = ? AND tenant_id = ?').get(elId, session.user.tenantId);
      if (!existing) return sendError(res, 404, 'Element not found');
      const b = await readJsonBody(req);
      const reviewStatus = ['ai_detected', 'verified', 'flagged'].includes(b.reviewStatus) ? b.reviewStatus : existing.review_status;
      // Engineers/Admins can approve; Estimators can edit geometry & costs
      db.prepare(`
        UPDATE building_elements
        SET name = ?, dim_w = ?, dim_h = ?, dim_d = ?, unit_rate = ?, wastage_pct = ?,
            material_spec = ?, review_status = ?, updated_by = ?, updated_at = datetime('now')
        WHERE id = ? AND tenant_id = ?
      `).run(
        b.name !== undefined ? safeTrim(b.name, 140) : existing.name,
        b.dimW !== undefined ? Math.max(0.1, Number(b.dimW) || existing.dim_w) : existing.dim_w,
        b.dimH !== undefined ? Math.max(0.1, Number(b.dimH) || existing.dim_h) : existing.dim_h,
        b.dimD !== undefined ? Math.max(0.1, Number(b.dimD) || existing.dim_d) : existing.dim_d,
        b.unitRate !== undefined ? Math.max(0, Number(b.unitRate) || 0) : existing.unit_rate,
        b.wastagePct !== undefined ? Math.min(Math.max(Number(b.wastagePct) || 0, 0), 50) : existing.wastage_pct,
        b.materialSpec !== undefined ? safeTrim(b.materialSpec, 220) : existing.material_spec,
        reviewStatus, session.user.id, elId, session.user.tenantId
      );
      db.prepare("UPDATE projects SET updated_at = datetime('now') WHERE id = ?").run(existing.project_id);
      const updated = db.prepare('SELECT * FROM building_elements WHERE id = ?').get(elId);
      logAudit({
        tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
        action: 'ELEMENT_UPDATED', resourceType: 'building_element', resourceId: elId,
        details: { code: existing.element_code, dimW: updated.dim_w, dimH: updated.dim_h, dimD: updated.dim_d, reviewStatus }, ip
      });
      broadcastTenant(session.user.tenantId, 'elements_changed', { projectId: existing.project_id, elementId: elId, by: session.user.fullName });
      return sendJson(res, 200, { element: { ...updated, metadata: JSON.parse(updated.metadata_json || '{}'), computedQty: computeElementQuantity(updated) } });
    }
    if (method === 'DELETE') {
      const session = requireAuth(req, res, ['ADMIN', 'ENGINEER']);
      if (!session) return;
      const existing = db.prepare('SELECT * FROM building_elements WHERE id = ? AND tenant_id = ?').get(elId, session.user.tenantId);
      if (!existing) return sendError(res, 404, 'Element not found');
      db.prepare('DELETE FROM building_elements WHERE id = ? AND tenant_id = ?').run(elId, session.user.tenantId);
      logAudit({
        tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
        action: 'ELEMENT_DELETED', resourceType: 'building_element', resourceId: elId, details: { code: existing.element_code }, ip
      });
      broadcastTenant(session.user.tenantId, 'elements_changed', { projectId: existing.project_id, elementId: elId, by: session.user.fullName });
      return sendJson(res, 200, { ok: true });
    }
  }

  // ---- ENCRYPTED DRAWING UPLOAD & DOWNLOAD ----
  const sheetUploadMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/sheets$/);
  if (sheetUploadMatch && method === 'POST') {
    const session = requireAuth(req, res, ['ADMIN', 'ESTIMATOR', 'ENGINEER']);
    if (!session) return;
    const projectId = sheetUploadMatch[1];
    const prj = db.prepare('SELECT id FROM projects WHERE id = ? AND tenant_id = ?').get(projectId, session.user.tenantId);
    if (!prj) return sendError(res, 404, 'Project not found');
    const b = await readJsonBody(req, 12 * 1024 * 1024);
    const sheetNumber = safeTrim(b.sheetNumber || 'A-201', 24);
    const title = safeTrim(b.title || 'Uploaded Construction Drawing', 120);
    const discipline = safeTrim(b.discipline || 'Architectural', 32);
    const floorLevel = Math.max(1, parseInt(b.floorLevel, 10) || 1);
    const revision = safeTrim(b.revision || 'Rev A', 16);
    const fileName = safeTrim(b.fileName || `${sheetNumber}.bin`, 120).replace(/[^\w.\- ]/g, '_');
    const allowedMime = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/svg+xml', 'text/plain', 'application/octet-stream'];
    const mimeType = allowedMime.includes(b.mimeType) ? b.mimeType : 'application/octet-stream';

    let storagePath = null;
    let sha256Hash = null;
    let byteSize = 0;
    const sheetId = randomId('sht');

    if (typeof b.dataBase64 === 'string' && b.dataBase64.length > 0) {
      const cleanB64 = b.dataBase64.includes(',') ? b.dataBase64.split(',')[1] : b.dataBase64;
      const rawBuf = Buffer.from(cleanB64, 'base64');
      byteSize = rawBuf.length;
      sha256Hash = sha256Hex(rawBuf);
      const encryptedBlob = encryptBuffer(rawBuf);
      storagePath = `${sheetId}.bnes`;
      fs.writeFileSync(path.join(UPLOADS_DIR, storagePath), encryptedBlob);
    }

    db.prepare(`
      INSERT INTO drawing_sheets (id, tenant_id, project_id, sheet_number, title, discipline, floor_level, revision, file_name, mime_type, storage_path, sha256_hash, byte_size, uploaded_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(sheetId, session.user.tenantId, projectId, sheetNumber, title, discipline, floorLevel, revision, fileName, mimeType, storagePath, sha256Hash, byteSize, session.user.id);

    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'DRAWING_UPLOADED_ENCRYPTED', resourceType: 'drawing_sheet', resourceId: sheetId,
      details: { sheetNumber, fileName, byteSize, sha256: sha256Hash?.slice(0, 16) }, ip
    });
    broadcastTenant(session.user.tenantId, 'project_updated', { projectId, by: session.user.fullName });
    const row = db.prepare('SELECT id, sheet_number, title, discipline, floor_level, revision, file_name, mime_type, sha256_hash, byte_size, scale_label, created_at FROM drawing_sheets WHERE id = ?').get(sheetId);
    return sendJson(res, 201, { sheet: row });
  }

  const sheetFileMatch = pathname.match(/^\/api\/sheets\/([a-zA-Z0-9_-]+)\/file$/);
  if (sheetFileMatch && method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    const row = db.prepare('SELECT * FROM drawing_sheets WHERE id = ? AND tenant_id = ?').get(sheetFileMatch[1], session.user.tenantId);
    if (!row || !row.storage_path) return sendError(res, 404, 'No encrypted binary attached to this sheet');
    const fullPath = path.join(UPLOADS_DIR, path.basename(row.storage_path));
    if (!fs.existsSync(fullPath)) return sendError(res, 404, 'Encrypted drawing file missing');
    const decrypted = decryptBuffer(fs.readFileSync(fullPath));
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': row.mime_type || 'application/octet-stream',
      'Content-Disposition': `inline; filename="${row.file_name || row.sheet_number}"`,
      'X-Buildnest-Integrity-SHA256': row.sha256_hash || ''
    });
    return res.end(decrypted);
  }

  const sheetDelMatch = pathname.match(/^\/api\/sheets\/([a-zA-Z0-9_-]+)$/);
  if (sheetDelMatch && method === 'PATCH') {
    const session = requireAuth(req, res, ['ADMIN', 'ENGINEER', 'ESTIMATOR']);
    if (!session) return;
    const row = db.prepare('SELECT * FROM drawing_sheets WHERE id = ? AND tenant_id = ?').get(sheetDelMatch[1], session.user.tenantId);
    if (!row) return sendError(res, 404, 'Drawing sheet not found');
    const b = await readJsonBody(req);
    const scaleFactor = Math.max(0.05, Math.min(20, Number(b.scaleFactor) || row.scale_factor || 1));
    const scaleLabel = safeTrim(b.scaleLabel || row.scale_label || 'Calibrated', 40);
    db.prepare('UPDATE drawing_sheets SET scale_factor = ?, scale_label = ? WHERE id = ? AND tenant_id = ?')
      .run(scaleFactor, scaleLabel, row.id, session.user.tenantId);
    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'SHEET_SCALE_CALIBRATED', resourceType: 'drawing_sheet', resourceId: row.id,
      details: { sheetNumber: row.sheet_number, scaleFactor, scaleLabel }, ip
    });
    broadcastTenant(session.user.tenantId, 'project_updated', { projectId: row.project_id, by: session.user.fullName });
    return sendJson(res, 200, { ok: true, scaleFactor, scaleLabel });
  }
  if (sheetDelMatch && method === 'DELETE') {
    const session = requireAuth(req, res, ['ADMIN', 'ENGINEER', 'ESTIMATOR']);
    if (!session) return;
    const row = db.prepare('SELECT * FROM drawing_sheets WHERE id = ? AND tenant_id = ?').get(sheetDelMatch[1], session.user.tenantId);
    if (!row) return sendError(res, 404, 'Drawing sheet not found');
    if (row.storage_path) {
      const fp = path.join(UPLOADS_DIR, path.basename(row.storage_path));
      try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
    }
    db.prepare('DELETE FROM drawing_sheets WHERE id = ? AND tenant_id = ?').run(row.id, session.user.tenantId);
    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'DRAWING_DELETED', resourceType: 'drawing_sheet', resourceId: row.id, details: { sheetNumber: row.sheet_number }, ip
    });
    broadcastTenant(session.user.tenantId, 'project_updated', { projectId: row.project_id, by: session.user.fullName });
    return sendJson(res, 200, { ok: true });
  }

  // ---- 3D CLASH DETECTION (MEP vs Structural AABB Overlap) ----
  const clashMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/clashes$/);
  if (clashMatch && method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    const projectId = clashMatch[1];
    const els = db.prepare('SELECT id, element_code, name, category, discipline, floor_level, pos_x, pos_y, pos_z, dim_w, dim_h, dim_d FROM building_elements WHERE project_id = ? AND tenant_id = ?')
      .all(projectId, session.user.tenantId);
    const mep = els.filter(e => ['hvac', 'plumbing', 'electrical'].includes(e.category));
    const struct = els.filter(e => ['beam', 'column', 'slab'].includes(e.category));
    const clashes = [];
    const pad = 0.25; // clearance check tolerance (ft)
    for (const m of mep) {
      for (const s of struct) {
        const ox = Math.min(m.pos_x + m.dim_w / 2 + pad, s.pos_x + s.dim_w / 2) - Math.max(m.pos_x - m.dim_w / 2 - pad, s.pos_x - s.dim_w / 2);
        const oy = Math.min(m.pos_y + m.dim_h / 2 + pad, s.pos_y + s.dim_h / 2) - Math.max(m.pos_y - m.dim_h / 2 - pad, s.pos_y - s.dim_h / 2);
        const oz = Math.min(m.pos_z + m.dim_d / 2 + pad, s.pos_z + s.dim_d / 2) - Math.max(m.pos_z - m.dim_d / 2 - pad, s.pos_z - s.dim_d / 2);
        if (ox > 0.05 && oy > 0.05 && oz > 0.05) {
          const vol = ox * oy * oz;
          const severity = (ox > 0.3 && oy > 0.3 && oz > 0.3) ? 'high' : 'clearance';
          clashes.push({
            id: `${m.id}__${s.id}`,
            floorLevel: m.floor_level,
            severity,
            overlapCuFt: +vol.toFixed(2),
            elementA: { id: m.id, code: m.element_code, name: m.name, category: m.category },
            elementB: { id: s.id, code: s.element_code, name: s.name, category: s.category }
          });
        }
      }
    }
    clashes.sort((a, b) => b.overlapCuFt - a.overlapCuFt);
    return sendJson(res, 200, { clashes });
  }

  // ---- PINNED ELEMENT COMMENTS & RFIs (AES-256-GCM Encrypted) ----
  const cmProjMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/comments$/);
  if (cmProjMatch && method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    const projectId = cmProjMatch[1];
    const elementId = urlObj.searchParams.get('elementId');
    let rows;
    if (elementId) {
      rows = db.prepare(`SELECT c.*, e.element_code FROM element_comments c JOIN building_elements e ON e.id = c.element_id WHERE c.tenant_id = ? AND c.project_id = ? AND c.element_id = ? ORDER BY c.created_at DESC`)
        .all(session.user.tenantId, projectId, elementId);
    } else {
      rows = db.prepare(`SELECT c.*, e.element_code FROM element_comments c JOIN building_elements e ON e.id = c.element_id WHERE c.tenant_id = ? AND c.project_id = ? ORDER BY c.created_at DESC`)
        .all(session.user.tenantId, projectId);
    }
    return sendJson(res, 200, {
      comments: rows.map(r => ({
        id: r.id, projectId: r.project_id, elementId: r.element_id, elementCode: r.element_code,
        userName: r.user_name, userRole: r.user_role, kind: r.kind, status: r.status,
        body: decryptText(r.body_enc), createdAt: r.created_at
      }))
    });
  }
  if (cmProjMatch && method === 'POST') {
    const session = requireAuth(req, res, ['ADMIN', 'ESTIMATOR', 'ENGINEER', 'PROCUREMENT']);
    if (!session) return;
    const projectId = cmProjMatch[1];
    const b = await readJsonBody(req);
    const elementId = safeTrim(b.elementId, 60);
    const text = safeTrim(b.body, 800);
    if (!elementId || !text) return sendError(res, 400, 'Element and comment text are required');
    const el = db.prepare('SELECT id, element_code FROM building_elements WHERE id = ? AND project_id = ? AND tenant_id = ?')
      .get(elementId, projectId, session.user.tenantId);
    if (!el) return sendError(res, 404, 'Target element not found');
    const kind = b.kind === 'rfi' ? 'rfi' : 'comment';
    const id = randomId('cm');
    db.prepare(`
      INSERT INTO element_comments (id, tenant_id, project_id, element_id, user_id, user_name, user_role, kind, body_enc, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')
    `).run(id, session.user.tenantId, projectId, elementId, session.user.id, session.user.fullName, session.user.role, kind, encryptText(text));
    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: kind === 'rfi' ? 'RFI_CREATED' : 'ELEMENT_COMMENT_ADDED', resourceType: 'element_comment', resourceId: id,
      details: { elementCode: el.element_code }, ip
    });
    broadcastTenant(session.user.tenantId, 'elements_changed', { projectId, elementId, by: session.user.fullName });
    return sendJson(res, 201, { id });
  }
  const cmIdMatch = pathname.match(/^\/api\/comments\/([a-zA-Z0-9_-]+)$/);
  if (cmIdMatch && method === 'PATCH') {
    const session = requireAuth(req, res, ['ADMIN', 'ENGINEER', 'ESTIMATOR']);
    if (!session) return;
    const row = db.prepare('SELECT * FROM element_comments WHERE id = ? AND tenant_id = ?').get(cmIdMatch[1], session.user.tenantId);
    if (!row) return sendError(res, 404, 'Comment not found');
    const b = await readJsonBody(req);
    const status = b.status === 'resolved' ? 'resolved' : 'open';
    db.prepare('UPDATE element_comments SET status = ? WHERE id = ? AND tenant_id = ?').run(status, row.id, session.user.tenantId);
    broadcastTenant(session.user.tenantId, 'elements_changed', { projectId: row.project_id, elementId: row.element_id, by: session.user.fullName });
    return sendJson(res, 200, { ok: true, status });
  }
  if (cmIdMatch && method === 'DELETE') {
    const session = requireAuth(req, res, ['ADMIN', 'ENGINEER']);
    if (!session) return;
    db.prepare('DELETE FROM element_comments WHERE id = ? AND tenant_id = ?').run(cmIdMatch[1], session.user.tenantId);
    return sendJson(res, 200, { ok: true });
  }

  // ---- CLONE PROJECT (Repeat Template Workflow) ----
  const cloneMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/clone$/);
  if (cloneMatch && method === 'POST') {
    const session = requireAuth(req, res, ['ADMIN', 'ESTIMATOR', 'ENGINEER']);
    if (!session) return;
    const src = db.prepare('SELECT * FROM projects WHERE id = ? AND tenant_id = ?').get(cloneMatch[1], session.user.tenantId);
    if (!src) return sendError(res, 404, 'Source project not found');
    const newId = randomId('prj');
    const newCode = `BNS-2026-${String(Math.floor(100 + Math.random() * 899))}`;
    const newName = `${src.name} (Copy)`;
    db.prepare(`
      INSERT INTO projects (
        id, tenant_id, code, name, client_name_enc, client_contact_enc, location,
        building_type, units, currency, floors_count, trades_json, status,
        confidence_pct, due_date, scope_notes_enc, cost_params_json, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AI drafted', ?, ?, ?, ?, ?)
    `).run(
      newId, src.tenant_id, newCode, newName, src.client_name_enc, src.client_contact_enc,
      src.location, src.building_type, src.units, src.currency, src.floors_count,
      src.trades_json, src.confidence_pct, src.due_date, src.scope_notes_enc, src.cost_params_json, session.user.id
    );
    const srcSheets = db.prepare('SELECT * FROM drawing_sheets WHERE project_id = ? AND tenant_id = ?').all(src.id, src.tenant_id);
    const sheetMap = {};
    const insS = db.prepare(`INSERT INTO drawing_sheets (id, tenant_id, project_id, sheet_number, title, discipline, floor_level, revision, scale_label, scale_factor, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const s of srcSheets) {
      const nid = randomId('sht');
      sheetMap[s.id] = nid;
      insS.run(nid, src.tenant_id, newId, s.sheet_number, s.title, s.discipline, s.floor_level, s.revision, s.scale_label, s.scale_factor, session.user.id);
    }
    const srcEls = db.prepare('SELECT * FROM building_elements WHERE project_id = ? AND tenant_id = ?').all(src.id, src.tenant_id);
    const insE = db.prepare(`
      INSERT INTO building_elements (
        id, tenant_id, project_id, sheet_id, element_code, category, discipline, name,
        floor_level, pos_x, pos_y, pos_z, dim_w, dim_h, dim_d, color_hex,
        material_spec, unit, unit_rate, labour_hrs_unit, wastage_pct,
        confidence_pct, review_status, metadata_json, updated_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const e of srcEls) {
      insE.run(
        randomId('el'), src.tenant_id, newId, sheetMap[e.sheet_id] || null, e.element_code,
        e.category, e.discipline, e.name, e.floor_level, e.pos_x, e.pos_y, e.pos_z,
        e.dim_w, e.dim_h, e.dim_d, e.color_hex, e.material_spec, e.unit, e.unit_rate,
        e.labour_hrs_unit, e.wastage_pct, e.confidence_pct, e.review_status, e.metadata_json, session.user.id
      );
    }
    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'PROJECT_CLONED', resourceType: 'project', resourceId: newId, details: { from: src.code, elements: srcEls.length }, ip
    });
    broadcastTenant(session.user.tenantId, 'project_updated', { projectId: newId, by: session.user.fullName });
    return sendJson(res, 201, { project: formatProject(db.prepare('SELECT * FROM projects WHERE id = ?').get(newId), db) });
  }

  // ---- AI ANOMALY & QA CHECKER (Flags risks, missing data, high waste, low confidence) ----
  const qaMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/qa-check$/);
  if (qaMatch && method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    const projectId = qaMatch[1];
    const els = db.prepare('SELECT * FROM building_elements WHERE project_id = ? AND tenant_id = ?').all(projectId, session.user.tenantId);
    const issues = [];
    for (const e of els) {
      if (e.review_status === 'flagged') {
        issues.push({ elementId: e.id, code: e.element_code, name: e.name, severity: 'high', reason: 'Flagged for engineering review' });
      }
      if (Number(e.confidence_pct) < 92) {
        issues.push({ elementId: e.id, code: e.element_code, name: e.name, severity: 'medium', reason: `Low AI confidence (${e.confidence_pct}%)` });
      }
      if (Number(e.unit_rate) <= 0) {
        issues.push({ elementId: e.id, code: e.element_code, name: e.name, severity: 'high', reason: 'Missing or zero unit rate' });
      }
      if (Number(e.wastage_pct) > 15) {
        issues.push({ elementId: e.id, code: e.element_code, name: e.name, severity: 'low', reason: `High wastage factor (${e.wastage_pct}%)` });
      }
      if (!e.sheet_id) {
        issues.push({ elementId: e.id, code: e.element_code, name: e.name, severity: 'low', reason: 'Missing source drawing sheet link' });
      }
    }
    const wallCount = els.filter(e => e.category === 'wall').length;
    const doorCount = els.filter(e => e.category === 'door').length;
    const winCount = els.filter(e => e.category === 'window').length;
    if (wallCount > 0 && doorCount === 0) {
      issues.push({ elementId: null, code: 'MODEL', name: 'Openings Check', severity: 'medium', reason: 'Walls detected but no doors counted on project' });
    }
    if (wallCount > 0 && winCount === 0) {
      issues.push({ elementId: null, code: 'MODEL', name: 'Glazing Check', severity: 'low', reason: 'No windows linked to exterior envelope' });
    }
    const high = issues.filter(i => i.severity === 'high').length;
    const med = issues.filter(i => i.severity === 'medium').length;
    const score = Math.max(0, Math.min(100, 100 - high * 8 - med * 3 - (issues.length - high - med)));
    return sendJson(res, 200, { score, totalElements: els.length, issueCount: issues.length, issues });
  }

  // ---- CUSTOM CONSTRUCTION ASSEMBLIES (CREATE / DELETE) ----
  if (pathname === '/api/assemblies' && method === 'POST') {
    const session = requireAuth(req, res, ['ADMIN', 'ESTIMATOR', 'ENGINEER']);
    if (!session) return;
    const b = await readJsonBody(req);
    const name = safeTrim(b.name, 140);
    if (!name) return sendError(res, 400, 'Assembly name is required');
    const items = Array.isArray(b.items) ? b.items.slice(0, 20).map(it => ({
      name: safeTrim(it.name || 'Component', 120),
      sku: safeTrim(it.sku || 'SKU-CUST', 40),
      factor: Math.max(0.001, Number(it.factor) || 1),
      unit: safeTrim(it.unit || 'EA', 16),
      rate: Math.max(0, Number(it.rate) || 0),
      wastage: Math.min(50, Math.max(0, Number(it.wastage) || 5))
    })) : [];
    if (!items.length) return sendError(res, 400, 'Add at least one material component');
    const id = randomId('asm');
    db.prepare(`INSERT INTO construction_assemblies (id, tenant_id, name, category, base_unit, description, items_json) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, session.user.tenantId, name, safeTrim(b.category || 'Interior Walls', 40), safeTrim(b.baseUnit || 'LF', 16), safeTrim(b.description || 'Custom user assembly recipe', 300), JSON.stringify(items));
    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'ASSEMBLY_CREATED', resourceType: 'assembly', resourceId: id, details: { name, components: items.length }, ip
    });
    return sendJson(res, 201, { id });
  }
  const asmDelMatch = pathname.match(/^\/api\/assemblies\/([a-zA-Z0-9_-]+)$/);
  if (asmDelMatch && method === 'DELETE') {
    const session = requireAuth(req, res, ['ADMIN', 'ESTIMATOR']);
    if (!session) return;
    db.prepare('DELETE FROM construction_assemblies WHERE id = ? AND tenant_id = ?').run(asmDelMatch[1], session.user.tenantId);
    return sendJson(res, 200, { ok: true });
  }

  // ---- CENTRALIZED PRICE BOOK ----
  if (pathname === '/api/price-book' && method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    const items = db.prepare('SELECT * FROM price_book WHERE tenant_id = ? ORDER BY category ASC, sku_code ASC').all(session.user.tenantId);
    return sendJson(res, 200, { items });
  }
  if (pathname === '/api/price-book' && method === 'POST') {
    const session = requireAuth(req, res, ['ADMIN', 'ESTIMATOR', 'PROCUREMENT']);
    if (!session) return;
    const b = await readJsonBody(req);
    const name = safeTrim(b.name, 140);
    const sku = safeTrim(b.skuCode || `SKU-${Math.floor(100 + Math.random() * 899)}`, 48);
    if (!name) return sendError(res, 400, 'Material name is required');
    const id = randomId('pb');
    db.prepare(`INSERT INTO price_book (id, tenant_id, sku_code, name, category, unit, base_rate, wastage_pct, supplier) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, session.user.tenantId, sku, name, safeTrim(b.category || 'wall', 32), safeTrim(b.unit || 'LF', 16), Math.max(0, Number(b.baseRate) || 0), Math.min(50, Math.max(0, Number(b.wastagePct) || 5)), safeTrim(b.supplier || 'Preferred Vendor', 120));
    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'PRICE_BOOK_ITEM_CREATED', resourceType: 'price_book', resourceId: id, details: { sku, name }, ip
    });
    return sendJson(res, 201, { id });
  }
  const pbApplyMatch = pathname.match(/^\/api\/price-book\/([a-zA-Z0-9_-]+)\/apply$/);
  if (pbApplyMatch && method === 'POST') {
    const session = requireAuth(req, res, ['ADMIN', 'ESTIMATOR']);
    if (!session) return;
    const item = db.prepare('SELECT * FROM price_book WHERE id = ? AND tenant_id = ?').get(pbApplyMatch[1], session.user.tenantId);
    if (!item) return sendError(res, 404, 'Price book item not found');
    const b = await readJsonBody(req);
    const projectId = safeTrim(b.projectId, 48);
    const mult = Math.max(0.5, Math.min(2.0, Number(b.regionMultiplier) || 1.0));
    const effectiveRate = +(item.base_rate * mult).toFixed(2);
    const result = db.prepare(`UPDATE building_elements SET unit_rate = ?, wastage_pct = ?, updated_by = ?, updated_at = datetime('now') WHERE tenant_id = ? AND project_id = ? AND category = ?`)
      .run(effectiveRate, item.wastage_pct, session.user.id, session.user.tenantId, projectId, item.category);
    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'PRICE_BOOK_APPLIED', resourceType: 'project', resourceId: projectId,
      details: { sku: item.sku_code, effectiveRate, updatedElements: result.changes }, ip
    });
    broadcastTenant(session.user.tenantId, 'elements_changed', { projectId, by: session.user.fullName });
    return sendJson(res, 200, { ok: true, updatedCount: result.changes, effectiveRate });
  }
  const pbMatch = pathname.match(/^\/api\/price-book\/([a-zA-Z0-9_-]+)$/);
  if (pbMatch && method === 'PATCH') {
    const session = requireAuth(req, res, ['ADMIN', 'ESTIMATOR', 'PROCUREMENT']);
    if (!session) return;
    const row = db.prepare('SELECT * FROM price_book WHERE id = ? AND tenant_id = ?').get(pbMatch[1], session.user.tenantId);
    if (!row) return sendError(res, 404, 'Price book item not found');
    const b = await readJsonBody(req);
    db.prepare(`UPDATE price_book SET base_rate = ?, wastage_pct = ?, supplier = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`)
      .run(b.baseRate !== undefined ? Math.max(0, Number(b.baseRate) || 0) : row.base_rate,
           b.wastagePct !== undefined ? Math.min(50, Math.max(0, Number(b.wastagePct) || 0)) : row.wastage_pct,
           b.supplier !== undefined ? safeTrim(b.supplier, 120) : row.supplier,
           row.id, session.user.tenantId);
    return sendJson(res, 200, { ok: true });
  }
  if (pbMatch && method === 'DELETE') {
    const session = requireAuth(req, res, ['ADMIN', 'ESTIMATOR']);
    if (!session) return;
    db.prepare('DELETE FROM price_book WHERE id = ? AND tenant_id = ?').run(pbMatch[1], session.user.tenantId);
    return sendJson(res, 200, { ok: true });
  }

  // ---- SITE PROGRESS LOGS & BUDGET VS ACTUALS (AES-256-GCM Notes) ----
  const siteMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)\/site-logs$/);
  if (siteMatch && method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    const projectId = siteMatch[1];
    const rows = db.prepare('SELECT * FROM site_logs WHERE project_id = ? AND tenant_id = ? ORDER BY log_date DESC, created_at DESC')
      .all(projectId, session.user.tenantId);
    const poCommitted = db.prepare('SELECT COALESCE(SUM(quantity * unit_price), 0) AS s FROM procurement_orders WHERE project_id = ? AND tenant_id = ?')
      .get(projectId, session.user.tenantId).s;
    const loggedSpend = rows.reduce((s, r) => s + (Number(r.expense_amount) || 0), 0);
    const avgProgress = rows.length ? Math.round(rows.reduce((s, r) => s + (Number(r.progress_pct) || 0), 0) / rows.length) : 0;
    return sendJson(res, 200, {
      logs: rows.map(r => ({
        id: r.id, logDate: r.log_date, phaseName: r.phase_name, weather: r.weather,
        crewSize: r.crew_size, progressPct: r.progress_pct, expenseAmount: r.expense_amount,
        notes: decryptText(r.notes_enc), createdAt: r.created_at
      })),
      summary: { poCommitted: Math.round(poCommitted), loggedSpend: Math.round(loggedSpend), actualTotal: Math.round(poCommitted + loggedSpend), avgProgress }
    });
  }
  if (siteMatch && method === 'POST') {
    const session = requireAuth(req, res, ['ADMIN', 'ENGINEER', 'ESTIMATOR', 'PROCUREMENT']);
    if (!session) return;
    const projectId = siteMatch[1];
    const b = await readJsonBody(req);
    const phaseName = safeTrim(b.phaseName, 120);
    if (!phaseName) return sendError(res, 400, 'Phase name is required');
    const id = randomId('sl');
    db.prepare(`
      INSERT INTO site_logs (id, tenant_id, project_id, log_date, phase_name, weather, crew_size, progress_pct, expense_amount, notes_enc, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, session.user.tenantId, projectId,
      safeTrim(b.logDate || new Date().toISOString().slice(0, 10), 20),
      phaseName, safeTrim(b.weather || 'Clear', 60),
      Math.max(0, parseInt(b.crewSize, 10) || 0),
      Math.min(100, Math.max(0, Number(b.progressPct) || 0)),
      Math.max(0, Number(b.expenseAmount) || 0),
      encryptText(safeTrim(b.notes || '', 800)), session.user.id
    );
    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'SITE_LOG_ADDED', resourceType: 'site_log', resourceId: id, details: { projectId, phaseName }, ip
    });
    broadcastTenant(session.user.tenantId, 'project_updated', { projectId, by: session.user.fullName });
    return sendJson(res, 201, { id });
  }
  const siteDelMatch = pathname.match(/^\/api\/site-logs\/([a-zA-Z0-9_-]+)$/);
  if (siteDelMatch && method === 'DELETE') {
    const session = requireAuth(req, res, ['ADMIN', 'ENGINEER']);
    if (!session) return;
    db.prepare('DELETE FROM site_logs WHERE id = ? AND tenant_id = ?').run(siteDelMatch[1], session.user.tenantId);
    return sendJson(res, 200, { ok: true });
  }

  // ---- PROCUREMENT ----
  if (pathname === '/api/procurement' && method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    const projectId = urlObj.searchParams.get('projectId');
    let rows;
    if (projectId) {
      rows = db.prepare(`SELECT po.*, p.name AS project_name, p.code AS project_code FROM procurement_orders po JOIN projects p ON p.id = po.project_id WHERE po.tenant_id = ? AND po.project_id = ? ORDER BY po.created_at DESC`).all(session.user.tenantId, projectId);
    } else {
      rows = db.prepare(`SELECT po.*, p.name AS project_name, p.code AS project_code FROM procurement_orders po JOIN projects p ON p.id = po.project_id WHERE po.tenant_id = ? ORDER BY po.created_at DESC`).all(session.user.tenantId);
    }
    return sendJson(res, 200, {
      orders: rows.map((r) => ({
        id: r.id, projectId: r.project_id, projectName: r.project_name, projectCode: r.project_code,
        poNumber: r.po_number, vendorName: r.vendor_name, skuCode: r.sku_code, materialName: r.material_name,
        quantity: r.quantity, unit: r.unit, unitPrice: r.unit_price, total: +(r.quantity * r.unit_price).toFixed(2),
        stage: r.stage, deliveryEta: r.delivery_eta, notes: decryptText(r.notes_enc), updatedAt: r.updated_at
      }))
    });
  }

  if (pathname === '/api/procurement' && method === 'POST') {
    const session = requireAuth(req, res, ['ADMIN', 'PROCUREMENT', 'ESTIMATOR']);
    if (!session) return;
    const b = await readJsonBody(req);
    const id = randomId('po');
    const poNumber = `PO-26-${Math.floor(1100 + Math.random() * 8800)}`;
    const projectId = safeTrim(b.projectId, 40);
    const prj = db.prepare('SELECT id FROM projects WHERE id = ? AND tenant_id = ?').get(projectId, session.user.tenantId);
    if (!prj) return sendError(res, 400, 'Invalid project');
    db.prepare(`
      INSERT INTO procurement_orders (id, tenant_id, project_id, po_number, vendor_name, sku_code, material_name, quantity, unit, unit_price, stage, delivery_eta, notes_enc, approved_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, session.user.tenantId, projectId, poNumber,
      safeTrim(b.vendorName || 'Pending Vendor', 120),
      safeTrim(b.skuCode || 'SKU-TBD', 48),
      safeTrim(b.materialName || 'Material Package', 140),
      Math.max(1, Number(b.quantity) || 1),
      safeTrim(b.unit || 'EA', 16),
      Math.max(0, Number(b.unitPrice) || 0),
      safeTrim(b.stage || 'RFQ Generated', 32),
      safeTrim(b.deliveryEta || '2027-01-30', 20),
      encryptText(safeTrim(b.notes || 'Commercial terms encrypted.', 500)),
      session.user.id
    );
    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'PROCUREMENT_ORDER_CREATED', resourceType: 'procurement_order', resourceId: id, details: { poNumber }, ip
    });
    broadcastTenant(session.user.tenantId, 'procurement_updated', { by: session.user.fullName });
    return sendJson(res, 201, { id, poNumber });
  }

  const poMatch = pathname.match(/^\/api\/procurement\/([a-zA-Z0-9_-]+)$/);
  if (poMatch && method === 'PATCH') {
    const session = requireAuth(req, res, ['ADMIN', 'PROCUREMENT', 'ENGINEER']);
    if (!session) return;
    const po = db.prepare('SELECT * FROM procurement_orders WHERE id = ? AND tenant_id = ?').get(poMatch[1], session.user.tenantId);
    if (!po) return sendError(res, 404, 'Purchase order not found');
    const b = await readJsonBody(req);
    const stage = safeTrim(b.stage || po.stage, 32);
    db.prepare(`UPDATE procurement_orders SET stage = ?, updated_at = datetime('now'), approved_by = ? WHERE id = ? AND tenant_id = ?`)
      .run(stage, session.user.id, po.id, session.user.tenantId);
    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'PROCUREMENT_STAGE_ADVANCED', resourceType: 'procurement_order', resourceId: po.id, details: { poNumber: po.po_number, stage }, ip
    });
    broadcastTenant(session.user.tenantId, 'procurement_updated', { by: session.user.fullName, stage });
    return sendJson(res, 200, { ok: true, stage });
  }
  if (poMatch && method === 'DELETE') {
    const session = requireAuth(req, res, ['ADMIN', 'PROCUREMENT']);
    if (!session) return;
    const po = db.prepare('SELECT id, po_number FROM procurement_orders WHERE id = ? AND tenant_id = ?').get(poMatch[1], session.user.tenantId);
    if (!po) return sendError(res, 404, 'Purchase order not found');
    db.prepare('DELETE FROM procurement_orders WHERE id = ? AND tenant_id = ?').run(po.id, session.user.tenantId);
    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'PROCUREMENT_ORDER_DELETED', resourceType: 'procurement_order', resourceId: po.id, details: { poNumber: po.po_number }, ip
    });
    broadcastTenant(session.user.tenantId, 'procurement_updated', { by: session.user.fullName });
    return sendJson(res, 200, { ok: true });
  }

  // ---- SECURITY, USERS, SQL & AUDIT LOGS ----
  if (pathname === '/api/security/overview' && method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    const users = db.prepare('SELECT id, full_name, email, role, title, avatar_color, is_active, last_login_at, created_at FROM users WHERE tenant_id = ? ORDER BY created_at ASC').all(session.user.tenantId);
    const activeSessions = db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE tenant_id = ? AND expires_at > ?').get(session.user.tenantId, Date.now()).c;
    const logs = db.prepare('SELECT id, user_email, action, resource_type, resource_id, details_json, ip_address, created_at FROM audit_logs WHERE tenant_id = ? ORDER BY id DESC LIMIT 40').all(session.user.tenantId)
      .map((l) => ({ ...l, details: JSON.parse(l.details_json || '{}') }));
    // Raw encrypted column inspection sample (proves real AES-256-GCM at rest in SQL!)
    const rawProject = db.prepare('SELECT code, client_name_enc, client_contact_enc, scope_notes_enc FROM projects WHERE tenant_id = ? LIMIT 1').get(session.user.tenantId);
    return sendJson(res, 200, {
      encryption: {
        algorithm: 'AES-256-GCM',
        passwordKdf: 'scrypt (N=16384, r=8, p=1, random 16B salt)',
        sessionMode: 'HttpOnly + SameSite=Strict + HMAC-SHA256 CSRF',
        keyFingerprint: KEY_FINGERPRINT,
        activeSessions,
        onlineSseClients: sseClients.get(session.user.tenantId)?.size || 0
      },
      database: getDbStats(),
      postgres: postgres.getStatus(),
      encryptionSample: rawProject ? {
        projectCode: rawProject.code,
        rawCiphertextClient: rawProject.client_name_enc || '',
        decryptedClient: session.user.role === 'VIEWER' ? '••• Restricted •••' : decryptText(rawProject.client_name_enc),
        rawCiphertextScope: (rawProject.scope_notes_enc || '').slice(0, 72) + (rawProject.scope_notes_enc ? '...' : '')
      } : null,
      users,
      auditLogs: logs
    });
  }

  const userRoleMatch = pathname.match(/^\/api\/users\/([a-zA-Z0-9_-]+)\/role$/);
  if (userRoleMatch && method === 'PATCH') {
    const session = requireAuth(req, res, ['ADMIN']);
    if (!session) return;
    const targetUserId = userRoleMatch[1];
    if (targetUserId === session.user.id) {
      return sendError(res, 400, 'Admins cannot modify their own role');
    }
    const target = db.prepare('SELECT id, email FROM users WHERE id = ? AND tenant_id = ?').get(targetUserId, session.user.tenantId);
    if (!target) return sendError(res, 404, 'User not found');
    const b = await readJsonBody(req);
    const role = String(b.role || '').toUpperCase();
    if (!['ADMIN', 'ESTIMATOR', 'ENGINEER', 'PROCUREMENT', 'VIEWER'].includes(role)) {
      return sendError(res, 400, 'Invalid role');
    }
    db.prepare('UPDATE users SET role = ? WHERE id = ? AND tenant_id = ?').run(role, targetUserId, session.user.tenantId);
    logAudit({
      tenantId: session.user.tenantId, userId: session.user.id, userEmail: session.user.email,
      action: 'USER_ROLE_UPDATED', resourceType: 'user', resourceId: targetUserId, details: { targetEmail: target.email, role }, ip
    });
    return sendJson(res, 200, { ok: true, role });
  }

  // ---- ENTERPRISE ERP EXTENSION MODULES ----
  const handled = await handleErpRoutes(req, res, urlObj, {
    db, ip, requireAuth, readJsonBody, sendJson, sendError, setSecurityHeaders, logAudit, broadcastTenant
  });
  if (handled) return;

  return sendError(res, 404, 'API endpoint not found');
}

// ============================================================================
// Static file server with path-traversal protection
// ============================================================================
function serveStatic(req, res, urlObj) {
  let reqPath;
  try {
    reqPath = decodeURIComponent(urlObj.pathname);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    return res.end('Bad Request');
  }
  if (reqPath === '/') reqPath = '/index.html';
  const resolved = path.normalize(path.join(PUBLIC_DIR, reqPath));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('Forbidden');
  }
  let target = resolved;
  const hasExt = path.extname(reqPath).length > 0;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    if (hasExt) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not Found');
    }
    target = path.join(PUBLIC_DIR, 'index.html');
  }
  const ext = path.extname(target).toLowerCase();
  const contentType = MIME[ext] || 'application/octet-stream';
  setSecurityHeaders(res);
  res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(target).on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
    } else {
      serveStatic(req, res, urlObj);
    }
  } catch (err) {
    const status = Number(err.statusCode) || 500;
    if (status >= 500) console.error('[Buildnest Error]', err.stack || err.message);
    if (!res.headersSent) {
      sendError(res, status, status >= 500 ? 'Internal server error' : err.message);
    }
  }
});

server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

function shutdown(signal) {
  console.log(`\n[Buildnest] Received ${signal}, shutting down gracefully...`);
  for (const set of sseClients.values()) {
    for (const res of set) {
      try { res.end(); } catch (_) {}
    }
  }
  server.close(async () => {
    try { getDb().close(); } catch (_) {}
    try { await postgres.close(); } catch (_) {}
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 4000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (err) => console.error('[Buildnest Uncaught]', err));
process.on('unhandledRejection', (err) => console.error('[Buildnest Unhandled]', err));

server.listen(PORT, HOST, async () => {
  const urls = getLanUrls();
  let pgMsg = 'Not configured (SQLite WAL active)';
  if (process.env.DATABASE_URL) {
    const conn = await postgres.testConnection();
    pgMsg = conn.connected ? `Connected — ${conn.version} (${conn.database})` : `Configured but offline (${conn.reason})`;
  }
  console.log(`\n  Buildnest Solutions Server running (All Devices / LAN Ready)`);
  console.log(`  Local (This PC)   : ${urls[0]}`);
  for (const u of urls.slice(1)) {
    console.log(`  Phone / Other Dev : ${u}`);
  }
  console.log(`  SQL Database      : ${getDbStats().engine}`);
  console.log(`  PostgreSQL        : ${pgMsg}`);
  console.log(`  Encryption        : AES-256-GCM (Key fingerprint: ${KEY_FINGERPRINT})\n`);
});
