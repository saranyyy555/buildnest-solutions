/* Buildnest Solutions — Zero-Dependency ISO/IEC 18004 QR Code SVG Generator
 * Byte-mode, Versions 1..4, Error Correction Level L (up to 78 UTF-8 bytes)
 * Works 100% offline/LAN with zero external CDN calls.
 */
(function () {
  const VERSIONS = [
    null,
    { size: 21, dataBytes: 19, ecBytes: 7,  align: [] },
    { size: 25, dataBytes: 34, ecBytes: 10, align: [6, 18] },
    { size: 29, dataBytes: 55, ecBytes: 15, align: [6, 22] },
    { size: 33, dataBytes: 80, ecBytes: 20, align: [6, 26] }
  ];

  // GF(256) tables with primitive polynomial 0x11D
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function gfMul(a, b) {
    return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecCount) {
    const gen = rsGenerator(ecCount);
    const rem = new Uint8Array(ecCount);
    for (const byte of data) {
      const factor = byte ^ rem[0];
      rem.copyWithin(0, 1);
      rem[ecCount - 1] = 0;
      for (let i = 0; i < ecCount; i++) {
        rem[i] ^= gfMul(gen[i + 1], factor);
      }
    }
    return rem;
  }

  function encodeBits(text) {
    const utf8 = new TextEncoder().encode(String(text));
    let ver = 0;
    for (let v = 1; v < VERSIONS.length; v++) {
      if (utf8.length + 2 <= VERSIONS[v].dataBytes) { ver = v; break; }
    }
    if (!ver) throw new Error('Text too long for QR V4');
    const info = VERSIONS[ver];
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    pushBits(0b0100, 4); // Byte mode
    pushBits(utf8.length, 8);
    for (const b of utf8) pushBits(b, 8);
    const maxBits = info.dataBytes * 8;
    pushBits(0, Math.min(4, maxBits - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);
    const data = new Uint8Array(info.dataBytes);
    for (let i = 0; i < bits.length / 8; i++) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i * 8 + j];
      data[i] = byte;
    }
    const pads = [0xec, 0x11];
    for (let i = bits.length / 8, p = 0; i < info.dataBytes; i++, p++) data[i] = pads[p & 1];
    const ec = rsRemainder(data, info.ecBytes);
    const all = new Uint8Array(info.dataBytes + info.ecBytes);
    all.set(data, 0);
    all.set(ec, info.dataBytes);
    return { ver, info, codewords: all };
  }

  function formatBits(mask) {
    // EC Level L = 01
    const data = (0b01 << 3) | mask;
    let rem = data << 10;
    for (let i = 14; i >= 10; i--) {
      if (rem & (1 << i)) rem ^= 0x537 << (i - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function buildMatrix(text) {
    const { ver, info, codewords } = encodeBits(text);
    const n = info.size;
    const mod = Array.from({ length: n }, () => new Int8Array(n)); // 0 empty, 1 dark, -1 light
    const isFunc = Array.from({ length: n }, () => new Uint8Array(n));

    const setMod = (r, c, dark, fn = true) => {
      if (r < 0 || c < 0 || r >= n || c >= n) return;
      mod[r][c] = dark ? 1 : -1;
      if (fn) isFunc[r][c] = 1;
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || c < 0 || r >= n || c >= n) continue;
          const border = dr === -1 || dr === 7 || dc === -1 || dc === 7;
          const ring = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setMod(r, c, !border && (ring || core), true);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    // Alignment pattern (V2..V4)
    if (info.align.length >= 2) {
      const ar = info.align[1], ac = info.align[1];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setMod(ar + dr, ac + dc, dark, true);
        }
      }
    }

    // Timing patterns
    for (let i = 8; i < n - 8; i++) {
      setMod(6, i, i % 2 === 0, true);
      setMod(i, 6, i % 2 === 0, true);
    }

    // Reserve format info slots
    for (let i = 0; i <= 8; i++) {
      if (!isFunc[8][i]) setMod(8, i, false, true);
      if (!isFunc[i][8]) setMod(i, 8, false, true);
    }
    for (let i = 0; i < 8; i++) {
      if (!isFunc[8][n - 1 - i]) setMod(8, n - 1 - i, false, true);
      if (!isFunc[n - 1 - i][8]) setMod(n - 1 - i, 8, false, true);
    }
    setMod(4 * ver + 9, 8, true, true); // Dark module

    // Place data codewords in zig-zag
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    const nextBit = () => {
      if (bitIdx >= totalBits) return 0;
      const b = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
      bitIdx += 1;
      return b;
    };
    let up = true;
    for (let c = n - 1; c > 0; c -= 2) {
      if (c === 6) c -= 1;
      for (let i = 0; i < n; i++) {
        const r = up ? n - 1 - i : i;
        for (const col of [c, c - 1]) {
          if (!isFunc[r][col]) setMod(r, col, nextBit() === 1, false);
        }
      }
      up = !up;
    }

    // Apply Mask 0: (r + c) % 2 === 0
    const mask = 0;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!isFunc[r][c] && (r + c) % 2 === 0) {
          mod[r][c] = mod[r][c] === 1 ? -1 : 1;
        }
      }
    }

    // Write format bits
    const fmt = formatBits(mask);
    for (let i = 0; i <= 5; i++) setMod(8, i, ((fmt >> i) & 1) === 1, true);
    setMod(8, 7, ((fmt >> 6) & 1) === 1, true);
    setMod(8, 8, ((fmt >> 7) & 1) === 1, true);
    setMod(7, 8, ((fmt >> 8) & 1) === 1, true);
    for (let i = 9; i < 15; i++) setMod(14 - i, 8, ((fmt >> i) & 1) === 1, true);
    for (let i = 0; i < 8; i++) setMod(n - 1 - i, 8, ((fmt >> i) & 1) === 1, true);
    for (let i = 8; i < 15; i++) setMod(8, n - 15 + i, ((fmt >> i) & 1) === 1, true);

    return mod;
  }

  function toSVG(text, sizePx = 190) {
    const mod = buildMatrix(text);
    const n = mod.length;
    const quiet = 4;
    const total = n + quiet * 2;
    let d = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (mod[r][c] === 1) d += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${d}" fill="#020926"/></svg>`;
  }

  window.BuildnestQR = { toSVG, buildMatrix };
})();
