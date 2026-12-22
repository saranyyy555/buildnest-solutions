'use strict';

/**
 * Buildnest Solutions — Enterprise ERP Database Extensions
 * Tables: clients, vendors, trades_db, schedule_tasks, quotes_vault,
 *         bids, finance_models, shared_docs
 * Auto-migrated & idempotently seeded without touching existing user data.
 */

const { encryptText } = require('./crypto');

function initErpSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clients (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      company_name TEXT NOT NULL,
      contact_name TEXT,
      email_enc TEXT,
      phone_enc TEXT,
      city TEXT,
      sector TEXT DEFAULT 'Commercial',
      tier TEXT DEFAULT 'Enterprise',
      notes_enc TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS vendors (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      company_name TEXT NOT NULL,
      trade_specialty TEXT,
      contact_name TEXT,
      email_enc TEXT,
      phone_enc TEXT,
      payment_terms TEXT DEFAULT 'Net-30',
      lead_time_days INTEGER NOT NULL DEFAULT 14,
      rating REAL NOT NULL DEFAULT 4.5,
      is_verified INTEGER NOT NULL DEFAULT 1,
      notes_enc TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS trades_db (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      division TEXT NOT NULL,
      crew_size INTEGER NOT NULL DEFAULT 4,
      hourly_rate REAL NOT NULL DEFAULT 68,
      unit TEXT NOT NULL DEFAULT 'SF',
      productivity REAL NOT NULL DEFAULT 25,
      default_wastage_pct REAL NOT NULL DEFAULT 6,
      default_markup_pct REAL NOT NULL DEFAULT 12
    );

    CREATE TABLE IF NOT EXISTS schedule_tasks (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      phase TEXT NOT NULL,
      assignee TEXT,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      progress_pct REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Not Started' CHECK (status IN ('Not Started','In Progress','At Risk','Completed')),
      priority TEXT NOT NULL DEFAULT 'Medium',
      is_milestone INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS quotes_vault (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      vendor_name TEXT NOT NULL,
      trade_name TEXT,
      quote_ref TEXT,
      quoted_amount REAL NOT NULL DEFAULT 0,
      valid_until TEXT,
      status TEXT NOT NULL DEFAULT 'Received' CHECK (status IN ('Received','Under Review','Approved','Rejected')),
      file_name TEXT,
      mime_type TEXT,
      storage_path TEXT,
      sha256_hash TEXT,
      byte_size INTEGER DEFAULT 0,
      notes_enc TEXT,
      uploaded_by TEXT REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS bids (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      trade_package TEXT NOT NULL,
      vendor_name TEXT NOT NULL,
      bid_amount REAL NOT NULL,
      delivery_days INTEGER NOT NULL DEFAULT 21,
      warranty_months INTEGER NOT NULL DEFAULT 12,
      quality_score REAL NOT NULL DEFAULT 85,
      payment_terms TEXT DEFAULT 'Net-30',
      status TEXT NOT NULL DEFAULT 'Submitted' CHECK (status IN ('Submitted','Shortlisted','Awarded','Rejected')),
      notes_enc TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS finance_models (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      contract_value REAL NOT NULL DEFAULT 0,
      hard_cost REAL NOT NULL DEFAULT 0,
      contingency_pct REAL NOT NULL DEFAULT 7,
      overhead_pct REAL NOT NULL DEFAULT 10,
      financing_rate_pct REAL NOT NULL DEFAULT 6.5,
      equity_pct REAL NOT NULL DEFAULT 30,
      retention_pct REAL NOT NULL DEFAULT 10,
      escalation_pct REAL NOT NULL DEFAULT 3,
      duration_months INTEGER NOT NULL DEFAULT 12,
      tax_pct REAL NOT NULL DEFAULT 8.25,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS shared_docs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      folder TEXT NOT NULL DEFAULT '01 Drawings',
      title TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT 'v1.0',
      access_level TEXT NOT NULL DEFAULT 'Team' CHECK (access_level IN ('Team','Management','Client Share')),
      share_token TEXT,
      file_name TEXT,
      mime_type TEXT,
      storage_path TEXT,
      sha256_hash TEXT,
      byte_size INTEGER DEFAULT 0,
      uploaded_by_name TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

function seedErpData(db, tenantId = 'ten_buildnest_hq') {
  // Clients DB
  if (db.prepare('SELECT COUNT(*) AS c FROM clients WHERE tenant_id = ?').get(tenantId).c === 0) {
    const ins = db.prepare(`INSERT INTO clients (id, tenant_id, company_name, contact_name, email_enc, phone_enc, city, sector, tier, notes_enc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    ins.run('cli_01', tenantId, 'Delmar Builders Group', 'Rachel Chen', encryptText('r.chen@delmarbuilders.com'), encryptText('+1 (512) 555-0194'), 'Austin, TX', 'Commercial', 'Enterprise', encryptText('Repeat client. LEED Gold preference. Net-30 payment record: Excellent.'));
    ins.run('cli_02', tenantId, 'Northgate Mesh Corp', 'Marcus Vance', encryptText('ops@northgatemesh.io'), encryptText('+1 (206) 555-0148'), 'Seattle, WA', 'Industrial', 'Enterprise', encryptText('Expansion warehouse phase 2 planned Q3 2027.'));
    ins.run('cli_03', tenantId, 'Maple Grove Estates LLC', 'Elena Rostova', encryptText('accounts@maplegrove.co'), encryptText('+1 (303) 555-0182'), 'Denver, CO', 'Residential', 'Mid-Market', encryptText('Multi-unit smart residential developer. Prefers fixed-price bids.'));
    ins.run('cli_04', tenantId, 'Horizon Health Partners', 'Dr. Kabir Sen', encryptText('facilities@horizonhealth.org'), encryptText('+1 (214) 555-0129'), 'Dallas, TX', 'Healthcare', 'Enterprise', encryptText('Upcoming medical plaza tender Q1 2027.'));
  }

  // Vendors DB
  if (db.prepare('SELECT COUNT(*) AS c FROM vendors WHERE tenant_id = ?').get(tenantId).c === 0) {
    const ins = db.prepare(`INSERT INTO vendors (id, tenant_id, company_name, trade_specialty, contact_name, email_enc, phone_enc, payment_terms, lead_time_days, rating, is_verified, notes_enc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    ins.run('vnd_01', tenantId, 'Apex Concrete & Aggregates', 'Concrete', 'Tom Harris', encryptText('bids@apexconcrete.com'), encryptText('+1 (512) 555-0201'), 'Net-30', 5, 4.8, 1, encryptText('Primary ready-mix supplier with pump trucks.'));
    ins.run('vnd_02', tenantId, 'Titan Structural Steel LLC', 'Structural Steel', 'Priya Iyer', encryptText('sales@titansteel.io'), encryptText('+1 (713) 555-0224'), 'Net-45', 21, 4.7, 1, encryptText('Mill certs included. Volume discount >20 tons.'));
    ins.run('vnd_03', tenantId, 'GlazeTech Facade Systems', 'Glazing & Windows', 'David Kim', encryptText('quotes@glazetech.com'), encryptText('+1 (469) 555-0288'), '50/50', 28, 4.6, 1, encryptText('Low-E curtain wall specialist, 10-yr seal warranty.'));
    ins.run('vnd_04', tenantId, 'AeroFlow MEP Supply', 'HVAC & Plumbing', 'Sarah Lopez', encryptText('mep@aeroflowsupply.com'), encryptText('+1 (512) 555-0315'), 'Net-30', 14, 4.5, 1, encryptText('Packaged RTUs, galvanized ducting & Type L copper.'));
    ins.run('vnd_05', tenantId, 'Westside Framing Supply', 'Framing & Drywall', 'Ben Carter', encryptText('orders@westsideframe.com'), encryptText('+1 (206) 555-0362'), 'Net-30', 7, 4.9, 1, encryptText('Metal studs, OSB sheathing, GWB Type X & fasteners.'));
    ins.run('vnd_06', tenantId, 'VoltGrid Electrical', 'Electrical', 'Nikhil Rao', encryptText('desk@voltgrid.co'), encryptText('+1 (512) 555-0399'), 'Net-30', 10, 4.6, 1, encryptText('Switchgear, EMT conduit, LED fixtures & panels.'));
  }

  // Trade DB (CSI MasterFormat inspired)
  if (db.prepare('SELECT COUNT(*) AS c FROM trades_db WHERE tenant_id = ?').get(tenantId).c === 0) {
    const ins = db.prepare(`INSERT INTO trades_db (id, tenant_id, code, name, division, crew_size, hourly_rate, unit, productivity, default_wastage_pct, default_markup_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const rows = [
      ['trd_01', '03-CON', 'Cast-in-Place Concrete', 'Div 03 Concrete', 6, 66, 'CF', 42, 7, 12],
      ['trd_02', '05-STL', 'Structural Steel Framing', 'Div 05 Metals', 5, 82, 'LF', 18, 3, 14],
      ['trd_03', '06-FRM', 'Stud Framing & Carpentry', 'Div 06 Wood/Plastics', 4, 64, 'LF', 28, 8, 12],
      ['trd_04', '07-ROF', 'TPO Roofing & Waterproofing', 'Div 07 Thermal/Moisture', 4, 70, 'SF', 55, 10, 15],
      ['trd_05', '08-OPN', 'Doors, Frames & Glazing', 'Div 08 Openings', 3, 72, 'EA', 2.5, 2, 13],
      ['trd_06', '09-FIN', 'Drywall, Tile & Painting', 'Div 09 Finishes', 4, 60, 'SF', 45, 10, 12],
      ['trd_07', '22-PLM', 'Plumbing & Sanitary Piping', 'Div 22 Plumbing', 3, 78, 'LF', 20, 5, 14],
      ['trd_08', '23-HVC', 'HVAC Ductwork & RTUs', 'Div 23 HVAC', 4, 80, 'LF', 16, 6, 15],
      ['trd_09', '26-ELC', 'Electrical Power & Conduit', 'Div 26 Electrical', 3, 79, 'LF', 24, 7, 14]
    ];
    for (const [id, code, name, div, crew, rate, unit, prod, waste, mk] of rows) {
      ins.run(id, tenantId, code, name, div, crew, rate, unit, prod, waste, mk);
    }
  }

  // Schedule Tasks (use first existing project so FK never fails)
  const firstPrj = db.prepare('SELECT id FROM projects WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 1').get(tenantId);
  if (firstPrj && db.prepare('SELECT COUNT(*) AS c FROM schedule_tasks WHERE tenant_id = ?').get(tenantId).c === 0) {
    const pid = firstPrj.id;
    const ins = db.prepare(`INSERT INTO schedule_tasks (id, tenant_id, project_id, title, phase, assignee, start_date, end_date, progress_pct, status, priority, is_milestone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    ins.run('tsk_01', tenantId, pid, 'Site Mobilization & Excavation', 'Substructure', 'Vikram Nair', '2026-12-01', '2026-12-10', 100, 'Completed', 'High', 0);
    ins.run('tsk_02', tenantId, pid, 'Mat Foundation Pour & Curing', 'Substructure', 'Vikram Nair', '2026-12-11', '2026-12-20', 100, 'Completed', 'High', 1);
    ins.run('tsk_03', tenantId, pid, 'Structural Steel Columns & Beams', 'Superstructure', 'Maya Patel', '2026-12-21', '2027-01-08', 65, 'In Progress', 'High', 0);
    ins.run('tsk_04', tenantId, pid, 'Exterior Envelope & Low-E Glazing', 'Envelope', 'Dana Mills', '2027-01-05', '2027-01-24', 25, 'In Progress', 'Medium', 0);
    ins.run('tsk_05', tenantId, pid, 'MEP Rough-In (HVAC/Plumb/Elec)', 'MEP', 'Vikram Nair', '2027-01-12', '2027-02-04', 10, 'At Risk', 'High', 0);
    ins.run('tsk_06', tenantId, pid, 'Interior Drywall, Tile & Finishes', 'Finishes', 'Maya Patel', '2027-02-01', '2027-02-22', 0, 'Not Started', 'Medium', 0);
    ins.run('tsk_07', tenantId, pid, 'Final PE Inspection & Handover', 'Closeout', 'Aarav Sharma', '2027-02-23', '2027-02-28', 0, 'Not Started', 'High', 1);
  }

  // Bids (for Bid Comparison matrix)
  if (firstPrj && db.prepare('SELECT COUNT(*) AS c FROM bids WHERE tenant_id = ?').get(tenantId).c === 0) {
    const pid = firstPrj.id;
    const ins = db.prepare(`INSERT INTO bids (id, tenant_id, project_id, trade_package, vendor_name, bid_amount, delivery_days, warranty_months, quality_score, payment_terms, status, notes_enc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    ins.run('bid_01', tenantId, pid, 'Structural Steel', 'Titan Structural Steel LLC', 58400, 18, 24, 94, 'Net-45', 'Shortlisted', encryptText('Includes mill certs & zinc primer.'));
    ins.run('bid_02', tenantId, pid, 'Structural Steel', 'Metro Ironworks Co', 55900, 29, 12, 81, '50/50', 'Submitted', encryptText('Cheapest bid, longer fabrication lead time.'));
    ins.run('bid_03', tenantId, pid, 'Structural Steel', 'Precision Alloy Fabricators', 62800, 14, 36, 97, 'Net-30', 'Submitted', encryptText('Fastest delivery with 3-yr warranty.'));
    ins.run('bid_04', tenantId, pid, 'HVAC & Ductwork', 'AeroFlow MEP Supply', 41200, 14, 24, 91, 'Net-30', 'Awarded', encryptText('Includes 15-ton RTU curb adapter.'));
    ins.run('bid_05', tenantId, pid, 'HVAC & Ductwork', 'BreezeLine Mechanical', 43950, 18, 18, 86, 'Net-30', 'Rejected', encryptText('Higher cost and longer turnaround.'));
  }

  // Quotes Vault
  if (firstPrj && db.prepare('SELECT COUNT(*) AS c FROM quotes_vault WHERE tenant_id = ?').get(tenantId).c === 0) {
    const pid = firstPrj.id;
    const ins = db.prepare(`INSERT INTO quotes_vault (id, tenant_id, project_id, vendor_name, trade_name, quote_ref, quoted_amount, valid_until, status, file_name, notes_enc, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    ins.run('qt_01', tenantId, pid, 'Titan Structural Steel LLC', 'Structural Steel', 'Q-2026-8841', 58400, '2027-01-31', 'Approved', 'Titan_Steel_Quote_Q8841.pdf', encryptText('Locked Q1 steel pricing valid 45 days.'), 'usr_proc');
    ins.run('qt_02', tenantId, pid, 'GlazeTech Facade Systems', 'Glazing & Windows', 'GT-Q-119', 26800, '2027-01-20', 'Under Review', 'GlazeTech_CurtainWall_v2.pdf', encryptText('Confirm argon seal warranty addendum.'), 'usr_proc');
    ins.run('qt_03', tenantId, pid, 'AeroFlow MEP Supply', 'HVAC & Plumbing', 'AF-5502', 41200, '2027-02-10', 'Approved', 'AeroFlow_MEP_Bundle.pdf', encryptText('Bundled discount of 6% applied.'), 'usr_proc');
  }

  // Finance Model
  if (firstPrj && db.prepare('SELECT COUNT(*) AS c FROM finance_models WHERE tenant_id = ?').get(tenantId).c === 0) {
    const ins = db.prepare(`INSERT INTO finance_models (id, tenant_id, project_id, name, contract_value, hard_cost, contingency_pct, overhead_pct, financing_rate_pct, equity_pct, retention_pct, escalation_pct, duration_months, tax_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    ins.run('fin_01', tenantId, firstPrj.id, 'Base Case Financing Model', 520000, 348000, 7, 10, 6.5, 30, 10, 3, 12, 8.25);
  }

  // SharePoint Docs
  if (firstPrj && db.prepare('SELECT COUNT(*) AS c FROM shared_docs WHERE tenant_id = ?').get(tenantId).c === 0) {
    const ins = db.prepare(`INSERT INTO shared_docs (id, tenant_id, project_id, folder, title, version, access_level, share_token, file_name, uploaded_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    ins.run('doc_01', tenantId, firstPrj.id, '01 Drawings', 'Architectural Master Set (A-101 to A-102)', 'v2.1', 'Team', 'shr_arch_master', 'Architectural_Master_v2.1.pdf', 'Vikram Nair');
    ins.run('doc_02', tenantId, firstPrj.id, '02 Quotes & Bids', 'Structural Steel Bid Comparison Pack', 'v1.4', 'Management', 'shr_steel_bids', 'Steel_Bid_Pack_v1.4.xlsx', 'Dana Mills');
    ins.run('doc_03', tenantId, firstPrj.id, '03 Contracts', 'Prime Construction Agreement (Draft)', 'v1.0', 'Client Share', 'shr_prime_agr', 'Prime_Agreement_Draft.pdf', 'Aarav Sharma');
    ins.run('doc_04', tenantId, firstPrj.id, '05 Reports', 'Buildnest Solutions Workflow Guide', 'v1.0', 'Team', 'shr_wf_guide', 'Buildnest_Solutions_Workflow_Guide.pdf', 'Aarav Sharma');
  }
}

module.exports = { initErpSchema, seedErpData };
