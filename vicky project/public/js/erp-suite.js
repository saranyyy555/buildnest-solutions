/* Buildnest Solutions — Enterprise ERP Suite UI
 * 1) Finance Modelling (S-Curve Cash Flow, ROI, Debt/Equity, Break-Even)
 * 2) Storage for Quotes (AES-256-GCM Encrypted Vault)
 * 3) Bid Comparison (Weighted Best-Value & 1-Click Award to PO)
 * 4) PM Tracker & Schedule (Visual Gantt Timeline)
 * 5) Client Database (Encrypted CRM)
 * 6) Vendor Database (Verified Supplier Directory)
 * 7) Trade Database (CSI MasterFormat Rates)
 * 8) SharePoint Document Hub (Folders, Versions & Share Tokens)
 */
(function () {
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const fm = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(Number(n) || 0);
  const fm2 = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n) || 0);

  function showErr(root, msg, retryFn) {
    root.innerHTML = `<div class="panel"><div class="alert-err">${esc(msg)}</div><button class="btn btn-secondary btn-sm" id="erp-retry">Retry</button></div>`;
    document.getElementById('erp-retry').onclick = retryFn;
  }

  async function readFileAsB64(file) {
    if (!file || !file.size) return { dataBase64: null, fileName: null, mimeType: null };
    if (file.size > 8 * 1024 * 1024) throw new Error('File exceeds 8 MB limit');
    const dataBase64 = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(new Error('Could not read file'));
      r.readAsDataURL(file);
    });
    return { dataBase64, fileName: file.name, mimeType: file.type || 'application/octet-stream' };
  }

  // ==================== 1. FINANCE MODELLING ====================
  async function renderFinanceModels(root, ctx) {
    const { api, state, toast } = ctx;
    const project = state.projectDetail?.project;
    if (!project) { root.innerHTML = '<div class="panel">Select or create a project first.</div>'; return; }
    let models = [];
    try {
      models = (await api.get(`/api/finance-models?projectId=${encodeURIComponent(project.id)}`)).models || [];
    } catch (e) { return showErr(root, e.message, () => renderFinanceModels(root, ctx)); }

    const base = models[0] || {
      contract_value: Math.round(project.estimateTotal * 1.12) || 520000,
      hard_cost: Math.round(project.materialCost + project.labourCost) || 320000,
      contingency_pct: 7, overhead_pct: 10, financing_rate_pct: 6.5,
      equity_pct: 30, retention_pct: 10, escalation_pct: 3, duration_months: 12, tax_pct: 8.25
    };
    const m = state.finModel || { ...base };
    state.finModel = m;

    const compute = () => {
      const hardEsc = m.hard_cost * (1 + m.escalation_pct / 100);
      const cont = hardEsc * (m.contingency_pct / 100);
      const oh = hardEsc * (m.overhead_pct / 100);
      const debtAmt = (hardEsc + cont + oh) * Math.max(0, 1 - m.equity_pct / 100);
      const interest = debtAmt * (m.financing_rate_pct / 100) * (m.duration_months / 12) * 0.55; // avg drawn balance
      const tax = hardEsc * (m.tax_pct / 100) * 0.6;
      const totalCost = hardEsc + cont + oh + interest + tax;
      const profit = m.contract_value - totalCost;
      const marginPct = m.contract_value > 0 ? (profit / m.contract_value) * 100 : 0;
      const equityAmt = Math.max(1, (hardEsc + cont + oh) * (m.equity_pct / 100));
      const roiPct = (profit / equityAmt) * 100;
      const retentionHold = m.contract_value * (m.retention_pct / 100);
      // S-curve monthly draw weights (logistic curve)
      const n = Math.min(24, Math.max(3, parseInt(m.duration_months, 10) || 12));
      const weights = Array.from({ length: n }, (_, i) => {
        const t = (i + 0.5) / n;
        return Math.exp(-((t - 0.52) ** 2) / 0.08);
      });
      const wSum = weights.reduce((s, v) => s + v, 0);
      const monthly = weights.map((w, i) => {
        const out = totalCost * (w / wSum);
        const bill = m.contract_value * (w / wSum) * (1 - m.retention_pct / 100);
        return { mo: `M${i + 1}`, out, bill };
      });
      const peakCash = Math.max(...monthly.map(x => x.out), 0);
      return { hardEsc, cont, oh, interest, tax, totalCost, profit, marginPct, roiPct, retentionHold, debtAmt, equityAmt, monthly, peakCash };
    };

    const r = compute();
    const maxBar = Math.max(...r.monthly.map(x => Math.max(x.out, x.bill)), 1);
    const canEdit = ['ADMIN', 'ESTIMATOR'].includes(state.user?.role);

    root.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">Net Profit Projection</div><div class="kpi-value mono" style="color:${r.profit >= 0 ? 'var(--emerald)' : 'var(--rose)'}">${fm(r.profit)}</div><div class="kpi-sub">Gross Margin: <strong>${r.marginPct.toFixed(1)}%</strong></div></div>
        <div class="kpi-card"><div class="kpi-label">Equity ROI</div><div class="kpi-value mono" style="color:var(--cyan)">${r.roiPct.toFixed(1)}%</div><div class="kpi-sub">Equity: ${fm(r.equityAmt)} | Debt: ${fm(r.debtAmt)}</div></div>
        <div class="kpi-card"><div class="kpi-label">Total Loaded Cost</div><div class="kpi-value mono">${fm(r.totalCost)}</div><div class="kpi-sub">Break-even revenue target</div></div>
        <div class="kpi-card"><div class="kpi-label">Peak Monthly Draw</div><div class="kpi-value mono" style="color:var(--amber)">${fm(r.peakCash)}</div><div class="kpi-sub">Retention held: ${fm(r.retentionHold)}</div></div>
      </div>

      <div class="two-col">
        <div class="panel">
          <div class="panel-head"><h3>Finance Modelling Assumptions</h3><span class="badge b-cyan">${esc(project.code)}</span></div>
          <form id="fin-form">
            <div class="two-col">
              <div class="field"><label>Contract Value ($)</label><input name="contract_value" type="number" step="1000" value="${m.contract_value}" /></div>
              <div class="field"><label>Base Hard Cost ($)</label><input name="hard_cost" type="number" step="1000" value="${m.hard_cost}" /></div>
              <div class="field"><label>Contingency %</label><input name="contingency_pct" type="number" step="0.5" value="${m.contingency_pct}" /></div>
              <div class="field"><label>Overhead %</label><input name="overhead_pct" type="number" step="0.5" value="${m.overhead_pct}" /></div>
              <div class="field"><label>Debt Interest %</label><input name="financing_rate_pct" type="number" step="0.25" value="${m.financing_rate_pct}" /></div>
              <div class="field"><label>Equity Mix %</label><input name="equity_pct" type="number" step="1" min="0" max="100" value="${m.equity_pct}" /></div>
              <div class="field"><label>Retention %</label><input name="retention_pct" type="number" step="0.5" value="${m.retention_pct}" /></div>
              <div class="field"><label>Escalation %</label><input name="escalation_pct" type="number" step="0.5" value="${m.escalation_pct}" /></div>
              <div class="field"><label>Duration (Months)</label><input name="duration_months" type="number" min="3" max="24" value="${m.duration_months}" /></div>
              <div class="field"><label>Effective Tax %</label><input name="tax_pct" type="number" step="0.25" value="${m.tax_pct}" /></div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="submit" class="btn btn-primary btn-sm">Recalculate Model</button>
              ${canEdit ? `<button type="button" class="btn btn-secondary btn-sm" id="fin-save-btn">Save Scenario to SQL</button>` : ''}
            </div>
          </form>
        </div>

        <div class="panel">
          <div class="panel-head"><h3>Monthly S-Curve Cash Flow</h3><span class="small muted">Cyan = Billing • Amber = Outflow</span></div>
          <div style="display:grid;grid-template-columns:repeat(${r.monthly.length},minmax(14px,1fr));gap:4px;align-items:end;height:185px;padding:10px 6px;background:rgba(2,9,38,0.6);border-radius:10px;border:1px solid var(--border);overflow-x:auto">
            ${r.monthly.map(mo => `
              <div style="display:flex;flex-direction:column;align-items:center;height:100%;justify-content:flex-end;gap:2px" title="${mo.mo}: Out ${fm(mo.out)} / Bill ${fm(mo.bill)}">
                <div style="display:flex;gap:1px;align-items:end;height:86%;width:100%;justify-content:center">
                  <div style="width:45%;background:#29c5f6;border-radius:3px 3px 0 0;height:${(mo.bill / maxBar * 100).toFixed(1)}%"></div>
                  <div style="width:45%;background:#f59e0b;border-radius:3px 3px 0 0;height:${(mo.out / maxBar * 100).toFixed(1)}%"></div>
                </div>
                <span class="mono muted" style="font-size:9px">${mo.mo}</span>
              </div>
            `).join('')}
          </div>
          <div class="two-col" style="margin-top:12px">
            <div class="qty-row"><span>Escalated Hard Cost</span><strong class="mono">${fm(r.hardEsc)}</strong></div>
            <div class="qty-row"><span>Contingency + OH</span><strong class="mono">${fm(r.cont + r.oh)}</strong></div>
            <div class="qty-row"><span>Financing Interest</span><strong class="mono" style="color:var(--amber)">${fm(r.interest)}</strong></div>
            <div class="qty-row"><span>Est. Tax Load</span><strong class="mono">${fm(r.tax)}</strong></div>
          </div>
        </div>
      </div>

      ${models.length ? `
      <div class="panel">
        <div class="panel-head"><h3>Saved Financial Scenarios (${models.length})</h3></div>
        <div class="table-wrap"><table><thead><tr><th>Scenario</th><th>Contract Value</th><th>Hard Cost</th><th>Duration</th><th>Equity %</th><th>Actions</th></tr></thead><tbody>
          ${models.map(md => `<tr>
            <td><strong>${esc(md.name)}</strong></td>
            <td class="mono">${fm(md.contract_value)}</td>
            <td class="mono">${fm(md.hard_cost)}</td>
            <td class="mono">${md.duration_months} mo</td>
            <td class="mono">${md.equity_pct}%</td>
            <td><div style="display:flex;gap:6px"><button class="btn btn-secondary btn-sm" data-fin-load="${esc(md.id)}">Load</button>${canEdit ? `<button class="btn btn-danger btn-sm" data-fin-del="${esc(md.id)}">&times;</button>` : ''}</div></td>
          </tr>`).join('')}
        </tbody></table></div>
      </div>` : ''}
    `;

    document.getElementById('fin-form').onsubmit = (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      for (const [k, v] of fd.entries()) m[k] = Number(v) || 0;
      renderFinanceModels(root, ctx);
    };
    const saveBtn = document.getElementById('fin-save-btn');
    if (saveBtn) saveBtn.onclick = async () => {
      const name = prompt('Scenario name:', `Scenario ${new Date().toLocaleTimeString()}`);
      if (!name) return;
      try {
        await api.post('/api/finance-models', {
          projectId: project.id, name,
          contractValue: m.contract_value, hardCost: m.hard_cost,
          contingencyPct: m.contingency_pct, overheadPct: m.overhead_pct,
          financingRatePct: m.financing_rate_pct, equityPct: m.equity_pct,
          retentionPct: m.retention_pct, escalationPct: m.escalation_pct,
          durationMonths: m.duration_months, taxPct: m.tax_pct
        });
        toast('Finance scenario saved to SQL!', 'ok');
        renderFinanceModels(root, ctx);
      } catch (err) { toast(err.message, 'err'); }
    };
    root.querySelectorAll('[data-fin-load]').forEach(b => b.onclick = () => {
      const md = models.find(x => x.id === b.dataset.finLoad);
      if (md) { state.finModel = { ...md }; renderFinanceModels(root, ctx); }
    });
    root.querySelectorAll('[data-fin-del]').forEach(b => b.onclick = async () => {
      try { await api.del(`/api/finance-models/${b.dataset.finDel}`); toast('Deleted scenario.', 'ok'); renderFinanceModels(root, ctx); }
      catch (err) { toast(err.message, 'err'); }
    });
  }

  // ==================== 2. STORAGE FOR QUOTES (ENCRYPTED VAULT) ====================
  async function renderQuotesVault(root, ctx) {
    const { api, state, toast, openModal, closeModal } = ctx;
    let quotes = [];
    try {
      quotes = (await api.get('/api/quotes')).quotes || [];
    } catch (e) { return showErr(root, e.message, () => renderQuotesVault(root, ctx)); }
    const canManage = ['ADMIN', 'PROCUREMENT', 'ESTIMATOR'].includes(state.user?.role);
    const total = quotes.reduce((s, q) => s + (Number(q.quotedAmount) || 0), 0);

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div><h2>Encrypted Quotes Storage Vault</h2><div class="small muted">Upload PDF, Excel, CSV, PNG or JPG quotes — encrypted with AES-256-GCM &amp; SHA-256 integrity checks.</div></div>
          <div style="display:flex;gap:8px;align-items:center">
            <span class="badge b-cyan mono">Total Quoted: ${fm(total)}</span>
            ${canManage ? `<button class="btn btn-primary btn-sm" id="qt-add-btn">+ Upload Quote</button>` : ''}
          </div>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Ref</th><th>Vendor</th><th>Trade</th><th>Amount</th><th>Valid Until</th><th>File / Security</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            ${quotes.length === 0 ? `<tr><td colspan="8" class="muted" style="text-align:center;padding:20px">No quotes stored yet.</td></tr>` : quotes.map(q => `
              <tr>
                <td class="mono" style="color:var(--cyan)">${esc(q.quoteRef)}</td>
                <td><strong>${esc(q.vendorName)}</strong><div class="small muted">&#128274; ${esc(q.notes || '')}</div></td>
                <td>${esc(q.tradeName || '')}</td>
                <td class="mono"><strong>${fm2(q.quotedAmount)}</strong></td>
                <td class="mono small">${esc(q.validUntil)}</td>
                <td class="small">${esc(q.fileName || 'No file')}${q.sha256Hash ? `<div class="mono" style="color:var(--emerald);font-size:10px">SHA256 ${esc(q.sha256Hash.slice(0, 10))}...</div>` : ''}</td>
                <td>
                  ${canManage ? `<select data-qt-st="${esc(q.id)}" style="width:122px;padding:4px 6px;font-size:11.5px">${['Received','Under Review','Approved','Rejected'].map(st => `<option ${q.status === st ? 'selected' : ''}>${st}</option>`).join('')}</select>` : `<span class="badge b-cyan">${esc(q.status)}</span>`}
                </td>
                <td><div style="display:flex;gap:5px">
                  ${q.byteSize > 0 ? `<a href="/api/quotes/${esc(q.id)}/file" target="_blank" rel="noopener" class="btn btn-secondary btn-sm" style="text-decoration:none">Open</a>` : ''}
                  ${['ADMIN', 'PROCUREMENT'].includes(state.user?.role) ? `<button class="btn btn-danger btn-sm" data-qt-del="${esc(q.id)}">&times;</button>` : ''}
                </div></td>
              </tr>
            `).join('')}
          </tbody>
        </table></div>
      </div>
    `;

    root.querySelectorAll('[data-qt-st]').forEach(sel => sel.onchange = async () => {
      try { await api.patch(`/api/quotes/${sel.dataset.qtSt}`, { status: sel.value }); toast(`Quote marked ${sel.value}`, 'ok'); }
      catch (err) { toast(err.message, 'err'); }
    });
    root.querySelectorAll('[data-qt-del]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this stored quote?')) return;
      try { await api.del(`/api/quotes/${b.dataset.qtDel}`); toast('Quote deleted.', 'ok'); renderQuotesVault(root, ctx); }
      catch (err) { toast(err.message, 'err'); }
    });
    const addBtn = document.getElementById('qt-add-btn');
    if (addBtn) addBtn.onclick = () => {
      openModal(`
        <h3>Store Encrypted Vendor Quote</h3>
        <form id="qt-form">
          <div class="two-col">
            <div class="field"><label>Vendor Name *</label><input name="vendorName" required placeholder="e.g. Titan Steel LLC" /></div>
            <div class="field"><label>Trade Package</label><input name="tradeName" value="Structural Steel" /></div>
          </div>
          <div class="three-col">
            <div class="field"><label>Quote Ref</label><input name="quoteRef" placeholder="Q-2026-901" /></div>
            <div class="field"><label>Quoted Amount ($)</label><input name="quotedAmount" type="number" step="0.01" value="25000" /></div>
            <div class="field"><label>Valid Until</label><input name="validUntil" type="date" value="2027-02-28" /></div>
          </div>
          <div class="field"><label>Attach Quote Document (PDF/Img/Excel/CSV ≤ 8 MB)</label><input name="file" type="file" /></div>
          <div class="field"><label>Encrypted Terms / Notes</label><input name="notes" placeholder="Includes delivery, net-30..." /></div>
          <div class="modal-actions"><button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button><button type="submit" class="btn btn-primary">Encrypt &amp; Store Quote</button></div>
        </form>
      `);
      document.getElementById('m-cancel').onclick = closeModal;
      document.getElementById('qt-form').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const fd = new FormData(e.target);
          const up = await readFileAsB64(fd.get('file'));
          await api.post('/api/quotes', {
            projectId: state.activeProjectId || state.projects[0]?.id,
            vendorName: fd.get('vendorName'), tradeName: fd.get('tradeName'),
            quoteRef: fd.get('quoteRef'), quotedAmount: Number(fd.get('quotedAmount')),
            validUntil: fd.get('validUntil'), notes: fd.get('notes'), ...up
          });
          closeModal(); toast('Quote encrypted & stored!', 'ok'); renderQuotesVault(root, ctx);
        } catch (err) { toast(err.message, 'err'); }
      };
    };
  }

  // ==================== 3. BID COMPARISON MATRIX ====================
  async function renderBidComparison(root, ctx) {
    const { api, state, toast, openModal, closeModal } = ctx;
    let bids = [];
    try {
      bids = (await api.get('/api/bids')).bids || [];
    } catch (e) { return showErr(root, e.message, () => renderBidComparison(root, ctx)); }
    const groups = {};
    for (const b of bids) {
      if (!groups[b.tradePackage]) groups[b.tradePackage] = [];
      groups[b.tradePackage].push(b);
    }
    const canAward = ['ADMIN', 'PROCUREMENT', 'ENGINEER'].includes(state.user?.role);

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div><h2>Vendor Bid Comparison Matrix</h2><div class="small muted">Weighted Best-Value Score = 50% Price + 30% Quality + 20% Delivery Speed. Awarding creates a Procurement PO automatically.</div></div>
          ${['ADMIN', 'PROCUREMENT', 'ESTIMATOR'].includes(state.user?.role) ? `<button class="btn btn-primary btn-sm" id="bid-add-btn">+ Add Vendor Bid</button>` : ''}
        </div>
      </div>
      ${Object.entries(groups).length === 0 ? `<div class="panel muted">No bids logged yet.</div>` : Object.entries(groups).map(([pkg, list]) => {
        const minPrice = Math.min(...list.map(x => x.bidAmount));
        const minDays = Math.min(...list.map(x => x.deliveryDays));
        const scored = list.map(x => ({
          ...x,
          valueScore: +((minPrice / Math.max(1, x.bidAmount)) * 50 + (x.qualityScore / 100) * 30 + (minDays / Math.max(1, x.deliveryDays)) * 20).toFixed(1)
        })).sort((a, b) => b.valueScore - a.valueScore);
        return `
        <div class="panel">
          <div class="panel-head"><h3>${esc(pkg)}</h3><span class="badge b-cyan">${list.length} Bids Compared</span></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Vendor</th><th>Bid Amount</th><th>Delivery</th><th>Warranty</th><th>Quality</th><th>Value Score</th><th>Terms</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>
              ${scored.map((b, i) => `
                <tr>
                  <td><strong>${esc(b.vendorName)}</strong> ${b.bidAmount === minPrice ? `<span class="badge b-emerald">Lowest $</span>` : ''} ${i === 0 ? `<span class="badge b-cyan">Best Value</span>` : ''}<div class="small muted">${esc(b.notes || '')}</div></td>
                  <td class="mono"><strong>${fm(b.bidAmount)}</strong></td>
                  <td class="mono">${b.deliveryDays} days</td>
                  <td class="mono">${b.warrantyMonths} mo</td>
                  <td class="mono">${b.qualityScore}/100</td>
                  <td class="mono" style="color:var(--emerald)"><strong>${b.valueScore}</strong></td>
                  <td class="small">${esc(b.paymentTerms)}</td>
                  <td><span class="badge ${b.status === 'Awarded' ? 'b-emerald' : (b.status === 'Rejected' ? 'b-rose' : 'b-amber')}">${esc(b.status)}</span></td>
                  <td><div style="display:flex;gap:5px">
                    ${canAward && b.status !== 'Awarded' ? `<button class="btn btn-primary btn-sm" data-bid-award="${esc(b.id)}">Award &rarr; PO</button>` : ''}
                    ${['ADMIN', 'PROCUREMENT'].includes(state.user?.role) ? `<button class="btn btn-danger btn-sm" data-bid-del="${esc(b.id)}">&times;</button>` : ''}
                  </div></td>
                </tr>
              `).join('')}
            </tbody>
          </table></div>
        </div>`;
      }).join('')}
    `;

    root.querySelectorAll('[data-bid-award]').forEach(b => b.onclick = async () => {
      if (!confirm('Award this bid and auto-generate a Procurement PO?')) return;
      try {
        const res = await api.post(`/api/bids/${b.dataset.bidAward}/award`, {});
        toast(`Bid awarded! Auto-created ${res.poNumber}`, 'ok');
        renderBidComparison(root, ctx);
      } catch (err) { toast(err.message, 'err'); }
    });
    root.querySelectorAll('[data-bid-del]').forEach(b => b.onclick = async () => {
      try { await api.del(`/api/bids/${b.dataset.bidDel}`); toast('Bid removed.', 'ok'); renderBidComparison(root, ctx); }
      catch (err) { toast(err.message, 'err'); }
    });
    const addBtn = document.getElementById('bid-add-btn');
    if (addBtn) addBtn.onclick = () => {
      openModal(`
        <h3>Add Vendor Bid for Comparison</h3>
        <form id="bid-form">
          <div class="two-col">
            <div class="field"><label>Trade Package *</label><input name="tradePackage" required value="Structural Steel" /></div>
            <div class="field"><label>Vendor Name *</label><input name="vendorName" required placeholder="e.g. SteelCore Inc" /></div>
          </div>
          <div class="three-col">
            <div class="field"><label>Bid Amount ($)</label><input name="bidAmount" type="number" required value="57500" /></div>
            <div class="field"><label>Delivery (Days)</label><input name="deliveryDays" type="number" value="16" /></div>
            <div class="field"><label>Warranty (Months)</label><input name="warrantyMonths" type="number" value="24" /></div>
          </div>
          <div class="two-col">
            <div class="field"><label>Quality Score (0–100)</label><input name="qualityScore" type="number" min="0" max="100" value="90" /></div>
            <div class="field"><label>Payment Terms</label><input name="paymentTerms" value="Net-30" /></div>
          </div>
          <div class="field"><label>Notes</label><input name="notes" placeholder="Scope inclusions / exclusions..." /></div>
          <div class="modal-actions"><button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button><button type="submit" class="btn btn-primary">Save Bid</button></div>
        </form>
      `);
      document.getElementById('m-cancel').onclick = closeModal;
      document.getElementById('bid-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api.post('/api/bids', {
            projectId: state.activeProjectId || state.projects[0]?.id,
            tradePackage: fd.get('tradePackage'), vendorName: fd.get('vendorName'),
            bidAmount: Number(fd.get('bidAmount')), deliveryDays: Number(fd.get('deliveryDays')),
            warrantyMonths: Number(fd.get('warrantyMonths')), qualityScore: Number(fd.get('qualityScore')),
            paymentTerms: fd.get('paymentTerms'), notes: fd.get('notes')
          });
          closeModal(); toast('Bid added to comparison!', 'ok'); renderBidComparison(root, ctx);
        } catch (err) { toast(err.message, 'err'); }
      };
    };
  }

  // ==================== 4. PROJECT MANAGEMENT TRACKER & SCHEDULE (GANTT) ====================
  async function renderSchedule(root, ctx) {
    const { api, state, toast, openModal, closeModal } = ctx;
    let tasks = [];
    try {
      tasks = (await api.get('/api/schedule')).tasks || [];
    } catch (e) { return showErr(root, e.message, () => renderSchedule(root, ctx)); }
    const avgProg = tasks.length ? Math.round(tasks.reduce((s, t) => s + Number(t.progress_pct || 0), 0) / tasks.length) : 0;
    const atRisk = tasks.filter(t => t.status === 'At Risk').length;
    const doneCount = tasks.filter(t => t.status === 'Completed').length;

    const times = tasks.flatMap(t => [Date.parse(t.start_date), Date.parse(t.end_date)]).filter(Number.isFinite);
    const minT = times.length ? Math.min(...times) : Date.now();
    const maxT = times.length ? Math.max(...times) : Date.now() + 86400000 * 60;
    const span = Math.max(86400000, maxT - minT);

    root.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">Overall Schedule</div><div class="kpi-value mono" style="color:var(--cyan)">${avgProg}%</div><div class="kpi-sub">${tasks.length} tracked tasks</div></div>
        <div class="kpi-card"><div class="kpi-label">Completed</div><div class="kpi-value mono" style="color:var(--emerald)">${doneCount}</div><div class="kpi-sub">${tasks.filter(t => t.is_milestone).length} key milestones</div></div>
        <div class="kpi-card"><div class="kpi-label">At Risk</div><div class="kpi-value mono" style="color:${atRisk ? 'var(--rose)' : 'var(--emerald)'}">${atRisk}</div><div class="kpi-sub">Needs attention</div></div>
        <div class="kpi-card"><div class="kpi-label">Window</div><div class="kpi-value mono" style="font-size:16px">${Math.round(span / 86400000)} Days</div><div class="kpi-sub">Visual Gantt timeline</div></div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <h3>Interactive Project Schedule &amp; Gantt Timeline</h3>
          ${['ADMIN', 'ENGINEER', 'ESTIMATOR'].includes(state.user?.role) ? `<button class="btn btn-primary btn-sm" id="tsk-add-btn">+ Add Task</button>` : ''}
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Task &amp; Phase</th><th>Owner</th><th>Dates</th><th>Gantt Timeline</th><th>%</th><th>Status</th><th></th></tr></thead>
          <tbody>
            ${tasks.map(t => {
              const s = Date.parse(t.start_date) || minT;
              const e = Date.parse(t.end_date) || (s + 86400000 * 7);
              const left = Math.max(0, Math.min(96, ((s - minT) / span) * 100));
              const wid = Math.max(4, Math.min(100 - left, ((e - s) / span) * 100));
              const col = t.status === 'Completed' ? '#10b981' : (t.status === 'At Risk' ? '#f43f5e' : '#29c5f6');
              return `<tr>
                <td><strong>${t.is_milestone ? '◆ ' : ''}${esc(t.title)}</strong><div class="small muted">${esc(t.phase)} &bull; ${esc(t.priority)}</div></td>
                <td class="small">${esc(t.assignee || '')}</td>
                <td class="mono small">${esc(t.start_date)}<br/>${esc(t.end_date)}</td>
                <td style="min-width:170px">
                  <div style="position:relative;height:14px;background:rgba(2,9,38,0.85);border-radius:99px;border:1px solid var(--border);overflow:hidden">
                    <div style="position:absolute;left:${left.toFixed(1)}%;width:${wid.toFixed(1)}%;top:0;bottom:0;background:${col};opacity:0.35;border-radius:99px"></div>
                    <div style="position:absolute;left:${left.toFixed(1)}%;width:${(wid * t.progress_pct / 100).toFixed(1)}%;top:0;bottom:0;background:${col};border-radius:99px"></div>
                  </div>
                </td>
                <td><input type="number" min="0" max="100" step="5" value="${t.progress_pct}" data-tsk-prog="${esc(t.id)}" style="width:62px;padding:4px 6px;font-size:12px" /></td>
                <td>
                  <select data-tsk-st="${esc(t.id)}" style="width:118px;padding:4px 6px;font-size:11.5px">
                    ${['Not Started','In Progress','At Risk','Completed'].map(st => `<option ${t.status === st ? 'selected' : ''}>${st}</option>`).join('')}
                  </select>
                </td>
                <td>${['ADMIN', 'ENGINEER'].includes(state.user?.role) ? `<button class="btn btn-danger btn-sm" data-tsk-del="${esc(t.id)}">&times;</button>` : ''}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table></div>
      </div>
    `;

    root.querySelectorAll('[data-tsk-prog]').forEach(inp => inp.onchange = async () => {
      try { await api.patch(`/api/schedule/${inp.dataset.tskProg}`, { progressPct: Number(inp.value) }); toast('Progress updated!', 'ok'); renderSchedule(root, ctx); }
      catch (err) { toast(err.message, 'err'); }
    });
    root.querySelectorAll('[data-tsk-st]').forEach(sel => sel.onchange = async () => {
      try { await api.patch(`/api/schedule/${sel.dataset.tskSt}`, { status: sel.value }); toast('Status updated!', 'ok'); renderSchedule(root, ctx); }
      catch (err) { toast(err.message, 'err'); }
    });
    root.querySelectorAll('[data-tsk-del]').forEach(b => b.onclick = async () => {
      try { await api.del(`/api/schedule/${b.dataset.tskDel}`); toast('Task removed.', 'ok'); renderSchedule(root, ctx); }
      catch (err) { toast(err.message, 'err'); }
    });
    const addBtn = document.getElementById('tsk-add-btn');
    if (addBtn) addBtn.onclick = () => {
      openModal(`
        <h3>Add Schedule Task</h3>
        <form id="tsk-form">
          <div class="field"><label>Task Title *</label><input name="title" required placeholder="e.g. Roof Membrane Installation" /></div>
          <div class="two-col">
            <div class="field"><label>Phase</label><input name="phase" value="Envelope" /></div>
            <div class="field"><label>Assignee</label><input name="assignee" value="${esc(state.user?.fullName || '')}" /></div>
          </div>
          <div class="two-col">
            <div class="field"><label>Start Date</label><input name="startDate" type="date" value="2027-01-10" /></div>
            <div class="field"><label>End Date</label><input name="endDate" type="date" value="2027-01-28" /></div>
          </div>
          <div class="two-col">
            <div class="field"><label>Priority</label><select name="priority"><option>Low</option><option selected>Medium</option><option>High</option></select></div>
            <div class="field"><label>Milestone?</label><select name="isMilestone"><option value="0">No</option><option value="1">Yes (◆)</option></select></div>
          </div>
          <div class="modal-actions"><button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button><button type="submit" class="btn btn-primary">Add Task</button></div>
        </form>
      `);
      document.getElementById('m-cancel').onclick = closeModal;
      document.getElementById('tsk-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api.post('/api/schedule', {
            projectId: state.activeProjectId || state.projects[0]?.id,
            title: fd.get('title'), phase: fd.get('phase'), assignee: fd.get('assignee'),
            startDate: fd.get('startDate'), endDate: fd.get('endDate'),
            priority: fd.get('priority'), isMilestone: fd.get('isMilestone') === '1'
          });
          closeModal(); toast('Schedule task added!', 'ok'); renderSchedule(root, ctx);
        } catch (err) { toast(err.message, 'err'); }
      };
    };
  }

  // ==================== 5. CLIENT, VENDOR & TRADE DATABASES ====================
  async function renderDirectories(root, ctx, tab = 'clients') {
    const { api, state, toast, openModal, closeModal } = ctx;
    const activeTab = state.dirTab || tab;
    state.dirTab = activeTab;

    let clients = [], vendors = [], trades = [];
    try {
      [clients, vendors, trades] = await Promise.all([
        api.get('/api/clients').then(r => r.clients || []),
        api.get('/api/vendors').then(r => r.vendors || []),
        api.get('/api/trades').then(r => r.trades || [])
      ]);
    } catch (e) { return showErr(root, e.message, () => renderDirectories(root, ctx, activeTab)); }

    const q = (state.dirSearch || '').toLowerCase();
    const fClients = clients.filter(c => !q || `${c.companyName} ${c.contactName} ${c.city} ${c.sector}`.toLowerCase().includes(q));
    const fVendors = vendors.filter(v => !q || `${v.companyName} ${v.tradeSpecialty} ${v.contactName}`.toLowerCase().includes(q));
    const fTrades = trades.filter(t => !q || `${t.code} ${t.name} ${t.division}`.toLowerCase().includes(q));

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div class="filter-pills">
            <button class="pill ${activeTab === 'clients' ? 'active' : ''}" data-dtab="clients">Clients DB (${clients.length})</button>
            <button class="pill ${activeTab === 'vendors' ? 'active' : ''}" data-dtab="vendors">Vendors DB (${vendors.length})</button>
            <button class="pill ${activeTab === 'trades' ? 'active' : ''}" data-dtab="trades">Trades DB (${trades.length})</button>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <input id="dir-search" type="search" placeholder="Search directory..." value="${esc(state.dirSearch || '')}" style="width:200px;padding:6px 10px;font-size:12px" />
            <button class="btn btn-primary btn-sm" id="dir-add-btn">+ Add ${activeTab === 'clients' ? 'Client' : activeTab === 'vendors' ? 'Vendor' : 'Trade'}</button>
          </div>
        </div>

        ${activeTab === 'clients' ? `
          <div class="table-wrap"><table>
            <thead><tr><th>Company</th><th>Contact</th><th>Email / Phone (AES-256)</th><th>City</th><th>Sector</th><th>Tier</th><th></th></tr></thead>
            <tbody>${fClients.map(c => `<tr>
              <td><strong>${esc(c.companyName)}</strong><div class="small muted">${esc(c.notes || '')}</div></td>
              <td>${esc(c.contactName || '')}</td>
              <td class="mono small">&#128274; ${esc(c.email)}<br/>${esc(c.phone)}</td>
              <td>${esc(c.city || '')}</td>
              <td>${esc(c.sector || '')}</td>
              <td><span class="badge b-cyan">${esc(c.tier)}</span></td>
              <td>${['ADMIN', 'ESTIMATOR'].includes(state.user?.role) ? `<button class="btn btn-danger btn-sm" data-del-cli="${esc(c.id)}">&times;</button>` : ''}</td>
            </tr>`).join('')}</tbody>
          </table></div>
        ` : activeTab === 'vendors' ? `
          <div class="table-wrap"><table>
            <thead><tr><th>Vendor</th><th>Specialty</th><th>Contact (AES-256)</th><th>Terms</th><th>Lead Time</th><th>Rating</th><th></th></tr></thead>
            <tbody>${fVendors.map(v => `<tr>
              <td><strong>${esc(v.companyName)}</strong> ${v.isVerified ? `<span class="badge b-emerald">Verified</span>` : ''}<div class="small muted">${esc(v.notes || '')}</div></td>
              <td>${esc(v.tradeSpecialty)}</td>
              <td class="mono small">&#128274; ${esc(v.email)}<br/>${esc(v.phone)}</td>
              <td class="small">${esc(v.paymentTerms)}</td>
              <td class="mono">${v.leadTimeDays} days</td>
              <td class="mono" style="color:var(--amber)">&#9733; ${Number(v.rating).toFixed(1)}</td>
              <td>${['ADMIN', 'PROCUREMENT'].includes(state.user?.role) ? `<button class="btn btn-danger btn-sm" data-del-vnd="${esc(v.id)}">&times;</button>` : ''}</td>
            </tr>`).join('')}</tbody>
          </table></div>
        ` : `
          <div class="table-wrap"><table>
            <thead><tr><th>Code</th><th>Trade Name</th><th>Division</th><th>Crew Size</th><th>Hourly Rate</th><th>Productivity</th><th>Default Waste</th><th>Markup</th><th></th></tr></thead>
            <tbody>${fTrades.map(t => `<tr>
              <td class="mono" style="color:var(--cyan)">${esc(t.code)}</td>
              <td><strong>${esc(t.name)}</strong></td>
              <td class="small muted">${esc(t.division)}</td>
              <td class="mono">${t.crew_size} crew</td>
              <td class="mono"><strong>${fm2(t.hourly_rate)}/hr</strong></td>
              <td class="mono">${t.productivity} ${esc(t.unit)}/hr</td>
              <td class="mono">${t.default_wastage_pct}%</td>
              <td class="mono">${t.default_markup_pct}%</td>
              <td>${['ADMIN', 'ESTIMATOR'].includes(state.user?.role) ? `<button class="btn btn-danger btn-sm" data-del-trd="${esc(t.id)}">&times;</button>` : ''}</td>
            </tr>`).join('')}</tbody>
          </table></div>
        `}
      </div>
    `;

    root.querySelectorAll('[data-dtab]').forEach(b => b.onclick = () => { state.dirTab = b.dataset.dtab; renderDirectories(root, ctx, b.dataset.dtab); });
    document.getElementById('dir-search').oninput = (e) => { state.dirSearch = e.target.value; renderDirectories(root, ctx, activeTab); };
    root.querySelectorAll('[data-del-cli]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this client record?')) return;
      try { await api.del(`/api/clients/${b.dataset.delCli}`); toast('Client deleted.', 'ok'); renderDirectories(root, ctx, 'clients'); }
      catch (err) { toast(err.message, 'err'); }
    });
    root.querySelectorAll('[data-del-vnd]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this vendor record?')) return;
      try { await api.del(`/api/vendors/${b.dataset.delVnd}`); toast('Vendor deleted.', 'ok'); renderDirectories(root, ctx, 'vendors'); }
      catch (err) { toast(err.message, 'err'); }
    });
    root.querySelectorAll('[data-del-trd]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this trade record?')) return;
      try { await api.del(`/api/trades/${b.dataset.delTrd}`); toast('Trade deleted.', 'ok'); renderDirectories(root, ctx, 'trades'); }
      catch (err) { toast(err.message, 'err'); }
    });

    document.getElementById('dir-add-btn').onclick = () => {
      if (activeTab === 'clients') {
        openModal(`<h3>Add Client (Encrypted CRM)</h3><form id="df">
          <div class="field"><label>Company Name *</label><input name="companyName" required /></div>
          <div class="two-col"><div class="field"><label>Contact</label><input name="contactName" /></div><div class="field"><label>City</label><input name="city" /></div></div>
          <div class="two-col"><div class="field"><label>Email (AES-256)</label><input name="email" type="email" /></div><div class="field"><label>Phone (AES-256)</label><input name="phone" /></div></div>
          <div class="two-col"><div class="field"><label>Sector</label><select name="sector"><option>Commercial</option><option>Industrial</option><option>Residential</option><option>Healthcare</option></select></div><div class="field"><label>Tier</label><select name="tier"><option>Enterprise</option><option>Mid-Market</option><option>SMB</option></select></div></div>
          <div class="field"><label>Notes</label><input name="notes" /></div>
          <div class="modal-actions"><button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button><button type="submit" class="btn btn-primary">Save Client</button></div>
        </form>`);
        document.getElementById('m-cancel').onclick = closeModal;
        document.getElementById('df').onsubmit = async (e) => {
          e.preventDefault(); const fd = new FormData(e.target);
          try { await api.post('/api/clients', Object.fromEntries(fd)); closeModal(); toast('Client saved & encrypted!', 'ok'); renderDirectories(root, ctx, 'clients'); }
          catch (err) { toast(err.message, 'err'); }
        };
      } else if (activeTab === 'vendors') {
        openModal(`<h3>Add Vendor</h3><form id="df">
          <div class="field"><label>Vendor Name *</label><input name="companyName" required /></div>
          <div class="two-col"><div class="field"><label>Trade Specialty</label><input name="tradeSpecialty" value="Concrete" /></div><div class="field"><label>Contact</label><input name="contactName" /></div></div>
          <div class="two-col"><div class="field"><label>Email (AES-256)</label><input name="email" type="email" /></div><div class="field"><label>Phone (AES-256)</label><input name="phone" /></div></div>
          <div class="three-col"><div class="field"><label>Terms</label><input name="paymentTerms" value="Net-30" /></div><div class="field"><label>Lead Days</label><input name="leadTimeDays" type="number" value="14" /></div><div class="field"><label>Rating (1–5)</label><input name="rating" type="number" step="0.1" min="1" max="5" value="4.6" /></div></div>
          <div class="modal-actions"><button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button><button type="submit" class="btn btn-primary">Save Vendor</button></div>
        </form>`);
        document.getElementById('m-cancel').onclick = closeModal;
        document.getElementById('df').onsubmit = async (e) => {
          e.preventDefault(); const fd = new FormData(e.target);
          try { await api.post('/api/vendors', Object.fromEntries(fd)); closeModal(); toast('Vendor saved!', 'ok'); renderDirectories(root, ctx, 'vendors'); }
          catch (err) { toast(err.message, 'err'); }
        };
      } else {
        openModal(`<h3>Add Master Trade</h3><form id="df">
          <div class="two-col"><div class="field"><label>CSI Code</label><input name="code" required value="04-MAS" /></div><div class="field"><label>Trade Name *</label><input name="name" required placeholder="Masonry & Brickwork" /></div></div>
          <div class="two-col"><div class="field"><label>Division</label><input name="division" value="Div 04 Masonry" /></div><div class="field"><label>Unit</label><input name="unit" value="SF" /></div></div>
          <div class="three-col"><div class="field"><label>Crew Size</label><input name="crewSize" type="number" value="4" /></div><div class="field"><label>Rate ($/hr)</label><input name="hourlyRate" type="number" value="65" /></div><div class="field"><label>Productivity</label><input name="productivity" type="number" value="22" /></div></div>
          <div class="modal-actions"><button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button><button type="submit" class="btn btn-primary">Save Trade</button></div>
        </form>`);
        document.getElementById('m-cancel').onclick = closeModal;
        document.getElementById('df').onsubmit = async (e) => {
          e.preventDefault(); const fd = new FormData(e.target);
          try { await api.post('/api/trades', Object.fromEntries(fd)); closeModal(); toast('Trade added!', 'ok'); renderDirectories(root, ctx, 'trades'); }
          catch (err) { toast(err.message, 'err'); }
        };
      }
    };
  }

  // ==================== 6. SHAREPOINT DOCUMENT HUB ====================
  async function renderSharePoint(root, ctx) {
    const { api, state, toast, openModal, closeModal } = ctx;
    const folders = ['All', '01 Drawings', '02 Quotes & Bids', '03 Contracts', '04 Site Photos', '05 Reports'];
    const activeFolder = state.spFolder || 'All';
    let docs = [];
    try {
      docs = (await api.get(`/api/sharepoint?folder=${encodeURIComponent(activeFolder)}`)).docs || [];
    } catch (e) { return showErr(root, e.message, () => renderSharePoint(root, ctx)); }

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div><h2>SharePoint Collaborative Document Hub</h2><div class="small muted">Organized team folders with AES-256-GCM encrypted uploads, version tags &amp; share tokens.</div></div>
          <button class="btn btn-primary btn-sm" id="sp-upload-btn">+ Upload Document</button>
        </div>
        <div class="filter-pills" style="margin-bottom:14px">
          ${folders.map(f => `<button class="pill ${activeFolder === f ? 'active' : ''}" data-sp-folder="${esc(f)}">${esc(f)}</button>`).join('')}
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Document Title</th><th>Folder</th><th>Version</th><th>Access</th><th>Uploaded By</th><th>Integrity</th><th>Actions</th></tr></thead>
          <tbody>
            ${docs.length === 0 ? `<tr><td colspan="7" class="muted" style="text-align:center;padding:20px">No documents in this folder yet.</td></tr>` : docs.map(d => `
              <tr>
                <td><strong>${esc(d.title)}</strong><div class="small muted mono">${esc(d.file_name || '')}</div></td>
                <td><span class="badge b-slate">${esc(d.folder)}</span></td>
                <td class="mono">${esc(d.version)}</td>
                <td><span class="badge ${d.access_level === 'Client Share' ? 'b-emerald' : (d.access_level === 'Management' ? 'b-amber' : 'b-cyan')}">${esc(d.access_level)}</span></td>
                <td class="small">${esc(d.uploaded_by_name || '')}</td>
                <td class="mono small" style="color:var(--emerald)">${d.sha256_hash ? `SHA256 ${esc(d.sha256_hash.slice(0, 8))}...` : 'Metadata'}</td>
                <td><div style="display:flex;gap:5px;flex-wrap:wrap">
                  ${d.byte_size > 0 ? `<a href="/api/sharepoint/${esc(d.id)}/file" target="_blank" rel="noopener" class="btn btn-secondary btn-sm" style="text-decoration:none">Open</a>` : ''}
                  <button class="btn btn-ghost btn-sm" data-sp-share="${esc(d.share_token || d.id)}">Copy Link</button>
                  ${['ADMIN', 'ENGINEER', 'ESTIMATOR'].includes(state.user?.role) ? `<button class="btn btn-danger btn-sm" data-sp-del="${esc(d.id)}">&times;</button>` : ''}
                </div></td>
              </tr>
            `).join('')}
          </tbody>
        </table></div>
      </div>
    `;

    root.querySelectorAll('[data-sp-folder]').forEach(b => b.onclick = () => { state.spFolder = b.dataset.spFolder; renderSharePoint(root, ctx); });
    root.querySelectorAll('[data-sp-share]').forEach(b => b.onclick = async () => {
      const link = `${location.origin}/?doc=${b.dataset.spShare}`;
      try { await navigator.clipboard.writeText(link); toast(`Share link copied: ${link}`, 'ok'); }
      catch (_) { toast(`Share link: ${link}`, 'info'); }
    });
    root.querySelectorAll('[data-sp-del]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this SharePoint document?')) return;
      try { await api.del(`/api/sharepoint/${b.dataset.spDel}`); toast('Document deleted.', 'ok'); renderSharePoint(root, ctx); }
      catch (err) { toast(err.message, 'err'); }
    });
    document.getElementById('sp-upload-btn').onclick = () => {
      openModal(`
        <h3>Upload Encrypted Document to SharePoint Hub</h3>
        <form id="sp-form">
          <div class="field"><label>Document Title *</label><input name="title" required placeholder="e.g. Level 2 Revised Drawings" /></div>
          <div class="three-col">
            <div class="field"><label>Folder</label><select name="folder">${folders.slice(1).map(f => `<option>${esc(f)}</option>`).join('')}</select></div>
            <div class="field"><label>Version</label><input name="version" value="v1.0" /></div>
            <div class="field"><label>Access</label><select name="accessLevel"><option>Team</option><option>Management</option><option>Client Share</option></select></div>
          </div>
          <div class="field"><label>File (PDF/Img/Excel/CSV ≤ 8 MB)</label><input name="file" type="file" /></div>
          <div class="modal-actions"><button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button><button type="submit" class="btn btn-primary">Encrypt &amp; Upload</button></div>
        </form>
      `);
      document.getElementById('m-cancel').onclick = closeModal;
      document.getElementById('sp-form').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const fd = new FormData(e.target);
          const up = await readFileAsB64(fd.get('file'));
          await api.post('/api/sharepoint', {
            projectId: state.activeProjectId || null,
            title: fd.get('title'), folder: fd.get('folder'),
            version: fd.get('version'), accessLevel: fd.get('accessLevel'), ...up
          });
          closeModal(); toast('Document encrypted & uploaded!', 'ok'); renderSharePoint(root, ctx);
        } catch (err) { toast(err.message, 'err'); }
      };
    };
  }

  window.BuildnestERP = {
    renderFinanceModels,
    renderQuotesVault,
    renderBidComparison,
    renderSchedule,
    renderDirectories,
    renderSharePoint
  };
})();
