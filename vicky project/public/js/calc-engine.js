/* Buildnest Solutions — Deterministic Engineering Calculation Engine */
(function () {
  const SCENARIO_MULT = {
    low: { label: 'Low (Value Engineered)', material: 0.91, labour: 0.94 },
    average: { label: 'Average (Baseline Market)', material: 1.0, labour: 1.0 },
    high: { label: 'High (Peak / Rush)', material: 1.14, labour: 1.12 }
  };

  function calcElementNetQty(el) {
    const w = Number(el.dim_w) || 0;
    const h = Number(el.dim_h) || 0;
    const d = Number(el.dim_d) || 0;
    switch (el.category) {
      case 'wall': return Math.max(w, d);
      case 'beam':
      case 'plumbing':
      case 'hvac':
      case 'electrical':
        return el.unit === 'EA' ? 1 : Math.max(w, h, d);
      case 'slab': return w * h * d;
      case 'finish':
      case 'roof':
        return el.unit === 'LF' ? Math.max(w, d) : w * d;
      case 'column':
      case 'door':
      case 'window':
      default:
        return 1;
    }
  }

  function computeBOQ(elements, costParams = {}, scenarioKey = null) {
    const sc = scenarioKey || costParams.scenario || 'average';
    const mult = SCENARIO_MULT[sc] || SCENARIO_MULT.average;
    const labourRate = Number(costParams.labourRate ?? 68);
    const equipmentPct = Number(costParams.equipmentPct ?? 6);
    const transportPct = Number(costParams.transportPct ?? 3.5);
    const taxPct = Number(costParams.taxPct ?? 8.25);
    const overheadPct = Number(costParams.overheadPct ?? 10);
    const profitPct = Number(costParams.profitPct ?? 12);

    const rows = elements.map((el) => {
      const netQty = calcElementNetQty(el);
      const wastagePct = Number(el.wastage_pct) || 0;
      const wastageQty = netQty * (wastagePct / 100);
      const purchaseQty = netQty + wastageQty;
      const rate = (Number(el.unit_rate) || 0) * mult.material;
      const matCost = purchaseQty * rate;
      const labHrs = netQty * (Number(el.labour_hrs_unit) || 0);
      const labCost = labHrs * labourRate * mult.labour;
      return {
        ...el,
        netQty,
        wastageQty,
        purchaseQty,
        effectiveRate: rate,
        materialCost: matCost,
        labourHours: labHrs,
        labourCost: labCost,
        lineTotal: matCost + labCost
      };
    });

    const totalMaterial = rows.reduce((s, r) => s + r.materialCost, 0);
    const totalLabourHrs = rows.reduce((s, r) => s + r.labourHours, 0);
    const totalLabour = rows.reduce((s, r) => s + r.labourCost, 0);
    const totalWastageValue = rows.reduce((s, r) => s + r.wastageQty * r.effectiveRate, 0);
    const directCost = totalMaterial + totalLabour;
    const equipmentCost = directCost * (equipmentPct / 100);
    const transportCost = totalMaterial * (transportPct / 100);
    const subtotal = directCost + equipmentCost + transportCost;
    const overheadCost = subtotal * (overheadPct / 100);
    const profitCost = (subtotal + overheadCost) * (profitPct / 100);
    const taxCost = (totalMaterial + transportCost) * (taxPct / 100);
    const grandTotal = subtotal + overheadCost + profitCost + taxCost;

    // Group by discipline
    const byDiscipline = {};
    for (const r of rows) {
      if (!byDiscipline[r.discipline]) {
        byDiscipline[r.discipline] = { discipline: r.discipline, count: 0, material: 0, labour: 0, total: 0 };
      }
      byDiscipline[r.discipline].count += 1;
      byDiscipline[r.discipline].material += r.materialCost;
      byDiscipline[r.discipline].labour += r.labourCost;
      byDiscipline[r.discipline].total += r.lineTotal;
    }

    // Trade quick summary (matching workspace right panel)
    const totals = {
      wallLF: rows.filter((r) => r.category === 'wall').reduce((s, r) => s + r.netQty, 0),
      floorSF: rows.filter((r) => r.category === 'finish').reduce((s, r) => s + r.netQty, 0),
      doorsEA: rows.filter((r) => r.category === 'door').reduce((s, r) => s + r.netQty, 0),
      windowsEA: rows.filter((r) => r.category === 'window').reduce((s, r) => s + r.netQty, 0),
      concreteCF: rows.filter((r) => r.category === 'slab').reduce((s, r) => s + r.netQty, 0),
      mepLF: rows.filter((r) => ['plumbing', 'hvac', 'electrical'].includes(r.category) && r.unit === 'LF').reduce((s, r) => s + r.netQty, 0)
    };

    return {
      scenario: sc,
      scenarioLabel: mult.label,
      rows,
      byDiscipline: Object.values(byDiscipline).sort((a, b) => b.total - a.total),
      totals,
      summary: {
        totalMaterial,
        totalLabourHrs,
        totalLabour,
        totalWastageValue,
        equipmentCost,
        transportCost,
        overheadCost,
        profitCost,
        taxCost,
        subtotal,
        grandTotal
      }
    };
  }

  let cachedLogoDataUrl = null;
  async function loadLogoDataUrl() {
    if (cachedLogoDataUrl) return cachedLogoDataUrl;
    try {
      const res = await fetch('/assets/logo.jpg', { credentials: 'same-origin' });
      if (!res.ok) return `${location.origin}/assets/logo.jpg`;
      const blob = await res.blob();
      cachedLogoDataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      return cachedLogoDataUrl;
    } catch (_) {
      return '/assets/logo.jpg';
    }
  }

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 1500);
  }

  function buildBrandedReportHtml(project, boq, logoSrc, mode = 'boq') {
    const nowStr = new Date().toLocaleString();
    const cur = project.currency || 'USD';
    const fm = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n) || 0);
    const f0 = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(Number(n) || 0);
    const title = mode === 'proposal' ? 'Construction Proposal & Cost Summary' : 'Bill of Quantities (BOQ) & Cost Estimate';

    const detailTable = mode === 'proposal'
      ? `<table>
          <thead><tr><th>Discipline / Trade</th><th style="text-align:right">Items</th><th style="text-align:right">Material</th><th style="text-align:right">Labour</th><th style="text-align:right">Subtotal</th></tr></thead>
          <tbody>
            ${boq.byDiscipline.map(d => `<tr>
              <td><strong>${escHtml(d.discipline)}</strong></td>
              <td style="text-align:right">${d.count}</td>
              <td style="text-align:right">${fm(d.material)}</td>
              <td style="text-align:right">${fm(d.labour)}</td>
              <td style="text-align:right"><strong>${fm(d.total)}</strong></td>
            </tr>`).join('')}
          </tbody>
        </table>`
      : `<table>
          <thead><tr><th>Code</th><th>Element</th><th>Discipline</th><th>Floor</th><th style="text-align:right">Net Qty</th><th style="text-align:right">Waste %</th><th style="text-align:right">Purch. Qty</th><th style="text-align:right">Rate</th><th style="text-align:right">Material</th><th style="text-align:right">Labour</th><th style="text-align:right">Total</th></tr></thead>
          <tbody>
            ${boq.rows.map(r => `<tr>
              <td style="font-family:monospace;color:#0284c7">${escHtml(r.element_code)}</td>
              <td><strong>${escHtml(r.name)}</strong></td>
              <td>${escHtml(r.discipline)}</td>
              <td>L${r.floor_level}</td>
              <td style="text-align:right">${r.netQty.toFixed(2)} ${escHtml(r.unit)}</td>
              <td style="text-align:right">${r.wastage_pct}%</td>
              <td style="text-align:right">${r.purchaseQty.toFixed(2)} ${escHtml(r.unit)}</td>
              <td style="text-align:right">${fm(r.effectiveRate)}</td>
              <td style="text-align:right">${fm(r.materialCost)}</td>
              <td style="text-align:right">${fm(r.labourCost)}</td>
              <td style="text-align:right"><strong>${fm(r.lineTotal)}</strong></td>
            </tr>`).join('')}
          </tbody>
        </table>`;

    const total = boq.summary.grandTotal;
    return `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta charset="UTF-8" />
<title>${escHtml(project.code)} - Buildnest Solutions ${escHtml(title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif; color: #0f172a; margin: 18px; background: #fff; font-size: 11px; }
  .banner { background: #020926; color: #fff; padding: 14px 18px; border-radius: 8px; display: table; width: 100%; box-sizing: border-box; margin-bottom: 14px; }
  .banner-logo { display: table-cell; width: 72px; vertical-align: middle; }
  .banner-logo img { width: 62px; height: 62px; border-radius: 8px; border: 1.5px solid #29c5f6; display: block; }
  .banner-title { display: table-cell; vertical-align: middle; padding-left: 12px; }
  .banner-title h1 { margin: 0; font-size: 20px; letter-spacing: 0.04em; color: #fff; }
  .banner-title div { color: #29c5f6; font-size: 11px; font-weight: 700; margin-top: 2px; }
  .banner-meta { display: table-cell; text-align: right; vertical-align: middle; font-size: 10px; color: #cbd5e1; }
  .meta-grid { width: 100%; border-collapse: collapse; margin-bottom: 12px; background: #f1f5f9; border: 1px solid #cbd5e1; }
  .meta-grid td { padding: 6px 10px; border: 1px solid #cbd5e1; font-size: 11px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 12px; font-size: 10px; }
  th { background: #041034; color: #ffffff; text-align: left; padding: 6px 7px; font-size: 9px; text-transform: uppercase; border: 1px solid #041034; }
  td { padding: 5px 7px; border: 1px solid #cbd5e1; vertical-align: top; }
  tr:nth-child(even) td { background: #f8fafc; }
  .sum-table { width: 340px; margin-left: auto; border-collapse: collapse; font-size: 11px; }
  .sum-table td { padding: 5px 10px; border: 1px solid #cbd5e1; }
  .grand td { background: #020926 !important; color: #29c5f6 !important; font-weight: 800; font-size: 13px; }
  .sigs { margin-top: 28px; width: 100%; border-collapse: collapse; }
  .sigs td { border: none; border-top: 1px solid #64748b; padding-top: 6px; width: 46%; font-size: 10px; color: #475569; }
  @media print { body { margin: 8px; } }
</style>
</head>
<body>
  <div class="banner">
    <div class="banner-logo"><img src="${logoSrc}" alt="Buildnest Solutions Logo" width="62" height="62" /></div>
    <div class="banner-title">
      <h1>BUILDNEST SOLUTIONS</h1>
      <div>${escHtml(title)}</div>
    </div>
    <div class="banner-meta">
      <div><strong>Project:</strong> ${escHtml(project.code)}</div>
      <div><strong>Scenario:</strong> ${escHtml(boq.scenarioLabel)}</div>
      <div><strong>Generated:</strong> ${escHtml(nowStr)}</div>
    </div>
  </div>

  <table class="meta-grid">
    <tr>
      <td><strong>Project Name:</strong> ${escHtml(project.name)}</td>
      <td><strong>Client:</strong> ${escHtml(project.clientName)}</td>
      <td><strong>Location:</strong> ${escHtml(project.location)}</td>
    </tr>
    <tr>
      <td><strong>Building Type:</strong> ${escHtml(project.buildingType)}</td>
      <td><strong>Floors:</strong> ${project.floorsCount}</td>
      <td><strong>Status:</strong> ${escHtml(project.status)}</td>
    </tr>
  </table>

  ${detailTable}

  <table class="sum-table">
    <tr><td>Materials (incl. Wastage)</td><td style="text-align:right">${fm(boq.summary.totalMaterial)}</td></tr>
    <tr><td>Crew Labour (${boq.summary.totalLabourHrs.toFixed(1)} hrs)</td><td style="text-align:right">${fm(boq.summary.totalLabour)}</td></tr>
    <tr><td>Equipment Allowance</td><td style="text-align:right">${fm(boq.summary.equipmentCost)}</td></tr>
    <tr><td>Transportation / Freight</td><td style="text-align:right">${fm(boq.summary.transportCost)}</td></tr>
    <tr><td>Overhead Allocation</td><td style="text-align:right">${fm(boq.summary.overheadCost)}</td></tr>
    <tr><td>Contractor Profit / Margin</td><td style="text-align:right">${fm(boq.summary.profitCost)}</td></tr>
    <tr><td>Applicable Tax</td><td style="text-align:right">${fm(boq.summary.taxCost)}</td></tr>
    <tr class="grand"><td>GRAND TOTAL BID</td><td style="text-align:right">${fm(total)}</td></tr>
  </table>

  ${mode === 'proposal' ? `
    <p style="font-size:10px;color:#475569;margin-top:10px">
      <strong>Payment Milestones:</strong> 20% Mobilization (${f0(total * 0.2)}) &bull; 35% Structural (${f0(total * 0.35)}) &bull; 30% MEP &amp; Finishes (${f0(total * 0.3)}) &bull; 15% Handover (${f0(total * 0.15)})
    </p>
    <table class="sigs"><tr><td>Client Authorized Signature &amp; Date</td><td style="border:none;width:8%"></td><td>Buildnest Solutions Principal &amp; Date</td></tr></table>
  ` : ''}
</body>
</html>`;
  }

  async function exportBOQToExcel(project, boq) {
    const logoSrc = await loadLogoDataUrl();
    const html = buildBrandedReportHtml(project, boq, logoSrc, 'boq');
    const blob = new Blob(['\ufeff' + html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    triggerDownload(blob, `${project.code}_Buildnest_BOQ_${boq.scenario}.xls`);
  }

  function exportBOQToCSV(project, boq) {
    const header = ['Code', 'Element Name', 'Discipline', 'Category', 'Floor', 'Net Qty', 'Unit', 'Wastage %', 'Purchase Qty', 'Unit Rate', 'Material Cost', 'Labour Hrs', 'Labour Cost', 'Line Total', 'Status'];
    const lines = [
      `"BUILDNEST SOLUTIONS — ${String(project.name).replace(/"/g, '""')} (${project.code})"`,
      `"Generated: ${new Date().toLocaleString()} | Scenario: ${boq.scenarioLabel}"`,
      '',
      header.join(',')
    ];
    for (const r of boq.rows) {
      const vals = [
        r.element_code,
        `"${String(r.name).replace(/"/g, '""')}"`,
        `"${r.discipline}"`,
        r.category,
        `L${r.floor_level}`,
        r.netQty.toFixed(2),
        r.unit,
        r.wastage_pct,
        r.purchaseQty.toFixed(2),
        r.effectiveRate.toFixed(2),
        r.materialCost.toFixed(2),
        r.labourHours.toFixed(2),
        r.labourCost.toFixed(2),
        r.lineTotal.toFixed(2),
        r.review_status
      ];
      lines.push(vals.join(','));
    }
    lines.push('');
    lines.push(`"Grand Total (${boq.scenarioLabel})",,,,,,,,,,,,,${boq.summary.grandTotal.toFixed(2)},`);
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    triggerDownload(blob, `${project.code}_Buildnest_BOQ_${boq.scenario}.csv`);
  }

  async function printBrandedPDF(project, boq, mode = 'boq') {
    const logoSrc = await loadLogoDataUrl();
    const html = buildBrandedReportHtml(project, boq, logoSrc, mode);
    // Print cleanly via hidden iframe (works on PC, Laptop, Tablet & Phone without popup blockers!)
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow.document;
    doc.open();
    doc.write(html);
    doc.close();
    const triggerPrint = () => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch (_) {
        window.print();
      }
      setTimeout(() => iframe.remove(), 2500);
    };
    const img = doc.querySelector('img');
    if (img && !img.complete) {
      img.onload = () => setTimeout(triggerPrint, 120);
      img.onerror = () => setTimeout(triggerPrint, 120);
    } else {
      setTimeout(triggerPrint, 180);
    }
  }

  window.CalcEngine = {
    SCENARIO_MULT,
    calcElementNetQty,
    computeBOQ,
    loadLogoDataUrl,
    buildBrandedReportHtml,
    exportBOQToExcel,
    exportBOQToCSV,
    printBrandedPDF
  };
})();
