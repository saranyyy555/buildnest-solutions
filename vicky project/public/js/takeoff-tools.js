/* Buildnest Solutions — Smart Takeoff Utilities
 * 1) 1D Stock-Length Cut-List Optimizer (First-Fit Decreasing Bin Packing)
 * 2) Opening Cutout Deductions (Gross Wall SF - Doors/Windows = Net Finish SF)
 * 3) Shoelace Polygon Area & Perimeter
 * 4) Similar-Object Matcher
 */
(function () {
  /**
   * Optimize linear cuts into standard stock lengths minimizing offcut waste.
   * @param {number[]} cutLengths - desired cut lengths in ft
   * @param {number} stockLen - standard stock bar/pipe/stud length in ft
   * @param {number} kerf - saw blade kerf allowance per cut (ft)
   */
  function optimizeCutList(cutLengths, stockLen = 12, kerf = 0.02) {
    const stock = Math.max(1, Number(stockLen) || 12);
    const cuts = (cutLengths || [])
      .map(v => Number(v))
      .filter(v => Number.isFinite(v) && v > 0)
      .sort((a, b) => b - a); // First-Fit Decreasing

    const bars = [];
    const oversized = [];
    for (const len of cuts) {
      if (len > stock) { oversized.push(len); continue; }
      let placed = false;
      for (const bar of bars) {
        const needed = len + (bar.cuts.length > 0 ? kerf : 0);
        if (bar.remaining >= needed - 1e-6) {
          bar.cuts.push(len);
          bar.used += needed;
          bar.remaining = Math.max(0, stock - bar.used);
          placed = true;
          break;
        }
      }
      if (!placed) {
        bars.push({ stockLen: stock, cuts: [len], used: len, remaining: Math.max(0, stock - len) });
      }
    }

    const totalCut = cuts.filter(v => v <= stock).reduce((s, v) => s + v, 0);
    const totalStock = bars.length * stock;
    const totalWaste = Math.max(0, totalStock - totalCut);
    const efficiencyPct = totalStock > 0 ? +((totalCut / totalStock) * 100).toFixed(1) : 0;

    return { stockLen: stock, bars, oversized, totalCut: +totalCut.toFixed(2), totalStock: +totalStock.toFixed(2), totalWaste: +totalWaste.toFixed(2), efficiencyPct };
  }

  /**
   * Computes Gross Wall Surface Area minus Door & Window openings per project.
   */
  function computeOpeningsDeduction(elements) {
    const list = elements || [];
    const walls = list.filter(e => e.category === 'wall');
    const doors = list.filter(e => e.category === 'door');
    const windows = list.filter(e => e.category === 'window');

    const grossWallSF = walls.reduce((s, e) => s + Math.max(Number(e.dim_w) || 0, Number(e.dim_d) || 0) * (Number(e.dim_h) || 0), 0);
    const doorSF = doors.reduce((s, e) => s + (Number(e.dim_w) || 0) * (Number(e.dim_h) || 0), 0);
    const windowSF = windows.reduce((s, e) => s + (Number(e.dim_w) || 0) * (Number(e.dim_h) || 0), 0);
    const totalDeductionSF = doorSF + windowSF;
    const netFinishSF = Math.max(0, grossWallSF - totalDeductionSF);
    return {
      grossWallSF: Math.round(grossWallSF),
      doorSF: Math.round(doorSF),
      windowSF: Math.round(windowSF),
      totalDeductionSF: Math.round(totalDeductionSF),
      netFinishSF: Math.round(netFinishSF),
      extraStudsForOpenings: (doors.length + windows.length) * 2
    };
  }

  /**
   * Exact Shoelace polygon area & perimeter from [{x, z}, ...] points.
   */
  function polygonMetrics(pts) {
    if (!Array.isArray(pts) || pts.length < 3) return { area: 0, perimeter: 0, cx: 0, cz: 0, width: 0, depth: 0 };
    let area2 = 0, perim = 0;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      area2 += a.x * b.z - b.x * a.z;
      perim += Math.hypot(b.x - a.x, b.z - a.z);
      minX = Math.min(minX, a.x); maxX = Math.max(maxX, a.x);
      minZ = Math.min(minZ, a.z); maxZ = Math.max(maxZ, a.z);
    }
    return {
      area: +Math.abs(area2 / 2).toFixed(1),
      perimeter: +perim.toFixed(1),
      cx: +((minX + maxX) / 2).toFixed(2),
      cz: +((minZ + maxZ) / 2).toFixed(2),
      width: +Math.max(1, maxX - minX).toFixed(2),
      depth: +Math.max(1, maxZ - minZ).toFixed(2)
    };
  }

  /**
   * Finds all elements sharing category & discipline with the selected element.
   */
  function findSimilarElements(elements, refEl) {
    if (!refEl) return [];
    return (elements || []).filter(e => e.category === refEl.category && e.discipline === refEl.discipline);
  }

  window.TakeoffTools = {
    optimizeCutList,
    computeOpeningsDeduction,
    polygonMetrics,
    findSimilarElements
  };
})();
