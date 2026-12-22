/* Buildnest Solutions — Complete SPA Controller */
(function () {
  const api = window.BuildnestAPI;
  const calc = window.CalcEngine;

  const state = {
    user: null,
    route: 'dashboard',
    projects: [],
    activeProjectId: null,
    projectDetail: null, // { project, sheets, elements, assemblies }
    selectedSheetId: null,
    selectedElementId: null,
    statusFilter: 'All',
    scenario: 'average',
    viewer2d: null,
    studio3d: null,
    exploded3d: false,
    renderMode3d: 'shaded',
    floorFilter3d: 'all',
    nlAnswer: null,
    calcState: { length: 20, width: 15, wastage: 10, rate: 3.5, selectedAssemblyId: 'asm_stud_ext', asmQty: 120 },
    disciplineVis: new Set([
      'Structural Framing', 'Exterior Envelope', 'Interior Walls',
      'Doors & Windows', 'Plumbing', 'Electrical', 'HVAC', 'Architectural Finishes'
    ])
  };

  const DISCIPLINE_COLORS = {
    'Structural Framing': '#38bdf8',
    'Exterior Envelope': '#334e7a',
    'Interior Walls': '#52739e',
    'Doors & Windows': '#f59e0b',
    'Plumbing': '#06b6d4',
    'HVAC': '#22c55e',
    'Electrical': '#facc15',
    'Architectural Finishes': '#1f4e5f'
  };

  const PO_STAGES = [
    'Takeoff Approved', 'RFQ Generated', 'Sent to Vendors', 'Vendor Comparison',
    'Management Approval', 'PO Generated', 'Shipment Tracked', 'Materials Verified',
    'Invoice Reconciled', 'Budget Updated'
  ];

  // Safe HTML escaping against XSS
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

  function statusBadge(status) {
    const s = String(status || '').toLowerCase();
    if (s === 'won' || s === 'verified' || s === 'budget updated') return `<span class="badge b-emerald">${esc(status)}</span>`;
    if (s === 'in review' || s === 'management approval' || s === 'vendor comparison') return `<span class="badge b-amber">${esc(status)}</span>`;
    if (s === 'flagged') return `<span class="badge b-rose">${esc(status)}</span>`;
    if (s === 'ai drafted' || s === 'ai_detected') return `<span class="badge b-cyan">${esc(status === 'ai_detected' ? 'AI Detected' : status)}</span>`;
    return `<span class="badge b-slate">${esc(status)}</span>`;
  }

  function toast(msg, type = 'info') {
    const root = document.getElementById('toast-root');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(() => { el.remove(); }, 3800);
  }

  function openModal(html) {
    const root = document.getElementById('modal-root');
    root.innerHTML = `<div class="modal">${html}</div>`;
    root.classList.remove('hidden');
  }
  function closeModal() {
    const root = document.getElementById('modal-root');
    root.classList.add('hidden');
    root.innerHTML = '';
  }

  function cleanupViewers() {
    if (state.viewer2d) { state.viewer2d.destroy(); state.viewer2d = null; }
    if (state.studio3d) { state.studio3d.destroy(); state.studio3d = null; }
  }

  // ==================== AUTHENTICATION ====================
  function showAuth() {
    cleanupViewers();
    api.disconnectEvents();
    document.getElementById('app-view').classList.add('hidden');
    document.getElementById('auth-view').classList.remove('hidden');
  }

  function showApp() {
    document.getElementById('auth-view').classList.add('hidden');
    document.getElementById('app-view').classList.remove('hidden');
    document.getElementById('sb-name').textContent = state.user.fullName;
    document.getElementById('sb-role').textContent = state.user.role;
    const av = document.getElementById('sb-avatar');
    av.textContent = (state.user.fullName || 'U').charAt(0).toUpperCase();
    av.style.background = state.user.avatarColor || '#29c5f6';

    api.connectEvents({
      connected: () => {
        const st = document.getElementById('sse-status');
        if (st) st.textContent = 'SQL Live • Encrypted';
      },
      project_updated: async (d) => {
        try {
          toast(`Live sync: ${d.by || 'Teammate'} updated project data`, 'ok');
          await loadProjects(true);
          if (state.activeProjectId) await loadActiveProject(d.projectId !== state.activeProjectId);
          renderCurrentRoute(true);
        } catch (_) {}
      },
      elements_changed: async (d) => {
        try {
          toast(`Live 3D/BOQ sync by ${d.by || 'Teammate'}`, 'ok');
          await loadProjects(false);
          if (d.projectId === state.activeProjectId) {
            await loadActiveProject(false);
            if (state.studio3d) state.studio3d.setElements(state.projectDetail.elements);
            if (state.viewer2d) {
              const sh = state.projectDetail.sheets.find(s => s.id === state.selectedSheetId) || state.projectDetail.sheets[0];
              state.viewer2d.setData(sh, state.projectDetail.elements);
            }
            if (['boq', 'dashboard', 'calculator'].includes(state.route)) renderCurrentRoute(true);
          }
        } catch (_) {}
      },
      procurement_updated: (d) => {
        toast(`Procurement updated by ${d.by || 'Teammate'}`, 'ok');
        if (state.route === 'procurement') renderCurrentRoute(true);
      }
    });
  }

  async function loadProjects(selectDefault = true) {
    const res = await api.get('/api/projects');
    state.projects = res.projects || [];
    const sel = document.getElementById('global-project-select');
    if (state.projects.length === 0) {
      sel.innerHTML = '<option value="">No projects yet</option>';
      state.activeProjectId = null;
      state.projectDetail = null;
      return;
    }
    sel.innerHTML = state.projects.map(p => `<option value="${esc(p.id)}">${esc(p.code)} — ${esc(p.name)}</option>`).join('');
    if (selectDefault && (!state.activeProjectId || !state.projects.some(p => p.id === state.activeProjectId))) {
      state.activeProjectId = state.projects[0]?.id || null;
    }
    if (state.activeProjectId && state.projects.some(p => p.id === state.activeProjectId)) {
      sel.value = state.activeProjectId;
    } else {
      state.activeProjectId = state.projects[0]?.id || null;
      sel.value = state.activeProjectId || '';
    }
  }

  async function loadActiveProject(resetSelection = true) {
    if (!state.activeProjectId) { state.projectDetail = null; return; }
    state.projectDetail = await api.get(`/api/projects/${state.activeProjectId}`);
    if (resetSelection) {
      state.selectedSheetId = state.projectDetail.sheets[0]?.id || null;
      state.selectedElementId = state.projectDetail.elements[0]?.id || null;
      state.floorFilter3d = 'all';
      state.nlAnswer = null;
    }
    state.scenario = state.projectDetail.project.costParams?.scenario || state.scenario;
  }

  function closeDrawer() {
    document.querySelector('.sidebar')?.classList.remove('open');
    document.getElementById('sidebar-backdrop')?.classList.add('hidden');
  }
  function openDrawer() {
    document.querySelector('.sidebar')?.classList.add('open');
    document.getElementById('sidebar-backdrop')?.classList.remove('hidden');
  }

  function navigate(route) {
    state.route = route;
    closeDrawer();
    document.querySelectorAll('.nav-item, .mb-nav-btn[data-nav]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.nav === route);
    });
    renderCurrentRoute(false);
  }

  function renderCurrentRoute(isRefresh = false) {
    if (!isRefresh) cleanupViewers();
    const titles = {
      dashboard: 'Dashboard & Estimates',
      takeoff: '2D Drawing Takeoff Workspace',
      studio3d: '3D Model Studio (WebGL BIM)',
      calculator: 'Quantities & Material Assemblies',
      boq: 'BOQ & Cost Estimation',
      finance: 'Finance Modelling & Cash Flow',
      pricebook: 'Material & Rate Price Book',
      quotes: 'Quotes Storage Vault',
      bids: 'Vendor Bid Comparison Matrix',
      procurement: 'Procurement & Vendor Management',
      schedule: 'Project Tracker & Gantt Schedule',
      site: 'Actual vs Spent Budget Variations',
      directories: 'Clients, Vendors & Trades Database',
      sharepoint: 'SharePoint Document Hub',
      security: 'Security, Encrypted SQL & Audit Logs',
      roadmap: 'Platform Architecture & MVP Roadmap'
    };
    document.getElementById('page-title').textContent = titles[state.route] || 'Buildnest Solutions';

    const root = document.getElementById('workspace-root');
    const isFullCanvas = state.route === 'takeoff' || state.route === 'studio3d';
    root.className = isFullCanvas ? 'content-full' : 'content-scroll';

    const modCtx = { api, state, toast, openModal, closeModal, loadActiveProject, loadProjects };
    if (state.route === 'dashboard') renderDashboard(root);
    else if (state.route === 'takeoff') renderTakeoff(root, isRefresh);
    else if (state.route === 'studio3d') renderStudio3D(root, isRefresh);
    else if (state.route === 'calculator') renderCalculator(root);
    else if (state.route === 'boq') renderBOQ(root);
    else if (state.route === 'finance') window.BuildnestERP.renderFinanceModels(root, modCtx);
    else if (state.route === 'pricebook') window.BuildnestModules.renderPriceBook(root, modCtx);
    else if (state.route === 'quotes') window.BuildnestERP.renderQuotesVault(root, modCtx);
    else if (state.route === 'bids') window.BuildnestERP.renderBidComparison(root, modCtx);
    else if (state.route === 'procurement') renderProcurement(root);
    else if (state.route === 'schedule') window.BuildnestERP.renderSchedule(root, modCtx);
    else if (state.route === 'site') window.BuildnestModules.renderSiteFinance(root, modCtx);
    else if (state.route === 'directories') window.BuildnestERP.renderDirectories(root, modCtx);
    else if (state.route === 'sharepoint') window.BuildnestERP.renderSharePoint(root, modCtx);
    else if (state.route === 'security') renderSecurity(root);
    else if (state.route === 'roadmap') renderRoadmap(root);
  }

  // ==================== 1. DASHBOARD ====================
  function formatLiveDateTime(d = new Date()) {
    try {
      const dateStr = d.toLocaleDateString(undefined, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
      const timeStr = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
      return `${dateStr} • ${timeStr}`;
    } catch (_) {
      return d.toISOString().replace('T', ' ').slice(0, 19);
    }
  }

  let clockTimer = null;
  function updateLiveClocks() {
    const label = formatLiveDateTime(new Date());
    for (const id of ['auth-datetime', 'live-datetime', 'dash-datetime']) {
      const el = document.getElementById(id);
      if (el) el.textContent = label;
    }
  }
  function startLiveClock() {
    if (clockTimer) clearInterval(clockTimer);
    updateLiveClocks();
    clockTimer = setInterval(updateLiveClocks, 1000);
  }

  function renderDashboard(root) {
    const projects = state.projects;
    const totalVal = projects.reduce((s, p) => s + p.estimateTotal, 0);
    const wonCount = projects.filter(p => p.status === 'Won').length;
    const avgConf = projects.length ? (projects.reduce((s, p) => s + Number(p.confidencePct || 0), 0) / projects.length) : 0;
    const filtered = state.statusFilter === 'All' ? projects : projects.filter(p => p.status === state.statusFilter);
    const active = state.projectDetail?.project;

    root.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px">
        <div>
          <div style="font-size:18px;font-weight:800;color:#fff">Welcome back, ${esc(state.user?.fullName || 'Team Member')}</div>
          <div class="small muted">Live construction takeoff, 3D BIM &amp; estimation command center</div>
        </div>
        <div id="dash-datetime" class="dash-clock-card mono" style="margin-top:0" aria-live="off">${esc(formatLiveDateTime(new Date()))}</div>
      </div>

      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Active Projects</div>
          <div class="kpi-value mono">${projects.length}</div>
          <div class="kpi-sub">${projects.reduce((s, p) => s + p.sheetCount, 0)} encrypted drawing sheets</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Portfolio Estimate</div>
          <div class="kpi-value mono">${fmtMoney(totalVal)}</div>
          <div class="kpi-sub">Live deterministic BOQ total</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Won Contracts</div>
          <div class="kpi-value mono">${wonCount}</div>
          <div class="kpi-sub">${projects.filter(p => p.status === 'In review').length} awaiting PE approval</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Avg AI Confidence</div>
          <div class="kpi-value mono">${avgConf.toFixed(1)}%</div>
          <div class="kpi-sub">Source-linked to 3D geometry</div>
        </div>
      </div>

      ${active ? `
      <div class="panel" style="display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;background:linear-gradient(120deg,rgba(41,197,246,0.12),rgba(9,21,58,0.92))">
        <div>
          <div class="small" style="color:var(--cyan);font-weight:700;text-transform:uppercase;letter-spacing:0.08em">Active Project &bull; ${esc(active.code)}</div>
          <h2 style="margin:4px 0;font-size:20px">${esc(active.name)}</h2>
          <div class="muted small">Client: <strong style="color:#fff">${esc(active.clientName)}</strong> (AES-256 decrypted) &bull; ${esc(active.location)} &bull; ${active.floorsCount} Floors &bull; ${active.elementCount} linked 3D elements (${active.verifiedCount} verified)</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-secondary btn-sm" id="dash-open-qa">&#9989; AI QA Check</button>
          <button class="btn btn-secondary btn-sm" id="dash-open-2d">Open 2D Takeoff</button>
          <button class="btn btn-primary btn-sm" id="dash-open-3d">Launch 3D Studio</button>
          <button class="btn btn-secondary btn-sm" id="dash-open-boq">View BOQ (${fmtMoney(active.estimateTotal)})</button>
        </div>
      </div>` : ''}

      <div class="panel">
        <div class="panel-head">
          <h2>Estimates &amp; Projects (SQL Server)</h2>
          <div class="filter-pills">
            ${['All', 'AI drafted', 'In review', 'Sent', 'Won'].map(st =>
              `<button class="pill ${state.statusFilter === st ? 'active' : ''}" data-filter="${esc(st)}">${esc(st)}</button>`
            ).join('')}
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Project</th>
                <th>Client (Encrypted)</th>
                <th>Location</th>
                <th>Value</th>
                <th>Confidence</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.length === 0 ? `<tr><td colspan="7" class="muted" style="text-align:center;padding:24px">No projects match this filter.</td></tr>` : filtered.map(p => `
                <tr>
                  <td><strong>${esc(p.name)}</strong><div class="small muted mono">${esc(p.code)} &bull; ${p.floorsCount}F &bull; ${p.elementCount} items</div></td>
                  <td>${esc(p.clientName)}<div class="small muted">&#128274; AES-256-GCM</div></td>
                  <td>${esc(p.location)}</td>
                  <td class="mono"><strong>${fmtMoney(p.estimateTotal, p.currency)}</strong></td>
                  <td class="mono" style="color:var(--cyan)">${Number(p.confidencePct).toFixed(1)}%</td>
                  <td>${statusBadge(p.status)}</td>
                  <td>
                    <div style="display:flex;gap:5px;flex-wrap:wrap">
                      <button class="btn btn-secondary btn-sm" data-open-prj="${esc(p.id)}" data-target="takeoff">2D</button>
                      <button class="btn btn-primary btn-sm" data-open-prj="${esc(p.id)}" data-target="studio3d">3D</button>
                      <button class="btn btn-ghost btn-sm" data-open-prj="${esc(p.id)}" data-target="boq">BOQ</button>
                      ${['ADMIN', 'ESTIMATOR', 'ENGINEER'].includes(state.user?.role) ? `<button class="btn btn-ghost btn-sm" data-clone-prj="${esc(p.id)}" title="Clone Project Template">Clone</button><button class="btn btn-ghost btn-sm" data-edit-prj="${esc(p.id)}" title="Edit Project">Edit</button>` : ''}
                      ${state.user?.role === 'ADMIN' ? `<button class="btn btn-danger btn-sm" data-del-prj="${esc(p.id)}" title="Delete Project">&times;</button>` : ''}
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>Buildnest Unified Lifecycle Workflow</h3><span class="small muted">Enter information once &amp; reuse everywhere</span></div>
        <div class="workflow-steps">
          <div class="wf-step"><strong>1. Create Project</strong>Client, units, floors</div>
          <div class="wf-step"><strong>2. Drawings</strong>PDF/CAD/BIM encrypted</div>
          <div class="wf-step"><strong>3. AI Recognition</strong>Walls, doors, MEP</div>
          <div class="wf-step"><strong>4. 2D / 3D Studio</strong>WebGL source-linked</div>
          <div class="wf-step"><strong>5. Takeoff &amp; BOQ</strong>Deterministic math</div>
          <div class="wf-step"><strong>6. Procurement</strong>RFQ &rarr; Vendor &rarr; PO</div>
        </div>
      </div>
    `;

    root.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => {
      state.statusFilter = b.dataset.filter;
      renderDashboard(root);
    });
    root.querySelectorAll('[data-open-prj]').forEach(b => b.onclick = async () => {
      try {
        state.activeProjectId = b.dataset.openPrj;
        document.getElementById('global-project-select').value = state.activeProjectId;
        await loadActiveProject(true);
        navigate(b.dataset.target);
      } catch (err) { toast(err.message, 'err'); }
    });
    root.querySelectorAll('[data-edit-prj]').forEach(b => b.onclick = () => {
      const p = state.projects.find(x => x.id === b.dataset.editPrj);
      if (p) openEditProjectModal(p);
    });
    root.querySelectorAll('[data-del-prj]').forEach(b => b.onclick = async () => {
      const p = state.projects.find(x => x.id === b.dataset.delPrj);
      if (!p || !confirm(`Delete project "${p.name}" and all its encrypted drawings & 3D elements?`)) return;
      try {
        await api.del(`/api/projects/${p.id}`);
        await loadProjects(true);
        await loadActiveProject(true);
        toast('Project deleted from SQL database.', 'ok');
        renderDashboard(root);
      } catch (err) { toast(err.message, 'err'); }
    });
    root.querySelectorAll('[data-clone-prj]').forEach(b => b.onclick = async () => {
      try {
        const res = await api.post(`/api/projects/${b.dataset.clonePrj}/clone`, {});
        await loadProjects(false);
        state.activeProjectId = res.project.id;
        await loadActiveProject(true);
        toast(`Cloned template → ${res.project.code}`, 'ok');
        renderDashboard(root);
      } catch (err) { toast(err.message, 'err'); }
    });
    const bqa = document.getElementById('dash-open-qa');
    if (bqa && active) bqa.onclick = () => {
      window.BuildnestModules.openQACheckerModal(active.id, {
        api, openModal, closeModal, toast,
        onJumpElement: (elId) => { state.selectedElementId = elId; navigate('studio3d'); }
      });
    };
    const b2d = document.getElementById('dash-open-2d');
    const b3d = document.getElementById('dash-open-3d');
    const bboq = document.getElementById('dash-open-boq');
    if (b2d) b2d.onclick = () => navigate('takeoff');
    if (b3d) b3d.onclick = () => navigate('studio3d');
    if (bboq) bboq.onclick = () => navigate('boq');
  }

  // ==================== 2. 2D TAKEOFF WORKSPACE ====================
  function renderTakeoff(root, isRefresh) {
    if (!state.projectDetail) { root.innerHTML = '<div class="panel">Select or create a project first.</div>'; return; }
    const { project, sheets, elements } = state.projectDetail;
    const activeSheet = sheets.find(s => s.id === state.selectedSheetId) || sheets[0];
    const boq = calc.computeBOQ(elements, project.costParams, state.scenario);
    const selEl = elements.find(e => e.id === state.selectedElementId);
    const canEdit = ['ADMIN', 'ESTIMATOR', 'ENGINEER'].includes(state.user?.role);

    if (isRefresh && state.viewer2d) {
      state.viewer2d.setData(activeSheet, elements);
      return;
    }
    cleanupViewers();

    root.innerHTML = `
      <div class="nl-bar">
        <input id="nl-input" type="text" placeholder='Ask AI Takeoff: e.g. "exterior walls", "windows", "flooring wastage", "deductions", "flagged"' />
        <button id="nl-voice" class="btn btn-secondary btn-sm" title="Voice Takeoff Command">&#127908;</button>
        <button id="nl-run" class="btn btn-primary btn-sm">Run</button>
        ${canEdit ? `<button id="btn-upload-sheet" class="btn btn-secondary btn-sm">&#128274; Upload</button>` : ''}
      </div>
      <div id="nl-result" class="${state.nlAnswer ? 'status-strip' : 'hidden'}" style="border-color:var(--border-strong);color:#e0f2fe">${state.nlAnswer || ''}</div>

      <div class="workspace-grid">
        <section class="ws-pane">
          <div class="ws-pane-head"><span>Sheets</span><span class="mono">${sheets.length}</span></div>
          <div class="ws-pane-body">
            ${sheets.map(s => `
              <div class="sheet-btn ${activeSheet?.id === s.id ? 'active' : ''}" data-sheet-id="${esc(s.id)}">
                <strong><span>${esc(s.sheet_number)}</span><span class="muted">${esc(s.revision)}</span></strong>
                <span>${esc(s.discipline)} &bull; L${s.floor_level}</span>
                <span class="truncate">${esc(s.title)}</span>
                ${s.sha256_hash ? `<span style="color:var(--emerald)">&#128274; SHA256 ${esc(s.sha256_hash.slice(0, 10))}...</span>` : ''}
                <div style="display:flex;gap:6px;margin-top:6px">
                  ${s.byte_size > 0 ? `<a href="/api/sheets/${esc(s.id)}/file" target="_blank" rel="noopener" class="btn btn-secondary btn-sm" style="padding:3px 7px;font-size:10.5px;text-decoration:none" data-stop-sheet="1">Open File</a>` : ''}
                  ${canEdit ? `<button type="button" class="btn btn-danger btn-sm" style="padding:3px 7px;font-size:10.5px" data-del-sheet="${esc(s.id)}">Delete</button>` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        </section>

        <section class="canvas-stage">
          <div class="stage-toolbar">
            <button class="btn btn-sm btn-primary" data-tool="select">Select</button>
            ${canEdit ? `<button class="btn btn-sm btn-secondary" data-tool="line">+ Wall</button>
            <button class="btn btn-sm btn-secondary" data-tool="polygon">+ Room</button>
            <button class="btn btn-sm btn-secondary hidden" id="t-finish-poly">&#10003; Finish Room</button>
            <button class="btn btn-sm btn-secondary" data-tool="count">+ Door</button>
            <button class="btn btn-sm btn-secondary" data-tool="calibrate">Scale</button>` : ''}
            <button class="btn btn-sm btn-secondary" id="t-snap-toggle">Snap: ON</button>
            <button class="btn btn-sm btn-secondary" id="t-similar">Similar</button>
            <button class="btn btn-sm btn-secondary" id="t-ai-toggle">AI: ON</button>
            <button class="btn btn-sm btn-secondary" id="t-rev-toggle">Rev Diff</button>
            <button class="btn btn-sm btn-ghost" id="t-zoom-in">+</button>
            <button class="btn btn-sm btn-ghost" id="t-zoom-out">&minus;</button>
            <button class="btn btn-sm btn-ghost" id="t-reset">Reset</button>
          </div>
          <canvas id="canvas-2d"></canvas>
          <div class="stage-hint">${canEdit ? 'Drag to pan • Scroll to zoom • Click elements to inspect • Draw Wall saves directly to SQL & 3D Studio' : 'Read-only viewer • Drag to pan • Scroll to zoom • Click elements to inspect'}</div>
        </section>

        <section class="ws-pane">
          <div class="ws-pane-head"><span>Quantities &amp; Review</span><button class="btn btn-ghost btn-sm" id="jump-3d">3D &rarr;</button></div>
          <div class="ws-pane-body">
            <div class="qty-row"><span>Walls &bull; Linear</span><strong class="mono">${fmtNum(boq.totals.wallLF, 1)} LF</strong></div>
            <div class="qty-row"><span>Flooring &bull; Area</span><strong class="mono">${fmtNum(boq.totals.floorSF, 0)} SF</strong></div>
            <div class="qty-row"><span>Doors &bull; Count</span><strong class="mono">${boq.totals.doorsEA} EA</strong></div>
            <div class="qty-row"><span>Windows &bull; Count</span><strong class="mono">${boq.totals.windowsEA} EA</strong></div>
            <div class="qty-row"><span>Concrete &bull; Volume</span><strong class="mono">${fmtNum(boq.totals.concreteCF, 0)} CF</strong></div>
            <div class="qty-row"><span>MEP Runs &bull; Linear</span><strong class="mono">${fmtNum(boq.totals.mepLF, 0)} LF</strong></div>
            ${window.TakeoffTools ? (() => {
              const ded = window.TakeoffTools.computeOpeningsDeduction(elements);
              return `<div class="qty-row" style="border-color:rgba(16,185,129,0.35)"><span>Net Wall Drywall<div class="small muted">Gross ${fmtNum(ded.grossWallSF,0)} &minus; Openings ${fmtNum(ded.totalDeductionSF,0)} SF</div></span><strong class="mono" style="color:var(--emerald)">${fmtNum(ded.netFinishSF, 0)} SF</strong></div>
              <div class="qty-row"><span>Opening Extra Studs</span><strong class="mono">${ded.extraStudsForOpenings} EA</strong></div>`;
            })() : ''}

            <hr style="border:0;border-top:1px solid var(--border);margin:12px 0" />
            <div id="el-inspector-2d">${renderElementInspectorHtml(selEl)}</div>
          </div>
        </section>
      </div>

      <div class="status-strip">
        <span>Scale: <strong class="mono">${esc(activeSheet?.scale_label || '1/4" = 1\'-0"')}</strong></span>
        <span>Units: <strong>${esc(project.units.toUpperCase())}</strong></span>
        <span>Verified: <strong class="mono" style="color:var(--emerald)">${project.verifiedCount}/${project.elementCount}</strong></span>
        <span>Total BOQ: <strong class="mono" style="color:var(--cyan)">${fmtMoney(boq.summary.grandTotal, project.currency)}</strong></span>
      </div>
    `;

    const canvas = document.getElementById('canvas-2d');
    state.viewer2d = new window.TakeoffViewer2D(canvas, {
      onSelect: (el) => {
        state.selectedElementId = el.id;
        document.getElementById('el-inspector-2d').innerHTML = renderElementInspectorHtml(el);
        bindInspectorActions('el-inspector-2d');
      },
      onCalibrated: (cal) => {
        openModal(`
          <h3>2-Point Scale Calibration</h3>
          <p class="small muted">Measured drawing span: <strong class="mono">${cal.rawFt} units</strong>. Enter the actual real-world distance from the blueprint to calibrate <strong>${esc(activeSheet?.sheet_number || '')}</strong>.</p>
          <form id="cal-form">
            <div class="two-col">
              <div class="field"><label>Known Real Distance</label><input name="realDist" type="number" step="0.1" min="0.5" required value="${cal.rawFt}" /></div>
              <div class="field"><label>Scale Label</label><input name="scaleLabel" required value='Calibrated' /></div>
            </div>
            <div class="modal-actions">
              <button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button>
              <button type="submit" class="btn btn-primary">Save Calibration to SQL</button>
            </div>
          </form>
        `);
        document.getElementById('m-cancel').onclick = closeModal;
        document.getElementById('cal-form').onsubmit = async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const real = Math.max(0.5, Number(fd.get('realDist')) || cal.rawFt);
          const factor = +(real / Math.max(0.1, cal.rawFt)).toFixed(4);
          try {
            await api.patch(`/api/sheets/${activeSheet.id}`, {
              scaleFactor: factor,
              scaleLabel: `${fd.get('scaleLabel')} (${factor}×)`
            });
            closeModal();
            await loadActiveProject(false);
            toast(`Scale calibrated (${factor}×) & saved to SQL!`, 'ok');
            renderTakeoff(root, false);
          } catch (err) { toast(err.message, 'err'); }
        };
      },
      onPolygonUpdate: (pts) => {
        const finBtn = document.getElementById('t-finish-poly');
        if (finBtn) {
          finBtn.classList.toggle('hidden', pts.length < 3);
          finBtn.textContent = `✓ Finish Room (${pts.length} pts)`;
        }
      },
      onMeasureCreated: async (m) => {
        try {
          if (m.kind === 'polygon') {
            const met = window.TakeoffTools.polygonMetrics(m.points);
            await api.post(`/api/projects/${project.id}/elements`, {
              sheetId: activeSheet?.id,
              category: 'finish',
              discipline: 'Architectural Finishes',
              name: `Room Polygon (${met.area} SF, ${met.perimeter} LF perim)`,
              floorLevel: m.floorLevel,
              posX: met.cx, posY: (m.floorLevel - 1) * 11 + 0.22, posZ: met.cz,
              dimW: met.width, dimH: 0.22, dimD: met.depth,
              colorHex: '#10b981',
              unit: 'SF', unitRate: 6.4, labourHrsUnit: 0.08, wastagePct: 10
            });
            toast(`Saved ${met.area} SF room polygon to SQL & 3D Model!`, 'ok');
          } else if (m.kind === 'line') {
            const cx = (m.x1 + m.x2) / 2;
            const cz = (m.z1 + m.z2) / 2;
            const isHoriz = Math.abs(m.x2 - m.x1) >= Math.abs(m.z2 - m.z1);
            await api.post(`/api/projects/${project.id}/elements`, {
              sheetId: activeSheet?.id,
              category: 'wall',
              discipline: 'Interior Walls',
              name: `Manual Measured Wall (${m.lengthFt} LF)`,
              floorLevel: m.floorLevel,
              posX: cx, posY: (m.floorLevel - 1) * 11 + 5, posZ: cz,
              dimW: isHoriz ? m.lengthFt : 0.55,
              dimH: 10,
              dimD: isHoriz ? 0.55 : m.lengthFt,
              colorHex: '#29c5f6',
              unit: 'LF', unitRate: 32, labourHrsUnit: 0.25, wastagePct: 8
            });
            toast(`Saved ${m.lengthFt} LF wall to SQL & 3D Model!`, 'ok');
          } else {
            await api.post(`/api/projects/${project.id}/elements`, {
              sheetId: activeSheet?.id,
              category: 'door',
              discipline: 'Doors & Windows',
              name: `Manual Door Count (L${m.floorLevel})`,
              floorLevel: m.floorLevel,
              posX: m.x, posY: (m.floorLevel - 1) * 11 + 3.5, posZ: m.z,
              dimW: 3.0, dimH: 7.0, dimD: 0.5,
              colorHex: '#f59e0b',
              unit: 'EA', unitRate: 640, labourHrsUnit: 2.0, wastagePct: 0
            });
            toast('Added door count to SQL & BOQ!', 'ok');
          }
          await loadActiveProject(false);
          state.viewer2d.setData(activeSheet, state.projectDetail.elements);
          renderTakeoff(root, false);
        } catch (err) { toast(err.message, 'err'); }
      }
    });
    state.viewer2d.setData(activeSheet, elements);
    bindInspectorActions('el-inspector-2d');

    root.querySelectorAll('[data-stop-sheet]').forEach(a => a.onclick = (e) => e.stopPropagation());
    root.querySelectorAll('[data-del-sheet]').forEach(b => b.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm('Delete this drawing sheet and its encrypted file?')) return;
      try {
        await api.del(`/api/sheets/${b.dataset.delSheet}`);
        await loadActiveProject(false);
        await loadProjects(false);
        if (state.selectedSheetId === b.dataset.delSheet) state.selectedSheetId = state.projectDetail.sheets[0]?.id || null;
        toast('Drawing sheet deleted.', 'ok');
        renderTakeoff(root, false);
      } catch (err) { toast(err.message, 'err'); }
    });
    root.querySelectorAll('[data-sheet-id]').forEach(b => b.onclick = () => {
      state.selectedSheetId = b.dataset.sheetId;
      renderTakeoff(root, false);
    });
    root.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => {
      root.querySelectorAll('[data-tool]').forEach(x => x.className = 'btn btn-sm btn-secondary');
      b.className = 'btn btn-sm btn-primary';
      state.viewer2d.setTool(b.dataset.tool);
    });
    const finPoly = document.getElementById('t-finish-poly');
    if (finPoly) finPoly.onclick = () => {
      if (!state.viewer2d.finishPolygon()) toast('Tap at least 3 corners to form a room.', 'info');
    };
    let snapOn = true;
    document.getElementById('t-snap-toggle').onclick = (e) => {
      snapOn = !snapOn;
      state.viewer2d.setSnapEnabled(snapOn);
      e.target.textContent = `Snap: ${snapOn ? 'ON' : 'OFF'}`;
    };
    let simActive = false;
    document.getElementById('t-similar').onclick = (e) => {
      simActive = !simActive;
      if (!simActive) {
        state.viewer2d.setSimilarIds([]);
        e.target.className = 'btn btn-sm btn-secondary';
        return;
      }
      const ref = elements.find(x => x.id === state.selectedElementId);
      if (!ref || !window.TakeoffTools) {
        simActive = false;
        return toast('Tap an element first, then click Similar.', 'info');
      }
      const matches = window.TakeoffTools.findSimilarElements(elements, ref);
      state.viewer2d.setSimilarIds(matches.map(m => m.id));
      e.target.className = 'btn btn-sm btn-primary';
      const totalCost = boq.rows.filter(r => matches.some(m => m.id === r.id)).reduce((s, r) => s + r.lineTotal, 0);
      const box = document.getElementById('nl-result');
      box.classList.remove('hidden');
      box.innerHTML = `<span><strong>Similar-Object Match:</strong> Found <strong>${matches.length}</strong> ${esc(ref.category)} element(s) in ${esc(ref.discipline)}</span><span class="badge b-emerald">${fmtMoney(totalCost)}</span>`;
    };
    const voiceBtn = document.getElementById('nl-voice');
    if (voiceBtn) voiceBtn.onclick = () => {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) return toast('Voice input requires Chrome, Edge, or Safari on supported devices.', 'info');
      try {
        const rec = new SR();
        rec.lang = 'en-US';
        voiceBtn.textContent = '●';
        rec.onresult = (ev) => {
          const text = ev.results?.[0]?.[0]?.transcript || '';
          document.getElementById('nl-input').value = text;
          runNaturalLanguageCommand(boq, elements);
        };
        rec.onerror = () => toast('Voice recognition cancelled.', 'info');
        rec.onend = () => { voiceBtn.innerHTML = '&#127908;'; };
        rec.start();
      } catch (_) {
        voiceBtn.innerHTML = '&#127908;';
        toast('Unable to start microphone.', 'info');
      }
    };
    let aiOn = true;
    document.getElementById('t-ai-toggle').onclick = (e) => {
      aiOn = !aiOn;
      state.viewer2d.setShowAI(aiOn);
      e.target.textContent = `AI: ${aiOn ? 'ON' : 'OFF'}`;
    };
    let revOn = false;
    document.getElementById('t-rev-toggle').onclick = (e) => {
      revOn = !revOn;
      state.viewer2d.setShowRevisionDiff(revOn);
      e.target.className = `btn btn-sm ${revOn ? 'btn-primary' : 'btn-secondary'}`;
      if (revOn) {
        const added = boq.rows.filter(r => r.review_status === 'ai_detected');
        const flagged = boq.rows.filter(r => r.review_status === 'flagged');
        const delta = [...added, ...flagged].reduce((s, r) => s + r.lineTotal, 0);
        const box = document.getElementById('nl-result');
        box.classList.remove('hidden');
        box.innerHTML = `<span><strong>Revision Diff Active:</strong> Cyan = Verified baseline &bull; Amber = AI Added (${added.length}) &bull; Rose = Flagged (${flagged.length})</span><span class="badge b-amber">Change-Order Delta: ${fmtMoney(delta)}</span>`;
      } else {
        const box = document.getElementById('nl-result');
        if (!state.nlAnswer) box.classList.add('hidden');
      }
    };
    document.getElementById('t-zoom-in').onclick = () => state.viewer2d.setZoom(state.viewer2d.zoom * 1.2);
    document.getElementById('t-zoom-out').onclick = () => state.viewer2d.setZoom(state.viewer2d.zoom * 0.8);
    document.getElementById('t-reset').onclick = () => state.viewer2d.resetView();
    document.getElementById('jump-3d').onclick = () => navigate('studio3d');
    const upBtn = document.getElementById('btn-upload-sheet');
    if (upBtn) upBtn.onclick = openUploadSheetModal;
    document.getElementById('nl-run').onclick = () => runNaturalLanguageCommand(boq, elements);
    document.getElementById('nl-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runNaturalLanguageCommand(boq, elements);
    });
  }

  function runNaturalLanguageCommand(boq, elements) {
    const q = (document.getElementById('nl-input').value || '').toLowerCase();
    let msg = '';
    if (q.includes('exterior') || q.includes('wall')) {
      const ext = boq.rows.filter(r => r.category === 'wall' && r.discipline === 'Exterior Envelope');
      const lf = ext.reduce((s, r) => s + r.netQty, 0);
      const cost = ext.reduce((s, r) => s + r.materialCost, 0);
      msg = `AI Takeoff Query: ${ext.length} exterior walls = ${fmtNum(lf, 1)} LF net | Material est. ${fmtMoney2(cost)}`;
    } else if (q.includes('window')) {
      const wins = boq.rows.filter(r => r.category === 'window');
      msg = `AI Takeoff Query: Detected ${wins.length} glazed windows/curtain panels across all floors (${fmtMoney2(wins.reduce((s, r) => s + r.lineTotal, 0))}).`;
    } else if (q.includes('floor') || q.includes('wastage')) {
      const fl = boq.rows.filter(r => r.category === 'finish');
      const net = fl.reduce((s, r) => s + r.netQty, 0);
      msg = `AI Takeoff Query: Total flooring = ${fmtNum(net, 0)} SF net | With 10% wastage = ${fmtNum(net * 1.1, 0)} SF purchase quantity.`;
    } else if (q.includes('flag') || q.includes('review')) {
      const flg = elements.filter(e => e.review_status === 'flagged');
      msg = `AI Review Query: ${flg.length} flagged items need engineering validation: ${flg.map(f => f.element_code).join(', ') || 'None'}.`;
    } else if (q.includes('deduct') || q.includes('drywall') || q.includes('paint')) {
      const ded = window.TakeoffTools.computeOpeningsDeduction(elements);
      msg = `Wall Deduction: Gross ${fmtNum(ded.grossWallSF,0)} SF − Doors ${fmtNum(ded.doorSF,0)} SF − Windows ${fmtNum(ded.windowSF,0)} SF = Net Finish ${fmtNum(ded.netFinishSF,0)} SF (+${ded.extraStudsForOpenings} studs).`;
    } else if (q.includes('plumb') || q.includes('mep') || q.includes('hvac')) {
      const mep = boq.rows.filter(r => ['plumbing', 'hvac', 'electrical'].includes(r.category));
      msg = `MEP Schedule: ${mep.length} components totaling ${fmtMoney2(mep.reduce((s, r) => s + r.lineTotal, 0))} (materials + crew labour).`;
    } else {
      msg = `AI Summary: ${elements.length} total source-linked elements | Grand Total Estimate ${fmtMoney2(boq.summary.grandTotal)}. Try: "exterior walls", "windows", "flooring wastage", or "flagged items".`;
    }
    state.nlAnswer = esc(msg);
    const box = document.getElementById('nl-result');
    box.classList.remove('hidden');
    box.innerHTML = `<span>${state.nlAnswer}</span><span class="badge b-cyan">Deterministic Engine</span>`;
  }

  // ==================== 3. 3D MODEL STUDIO (WEBGL) ====================
  function renderStudio3D(root, isRefresh) {
    if (!state.projectDetail) { root.innerHTML = '<div class="panel">Select a project first.</div>'; return; }
    const { project, elements, sheets } = state.projectDetail;
    const boq = calc.computeBOQ(elements, project.costParams, state.scenario);
    const selEl = elements.find(e => e.id === state.selectedElementId);
    const maxFloor = Math.max(...elements.map(e => Number(e.floor_level) || 1), project.floorsCount + 1);

    if (isRefresh && state.studio3d) {
      state.studio3d.setElements(elements);
      return;
    }
    cleanupViewers();

    root.innerHTML = `
      <div class="workspace-grid">
        <section class="ws-pane">
          <div class="ws-pane-head"><span>Floors &amp; Layers</span><span class="badge b-cyan">WebGL</span></div>
          <div class="ws-pane-body">
            <div class="small muted" style="font-weight:700;margin-bottom:6px;text-transform:uppercase">Floor Isolation</div>
            <div class="filter-pills" style="margin-bottom:14px">
              <button class="pill ${state.floorFilter3d === 'all' ? 'active' : ''}" data-fl="all">All</button>
              ${Array.from({ length: maxFloor }, (_, i) => i + 1).map(f =>
                `<button class="pill ${String(state.floorFilter3d) === String(f) ? 'active' : ''}" data-fl="${f}">${f === maxFloor ? 'Roof' : `L${f}`}</button>`
              ).join('')}
            </div>

            <div class="small muted" style="font-weight:700;margin-bottom:6px;text-transform:uppercase">Building Disciplines</div>
            ${Object.entries(DISCIPLINE_COLORS).map(([disc, col]) => `
              <label class="layer-toggle">
                <span class="layer-left"><span class="layer-swatch" style="background:${col}"></span><span>${esc(disc)}</span></span>
                <input type="checkbox" data-disc="${esc(disc)}" ${state.disciplineVis.has(disc) ? 'checked' : ''} />
              </label>
            `).join('')}

            <div class="small muted" style="font-weight:700;margin-bottom:6px;text-transform:uppercase">Section Cut Slice</div>
            <div class="field" style="margin-bottom:12px">
              <label style="display:flex;justify-content:space-between"><span>Max Elevation</span><strong class="mono" id="slice-val">Full</strong></label>
              <input id="slice-slider" type="range" min="2" max="55" step="1" value="55" />
            </div>

            <button class="btn btn-secondary btn-sm btn-block" id="btn-clash-check" style="margin-bottom:10px">&#9888; Run Clash Detection</button>
            <div id="clash-panel" style="margin-bottom:10px"></div>

            <hr style="border:0;border-top:1px solid var(--border);margin:12px 0" />
            <div class="small muted">Changes saved in the Element Inspector immediately rewrite SQL geometry and recalculate the live BOQ across all logged-in users.</div>
          </div>
        </section>

        <section class="canvas-stage">
          <div class="stage-toolbar">
            <button class="btn btn-sm btn-secondary" data-cam="iso">Iso</button>
            <button class="btn btn-sm btn-secondary" data-cam="front">Front</button>
            <button class="btn btn-sm btn-secondary" data-cam="side">Side</button>
            <button class="btn btn-sm btn-secondary" data-cam="top">Top</button>
            <button class="btn btn-sm ${state.exploded3d ? 'btn-primary' : 'btn-secondary'}" id="btn-explode">Explode Floors</button>
            <button class="btn btn-sm ${state.renderMode3d === 'shaded' ? 'btn-primary' : 'btn-secondary'}" data-mode="shaded">Shaded</button>
            <button class="btn btn-sm ${state.renderMode3d === 'xray' ? 'btn-primary' : 'btn-secondary'}" data-mode="xray">X-Ray MEP</button>
            <button class="btn btn-sm ${state.renderMode3d === 'wireframe' ? 'btn-primary' : 'btn-secondary'}" data-mode="wireframe">Wire</button>
            <button class="btn btn-sm btn-ghost" id="btn-orbit">Auto-Orbit</button>
          </div>
          <canvas id="canvas-3d"></canvas>
          <div class="stage-hint">Drag to orbit &bull; Shift/Right-drag to pan &bull; Scroll to zoom &bull; Click any 3D element to inspect &amp; edit BOQ</div>
        </section>

        <section class="ws-pane">
          <div class="ws-pane-head"><span>3D Element Inspector</span><span class="mono" style="color:var(--emerald)">${fmtMoney(boq.summary.grandTotal)}</span></div>
          <div class="ws-pane-body">
            <div id="el-inspector-3d">${renderElementInspectorHtml(selEl, sheets)}</div>
          </div>
        </section>
      </div>

      <div class="status-strip">
        <span>Project: <strong>${esc(project.name)}</strong></span>
        <span>3D Elements: <strong class="mono">${elements.length}</strong></span>
        <span>Verified: <strong class="mono" style="color:var(--emerald)">${project.verifiedCount}</strong></span>
        <span>Live Material + Labour: <strong class="mono" style="color:var(--cyan)">${fmtMoney(boq.summary.totalMaterial + boq.summary.totalLabour)}</strong></span>
      </div>
    `;

    const canvas = document.getElementById('canvas-3d');
    const studio = new window.BuildnestStudio3D(canvas, {
      onSelect: (el) => {
        state.selectedElementId = el ? el.id : null;
        document.getElementById('el-inspector-3d').innerHTML = renderElementInspectorHtml(el, sheets);
        bindInspectorActions('el-inspector-3d');
      }
    });
    state.studio3d = studio;
    studio.visibleDisciplines = new Set(state.disciplineVis);
    studio.setFloorFilter(state.floorFilter3d);
    studio.setRenderMode(state.renderMode3d);
    studio.setExploded(state.exploded3d);
    studio.selectedId = state.selectedElementId;
    studio.setElements(elements);
    bindInspectorActions('el-inspector-3d');

    root.querySelectorAll('[data-fl]').forEach(b => b.onclick = () => {
      state.floorFilter3d = b.dataset.fl;
      root.querySelectorAll('[data-fl]').forEach(x => x.classList.toggle('active', x === b));
      studio.setFloorFilter(state.floorFilter3d);
    });
    root.querySelectorAll('[data-disc]').forEach(chk => chk.onchange = () => {
      if (chk.checked) state.disciplineVis.add(chk.dataset.disc);
      else state.disciplineVis.delete(chk.dataset.disc);
      studio.setDisciplineVisible(chk.dataset.disc, chk.checked);
    });
    root.querySelectorAll('[data-cam]').forEach(b => b.onclick = () => studio.setPreset(b.dataset.cam));
    root.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => {
      state.renderMode3d = b.dataset.mode;
      root.querySelectorAll('[data-mode]').forEach(x => x.className = `btn btn-sm ${x === b ? 'btn-primary' : 'btn-secondary'}`);
      studio.setRenderMode(state.renderMode3d);
    });
    document.getElementById('btn-explode').onclick = (e) => {
      state.exploded3d = !state.exploded3d;
      studio.setExploded(state.exploded3d);
      e.target.className = `btn btn-sm ${state.exploded3d ? 'btn-primary' : 'btn-secondary'}`;
    };
    document.getElementById('btn-orbit').onclick = (e) => {
      studio.autoRotate = !studio.autoRotate;
      e.target.textContent = studio.autoRotate ? 'Stop Orbit' : 'Auto-Orbit';
    };
    const sliceSlider = document.getElementById('slice-slider');
    const sliceVal = document.getElementById('slice-val');
    if (sliceSlider) {
      const topElev = Math.max(20, Math.ceil(maxFloor * 14));
      sliceSlider.max = String(topElev);
      sliceSlider.value = String(topElev);
      sliceSlider.oninput = () => {
        const v = Number(sliceSlider.value);
        if (v >= topElev) { studio.setClipY(999); sliceVal.textContent = 'Full'; }
        else { studio.setClipY(v); sliceVal.textContent = `${v} ft`; }
      };
    }
    const clashBtn = document.getElementById('btn-clash-check');
    if (clashBtn) {
      clashBtn.onclick = async () => {
        try {
          const res = await api.get(`/api/projects/${project.id}/clashes`);
          const clashes = res.clashes || [];
          const clashIds = new Set();
          clashes.forEach(c => { clashIds.add(c.elementA.id); clashIds.add(c.elementB.id); });
          studio.setClashIds(clashIds);
          const panel = document.getElementById('clash-panel');
          if (!clashes.length) {
            panel.innerHTML = `<div class="badge b-emerald" style="width:100%;justify-content:center">0 Clashes Detected</div>`;
            toast('Clash Detection: Clean model — 0 conflicts!', 'ok');
          } else {
            panel.innerHTML = `<div class="small" style="color:#fda4af;font-weight:700;margin-bottom:5px">${clashes.length} MEP/Structural Conflict(s):</div>` +
              clashes.slice(0, 6).map(c => `
                <button type="button" class="sheet-btn" data-jump-clash="${esc(c.elementA.id)}" style="padding:6px 8px;border-color:rgba(244,63,94,0.45)">
                  <strong><span>${esc(c.elementA.code)} &times; ${esc(c.elementB.code)}</span><span style="color:#fda4af">L${c.floorLevel}</span></strong>
                  <span class="mono">${c.overlapCuFt} ft&sup3; (${esc(c.severity)})</span>
                </button>
              `).join('');
            panel.querySelectorAll('[data-jump-clash]').forEach(b => b.onclick = () => {
              const target = elements.find(e => e.id === b.dataset.jumpClash);
              if (target) {
                state.selectedElementId = target.id;
                studio.selectedId = target.id;
                document.getElementById('el-inspector-3d').innerHTML = renderElementInspectorHtml(target, sheets);
                bindInspectorActions('el-inspector-3d');
              }
            });
            toast(`Found ${clashes.length} MEP/Structural conflict(s) highlighted in rose!`, 'info');
          }
        } catch (err) { toast(err.message, 'err'); }
      };
    }
  }

  function renderElementInspectorHtml(el, sheets = null) {
    if (!el) return `<div class="muted small">Click any building element on the canvas to view source drawing link, material spec, and live editable dimensions.</div>`;
    const sheetList = sheets || state.projectDetail?.sheets || [];
    const sheet = sheetList.find(s => s.id === el.sheet_id);
    const netQty = calc.calcElementNetQty(el);
    const grossQty = netQty * (1 + (Number(el.wastage_pct) || 0) / 100);
    const estCost = grossQty * (Number(el.unit_rate) || 0);
    const canEdit = ['ADMIN', 'ESTIMATOR', 'ENGINEER'].includes(state.user?.role);

    return `
      <div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
          <span class="mono" style="color:var(--cyan);font-weight:700">${esc(el.element_code)}</span>
          ${statusBadge(el.review_status)}
        </div>
        <div style="font-weight:700;font-size:14px;margin-bottom:4px">${esc(el.name)}</div>
        <div class="small muted" style="margin-bottom:10px">${esc(el.discipline)} &bull; Level ${el.floor_level} &bull; Linked Sheet: <strong style="color:#fff">${esc(sheet?.sheet_number || 'A-101')}</strong></div>
        <div class="qty-row"><span>Computed Net Qty</span><strong class="mono">${fmtNum(netQty, 2)} ${esc(el.unit)}</strong></div>
        <div class="qty-row"><span>Purchase Qty (+${el.wastage_pct}%)</span><strong class="mono" style="color:var(--emerald)">${fmtNum(grossQty, 2)} ${esc(el.unit)}</strong></div>
        <div class="qty-row"><span>Element Material Cost</span><strong class="mono" style="color:var(--cyan)">${fmtMoney2(estCost)}</strong></div>

        <form id="el-edit-form" style="margin-top:12px">
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px">
            <div class="field"><label>W (ft)</label><input name="dimW" type="number" step="0.1" value="${el.dim_w}" ${canEdit ? '' : 'disabled'} /></div>
            <div class="field"><label>H (ft)</label><input name="dimH" type="number" step="0.1" value="${el.dim_h}" ${canEdit ? '' : 'disabled'} /></div>
            <div class="field"><label>D (ft)</label><input name="dimD" type="number" step="0.1" value="${el.dim_d}" ${canEdit ? '' : 'disabled'} /></div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
            <div class="field"><label>Rate ($/${esc(el.unit)})</label><input name="unitRate" type="number" step="0.1" value="${el.unit_rate}" ${canEdit ? '' : 'disabled'} /></div>
            <div class="field"><label>Wastage %</label><input name="wastagePct" type="number" step="0.5" value="${el.wastage_pct}" ${canEdit ? '' : 'disabled'} /></div>
          </div>
          <div class="field">
            <label>Engineering Validation</label>
            <select name="reviewStatus" ${canEdit ? '' : 'disabled'}>
              <option value="ai_detected" ${el.review_status === 'ai_detected' ? 'selected' : ''}>AI Detected</option>
              <option value="verified" ${el.review_status === 'verified' ? 'selected' : ''}>Verified &amp; Approved</option>
              <option value="flagged" ${el.review_status === 'flagged' ? 'selected' : ''}>Flagged for Review</option>
            </select>
          </div>
          <div class="field"><label>Material Specification</label><textarea name="materialSpec" rows="2" ${canEdit ? '' : 'disabled'}>${esc(el.material_spec || '')}</textarea></div>
          ${canEdit ? `<button type="submit" class="btn btn-primary btn-sm btn-block" data-save-el="${esc(el.id)}">Save to SQL &amp; Recalculate BOQ</button>` : `<div class="small muted">Read-only for ${esc(state.user?.role)} role.</div>`}
          ${['ADMIN', 'ENGINEER'].includes(state.user?.role) ? `<button type="button" class="btn btn-danger btn-sm btn-block" style="margin-top:6px" data-del-el="${esc(el.id)}">Delete Element</button>` : ''}
        </form>
        <div class="el-comments-slot" data-el-comments="${esc(el.id)}"></div>
      </div>
    `;
  }

  function bindInspectorActions(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    const cmSlot = container.querySelector('[data-el-comments]');
    if (cmSlot && state.activeProjectId && window.BuildnestModules) {
      const modCtx = { api, state, toast, openModal, closeModal, loadActiveProject, loadProjects };
      window.BuildnestModules.loadElementComments(cmSlot, modCtx, state.activeProjectId, cmSlot.dataset.elComments);
    }
    const delBtn = container.querySelector('[data-del-el]');
    if (delBtn) {
      delBtn.onclick = async () => {
        if (!confirm('Delete this building element from SQL, 2D Takeoff, 3D Model, and BOQ?')) return;
        try {
          await api.del(`/api/elements/${delBtn.dataset.delEl}`);
          await loadActiveProject(false);
          await loadProjects(false);
          state.selectedElementId = state.projectDetail.elements[0]?.id || null;
          const nextEl = state.projectDetail.elements.find(x => x.id === state.selectedElementId);
          container.innerHTML = renderElementInspectorHtml(nextEl);
          bindInspectorActions(containerId);
          if (state.studio3d) state.studio3d.setElements(state.projectDetail.elements);
          if (state.viewer2d) {
            const sh = state.projectDetail.sheets.find(s => s.id === state.selectedSheetId) || state.projectDetail.sheets[0];
            state.viewer2d.setData(sh, state.projectDetail.elements);
          }
          toast('Element deleted & BOQ updated.', 'ok');
        } catch (err) { toast(err.message, 'err'); }
      };
    }
    const form = container.querySelector('#el-edit-form');
    if (!form) return;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const elId = form.querySelector('[data-save-el]').dataset.saveEl;
      const fd = new FormData(form);
      try {
        await api.patch(`/api/elements/${elId}`, {
          dimW: Number(fd.get('dimW')),
          dimH: Number(fd.get('dimH')),
          dimD: Number(fd.get('dimD')),
          unitRate: Number(fd.get('unitRate')),
          wastagePct: Number(fd.get('wastagePct')),
          reviewStatus: fd.get('reviewStatus'),
          materialSpec: fd.get('materialSpec')
        });
        await loadActiveProject(false);
        await loadProjects(false);
        const updated = state.projectDetail.elements.find(x => x.id === elId);
        document.getElementById(containerId).innerHTML = renderElementInspectorHtml(updated);
        bindInspectorActions(containerId);
        if (state.studio3d) state.studio3d.setElements(state.projectDetail.elements);
        if (state.viewer2d) {
          const sh = state.projectDetail.sheets.find(s => s.id === state.selectedSheetId) || state.projectDetail.sheets[0];
          state.viewer2d.setData(sh, state.projectDetail.elements);
        }
        toast('Updated SQL geometry & recalculated live BOQ!', 'ok');
      } catch (err) { toast(err.message, 'err'); }
    };
  }

  // ==================== 4. QUANTITIES & ASSEMBLIES ====================
  function renderCalculator(root) {
    const c = state.calcState;
    const assemblies = state.projectDetail?.assemblies || [];
    const asm = assemblies.find(a => a.id === c.selectedAssemblyId) || assemblies[0];
    const netSF = c.length * c.width;
    const wasteSF = netSF * (c.wastage / 100);
    const purchSF = netSF + wasteSF;
    const matCost = purchSF * c.rate;

    root.innerHTML = `
      <div class="two-col">
        <div class="panel">
          <div class="panel-head"><h2>Interactive Flooring Takeoff</h2><span class="badge b-emerald">Deterministic Engine</span></div>
          <div class="two-col">
            <div class="field"><label>Room Length (ft)</label><input id="c-len" type="number" min="1" step="0.5" value="${c.length}" /></div>
            <div class="field"><label>Room Width (ft)</label><input id="c-wid" type="number" min="1" step="0.5" value="${c.width}" /></div>
          </div>
          <div class="calc-grid-visual" id="c-vis">${fmtNum(netSF, 0)} SF</div>
          <div class="field">
            <label style="display:flex;justify-content:space-between"><span>Material Wastage</span><strong class="mono" id="c-waste-lbl">${c.wastage}%</strong></label>
            <input id="c-waste" type="range" min="0" max="25" step="1" value="${c.wastage}" />
          </div>
          <div class="field"><label>Material Rate ($/SF)</label><input id="c-rate" type="number" min="0.1" step="0.1" value="${c.rate}" /></div>
          <div class="two-col" style="margin-top:12px">
            <div class="qty-row"><span>Net quantity</span><strong class="mono" id="c-net">${fmtNum(netSF, 2)} SF</strong></div>
            <div class="qty-row"><span>Purchase quantity</span><strong class="mono" style="color:var(--emerald)" id="c-purch">${fmtNum(purchSF, 2)} SF</strong></div>
            <div class="qty-row"><span>Wastage quantity</span><strong class="mono" id="c-wqty">${fmtNum(wasteSF, 2)} SF</strong></div>
            <div class="qty-row"><span>Material cost</span><strong class="mono" style="color:var(--cyan)" id="c-cost">${fmtMoney2(matCost)}</strong></div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h2>Automatic Material Breakdown (Assemblies)</h2>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              ${['ADMIN', 'ESTIMATOR', 'ENGINEER'].includes(state.user?.role) ? `<button type="button" class="btn btn-primary btn-sm" id="btn-new-asm">+ Custom Assembly</button>` : ''}
            </div>
          </div>
          ${asm ? `
          <div class="two-col">
            <div class="field">
              <label>Construction Assembly</label>
              <select id="asm-select">
                ${assemblies.map(a => `<option value="${esc(a.id)}" ${a.id === asm.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label>Measured Quantity (${esc(asm.base_unit)})</label>
              <input id="asm-qty" type="number" min="1" value="${c.asmQty}" />
            </div>
          </div>
          <p class="small muted">${esc(asm.description)}</p>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Component &amp; SKU</th><th>Purchase Qty</th><th>Unit Rate</th><th>Subtotal</th></tr></thead>
              <tbody>
                ${asm.items.map(it => {
                  const q = c.asmQty * it.factor * (1 + it.wastage / 100);
                  const sub = q * it.rate;
                  return `<tr>
                    <td><strong>${esc(it.name)}</strong><div class="small muted mono">${esc(it.sku)} &bull; +${it.wastage}% waste</div></td>
                    <td class="mono">${fmtNum(q, 1)} ${esc(it.unit)}</td>
                    <td class="mono">${fmtMoney2(it.rate)}</td>
                    <td class="mono" style="color:var(--cyan)">${fmtMoney2(sub)}</td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
          <div class="qty-row" style="margin-top:12px">
            <span>Total Assembly Material Cost</span>
            <strong class="mono" style="font-size:16px;color:var(--emerald)">${fmtMoney2(asm.items.reduce((s, it) => s + c.asmQty * it.factor * (1 + it.wastage / 100) * it.rate, 0))}</strong>
          </div>
          ` : '<div class="muted">No assemblies loaded.</div>'}
        </div>
      </div>
      <div id="cutlist-root"></div>
    `;

    const updateFloor = () => {
      c.length = Math.max(0.5, Number(document.getElementById('c-len').value) || 0);
      c.width = Math.max(0.5, Number(document.getElementById('c-wid').value) || 0);
      c.wastage = Number(document.getElementById('c-waste').value) || 0;
      c.rate = Math.max(0, Number(document.getElementById('c-rate').value) || 0);
      const n = c.length * c.width;
      const w = n * (c.wastage / 100);
      const p = n + w;
      document.getElementById('c-vis').textContent = `${fmtNum(n, 0)} SF`;
      document.getElementById('c-waste-lbl').textContent = `${c.wastage}%`;
      document.getElementById('c-net').textContent = `${fmtNum(n, 2)} SF`;
      document.getElementById('c-wqty').textContent = `${fmtNum(w, 2)} SF`;
      document.getElementById('c-purch').textContent = `${fmtNum(p, 2)} SF`;
      document.getElementById('c-cost').textContent = fmtMoney2(p * c.rate);
    };
    ['c-len', 'c-wid', 'c-waste', 'c-rate'].forEach(id => document.getElementById(id).oninput = updateFloor);
    const asel = document.getElementById('asm-select');
    const aqty = document.getElementById('asm-qty');
    if (asel) asel.onchange = () => { c.selectedAssemblyId = asel.value; renderCalculator(root); };
    if (aqty) aqty.onchange = () => { c.asmQty = Math.max(1, Number(aqty.value) || 1); renderCalculator(root); };
    const newAsmBtn = document.getElementById('btn-new-asm');
    if (newAsmBtn && window.BuildnestModules) {
      newAsmBtn.onclick = () => window.BuildnestModules.openNewAssemblyModal(
        { api, openModal, closeModal, toast },
        async () => { await loadActiveProject(false); renderCalculator(root); }
      );
    }
    if (window.BuildnestModules) {
      window.BuildnestModules.renderCutListPanel(document.getElementById('cutlist-root'), { state, toast });
    }
  }

  // ==================== 5. BOQ & COST ESTIMATION ====================
  function renderBOQ(root) {
    if (!state.projectDetail) { root.innerHTML = '<div class="panel">Select a project first.</div>'; return; }
    const { project, elements } = state.projectDetail;
    const boq = calc.computeBOQ(elements, project.costParams, state.scenario);
    const maxDisc = Math.max(...boq.byDiscipline.map(d => d.total), 1);

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Bill of Quantities &amp; Cost Estimate — ${esc(project.name)}</h2>
            <div class="small muted">Scenario: <strong>${esc(boq.scenarioLabel)}</strong> &bull; Dynamically synced with 2D Takeoff &amp; 3D Model Studio</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center" class="no-print">
            ${['ADMIN', 'ESTIMATOR', 'ENGINEER'].includes(state.user?.role) ? `
              <select id="boq-status-select" style="width:130px;padding:5px 8px;font-size:12px" aria-label="Project Status">
                ${['AI drafted', 'In review', 'Sent', 'Won'].map(st => `<option value="${st}" ${project.status === st ? 'selected' : ''}>${st}</option>`).join('')}
              </select>
            ` : ''}
            <div class="filter-pills">
              ${['low', 'average', 'high'].map(sc =>
                `<button class="pill ${state.scenario === sc ? 'active' : ''}" data-sc="${sc}">${sc.toUpperCase()}</button>`
              ).join('')}
            </div>
            <button id="btn-export-excel" class="btn btn-secondary btn-sm">Export Excel (Logo)</button>
            <button id="btn-export-csv" class="btn btn-ghost btn-sm">CSV</button>
            <button id="btn-proposal-pdf" class="btn btn-secondary btn-sm">Proposal PDF</button>
            <button id="btn-print-boq" class="btn btn-primary btn-sm">Print / Save PDF</button>
          </div>
        </div>

        <div class="four-col" style="margin-bottom:14px">
          <div class="kpi-card"><div class="kpi-label">Materials (+Wastage)</div><div class="kpi-value mono">${fmtMoney(boq.summary.totalMaterial)}</div><div class="kpi-sub">Wastage allowance: ${fmtMoney(boq.summary.totalWastageValue)}</div></div>
          <div class="kpi-card"><div class="kpi-label">Crew Labour</div><div class="kpi-value mono">${fmtMoney(boq.summary.totalLabour)}</div><div class="kpi-sub">${fmtNum(boq.summary.totalLabourHrs, 0)} crew hrs @ $${project.costParams.labourRate}/hr</div></div>
          <div class="kpi-card"><div class="kpi-label">Equip / OH / Profit / Tax</div><div class="kpi-value mono">${fmtMoney(boq.summary.equipmentCost + boq.summary.transportCost + boq.summary.overheadCost + boq.summary.profitCost + boq.summary.taxCost)}</div><div class="kpi-sub">Overhead ${project.costParams.overheadPct}% &bull; Profit ${project.costParams.profitPct}%</div></div>
          <div class="kpi-card"><div class="kpi-label">Grand Total Bid</div><div class="kpi-value mono" style="color:var(--cyan)">${fmtMoney(boq.summary.grandTotal)}</div><div class="kpi-sub">${elements.length} source-linked line items</div></div>
        </div>

        ${['ADMIN', 'ESTIMATOR', 'ENGINEER'].includes(state.user?.role) ? `
        <form id="boq-params-form" class="no-print" style="display:grid;grid-template-columns:repeat(7,1fr);gap:8px;align-items:end;background:rgba(2,9,38,0.5);border:1px solid var(--border);border-radius:10px;padding:10px 12px;margin-bottom:14px">
          <div class="field" style="margin:0"><label>Labour $/hr</label><input name="labourRate" type="number" min="0" step="1" value="${project.costParams.labourRate}" /></div>
          <div class="field" style="margin:0"><label>Equip %</label><input name="equipmentPct" type="number" min="0" max="100" step="0.5" value="${project.costParams.equipmentPct}" /></div>
          <div class="field" style="margin:0"><label>Transport %</label><input name="transportPct" type="number" min="0" max="100" step="0.5" value="${project.costParams.transportPct}" /></div>
          <div class="field" style="margin:0"><label>Tax %</label><input name="taxPct" type="number" min="0" max="50" step="0.25" value="${project.costParams.taxPct}" /></div>
          <div class="field" style="margin:0"><label>Overhead %</label><input name="overheadPct" type="number" min="0" max="100" step="0.5" value="${project.costParams.overheadPct}" /></div>
          <div class="field" style="margin:0"><label>Profit %</label><input name="profitPct" type="number" min="0" max="100" step="0.5" value="${project.costParams.profitPct}" /></div>
          <button type="submit" class="btn btn-secondary btn-sm" style="height:38px">Save Rates</button>
        </form>
        ` : ''}

        <h3 style="font-size:13px;margin:14px 0 10px;color:var(--cyan)">Cost Distribution by Discipline</h3>
        ${boq.byDiscipline.map(d => `
          <div class="bar-row">
            <div class="bar-row-top"><span>${esc(d.discipline)} (${d.count} items)</span><strong class="mono">${fmtMoney(d.total)}</strong></div>
            <div class="bar-track"><div class="bar-fill" style="width:${(d.total / maxDisc * 100).toFixed(1)}%"></div></div>
          </div>
        `).join('')}
      </div>

      <div class="panel">
        <div class="panel-head"><h3>Detailed Source-Linked BOQ Schedule</h3><span class="small muted">Click "3D" on any item to verify geometry</span></div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Code</th><th>Element</th><th>Discipline</th><th>Floor</th><th>Net Qty</th><th>Purchase Qty</th><th>Material</th><th>Labour</th><th>Total</th><th>Status</th><th class="no-print">Verify</th></tr>
            </thead>
            <tbody>
              ${boq.rows.map(r => `
                <tr>
                  <td class="mono" style="color:var(--cyan)">${esc(r.element_code)}</td>
                  <td><strong>${esc(r.name)}</strong><div class="small muted">${esc(r.material_spec || '')}</div></td>
                  <td>${esc(r.discipline)}</td>
                  <td class="mono">L${r.floor_level}</td>
                  <td class="mono">${fmtNum(r.netQty, 1)} ${esc(r.unit)}</td>
                  <td class="mono">${fmtNum(r.purchaseQty, 1)} ${esc(r.unit)}</td>
                  <td class="mono">${fmtMoney2(r.materialCost)}</td>
                  <td class="mono">${fmtMoney2(r.labourCost)}</td>
                  <td class="mono"><strong>${fmtMoney2(r.lineTotal)}</strong></td>
                  <td>${statusBadge(r.review_status)}</td>
                  <td class="no-print"><button class="btn btn-secondary btn-sm" data-boq-3d="${esc(r.id)}">3D</button></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    root.querySelectorAll('[data-sc]').forEach(b => b.onclick = () => {
      state.scenario = b.dataset.sc;
      renderBOQ(root);
    });
    root.querySelectorAll('[data-boq-3d]').forEach(b => b.onclick = () => {
      state.selectedElementId = b.dataset.boq3d;
      navigate('studio3d');
    });
    const stSel = document.getElementById('boq-status-select');
    if (stSel) stSel.onchange = async () => {
      try {
        await api.patch(`/api/projects/${project.id}`, { status: stSel.value });
        await loadActiveProject(false);
        await loadProjects(false);
        toast(`Project status updated to "${stSel.value}"`, 'ok');
      } catch (err) { toast(err.message, 'err'); }
    };
    const pForm = document.getElementById('boq-params-form');
    if (pForm) pForm.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(pForm);
      try {
        await api.patch(`/api/projects/${project.id}`, {
          costParams: {
            labourRate: Number(fd.get('labourRate')),
            equipmentPct: Number(fd.get('equipmentPct')),
            transportPct: Number(fd.get('transportPct')),
            taxPct: Number(fd.get('taxPct')),
            overheadPct: Number(fd.get('overheadPct')),
            profitPct: Number(fd.get('profitPct')),
            scenario: state.scenario
          }
        });
        await loadActiveProject(false);
        await loadProjects(false);
        toast('Saved cost estimation rates to SQL!', 'ok');
        renderBOQ(root);
      } catch (err) { toast(err.message, 'err'); }
    };
    document.getElementById('btn-export-excel').onclick = async () => {
      try {
        await calc.exportBOQToExcel(project, boq);
        toast('Exported Buildnest-branded Excel (.xls) with logo!', 'ok');
      } catch (err) { toast(err.message, 'err'); }
    };
    document.getElementById('btn-export-csv').onclick = () => {
      calc.exportBOQToCSV(project, boq);
      toast('Exported raw BOQ CSV file!', 'ok');
    };
    const propBtn = document.getElementById('btn-proposal-pdf');
    if (propBtn) propBtn.onclick = () => {
      window.BuildnestModules.openProposalModal(project, boq, { openModal, closeModal, calc });
    };
    document.getElementById('btn-print-boq').onclick = async () => {
      try {
        await calc.printBrandedPDF(project, boq, 'boq');
      } catch (err) { toast(err.message, 'err'); }
    };
  }

  // ==================== 6. PROCUREMENT (10-STEP WORKFLOW) ====================
  async function renderProcurement(root) {
    let orders = [];
    try {
      const res = await api.get('/api/procurement');
      orders = res.orders || [];
    } catch (err) {
      root.innerHTML = `<div class="panel"><div class="alert-err">${esc(err.message)}</div><button class="btn btn-secondary btn-sm" id="retry-po">Retry</button></div>`;
      document.getElementById('retry-po').onclick = () => renderProcurement(root);
      return;
    }
    const totalPO = orders.reduce((s, o) => s + o.total, 0);
    const canManage = ['ADMIN', 'PROCUREMENT', 'ENGINEER'].includes(state.user?.role);
    const canDelete = ['ADMIN', 'PROCUREMENT'].includes(state.user?.role);

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div><h2>10-Step Procurement &amp; Vendor Workflow</h2><span class="small muted">Commercial terms encrypted at rest with AES-256-GCM</span></div>
          ${['ADMIN', 'PROCUREMENT', 'ESTIMATOR'].includes(state.user?.role) && state.activeProjectId ? `<button id="btn-new-po" class="btn btn-primary btn-sm">+ Create RFQ / PO</button>` : ''}
        </div>
        <div class="workflow-steps">
          ${PO_STAGES.map((st, idx) => `<div class="wf-step"><strong>${idx + 1}. ${esc(st)}</strong>${orders.filter(o => o.stage === st).length} active</div>`).join('')}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <h3>Active Purchase Orders &amp; RFQs</h3>
          <span class="mono" style="color:var(--cyan);font-weight:700">Total Committed: ${fmtMoney(totalPO)}</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>PO #</th><th>Project</th><th>Vendor &amp; SKU</th><th>Material</th><th>Qty</th><th>Total</th><th>ETA</th><th>Stage</th><th>Action</th></tr></thead>
            <tbody>
              ${orders.length === 0 ? `<tr><td colspan="9" class="muted" style="text-align:center;padding:20px">No purchase orders yet.</td></tr>` : orders.map(o => {
                const idx = PO_STAGES.indexOf(o.stage);
                const nextStage = idx >= 0 && idx < PO_STAGES.length - 1 ? PO_STAGES[idx + 1] : null;
                return `
                <tr>
                  <td class="mono" style="color:var(--cyan)">${esc(o.poNumber)}</td>
                  <td><div class="small">${esc(o.projectCode)}</div></td>
                  <td><strong>${esc(o.vendorName)}</strong><div class="small muted mono">${esc(o.skuCode)}</div></td>
                  <td>${esc(o.materialName)}<div class="small muted">&#128274; ${esc(o.notes || '')}</div></td>
                  <td class="mono">${fmtNum(o.quantity, 0)} ${esc(o.unit)}</td>
                  <td class="mono"><strong>${fmtMoney2(o.total)}</strong></td>
                  <td class="mono">${esc(o.deliveryEta)}</td>
                  <td>${statusBadge(o.stage)}</td>
                  <td>
                    <div style="display:flex;gap:5px;align-items:center">
                      ${nextStage && canManage ? `<button class="btn btn-secondary btn-sm" data-adv-po="${esc(o.id)}" data-next="${esc(nextStage)}">Advance &rarr;</button>` : `<span class="small muted">${nextStage ? 'Restricted' : 'Done'}</span>`}
                      ${canDelete ? `<button class="btn btn-danger btn-sm" data-del-po="${esc(o.id)}" title="Delete Order">&times;</button>` : ''}
                    </div>
                  </td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    root.querySelectorAll('[data-adv-po]').forEach(b => b.onclick = async () => {
      try {
        await api.patch(`/api/procurement/${b.dataset.advPo}`, { stage: b.dataset.next });
        toast(`Order advanced to: ${b.dataset.next}`, 'ok');
        renderProcurement(root);
      } catch (err) { toast(err.message, 'err'); }
    });
    root.querySelectorAll('[data-del-po]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this procurement order?')) return;
      try {
        await api.del(`/api/procurement/${b.dataset.delPo}`);
        toast('Procurement order deleted.', 'ok');
        renderProcurement(root);
      } catch (err) { toast(err.message, 'err'); }
    });
    const newBtn = document.getElementById('btn-new-po');
    if (newBtn) newBtn.onclick = openNewPOModal;
  }

  // ==================== 7. SECURITY, SQL & AUDIT LOGS ====================
  async function renderSecurity(root) {
    let data;
    try {
      data = await api.get('/api/security/overview');
    } catch (err) {
      root.innerHTML = `<div class="panel"><div class="alert-err">${esc(err.message)}</div><button class="btn btn-secondary btn-sm" id="retry-sec">Retry</button></div>`;
      document.getElementById('retry-sec').onclick = () => renderSecurity(root);
      return;
    }
    const isAdmin = state.user?.role === 'ADMIN';
    root.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">Data Encryption</div><div class="kpi-value" style="font-size:20px;color:var(--emerald)">${esc(data.encryption.algorithm)}</div><div class="kpi-sub">Key FP: <span class="mono">${esc(data.encryption.keyFingerprint)}</span></div></div>
        <div class="kpi-card"><div class="kpi-label">SQL Database</div><div class="kpi-value mono" style="font-size:20px">${fmtNum(data.database.sizeBytes / 1024, 1)} KB</div><div class="kpi-sub">${esc(data.database.file)} &bull; WAL Mode</div></div>
        <div class="kpi-card"><div class="kpi-label">Active Users</div><div class="kpi-value mono">${data.users.length}</div><div class="kpi-sub">${data.encryption.activeSessions} active session(s)</div></div>
        <div class="kpi-card"><div class="kpi-label">Live SSE Sockets</div><div class="kpi-value mono">${data.encryption.onlineSseClients}</div><div class="kpi-sub">Real-time multi-user sync</div></div>
      </div>

      <div class="two-col">
        <div class="panel">
          <div class="panel-head"><h3>Live Encrypted SQL Storage Proof</h3><span class="badge b-emerald">&#128274; Verified</span></div>
          <p class="small muted">Below is the exact raw ciphertext stored inside the SQLite/PostgreSQL column versus the authorized decrypted value served to your RBAC role:</p>
          ${data.encryptionSample ? `
            <div class="small muted" style="margin-bottom:4px">Raw SQL Column (<span class="mono">projects.client_name_enc</span> for ${esc(data.encryptionSample.projectCode)}):</div>
            <div class="cipher-box">${esc(data.encryptionSample.rawCiphertextClient)}</div>
            <div class="small muted" style="margin:10px 0 4px">Authorized Decrypted View (${esc(state.user.role)}):</div>
            <div class="qty-row"><strong>${esc(data.encryptionSample.decryptedClient)}</strong><span class="badge b-cyan">GCM Tag Valid</span></div>
            <div class="small muted" style="margin-top:8px">Password KDF: <span class="mono">${esc(data.encryption.passwordKdf)}</span></div>
            <div class="small muted">Session Security: <span class="mono">${esc(data.encryption.sessionMode)}</span></div>
          ` : ''}
        </div>

        <div class="panel">
          <div class="panel-head"><h3>SQL Table Record Counts</h3><span class="badge b-cyan">PostgreSQL Ready</span></div>
          <div class="two-col">
            ${Object.entries(data.database.counts).map(([tbl, cnt]) =>
              `<div class="qty-row"><span class="mono">${esc(tbl)}</span><strong class="mono">${cnt}</strong></div>`
            ).join('')}
          </div>
          <div class="small muted" style="margin-top:10px">Enterprise PostgreSQL DDL with Row-Level Security (RLS) included at <span class="mono">db/postgres-schema.sql</span>.</div>
          <div class="qty-row" style="margin-top:8px">
            <span>PostgreSQL Server</span>
            <span class="badge ${data.postgres?.connected ? 'b-emerald' : (data.postgres?.configured ? 'b-amber' : 'b-slate')}">${data.postgres?.connected ? 'Connected' : (data.postgres?.configured ? 'Configured (offline)' : 'Ready (set DATABASE_URL)')}</span>
          </div>
          ${!data.postgres?.connected ? `<div class="small muted" style="margin-top:6px">To switch to PostgreSQL: install <span class="mono">npm install pg</span>, set <span class="mono">DATABASE_URL</span> in <span class="mono">.env</span>, and run <span class="mono">npm run db:init:pg</span> (or <span class="mono">docker compose up</span>).</div>` : `<div class="small muted mono" style="margin-top:6px">${esc(data.postgres.version || '')}</div>`}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>Multi-User Team &amp; RBAC Roles</h3><span class="small muted">${isAdmin ? 'Admin can update roles live' : 'Contact Admin to change roles'}</span></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>User</th><th>Email</th><th>Title</th><th>Role</th><th>Last Login</th></tr></thead>
            <tbody>
              ${data.users.map(u => `
                <tr>
                  <td><strong>${esc(u.full_name)}</strong></td>
                  <td class="mono small">${esc(u.email)}</td>
                  <td class="small muted">${esc(u.title || '')}</td>
                  <td>
                    ${isAdmin && u.id !== state.user.id ? `
                      <select data-role-user="${esc(u.id)}" style="width:140px;padding:5px 8px;font-size:12px">
                        ${['ADMIN', 'ESTIMATOR', 'ENGINEER', 'PROCUREMENT', 'VIEWER'].map(r => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${r}</option>`).join('')}
                      </select>
                    ` : statusBadge(u.role)}
                  </td>
                  <td class="mono small muted">${esc(u.last_login_at || 'Never')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>Immutable Security &amp; Activity Audit Log</h3><span class="small muted">Latest 40 events</span></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Timestamp (UTC)</th><th>Action</th><th>User</th><th>Resource</th><th>IP</th></tr></thead>
            <tbody>
              ${data.auditLogs.map(l => `
                <tr>
                  <td class="mono small muted">${esc(l.created_at)}</td>
                  <td class="mono small" style="color:var(--cyan)">${esc(l.action)}</td>
                  <td class="small">${esc(l.user_email || 'system')}</td>
                  <td class="small muted">${esc(l.resource_type || '')} ${l.resource_id ? `<span class="mono">${esc(l.resource_id)}</span>` : ''}</td>
                  <td class="mono small muted">${esc(l.ip_address)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    root.querySelectorAll('[data-role-user]').forEach(sel => sel.onchange = async () => {
      try {
        await api.patch(`/api/users/${sel.dataset.roleUser}/role`, { role: sel.value });
        toast(`Updated role to ${sel.value}`, 'ok');
        renderSecurity(root);
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  // ==================== 8. ARCHITECTURE & ROADMAP (FROM PDF) ====================
  function renderRoadmap(root) {
    const ecosystem = [
      ['AI Takeoff', 'Drawing intelligence & OCR'], ['CAD & BIM', '2D & 3D WebGL modeling'],
      ['Estimation', 'BOQ & scenario analysis'], ['Procurement', 'RFQ, vendors & PO'],
      ['Inventory', 'Material management'], ['Project Mgmt', 'CPM & scheduling'],
      ['Finance', 'Budget, actuals & profit'], ['CRM', 'Clients & proposals'],
      ['Real Estate', 'Development feasibility'], ['GIS', 'Land & infrastructure'],
      ['AI Assistant', 'Natural-language takeoff'], ['Robotics', 'Future site automation']
    ];
    const mvp = [
      ['Month 1', 'Core Platform', 'Auth, RBAC, SQL DB, encrypted PDF upload'],
      ['Month 2', 'Manual Takeoff', 'Drawing viewer, scale calibration, tools'],
      ['Month 3', 'AI Recognition', 'Walls, doors, windows, rooms, MEP'],
      ['Month 4', 'Engineering Engine', 'Assemblies, quantities, material breakdown'],
      ['Month 5', 'Estimation', 'BOQ, pricing, Excel/CSV & PDF reports'],
      ['Month 6', 'Commercial MVP', 'Hardening, security audits, subscriptions']
    ];
    const vision = [
      ['Phase 1', 'AI quantity takeoff'], ['Phase 2', 'Estimation and bidding'],
      ['Phase 3', 'Procurement & inventory ERP'], ['Phase 4', 'Complete construction ERP'],
      ['Phase 5', 'CAD, BIM & 3D reconstruction'], ['Phase 6', 'Real estate & infrastructure'],
      ['Phase 7', 'Drone & construction robotics']
    ];

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head"><h2>REP / Buildnest Solutions — Document Analysis &amp; Ecosystem</h2><span class="badge b-cyan">12 Modules</span></div>
        <div class="four-col">
          ${ecosystem.map(([t, d]) => `<div class="auth-pillar"><strong>${esc(t)}</strong><span>${esc(d)}</span></div>`).join('')}
        </div>
      </div>

      <div class="two-col">
        <div class="panel">
          <div class="panel-head"><h3>6-Month MVP Development Roadmap</h3></div>
          ${mvp.map(([m, t, d]) => `<div class="qty-row"><span><strong style="color:var(--cyan)">${esc(m)}</strong> &bull; ${esc(t)}</span><span class="small muted">${esc(d)}</span></div>`).join('')}
        </div>
        <div class="panel">
          <div class="panel-head"><h3>Long-Term Product Vision (Phase 1&ndash;7)</h3></div>
          ${vision.map(([p, d]) => `<div class="qty-row"><strong style="color:var(--emerald)">${esc(p)}</strong><span>${esc(d)}</span></div>`).join('')}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>Target Production Backend Architecture</h3></div>
        <div class="workflow-steps">
          <div class="wf-step"><strong>Presentation</strong>HTML/CSS/JS SPA + WebGL 3D</div>
          <div class="wf-step"><strong>API &amp; Security</strong>RBAC, CSRF, Rate Limit, Audit</div>
          <div class="wf-step"><strong>AI Engine</strong>Python / FastAPI / OpenCV</div>
          <div class="wf-step"><strong>Calc Engine</strong>Deterministic Geometry &amp; Cost</div>
          <div class="wf-step"><strong>SQL Database</strong>SQLite WAL / PostgreSQL RLS</div>
          <div class="wf-step"><strong>Encrypted Vault</strong>AES-256-GCM Drawings &amp; PII</div>
        </div>
      </div>
    `;
  }

  // ==================== MODALS ====================
  function openEditProjectModal(p) {
    openModal(`
      <h3>Edit Project — ${esc(p.code)}</h3>
      <form id="m-edit-prj-form">
        <div class="field"><label>Project Name *</label><input name="name" required value="${esc(p.name)}" /></div>
        <div class="two-col">
          <div class="field"><label>Client Name (AES-256 encrypted)</label><input name="clientName" required value="${esc(p.clientName)}" /></div>
          <div class="field"><label>Location</label><input name="location" required value="${esc(p.location)}" /></div>
        </div>
        <div class="field"><label>Status</label>
          <select name="status">
            ${['AI drafted', 'In review', 'Sent', 'Won'].map(st => `<option value="${st}" ${p.status === st ? 'selected' : ''}>${st}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Confidential Scope Notes (AES-256 encrypted)</label><textarea name="scopeNotes" rows="3">${esc(p.scopeNotes || '')}</textarea></div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Save Changes</button>
        </div>
      </form>
    `);
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('m-edit-prj-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api.patch(`/api/projects/${p.id}`, {
          name: fd.get('name'), clientName: fd.get('clientName'),
          location: fd.get('location'), status: fd.get('status'),
          scopeNotes: fd.get('scopeNotes')
        });
        closeModal();
        await loadProjects(false);
        if (state.activeProjectId === p.id) await loadActiveProject(false);
        toast('Project updated & re-encrypted!', 'ok');
        renderCurrentRoute(false);
      } catch (err) { toast(err.message, 'err'); }
    };
  }

  function openNewProjectModal() {
    openModal(`
      <h3>Create New Encrypted Project</h3>
      <form id="m-prj-form">
        <div class="field"><label>Project Name *</label><input name="name" required placeholder="e.g. Skyline Medical Plaza" /></div>
        <div class="two-col">
          <div class="field"><label>Client Name (AES-256 encrypted)</label><input name="clientName" required placeholder="e.g. Horizon Health" /></div>
          <div class="field"><label>Location</label><input name="location" required placeholder="e.g. Dallas, TX" /></div>
        </div>
        <div class="two-col">
          <div class="field"><label>Building Type</label>
            <select name="buildingType"><option>Commercial Mid-Rise</option><option>Industrial Warehouse</option><option>Residential Multi-Unit</option><option>Healthcare Facility</option></select>
          </div>
          <div class="field"><label>Floors Count (Generates 3D Model)</label><input name="floorsCount" type="number" min="1" max="6" value="3" /></div>
        </div>
        <div class="field"><label>Confidential Scope Notes (AES-256 encrypted)</label><textarea name="scopeNotes" rows="2" placeholder="Optional bid scope or PE requirements..."></textarea></div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Create &amp; Generate 3D Model</button>
        </div>
      </form>
    `);
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('m-prj-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await api.post('/api/projects', {
          name: fd.get('name'), clientName: fd.get('clientName'),
          location: fd.get('location'), buildingType: fd.get('buildingType'),
          floorsCount: Number(fd.get('floorsCount')), scopeNotes: fd.get('scopeNotes')
        });
        closeModal();
        state.activeProjectId = res.project.id;
        await loadProjects(false);
        await loadActiveProject(true);
        toast('Project created & encrypted in SQL database!', 'ok');
        navigate('studio3d');
      } catch (err) { toast(err.message, 'err'); }
    };
  }

  function openUploadSheetModal() {
    openModal(`
      <h3>Upload Encrypted Drawing Sheet</h3>
      <p class="small muted">Uploaded files (PNG, JPG, PDF, SVG) are encrypted server-side with <strong>AES-256-GCM</strong> and tagged with a <strong>SHA-256</strong> integrity checksum.</p>
      <form id="m-sht-form">
        <div class="two-col">
          <div class="field"><label>Sheet Number</label><input name="sheetNumber" required value="A-201" /></div>
          <div class="field"><label>Revision</label><input name="revision" required value="Rev A" /></div>
        </div>
        <div class="field"><label>Drawing Title</label><input name="title" required placeholder="e.g. Level 2 Reflected Ceiling Plan" /></div>
        <div class="two-col">
          <div class="field"><label>Discipline</label><select name="discipline"><option>Architectural</option><option>Structural</option><option>Mechanical</option><option>Electrical</option></select></div>
          <div class="field"><label>Floor Level</label><input name="floorLevel" type="number" min="1" max="10" value="1" /></div>
        </div>
        <div class="field"><label>Drawing File (max 8 MB)</label><input name="file" type="file" accept=".png,.jpg,.jpeg,.webp,.pdf,.svg,.dxf" /></div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Encrypt &amp; Upload</button>
        </div>
      </form>
    `);
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('m-sht-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const file = fd.get('file');
      let dataBase64 = null, fileName = null, mimeType = null;
      if (file && file.size > 0) {
        if (file.size > 8 * 1024 * 1024) return toast('File exceeds 8 MB limit', 'err');
        fileName = file.name;
        mimeType = file.type || 'application/octet-stream';
        dataBase64 = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.readAsDataURL(file);
        });
      }
      try {
        const res = await api.post(`/api/projects/${state.activeProjectId}/sheets`, {
          sheetNumber: fd.get('sheetNumber'), revision: fd.get('revision'),
          title: fd.get('title'), discipline: fd.get('discipline'),
          floorLevel: Number(fd.get('floorLevel')), fileName, mimeType, dataBase64
        });
        closeModal();
        await loadActiveProject(false);
        state.selectedSheetId = res.sheet.id;
        toast('Drawing encrypted (AES-256-GCM) & stored!', 'ok');
        renderTakeoff(document.getElementById('workspace-root'), false);
      } catch (err) { toast(err.message, 'err'); }
    };
  }

  function openNewPOModal() {
    openModal(`
      <h3>Create Procurement RFQ / Purchase Order</h3>
      <form id="m-po-form">
        <div class="field"><label>Material Package *</label><input name="materialName" required placeholder="e.g. R-21 Fiberglass Batt Insulation" /></div>
        <div class="two-col">
          <div class="field"><label>Vendor Name *</label><input name="vendorName" required placeholder="e.g. Apex Building Supply" /></div>
          <div class="field"><label>Supplier SKU</label><input name="skuCode" placeholder="INS-R21-ROLL" /></div>
        </div>
        <div class="three-col">
          <div class="field"><label>Quantity</label><input name="quantity" type="number" min="1" value="100" /></div>
          <div class="field"><label>Unit</label><input name="unit" value="SF" /></div>
          <div class="field"><label>Unit Price ($)</label><input name="unitPrice" type="number" step="0.01" value="1.15" /></div>
        </div>
        <div class="field"><label>Encrypted Commercial Terms / Notes</label><input name="notes" placeholder="Net-30, delivery dock #2" /></div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="m-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Create Encrypted PO</button>
        </div>
      </form>
    `);
    document.getElementById('m-cancel').onclick = closeModal;
    document.getElementById('m-po-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api.post('/api/procurement', {
          projectId: state.activeProjectId,
          materialName: fd.get('materialName'), vendorName: fd.get('vendorName'),
          skuCode: fd.get('skuCode'), quantity: Number(fd.get('quantity')),
          unit: fd.get('unit'), unitPrice: Number(fd.get('unitPrice')), notes: fd.get('notes')
        });
        closeModal();
        toast('Encrypted RFQ / PO created!', 'ok');
        renderProcurement(document.getElementById('workspace-root'));
      } catch (err) { toast(err.message, 'err'); }
    };
  }

  // ==================== BOOTSTRAP & EVENT WIRING ====================
  function bindGlobal() {
    document.querySelectorAll('[data-auth-tab]').forEach(tab => {
      tab.onclick = () => {
        document.querySelectorAll('[data-auth-tab]').forEach(t => t.classList.toggle('active', t === tab));
        const isLogin = tab.dataset.authTab === 'login';
        document.getElementById('login-form').classList.toggle('hidden', !isLogin);
        document.getElementById('register-form').classList.toggle('hidden', isLogin);
        document.getElementById('auth-error').classList.add('hidden');
      };
    });

    document.querySelectorAll('[data-demo]').forEach(btn => {
      btn.onclick = () => {
        document.querySelector('[data-auth-tab="login"]').click();
        document.getElementById('login-email').value = btn.dataset.demo;
        document.getElementById('login-password').value = 'Buildnest@2026';
        document.getElementById('login-form').requestSubmit();
      };
    });

    document.getElementById('login-form').onsubmit = async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('auth-error');
      errEl.classList.add('hidden');
      try {
        const res = await api.post('/api/auth/login', {
          email: document.getElementById('login-email').value,
          password: document.getElementById('login-password').value
        });
        state.user = res.user;
        api.setCsrfToken(res.csrfToken);
        showApp();
        await loadProjects(true);
        await loadActiveProject(true);
        navigate('dashboard');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    };

    document.getElementById('register-form').onsubmit = async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('auth-error');
      errEl.classList.add('hidden');
      try {
        const res = await api.post('/api/auth/register', {
          fullName: document.getElementById('reg-name').value,
          title: document.getElementById('reg-title').value,
          email: document.getElementById('reg-email').value,
          password: document.getElementById('reg-password').value
        });
        state.user = res.user;
        api.setCsrfToken(res.csrfToken);
        showApp();
        await loadProjects(true);
        await loadActiveProject(true);
        toast('Account created & authenticated!', 'ok');
        navigate('dashboard');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    };

    document.getElementById('btn-logout').onclick = async () => {
      try { await api.post('/api/auth/logout', {}); } catch (_) {}
      state.user = null;
      api.setCsrfToken(null);
      showAuth();
    };

    document.querySelectorAll('.nav-item, .mb-nav-btn[data-nav]').forEach(btn => {
      btn.onclick = () => navigate(btn.dataset.nav);
    });

    const menuBtn = document.getElementById('btn-menu-toggle');
    const mbMore = document.getElementById('mb-more-btn');
    const backdrop = document.getElementById('sidebar-backdrop');
    if (menuBtn) menuBtn.onclick = openDrawer;
    if (mbMore) mbMore.onclick = openDrawer;
    if (backdrop) backdrop.onclick = closeDrawer;

    const shareBtn = document.getElementById('btn-share-lan');
    if (shareBtn) {
      shareBtn.onclick = async () => {
        try {
          const net = await api.get('/api/network');
          const lanList = net.lanUrls?.length ? net.lanUrls : [net.localUrl];
          const primaryUrl = lanList[0];
          let qrSvg = '';
          try { if (window.BuildnestQR) qrSvg = window.BuildnestQR.toSVG(primaryUrl, 176); } catch (_) {}
          openModal(`
            <h3>&#128241; Open on Phone, Tablet or Other PC</h3>
            <p class="small muted">Scan this QR code with any phone/tablet camera on the <strong>same Wi-Fi network</strong>, or copy the link below:</p>
            ${qrSvg ? `<div style="display:flex;justify-content:center;padding:12px;margin:10px 0;background:#fff;border-radius:12px">${qrSvg}</div>` : ''}
            ${lanList.map((u) => `
              <div class="qty-row" style="gap:8px">
                <strong class="mono" style="color:var(--cyan);font-size:14px;word-break:break-all">${esc(u)}</strong>
                <button type="button" class="btn btn-primary btn-sm" data-copy-url="${esc(u)}">Copy</button>
              </div>
            `).join('')}
            <div class="small muted" style="margin-top:10px">This PC only: <span class="mono">${esc(net.localUrl)}</span></div>
            <div class="small muted" style="margin-top:6px">If a phone cannot connect, allow <strong>Node.js</strong> or TCP port <strong>${net.port}</strong> through Windows Defender Firewall (Private Network).</div>
            <div class="modal-actions">
              <button type="button" class="btn btn-secondary" id="m-cancel">Close</button>
            </div>
          `);
          document.getElementById('m-cancel').onclick = closeModal;
          document.querySelectorAll('[data-copy-url]').forEach(b => {
            b.onclick = async () => {
              const url = b.dataset.copyUrl;
              try {
                await navigator.clipboard.writeText(url);
                toast(`Copied: ${url}`, 'ok');
              } catch (_) {
                toast(`Select & copy: ${url}`, 'info');
              }
            };
          });
        } catch (err) { toast(err.message, 'err'); }
      };
    }

    document.getElementById('global-project-select').onchange = async (e) => {
      state.activeProjectId = e.target.value;
      await loadActiveProject(true);
      renderCurrentRoute(false);
    };

    document.getElementById('btn-new-project').onclick = openNewProjectModal;
    document.getElementById('modal-root').onclick = (e) => {
      if (e.target.id === 'modal-root') closeModal();
    };
  }

  async function init() {
    startLiveClock();
    bindGlobal();
    // If opened directly via file:// or VS Code Live Server (port 5500), auto-redirect to the live SQL server!
    const isLocalWrongOrigin = location.protocol === 'file:' ||
      (location.port === '5500' && ['127.0.0.1', 'localhost'].includes(location.hostname));
    if (isLocalWrongOrigin) {
      const targetUrl = 'http://127.0.0.1:3000';
      try {
        await fetch(`${targetUrl}/api/health`, { mode: 'no-cors', cache: 'no-store' });
        location.replace(targetUrl);
        return;
      } catch (_) {
        showAuth();
        const errEl = document.getElementById('auth-error');
        if (errEl) {
          errEl.classList.remove('hidden');
          errEl.style.background = 'rgba(41, 197, 246, 0.14)';
          errEl.style.borderColor = 'rgba(41, 197, 246, 0.45)';
          errEl.style.color = '#bae6fd';
          errEl.innerHTML = 'Start the local server by double-clicking <strong>START_BUILDNEST.bat</strong>, then <a href="http://127.0.0.1:3000" style="color:#38bdf8;font-weight:700;text-decoration:underline">open http://127.0.0.1:3000</a>.';
        }
        return;
      }
    }
    try {
      const me = await api.get('/api/auth/me');
      if (me && me.user) {
        state.user = me.user;
        api.setCsrfToken(me.csrfToken);
        showApp();
        await loadProjects(true);
        await loadActiveProject(true);
        navigate('dashboard');
      } else {
        showAuth();
      }
    } catch (_) {
      showAuth();
    }
  }

  // Global crash prevention guards
  window.addEventListener('error', (e) => {
    console.error('[Buildnest UI Error]', e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    console.error('[Buildnest Unhandled Promise]', e.reason);
  });

  init();
})();
