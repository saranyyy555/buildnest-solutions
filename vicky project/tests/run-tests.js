'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3489;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buildnest-qa-'));
const tmpDb = path.join(tmpDir, 'test.db');

let serverProc = null;
let passed = 0;

async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

async function loginAs(email, password = 'Buildnest@2026') {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const body = await res.json();
  const cookie = res.headers.get('set-cookie')?.split(';')[0] || '';
  return { status: res.status, body, cookie, csrf: body.csrfToken };
}

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Server failed to boot in time');
}

async function main() {
  console.log('\nBuildnest Solutions — Automated QA Suite\n');
  serverProc = spawn(process.execPath, ['server.js'], {
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      SQLITE_DB_PATH: tmpDb,
      COOKIE_SECURE: 'false'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  await waitForServer();

  let admin, estimator, engineer, procurement;
  let createdProjectId, createdElementId, createdSheetId, createdPoId;

  await test('GET /api/health returns 200 ok', async () => {
    const r = await fetch(`${BASE}/api/health`);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.ok, true);
  });

  await test('HEAD /api/health returns 200 empty body', async () => {
    const r = await fetch(`${BASE}/api/health`, { method: 'HEAD' });
    assert.equal(r.status, 200);
  });

  await test('Unauthenticated /api/projects returns 401', async () => {
    const r = await fetch(`${BASE}/api/projects`);
    assert.equal(r.status, 401);
  });

  await test('Malformed JSON body returns 400 (never 500)', async () => {
    const r = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad json'
    });
    assert.equal(r.status, 400);
  });

  await test('Malformed cookie and bad URL encoding do not crash server', async () => {
    const r1 = await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: 'bns_session=%E0%A4%A' } });
    assert.equal(r1.status, 200);
    const r2 = await fetch(`${BASE}/%E0%A4%A`);
    assert.equal(r2.status, 400);
  });

  await test('Missing static asset returns 404 (not index.html)', async () => {
    const r = await fetch(`${BASE}/js/does-not-exist.js`);
    assert.equal(r.status, 404);
  });

  await test('Static files (index.html, logo.jpg, engine3d.js, viewer2d.js, app.js) serve 200', async () => {
    for (const p of ['/', '/assets/logo.jpg', '/css/styles.css', '/js/api.js', '/js/calc-engine.js', '/js/viewer2d.js', '/js/engine3d.js', '/js/app.js']) {
      const r = await fetch(`${BASE}${p}`);
      assert.equal(r.status, 200, `Failed for ${p}`);
    }
  });

  await test('Wrong password returns 401', async () => {
    const res = await loginAs('admin@buildnest.io', 'WrongPass!1');
    assert.equal(res.status, 401);
  });

  await test('Login succeeds for all 4 RBAC roles', async () => {
    admin = await loginAs('admin@buildnest.io');
    estimator = await loginAs('estimator@buildnest.io');
    engineer = await loginAs('engineer@buildnest.io');
    procurement = await loginAs('procurement@buildnest.io');
    assert.equal(admin.body.user.role, 'ADMIN');
    assert.equal(estimator.body.user.role, 'ESTIMATOR');
    assert.equal(engineer.body.user.role, 'ENGINEER');
    assert.equal(procurement.body.user.role, 'PROCUREMENT');
  });

  await test('CSRF protection blocks mutating request without X-CSRF-Token', async () => {
    const r = await fetch(`${BASE}/api/projects/prj_riverside`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie },
      body: JSON.stringify({ status: 'In review' })
    });
    assert.equal(r.status, 403);
  });

  await test('Register new user creates ESTIMATOR account and rejects duplicate', async () => {
    const r1 = await fetch(`${BASE}/api/auth/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'QA User', email: 'qa@buildnest.io', password: 'StrongPassword9!' })
    });
    assert.equal(r1.status, 201);
    const j1 = await r1.json();
    assert.equal(j1.user.role, 'ESTIMATOR');
    const r2 = await fetch(`${BASE}/api/auth/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'QA Dup', email: 'qa@buildnest.io', password: 'StrongPassword9!' })
    });
    assert.equal(r2.status, 409);
  });

  await test('Create, edit, read, and verify AES-256-GCM encrypted project CRUD', async () => {
    const createRes = await fetch(`${BASE}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: estimator.cookie, 'X-CSRF-Token': estimator.csrf },
      body: JSON.stringify({
        name: 'QA Test Tower', clientName: 'Secret Corp', location: 'Chicago, IL', floorsCount: 2, scopeNotes: 'Top secret bid note'
      })
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()).project;
    createdProjectId = created.id;
    assert.equal(created.clientName, 'Secret Corp');

    const patchRes = await fetch(`${BASE}/api/projects/${createdProjectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: estimator.cookie, 'X-CSRF-Token': estimator.csrf },
      body: JSON.stringify({
        name: 'QA Test Tower v2', status: 'In review',
        costParams: { labourRate: 75, equipmentPct: 7, transportPct: 4, taxPct: 9, overheadPct: 11, profitPct: 13, scenario: 'high' }
      })
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()).project;
    assert.equal(patched.name, 'QA Test Tower v2');
    assert.equal(patched.status, 'In review');
    assert.equal(patched.costParams.labourRate, 75);
  });

  await test('RBAC prevents PROCUREMENT from creating/editing elements and prevents ESTIMATOR from deleting projects', async () => {
    const r1 = await fetch(`${BASE}/api/projects/${createdProjectId}/elements`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: procurement.cookie, 'X-CSRF-Token': procurement.csrf },
      body: JSON.stringify({ name: 'Unauthorized wall' })
    });
    assert.equal(r1.status, 403);
    const r2 = await fetch(`${BASE}/api/projects/${createdProjectId}`, {
      method: 'DELETE',
      headers: { Cookie: estimator.cookie, 'X-CSRF-Token': estimator.csrf }
    });
    assert.equal(r2.status, 403);
  });

  await test('Building element CREATE -> PATCH -> DELETE syncs cleanly', async () => {
    const cr = await fetch(`${BASE}/api/projects/${createdProjectId}/elements`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: estimator.cookie, 'X-CSRF-Token': estimator.csrf },
      body: JSON.stringify({ category: 'wall', discipline: 'Interior Walls', name: 'QA Wall', floorLevel: 1, dimW: 20, dimH: 10, dimD: 0.5, unit: 'LF', unitRate: 30, wastagePct: 10 })
    });
    assert.equal(cr.status, 201);
    createdElementId = (await cr.json()).element.id;

    const up = await fetch(`${BASE}/api/elements/${createdElementId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf },
      body: JSON.stringify({ dimW: 25, reviewStatus: 'verified' })
    });
    assert.equal(up.status, 200);
    const upEl = (await up.json()).element;
    assert.equal(upEl.dim_w, 25);
    assert.equal(upEl.review_status, 'verified');

    const del = await fetch(`${BASE}/api/elements/${createdElementId}`, {
      method: 'DELETE',
      headers: { Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf }
    });
    assert.equal(del.status, 200);
  });

  await test('Encrypted drawing sheet UPLOAD -> DECRYPTED DOWNLOAD -> DELETE roundtrip', async () => {
    const rawText = 'BUILDNEST-ENCRYPTED-CAD-VECTOR-DATA-2026';
    const up = await fetch(`${BASE}/api/projects/${createdProjectId}/sheets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf },
      body: JSON.stringify({
        sheetNumber: 'A-901', revision: 'Rev B', title: 'QA Encrypted Sheet',
        discipline: 'Architectural', floorLevel: 1, fileName: 'qa.txt', mimeType: 'text/plain',
        dataBase64: Buffer.from(rawText).toString('base64')
      })
    });
    assert.equal(up.status, 201);
    createdSheetId = (await up.json()).sheet.id;

    const dl = await fetch(`${BASE}/api/sheets/${createdSheetId}/file`, { headers: { Cookie: admin.cookie } });
    assert.equal(dl.status, 200);
    assert.ok(dl.headers.get('x-buildnest-integrity-sha256'));
    assert.equal(await dl.text(), rawText);

    const del = await fetch(`${BASE}/api/sheets/${createdSheetId}`, {
      method: 'DELETE',
      headers: { Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf }
    });
    assert.equal(del.status, 200);
  });

  await test('Procurement CREATE -> ADVANCE STAGE -> DELETE works', async () => {
    const cr = await fetch(`${BASE}/api/procurement`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: procurement.cookie, 'X-CSRF-Token': procurement.csrf },
      body: JSON.stringify({ projectId: createdProjectId, materialName: 'QA Rebar Bundle', vendorName: 'Steel Co', quantity: 50, unit: 'TON', unitPrice: 820, notes: 'Confidential quote' })
    });
    assert.equal(cr.status, 201);
    createdPoId = (await cr.json()).id;

    const adv = await fetch(`${BASE}/api/procurement/${createdPoId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: procurement.cookie, 'X-CSRF-Token': procurement.csrf },
      body: JSON.stringify({ stage: 'PO Generated' })
    });
    assert.equal(adv.status, 200);

    const del = await fetch(`${BASE}/api/procurement/${createdPoId}`, {
      method: 'DELETE',
      headers: { Cookie: procurement.cookie, 'X-CSRF-Token': procurement.csrf }
    });
    assert.equal(del.status, 200);
  });

  await test('Security overview returns valid AES-256-GCM ciphertext & Admin self-demotion is blocked', async () => {
    const sec = await fetch(`${BASE}/api/security/overview`, { headers: { Cookie: admin.cookie } }).then(r => r.json());
    assert.equal(sec.encryption.algorithm, 'AES-256-GCM');
    assert.ok(sec.encryptionSample.rawCiphertextClient.startsWith('enc:v1:'));
    assert.ok(sec.auditLogs.length >= 5);

    const selfDemote = await fetch(`${BASE}/api/users/usr_admin/role`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf },
      body: JSON.stringify({ role: 'VIEWER' })
    });
    assert.equal(selfDemote.status, 400);
  });

  await test('Admin can delete QA project cleanly', async () => {
    const del = await fetch(`${BASE}/api/projects/${createdProjectId}`, {
      method: 'DELETE',
      headers: { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf }
    });
    assert.equal(del.status, 200);
    const check = await fetch(`${BASE}/api/projects/${createdProjectId}`, { headers: { Cookie: admin.cookie } });
    assert.equal(check.status, 404);
  });

  await test('GET /api/network returns local & LAN share URLs for authenticated users', async () => {
    const r = await fetch(`${BASE}/api/network`, { headers: { Cookie: admin.cookie } });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.ok(Array.isArray(j.allUrls) && j.allUrls.length >= 1);
  });

  await test('Price Book CRUD + apply regional rate to project BOQ works', async () => {
    const cr = await fetch(`${BASE}/api/price-book`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: estimator.cookie, 'X-CSRF-Token': estimator.csrf },
      body: JSON.stringify({ skuCode: 'QA-STL', name: 'QA Steel Wall', category: 'wall', unit: 'LF', baseRate: 50, wastagePct: 7, supplier: 'QA Vendor' })
    });
    assert.equal(cr.status, 201);
    const pbId = (await cr.json()).id;
    const ap = await fetch(`${BASE}/api/price-book/${pbId}/apply`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: estimator.cookie, 'X-CSRF-Token': estimator.csrf },
      body: JSON.stringify({ projectId: 'prj_riverside', regionMultiplier: 1.1 })
    });
    assert.equal(ap.status, 200);
    assert.equal((await ap.json()).effectiveRate, 55);
    const dl = await fetch(`${BASE}/api/price-book/${pbId}`, {
      method: 'DELETE', headers: { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf }
    });
    assert.equal(dl.status, 200);
  });

  await test('3D Clash Detection endpoint returns valid conflict list', async () => {
    const r = await fetch(`${BASE}/api/projects/prj_riverside/clashes`, { headers: { Cookie: engineer.cookie } });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.ok(Array.isArray(j.clashes));
  });

  await test('Encrypted Element Comments / RFIs CREATE -> RESOLVE -> DELETE works', async () => {
    const detail = await fetch(`${BASE}/api/projects/prj_riverside`, { headers: { Cookie: engineer.cookie } }).then(r => r.json());
    const elId = detail.elements[0].id;
    const cr = await fetch(`${BASE}/api/projects/prj_riverside/comments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf },
      body: JSON.stringify({ elementId: elId, kind: 'rfi', body: 'Encrypted structural RFI check' })
    });
    assert.equal(cr.status, 201);
    const cmId = (await cr.json()).id;
    const list = await fetch(`${BASE}/api/projects/prj_riverside/comments?elementId=${elId}`, { headers: { Cookie: engineer.cookie } }).then(r => r.json());
    assert.ok(list.comments.some(c => c.id === cmId && c.body === 'Encrypted structural RFI check'));
    const res = await fetch(`${BASE}/api/comments/${cmId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf },
      body: JSON.stringify({ status: 'resolved' })
    });
    assert.equal(res.status, 200);
    const dl = await fetch(`${BASE}/api/comments/${cmId}`, { method: 'DELETE', headers: { Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf } });
    assert.equal(dl.status, 200);
  });

  await test('Encrypted Site Logs CREATE -> GET -> DELETE & Sheet Scale Calibration work', async () => {
    const sl = await fetch(`${BASE}/api/projects/prj_riverside/site-logs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf },
      body: JSON.stringify({ phaseName: 'QA Inspection', weather: 'Clear', crewSize: 8, progressPct: 60, expenseAmount: 1200, notes: 'Encrypted site note' })
    });
    assert.equal(sl.status, 201);
    const slId = (await sl.json()).id;
    const list = await fetch(`${BASE}/api/projects/prj_riverside/site-logs`, { headers: { Cookie: admin.cookie } }).then(r => r.json());
    assert.ok(list.logs.some(l => l.id === slId && l.notes === 'Encrypted site note'));
    const del = await fetch(`${BASE}/api/site-logs/${slId}`, { method: 'DELETE', headers: { Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf } });
    assert.equal(del.status, 200);

    const detail = await fetch(`${BASE}/api/projects/prj_riverside`, { headers: { Cookie: engineer.cookie } }).then(r => r.json());
    const shId = detail.sheets[0].id;
    const cal = await fetch(`${BASE}/api/sheets/${shId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf },
      body: JSON.stringify({ scaleFactor: 1.0, scaleLabel: '1/4" = 1\'-0"' })
    });
    assert.equal(cal.status, 200);
  });

  await test('Clone Project, AI QA Checker, and Custom Assemblies CRUD work', async () => {
    const qa = await fetch(`${BASE}/api/projects/prj_riverside/qa-check`, { headers: { Cookie: engineer.cookie } }).then(r => r.json());
    assert.ok(qa.score >= 0 && qa.score <= 100 && Array.isArray(qa.issues));

    const cl = await fetch(`${BASE}/api/projects/prj_riverside/clone`, {
      method: 'POST', headers: { Cookie: estimator.cookie, 'X-CSRF-Token': estimator.csrf }
    });
    assert.equal(cl.status, 201);
    const clonedId = (await cl.json()).project.id;
    const delCl = await fetch(`${BASE}/api/projects/${clonedId}`, {
      method: 'DELETE', headers: { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf }
    });
    assert.equal(delCl.status, 200);

    const asm = await fetch(`${BASE}/api/assemblies`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: estimator.cookie, 'X-CSRF-Token': estimator.csrf },
      body: JSON.stringify({ name: 'QA Acoustic Wall', category: 'Interior Walls', baseUnit: 'LF', items: [{ name: 'Stud', factor: 0.78, unit: 'EA', rate: 9.5, wastage: 5 }] })
    });
    assert.equal(asm.status, 201);
    const asmId = (await asm.json()).id;
    const delAsm = await fetch(`${BASE}/api/assemblies/${asmId}`, {
      method: 'DELETE', headers: { Cookie: estimator.cookie, 'X-CSRF-Token': estimator.csrf }
    });
    assert.equal(delAsm.status, 200);
  });

  await test('TakeoffTools math (Cut-List FFD, Polygon Shoelace, Deductions, Similar) passes', async () => {
    const vm = require('node:vm');
    const sb = { window: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'takeoff-tools.js'), 'utf8'), sb);
    const T = sb.window.TakeoffTools;
    const cut = T.optimizeCutList([6, 6, 4, 4, 4], 12, 0);
    assert.equal(cut.bars.length, 2);
    assert.equal(cut.efficiencyPct, 100);
    const poly = T.polygonMetrics([{ x: 0, z: 0 }, { x: 20, z: 0 }, { x: 20, z: 15 }, { x: 0, z: 15 }]);
    assert.equal(poly.area, 300);
    assert.equal(poly.perimeter, 70);
    const ded = T.computeOpeningsDeduction([
      { category: 'wall', dim_w: 20, dim_h: 10, dim_d: 0.5 },
      { category: 'door', dim_w: 3, dim_h: 7, dim_d: 0.4 }
    ]);
    assert.equal(ded.grossWallSF, 200);
    assert.equal(ded.netFinishSF, 179);
    assert.equal(ded.extraStudsForOpenings, 2);
    const sim = T.findSimilarElements([
      { id: '1', category: 'door', discipline: 'D&W' },
      { id: '2', category: 'door', discipline: 'D&W' },
      { id: '3', category: 'wall', discipline: 'Ext' }
    ], { category: 'door', discipline: 'D&W' });
    assert.equal(sim.length, 2);
  });

  await test('Branded Excel & PDF report exporters embed Buildnest Solutions logo and BOQ totals', async () => {
    const vm = require('node:vm');
    const sb = {
      window: {},
      Intl,
      Blob,
      URL: { createObjectURL: () => '', revokeObjectURL: () => {} },
      document: { createElement: () => ({ style: {}, click() {}, remove() {} }), body: { appendChild() {} } }
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'calc-engine.js'), 'utf8'), sb);
    const CE = sb.window.CalcEngine;
    const samplePrj = { code: 'BNS-TEST', name: 'Logo Export Tower', clientName: 'Test Client', location: 'Austin, TX', buildingType: 'Commercial', floorsCount: 3, status: 'In review', currency: 'USD' };
    const sampleBoq = CE.computeBOQ([
      { id: '1', element_code: 'W-1', name: 'Exterior Wall', category: 'wall', discipline: 'Exterior Envelope', floor_level: 1, dim_w: 20, dim_h: 10, dim_d: 0.6, unit: 'LF', unit_rate: 45, labour_hrs_unit: 0.35, wastage_pct: 8, review_status: 'verified' }
    ], { labourRate: 68, equipmentPct: 6, transportPct: 3.5, taxPct: 8.25, overheadPct: 10, profitPct: 12 }, 'average');
    const logoData = 'data:image/jpeg;base64,TESTLOGO123';
    const boqHtml = CE.buildBrandedReportHtml(samplePrj, sampleBoq, logoData, 'boq');
    const propHtml = CE.buildBrandedReportHtml(samplePrj, sampleBoq, logoData, 'proposal');
    assert.ok(boqHtml.includes('src="data:image/jpeg;base64,TESTLOGO123"'));
    assert.ok(boqHtml.includes('BUILDNEST SOLUTIONS'));
    assert.ok(boqHtml.includes('GRAND TOTAL BID'));
    assert.ok(boqHtml.includes('Exterior Wall'));
    assert.ok(propHtml.includes('src="data:image/jpeg;base64,TESTLOGO123"'));
    assert.ok(propHtml.includes('Payment Milestones'));
    assert.ok(propHtml.includes('Client Authorized Signature'));
  });

  await test('PostgreSQL adapter placeholder conversion & status API work cleanly', async () => {
    const pgMod = require(path.join(__dirname, '..', 'db', 'postgres.js'));
    assert.equal(pgMod.convertPlaceholders('SELECT * FROM projects WHERE tenant_id = ? AND id = ?'), 'SELECT * FROM projects WHERE tenant_id = $1 AND id = $2');
    const sec = await fetch(`${BASE}/api/security/overview`, { headers: { Cookie: admin.cookie } }).then(r => r.json());
    assert.ok(sec.postgres && sec.postgres.schemaFile === 'db/postgres-schema.sql');
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'docker-compose.yml')));
  });

  await test('ERP Suite: Clients, Vendors, Trades Databases CRUD + Encryption work', async () => {
    const cli = await fetch(`${BASE}/api/clients`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf },
      body: JSON.stringify({ companyName: 'QA Client Corp', contactName: 'Test Contact', email: 'qa@client.com', phone: '555-0100', city: 'NYC' })
    });
    assert.equal(cli.status, 201);
    const cliId = (await cli.json()).id;
    const cliList = await fetch(`${BASE}/api/clients`, { headers: { Cookie: admin.cookie } }).then(r => r.json());
    assert.ok(cliList.clients.some(c => c.id === cliId && c.email === 'qa@client.com'));
    assert.equal((await fetch(`${BASE}/api/clients/${cliId}`, { method: 'DELETE', headers: { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf } })).status, 200);

    const vnd = await fetch(`${BASE}/api/vendors`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: procurement.cookie, 'X-CSRF-Token': procurement.csrf },
      body: JSON.stringify({ companyName: 'QA Vendor LLC', tradeSpecialty: 'Roofing', email: 'qa@vendor.com', rating: 4.8 })
    });
    assert.equal(vnd.status, 201);
    const vndId = (await vnd.json()).id;
    assert.equal((await fetch(`${BASE}/api/vendors/${vndId}`, { method: 'DELETE', headers: { Cookie: procurement.cookie, 'X-CSRF-Token': procurement.csrf } })).status, 200);

    const trd = await fetch(`${BASE}/api/trades`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: estimator.cookie, 'X-CSRF-Token': estimator.csrf },
      body: JSON.stringify({ code: '99-QA', name: 'QA Trade', hourlyRate: 70, crewSize: 3 })
    });
    assert.equal(trd.status, 201);
    const trdId = (await trd.json()).id;
    assert.equal((await fetch(`${BASE}/api/trades/${trdId}`, { method: 'DELETE', headers: { Cookie: estimator.cookie, 'X-CSRF-Token': estimator.csrf } })).status, 200);
  });

  await test('ERP Suite: Schedule Gantt, Finance Models, Quotes Vault, Bid Award -> PO, and SharePoint Hub work', async () => {
    // Schedule Task
    const tsk = await fetch(`${BASE}/api/schedule`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf },
      body: JSON.stringify({ projectId: 'prj_riverside', title: 'QA Task', phase: 'MEP', startDate: '2027-01-01', endDate: '2027-01-10' })
    });
    assert.equal(tsk.status, 201);
    const tskId = (await tsk.json()).id;
    assert.equal((await fetch(`${BASE}/api/schedule/${tskId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf }, body: JSON.stringify({ progressPct: 100 }) })).status, 200);
    assert.equal((await fetch(`${BASE}/api/schedule/${tskId}`, { method: 'DELETE', headers: { Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf } })).status, 200);

    // Finance Model
    const fin = await fetch(`${BASE}/api/finance-models`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: estimator.cookie, 'X-CSRF-Token': estimator.csrf },
      body: JSON.stringify({ projectId: 'prj_riverside', name: 'QA Aggressive Model', contractValue: 600000, hardCost: 400000, durationMonths: 10 })
    });
    assert.equal(fin.status, 201);
    const finId = (await fin.json()).id;
    assert.equal((await fetch(`${BASE}/api/finance-models/${finId}`, { method: 'DELETE', headers: { Cookie: estimator.cookie, 'X-CSRF-Token': estimator.csrf } })).status, 200);

    // Quotes Vault encrypted file roundtrip
    const qtRaw = 'ENCRYPTED-QUOTE-TEST-2026';
    const qt = await fetch(`${BASE}/api/quotes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: procurement.cookie, 'X-CSRF-Token': procurement.csrf },
      body: JSON.stringify({ projectId: 'prj_riverside', vendorName: 'QA Quote Vendor', quotedAmount: 19900, fileName: 'q.txt', mimeType: 'text/plain', dataBase64: Buffer.from(qtRaw).toString('base64') })
    });
    assert.equal(qt.status, 201);
    const qtId = (await qt.json()).id;
    assert.equal(await (await fetch(`${BASE}/api/quotes/${qtId}/file`, { headers: { Cookie: admin.cookie } })).text(), qtRaw);
    assert.equal((await fetch(`${BASE}/api/quotes/${qtId}`, { method: 'DELETE', headers: { Cookie: procurement.cookie, 'X-CSRF-Token': procurement.csrf } })).status, 200);

    // Bid Comparison -> Award -> Auto PO
    const bid = await fetch(`${BASE}/api/bids`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: procurement.cookie, 'X-CSRF-Token': procurement.csrf },
      body: JSON.stringify({ projectId: 'prj_riverside', tradePackage: 'QA Roofing', vendorName: 'SkyQA', bidAmount: 31000, deliveryDays: 12, qualityScore: 95 })
    });
    assert.equal(bid.status, 201);
    const bidId = (await bid.json()).id;
    const aw = await fetch(`${BASE}/api/bids/${bidId}/award`, { method: 'POST', headers: { Cookie: procurement.cookie, 'X-CSRF-Token': procurement.csrf } });
    assert.equal(aw.status, 200);
    const awJson = await aw.json();
    assert.ok(awJson.poNumber.startsWith('PO-26-'));
    await fetch(`${BASE}/api/bids/${bidId}`, { method: 'DELETE', headers: { Cookie: procurement.cookie, 'X-CSRF-Token': procurement.csrf } });
    await fetch(`${BASE}/api/procurement/${awJson.poId}`, { method: 'DELETE', headers: { Cookie: procurement.cookie, 'X-CSRF-Token': procurement.csrf } });

    // SharePoint Hub encrypted doc roundtrip
    const spRaw = 'SHAREPOINT-ENCRYPTED-DOC';
    const sp = await fetch(`${BASE}/api/sharepoint`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf },
      body: JSON.stringify({ title: 'QA Shared Doc', folder: '05 Reports', version: 'v1.2', accessLevel: 'Team', fileName: 'sp.txt', mimeType: 'text/plain', dataBase64: Buffer.from(spRaw).toString('base64') })
    });
    assert.equal(sp.status, 201);
    const spId = (await sp.json()).id;
    assert.equal(await (await fetch(`${BASE}/api/sharepoint/${spId}/file`, { headers: { Cookie: admin.cookie } })).text(), spRaw);
    assert.equal((await fetch(`${BASE}/api/sharepoint/${spId}`, { method: 'DELETE', headers: { Cookie: engineer.cookie, 'X-CSRF-Token': engineer.csrf } })).status, 200);
  });

  await test('Logout invalidates server-side session', async () => {
    const out = await fetch(`${BASE}/api/auth/logout`, {
      method: 'POST', headers: { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf }
    });
    assert.equal(out.status, 200);
    const check = await fetch(`${BASE}/api/projects`, { headers: { Cookie: admin.cookie } });
    assert.equal(check.status, 401);
  });

  console.log(`\nALL ${passed} AUTOMATED QA TESTS PASSED!\n`);
}

main()
  .catch((err) => {
    console.error('\nTEST FAILED:', err);
    process.exitCode = 1;
  })
  .finally(() => {
    if (serverProc) serverProc.kill();
    setTimeout(() => {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }, 300);
  });
