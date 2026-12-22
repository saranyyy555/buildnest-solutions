'use strict';

const { getDb, logAudit } = require('./database');
const { encryptText, hashPassword } = require('./crypto');

/**
 * Generates realistic multi-story 3D architectural + structural + MEP elements
 * for a given building footprint so the WebGL 3D Studio, 2D Takeoff Workspace,
 * and BOQ engine all run off a single source-linked SQL dataset.
 */
function buildTowerElements({ tenantId, projectId, sheetIds, userId, width = 44, depth = 30, floors = 3, floorH = 11 }) {
  const els = [];
  const hw = width / 2;
  const hd = depth / 2;
  let seq = 1;

  const push = (o) => {
    els.push({
      id: `${projectId}_el_${String(seq++).padStart(3, '0')}`,
      tenant_id: tenantId,
      project_id: projectId,
      sheet_id: sheetIds[o.sheetKey] || sheetIds.A101,
      element_code: o.code,
      category: o.category,
      discipline: o.discipline,
      name: o.name,
      floor_level: o.floor,
      pos_x: o.x,
      pos_y: o.y,
      pos_z: o.z,
      dim_w: o.w,
      dim_h: o.h,
      dim_d: o.d,
      color_hex: o.color,
      material_spec: o.spec,
      unit: o.unit,
      unit_rate: o.rate,
      labour_hrs_unit: o.labour,
      wastage_pct: o.wastage,
      confidence_pct: o.conf,
      review_status: o.status,
      metadata_json: JSON.stringify(o.meta || {}),
      updated_by: userId
    });
  };

  // Foundation slab
  push({
    sheetKey: 'S101', code: 'FND-01', category: 'slab', discipline: 'Structural Framing',
    name: 'Reinforced Concrete Mat Foundation', floor: 1,
    x: 0, y: -0.75, z: 0, w: width + 2, h: 1.5, d: depth + 2,
    color: '#4b5e7a', spec: '5000 PSI Post-Tensioned Concrete Slab + #5 Rebar @ 12" O.C.',
    unit: 'CF', rate: 11.5, labour: 0.04, wastage: 7, conf: 98.4, status: 'verified',
    meta: { roomLabel: 'Foundation' }
  });

  for (let f = 1; f <= floors; f++) {
    const baseY = (f - 1) * floorH;
    const archSheet = f === 1 ? 'A101' : 'A102';
    const wallH = floorH - 0.8;

    // Floor Slab
    if (f > 1) {
      push({
        sheetKey: 'S101', code: `SLB-L${f}`, category: 'slab', discipline: 'Structural Framing',
        name: `Level ${f} Suspended Concrete Slab`, floor: f,
        x: 0, y: baseY - 0.4, z: 0, w: width, h: 0.8, d: depth,
        color: '#64748b', spec: '4000 PSI Concrete Composite Deck (8" thick)',
        unit: 'CF', rate: 12.2, labour: 0.045, wastage: 6, conf: 97.5, status: 'verified'
      });
    }

    // Architectural Flooring Finish
    push({
      sheetKey: archSheet, code: `FLR-L${f}`, category: 'finish', discipline: 'Architectural Finishes',
      name: `Level ${f} Porcelain Tile & Acoustic Flooring`, floor: f,
      x: 0, y: baseY + 0.08, z: 0, w: width - 1.4, h: 0.16, d: depth - 1.4,
      color: f === 1 ? '#1f4e5f' : '#244b6e', spec: '24x24 Commercial Porcelain Tile + Thinset',
      unit: 'SF', rate: 6.4, labour: 0.08, wastage: 10, conf: 96.2, status: f === 1 ? 'verified' : 'ai_detected'
    });

    // Structural Columns (4 x 3 grid)
    const xs = [-hw + 1, -hw / 3, hw / 3, hw - 1];
    const zs = [-hd + 1, 0, hd - 1];
    let cIdx = 1;
    for (const cx of xs) {
      for (const cz of zs) {
        if (Math.abs(cx) < hw - 2 && Math.abs(cz) < hd - 2 && f > 2) continue;
        push({
          sheetKey: 'S101', code: `COL-L${f}-${cIdx++}`, category: 'column', discipline: 'Structural Framing',
          name: `L${f} Steel HSS Column 12x12`, floor: f,
          x: cx, y: baseY + wallH / 2, z: cz, w: 1.2, h: wallH, d: 1.2,
          color: '#38bdf8', spec: 'ASTM A500 Gr. C Structural Steel Column',
          unit: 'EA', rate: 720, labour: 2.8, wastage: 2, conf: 97.9, status: 'verified'
        });
      }
    }

    // Perimeter Structural Steel Beams
    push({
      sheetKey: 'S101', code: `BM-L${f}-N`, category: 'beam', discipline: 'Structural Framing',
      name: `L${f} North Girder W18x40`, floor: f,
      x: 0, y: baseY + wallH + 0.25, z: -hd + 0.8, w: width - 1, h: 0.9, d: 0.9,
      color: '#0ea5e9', spec: 'W18x40 Wide Flange Structural Beam',
      unit: 'LF', rate: 58, labour: 0.22, wastage: 3, conf: 96.8, status: 'verified'
    });
    push({
      sheetKey: 'S101', code: `BM-L${f}-S`, category: 'beam', discipline: 'Structural Framing',
      name: `L${f} South Girder W18x40`, floor: f,
      x: 0, y: baseY + wallH + 0.25, z: hd - 0.8, w: width - 1, h: 0.9, d: 0.9,
      color: '#0ea5e9', spec: 'W18x40 Wide Flange Structural Beam',
      unit: 'LF', rate: 58, labour: 0.22, wastage: 3, conf: 96.8, status: 'verified'
    });
    push({
      sheetKey: 'S101', code: `BM-L${f}-M`, category: 'beam', discipline: 'Structural Framing',
      name: `L${f} Center Span Beam W16x36`, floor: f,
      x: 0, y: baseY + wallH + 0.25, z: 0, w: width - 2, h: 0.85, d: 0.8,
      color: '#0ea5e9', spec: 'W16x36 Wide Flange Structural Beam',
      unit: 'LF', rate: 52, labour: 0.2, wastage: 3, conf: 95.1, status: 'ai_detected'
    });

    // Exterior Envelope Walls
    push({
      sheetKey: archSheet, code: `EW-L${f}-N`, category: 'wall', discipline: 'Exterior Envelope',
      name: `L${f} North Exterior Stud & Cladding Wall`, floor: f,
      x: 0, y: baseY + wallH / 2, z: -hd + 0.35, w: width, h: wallH, d: 0.7,
      color: '#334e7a', spec: '6" Metal Stud @ 16" O.C., R-21 Batt, OSB Sheathing, Fiber Cement',
      unit: 'LF', rate: 46, labour: 0.38, wastage: 8, conf: 96.4, status: 'verified',
      meta: { planRect: { x: 0, y: 0, w: width, h: 0.8 } }
    });
    push({
      sheetKey: archSheet, code: `EW-L${f}-W`, category: 'wall', discipline: 'Exterior Envelope',
      name: `L${f} West Exterior Stud & Cladding Wall`, floor: f,
      x: -hw + 0.35, y: baseY + wallH / 2, z: 0, w: 0.7, h: wallH, d: depth,
      color: '#334e7a', spec: '6" Metal Stud @ 16" O.C., R-21 Batt, OSB Sheathing, Vapor Barrier',
      unit: 'LF', rate: 46, labour: 0.38, wastage: 8, conf: 95.8, status: 'verified'
    });
    push({
      sheetKey: archSheet, code: `EW-L${f}-E`, category: 'wall', discipline: 'Exterior Envelope',
      name: `L${f} East Exterior Curtain-Wall Backer`, floor: f,
      x: hw - 0.35, y: baseY + wallH / 2, z: 0, w: 0.7, h: wallH, d: depth,
      color: '#2d4772', spec: 'Thermal Insulated Rainscreen Envelope Assembly',
      unit: 'LF', rate: 52, labour: 0.42, wastage: 8, conf: 94.3, status: 'ai_detected'
    });
    // South wall split left & right for grand entrance / glass
    push({
      sheetKey: archSheet, code: `EW-L${f}-SL`, category: 'wall', discipline: 'Exterior Envelope',
      name: `L${f} South-West Exterior Wall`, floor: f,
      x: -hw + 7, y: baseY + wallH / 2, z: hd - 0.35, w: 14, h: wallH, d: 0.7,
      color: '#334e7a', spec: '6" Exterior Wall w/ Architectural Aluminum Panel',
      unit: 'LF', rate: 48, labour: 0.38, wastage: 8, conf: 96.0, status: 'verified'
    });
    push({
      sheetKey: archSheet, code: `EW-L${f}-SR`, category: 'wall', discipline: 'Exterior Envelope',
      name: `L${f} South-East Exterior Wall`, floor: f,
      x: hw - 7, y: baseY + wallH / 2, z: hd - 0.35, w: 14, h: wallH, d: 0.7,
      color: '#334e7a', spec: '6" Exterior Wall w/ Architectural Aluminum Panel',
      unit: 'LF', rate: 48, labour: 0.38, wastage: 8, conf: 96.0, status: 'verified'
    });

    // Glazed Windows & Curtain Wall Panels
    push({
      sheetKey: archSheet, code: `WIN-L${f}-S`, category: 'window', discipline: 'Doors & Windows',
      name: `L${f} South Low-E Curtain Glazing`, floor: f,
      x: 0, y: baseY + wallH * 0.54, z: hd - 0.25, w: width - 29, h: wallH * 0.68, d: 0.3,
      color: '#38f2ff', spec: 'Double-Glazed Low-E Argon Insulated Curtain Wall',
      unit: 'EA', rate: 2450, labour: 6.5, wastage: 2, conf: 97.1, status: 'verified',
      meta: { transparent: true, opacity: 0.42 }
    });
    for (const wx of [-12, 0, 12]) {
      push({
        sheetKey: archSheet, code: `WIN-L${f}-N${wx}`, category: 'window', discipline: 'Doors & Windows',
        name: `L${f} North Ribbon Window (${wx >= 0 ? '+' : ''}${wx}ft)`, floor: f,
        x: wx, y: baseY + 5.6, z: -hd + 0.12, w: 7.5, h: 4.6, d: 0.35,
        color: '#29c5f6', spec: 'Thermally Broken Aluminum Fixed Window 90x55"',
        unit: 'EA', rate: 890, labour: 2.2, wastage: 2, conf: 94.8, status: f === 1 ? 'verified' : 'ai_detected',
        meta: { transparent: true, opacity: 0.48 }
      });
    }

    // Entry / Interior Doors
    push({
      sheetKey: archSheet, code: `DR-L${f}-01`, category: 'door', discipline: 'Doors & Windows',
      name: f === 1 ? 'Main Double Glass Entry Door' : `L${f} Lobby Corridor Double Door`, floor: f,
      x: 0, y: baseY + 3.6, z: hd - 0.15, w: 6.0, h: 7.2, d: 0.4,
      color: '#f59e0b', spec: 'Commercial Anodized Frame 72x86" Pair + Closer',
      unit: 'EA', rate: 1680, labour: 4.0, wastage: 0, conf: 98.2, status: 'verified'
    });

    // Interior Partitions (creates clear rooms: Bedroom/Suite, Kitchen/Breakroom, Living/Open Office)
    push({
      sheetKey: archSheet, code: `IW-L${f}-01`, category: 'wall', discipline: 'Interior Walls',
      name: `L${f} Corridor Acoustic Partition Wall`, floor: f,
      x: 0, y: baseY + wallH / 2, z: -1.5, w: width - 3, h: wallH, d: 0.45,
      color: '#52739e', spec: '3-5/8" Metal Stud, 5/8" GWB Type X Both Sides, STC-52',
      unit: 'LF', rate: 28.5, labour: 0.25, wastage: 8, conf: 95.3, status: 'verified'
    });
    push({
      sheetKey: archSheet, code: `IW-L${f}-02`, category: 'wall', discipline: 'Interior Walls',
      name: `L${f} Suite / Conference Divider Wall`, floor: f,
      x: -2, y: baseY + wallH / 2, z: -hd / 2 - 0.5, w: 0.45, h: wallH, d: depth / 2 - 2.2,
      color: '#52739e', spec: '3-5/8" Stud Wall w/ R-11 Acoustic Batt Insulation',
      unit: 'LF', rate: 26.0, labour: 0.23, wastage: 8, conf: 93.7, status: 'ai_detected'
    });
    push({
      sheetKey: archSheet, code: `DR-L${f}-02`, category: 'door', discipline: 'Doors & Windows',
      name: `L${f} Fire-Rated Suite Door 36x84`, floor: f,
      x: -10, y: baseY + 3.5, z: -1.5, w: 3.2, h: 7.0, d: 0.6,
      color: '#fbbf24', spec: '60-Min Fire Rated Solid Core Wood Door + Hardware',
      unit: 'EA', rate: 640, labour: 2.1, wastage: 0, conf: 96.5, status: 'ai_detected'
    });
    push({
      sheetKey: archSheet, code: `DR-L${f}-03`, category: 'door', discipline: 'Doors & Windows',
      name: `L${f} Mechanical / Utility Door`, floor: f,
      x: 10, y: baseY + 3.5, z: -1.5, w: 3.2, h: 7.0, d: 0.6,
      color: '#fbbf24', spec: 'Hollow Metal Commercial Door + Panic Bar',
      unit: 'EA', rate: 590, labour: 2.0, wastage: 0, conf: 91.2, status: 'flagged'
    });

    // MEP — Plumbing Risers & Horizontal Branches
    push({
      sheetKey: 'M101', code: `PLM-L${f}-CW`, category: 'plumbing', discipline: 'Plumbing',
      name: `L${f} Cold Water Copper Main 2"`, floor: f,
      x: 4, y: baseY + wallH - 1.4, z: -8, w: width - 12, h: 0.45, d: 0.45,
      color: '#06b6d4', spec: 'Type L Copper Pipe 2" w/ Fiberglass Insulation',
      unit: 'LF', rate: 24.5, labour: 0.19, wastage: 5, conf: 92.6, status: 'ai_detected'
    });
    push({
      sheetKey: 'M101', code: `PLM-L${f}-HW`, category: 'plumbing', discipline: 'Plumbing',
      name: `L${f} Hot Water Return Loop 1.5"`, floor: f,
      x: 4, y: baseY + wallH - 1.9, z: -7.2, w: width - 14, h: 0.38, d: 0.38,
      color: '#f43f5e', spec: 'Type L Copper Pipe 1.5" Hot Water Supply',
      unit: 'LF', rate: 21.0, labour: 0.18, wastage: 5, conf: 90.4, status: 'ai_detected'
    });

    // MEP — HVAC Main Supply Duct
    push({
      sheetKey: 'M101', code: `HVAC-L${f}-01`, category: 'hvac', discipline: 'HVAC',
      name: `L${f} Galvanized Main Supply Trunk 24x12"`, floor: f,
      x: 0, y: baseY + wallH - 1.1, z: 3.5, w: width - 8, h: 1.0, d: 2.2,
      color: '#22c55e', spec: '22 Ga Galvanized Sheet Metal Rectangular Duct + Dampers',
      unit: 'LF', rate: 42.0, labour: 0.35, wastage: 6, conf: 94.1, status: 'verified'
    });
    push({
      sheetKey: 'M101', code: `HVAC-L${f}-02`, category: 'hvac', discipline: 'HVAC',
      name: `L${f} Return Branch Plenum`, floor: f,
      x: -11, y: baseY + wallH - 1.1, z: -4.5, w: 1.8, h: 0.9, d: 15,
      color: '#16a34a', spec: 'Insulated Return Air Duct Branch w/ Diffusers',
      unit: 'LF', rate: 34.0, labour: 0.28, wastage: 6, conf: 89.7, status: 'flagged'
    });

    // MEP — Electrical Conduit & Panel
    push({
      sheetKey: 'E101', code: `ELC-L${f}-01`, category: 'electrical', discipline: 'Electrical',
      name: `L${f} 200A Sub-Panel & EMT Feeder Bus`, floor: f,
      x: -hw + 2.5, y: baseY + 5.2, z: -hd + 3.2, w: 2.2, h: 3.6, d: 1.0,
      color: '#facc15', spec: '200A 3-Phase 42-Circuit Panelboard',
      unit: 'EA', rate: 1950, labour: 6.0, wastage: 0, conf: 96.9, status: 'verified'
    });
    push({
      sheetKey: 'E101', code: `ELC-L${f}-02`, category: 'electrical', discipline: 'Electrical',
      name: `L${f} Overhead Lighting Conduit Tray`, floor: f,
      x: 0, y: baseY + wallH - 0.65, z: -3.2, w: width - 6, h: 0.32, d: 0.65,
      color: '#eab308', spec: '1" EMT Conduit + #10 THHN Copper Conductors',
      unit: 'LF', rate: 14.5, labour: 0.14, wastage: 7, conf: 93.2, status: 'ai_detected'
    });
  }

  // Vertical Plumbing Stack & Core
  const totalH = floors * floorH;
  push({
    sheetKey: 'M101', code: 'PLM-RISER', category: 'plumbing', discipline: 'Plumbing',
    name: 'Central Sanitary & Domestic Water Riser Stack', floor: 1,
    x: hw - 5.5, y: totalH / 2, z: -hd + 4, w: 0.9, h: totalH, d: 0.9,
    color: '#06b6d4', spec: '4" Cast Iron No-Hub Sanitary Stack + 2.5" Copper Riser',
    unit: 'LF', rate: 62.0, labour: 0.48, wastage: 4, conf: 95.8, status: 'verified'
  });

  // Roof Deck + Parapet + Mechanical RTU
  const roofY = totalH;
  push({
    sheetKey: 'S101', code: 'ROOF-SLB', category: 'roof', discipline: 'Exterior Envelope',
    name: 'TPO Membrane Insulated Roof Assembly', floor: floors + 1,
    x: 0, y: roofY + 0.35, z: 0, w: width + 1.2, h: 0.9, d: depth + 1.2,
    color: '#1e3a5f', spec: '60-mil TPO Membrane + R-30 Polyiso + Steel Roof Deck',
    unit: 'SF', rate: 9.8, labour: 0.09, wastage: 10, conf: 97.4, status: 'verified'
  });
  push({
    sheetKey: 'M101', code: 'HVAC-RTU', category: 'hvac', discipline: 'HVAC',
    name: 'Rooftop Packaged HVAC Unit (15 Ton)', floor: floors + 1,
    x: -6, y: roofY + 2.5, z: -2, w: 9.5, h: 3.6, d: 5.5,
    color: '#10b981', spec: '15-Ton High-Efficiency Variable Speed RTU w/ Curb',
    unit: 'EA', rate: 18400, labour: 18.0, wastage: 0, conf: 98.0, status: 'verified'
  });
  push({
    sheetKey: 'A102', code: 'PARAPET-N', category: 'roof', discipline: 'Exterior Envelope',
    name: 'Architectural Roof Parapet Cap (North)', floor: floors + 1,
    x: 0, y: roofY + 1.6, z: -hd - 0.1, w: width + 1.2, h: 1.8, d: 0.7,
    color: '#2c4c7c', spec: 'Pre-finished Aluminum Coping Cap + Flashing',
    unit: 'LF', rate: 32.0, labour: 0.25, wastage: 5, conf: 95.2, status: 'verified'
  });
  push({
    sheetKey: 'A102', code: 'PARAPET-S', category: 'roof', discipline: 'Exterior Envelope',
    name: 'Architectural Roof Parapet Cap (South)', floor: floors + 1,
    x: 0, y: roofY + 1.6, z: hd + 0.1, w: width + 1.2, h: 1.8, d: 0.7,
    color: '#2c4c7c', spec: 'Pre-finished Aluminum Coping Cap + Flashing',
    unit: 'LF', rate: 32.0, labour: 0.25, wastage: 5, conf: 95.2, status: 'verified'
  });

  return els;
}

function seedDatabase() {
  const db = getDb();
  const existing = db.prepare('SELECT COUNT(*) AS c FROM tenants').get().c;
  if (existing > 0) return false;

  const tenantId = 'ten_buildnest_hq';
  db.prepare(`
    INSERT INTO tenants (id, name, slug, plan)
    VALUES (?, ?, ?, ?)
  `).run(tenantId, 'Buildnest Solutions Enterprise', 'buildnest-solutions', 'enterprise');

  // Seed 4 multi-user accounts across RBAC roles
  const users = [
    { id: 'usr_admin', name: 'Aarav Sharma', email: 'admin@buildnest.io', role: 'ADMIN', title: 'Principal Director & Admin', color: '#29c5f6' },
    { id: 'usr_est', name: 'Maya Patel', email: 'estimator@buildnest.io', role: 'ESTIMATOR', title: 'Lead Quantity Estimator', color: '#38bdf8' },
    { id: 'usr_eng', name: 'Vikram Nair', email: 'engineer@buildnest.io', role: 'ENGINEER', title: 'Senior Structural Engineer', color: '#10b981' },
    { id: 'usr_proc', name: 'Dana Mills', email: 'procurement@buildnest.io', role: 'PROCUREMENT', title: 'Procurement & Vendor Manager', color: '#f59e0b' }
  ];

  const insertUser = db.prepare(`
    INSERT INTO users (id, tenant_id, full_name, email, password_hash, role, title, avatar_color)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const demoPasswordHash = hashPassword('Buildnest@2026');
  for (const u of users) {
    insertUser.run(u.id, tenantId, u.name, u.email, demoPasswordHash, u.role, u.title, u.color);
  }

  // Seed 3 realistic construction projects (encrypted sensitive fields!)
  const projects = [
    {
      id: 'prj_riverside',
      code: 'BNS-2026-001',
      name: 'Riverside Tower – L3 Commercial Slab',
      client: 'Delmar Builders Group',
      contact: 'r.chen@delmarbuilders.com | +1 (512) 555-0194',
      location: 'Austin, TX',
      type: 'Commercial Mid-Rise',
      units: 'imperial',
      currency: 'USD',
      floors: 3,
      width: 44, depth: 30, floorH: 11,
      trades: ['Concrete', 'Structural Steel', 'Framing', 'Glazing', 'Plumbing', 'HVAC', 'Electrical', 'Finishes'],
      status: 'In review',
      confidence: 95.4,
      dueDate: '2026-12-28',
      notes: 'Confidential commercial bid package. Requires PE sign-off on L3 slab cantilever and RTU curb loads. Target LEED Gold.',
      costParams: { labourRate: 68, equipmentPct: 6, transportPct: 3.5, taxPct: 8.25, overheadPct: 10, profitPct: 12, scenario: 'average' }
    },
    {
      id: 'prj_harbor',
      code: 'BNS-2026-002',
      name: 'Harbor Logistics Hub',
      client: 'Northgate Mesh Corp',
      contact: 'ops@northgatemesh.io | +1 (206) 555-0148',
      location: 'Seattle, WA',
      type: 'Industrial Warehouse',
      units: 'imperial',
      currency: 'USD',
      floors: 2,
      width: 56, depth: 36, floorH: 14,
      trades: ['Concrete', 'Structural Steel', 'Envelope', 'HVAC', 'Electrical'],
      status: 'AI drafted',
      confidence: 91.8,
      dueDate: '2027-01-12',
      notes: 'Pre-engineered steel bay layout with reinforced slab-on-grade for 5-ton forklift loading. Phase 1 procurement ready.',
      costParams: { labourRate: 74, equipmentPct: 9, transportPct: 4, taxPct: 10.1, overheadPct: 9, profitPct: 11, scenario: 'average' }
    },
    {
      id: 'prj_maple',
      code: 'BNS-2026-003',
      name: 'Maple Grove Smart Residence',
      client: 'Maple Grove Estates LLC',
      contact: 'accounts@maplegrove.co | +1 (303) 555-0182',
      location: 'Denver, CO',
      type: 'Residential Multi-Unit',
      units: 'imperial',
      currency: 'USD',
      floors: 2,
      width: 34, depth: 24, floorH: 10,
      trades: ['Framing', 'Doors & Windows', 'Finishes', 'Plumbing', 'Electrical', 'HVAC'],
      status: 'Won',
      confidence: 97.2,
      dueDate: '2026-12-20',
      notes: 'Approved construction contract. Locked material pricing with Westside Lumber & Apex MEP Supply.',
      costParams: { labourRate: 62, equipmentPct: 5, transportPct: 3, taxPct: 7.75, overheadPct: 10, profitPct: 14, scenario: 'average' }
    }
  ];

  const insertProject = db.prepare(`
    INSERT INTO projects (
      id, tenant_id, code, name, client_name_enc, client_contact_enc, location,
      building_type, units, currency, floors_count, trades_json, status,
      confidence_pct, due_date, scope_notes_enc, cost_params_json, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertMember = db.prepare(`
    INSERT INTO project_members (project_id, user_id, permission) VALUES (?, ?, ?)
  `);

  const insertSheet = db.prepare(`
    INSERT INTO drawing_sheets (
      id, tenant_id, project_id, sheet_number, title, discipline, floor_level, revision,
      file_name, mime_type, scale_label, scale_factor, uploaded_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertEl = db.prepare(`
    INSERT INTO building_elements (
      id, tenant_id, project_id, sheet_id, element_code, category, discipline, name,
      floor_level, pos_x, pos_y, pos_z, dim_w, dim_h, dim_d, color_hex,
      material_spec, unit, unit_rate, labour_hrs_unit, wastage_pct,
      confidence_pct, review_status, metadata_json, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const p of projects) {
    insertProject.run(
      p.id, tenantId, p.code, p.name,
      encryptText(p.client),
      encryptText(p.contact),
      p.location, p.type, p.units, p.currency, p.floors,
      JSON.stringify(p.trades), p.status, p.confidence, p.dueDate,
      encryptText(p.notes), JSON.stringify(p.costParams), 'usr_admin'
    );

    insertMember.run(p.id, 'usr_admin', 'admin');
    insertMember.run(p.id, 'usr_est', 'edit');
    insertMember.run(p.id, 'usr_eng', 'approve');
    insertMember.run(p.id, 'usr_proc', 'view');

    const sheetDefs = [
      { key: 'A101', num: 'A-101', title: 'Ground Floor Plan & Room Schedule', disc: 'Architectural', floor: 1, rev: 'Rev C' },
      { key: 'A102', num: 'A-102', title: 'Upper Floor Plans & Elevations', disc: 'Architectural', floor: 2, rev: 'Rev B' },
      { key: 'S101', num: 'S-101', title: 'Structural Framing, Columns & Slab Plan', disc: 'Structural', floor: 1, rev: 'Rev C' },
      { key: 'M101', num: 'M-101', title: 'HVAC Ducting & Plumbing Risers', disc: 'Mechanical', floor: 1, rev: 'Rev B' },
      { key: 'E101', num: 'E-101', title: 'Electrical Lighting, Panels & Conduit', disc: 'Electrical', floor: 1, rev: 'Rev A' }
    ];
    const sheetIds = {};
    for (const s of sheetDefs) {
      const sid = `${p.id}_sht_${s.key}`;
      sheetIds[s.key] = sid;
      insertSheet.run(
        sid, tenantId, p.id, s.num, s.title, s.disc, s.floor, s.rev,
        `${p.code}_${s.num}_${s.rev.replace(' ', '')}.pdf`, 'application/pdf',
        '1/4" = 1\'-0"', 1.0, 'usr_eng'
      );
    }

    const elements = buildTowerElements({
      tenantId, projectId: p.id, sheetIds, userId: 'usr_est',
      width: p.width, depth: p.depth, floors: p.floors, floorH: p.floorH
    });
    for (const el of elements) {
      insertEl.run(
        el.id, el.tenant_id, el.project_id, el.sheet_id, el.element_code,
        el.category, el.discipline, el.name, el.floor_level,
        el.pos_x, el.pos_y, el.pos_z, el.dim_w, el.dim_h, el.dim_d,
        el.color_hex, el.material_spec, el.unit, el.unit_rate,
        el.labour_hrs_unit, el.wastage_pct, el.confidence_pct,
        el.review_status, el.metadata_json, el.updated_by
      );
    }
  }

  // Seed Construction Assemblies (Section 6 of PDF: stud wall -> purchasable materials)
  const insertAssembly = db.prepare(`
    INSERT INTO construction_assemblies (id, tenant_id, name, category, base_unit, description, items_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const assemblies = [
    {
      id: 'asm_stud_ext',
      name: '6" Exterior Metal Stud Wall Assembly',
      category: 'Exterior Envelope',
      base_unit: 'LF',
      description: 'Converts measured linear wall feet (10 ft height) into studs, plates, drywall, sheathing, insulation, fasteners & sealants.',
      items: [
        { name: '6" 18ga Steel Studs @ 16" O.C. (10ft)', factor: 0.78, unit: 'EA', rate: 14.5, wastage: 8, sku: 'STL-618-10' },
        { name: 'Top & Bottom Galvanized Track', factor: 2.0, unit: 'LF', rate: 2.8, wastage: 5, sku: 'TRK-618-LF' },
        { name: '5/8" GWB Type X Drywall (Interior)', factor: 10.0, unit: 'SF', rate: 0.68, wastage: 10, sku: 'GWB-58X' },
        { name: '7/16" Exterior OSB Sheathing', factor: 10.0, unit: 'SF', rate: 0.85, wastage: 8, sku: 'OSB-716' },
        { name: 'R-21 Fiberglass Batt Insulation', factor: 10.0, unit: 'SF', rate: 1.15, wastage: 5, sku: 'INS-R21' },
        { name: '1" XPS Continuous Foam Board', factor: 10.0, unit: 'SF', rate: 1.35, wastage: 7, sku: 'XPS-1IN' },
        { name: 'Self-Tapping Screws, Clips & Sealant Kit', factor: 0.45, unit: 'SET', rate: 6.2, wastage: 5, sku: 'FST-KIT-A' }
      ]
    },
    {
      id: 'asm_slab_4000',
      name: '8" Reinforced Concrete Slab Assembly',
      category: 'Structural Framing',
      base_unit: 'CF',
      description: 'Converts concrete volume into ready-mix yards, rebar tonnage, vapor barrier, formwork & finishing.',
      items: [
        { name: '4000 PSI Ready-Mix Concrete', factor: 0.037, unit: 'CY', rate: 168.0, wastage: 7, sku: 'CON-4000-CY' },
        { name: '#5 Grade 60 Epoxy Rebar', factor: 4.8, unit: 'LB', rate: 0.92, wastage: 6, sku: 'RBR-5G60' },
        { name: '15-mil Under-Slab Vapor Barrier', factor: 1.5, unit: 'SF', rate: 0.42, wastage: 10, sku: 'VBR-15M' },
        { name: 'Chair Spacers & Wire Ties', factor: 0.2, unit: 'SET', rate: 3.1, wastage: 5, sku: 'CON-ACC' }
      ]
    },
    {
      id: 'asm_floor_tile',
      name: 'Commercial Porcelain Tile Flooring',
      category: 'Architectural Finishes',
      base_unit: 'SF',
      description: 'Converts room area into tile boxes, thinset mortar, grout, decoupling membrane & transitions.',
      items: [
        { name: '24"x24" Porcelain Commercial Tile', factor: 1.0, unit: 'SF', rate: 3.5, wastage: 10, sku: 'TIL-2424-P' },
        { name: 'Modified Thinset Mortar (50 lb bag)', factor: 0.02, unit: 'BAG', rate: 24.0, wastage: 8, sku: 'MRT-50LB' },
        { name: 'Epoxy Grout & Sealer', factor: 0.015, unit: 'BAG', rate: 31.0, wastage: 5, sku: 'GRT-EPX' },
        { name: 'Crack Isolation Membrane', factor: 1.0, unit: 'SF', rate: 1.25, wastage: 6, sku: 'MEM-ISO' }
      ]
    }
  ];
  for (const a of assemblies) {
    insertAssembly.run(a.id, tenantId, a.name, a.category, a.base_unit, a.description, JSON.stringify(a.items));
  }

  // Seed 10-step Procurement Workflow Orders
  const insertPO = db.prepare(`
    INSERT INTO procurement_orders (
      id, tenant_id, project_id, po_number, vendor_name, sku_code, material_name,
      quantity, unit, unit_price, stage, delivery_eta, notes_enc, approved_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const pos = [
    { id: 'po_01', prj: 'prj_riverside', num: 'PO-26-1041', vendor: 'Apex Concrete & Aggregates', sku: 'CON-4000-CY', mat: '4000 PSI Ready-Mix Concrete', qty: 185, unit: 'CY', price: 164.0, stage: 'Shipment Tracked', eta: '2026-12-27', notes: 'Net-30 approved. Pump truck scheduled 06:30 AM.' },
    { id: 'po_02', prj: 'prj_riverside', num: 'PO-26-1042', vendor: 'Titan Structural Steel LLC', sku: 'W18X40-A992', mat: 'W18x40 Wide Flange Steel Beams', qty: 264, unit: 'LF', price: 56.5, stage: 'PO Generated', eta: '2027-01-04', notes: 'Includes mill test certifications & primer coat.' },
    { id: 'po_03', prj: 'prj_riverside', num: 'PO-26-1043', vendor: 'GlazeTech Facade Systems', sku: 'CW-LOWE-09', mat: 'Low-E Double Glazed Curtain Panels', qty: 3, unit: 'SET', price: 2380.0, stage: 'Vendor Comparison', eta: '2027-01-16', notes: 'Comparing GlazeTech ($2,380) vs Skyline ($2,510).' },
    { id: 'po_04', prj: 'prj_riverside', num: 'PO-26-1044', vendor: 'AeroFlow MEP Supply', sku: 'RTU-15T-VS', mat: '15-Ton Packaged Rooftop HVAC Unit', qty: 1, unit: 'EA', price: 18100.0, stage: 'Management Approval', eta: '2027-01-22', notes: 'Curb adapter included. Awaiting final PE stamp.' },
    { id: 'po_05', prj: 'prj_harbor', num: 'PO-26-1045', vendor: 'Westside Framing Supply', sku: 'STL-618-10', mat: '6" 18ga Exterior Metal Studs', qty: 680, unit: 'EA', price: 13.9, stage: 'RFQ Generated', eta: '2027-01-19', notes: 'Volume discount negotiated at 500+ pcs.' },
    { id: 'po_06', prj: 'prj_maple', num: 'PO-26-1046', vendor: 'Pacific Tile & Stone', sku: 'TIL-2424-P', mat: '24x24 Commercial Porcelain Tile', qty: 1720, unit: 'SF', price: 3.35, stage: 'Budget Updated', eta: '2026-12-18', notes: 'Delivered & reconciled. Invoice #INV-8821 paid.' }
  ];
  for (const o of pos) {
    insertPO.run(
      o.id, tenantId, o.prj, o.num, o.vendor, o.sku, o.mat,
      o.qty, o.unit, o.price, o.stage, o.eta, encryptText(o.notes), 'usr_proc'
    );
  }

  logAudit({
    tenantId, userId: 'usr_admin', userEmail: 'admin@buildnest.io',
    action: 'SYSTEM_SEED_COMPLETED', resourceType: 'database', resourceId: 'buildnest.db',
    details: { projects: projects.length, users: users.length, encryption: 'AES-256-GCM' }
  });

  seedExtensions(db, tenantId);
  return true;
}

/**
 * Idempotent seed for Price Book, Site Logs, and Sample Element RFIs
 * so existing databases upgrade seamlessly on restart.
 */
function seedExtensions(db = getDb(), tenantId = 'ten_buildnest_hq') {
  const pbCount = db.prepare('SELECT COUNT(*) AS c FROM price_book WHERE tenant_id = ?').get(tenantId).c;
  if (pbCount === 0) {
    const insPB = db.prepare(`
      INSERT INTO price_book (id, tenant_id, sku_code, name, category, unit, base_rate, wastage_pct, supplier)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const items = [
      ['pb_01', 'CON-4000-CF', '4000 PSI Composite Concrete Slab', 'slab', 'CF', 12.2, 6, 'Apex Concrete & Aggregates'],
      ['pb_02', 'W18X40-A992', 'W18x40 Wide Flange Structural Beam', 'beam', 'LF', 58.0, 3, 'Titan Structural Steel LLC'],
      ['pb_03', 'HSS-12X12', 'ASTM A500 HSS Steel Column 12x12', 'column', 'EA', 720.0, 2, 'Titan Structural Steel LLC'],
      ['pb_04', 'WAL-EXT-6IN', '6" Exterior Metal Stud & Cladding Wall', 'wall', 'LF', 46.0, 8, 'Westside Framing Supply'],
      ['pb_05', 'WAL-INT-358', '3-5/8" Acoustic Interior Partition Wall', 'wall', 'LF', 28.5, 8, 'Westside Framing Supply'],
      ['pb_06', 'TIL-2424-P', '24x24 Commercial Porcelain Tile Floor', 'finish', 'SF', 6.4, 10, 'Pacific Tile & Stone'],
      ['pb_07', 'WIN-LOWE-90', 'Thermally Broken Low-E Fixed Window', 'window', 'EA', 890.0, 2, 'GlazeTech Facade Systems'],
      ['pb_08', 'DR-COM-3684', '60-Min Fire Rated Commercial Door', 'door', 'EA', 640.0, 0, 'Summit Door & Hardware'],
      ['pb_09', 'PLM-CU-2IN', 'Type L Copper Pipe 2" Insulated', 'plumbing', 'LF', 24.5, 5, 'AeroFlow MEP Supply'],
      ['pb_10', 'HVAC-DCT-24', '22 Ga Galvanized Supply Duct 24x12"', 'hvac', 'LF', 42.0, 6, 'AeroFlow MEP Supply'],
      ['pb_11', 'ELC-EMT-1IN', '1" EMT Conduit w/ #10 THHN Copper', 'electrical', 'LF', 14.5, 7, 'VoltGrid Electrical'],
      ['pb_12', 'ROOF-TPO-60', '60-mil TPO Membrane + R-30 Polyiso', 'roof', 'SF', 9.8, 10, 'SkyShield Roofing']
    ];
    for (const [id, sku, name, cat, unit, rate, waste, sup] of items) {
      insPB.run(id, tenantId, sku, name, cat, unit, rate, waste, sup);
    }
  }

  const slCount = db.prepare('SELECT COUNT(*) AS c FROM site_logs WHERE tenant_id = ?').get(tenantId).c;
  if (slCount === 0 && db.prepare('SELECT COUNT(*) AS c FROM projects WHERE id = ?').get('prj_riverside').c > 0) {
    const insSL = db.prepare(`
      INSERT INTO site_logs (id, tenant_id, project_id, log_date, phase_name, weather, crew_size, progress_pct, expense_amount, notes_enc, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insSL.run('sl_01', tenantId, 'prj_riverside', '2026-12-16', 'Foundation & Mat Slab', 'Clear 64°F', 14, 100, 38400, encryptText('Mat pour completed. 7-day cylinder breaks passed at 4,280 PSI.'), 'usr_eng');
    insSL.run('sl_02', tenantId, 'prj_riverside', '2026-12-19', 'L1-L2 Structural Framing', 'Partly Cloudy 58°F', 18, 72, 54200, encryptText('Steel HSS columns erected on Grid A-D. Weld inspection signed off.'), 'usr_eng');
    insSL.run('sl_03', tenantId, 'prj_riverside', '2026-12-21', 'L2 MEP Rough-In & Ducting', 'Clear 61°F', 11, 44, 21950, encryptText('Coordinating HVAC supply trunk clearance against W16x36 center beam.'), 'usr_est');
  }

  const cmCount = db.prepare('SELECT COUNT(*) AS c FROM element_comments WHERE tenant_id = ?').get(tenantId).c;
  if (cmCount === 0) {
    const firstEl = db.prepare('SELECT id, project_id FROM building_elements WHERE project_id = ? AND category = ? LIMIT 1').get('prj_riverside', 'hvac');
    if (firstEl) {
      db.prepare(`
        INSERT INTO element_comments (id, tenant_id, project_id, element_id, user_id, user_name, user_role, kind, body_enc, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run('cm_01', tenantId, firstEl.project_id, firstEl.id, 'usr_eng', 'Vikram Nair', 'ENGINEER', 'rfi', encryptText('Verify 12" clearance between supply trunk duct and W16x36 steel beam before fabrication.'), 'open');
    }
  }
}

module.exports = { seedDatabase, seedExtensions };
