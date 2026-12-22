/* Buildnest Solutions — Extended ERP Modules
 * Price Book, Site Progress & Budget vs Actuals, Client Proposal PDF,
 * Element Comments/RFIs, and 2-Point Scale Calibration helper.
 */
(function () {
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtMoney(n, cur = 'USD') {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(Number(n) || 0);
  }
  function fmtMoney2(n, cur = 'USD') {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n) || 0);
  }
  function fmtNum(n, d = 1) {
    return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  // ==================== 1. MATERIAL & RATE PRICE BOOK ====================
  async function renderPriceBook(root, ctx) {
    const { api, state, toast, openModal, closeModal, loadActiveProject, loadProjects } = ctx;
    let items = [];
    try {
      const res = await api.get('/api/price-book');
      items = res.items || [];
    } catch (err) {
      root.innerHTML = `<div class="panel"><div class="alert-err">${esc(err.message)}</div><button class="btn btn-secondary btn-sm" id="pb-retry">Retry</button></div>`;
      document.getElementById('pb-retry').onclick = () => renderPriceBook(root, ctx);
      return;
    }
    const canEdit = ['ADMIN', 'ESTIMATOR', 'PROCUREMENT'].includes(state.user?.role);
    const canApply = ['ADMIN', 'ESTIMATOR'].includes(state.user?.role) && Boolean(state.activeProjectId);
    const mult = Number(state.regionMult || 1.0);

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Centralized Material &amp; Rate Price Book</h2>
            <div class="small muted">Manage standard supplier rates and apply regional pricing directly to <strong>${esc(state.projectDetail?.project?.name || 'Active Project')}</strong> BOQ.</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <select id="pb-region" style="width:185px;padding:6px 10px;font-size:12px" aria-label="Regional Multiplier">
              <option value="1.0" ${mult === 1.0 ? 'selected' : ''}>Standard Market (1.00&times;)</option>
              <option value="1.18" ${mult === 1.18 ? 'selected' : ''}>Tier-1 Metro / Peak (1.18&times;)</option>
              <option value="0.90" ${mult === 0.90 ? 'selected' : ''}>Regional / Rural (0.90&times;)</option>
            </select>
            ${canEdit ? `<button class="btn btn-primary btn-sm" id="pb-add-btn">+ Add Rate SKU</button>` : ''}
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>SKU</th><th>Material / Spec</th><th>Category</th><th>Base Rate</th><th>Effective Rate</th><th>Wastage</th><th>Supplier</th><th>Actions</th></tr>
            </thead>
            <tbody>
              ${items.length === 0 ? `<tr><td colspan="8" class="muted" style="text-align:center;padding:20px">No price book items yet.</td></tr>` : items.map(it => `
                <tr>
                  <td class="mono" style="color:var(--cyan)">${esc(it.sku_code)}</td>
                  <td><strong>${esc(it.name)}</strong></td>
                  <td><span class="badge b-slate">${esc(it.category)}</span></td>
                  <td class="mono">${fmtMoney2(it.base_rate)}/${esc(it.unit)}</td>
                  <td class="mono" style="color:var(--emerald)"><strong>${fmtMoney2(it.base_rate * mult)}/${esc(it.unit)}</strong></td>
                  <td class="mono">${it.wastage_pct}%</td>
                  <td class="small muted">${esc(it.supplier || '')}</td>
                  <td>
                    <div style="display:flex;gap:5px;flex-wrap:wrap">
                      ${canApply ? `<button class="btn btn-secondary btn-sm" data-pb-apply="${esc(it.id)}">Apply to BOQ</button>` : ''}
                      ${canEdit ? `<button class="btn btn-ghost btn-sm" data-pb-edit="${esc(it.id)}">Edit</button>` : ''}
                      ${['ADMIN', 'ESTIMATOR'].includes(state.user?.role) ? `<button class="btn btn-danger btn-sm" data-pb-del="${esc(it.id)}">&times;</button>` : ''}
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('pb-region').onchange = (e) => {
      state.regionMult = Number(e.target.value) || 1.0;
      renderPriceBook(root, ctx);
    };
    const addBtn = document.getElementById('pb-add-btn');
    if (addBtn) {
      addBtn.onclick = () => {
        openModal(`
          <h3>Add Material Rate SKU</h3>
          <form id="pb-new-form">
            <div class="two-col">
              <div class="field"><label>SKU Code</label><input name="skuCode" required placeholder="CON-5000-CF" /></div>
              <div class="field"><label>Category</label>
                <select name="category"><option>wall</option><option>slab</option><option>beam</option><option>column</option><option>finish</option><option>door</option><option>window</option><option>plumbing</option><option>hvac</option><option>electrical</option><option>roof</option></select>
              </div>
            </div>
            <div class="field"><label>Material Name *</label><input name="name" required placeholder="e.g. 5000 PSI High-Strength Concrete" /></div>
            <div class="three-col">
              <div class="field"><label>Unit</label><input name="unit" value="CF" /></div>
              <div class="field"><label>Base Rate ($)</label><input name="baseRate" type="number" step="0.01" min="0" value="14.50" /></div>
              <div class="field"><label>Wastage %</label><input name="wastagePct" type="number" step="0.5" min="0" max="50" value="6" /></div>
            </div>
            <div class="field"><label>Preferred Supplier</label><input name="supplier" placeholder="Apex Supply Co" /></div>
            <div class="modal-actions">
              <button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button>
              <button type="submit" class="btn btn-primary">Save SKU</button>
            </div>
          </form>
        `);
        document.getElementById('m-cancel').onclick = closeModal;
        document.getElementById('pb-new-form').onsubmit = async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          try {
            await api.post('/api/price-book', {
              skuCode: fd.get('skuCode'), category: fd.get('category'), name: fd.get('name'),
              unit: fd.get('unit'), baseRate: Number(fd.get('baseRate')),
              wastagePct: Number(fd.get('wastagePct')), supplier: fd.get('supplier')
            });
            closeModal();
            toast('Added Price Book SKU!', 'ok');
            renderPriceBook(root, ctx);
          } catch (err) { toast(err.message, 'err'); }
        };
      };
    }

    root.querySelectorAll('[data-pb-apply]').forEach(b => b.onclick = async () => {
      try {
        const res = await api.post(`/api/price-book/${b.dataset.pbApply}/apply`, {
          projectId: state.activeProjectId,
          regionMultiplier: mult
        });
        await loadActiveProject(false);
        await loadProjects(false);
        toast(`Applied $${res.effectiveRate} to ${res.updatedCount} matching element(s)!`, 'ok');
      } catch (err) { toast(err.message, 'err'); }
    });

    root.querySelectorAll('[data-pb-edit]').forEach(b => b.onclick = () => {
      const it = items.find(x => x.id === b.dataset.pbEdit);
      if (!it) return;
      openModal(`
        <h3>Edit Rate — ${esc(it.sku_code)}</h3>
        <form id="pb-edit-form">
          <div class="two-col">
            <div class="field"><label>Base Rate ($/${esc(it.unit)})</label><input name="baseRate" type="number" step="0.01" value="${it.base_rate}" /></div>
            <div class="field"><label>Wastage %</label><input name="wastagePct" type="number" step="0.5" value="${it.wastage_pct}" /></div>
          </div>
          <div class="field"><label>Supplier</label><input name="supplier" value="${esc(it.supplier || '')}" /></div>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary">Update Rate</button>
          </div>
        </form>
      `);
      document.getElementById('m-cancel').onclick = closeModal;
      document.getElementById('pb-edit-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await api.patch(`/api/price-book/${it.id}`, {
            baseRate: Number(fd.get('baseRate')),
            wastagePct: Number(fd.get('wastagePct')),
            supplier: fd.get('supplier')
          });
          closeModal();
          toast('Price Book rate updated!', 'ok');
          renderPriceBook(root, ctx);
        } catch (err) { toast(err.message, 'err'); }
      };
    });

    root.querySelectorAll('[data-pb-del]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this Price Book SKU?')) return;
      try {
        await api.del(`/api/price-book/${b.dataset.pbDel}`);
        toast('SKU removed.', 'ok');
        renderPriceBook(root, ctx);
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  // ==================== 2. SITE PROGRESS & BUDGET VS ACTUALS ====================
  async function renderSiteFinance(root, ctx) {
    const { api, state, toast, openModal, closeModal } = ctx;
    const project = state.projectDetail?.project;
    if (!project) { root.innerHTML = '<div class="panel">Select or create a project first.</div>'; return; }

    let data;
    try {
      data = await api.get(`/api/projects/${project.id}/site-logs`);
    } catch (err) {
      root.innerHTML = `<div class="panel"><div class="alert-err">${esc(err.message)}</div><button class="btn btn-secondary btn-sm" id="sl-retry">Retry</button></div>`;
      document.getElementById('sl-retry').onclick = () => renderSiteFinance(root, ctx);
      return;
    }

    const budget = Number(project.estimateTotal) || 1;
    const actual = Number(data.summary.actualTotal) || 0;
    const variance = budget - actual;
    const pctUsed = Math.min(100, Math.round((actual / budget) * 100));
    const canLog = ['ADMIN', 'ENGINEER', 'ESTIMATOR', 'PROCUREMENT'].includes(state.user?.role);

    root.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">Approved Budget (BOQ)</div><div class="kpi-value mono">${fmtMoney(budget)}</div><div class="kpi-sub">${esc(project.code)} &bull; ${esc(project.status)}</div></div>
        <div class="kpi-card"><div class="kpi-label">Actual + PO Committed</div><div class="kpi-value mono" style="color:var(--amber)">${fmtMoney(actual)}</div><div class="kpi-sub">${pctUsed}% of project budget</div></div>
        <div class="kpi-card"><div class="kpi-label">Remaining Variance</div><div class="kpi-value mono" style="color:${variance >= 0 ? 'var(--emerald)' : 'var(--rose)'}">${fmtMoney(variance)}</div><div class="kpi-sub">${variance >= 0 ? 'Under budget' : 'Over budget alert'}</div></div>
        <div class="kpi-card"><div class="kpi-label">Avg Phase Completion</div><div class="kpi-value mono" style="color:var(--cyan)">${data.summary.avgProgress}%</div><div class="kpi-sub">${data.logs.length} encrypted field log(s)</div></div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>Budget vs Actual Spend Breakdown</h3><span class="badge b-emerald">Live SQL</span></div>
        <div class="bar-row">
          <div class="bar-row-top"><span>Approved BOQ Budget</span><strong class="mono">${fmtMoney(budget)}</strong></div>
          <div class="bar-track"><div class="bar-fill" style="width:100%"></div></div>
        </div>
        <div class="bar-row">
          <div class="bar-row-top"><span>PO Committed Materials</span><strong class="mono">${fmtMoney(data.summary.poCommitted)}</strong></div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, data.summary.poCommitted / budget * 100).toFixed(1)}%;background:linear-gradient(90deg,#f59e0b,#fbbf24)"></div></div>
        </div>
        <div class="bar-row">
          <div class="bar-row-top"><span>Logged Field Expenses</span><strong class="mono">${fmtMoney(data.summary.loggedSpend)}</strong></div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, data.summary.loggedSpend / budget * 100).toFixed(1)}%;background:linear-gradient(90deg,#10b981,#34d399)"></div></div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div><h3>Daily Site Progress &amp; Expense Logs</h3><span class="small muted">Field notes encrypted at rest (AES-256-GCM)</span></div>
          ${canLog ? `<button class="btn btn-primary btn-sm" id="sl-add-btn">+ Log Site Progress</button>` : ''}
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Date</th><th>Phase</th><th>Weather</th><th>Crew</th><th>Progress</th><th>Expense</th><th>Field Notes (Encrypted)</th><th></th></tr></thead>
            <tbody>
              ${data.logs.length === 0 ? `<tr><td colspan="8" class="muted" style="text-align:center;padding:20px">No site logs recorded for this project yet.</td></tr>` : data.logs.map(l => `
                <tr>
                  <td class="mono small">${esc(l.logDate)}</td>
                  <td><strong>${esc(l.phaseName)}</strong></td>
                  <td class="small muted">${esc(l.weather)}</td>
                  <td class="mono">${l.crewSize}</td>
                  <td class="mono" style="color:var(--cyan)">${l.progressPct}%</td>
                  <td class="mono"><strong>${fmtMoney2(l.expenseAmount)}</strong></td>
                  <td class="small">&#128274; ${esc(l.notes || '')}</td>
                  <td>${['ADMIN', 'ENGINEER'].includes(state.user?.role) ? `<button class="btn btn-danger btn-sm" data-sl-del="${esc(l.id)}">&times;</button>` : ''}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    const addBtn = document.getElementById('sl-add-btn');
    if (addBtn) {
      addBtn.onclick = () => {
        openModal(`
          <h3>Log Daily Site Progress &amp; Expense</h3>
          <form id="sl-form">
            <div class="two-col">
              <div class="field"><label>Date</label><input name="logDate" type="date" value="${new Date().toISOString().slice(0, 10)}" /></div>
              <div class="field"><label>Phase / Work Package *</label><input name="phaseName" required placeholder="e.g. L3 Electrical Rough-In" /></div>
            </div>
            <div class="two-col">
              <div class="field"><label>Weather</label><input name="weather" value="Clear" /></div>
              <div class="field"><label>Crew Size</label><input name="crewSize" type="number" min="0" value="10" /></div>
            </div>
            <div class="two-col">
              <div class="field"><label>Phase Progress (%)</label><input name="progressPct" type="number" min="0" max="100" value="50" /></div>
              <div class="field"><label>Daily Expense ($)</label><input name="expenseAmount" type="number" min="0" step="10" value="2500" /></div>
            </div>
            <div class="field"><label>Field Notes (AES-256 Encrypted)</label><textarea name="notes" rows="2" placeholder="Inspections, deliveries, blockers..."></textarea></div>
            <div class="modal-actions">
              <button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button>
              <button type="submit" class="btn btn-primary">Save Encrypted Log</button>
            </div>
          </form>
        `);
        document.getElementById('m-cancel').onclick = closeModal;
        document.getElementById('sl-form').onsubmit = async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          try {
            await api.post(`/api/projects/${project.id}/site-logs`, {
              logDate: fd.get('logDate'), phaseName: fd.get('phaseName'),
              weather: fd.get('weather'), crewSize: Number(fd.get('crewSize')),
              progressPct: Number(fd.get('progressPct')), expenseAmount: Number(fd.get('expenseAmount')),
              notes: fd.get('notes')
            });
            closeModal();
            toast('Daily site log saved & encrypted!', 'ok');
            renderSiteFinance(root, ctx);
          } catch (err) { toast(err.message, 'err'); }
        };
      };
    }

    root.querySelectorAll('[data-sl-del]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this site progress log?')) return;
      try {
        await api.del(`/api/site-logs/${b.dataset.slDel}`);
        toast('Log deleted.', 'ok');
        renderSiteFinance(root, ctx);
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  // ==================== 3. PINNED COMMENTS / RFIs FOR 2D & 3D ====================
  async function loadElementComments(container, ctx, projectId, elementId) {
    if (!container || !projectId || !elementId) return;
    const { api, state, toast } = ctx;
    const canPost = ['ADMIN', 'ESTIMATOR', 'ENGINEER', 'PROCUREMENT'].includes(state.user?.role);
    try {
      const res = await api.get(`/api/projects/${projectId}/comments?elementId=${encodeURIComponent(elementId)}`);
      const list = res.comments || [];
      container.innerHTML = `
        <hr style="border:0;border-top:1px solid var(--border);margin:12px 0" />
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
          <strong style="font-size:12px;color:var(--cyan);text-transform:uppercase;letter-spacing:0.06em">Comments &amp; RFIs (${list.length})</strong>
          <span class="small muted">&#128274; Encrypted</span>
        </div>
        ${list.map(c => `
          <div style="background:rgba(2,9,38,0.65);border:1px solid ${c.kind === 'rfi' && c.status === 'open' ? 'rgba(245,158,11,0.45)' : 'var(--border)'};border-radius:8px;padding:7px 9px;margin-bottom:6px">
            <div style="display:flex;justify-content:space-between;gap:6px;font-size:11px;margin-bottom:2px">
              <strong>${esc(c.userName)} <span class="muted">(${esc(c.userRole)})</span></strong>
              <span class="badge ${c.status === 'resolved' ? 'b-emerald' : (c.kind === 'rfi' ? 'b-amber' : 'b-cyan')}" style="padding:1px 6px;font-size:10px">${esc(c.kind === 'rfi' ? (c.status === 'resolved' ? 'RFI Resolved' : 'Open RFI') : c.status)}</span>
            </div>
            <div class="small" style="color:var(--text-primary)">${esc(c.body)}</div>
            ${canPost ? `<div style="margin-top:4px;display:flex;gap:6px">
              <button type="button" class="btn btn-ghost btn-sm" style="padding:2px 6px;font-size:10px" data-cm-toggle="${esc(c.id)}" data-next="${c.status === 'resolved' ? 'open' : 'resolved'}">${c.status === 'resolved' ? 'Reopen' : 'Mark Resolved'}</button>
            </div>` : ''}
          </div>
        `).join('') || `<div class="small muted" style="margin-bottom:8px">No comments or RFIs pinned to this element yet.</div>`}
        ${canPost ? `
        <form id="cm-add-form" style="margin-top:6px">
          <div style="display:flex;gap:6px;margin-bottom:6px">
            <select name="kind" style="width:96px;padding:5px 7px;font-size:12px"><option value="comment">Note</option><option value="rfi">RFI</option></select>
            <input name="body" required placeholder="Pin note or RFI..." style="padding:5px 8px;font-size:12px" />
          </div>
          <button type="submit" class="btn btn-secondary btn-sm btn-block">Post Encrypted Note / RFI</button>
        </form>` : ''}
      `;

      container.querySelectorAll('[data-cm-toggle]').forEach(b => b.onclick = async () => {
        try {
          await api.patch(`/api/comments/${b.dataset.cmToggle}`, { status: b.dataset.next });
          loadElementComments(container, ctx, projectId, elementId);
        } catch (err) { toast(err.message, 'err'); }
      });
      const form = container.querySelector('#cm-add-form');
      if (form) form.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        try {
          await api.post(`/api/projects/${projectId}/comments`, {
            elementId, kind: fd.get('kind'), body: fd.get('body')
          });
          toast('Pinned encrypted note!', 'ok');
          loadElementComments(container, ctx, projectId, elementId);
        } catch (err) { toast(err.message, 'err'); }
      };
    } catch (_) {
      container.innerHTML = '';
    }
  }

  // ==================== 4. BRANDED CLIENT PROPOSAL PDF PREVIEW ====================
  function openProposalModal(project, boq, ctx) {
    const { openModal, closeModal } = ctx;
    const total = boq.summary.grandTotal;
    openModal(`
      <div id="proposal-doc" style="color:var(--text-primary)">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;border-bottom:1px solid var(--border-strong);padding-bottom:12px;margin-bottom:14px">
          <div style="display:flex;align-items:center;gap:12px">
            <img src="/assets/logo.jpg" alt="Buildnest Solutions" style="width:52px;height:52px;border-radius:10px;border:1px solid var(--border-strong)" />
            <div>
              <div style="font-weight:800;font-size:17px;letter-spacing:0.04em">BUILDNEST SOLUTIONS</div>
              <div class="small" style="color:var(--cyan)">Construction Proposal &amp; Cost Summary</div>
            </div>
          </div>
          <div style="text-align:right" class="small muted mono">
            <div>${esc(project.code)}</div>
            <div>${new Date().toISOString().slice(0, 10)}</div>
          </div>
        </div>
        <div class="two-col" style="margin-bottom:12px;font-size:12.5px">
          <div><span class="muted">Project:</span> <strong>${esc(project.name)}</strong><br/><span class="muted">Location:</span> ${esc(project.location)}</div>
          <div><span class="muted">Prepared For:</span> <strong>${esc(project.clientName)}</strong><br/><span class="muted">Estimate Basis:</span> ${esc(boq.scenarioLabel)}</div>
        </div>
        <div class="table-wrap" style="margin-bottom:12px">
          <table>
            <thead><tr><th>Discipline / Trade</th><th>Items</th><th>Material</th><th>Labour</th><th>Subtotal</th></tr></thead>
            <tbody>
              ${boq.byDiscipline.map(d => `
                <tr>
                  <td><strong>${esc(d.discipline)}</strong></td>
                  <td class="mono">${d.count}</td>
                  <td class="mono">${fmtMoney2(d.material)}</td>
                  <td class="mono">${fmtMoney2(d.labour)}</td>
                  <td class="mono"><strong>${fmtMoney2(d.total)}</strong></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        <div class="qty-row"><span>Direct Material + Labour</span><strong class="mono">${fmtMoney2(boq.summary.totalMaterial + boq.summary.totalLabour)}</strong></div>
        <div class="qty-row"><span>Equipment, Transport &amp; Overheads</span><strong class="mono">${fmtMoney2(boq.summary.equipmentCost + boq.summary.transportCost + boq.summary.overheadCost)}</strong></div>
        <div class="qty-row"><span>Contractor Margin &amp; Applicable Tax</span><strong class="mono">${fmtMoney2(boq.summary.profitCost + boq.summary.taxCost)}</strong></div>
        <div class="qty-row" style="border-color:var(--cyan);background:rgba(41,197,246,0.12)"><strong style="font-size:15px">TOTAL PROPOSAL BID</strong><strong class="mono" style="font-size:18px;color:var(--cyan)">${fmtMoney2(total)}</strong></div>

        <div class="small muted" style="margin-top:12px">
          <strong>Suggested Payment Milestones:</strong> 20% Mobilization (${fmtMoney(total * 0.2)}) &bull; 35% Structural (${fmtMoney(total * 0.35)}) &bull; 30% MEP/Finishes (${fmtMoney(total * 0.3)}) &bull; 15% Handover (${fmtMoney(total * 0.15)})
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:20px;padding-top:14px;border-top:1px dashed var(--border)">
          <div class="small muted">Client Authorized Signature &amp; Date</div>
          <div class="small muted">Buildnest Solutions Principal &amp; Date</div>
        </div>
      </div>
      <div class="modal-actions no-print">
        <button type="button" class="btn btn-ghost" id="m-cancel">Close</button>
        <button type="button" class="btn btn-primary" id="m-print-prop">Print / Save as PDF</button>
      </div>
    `);
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('m-print-prop').onclick = async () => {
      if (ctx.calc && ctx.calc.printBrandedPDF) {
        await ctx.calc.printBrandedPDF(project, boq, 'proposal');
      } else {
        window.print();
      }
    };
  }

  // ==================== 5. STOCK-LENGTH CUT-LIST OPTIMIZER ====================
  function renderCutListPanel(container, ctx) {
    if (!container || !window.TakeoffTools) return;
    const { state, toast } = ctx;
    const defaultCuts = state.cutListText || '9.5, 9.5, 7.2, 6.8, 5.4, 5.4, 4.5, 3.8, 3.2, 8.0, 4.0, 6.0';
    const defaultStock = Number(state.cutStockLen) || 12;

    container.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Stock-Length Cut-List &amp; Waste Optimizer</h2>
            <div class="small muted">First-Fit Decreasing (FFD) bin packing for steel studs, rebar, lumber &amp; copper pipes</div>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="cl-load-prj">Load Project Lengths</button>
        </div>
        <div class="two-col" style="align-items:end">
          <div class="field"><label>Required Cut Lengths (ft, comma-separated)</label><input id="cl-cuts" type="text" value="${esc(defaultCuts)}" /></div>
          <div style="display:grid;grid-template-columns:1fr auto;gap:8px;align-items:end">
            <div class="field"><label>Stock Bar Length</label>
              <select id="cl-stock">
                ${[8, 10, 12, 16, 20, 24].map(len => `<option value="${len}" ${defaultStock === len ? 'selected' : ''}>${len} ft stock</option>`).join('')}
              </select>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="cl-run" style="height:40px;margin-bottom:14px">Optimize</button>
          </div>
        </div>
        <div id="cl-output"></div>
      </div>
    `;

    const drawOut = () => {
      const raw = document.getElementById('cl-cuts').value;
      const stockLen = Number(document.getElementById('cl-stock').value) || 12;
      state.cutListText = raw;
      state.cutStockLen = stockLen;
      const nums = raw.split(/[\s,;]+/).map(Number).filter(n => Number.isFinite(n) && n > 0);
      const res = window.TakeoffTools.optimizeCutList(nums, stockLen, 0.02);
      const colors = ['#29c5f6', '#1e6de2', '#10b981', '#f59e0b', '#8b5cf6', '#06b6d4'];
      const out = document.getElementById('cl-output');
      out.innerHTML = `
        <div class="four-col" style="margin:8px 0 12px">
          <div class="qty-row"><span>Stock Bars Needed</span><strong class="mono" style="color:var(--cyan)">${res.bars.length} pcs</strong></div>
          <div class="qty-row"><span>Total Cut Length</span><strong class="mono">${res.totalCut} ft</strong></div>
          <div class="qty-row"><span>Offcut Waste</span><strong class="mono" style="color:var(--amber)">${res.totalWaste} ft</strong></div>
          <div class="qty-row"><span>Material Efficiency</span><strong class="mono" style="color:var(--emerald)">${res.efficiencyPct}%</strong></div>
        </div>
        ${res.oversized.length ? `<div class="alert-err">Cuts longer than ${res.stockLen} ft stock (pick larger stock): ${res.oversized.join(', ')} ft</div>` : ''}
        ${res.bars.slice(0, 14).map((bar, bi) => `
          <div style="margin-bottom:7px">
            <div class="small muted mono" style="display:flex;justify-content:space-between;margin-bottom:2px">
              <span>Bar #${bi + 1} (${bar.stockLen} ft)</span>
              <span>Offcut: ${bar.remaining.toFixed(2)} ft</span>
            </div>
            <div style="display:flex;height:20px;border-radius:6px;overflow:hidden;background:rgba(2,9,38,0.85);border:1px solid var(--border)">
              ${bar.cuts.map((c, ci) => `<div title="${c} ft" style="width:${(c / bar.stockLen * 100).toFixed(2)}%;background:${colors[(bi + ci) % colors.length]};display:grid;place-items:center;font-size:10px;font-weight:700;color:#020926;border-right:1px solid #020926">${c}</div>`).join('')}
            </div>
          </div>
        `).join('')}
        ${res.bars.length > 14 ? `<div class="small muted">+ ${res.bars.length - 14} more bars optimized.</div>` : ''}
      `;
    };

    document.getElementById('cl-run').onclick = drawOut;
    document.getElementById('cl-stock').onchange = drawOut;
    document.getElementById('cl-load-prj').onclick = () => {
      const els = state.projectDetail?.elements || [];
      const lens = els
        .filter(e => ['beam', 'plumbing', 'hvac', 'electrical', 'wall'].includes(e.category))
        .flatMap(e => {
          const total = Math.max(Number(e.dim_w) || 0, Number(e.dim_d) || 0);
          const chunks = [];
          let rem = Math.min(total, 48);
          while (rem > 10) { chunks.push(10); rem -= 10; }
          if (rem > 0.5) chunks.push(+rem.toFixed(1));
          return chunks;
        }).slice(0, 28);
      if (!lens.length) return toast('No linear elements in active project.', 'info');
      document.getElementById('cl-cuts').value = lens.join(', ');
      drawOut();
      toast(`Loaded ${lens.length} linear cut pieces from active project!`, 'ok');
    };
    drawOut();
  }

  // ==================== 6. CUSTOM ASSEMBLY BUILDER MODAL ====================
  function openNewAssemblyModal(ctx, onDone) {
    const { api, openModal, closeModal, toast } = ctx;
    openModal(`
      <h3>Create Custom Construction Assembly</h3>
      <p class="small muted">Define a reusable material recipe once and calculate purchase quantities across all projects.</p>
      <form id="asm-build-form">
        <div class="field"><label>Assembly Name *</label><input name="name" required placeholder="e.g. Interior STC-55 Sound Wall" /></div>
        <div class="two-col">
          <div class="field"><label>Category</label><select name="category"><option>Interior Walls</option><option>Exterior Envelope</option><option>Structural Framing</option><option>Architectural Finishes</option><option>Plumbing</option><option>HVAC</option><option>Electrical</option></select></div>
          <div class="field"><label>Base Unit</label><select name="baseUnit"><option>LF</option><option>SF</option><option>CF</option><option>EA</option></select></div>
        </div>
        <div class="field"><label>Description</label><input name="description" placeholder="Materials converted per measured unit..." /></div>
        <div class="small" style="color:var(--cyan);font-weight:700;margin:8px 0 6px">Material Components</div>
        <div id="asm-comp-rows">
          <div style="display:grid;grid-template-columns:2fr 1fr 1fr 1fr;gap:6px;margin-bottom:6px" class="asm-comp">
            <input placeholder="Material name" value='3-5/8" Metal Stud (10ft)' />
            <input type="number" step="0.01" placeholder="Factor" value="0.78" />
            <input placeholder="Unit" value="EA" />
            <input type="number" step="0.01" placeholder="Rate $" value="9.20" />
          </div>
          <div style="display:grid;grid-template-columns:2fr 1fr 1fr 1fr;gap:6px;margin-bottom:6px" class="asm-comp">
            <input placeholder="Material name" value='5/8" Acoustic Drywall' />
            <input type="number" step="0.01" placeholder="Factor" value="20" />
            <input placeholder="Unit" value="SF" />
            <input type="number" step="0.01" placeholder="Rate $" value="0.75" />
          </div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="asm-add-row">+ Add Component Row</button>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Save Assembly to SQL</button>
        </div>
      </form>
    `);
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('asm-add-row').onclick = () => {
      const wrap = document.getElementById('asm-comp-rows');
      const div = document.createElement('div');
      div.className = 'asm-comp';
      div.style.cssText = 'display:grid;grid-template-columns:2fr 1fr 1fr 1fr;gap:6px;margin-bottom:6px';
      div.innerHTML = `<input placeholder="Material name" /><input type="number" step="0.01" value="1" /><input value="EA" /><input type="number" step="0.01" value="5" />`;
      wrap.appendChild(div);
    };
    document.getElementById('asm-build-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const items = [...document.querySelectorAll('.asm-comp')].map((row, idx) => {
        const inputs = row.querySelectorAll('input');
        const n = inputs[0].value.trim();
        if (!n) return null;
        return { name: n, sku: `CUST-${idx + 1}`, factor: Number(inputs[1].value) || 1, unit: inputs[2].value.trim() || 'EA', rate: Number(inputs[3].value) || 0, wastage: 6 };
      }).filter(Boolean);
      try {
        await api.post('/api/assemblies', {
          name: fd.get('name'), category: fd.get('category'), baseUnit: fd.get('baseUnit'),
          description: fd.get('description'), items
        });
        closeModal();
        toast('Custom assembly saved to SQL!', 'ok');
        if (onDone) onDone();
      } catch (err) { toast(err.message, 'err'); }
    };
  }

  // ==================== 7. AI ANOMALY & QA CHECKER MODAL ====================
  async function openQACheckerModal(projectId, ctx) {
    const { api, openModal, closeModal, onJumpElement } = ctx;
    if (!projectId) return;
    try {
      const qa = await api.get(`/api/projects/${projectId}/qa-check`);
      const badgeCls = qa.score >= 85 ? 'b-emerald' : (qa.score >= 65 ? 'b-amber' : 'b-rose');
      openModal(`
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
          <h3 style="margin:0">AI Takeoff QA &amp; Anomaly Checker</h3>
          <span class="badge ${badgeCls}" style="font-size:13px">Score: ${qa.score}/100</span>
        </div>
        <p class="small muted">Scanned <strong>${qa.totalElements}</strong> source-linked elements for flagged items, low confidence (&lt;92%), zero rates, high waste (&gt;15%), and missing openings.</p>
        <div style="max-height:320px;overflow-y:auto">
          ${qa.issues.length === 0 ? `<div class="qty-row"><strong>Zero anomalies detected — Ready for BOQ approval!</strong><span class="badge b-emerald">PASS</span></div>` : qa.issues.map(it => `
            <div class="qty-row" style="gap:10px;align-items:center">
              <div style="min-width:0">
                <strong class="mono" style="color:var(--cyan)">${esc(it.code)}</strong> &bull; <span class="small">${esc(it.name)}</span>
                <div class="small muted">${esc(it.reason)}</div>
              </div>
              <div style="display:flex;gap:6px;align-items:center;flex-shrink:0">
                <span class="badge ${it.severity === 'high' ? 'b-rose' : (it.severity === 'medium' ? 'b-amber' : 'b-slate')}">${esc(it.severity)}</span>
                ${it.elementId ? `<button type="button" class="btn btn-secondary btn-sm" data-qa-jump="${esc(it.elementId)}">Inspect</button>` : ''}
              </div>
            </div>
          `).join('')}
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-primary" id="m-cancel">Close</button>
        </div>
      `);
      document.getElementById('m-cancel').onclick = closeModal;
      document.querySelectorAll('[data-qa-jump]').forEach(b => b.onclick = () => {
        closeModal();
        if (onJumpElement) onJumpElement(b.dataset.qaJump);
      });
    } catch (err) {
      ctx.toast(err.message, 'err');
    }
  }

  window.BuildnestModules = {
    renderPriceBook,
    renderSiteFinance,
    loadElementComments,
    openProposalModal,
    renderCutListPanel,
    openNewAssemblyModal,
    openQACheckerModal
  };
})();
