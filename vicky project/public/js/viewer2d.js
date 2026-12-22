/* Buildnest Solutions — Interactive 2D Blueprint Takeoff Canvas
 * Supports AI object detection overlays, manual Line/Polygon/Count tools,
 * pan/zoom, real uploaded drawing overlays, and natural-language commands.
 */
(function () {
  class TakeoffViewer2D {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.onSelect = opts.onSelect || (() => {});
      this.onMeasureCreated = opts.onMeasureCreated || (() => {});
      this.onCalibrated = opts.onCalibrated || (() => {});
      this.onPolygonUpdate = opts.onPolygonUpdate || (() => {});
      this.sheet = null;
      this.elements = [];
      this.selectedId = null;
      this.similarIds = new Set();
      this.showAI = true;
      this.showRevisionDiff = false;
      this.snapEnabled = true;
      this.tool = 'select'; // 'select' | 'line' | 'count' | 'calibrate' | 'polygon'
      this.polyPts = [];
      this.hoverWorld = null;
      this.zoom = 1.0;
      this.panX = 0;
      this.panY = 0;
      this.dragging = false;
      this.lastX = 0;
      this.lastY = 0;
      this.draftLine = null;
      this.bgImage = null;
      this.pxPerFoot = 13;

      this.bindEvents();
      this.resize();
    }

    setData(sheet, elements) {
      this.sheet = sheet;
      this.elements = elements || [];
      this.bgImage = null;
      if (sheet && sheet.byte_size > 0 && sheet.mime_type && sheet.mime_type.startsWith('image/')) {
        const img = new Image();
        img.onload = () => { this.bgImage = img; this.draw(); };
        img.src = `/api/sheets/${sheet.id}/file`;
      }
      this.draw();
    }

    setTool(t) {
      this.tool = t;
      this.draftLine = null;
      if (t !== 'polygon') this.polyPts = [];
      this.canvas.style.cursor = t === 'select' ? 'grab' : 'crosshair';
      this.onPolygonUpdate(this.polyPts);
      this.draw();
    }

    setSnapEnabled(v) {
      this.snapEnabled = !!v;
      this.draw();
    }

    setSimilarIds(ids) {
      this.similarIds = new Set(ids || []);
      this.draw();
    }

    finishPolygon() {
      if (this.polyPts.length < 3) return false;
      const pts = this.polyPts.slice();
      this.polyPts = [];
      this.onPolygonUpdate(this.polyPts);
      this.onMeasureCreated({
        kind: 'polygon',
        points: pts,
        floorLevel: Number(this.sheet?.floor_level) || 1
      });
      this.draw();
      return true;
    }

    snapPoint(wx, wz, anchor = null) {
      if (!this.snapEnabled) return { x: wx, z: wz };
      // Snap to 1-ft grid
      let x = Math.round(wx);
      let z = Math.round(wz);
      // Ortho 90° lock when close to horizontal/vertical from anchor point
      if (anchor) {
        const dx = Math.abs(x - anchor.x);
        const dz = Math.abs(z - anchor.z);
        if (dx > 0 && dz / dx < 0.18) z = anchor.z;
        else if (dz > 0 && dx / dz < 0.18) x = anchor.x;
      }
      return { x, z };
    }

    setShowAI(v) {
      this.showAI = !!v;
      this.draw();
    }

    setShowRevisionDiff(v) {
      this.showRevisionDiff = !!v;
      this.draw();
    }

    setZoom(z) {
      this.zoom = Math.max(0.45, Math.min(3.5, z));
      this.draw();
    }

    resetView() {
      this.zoom = 1.0;
      this.panX = 0;
      this.panY = 0;
      this.draw();
    }

    screenToWorld(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const cx = rect.width / 2 + this.panX;
      const cy = rect.height / 2 + this.panY;
      return {
        x: (sx - cx) / (this.pxPerFoot * this.zoom),
        z: (sy - cy) / (this.pxPerFoot * this.zoom)
      };
    }

    worldToScreen(wx, wz) {
      const w = this.canvas.clientWidth || 700;
      const h = this.canvas.clientHeight || 480;
      return {
        x: w / 2 + this.panX + wx * this.pxPerFoot * this.zoom,
        y: h / 2 + this.panY + wz * this.pxPerFoot * this.zoom
      };
    }

    getSheetElements() {
      if (!this.sheet) return this.elements;
      const fl = Number(this.sheet.floor_level) || 1;
      const disc = this.sheet.discipline;
      return this.elements.filter((e) => {
        if (disc === 'Structural') return Number(e.floor_level) === fl && ['slab', 'column', 'beam', 'roof'].includes(e.category);
        if (disc === 'Mechanical') return Number(e.floor_level) === fl && ['plumbing', 'hvac', 'wall'].includes(e.category);
        if (disc === 'Electrical') return Number(e.floor_level) === fl && ['electrical', 'wall'].includes(e.category);
        return Number(e.floor_level) === fl && ['wall', 'door', 'window', 'finish', 'column'].includes(e.category);
      });
    }

    hitTest(wx, wz) {
      const items = this.getSheetElements().slice().reverse();
      for (const el of items) {
        if (el.category === 'finish' || el.category === 'slab') continue;
        const hw = Math.max(0.9, Number(el.dim_w) / 2);
        const hd = Math.max(0.9, Number(el.dim_d) / 2);
        const cx = Number(el.pos_x) || 0;
        const cz = Number(el.pos_z) || 0;
        if (wx >= cx - hw && wx <= cx + hw && wz >= cz - hd && wz <= cz + hd) return el;
      }
      return null;
    }

    bindEvents() {
      const c = this.canvas;
      this._down = (e) => {
        const w = this.screenToWorld(e.clientX, e.clientY);
        if (this.tool === 'select') {
          const hit = this.hitTest(w.x, w.z);
          if (hit) {
            this.selectedId = hit.id;
            this.onSelect(hit);
            this.draw();
            return;
          }
          this.dragging = true;
          this.lastX = e.clientX;
          this.lastY = e.clientY;
        } else if (this.tool === 'line' || this.tool === 'calibrate') {
          const sp = this.snapPoint(w.x, w.z);
          this.draftLine = { x1: sp.x, z1: sp.z, x2: sp.x, z2: sp.z };
        } else if (this.tool === 'polygon') {
          const anchor = this.polyPts.length ? this.polyPts[this.polyPts.length - 1] : null;
          const sp = this.snapPoint(w.x, w.z, anchor);
          this.polyPts.push(sp);
          this.onPolygonUpdate(this.polyPts);
          this.draw();
        } else if (this.tool === 'count') {
          this.onMeasureCreated({
            kind: 'count',
            x: +w.x.toFixed(1),
            z: +w.z.toFixed(1),
            floorLevel: Number(this.sheet?.floor_level) || 1
          });
        }
      };
      this._move = (e) => {
        if (this.dragging) {
          this.panX += e.clientX - this.lastX;
          this.panY += e.clientY - this.lastY;
          this.lastX = e.clientX;
          this.lastY = e.clientY;
          this.draw();
        } else if (this.draftLine) {
          const w = this.screenToWorld(e.clientX, e.clientY);
          const sp = this.snapPoint(w.x, w.z, { x: this.draftLine.x1, z: this.draftLine.z1 });
          this.draftLine.x2 = sp.x;
          this.draftLine.z2 = sp.z;
          this.draw();
        } else if (this.tool === 'polygon' && this.polyPts.length > 0) {
          const w = this.screenToWorld(e.clientX, e.clientY);
          this.hoverWorld = this.snapPoint(w.x, w.z, this.polyPts[this.polyPts.length - 1]);
          this.draw();
        }
      };
      this._up = () => {
        if (this.dragging) this.dragging = false;
        if (this.draftLine) {
          const len = Math.hypot(this.draftLine.x2 - this.draftLine.x1, this.draftLine.z2 - this.draftLine.z1);
          if (len > 1.0) {
            if (this.tool === 'calibrate') {
              this.onCalibrated({ rawFt: +len.toFixed(2) });
            } else if (len > 1.5) {
              this.onMeasureCreated({
                kind: 'line',
                x1: this.draftLine.x1, z1: this.draftLine.z1,
                x2: this.draftLine.x2, z2: this.draftLine.z2,
                lengthFt: +(len * (Number(this.sheet?.scale_factor) || 1)).toFixed(1),
                floorLevel: Number(this.sheet?.floor_level) || 1
              });
            }
          }
          this.draftLine = null;
          this.draw();
        }
      };
      this._wheel = (e) => {
        e.preventDefault();
        this.setZoom(this.zoom * (e.deltaY > 0 ? 0.9 : 1.1));
      };
      this._resize = () => this.resize();
      c.style.touchAction = 'none';
      let pinchDist = 0;
      let tMoved = false;
      let tStartX = 0, tStartY = 0;

      this._tstart = (e) => {
        if (!e.touches.length) return;
        e.preventDefault();
        if (e.touches.length >= 2) {
          this.dragging = false;
          this.draftLine = null;
          pinchDist = Math.hypot(e.touches[1].clientX - e.touches[0].clientX, e.touches[1].clientY - e.touches[0].clientY);
          return;
        }
        const t = e.touches[0];
        tMoved = false;
        tStartX = this.lastX = t.clientX;
        tStartY = this.lastY = t.clientY;
        const w = this.screenToWorld(t.clientX, t.clientY);
        if (this.tool === 'select') {
          this.dragging = true;
        } else if (this.tool === 'line' || this.tool === 'calibrate') {
          const sp = this.snapPoint(w.x, w.z);
          this.draftLine = { x1: sp.x, z1: sp.z, x2: sp.x, z2: sp.z };
        } else if (this.tool === 'polygon') {
          const anchor = this.polyPts.length ? this.polyPts[this.polyPts.length - 1] : null;
          const sp = this.snapPoint(w.x, w.z, anchor);
          this.polyPts.push(sp);
          this.onPolygonUpdate(this.polyPts);
          this.draw();
        } else if (this.tool === 'count') {
          this.onMeasureCreated({ kind: 'count', x: +w.x.toFixed(1), z: +w.z.toFixed(1), floorLevel: Number(this.sheet?.floor_level) || 1 });
        }
      };
      this._tmove = (e) => {
        if (!e.touches.length) return;
        e.preventDefault();
        if (e.touches.length >= 2) {
          const d = Math.hypot(e.touches[1].clientX - e.touches[0].clientX, e.touches[1].clientY - e.touches[0].clientY);
          if (pinchDist > 10 && d > 10) this.setZoom(this.zoom * (d / pinchDist));
          pinchDist = d;
          return;
        }
        const t = e.touches[0];
        if (Math.hypot(t.clientX - tStartX, t.clientY - tStartY) > 6) tMoved = true;
        if (this.dragging) {
          this.panX += t.clientX - this.lastX;
          this.panY += t.clientY - this.lastY;
          this.lastX = t.clientX;
          this.lastY = t.clientY;
          this.draw();
        } else if (this.draftLine) {
          const w = this.screenToWorld(t.clientX, t.clientY);
          const sp = this.snapPoint(w.x, w.z, { x: this.draftLine.x1, z: this.draftLine.z1 });
          this.draftLine.x2 = sp.x;
          this.draftLine.z2 = sp.z;
          this.draw();
        }
      };
      this._tend = (e) => {
        if (this.tool === 'select' && !tMoved && e.changedTouches.length) {
          const t = e.changedTouches[0];
          const w = this.screenToWorld(t.clientX, t.clientY);
          const hit = this.hitTest(w.x, w.z);
          if (hit) {
            this.selectedId = hit.id;
            this.onSelect(hit);
            this.draw();
          }
        }
        this._up();
      };

      c.addEventListener('mousedown', this._down);
      window.addEventListener('mousemove', this._move);
      window.addEventListener('mouseup', this._up);
      c.addEventListener('wheel', this._wheel, { passive: false });
      c.addEventListener('touchstart', this._tstart, { passive: false });
      c.addEventListener('touchmove', this._tmove, { passive: false });
      c.addEventListener('touchend', this._tend, { passive: false });
      c.addEventListener('touchcancel', this._tend, { passive: false });
      window.addEventListener('resize', this._resize);
      if (typeof ResizeObserver !== 'undefined' && c.parentElement) {
        this._ro = new ResizeObserver(() => this.resize());
        this._ro.observe(c.parentElement);
      }
    }

    resize() {
      const parent = this.canvas.parentElement;
      if (!parent) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = parent.clientWidth || 720;
      const h = parent.clientHeight || 480;
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.draw();
    }

    draw() {
      const ctx = this.ctx;
      if (!ctx) return;
      const w = this.canvas.clientWidth || 720;
      const h = this.canvas.clientHeight || 480;
      ctx.fillStyle = '#040d2a';
      ctx.fillRect(0, 0, w, h);

      // CAD Blueprint Grid
      const step = this.pxPerFoot * this.zoom * 2;
      const ox = (w / 2 + this.panX) % step;
      const oy = (h / 2 + this.panY) % step;
      ctx.strokeStyle = 'rgba(41, 197, 246, 0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = ox; x < w; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let y = oy; y < h; y += step) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
      ctx.stroke();

      // Uploaded drawing image underlay (if attached)
      if (this.bgImage) {
        const iw = this.bgImage.width * this.zoom * 0.6;
        const ih = this.bgImage.height * this.zoom * 0.6;
        ctx.globalAlpha = 0.72;
        ctx.drawImage(this.bgImage, w/2 + this.panX - iw/2, h/2 + this.panY - ih/2, iw, ih);
        ctx.globalAlpha = 1;
      }

      const items = this.getSheetElements();
      // Draw room zones first (like Page 5 screenshot: Bedroom / Kitchen / Living)
      for (const el of items.filter((e) => e.category === 'finish' || e.category === 'slab')) {
        const p1 = this.worldToScreen(el.pos_x - el.dim_w/2, el.pos_z - el.dim_d/2);
        const rw = el.dim_w * this.pxPerFoot * this.zoom;
        const rh = el.dim_d * this.pxPerFoot * this.zoom;
        ctx.fillStyle = el.category === 'slab' ? 'rgba(71, 85, 105, 0.25)' : 'rgba(20, 83, 105, 0.28)';
        ctx.fillRect(p1.x, p1.y, rw, rh);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
        ctx.strokeRect(p1.x, p1.y, rw, rh);

        // Label architectural zone rooms
        if (this.sheet?.discipline === 'Architectural' && el.category === 'finish') {
          ctx.fillStyle = 'rgba(186, 230, 253, 0.55)';
          ctx.font = `600 ${Math.max(10, Math.round(12 * this.zoom))}px system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillText('SUITE / BEDROOM', p1.x + rw * 0.25, p1.y + rh * 0.24);
          ctx.fillText('KITCHEN / UTILITY', p1.x + rw * 0.75, p1.y + rh * 0.24);
          ctx.fillText('MAIN OPEN FLOOR', p1.x + rw * 0.5, p1.y + rh * 0.74);
          ctx.font = `500 ${Math.max(9, Math.round(10 * this.zoom))}px system-ui, sans-serif`;
          ctx.fillStyle = 'rgba(41, 197, 246, 0.7)';
          ctx.fillText(`${Math.round(el.dim_w * el.dim_d)} SF`, p1.x + rw * 0.5, p1.y + rh * 0.82);
        }
      }

      // Draw structural, walls, openings, MEP
      for (const el of items.filter((e) => !['finish', 'slab'].includes(e.category))) {
        const p1 = this.worldToScreen(el.pos_x - el.dim_w/2, el.pos_z - el.dim_d/2);
        const rw = Math.max(4, el.dim_w * this.pxPerFoot * this.zoom);
        const rh = Math.max(4, el.dim_d * this.pxPerFoot * this.zoom);
        const isSel = el.id === this.selectedId;
        const isSim = this.similarIds.has(el.id);

        if (this.showRevisionDiff) {
          // Highlight verified (cyan baseline) vs newly added/AI-detected (amber) vs flagged (rose delta)
          const diffCol = el.review_status === 'flagged' ? '#f43f5e' : (el.review_status === 'ai_detected' ? '#f59e0b' : '#0ea5e9');
          ctx.fillStyle = diffCol;
          ctx.globalAlpha = el.review_status === 'verified' ? 0.35 : 0.86;
          ctx.fillRect(p1.x, p1.y, rw, rh);
          ctx.globalAlpha = 1;
          ctx.lineWidth = el.review_status === 'verified' ? 1 : 2.2;
          ctx.strokeStyle = diffCol;
          ctx.strokeRect(p1.x, p1.y, rw, rh);
        } else if (isSim) {
          ctx.fillStyle = '#10b981';
          ctx.globalAlpha = 0.9;
          ctx.fillRect(p1.x, p1.y, rw, rh);
          ctx.globalAlpha = 1;
          ctx.lineWidth = 2.6;
          ctx.strokeStyle = '#d1fae5';
          ctx.strokeRect(p1.x, p1.y, rw, rh);
        } else if (this.showAI || isSel) {
          ctx.fillStyle = isSel ? '#29c5f6' : (el.color_hex || '#38bdf8');
          ctx.globalAlpha = isSel ? 0.92 : (el.review_status === 'flagged' ? 0.88 : 0.76);
          ctx.fillRect(p1.x, p1.y, rw, rh);
          ctx.globalAlpha = 1;
          ctx.lineWidth = isSel ? 2.5 : (el.review_status === 'flagged' ? 2 : 1);
          ctx.strokeStyle = isSel ? '#ffffff' : (el.review_status === 'flagged' ? '#fb7185' : 'rgba(186,230,253,0.65)');
          ctx.strokeRect(p1.x, p1.y, rw, rh);
        } else {
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
          ctx.lineWidth = 1.2;
          ctx.strokeRect(p1.x, p1.y, rw, rh);
        }

        if (this.showAI && (isSel || el.category === 'door' || el.category === 'window' || el.review_status === 'flagged')) {
          ctx.fillStyle = el.review_status === 'flagged' ? '#fecdd3' : '#e0f2fe';
          ctx.font = `600 9px system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillText(`${el.element_code} ${Math.round(el.confidence_pct)}%`, p1.x + rw / 2, p1.y - 4);
        }
      }

      // Dimension callouts around outer building footprint
      if (items.length) {
        const ref = items.find((e) => e.category === 'finish' || e.category === 'slab');
        if (ref) {
          const topL = this.worldToScreen(-ref.dim_w/2, -ref.dim_d/2);
          const topR = this.worldToScreen(ref.dim_w/2, -ref.dim_d/2);
          const botL = this.worldToScreen(-ref.dim_w/2, ref.dim_d/2);
          ctx.strokeStyle = 'rgba(41, 197, 246, 0.55)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(topL.x, topL.y - 20); ctx.lineTo(topR.x, topR.y - 20);
          ctx.moveTo(topL.x - 20, topL.y); ctx.lineTo(botL.x - 20, botL.y);
          ctx.stroke();
          ctx.fillStyle = '#38bdf8';
          ctx.font = '600 11px ui-monospace, monospace';
          ctx.textAlign = 'center';
          ctx.fillText(`${ref.dim_w.toFixed(1)} ft`, (topL.x + topR.x)/2, topL.y - 26);
          ctx.save();
          ctx.translate(topL.x - 28, (topL.y + botL.y)/2);
          ctx.rotate(-Math.PI/2);
          ctx.fillText(`${ref.dim_d.toFixed(1)} ft`, 0, 0);
          ctx.restore();
        }
      }

      // Active manual line measurement preview
      if (this.draftLine) {
        const a = this.worldToScreen(this.draftLine.x1, this.draftLine.z1);
        const b = this.worldToScreen(this.draftLine.x2, this.draftLine.z2);
        const len = Math.hypot(this.draftLine.x2 - this.draftLine.x1, this.draftLine.z2 - this.draftLine.z1);
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([6, 4]);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#facc15';
        ctx.font = '700 12px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(`${len.toFixed(1)} LF`, (a.x + b.x)/2, (a.y + b.y)/2 - 8);
      }

      // Active polygon room trace preview
      if (this.polyPts.length > 0) {
        const pts = this.hoverWorld && this.tool === 'polygon' ? [...this.polyPts, this.hoverWorld] : this.polyPts;
        ctx.beginPath();
        pts.forEach((pt, idx) => {
          const s = this.worldToScreen(pt.x, pt.z);
          if (idx === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        });
        if (pts.length >= 3) ctx.closePath();
        ctx.fillStyle = 'rgba(16, 185, 129, 0.24)';
        ctx.fill();
        ctx.strokeStyle = '#10b981';
        ctx.lineWidth = 2.4;
        ctx.stroke();
        for (const pt of this.polyPts) {
          const s = this.worldToScreen(pt.x, pt.z);
          ctx.fillStyle = '#d1fae5';
          ctx.beginPath(); ctx.arc(s.x, s.y, 4.5, 0, Math.PI * 2); ctx.fill();
        }
        if (window.TakeoffTools && pts.length >= 3) {
          const m = window.TakeoffTools.polygonMetrics(pts);
          const sc = this.worldToScreen(m.cx, m.cz);
          ctx.fillStyle = '#ecfdf5';
          ctx.font = '700 12px ui-monospace, monospace';
          ctx.textAlign = 'center';
          ctx.fillText(`${m.area} SF`, sc.x, sc.y);
        }
      }

      // Sheet watermark title block
      if (this.sheet) {
        ctx.fillStyle = 'rgba(2, 9, 38, 0.85)';
        ctx.strokeStyle = 'rgba(41, 197, 246, 0.35)';
        ctx.fillRect(14, h - 54, 290, 40);
        ctx.strokeRect(14, h - 54, 290, 40);
        ctx.fillStyle = '#38bdf8';
        ctx.font = '700 12px system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`${this.sheet.sheet_number}  •  ${this.sheet.revision}`, 24, h - 36);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '500 10px system-ui, sans-serif';
        ctx.fillText(`${this.sheet.title}  |  Scale ${this.sheet.scale_label || '1/4" = 1\''}`, 24, h - 22);
      }
    }

    destroy() {
      if (this._ro) this._ro.disconnect();
      this.canvas.removeEventListener('mousedown', this._down);
      window.removeEventListener('mousemove', this._move);
      window.removeEventListener('mouseup', this._up);
      this.canvas.removeEventListener('wheel', this._wheel);
      this.canvas.removeEventListener('touchstart', this._tstart);
      this.canvas.removeEventListener('touchmove', this._tmove);
      this.canvas.removeEventListener('touchend', this._tend);
      this.canvas.removeEventListener('touchcancel', this._tend);
      window.removeEventListener('resize', this._resize);
    }
  }

  window.TakeoffViewer2D = TakeoffViewer2D;
})();
