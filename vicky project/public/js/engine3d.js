/* Buildnest Solutions — Zero-Dependency WebGL 3D BIM Model Studio
 * Renders source-linked architectural, structural & MEP building models
 * with Phong + hemisphere lighting, exploded floor views, X-ray mode,
 * discipline isolation, floor slicing, and exact ray-AABB picking.
 */
(function () {
  // Compact Mat4 / Vec3 math helpers (column-major for WebGL)
  const M4 = {
    identity() { return new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]); },
    perspective(fovy, aspect, near, far) {
      const f = 1.0 / Math.tan(fovy / 2);
      const nf = 1 / (near - far);
      return new Float32Array([
        f / aspect, 0, 0, 0,
        0, f, 0, 0,
        0, 0, (far + near) * nf, -1,
        0, 0, (2 * far * near) * nf, 0
      ]);
    },
    lookAt(eye, center, up) {
      let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
      let len = Math.hypot(zx, zy, zz) || 1;
      zx /= len; zy /= len; zz /= len;
      let xx = up[1] * zz - up[2] * zy;
      let xy = up[2] * zx - up[0] * zz;
      let xz = up[0] * zy - up[1] * zx;
      len = Math.hypot(xx, xy, xz) || 1;
      xx /= len; xy /= len; xz /= len;
      const yx = zy * xz - zz * xy;
      const yy = zz * xx - zx * xz;
      const yz = zx * xy - zy * xx;
      return new Float32Array([
        xx, yx, zx, 0,
        xy, yy, zy, 0,
        xz, yz, zz, 0,
        -(xx*eye[0]+xy*eye[1]+xz*eye[2]),
        -(yx*eye[0]+yy*eye[1]+yz*eye[2]),
        -(zx*eye[0]+zy*eye[1]+zz*eye[2]),
        1
      ]);
    },
    mul(a, b) {
      const out = new Float32Array(16);
      for (let c = 0; c < 4; c++) {
        for (let r = 0; r < 4; r++) {
          out[c*4+r] = a[0*4+r]*b[c*4+0] + a[1*4+r]*b[c*4+1] + a[2*4+r]*b[c*4+2] + a[3*4+r]*b[c*4+3];
        }
      }
      return out;
    },
    invert(m) {
      const inv = new Float32Array(16);
      inv[0] = m[5]*m[10]*m[15] - m[5]*m[11]*m[14] - m[9]*m[6]*m[15] + m[9]*m[7]*m[14] + m[13]*m[6]*m[11] - m[13]*m[7]*m[10];
      inv[4] = -m[4]*m[10]*m[15] + m[4]*m[11]*m[14] + m[8]*m[6]*m[15] - m[8]*m[7]*m[14] - m[12]*m[6]*m[11] + m[12]*m[7]*m[10];
      inv[8] = m[4]*m[9]*m[15] - m[4]*m[11]*m[13] - m[8]*m[5]*m[15] + m[8]*m[7]*m[13] + m[12]*m[5]*m[11] - m[12]*m[7]*m[9];
      inv[12] = -m[4]*m[9]*m[14] + m[4]*m[10]*m[13] + m[8]*m[5]*m[14] - m[8]*m[6]*m[13] - m[12]*m[5]*m[10] + m[12]*m[6]*m[9];
      inv[1] = -m[1]*m[10]*m[15] + m[1]*m[11]*m[14] + m[9]*m[2]*m[15] - m[9]*m[3]*m[14] - m[13]*m[2]*m[11] + m[13]*m[3]*m[10];
      inv[5] = m[0]*m[10]*m[15] - m[0]*m[11]*m[14] - m[8]*m[2]*m[15] + m[8]*m[3]*m[14] + m[12]*m[2]*m[11] - m[12]*m[3]*m[10];
      inv[9] = -m[0]*m[9]*m[15] + m[0]*m[11]*m[13] + m[8]*m[1]*m[15] - m[8]*m[3]*m[13] - m[12]*m[1]*m[11] + m[12]*m[3]*m[9];
      inv[13] = m[0]*m[9]*m[14] - m[0]*m[10]*m[13] - m[8]*m[1]*m[14] + m[8]*m[2]*m[13] + m[12]*m[1]*m[10] - m[12]*m[2]*m[9];
      inv[2] = m[1]*m[6]*m[15] - m[1]*m[7]*m[14] - m[5]*m[2]*m[15] + m[5]*m[3]*m[14] + m[13]*m[2]*m[7] - m[13]*m[3]*m[6];
      inv[6] = -m[0]*m[6]*m[15] + m[0]*m[7]*m[14] + m[4]*m[2]*m[15] - m[4]*m[3]*m[14] - m[12]*m[2]*m[7] + m[12]*m[3]*m[6];
      inv[10] = m[0]*m[5]*m[15] - m[0]*m[7]*m[13] - m[4]*m[1]*m[15] + m[4]*m[3]*m[13] + m[12]*m[1]*m[7] - m[12]*m[3]*m[5];
      inv[14] = -m[0]*m[5]*m[14] + m[0]*m[6]*m[13] + m[4]*m[1]*m[14] - m[4]*m[2]*m[13] - m[12]*m[1]*m[6] + m[12]*m[2]*m[5];
      inv[3] = -m[1]*m[6]*m[11] + m[1]*m[7]*m[10] + m[5]*m[2]*m[11] - m[5]*m[3]*m[10] - m[9]*m[2]*m[7] + m[9]*m[3]*m[6];
      inv[7] = m[0]*m[6]*m[11] - m[0]*m[7]*m[10] - m[4]*m[2]*m[11] + m[4]*m[3]*m[10] + m[8]*m[2]*m[7] - m[8]*m[3]*m[6];
      inv[11] = -m[0]*m[5]*m[11] + m[0]*m[7]*m[9] + m[4]*m[1]*m[11] - m[4]*m[3]*m[9] - m[8]*m[1]*m[7] + m[8]*m[3]*m[5];
      inv[15] = m[0]*m[5]*m[10] - m[0]*m[6]*m[9] - m[4]*m[1]*m[10] + m[4]*m[2]*m[9] + m[8]*m[1]*m[6] - m[8]*m[2]*m[5];
      let det = m[0]*inv[0] + m[1]*inv[4] + m[2]*inv[8] + m[3]*inv[12];
      if (Math.abs(det) < 1e-8) return null;
      det = 1.0 / det;
      for (let i = 0; i < 16; i++) inv[i] *= det;
      return inv;
    },
    transformVec4(m, v) {
      return [
        m[0]*v[0] + m[4]*v[1] + m[8]*v[2] + m[12]*v[3],
        m[1]*v[0] + m[5]*v[1] + m[9]*v[2] + m[13]*v[3],
        m[2]*v[0] + m[6]*v[1] + m[10]*v[2] + m[14]*v[3],
        m[3]*v[0] + m[7]*v[1] + m[11]*v[2] + m[15]*v[3]
      ];
    }
  };

  function hexToRgb(hex) {
    const h = String(hex || '#29c5f6').replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  // Unit cube positions + normals (36 verts)
  const CUBE_POS = new Float32Array([
    // +Z
    -0.5,-0.5, 0.5,  0.5,-0.5, 0.5,  0.5, 0.5, 0.5,  -0.5,-0.5, 0.5,  0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
    // -Z
     0.5,-0.5,-0.5, -0.5,-0.5,-0.5, -0.5, 0.5,-0.5,   0.5,-0.5,-0.5, -0.5, 0.5,-0.5,  0.5, 0.5,-0.5,
    // +X
     0.5,-0.5, 0.5,  0.5,-0.5,-0.5,  0.5, 0.5,-0.5,   0.5,-0.5, 0.5,  0.5, 0.5,-0.5,  0.5, 0.5, 0.5,
    // -X
    -0.5,-0.5,-0.5, -0.5,-0.5, 0.5, -0.5, 0.5, 0.5,  -0.5,-0.5,-0.5, -0.5, 0.5, 0.5, -0.5, 0.5,-0.5,
    // +Y
    -0.5, 0.5, 0.5,  0.5, 0.5, 0.5,  0.5, 0.5,-0.5,  -0.5, 0.5, 0.5,  0.5, 0.5,-0.5, -0.5, 0.5,-0.5,
    // -Y
    -0.5,-0.5,-0.5,  0.5,-0.5,-0.5,  0.5,-0.5, 0.5,  -0.5,-0.5,-0.5,  0.5,-0.5, 0.5, -0.5,-0.5, 0.5
  ]);
  const CUBE_NORM = new Float32Array([
    0,0,1, 0,0,1, 0,0,1, 0,0,1, 0,0,1, 0,0,1,
    0,0,-1,0,0,-1,0,0,-1,0,0,-1,0,0,-1,0,0,-1,
    1,0,0, 1,0,0, 1,0,0, 1,0,0, 1,0,0, 1,0,0,
    -1,0,0,-1,0,0,-1,0,0,-1,0,0,-1,0,0,-1,0,0,
    0,1,0, 0,1,0, 0,1,0, 0,1,0, 0,1,0, 0,1,0,
    0,-1,0,0,-1,0,0,-1,0,0,-1,0,0,-1,0,0,-1,0
  ]);
  // Unit cube edges (24 verts = 12 line segments)
  const CUBE_EDGE = new Float32Array([
    -0.5,-0.5,-0.5,  0.5,-0.5,-0.5,  0.5,-0.5,-0.5,  0.5,-0.5, 0.5,
     0.5,-0.5, 0.5, -0.5,-0.5, 0.5, -0.5,-0.5, 0.5, -0.5,-0.5,-0.5,
    -0.5, 0.5,-0.5,  0.5, 0.5,-0.5,  0.5, 0.5,-0.5,  0.5, 0.5, 0.5,
     0.5, 0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5,-0.5,
    -0.5,-0.5,-0.5, -0.5, 0.5,-0.5,  0.5,-0.5,-0.5,  0.5, 0.5,-0.5,
     0.5,-0.5, 0.5,  0.5, 0.5, 0.5, -0.5,-0.5, 0.5, -0.5, 0.5, 0.5
  ]);

  class BuildnestStudio3D {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.onSelect = opts.onSelect || (() => {});
      this.elements = [];
      this.selectedId = null;
      this.hoveredId = null;
      this.visibleDisciplines = new Set([
        'Structural Framing', 'Exterior Envelope', 'Interior Walls',
        'Doors & Windows', 'Plumbing', 'Electrical', 'HVAC', 'Architectural Finishes'
      ]);
      this.floorFilter = 'all'; // 'all' or number
      this.clipMaxY = 999; // Horizontal section slice elevation (ft)
      this.clashIds = new Set(); // Element IDs flagged by MEP/Structural clash detection
      this.explodeTarget = 0;
      this.explodeCurrent = 0;
      this.renderMode = 'shaded'; // 'shaded' | 'xray' | 'wireframe'
      this.autoRotate = false;

      // Spherical Orbit Camera
      this.yaw = 0.72;
      this.pitch = 0.48;
      this.distance = 82;
      this.target = [0, 14, 0];
      this.targetYaw = this.yaw;
      this.targetPitch = this.pitch;
      this.targetDist = this.distance;
      this.targetCenter = [...this.target];

      this.dragging = false;
      this.panMode = false;
      this.lastX = 0;
      this.lastY = 0;
      this.downX = 0;
      this.downY = 0;
      this.vpInv = null;
      this.eyePos = [0, 20, 80];
      this.rafId = null;
      this.destroyed = false;

      this.initGL();
      this.bindEvents();
      this.resize();
      this.loop();
    }

    initGL() {
      const gl = this.canvas.getContext('webgl', { antialias: true, alpha: false, preserveDrawingBuffer: false });
      this.gl = gl;
      if (!gl) {
        this.fallbackCtx = this.canvas.getContext('2d');
        return;
      }

      const compile = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        return s;
      };

      const solidProg = gl.createProgram();
      gl.attachShader(solidProg, compile(gl.VERTEX_SHADER, `
        attribute vec3 aPos;
        attribute vec3 aNorm;
        uniform mat4 uVP;
        uniform vec3 uTranslate;
        uniform vec3 uScale;
        varying vec3 vNorm;
        varying vec3 vWorldPos;
        void main() {
          vec3 wp = aPos * uScale + uTranslate;
          vWorldPos = wp;
          vNorm = aNorm;
          gl_Position = uVP * vec4(wp, 1.0);
        }
      `));
      gl.attachShader(solidProg, compile(gl.FRAGMENT_SHADER, `
        precision mediump float;
        varying vec3 vNorm;
        varying vec3 vWorldPos;
        uniform vec4 uColor;
        uniform vec3 uEye;
        uniform float uHighlight;
        void main() {
          vec3 n = normalize(vNorm);
          vec3 l1 = normalize(vec3(0.55, 0.85, 0.45));
          vec3 l2 = normalize(vec3(-0.6, 0.3, -0.5));
          vec3 viewDir = normalize(uEye - vWorldPos);
          float diff1 = max(dot(n, l1), 0.0);
          float diff2 = max(dot(n, l2), 0.0);
          float hemi = n.y * 0.5 + 0.5;
          vec3 halfVec = normalize(l1 + viewDir);
          float spec = pow(max(dot(n, halfVec), 0.0), 28.0) * 0.28;
          vec3 sky = vec3(0.24, 0.35, 0.54);
          vec3 gnd = vec3(0.08, 0.12, 0.22);
          vec3 ambient = mix(gnd, sky, hemi) * 0.65;
          vec3 lit = uColor.rgb * (ambient + diff1 * 0.72 + diff2 * 0.26) + vec3(spec);
          lit = mix(lit, vec3(0.22, 0.90, 1.0), uHighlight * 0.45);
          // Subtle rim glow on selected elements
          float rim = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
          lit += vec3(0.16, 0.78, 0.98) * rim * (0.14 + uHighlight * 0.65);
          gl_FragColor = vec4(lit, uColor.a);
        }
      `));
      gl.linkProgram(solidProg);
      this.solidProg = solidProg;
      this.sLoc = {
        aPos: gl.getAttribLocation(solidProg, 'aPos'),
        aNorm: gl.getAttribLocation(solidProg, 'aNorm'),
        uVP: gl.getUniformLocation(solidProg, 'uVP'),
        uTranslate: gl.getUniformLocation(solidProg, 'uTranslate'),
        uScale: gl.getUniformLocation(solidProg, 'uScale'),
        uColor: gl.getUniformLocation(solidProg, 'uColor'),
        uEye: gl.getUniformLocation(solidProg, 'uEye'),
        uHighlight: gl.getUniformLocation(solidProg, 'uHighlight')
      };

      const lineProg = gl.createProgram();
      gl.attachShader(lineProg, compile(gl.VERTEX_SHADER, `
        attribute vec3 aPos;
        uniform mat4 uVP;
        uniform vec3 uTranslate;
        uniform vec3 uScale;
        void main() {
          gl_Position = uVP * vec4(aPos * uScale + uTranslate, 1.0);
        }
      `));
      gl.attachShader(lineProg, compile(gl.FRAGMENT_SHADER, `
        precision mediump float;
        uniform vec4 uColor;
        void main() { gl_FragColor = uColor; }
      `));
      gl.linkProgram(lineProg);
      this.lineProg = lineProg;
      this.lLoc = {
        aPos: gl.getAttribLocation(lineProg, 'aPos'),
        uVP: gl.getUniformLocation(lineProg, 'uVP'),
        uTranslate: gl.getUniformLocation(lineProg, 'uTranslate'),
        uScale: gl.getUniformLocation(lineProg, 'uScale'),
        uColor: gl.getUniformLocation(lineProg, 'uColor')
      };

      this.posBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, CUBE_POS, gl.STATIC_DRAW);

      this.normBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.normBuf);
      gl.bufferData(gl.ARRAY_BUFFER, CUBE_NORM, gl.STATIC_DRAW);

      this.edgeBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeBuf);
      gl.bufferData(gl.ARRAY_BUFFER, CUBE_EDGE, gl.STATIC_DRAW);

      // Build architectural blueprint ground grid
      const gridVerts = [];
      const extent = 60, step = 4;
      for (let i = -extent; i <= extent; i += step) {
        gridVerts.push(i, -0.02, -extent, i, -0.02, extent);
        gridVerts.push(-extent, -0.02, i, extent, -0.02, i);
      }
      this.gridCount = gridVerts.length / 3;
      this.gridBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.gridBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(gridVerts), gl.STATIC_DRAW);
    }

    setElements(elements) {
      this.elements = elements || [];
      this.fitTarget();
    }

    fitTarget() {
      if (!this.elements.length) return;
      let maxY = 12;
      for (const e of this.elements) maxY = Math.max(maxY, Number(e.pos_y) + Number(e.dim_h) * 0.5);
      this.targetCenter = [0, maxY * 0.42, 0];
    }

    setPreset(name) {
      this.autoRotate = false;
      if (name === 'iso') { this.targetYaw = 0.72; this.targetPitch = 0.48; this.targetDist = 82; }
      else if (name === 'front') { this.targetYaw = 0.0; this.targetPitch = 0.14; this.targetDist = 78; }
      else if (name === 'side') { this.targetYaw = 1.57; this.targetPitch = 0.18; this.targetDist = 82; }
      else if (name === 'top') { this.targetYaw = 0.0; this.targetPitch = 1.48; this.targetDist = 92; }
    }

    setExploded(on) {
      this.explodeTarget = on ? 12.0 : 0.0;
    }

    setRenderMode(mode) {
      this.renderMode = mode;
    }

    setFloorFilter(level) {
      this.floorFilter = level;
    }

    setClipY(maxY) {
      this.clipMaxY = Number.isFinite(Number(maxY)) ? Number(maxY) : 999;
    }

    setClashIds(ids) {
      this.clashIds = new Set(ids || []);
    }

    setDisciplineVisible(disc, visible) {
      if (visible) this.visibleDisciplines.add(disc);
      else this.visibleDisciplines.delete(disc);
    }

    getEffectiveTransform(el) {
      const floorGap = (Number(el.floor_level) - 1) * this.explodeCurrent;
      return {
        x: Number(el.pos_x) || 0,
        y: (Number(el.pos_y) || 0) + floorGap,
        z: Number(el.pos_z) || 0,
        w: Math.max(0.15, Number(el.dim_w) || 1),
        h: Math.max(0.15, Number(el.dim_h) || 1),
        d: Math.max(0.15, Number(el.dim_d) || 1)
      };
    }

    getVisibleElements() {
      return this.elements.filter((el) => {
        if (!this.visibleDisciplines.has(el.discipline)) return false;
        if (this.floorFilter !== 'all' && Number(el.floor_level) !== Number(this.floorFilter)) return false;
        const bottomY = (Number(el.pos_y) || 0) - (Number(el.dim_h) || 0) / 2;
        if (bottomY > this.clipMaxY) return false;
        return true;
      });
    }

    pickAt(clientX, clientY) {
      if (!this.vpInv) return null;
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
      const ny = 1 - ((clientY - rect.top) / rect.height) * 2;
      const near = M4.transformVec4(this.vpInv, [nx, ny, -1, 1]);
      const far = M4.transformVec4(this.vpInv, [nx, ny, 1, 1]);
      const origin = [near[0]/near[3], near[1]/near[3], near[2]/near[3]];
      const end = [far[0]/far[3], far[1]/far[3], far[2]/far[3]];
      let dx = end[0] - origin[0], dy = end[1] - origin[1], dz = end[2] - origin[2];
      const len = Math.hypot(dx, dy, dz) || 1;
      dx /= len; dy /= len; dz /= len;

      let best = null;
      let bestT = Infinity;
      for (const el of this.getVisibleElements()) {
        const t = this.getEffectiveTransform(el);
        const min = [t.x - t.w/2, t.y - t.h/2, t.z - t.d/2];
        const max = [t.x + t.w/2, t.y + t.h/2, t.z + t.d/2];
        let tmin = -Infinity, tmax = Infinity;
        const dirs = [dx, dy, dz];
        for (let i = 0; i < 3; i++) {
          if (Math.abs(dirs[i]) < 1e-6) {
            if (origin[i] < min[i] || origin[i] > max[i]) { tmin = Infinity; break; }
          } else {
            let t1 = (min[i] - origin[i]) / dirs[i];
            let t2 = (max[i] - origin[i]) / dirs[i];
            if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
            tmin = Math.max(tmin, t1);
            tmax = Math.min(tmax, t2);
            if (tmin > tmax) break;
          }
        }
        if (tmin <= tmax && tmin > 0 && tmin < bestT) {
          bestT = tmin;
          best = el;
        }
      }
      return best;
    }

    bindEvents() {
      const c = this.canvas;
      this._onDown = (e) => {
        this.dragging = true;
        this.panMode = e.button === 2 || e.shiftKey;
        this.lastX = this.downX = e.clientX;
        this.lastY = this.downY = e.clientY;
        this.autoRotate = false;
      };
      this._onMove = (e) => {
        if (this.dragging) {
          const dx = e.clientX - this.lastX;
          const dy = e.clientY - this.lastY;
          this.lastX = e.clientX;
          this.lastY = e.clientY;
          if (this.panMode) {
            const panSpeed = this.distance * 0.0016;
            const rightX = Math.cos(this.yaw);
            const rightZ = -Math.sin(this.yaw);
            this.targetCenter[0] -= rightX * dx * panSpeed;
            this.targetCenter[2] -= rightZ * dx * panSpeed;
            this.targetCenter[1] += dy * panSpeed;
          } else {
            this.targetYaw -= dx * 0.0075;
            this.targetPitch = Math.max(0.06, Math.min(1.52, this.targetPitch + dy * 0.0065));
          }
        } else {
          const hit = this.pickAt(e.clientX, e.clientY);
          this.hoveredId = hit ? hit.id : null;
          c.style.cursor = hit ? 'pointer' : 'grab';
        }
      };
      this._onUp = (e) => {
        const moved = Math.hypot(e.clientX - this.downX, e.clientY - this.downY);
        this.dragging = false;
        if (moved < 5) {
          const hit = this.pickAt(e.clientX, e.clientY);
          this.selectedId = hit ? hit.id : null;
          this.onSelect(hit || null);
        }
      };
      this._onWheel = (e) => {
        e.preventDefault();
        this.targetDist = Math.max(22, Math.min(180, this.targetDist * (e.deltaY > 0 ? 1.09 : 0.91)));
      };
      this._onCtx = (e) => e.preventDefault();
      this._onResize = () => this.resize();
      this._onCtxLost = (e) => { e.preventDefault(); this.contextLost = true; };
      this._onCtxRestored = () => { this.contextLost = false; this.initGL(); this.resize(); };

      // Full multi-touch support for phones & tablets (1-finger orbit, 2-finger pinch zoom + pan, tap pick)
      c.style.touchAction = 'none';
      this.touchState = { active: false, moved: false, startX: 0, startY: 0, lastX: 0, lastY: 0, pinchDist: 0, midX: 0, midY: 0 };
      const touchDist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      const touchMid = (t1, t2) => [(t1.clientX + t2.clientX) / 2, (t1.clientY + t2.clientY) / 2];

      this._onTouchStart = (e) => {
        if (!e.touches.length) return;
        e.preventDefault();
        this.autoRotate = false;
        this.touchState.active = true;
        if (e.touches.length === 1) {
          const t = e.touches[0];
          this.touchState.moved = false;
          this.touchState.startX = this.touchState.lastX = t.clientX;
          this.touchState.startY = this.touchState.lastY = t.clientY;
        } else if (e.touches.length >= 2) {
          this.touchState.moved = true;
          this.touchState.pinchDist = touchDist(e.touches[0], e.touches[1]);
          const [mx, my] = touchMid(e.touches[0], e.touches[1]);
          this.touchState.midX = mx;
          this.touchState.midY = my;
        }
      };
      this._onTouchMove = (e) => {
        if (!this.touchState.active || !e.touches.length) return;
        e.preventDefault();
        if (e.touches.length === 1) {
          const t = e.touches[0];
          const dx = t.clientX - this.touchState.lastX;
          const dy = t.clientY - this.touchState.lastY;
          this.touchState.lastX = t.clientX;
          this.touchState.lastY = t.clientY;
          if (Math.hypot(t.clientX - this.touchState.startX, t.clientY - this.touchState.startY) > 6) {
            this.touchState.moved = true;
          }
          this.targetYaw -= dx * 0.009;
          this.targetPitch = Math.max(0.06, Math.min(1.52, this.targetPitch + dy * 0.0075));
        } else if (e.touches.length >= 2) {
          const d = touchDist(e.touches[0], e.touches[1]);
          if (this.touchState.pinchDist > 10 && d > 10) {
            const ratio = this.touchState.pinchDist / d;
            this.targetDist = Math.max(22, Math.min(180, this.targetDist * ratio));
          }
          this.touchState.pinchDist = d;
          const [mx, my] = touchMid(e.touches[0], e.touches[1]);
          const pdx = mx - this.touchState.midX;
          const pdy = my - this.touchState.midY;
          this.touchState.midX = mx;
          this.touchState.midY = my;
          const panSpeed = this.distance * 0.0018;
          this.targetCenter[0] -= Math.cos(this.yaw) * pdx * panSpeed;
          this.targetCenter[2] -= -Math.sin(this.yaw) * pdx * panSpeed;
          this.targetCenter[1] += pdy * panSpeed;
        }
      };
      this._onTouchEnd = (e) => {
        if (this.touchState.active && !this.touchState.moved && e.changedTouches.length) {
          const t = e.changedTouches[0];
          const hit = this.pickAt(t.clientX, t.clientY);
          this.selectedId = hit ? hit.id : null;
          this.onSelect(hit || null);
        }
        if (e.touches.length === 0) this.touchState.active = false;
        else if (e.touches.length === 1) {
          this.touchState.lastX = e.touches[0].clientX;
          this.touchState.lastY = e.touches[0].clientY;
        }
      };

      c.addEventListener('mousedown', this._onDown);
      window.addEventListener('mousemove', this._onMove);
      window.addEventListener('mouseup', this._onUp);
      c.addEventListener('wheel', this._onWheel, { passive: false });
      c.addEventListener('touchstart', this._onTouchStart, { passive: false });
      c.addEventListener('touchmove', this._onTouchMove, { passive: false });
      c.addEventListener('touchend', this._onTouchEnd, { passive: false });
      c.addEventListener('touchcancel', this._onTouchEnd, { passive: false });
      c.addEventListener('contextmenu', this._onCtx);
      c.addEventListener('webglcontextlost', this._onCtxLost, false);
      c.addEventListener('webglcontextrestored', this._onCtxRestored, false);
      window.addEventListener('resize', this._onResize);
      if (typeof ResizeObserver !== 'undefined' && c.parentElement) {
        this._ro = new ResizeObserver(() => this.resize());
        this._ro.observe(c.parentElement);
      }
    }

    resize() {
      const parent = this.canvas.parentElement;
      if (!parent) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = parent.clientWidth || 800;
      const h = parent.clientHeight || 520;
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
      if (this.gl) this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }

    renderFallback2D() {
      const ctx = this.fallbackCtx;
      if (!ctx) return;
      const w = this.canvas.width;
      const h = this.canvas.height;
      ctx.fillStyle = '#030c24';
      ctx.fillRect(0, 0, w, h);
      const scale = Math.min(w, h) / Math.max(40, this.distance * 1.15);
      const cosY = Math.cos(this.yaw), sinY = Math.sin(this.yaw);
      const proj = (x, y, z) => {
        const rx = x * cosY - z * sinY;
        const rz = x * sinY + z * cosY;
        return [w / 2 + rx * scale, h * 0.62 - (y - rz * 0.42 * Math.sin(this.pitch)) * scale];
      };
      const items = this.getVisibleElements().slice().sort((a, b) => (a.floor_level - b.floor_level) || (a.pos_y - b.pos_y));
      for (const el of items) {
        const t = this.getEffectiveTransform(el);
        const [px, py] = proj(t.x, t.y, t.z);
        const rw = Math.max(6, t.w * scale * 0.72);
        const rh = Math.max(4, t.h * scale * 0.72);
        ctx.fillStyle = el.id === this.selectedId ? '#29c5f6' : (el.color_hex || '#38bdf8');
        ctx.globalAlpha = el.category === 'window' ? 0.45 : 0.85;
        ctx.fillRect(px - rw / 2, py - rh / 2, rw, rh);
        ctx.strokeStyle = 'rgba(186,230,253,0.45)';
        ctx.strokeRect(px - rw / 2, py - rh / 2, rw, rh);
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#94a3b8';
      ctx.font = '12px system-ui, sans-serif';
      ctx.fillText('2D Isometric Fallback (WebGL unavailable on this GPU)', 14, h - 14);
    }

    render() {
      if (this.contextLost) return;
      const gl = this.gl;
      if (!gl) { this.renderFallback2D(); return; }
      if (this.autoRotate) this.targetYaw += 0.004;

      // Smooth damping
      this.yaw += (this.targetYaw - this.yaw) * 0.14;
      this.pitch += (this.targetPitch - this.pitch) * 0.14;
      this.distance += (this.targetDist - this.distance) * 0.14;
      this.explodeCurrent += (this.explodeTarget - this.explodeCurrent) * 0.12;
      for (let i = 0; i < 3; i++) this.target[i] += (this.targetCenter[i] - this.target[i]) * 0.14;

      const cx = Math.cos(this.pitch);
      const eye = [
        this.target[0] + this.distance * cx * Math.sin(this.yaw),
        this.target[1] + this.distance * Math.sin(this.pitch),
        this.target[2] + this.distance * cx * Math.cos(this.yaw)
      ];
      this.eyePos = eye;

      const aspect = this.canvas.width / Math.max(1, this.canvas.height);
      const proj = M4.perspective(0.72, aspect, 1.0, 420.0);
      const view = M4.lookAt(eye, this.target, [0, 1, 0]);
      const vp = M4.mul(proj, view);
      this.vpInv = M4.invert(vp);

      // Buildnest deep midnight navy space backdrop
      gl.clearColor(0.012, 0.036, 0.135, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

      // Draw Blueprint Ground Grid
      gl.useProgram(this.lineProg);
      gl.uniformMatrix4fv(this.lLoc.uVP, false, vp);
      gl.uniform3f(this.lLoc.uTranslate, 0, 0, 0);
      gl.uniform3f(this.lLoc.uScale, 1, 1, 1);
      gl.uniform4f(this.lLoc.uColor, 0.12, 0.42, 0.78, 0.22);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.gridBuf);
      gl.enableVertexAttribArray(this.lLoc.aPos);
      gl.vertexAttribPointer(this.lLoc.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.LINES, 0, this.gridCount);

      const visible = this.getVisibleElements();
      const opaques = [];
      const translucents = [];
      for (const el of visible) {
        const isGlass = el.category === 'window' || el.metadata?.transparent;
        const isXray = this.renderMode === 'xray' && ['wall', 'roof', 'slab', 'finish'].includes(el.category);
        if (isGlass || isXray) translucents.push({ el, alpha: isGlass ? 0.38 : 0.16 });
        else opaques.push({ el, alpha: 1.0 });
      }
      // Sort translucent back-to-front by distance to camera
      translucents.sort((a, b) => {
        const ta = this.getEffectiveTransform(a.el);
        const tb = this.getEffectiveTransform(b.el);
        const da = (ta.x - eye[0])**2 + (ta.y - eye[1])**2 + (ta.z - eye[2])**2;
        const db = (tb.x - eye[0])**2 + (tb.y - eye[1])**2 + (tb.z - eye[2])**2;
        return db - da;
      });

      const drawSolidList = (list, writeDepth) => {
        gl.depthMask(writeDepth);
        gl.useProgram(this.solidProg);
        gl.uniformMatrix4fv(this.sLoc.uVP, false, vp);
        gl.uniform3fv(this.sLoc.uEye, eye);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
        gl.enableVertexAttribArray(this.sLoc.aPos);
        gl.vertexAttribPointer(this.sLoc.aPos, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.normBuf);
        gl.enableVertexAttribArray(this.sLoc.aNorm);
        gl.vertexAttribPointer(this.sLoc.aNorm, 3, gl.FLOAT, false, 0, 0);

        for (const item of list) {
          const el = item.el;
          const t = this.getEffectiveTransform(el);
          const isClash = this.clashIds.has(el.id);
          const rgb = isClash && el.id !== this.selectedId ? [0.96, 0.25, 0.37] : hexToRgb(el.color_hex);
          const hl = el.id === this.selectedId ? 1.0 : (isClash ? 0.5 : (el.id === this.hoveredId ? 0.45 : 0.0));
          gl.uniform3f(this.sLoc.uTranslate, t.x, t.y, t.z);
          gl.uniform3f(this.sLoc.uScale, t.w, t.h, t.d);
          gl.uniform4f(this.sLoc.uColor, rgb[0], rgb[1], rgb[2], item.alpha);
          gl.uniform1f(this.sLoc.uHighlight, hl);
          gl.drawArrays(gl.TRIANGLES, 0, 36);
        }
        gl.depthMask(true);
      };

      if (this.renderMode !== 'wireframe') {
        drawSolidList(opaques, true);
        drawSolidList(translucents, false);
      }

      // Draw crisp blueprint edge wireframes
      gl.useProgram(this.lineProg);
      gl.uniformMatrix4fv(this.lLoc.uVP, false, vp);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeBuf);
      gl.enableVertexAttribArray(this.lLoc.aPos);
      gl.vertexAttribPointer(this.lLoc.aPos, 3, gl.FLOAT, false, 0, 0);
      for (const el of visible) {
        const t = this.getEffectiveTransform(el);
        const isSel = el.id === this.selectedId;
        const isHov = el.id === this.hoveredId;
        if (this.renderMode === 'shaded' && !isSel && !isHov && ['column', 'slab', 'finish'].includes(el.category) === false) {
          gl.uniform4f(this.lLoc.uColor, 0.25, 0.72, 0.98, 0.18);
        } else if (isSel) {
          gl.uniform4f(this.lLoc.uColor, 0.18, 0.95, 1.0, 0.98);
        } else if (isHov) {
          gl.uniform4f(this.lLoc.uColor, 0.55, 0.95, 1.0, 0.75);
        } else {
          const rgb = hexToRgb(el.color_hex);
          gl.uniform4f(this.lLoc.uColor, rgb[0]*1.15, rgb[1]*1.15, rgb[2]*1.25, this.renderMode === 'wireframe' ? 0.85 : 0.35);
        }
        const pad = isSel ? 1.015 : 1.002;
        gl.uniform3f(this.lLoc.uTranslate, t.x, t.y, t.z);
        gl.uniform3f(this.lLoc.uScale, t.w * pad, t.h * pad, t.d * pad);
        gl.drawArrays(gl.LINES, 0, 24);
      }
    }

    loop() {
      if (this.destroyed) return;
      this.render();
      this.rafId = requestAnimationFrame(() => this.loop());
    }

    destroy() {
      this.destroyed = true;
      if (this.rafId) cancelAnimationFrame(this.rafId);
      if (this._ro) this._ro.disconnect();
      const c = this.canvas;
      c.removeEventListener('mousedown', this._onDown);
      window.removeEventListener('mousemove', this._onMove);
      window.removeEventListener('mouseup', this._onUp);
      c.removeEventListener('wheel', this._onWheel);
      c.removeEventListener('touchstart', this._onTouchStart);
      c.removeEventListener('touchmove', this._onTouchMove);
      c.removeEventListener('touchend', this._onTouchEnd);
      c.removeEventListener('touchcancel', this._onTouchEnd);
      c.removeEventListener('contextmenu', this._onCtx);
      c.removeEventListener('webglcontextlost', this._onCtxLost);
      c.removeEventListener('webglcontextrestored', this._onCtxRestored);
      window.removeEventListener('resize', this._onResize);
    }
  }

  window.BuildnestStudio3D = BuildnestStudio3D;
})();
