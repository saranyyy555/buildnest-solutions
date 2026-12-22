'use strict';

/**
 * Buildnest Solutions — Enterprise ERP REST API Routes
 * Handles: Finance Modelling, Quotes Vault, Bid Comparison, PM Schedule,
 *          Actual vs Spent Budget Variations, Clients DB, Vendors DB,
 *          Trades DB, and SharePoint Document Hub.
 */

const fs = require('node:fs');
const path = require('node:path');
const { encryptText, decryptText, encryptBuffer, decryptBuffer, sha256Hex, randomId } = require('./crypto');
const { UPLOADS_DIR } = require('./database');

function safeTrim(val, max = 200) {
  return String(val ?? '').trim().slice(0, max);
}

const ALLOWED_MIME = [
  'application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/svg+xml',
  'text/plain', 'text/csv', 'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/octet-stream'
];

function saveEncryptedUpload(idPrefix, dataBase64, fileName) {
  if (typeof dataBase64 !== 'string' || !dataBase64.length) return { storagePath: null, sha256Hash: null, byteSize: 0 };
  const cleanB64 = dataBase64.includes(',') ? dataBase64.split(',')[1] : dataBase64;
  const rawBuf = Buffer.from(cleanB64, 'base64');
  if (rawBuf.length > 9 * 1024 * 1024) {
    const err = new Error('File exceeds 8 MB limit');
    err.statusCode = 413;
    throw err;
  }
  const storagePath = `${idPrefix}_${Date.now()}.bnes`;
  fs.writeFileSync(path.join(UPLOADS_DIR, storagePath), encryptBuffer(rawBuf));
  return { storagePath, sha256Hash: sha256Hex(rawBuf), byteSize: rawBuf.length };
}

function removeEncryptedBlob(storagePath) {
  if (!storagePath) return;
  try {
    const fp = path.join(UPLOADS_DIR, path.basename(storagePath));
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  } catch (_) {}
}

async function handleErpRoutes(req, res, urlObj, deps) {
  const { db, ip, requireAuth, readJsonBody, sendJson, sendError, setSecurityHeaders, logAudit, broadcastTenant } = deps;
  const pathname = urlObj.pathname;
  const method = req.method;

  // ==================== 1. CLIENT DATABASE (CRM) ====================
  if (pathname === '/api/clients' && method === 'GET') {
    const s = requireAuth(req, res); if (!s) return true;
    const rows = db.prepare('SELECT * FROM clients WHERE tenant_id = ? ORDER BY company_name ASC').all(s.user.tenantId);
    const masked = s.user.role === 'VIEWER';
    sendJson(res, 200, {
      clients: rows.map(r => ({
        id: r.id, companyName: r.company_name, contactName: r.contact_name,
        email: masked ? '••• Restricted •••' : decryptText(r.email_enc),
        phone: masked ? '••• Restricted •••' : decryptText(r.phone_enc),
        city: r.city, sector: r.sector, tier: r.tier,
        notes: masked ? '' : decryptText(r.notes_enc), createdAt: r.created_at
      }))
    }); return true;
  }
  if (pathname === '/api/clients' && method === 'POST') {
    const s = requireAuth(req, res, ['ADMIN', 'ESTIMATOR']); if (!s) return true;
    const b = await readJsonBody(req);
    const companyName = safeTrim(b.companyName, 140);
    if (!companyName) { sendError(res, 400, 'Company name is required'); return true; }
    const id = randomId('cli');
    db.prepare(`INSERT INTO clients (id, tenant_id, company_name, contact_name, email_enc, phone_enc, city, sector, tier, notes_enc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, s.user.tenantId, companyName, safeTrim(b.contactName, 100), encryptText(safeTrim(b.email, 160)), encryptText(safeTrim(b.phone, 60)), safeTrim(b.city, 100), safeTrim(b.sector || 'Commercial', 60), safeTrim(b.tier || 'Enterprise', 40), encryptText(safeTrim(b.notes, 600)));
    logAudit({ tenantId: s.user.tenantId, userId: s.user.id, userEmail: s.user.email, action: 'CLIENT_CREATED', resourceType: 'client', resourceId: id, details: { companyName }, ip });
    sendJson(res, 201, { id }); return true;
  }
  const cliMatch = pathname.match(/^\/api\/clients\/([a-zA-Z0-9_-]+)$/);
  if (cliMatch && method === 'DELETE') {
    const s = requireAuth(req, res, ['ADMIN', 'ESTIMATOR']); if (!s) return true;
    db.prepare('DELETE FROM clients WHERE id = ? AND tenant_id = ?').run(cliMatch[1], s.user.tenantId);
    sendJson(res, 200, { ok: true }); return true;
  }

  // ==================== 2. VENDOR DATABASE ====================
  if (pathname === '/api/vendors' && method === 'GET') {
    const s = requireAuth(req, res); if (!s) return true;
    const rows = db.prepare('SELECT * FROM vendors WHERE tenant_id = ? ORDER BY rating DESC, company_name ASC').all(s.user.tenantId);
    const masked = s.user.role === 'VIEWER';
    sendJson(res, 200, {
      vendors: rows.map(r => ({
        id: r.id, companyName: r.company_name, tradeSpecialty: r.trade_specialty, contactName: r.contact_name,
        email: masked ? '••• Restricted •••' : decryptText(r.email_enc),
        phone: masked ? '••• Restricted •••' : decryptText(r.phone_enc),
        paymentTerms: r.payment_terms, leadTimeDays: r.lead_time_days, rating: r.rating, isVerified: Boolean(r.is_verified),
        notes: masked ? '' : decryptText(r.notes_enc)
      }))
    }); return true;
  }
  if (pathname === '/api/vendors' && method === 'POST') {
    const s = requireAuth(req, res, ['ADMIN', 'PROCUREMENT', 'ESTIMATOR']); if (!s) return true;
    const b = await readJsonBody(req);
    const companyName = safeTrim(b.companyName, 140);
    if (!companyName) { sendError(res, 400, 'Vendor name is required'); return true; }
    const id = randomId('vnd');
    db.prepare(`INSERT INTO vendors (id, tenant_id, company_name, trade_specialty, contact_name, email_enc, phone_enc, payment_terms, lead_time_days, rating, is_verified, notes_enc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`)
      .run(id, s.user.tenantId, companyName, safeTrim(b.tradeSpecialty || 'General', 80), safeTrim(b.contactName, 100), encryptText(safeTrim(b.email, 160)), encryptText(safeTrim(b.phone, 60)), safeTrim(b.paymentTerms || 'Net-30', 40), Math.max(1, parseInt(b.leadTimeDays, 10) || 14), Math.min(5, Math.max(1, Number(b.rating) || 4.5)), encryptText(safeTrim(b.notes, 600)));
    logAudit({ tenantId: s.user.tenantId, userId: s.user.id, userEmail: s.user.email, action: 'VENDOR_CREATED', resourceType: 'vendor', resourceId: id, details: { companyName }, ip });
    sendJson(res, 201, { id }); return true;
  }
  const vndMatch = pathname.match(/^\/api\/vendors\/([a-zA-Z0-9_-]+)$/);
  if (vndMatch && method === 'DELETE') {
    const s = requireAuth(req, res, ['ADMIN', 'PROCUREMENT']); if (!s) return true;
    db.prepare('DELETE FROM vendors WHERE id = ? AND tenant_id = ?').run(vndMatch[1], s.user.tenantId);
    sendJson(res, 200, { ok: true }); return true;
  }

  // ==================== 3. TRADE DATABASE ====================
  if (pathname === '/api/trades' && method === 'GET') {
    const s = requireAuth(req, res); if (!s) return true;
    const rows = db.prepare('SELECT * FROM trades_db WHERE tenant_id = ? ORDER BY code ASC').all(s.user.tenantId);
    sendJson(res, 200, { trades: rows }); return true;
  }
  if (pathname === '/api/trades' && method === 'POST') {
    const s = requireAuth(req, res, ['ADMIN', 'ESTIMATOR', 'ENGINEER']); if (!s) return true;
    const b = await readJsonBody(req);
    const name = safeTrim(b.name, 120);
    if (!name) { sendError(res, 400, 'Trade name is required'); return true; }
    const id = randomId('trd');
    db.prepare(`INSERT INTO trades_db (id, tenant_id, code, name, division, crew_size, hourly_rate, unit, productivity, default_wastage_pct, default_markup_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, s.user.tenantId, safeTrim(b.code || `TRD-${Math.floor(10 + Math.random() * 89)}`, 24), name, safeTrim(b.division || 'General', 60), Math.max(1, parseInt(b.crewSize, 10) || 4), Math.max(0, Number(b.hourlyRate) || 68), safeTrim(b.unit || 'SF', 16), Math.max(0.1, Number(b.productivity) || 20), Math.min(50, Math.max(0, Number(b.defaultWastagePct) || 5)), Math.min(100, Math.max(0, Number(b.defaultMarkupPct) || 12)));
    sendJson(res, 201, { id }); return true;
  }
  const trdMatch = pathname.match(/^\/api\/trades\/([a-zA-Z0-9_-]+)$/);
  if (trdMatch && method === 'DELETE') {
    const s = requireAuth(req, res, ['ADMIN', 'ESTIMATOR']); if (!s) return true;
    db.prepare('DELETE FROM trades_db WHERE id = ? AND tenant_id = ?').run(trdMatch[1], s.user.tenantId);
    sendJson(res, 200, { ok: true }); return true;
  }

  // ==================== 4. PROJECT MANAGEMENT TRACKER & SCHEDULE ====================
  if (pathname === '/api/schedule' && method === 'GET') {
    const s = requireAuth(req, res); if (!s) return true;
    const projectId = urlObj.searchParams.get('projectId');
    const rows = projectId
      ? db.prepare('SELECT * FROM schedule_tasks WHERE tenant_id = ? AND project_id = ? ORDER BY start_date ASC').all(s.user.tenantId, projectId)
      : db.prepare('SELECT * FROM schedule_tasks WHERE tenant_id = ? ORDER BY start_date ASC').all(s.user.tenantId);
    sendJson(res, 200, { tasks: rows }); return true;
  }
  if (pathname === '/api/schedule' && method === 'POST') {
    const s = requireAuth(req, res, ['ADMIN', 'ENGINEER', 'ESTIMATOR']); if (!s) return true;
    const b = await readJsonBody(req);
    const title = safeTrim(b.title, 140);
    const projectId = safeTrim(b.projectId, 48);
    if (!title || !projectId) { sendError(res, 400, 'Task title and project are required'); return true; }
    const id = randomId('tsk');
    const allowedStatus = ['Not Started', 'In Progress', 'At Risk', 'Completed'];
    const status = allowedStatus.includes(b.status) ? b.status : 'Not Started';
    db.prepare(`INSERT INTO schedule_tasks (id, tenant_id, project_id, title, phase, assignee, start_date, end_date, progress_pct, status, priority, is_milestone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, s.user.tenantId, projectId, title, safeTrim(b.phase || 'Execution', 48), safeTrim(b.assignee || s.user.fullName, 80), safeTrim(b.startDate || '2026-12-22', 20), safeTrim(b.endDate || '2027-01-10', 20), Math.min(100, Math.max(0, Number(b.progressPct) || 0)), status, safeTrim(b.priority || 'Medium', 16), b.isMilestone ? 1 : 0);
    broadcastTenant(s.user.tenantId, 'project_updated', { projectId, by: s.user.fullName });
    sendJson(res, 201, { id }); return true;
  }
  const tskMatch = pathname.match(/^\/api\/schedule\/([a-zA-Z0-9_-]+)$/);
  if (tskMatch && method === 'PATCH') {
    const s = requireAuth(req, res, ['ADMIN', 'ENGINEER', 'ESTIMATOR', 'PROCUREMENT']); if (!s) return true;
    const existing = db.prepare('SELECT * FROM schedule_tasks WHERE id = ? AND tenant_id = ?').get(tskMatch[1], s.user.tenantId);
    if (!existing) { sendError(res, 404, 'Task not found'); return true; }
    const b = await readJsonBody(req);
    const prog = b.progressPct !== undefined ? Math.min(100, Math.max(0, Number(b.progressPct) || 0)) : existing.progress_pct;
    const allowedStatus = ['Not Started', 'In Progress', 'At Risk', 'Completed'];
    const status = allowedStatus.includes(b.status) ? b.status : (prog >= 100 ? 'Completed' : existing.status);
    db.prepare('UPDATE schedule_tasks SET progress_pct = ?, status = ? WHERE id = ? AND tenant_id = ?').run(prog, status, existing.id, s.user.tenantId);
    sendJson(res, 200, { ok: true, progressPct: prog, status }); return true;
  }
  if (tskMatch && method === 'DELETE') {
    const s = requireAuth(req, res, ['ADMIN', 'ENGINEER']); if (!s) return true;
    db.prepare('DELETE FROM schedule_tasks WHERE id = ? AND tenant_id = ?').run(tskMatch[1], s.user.tenantId);
    sendJson(res, 200, { ok: true }); return true;
  }

  // ==================== 5. STORAGE FOR QUOTES (ENCRYPTED VAULT) ====================
  if (pathname === '/api/quotes' && method === 'GET') {
    const s = requireAuth(req, res); if (!s) return true;
    const projectId = urlObj.searchParams.get('projectId');
    const rows = projectId
      ? db.prepare('SELECT * FROM quotes_vault WHERE tenant_id = ? AND project_id = ? ORDER BY created_at DESC').all(s.user.tenantId, projectId)
      : db.prepare('SELECT * FROM quotes_vault WHERE tenant_id = ? ORDER BY created_at DESC').all(s.user.tenantId);
    sendJson(res, 200, {
      quotes: rows.map(r => ({
        id: r.id, projectId: r.project_id, vendorName: r.vendor_name, tradeName: r.trade_name,
        quoteRef: r.quote_ref, quotedAmount: r.quoted_amount, validUntil: r.valid_until,
        status: r.status, fileName: r.file_name, mimeType: r.mime_type, sha256Hash: r.sha256_hash,
        byteSize: r.byte_size, notes: decryptText(r.notes_enc), createdAt: r.created_at
      }))
    }); return true;
  }
  if (pathname === '/api/quotes' && method === 'POST') {
    const s = requireAuth(req, res, ['ADMIN', 'PROCUREMENT', 'ESTIMATOR']); if (!s) return true;
    const b = await readJsonBody(req, 12 * 1024 * 1024);
    const vendorName = safeTrim(b.vendorName, 140);
    const projectId = safeTrim(b.projectId, 48);
    if (!vendorName || !projectId) { sendError(res, 400, 'Vendor name and project are required'); return true; }
    const id = randomId('qt');
    const fileName = b.fileName ? safeTrim(b.fileName, 120).replace(/[^\w.\- ]/g, '_') : null;
    const mimeType = ALLOWED_MIME.includes(b.mimeType) ? b.mimeType : 'application/octet-stream';
    const up = saveEncryptedUpload(id, b.dataBase64, fileName);
    db.prepare(`INSERT INTO quotes_vault (id, tenant_id, project_id, vendor_name, trade_name, quote_ref, quoted_amount, valid_until, status, file_name, mime_type, storage_path, sha256_hash, byte_size, notes_enc, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Received', ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, s.user.tenantId, projectId, vendorName, safeTrim(b.tradeName || 'General', 80), safeTrim(b.quoteRef || `QT-${Math.floor(1000 + Math.random() * 8999)}`, 40), Math.max(0, Number(b.quotedAmount) || 0), safeTrim(b.validUntil || '2027-02-28', 20), fileName, mimeType, up.storagePath, up.sha256Hash, up.byteSize, encryptText(safeTrim(b.notes, 600)), s.user.id);
    logAudit({ tenantId: s.user.tenantId, userId: s.user.id, userEmail: s.user.email, action: 'QUOTE_STORED_ENCRYPTED', resourceType: 'quote', resourceId: id, details: { vendorName, byteSize: up.byteSize }, ip });
    sendJson(res, 201, { id }); return true;
  }
  const qtFileMatch = pathname.match(/^\/api\/quotes\/([a-zA-Z0-9_-]+)\/file$/);
  if (qtFileMatch && method === 'GET') {
    const s = requireAuth(req, res); if (!s) return true;
    const r = db.prepare('SELECT * FROM quotes_vault WHERE id = ? AND tenant_id = ?').get(qtFileMatch[1], s.user.tenantId);
    if (!r || !r.storage_path) { sendError(res, 404, 'No encrypted file attached'); return true; }
    const fp = path.join(UPLOADS_DIR, path.basename(r.storage_path));
    if (!fs.existsSync(fp)) { sendError(res, 404, 'Encrypted quote missing'); return true; }
    setSecurityHeaders(res);
    res.writeHead(200, { 'Content-Type': r.mime_type || 'application/octet-stream', 'Content-Disposition': `inline; filename="${r.file_name || r.quote_ref}"`, 'X-Buildnest-Integrity-SHA256': r.sha256_hash || '' });
    res.end(decryptBuffer(fs.readFileSync(fp))); return true;
  }
  const qtMatch = pathname.match(/^\/api\/quotes\/([a-zA-Z0-9_-]+)$/);
  if (qtMatch && method === 'PATCH') {
    const s = requireAuth(req, res, ['ADMIN', 'PROCUREMENT', 'ESTIMATOR']); if (!s) return true;
    const b = await readJsonBody(req);
    const allowed = ['Received', 'Under Review', 'Approved', 'Rejected'];
    const st = allowed.includes(b.status) ? b.status : 'Under Review';
    db.prepare('UPDATE quotes_vault SET status = ? WHERE id = ? AND tenant_id = ?').run(st, qtMatch[1], s.user.tenantId);
    sendJson(res, 200, { ok: true, status: st }); return true;
  }
  if (qtMatch && method === 'DELETE') {
    const s = requireAuth(req, res, ['ADMIN', 'PROCUREMENT']); if (!s) return true;
    const r = db.prepare('SELECT storage_path FROM quotes_vault WHERE id = ? AND tenant_id = ?').get(qtMatch[1], s.user.tenantId);
    if (r) removeEncryptedBlob(r.storage_path);
    db.prepare('DELETE FROM quotes_vault WHERE id = ? AND tenant_id = ?').run(qtMatch[1], s.user.tenantId);
    sendJson(res, 200, { ok: true }); return true;
  }

  // ==================== 6. BID COMPARISON MATRIX ====================
  if (pathname === '/api/bids' && method === 'GET') {
    const s = requireAuth(req, res); if (!s) return true;
    const projectId = urlObj.searchParams.get('projectId');
    const rows = projectId
      ? db.prepare('SELECT * FROM bids WHERE tenant_id = ? AND project_id = ? ORDER BY trade_package ASC, bid_amount ASC').all(s.user.tenantId, projectId)
      : db.prepare('SELECT * FROM bids WHERE tenant_id = ? ORDER BY trade_package ASC, bid_amount ASC').all(s.user.tenantId);
    sendJson(res, 200, {
      bids: rows.map(r => ({
        id: r.id, projectId: r.project_id, tradePackage: r.trade_package, vendorName: r.vendor_name,
        bidAmount: r.bid_amount, deliveryDays: r.delivery_days, warrantyMonths: r.warranty_months,
        qualityScore: r.quality_score, paymentTerms: r.payment_terms, status: r.status,
        notes: decryptText(r.notes_enc)
      }))
    }); return true;
  }
  if (pathname === '/api/bids' && method === 'POST') {
    const s = requireAuth(req, res, ['ADMIN', 'PROCUREMENT', 'ESTIMATOR']); if (!s) return true;
    const b = await readJsonBody(req);
    const projectId = safeTrim(b.projectId, 48);
    const vendorName = safeTrim(b.vendorName, 140);
    if (!projectId || !vendorName) { sendError(res, 400, 'Project and vendor are required'); return true; }
    const id = randomId('bid');
    db.prepare(`INSERT INTO bids (id, tenant_id, project_id, trade_package, vendor_name, bid_amount, delivery_days, warranty_months, quality_score, payment_terms, status, notes_enc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Submitted', ?)`)
      .run(id, s.user.tenantId, projectId, safeTrim(b.tradePackage || 'General', 80), vendorName, Math.max(0, Number(b.bidAmount) || 0), Math.max(1, parseInt(b.deliveryDays, 10) || 14), Math.max(0, parseInt(b.warrantyMonths, 10) || 12), Math.min(100, Math.max(0, Number(b.qualityScore) || 85)), safeTrim(b.paymentTerms || 'Net-30', 40), encryptText(safeTrim(b.notes, 500)));
    sendJson(res, 201, { id }); return true;
  }
  const bidAwardMatch = pathname.match(/^\/api\/bids\/([a-zA-Z0-9_-]+)\/award$/);
  if (bidAwardMatch && method === 'POST') {
    const s = requireAuth(req, res, ['ADMIN', 'PROCUREMENT', 'ENGINEER']); if (!s) return true;
    const bid = db.prepare('SELECT * FROM bids WHERE id = ? AND tenant_id = ?').get(bidAwardMatch[1], s.user.tenantId);
    if (!bid) { sendError(res, 404, 'Bid not found'); return true; }
    db.prepare("UPDATE bids SET status = 'Rejected' WHERE tenant_id = ? AND project_id = ? AND trade_package = ? AND id != ?").run(s.user.tenantId, bid.project_id, bid.trade_package, bid.id);
    db.prepare("UPDATE bids SET status = 'Awarded' WHERE id = ?").run(bid.id);
    const poId = randomId('po');
    const poNum = `PO-26-${Math.floor(2000 + Math.random() * 7900)}`;
    db.prepare(`INSERT INTO procurement_orders (id, tenant_id, project_id, po_number, vendor_name, sku_code, material_name, quantity, unit, unit_price, stage, delivery_eta, notes_enc, approved_by) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'PKG', ?, 'PO Generated', '2027-02-01', ?, ?)`)
      .run(poId, s.user.tenantId, bid.project_id, poNum, bid.vendor_name, 'BID-AWARD', `${bid.trade_package} Award Package`, bid.bid_amount, encryptText(`Awarded from Bid Comparison (${bid.payment_terms}, ${bid.warranty_months}mo warranty)`), s.user.id);
    logAudit({ tenantId: s.user.tenantId, userId: s.user.id, userEmail: s.user.email, action: 'BID_AWARDED_TO_PO', resourceType: 'bid', resourceId: bid.id, details: { poNum, vendor: bid.vendor_name, amount: bid.bid_amount }, ip });
    broadcastTenant(s.user.tenantId, 'procurement_updated', { by: s.user.fullName });
    sendJson(res, 200, { ok: true, poId, poNumber: poNum }); return true;
  }
  const bidMatch = pathname.match(/^\/api\/bids\/([a-zA-Z0-9_-]+)$/);
  if (bidMatch && method === 'DELETE') {
    const s = requireAuth(req, res, ['ADMIN', 'PROCUREMENT']); if (!s) return true;
    db.prepare('DELETE FROM bids WHERE id = ? AND tenant_id = ?').run(bidMatch[1], s.user.tenantId);
    sendJson(res, 200, { ok: true }); return true;
  }

  // ==================== 7. FINANCE MODELLING ====================
  if (pathname === '/api/finance-models' && method === 'GET') {
    const s = requireAuth(req, res); if (!s) return true;
    const projectId = urlObj.searchParams.get('projectId');
    const rows = projectId
      ? db.prepare('SELECT * FROM finance_models WHERE tenant_id = ? AND project_id = ? ORDER BY updated_at DESC').all(s.user.tenantId, projectId)
      : db.prepare('SELECT * FROM finance_models WHERE tenant_id = ? ORDER BY updated_at DESC').all(s.user.tenantId);
    sendJson(res, 200, { models: rows }); return true;
  }
  if (pathname === '/api/finance-models' && method === 'POST') {
    const s = requireAuth(req, res, ['ADMIN', 'ESTIMATOR']); if (!s) return true;
    const b = await readJsonBody(req);
    const id = randomId('fin');
    const projectId = safeTrim(b.projectId, 48);
    if (!projectId) { sendError(res, 400, 'Project ID is required'); return true; }
    db.prepare(`INSERT INTO finance_models (id, tenant_id, project_id, name, contract_value, hard_cost, contingency_pct, overhead_pct, financing_rate_pct, equity_pct, retention_pct, escalation_pct, duration_months, tax_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, s.user.tenantId, projectId, safeTrim(b.name || 'Saved Scenario', 100), Math.max(0, Number(b.contractValue) || 0), Math.max(0, Number(b.hardCost) || 0), Number(b.contingencyPct) || 7, Number(b.overheadPct) || 10, Number(b.financingRatePct) || 6.5, Number(b.equityPct) || 30, Number(b.retentionPct) || 10, Number(b.escalationPct) || 3, Math.min(60, Math.max(3, parseInt(b.durationMonths, 10) || 12)), Number(b.taxPct) || 8.25);
    sendJson(res, 201, { id }); return true;
  }
  const finMatch = pathname.match(/^\/api\/finance-models\/([a-zA-Z0-9_-]+)$/);
  if (finMatch && method === 'DELETE') {
    const s = requireAuth(req, res, ['ADMIN', 'ESTIMATOR']); if (!s) return true;
    db.prepare('DELETE FROM finance_models WHERE id = ? AND tenant_id = ?').run(finMatch[1], s.user.tenantId);
    sendJson(res, 200, { ok: true }); return true;
  }

  // ==================== 8. SHAREPOINT DOCUMENT HUB ====================
  if (pathname === '/api/sharepoint' && method === 'GET') {
    const s = requireAuth(req, res); if (!s) return true;
    const folder = urlObj.searchParams.get('folder');
    const rows = folder && folder !== 'All'
      ? db.prepare('SELECT * FROM shared_docs WHERE tenant_id = ? AND folder = ? ORDER BY created_at DESC').all(s.user.tenantId, folder)
      : db.prepare('SELECT * FROM shared_docs WHERE tenant_id = ? ORDER BY folder ASC, created_at DESC').all(s.user.tenantId);
    sendJson(res, 200, { docs: rows }); return true;
  }
  if (pathname === '/api/sharepoint' && method === 'POST') {
    const s = requireAuth(req, res, ['ADMIN', 'ESTIMATOR', 'ENGINEER', 'PROCUREMENT']); if (!s) return true;
    const b = await readJsonBody(req, 12 * 1024 * 1024);
    const title = safeTrim(b.title, 140);
    if (!title) { sendError(res, 400, 'Document title is required'); return true; }
    const id = randomId('doc');
    const fileName = b.fileName ? safeTrim(b.fileName, 120).replace(/[^\w.\- ]/g, '_') : `${title}.txt`;
    const mimeType = ALLOWED_MIME.includes(b.mimeType) ? b.mimeType : 'application/octet-stream';
    const up = saveEncryptedUpload(id, b.dataBase64, fileName);
    const access = ['Team', 'Management', 'Client Share'].includes(b.accessLevel) ? b.accessLevel : 'Team';
    const shareToken = `shr_${id.slice(-8)}`;
    db.prepare(`INSERT INTO shared_docs (id, tenant_id, project_id, folder, title, version, access_level, share_token, file_name, mime_type, storage_path, sha256_hash, byte_size, uploaded_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, s.user.tenantId, safeTrim(b.projectId, 48) || null, safeTrim(b.folder || '01 Drawings', 40), title, safeTrim(b.version || 'v1.0', 16), access, shareToken, fileName, mimeType, up.storagePath, up.sha256Hash, up.byteSize, s.user.fullName);
    logAudit({ tenantId: s.user.tenantId, userId: s.user.id, userEmail: s.user.email, action: 'SHAREPOINT_DOC_UPLOADED', resourceType: 'shared_doc', resourceId: id, details: { title, folder: b.folder, access }, ip });
    sendJson(res, 201, { id, shareToken }); return true;
  }
  const spFileMatch = pathname.match(/^\/api\/sharepoint\/([a-zA-Z0-9_-]+)\/file$/);
  if (spFileMatch && method === 'GET') {
    const s = requireAuth(req, res); if (!s) return true;
    const r = db.prepare('SELECT * FROM shared_docs WHERE id = ? AND tenant_id = ?').get(spFileMatch[1], s.user.tenantId);
    if (!r || !r.storage_path) { sendError(res, 404, 'No encrypted file attached'); return true; }
    const fp = path.join(UPLOADS_DIR, path.basename(r.storage_path));
    if (!fs.existsSync(fp)) { sendError(res, 404, 'Document missing'); return true; }
    setSecurityHeaders(res);
    res.writeHead(200, { 'Content-Type': r.mime_type || 'application/octet-stream', 'Content-Disposition': `inline; filename="${r.file_name || r.title}"`, 'X-Buildnest-Integrity-SHA256': r.sha256_hash || '' });
    res.end(decryptBuffer(fs.readFileSync(fp))); return true;
  }
  const spMatch = pathname.match(/^\/api\/sharepoint\/([a-zA-Z0-9_-]+)$/);
  if (spMatch && method === 'DELETE') {
    const s = requireAuth(req, res, ['ADMIN', 'ENGINEER', 'ESTIMATOR']); if (!s) return true;
    const r = db.prepare('SELECT storage_path FROM shared_docs WHERE id = ? AND tenant_id = ?').get(spMatch[1], s.user.tenantId);
    if (r) removeEncryptedBlob(r.storage_path);
    db.prepare('DELETE FROM shared_docs WHERE id = ? AND tenant_id = ?').run(spMatch[1], s.user.tenantId);
    sendJson(res, 200, { ok: true }); return true;
  }

  return false; // Not an ERP extension route
}

module.exports = { handleErpRoutes };
