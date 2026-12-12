/*
 * PDN RLC Equivalent Modeler - Shared Core (Zero Dependency, UMD, Air-Gapped Ready)
 * SPDX-License-Identifier: LicenseRef-Proprietary
 * License: Proprietary - Internal Use Only (see LICENSE)
 */
(function (root) {
  'use strict';

  const PARAM_ORDER_A = [
    'C_bulk', 'R_bulk', 'L_bulk',
    'C_m1', 'R_m1', 'L_m1',
    'C_m2', 'R_m2', 'L_m2',
  ];

  const PARAM_ORDER_B = [
    'C_bulk', 'R_bulk', 'L_bulk',
    'R_plane', 'L_plane',
    'C_m1', 'R_m1', 'L_m1',
    'C_m2', 'R_m2', 'L_m2',
    'L_dut',
  ];

  function cInv(r, i) {
    const d = r * r + i * i;
    return (d === 0 || isNaN(d)) ? [1e9, 0] : [r / d, -i / d];
  }

  function zMag(z) {
    const mag = Math.sqrt(z.re * z.re + z.im * z.im);
    return isNaN(mag) ? 1e-4 : mag;
  }

  // Model A: Single-Bus 3-Branch Parallel RLC Complex Impedance
  // opts.vrmPort: 'open' (Z22, default) | 'short' (ideal VRM voltage source, Rdc + jw*Lvrm shunted to GND)
  function zModelA(f, p, opts = {}) {
    const [Cb, Rb, Lb, C1, R1, L1, C2, R2, L2] = p;
    const w = 2 * Math.PI * f;

    const zb_r = Rb, zb_i = (w * Lb) - (1 / Math.max(1e-15, w * Cb));
    const z1_r = R1, z1_i = (w * L1) - (1 / Math.max(1e-15, w * C1));
    const z2_r = R2, z2_i = (w * L2) - (1 / Math.max(1e-15, w * C2));

    const yb = cInv(zb_r, zb_i);
    const y1 = cInv(z1_r, z1_i);
    const y2 = cInv(z2_r, z2_i);

    let yt_r = yb[0] + y1[0] + y2[0];
    let yt_i = yb[1] + y1[1] + y2[1];

    if (opts.vrmPort === 'short') {
      const rVrm = opts.Rdc > 0 ? opts.Rdc : 0;
      const lVrm = opts.Lvrm > 0 ? opts.Lvrm : 0;
      if (rVrm > 0 || lVrm > 0) {
        const yVrm = cInv(rVrm, w * lVrm);
        yt_r += yVrm[0];
        yt_i += yVrm[1];
      }
    }

    const zt = cInv(yt_r, yt_i);
    return { re: zt[0], im: zt[1] };
  }

  // Model B: Pi-Ladder Complex Impedance
  // opts.vrmPort: 'open' (Z22, default) | 'short' (ideal VRM voltage source, RdcSeries + jw*Lvrm shunted at Node_Bulk)
  function zModelB(f, p, opts = {}) {
    const [Cb, Rb, Lb, Rplane, Lplane, C1, R1, L1, C2, R2, L2, Ldut] = p;
    const w = 2 * Math.PI * f;

    const zb_r = Rb, zb_i = (w * Lb) - (1 / Math.max(1e-15, w * Cb));
    let z_node_bulk_r = zb_r;
    let z_node_bulk_i = zb_i;

    if (opts.vrmPort === 'short') {
      const rVrm = opts.RdcSeries > 0 ? opts.RdcSeries : 0;
      const lVrm = opts.Lvrm > 0 ? opts.Lvrm : 0;
      if (rVrm > 0 || lVrm > 0) {
        const yb_only = cInv(zb_r, zb_i);
        const yVrm = cInv(rVrm, w * lVrm);
        const z_nb = cInv(yb_only[0] + yVrm[0], yb_only[1] + yVrm[1]);
        z_node_bulk_r = z_nb[0];
        z_node_bulk_i = z_nb[1];
      }
    }

    const zp_r = Rplane, zp_i = w * Lplane;
    const z_to_bulk_r = zp_r + z_node_bulk_r;
    const z_to_bulk_i = zp_i + z_node_bulk_i;

    const z1_r = R1, z1_i = (w * L1) - (1 / Math.max(1e-15, w * C1));
    const z2_r = R2, z2_i = (w * L2) - (1 / Math.max(1e-15, w * C2));

    const y_bulk = cInv(z_to_bulk_r, z_to_bulk_i);
    const y1 = cInv(z1_r, z1_i);
    const y2 = cInv(z2_r, z2_i);

    const yt_r = y_bulk[0] + y1[0] + y2[0];
    const yt_i = y_bulk[1] + y1[1] + y2[1];

    const z_mlcc = cInv(yt_r, yt_i);
    return { re: z_mlcc[0], im: z_mlcc[1] + (w * Ldut) };
  }

  // Nelder-Mead Simplex Optimizer (T2.5: fixed log-space step + dual convergence criterion)
  function nelderMead(fn, x0, optsOrMaxIter = {}, tolArg) {
    let maxIter = 3500;
    let tol = 1e-8;
    let step = 0.4;
    if (typeof optsOrMaxIter === 'number') {
      maxIter = optsOrMaxIter;
      if (tolArg !== undefined) tol = tolArg;
    } else if (optsOrMaxIter && typeof optsOrMaxIter === 'object') {
      if (optsOrMaxIter.maxIter !== undefined) maxIter = optsOrMaxIter.maxIter;
      if (optsOrMaxIter.tol !== undefined) tol = optsOrMaxIter.tol;
      if (optsOrMaxIter.step !== undefined) step = optsOrMaxIter.step;
    }

    const n = x0.length;
    let sim = [x0.slice()];
    for (let i = 0; i < n; i++) {
      const p = x0.slice();
      p[i] = x0[i] + step;
      sim.push(p);
    }
    let f = sim.map(fn);

    const alpha = 1.0, beta = 2.0, gamma = 0.5, delta = 0.5;
    for (let iter = 0; iter < maxIter; iter++) {
      const idx = Array.from({ length: n + 1 }, (_, i) => i).sort((a, b) => f[a] - f[b]);
      sim = idx.map(i => sim[i]);
      f = idx.map(i => f[i]);

      let maxDiam = 0;
      for (let i = 1; i <= n; i++) {
        for (let j = 0; j < n; j++) {
          const d = Math.abs(sim[i][j] - sim[0][j]);
          if (d > maxDiam) maxDiam = d;
        }
      }
      if (Math.abs(f[n] - f[0]) < tol * (Math.abs(f[0]) + 1e-30) && maxDiam < 1e-10) break;

      const xbar = new Array(n).fill(0);
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) xbar[j] += sim[i][j];
      }
      for (let j = 0; j < n; j++) xbar[j] /= n;

      const xr = xbar.map((x, j) => x + alpha * (x - sim[n][j]));
      const fxr = fn(xr);

      if (fxr < f[0]) {
        const xe = xbar.map((x, j) => x + beta * (xr[j] - x));
        const fxe = fn(xe);
        if (fxe < fxr) { sim[n] = xe; f[n] = fxe; }
        else { sim[n] = xr; f[n] = fxr; }
      } else if (fxr < f[n - 1]) {
        sim[n] = xr; f[n] = fxr;
      } else {
        const xc = xbar.map((x, j) => x + gamma * (sim[n][j] - x));
        const fxc = fn(xc);
        if (fxc < f[n]) { sim[n] = xc; f[n] = fxc; }
        else {
          for (let i = 1; i <= n; i++) {
            sim[i] = sim[i].map((x, j) => sim[0][j] + delta * (x - sim[0][j]));
            f[i] = fn(sim[i]);
          }
        }
      }
    }
    return sim[0];
  }

  // T2.4: Strict engineering unit parser
  // kind: 'freq' | 'ohm' | 'generic' (boolean true -> 'freq', false -> 'generic' for compat)
  function parseSmartValueDetailed(raw, defaultVal, kind = 'generic', allowZero = false) {
    const normKind = kind === true ? 'freq' : (kind === false ? 'generic' : (kind || 'generic'));
    if (raw === undefined || raw === null) return { value: defaultVal, valid: false };
    const s = String(raw).trim().replace(/[,\s]+/g, '');
    if (s === '') return { value: defaultVal, valid: false };

    const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(.*)$/i.exec(s);
    if (!m) return { value: defaultVal, valid: false };

    const numVal = parseFloat(m[1]);
    if (isNaN(numVal) || !isFinite(numVal)) return { value: defaultVal, valid: false };

    let suffix = m[2];

    // Strip trailing unit tokens carefully
    if (/hz$/i.test(suffix)) {
      suffix = suffix.slice(0, -2);
    } else if (/ohms?$/i.test(suffix)) {
      suffix = suffix.replace(/ohms?$/i, '');
    } else if (/[Ωω]$/.test(suffix)) {
      suffix = suffix.slice(0, -1);
    } else if (suffix.length >= 2 && /[fhsav]$/i.test(suffix)) {
      // e.g. uF, pH, ns, mA, mV, fF, nF, uH
      suffix = suffix.slice(0, -1);
    } else if (suffix.length === 1 && /^[FHSAVhsav]$/.test(suffix)) {
      // Single-letter base unit (note: lowercase 'f' is femto prefix, uppercase 'F' is Farad)
      suffix = '';
    }

    let multiplier = 1.0;
    if (suffix === '') {
      multiplier = 1.0;
    } else if (/^meg$/i.test(suffix)) {
      multiplier = 1e6;
    } else if (suffix === 't' || suffix === 'T') {
      multiplier = 1e12;
    } else if (suffix === 'g' || suffix === 'G') {
      multiplier = 1e9;
    } else if (suffix === 'M') {
      multiplier = 1e6;
    } else if (suffix === 'm') {
      multiplier = (normKind === 'freq') ? 1e6 : 1e-3;
    } else if (suffix === 'k' || suffix === 'K') {
      multiplier = 1e3;
    } else if (suffix === 'u' || suffix === 'U' || suffix === 'µ' || suffix === 'μ') {
      multiplier = 1e-6;
    } else if (suffix === 'n' || suffix === 'N') {
      multiplier = 1e-9;
    } else if (suffix === 'p' || suffix === 'P') {
      multiplier = 1e-12;
    } else if (suffix === 'f') {
      multiplier = 1e-15;
    } else {
      return { value: defaultVal, valid: false };
    }

    const result = numVal * multiplier;
    if (allowZero) {
      if (result < 0) return { value: defaultVal, valid: false };
      return { value: result === 0 ? 0 : result, valid: true };
    }
    if (result <= 0) return { value: defaultVal, valid: false };
    return { value: result, valid: true };
  }

  function parseSmartValue(raw, defaultVal, kind = 'generic', allowZero = false) {
    return parseSmartValueDetailed(raw, defaultVal, kind, allowZero).value;
  }

  function defaultInitA(targets) {
    const f_cap = targets[0].f, z_cap = targets[0].z;
    const z_sh = targets[1].z;
    const f_v1 = targets[3].f, z_v1 = targets[3].z;
    const f_v2 = targets[5].f, z_v2 = targets[5].z;
    const w1 = 2 * Math.PI * f_v1;
    const w2 = 2 * Math.PI * f_v2;
    const C1_init = 600e-6;
    const L1_init = 1.0 / (w1 * w1 * C1_init);
    const C2_init = 20e-6;
    const L2_init = 1.0 / (w2 * w2 * C2_init);
    const Cb_init = 1.0 / (2 * Math.PI * f_cap * z_cap);
    return [
      Cb_init, z_sh, 20e-9,
      C1_init, z_v1, L1_init,
      C2_init, z_v2, L2_init,
    ];
  }

  function defaultInitB(targets) {
    const f_cap = targets[0].f, z_cap = targets[0].z;
    const z_sh = targets[1].z;
    const f_v1 = targets[3].f, z_v1 = targets[3].z;
    const f_v2 = targets[5].f, z_v2 = targets[5].z;
    const w1 = 2 * Math.PI * f_v1;
    const w2 = 2 * Math.PI * f_v2;
    const C1_init = 700e-6;
    const L1_init = 1.0 / (w1 * w1 * C1_init);
    const C2_init = 20e-6;
    const L2_init = 1.0 / (w2 * w2 * C2_init);
    const Cb_init = 1.0 / (2 * Math.PI * f_cap * z_cap);
    return [
      Cb_init, z_sh, 15e-9,
      0.0002, 60e-12,
      C1_init, z_v1 * 0.8, L1_init,
      C2_init, z_v2 * 0.8, L2_init,
      45e-12,
    ];
  }

  function fitMarkers(modelName, targets, p0, opts = {}) {
    const isB = modelName === 'B' || modelName === 'b';
    const order = isB ? PARAM_ORDER_B : PARAM_ORDER_A;
    const vrmPort = opts.vrmPort || 'open';
    const rTotal = opts.R_total;
    const rdcForA = opts.Rdc !== undefined ? opts.Rdc : rTotal;
    const Lvrm = opts.Lvrm > 0 ? opts.Lvrm : 0;
    const maxIter = opts.maxIter !== undefined ? opts.maxIter : (isB ? 4500 : 3500);
    const tol = opts.tol !== undefined ? opts.tol : 1e-9;
    const step = opts.step !== undefined ? opts.step : 0.4;

    const init = p0 || (isB ? defaultInitB(targets) : defaultInitA(targets));
    if (isB && isFinite(rTotal) && rTotal > 0 && init[3] > 0.5 * rTotal) {
      init[3] = 0.2 * rTotal;
    }

    function evalZ(f, p) {
      if (isB) {
        const rdcSeries = (isFinite(rTotal) && rTotal > 0) ? Math.max(1e-9, rTotal - p[3]) : undefined;
        return zMag(zModelB(f, p, { vrmPort, RdcSeries: rdcSeries, Lvrm }));
      }
      return zMag(zModelA(f, p, { vrmPort, Rdc: rdcForA, Lvrm }));
    }

    function lossFunc(logP) {
      const p = logP.map(Math.exp);
      let sum = 0;
      for (let i = 0; i < targets.length; i++) {
        const zm = evalZ(targets[i].f, p);
        const diff = (zm - targets[i].z) / targets[i].z;
        sum += diff * diff;
      }
      if (isB) {
        if (p[11] > 80e-12) sum += 10.0 * Math.pow((p[11] - 80e-12) / 80e-12, 2);
        if (p[11] < 15e-12) sum += 10.0 * Math.pow((15e-12 - p[11]) / 15e-12, 2);
        if (p[4] < 20e-12) sum += 5.0 * Math.pow((20e-12 - p[4]) / 20e-12, 2);
        // T2.2: Ensure R_plane <= 0.95 * R_total so R_dc_series = R_total - R_plane > 0
        if (isFinite(rTotal) && rTotal > 0) {
          const rMax = 0.95 * rTotal;
          if (p[3] > rMax) sum += 50.0 * Math.pow((p[3] - rMax) / rMax, 2);
        }
      } else {
        if (p[5] < 50e-12) sum += 15.0 * Math.pow((50e-12 - p[5]) / 50e-12, 2);
        if (p[8] < 20e-12) sum += 15.0 * Math.pow((20e-12 - p[8]) / 20e-12, 2);
      }
      return sum;
    }

    const logP0 = init.map(v => Math.log(Math.max(1e-15, v)));
    const bestLog = nelderMead(lossFunc, logP0, { maxIter, tol, step });
    const bestP = bestLog.map(Math.exp);
    if (isB && isFinite(rTotal) && rTotal > 0 && bestP[3] > 0.95 * rTotal) {
      bestP[3] = 0.95 * rTotal;
    }
    // 중주파 디캡 1(m1) <= 고주파 디캡 2(m2) 공진 주파수 순 자동 정렬
    normalizeDecapBranchOrder(modelName, bestP);
    const loss = lossFunc(bestP.map(v => Math.log(Math.max(1e-15, v))));

    const params = {};
    for (let i = 0; i < order.length; i++) params[order[i]] = bestP[i];
    if (isB && isFinite(rTotal) && rTotal > 0) {
      params.R_total = rTotal;
      params.R_dc_series = rTotal - params.R_plane;
      params.Rdc = params.R_dc_series;
    }

    let maxErrPct = 0;
    for (let i = 0; i < targets.length; i++) {
      const zm = evalZ(targets[i].f, bestP);
      const errPct = Math.abs((zm - targets[i].z) / targets[i].z) * 100;
      if (errPct > maxErrPct) maxErrPct = errPct;
    }

    return { params, paramArray: bestP, maxErrPct, loss };
  }

  function simulateTransientA(params, opts = {}) {
    const Vdc = opts.Vdc !== undefined ? opts.Vdc : 1.2;
    const Isink = opts.Isink !== undefined ? opts.Isink : 10.0;
    const Trise = opts.Trise !== undefined ? opts.Trise : 5e-9;
    const Tpulse = opts.Tpulse !== undefined ? opts.Tpulse : 1.5e-6;
    const Tsim = opts.Tsim !== undefined ? opts.Tsim : 3.0e-6;
    const tStart = opts.tStart !== undefined ? opts.tStart : 80e-9;
    const dt = opts.dt !== undefined ? opts.dt : 1.0e-9;
    const Cdie = opts.Cdie !== undefined ? opts.Cdie : 100e-9;

    const Rdc = params.Rdc;
    const Lvrm = opts.Lvrm !== undefined ? opts.Lvrm : (params.L_vrm || 0);
    const Rb = params.R_bulk, Cb = params.C_bulk, Lb = params.L_bulk;
    const Rm1 = params.R_m1, Cm1 = params.C_m1, Lm1 = params.L_m1;
    const Rm2 = params.R_m2, Cm2 = params.C_m2, Lm2 = params.L_m2;

    const steps = Math.floor(Tsim / dt);

    function getIload(t) {
      if (t < tStart) return 0;
      if (t < tStart + Trise) return Isink * ((t - tStart) / Trise);
      if (t < tStart + Tpulse) return Isink;
      if (t < tStart + Tpulse + Trise) return Isink * (1 - (t - (tStart + Tpulse)) / Trise);
      return 0;
    }

    const useLvrm = Lvrm > 0;
    const nState = useLvrm ? 8 : 7;
    const s = useLvrm ? [Vdc, 0, Vdc, 0, Vdc, 0, Vdc, 0] : [Vdc, 0, Vdc, 0, Vdc, 0, Vdc];
    const g_dc = 1 / Rdc;
    const gL_vrm = useLvrm ? 1 / Lvrm : 0;
    const gL_b = 1 / Lb;
    const gL_m1 = 1 / Lm1;
    const gL_m2 = 1 / Lm2;

    function deriv(state, t) {
      const [v_Cb, i_b, v_Cm1, i_m1, v_Cm2, i_m2, v_dut] = state;
      const v_bus = v_dut;

      const dv_Cb = i_b / Cb;
      const di_b = (v_bus - v_Cb - i_b * Rb) * gL_b;

      const dv_Cm1 = i_m1 / Cm1;
      const di_m1 = (v_bus - v_Cm1 - i_m1 * Rm1) * gL_m1;

      const dv_Cm2 = i_m2 / Cm2;
      const di_m2 = (v_bus - v_Cm2 - i_m2 * Rm2) * gL_m2;

      const i_cap_tot = i_b + i_m1 + i_m2;
      if (useLvrm) {
        const i_vrm = state[7];
        const di_vrm = (Vdc - v_bus - i_vrm * Rdc) * gL_vrm;
        const dv_dut = (i_vrm - i_cap_tot - getIload(t)) / Cdie;
        return [dv_Cb, di_b, dv_Cm1, di_m1, dv_Cm2, di_m2, dv_dut, di_vrm];
      }
      const i_from_vrm = (Vdc - v_bus) * g_dc;
      const dv_dut = (i_from_vrm - i_cap_tot - getIload(t)) / Cdie;

      return [dv_Cb, di_b, dv_Cm1, di_m1, dv_Cm2, di_m2, dv_dut];
    }

    const timeArr = [], vDutArr = [], iLoadArr = [];
    let v_min = Vdc;

    for (let k = 0; k < steps; k++) {
      const t = k * dt;
      const cur_v = s[6];
      const cur_i = getIload(t);

      timeArr.push(t);
      vDutArr.push(cur_v);
      iLoadArr.push(cur_i);
      if (cur_v < v_min) v_min = cur_v;

      const k1 = deriv(s, t);
      const s2 = s.map((val, idx) => val + 0.5 * dt * k1[idx]);
      const k2 = deriv(s2, t + 0.5 * dt);
      const s3 = s.map((val, idx) => val + 0.5 * dt * k2[idx]);
      const k3 = deriv(s3, t + 0.5 * dt);
      const s4 = s.map((val, idx) => val + dt * k3[idx]);
      const k4 = deriv(s4, t + dt);

      for (let j = 0; j < nState; j++) {
        s[j] += (dt / 6) * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j]);
      }
    }

    const maxDroopMv = (Vdc - v_min) * 1e3;
    const dcDroopMv = (Isink * Rdc) * 1e3;
    return {
      time: timeArr,
      vDut: vDutArr,
      iLoad: iLoadArr,
      iSink: iLoadArr,
      Vdc,
      vDc: Vdc,
      Vmin: v_min,
      vMin: v_min,
      Isink,
      Tsim,
      Cdie,
      maxDroopMv,
      dcDroopMv,
    };
  }

  // T2.1: Exact algebraic KCL solution at Node_MLCC for Pi-Ladder transient
  function simulateTransientB(params, opts = {}) {
    const Vdc = opts.Vdc !== undefined ? opts.Vdc : 1.2;
    const Isink = opts.Isink !== undefined ? opts.Isink : 10.0;
    const Trise = opts.Trise !== undefined ? opts.Trise : 5e-9;
    const Tpulse = opts.Tpulse !== undefined ? opts.Tpulse : 1.5e-6;
    const Tsim = opts.Tsim !== undefined ? opts.Tsim : 3.0e-6;
    const tStart = opts.tStart !== undefined ? opts.tStart : 80e-9;
    const dt = opts.dt !== undefined ? opts.dt : 1.0e-9;
    const Cdie = opts.Cdie !== undefined ? opts.Cdie : 100e-9;

    const RdcSeries = params.R_dc_series !== undefined ? params.R_dc_series : params.Rdc;
    const Lvrm = opts.Lvrm !== undefined ? opts.Lvrm : (params.L_vrm || 0);
    const Rb = params.R_bulk, Cb = params.C_bulk, Lb = params.L_bulk;
    const Rplane = params.R_plane, Lplane = params.L_plane;
    const Rm1 = params.R_m1, Cm1 = params.C_m1, Lm1 = params.L_m1;
    const Rm2 = params.R_m2, Cm2 = params.C_m2, Lm2 = params.L_m2;
    const Ldut = params.L_dut;
    const Rtotal = params.R_total !== undefined ? params.R_total : (RdcSeries + Rplane);

    const steps = Math.floor(Tsim / dt);

    function getIload(t) {
      if (t < tStart) return 0;
      if (t < tStart + Trise) return Isink * ((t - tStart) / Trise);
      if (t < tStart + Tpulse) return Isink;
      if (t < tStart + Tpulse + Trise) return Isink * (1 - (t - (tStart + Tpulse)) / Trise);
      return 0;
    }

    // State: [v_Cb, i_b, i_plane, v_Cm1, i_m1, v_Cm2, i_m2, i_dut, v_dut(, i_vrm)]
    const useLvrm = Lvrm > 0;
    const nState = useLvrm ? 10 : 9;
    const s = useLvrm
      ? [Vdc, 0, 0, Vdc, 0, Vdc, 0, 0, Vdc, 0]
      : [Vdc, 0, 0, Vdc, 0, Vdc, 0, 0, Vdc];
    const gL_vrm = useLvrm ? 1 / Lvrm : 0;
    const gL_b = 1 / Lb;
    const gL_plane = 1 / Lplane;
    const gL_m1 = 1 / Lm1;
    const gL_m2 = 1 / Lm2;
    const gL_dut = 1 / Ldut;
    const G_mlcc = gL_plane + gL_m1 + gL_m2 + gL_dut;
    const G_bulk = useLvrm ? (gL_vrm + gL_b + gL_plane) : 0;
    const det2 = useLvrm ? (G_bulk * G_mlcc - gL_plane * gL_plane) : 0;

    function deriv(state, t) {
      const [v_Cb, i_b, i_plane, v_Cm1, i_m1, v_Cm2, i_m2, i_dut, v_dut] = state;

      let v_bulk, v_mlcc;
      if (useLvrm) {
        const i_vrm = state[9];
        // Exact coupled 2x2 algebraic KCL for Node_Bulk and Node_MLCC inductor stars
        const rhs1 = (Vdc - i_vrm * RdcSeries) * gL_vrm + (v_Cb + i_b * Rb) * gL_b + (i_plane * Rplane) * gL_plane;
        const rhs2 = -(i_plane * Rplane) * gL_plane + (v_Cm1 + i_m1 * Rm1) * gL_m1 + (v_Cm2 + i_m2 * Rm2) * gL_m2 + v_dut * gL_dut;
        v_bulk = (G_mlcc * rhs1 + gL_plane * rhs2) / det2;
        v_mlcc = (gL_plane * rhs1 + G_bulk * rhs2) / det2;
      } else {
        // Node_Bulk KCL: (Vdc - v_bulk) / RdcSeries = i_b + i_plane
        v_bulk = Vdc - (i_b + i_plane) * RdcSeries;
        // Node_MLCC KCL (inductor star): di_plane/dt = di_m1/dt + di_m2/dt + di_dut/dt
        v_mlcc = (
          (v_bulk - i_plane * Rplane) * gL_plane +
          (v_Cm1 + i_m1 * Rm1) * gL_m1 +
          (v_Cm2 + i_m2 * Rm2) * gL_m2 +
          v_dut * gL_dut
        ) / G_mlcc;
      }

      const dv_Cb = i_b / Cb;
      const di_b = (v_bulk - v_Cb - i_b * Rb) * gL_b;
      const di_plane = (v_bulk - v_mlcc - i_plane * Rplane) * gL_plane;
      const dv_Cm1 = i_m1 / Cm1;
      const di_m1 = (v_mlcc - v_Cm1 - i_m1 * Rm1) * gL_m1;
      const dv_Cm2 = i_m2 / Cm2;
      const di_m2 = (v_mlcc - v_Cm2 - i_m2 * Rm2) * gL_m2;
      const di_dut = (v_mlcc - v_dut) * gL_dut;
      const dv_dut = (i_dut - getIload(t)) / Cdie;

      if (useLvrm) {
        const i_vrm = state[9];
        const di_vrm = (Vdc - v_bulk - i_vrm * RdcSeries) * gL_vrm;
        return [dv_Cb, di_b, di_plane, dv_Cm1, di_m1, dv_Cm2, di_m2, di_dut, dv_dut, di_vrm];
      }
      return [dv_Cb, di_b, di_plane, dv_Cm1, di_m1, dv_Cm2, di_m2, di_dut, dv_dut];
    }

    const timeArr = [], vDutArr = [], iLoadArr = [];
    let v_min = Vdc;
    let t_min = 0;
    let firstSpikeMinV = Vdc;
    let kclResidualMax = 0;
    const firstSpikeEnd = tStart + Trise + 100e-9;

    for (let k = 0; k < steps; k++) {
      const t = k * dt;
      const cur_v = s[8];
      const cur_i = getIload(t);

      const kclResMlcc = Math.abs(s[2] - s[4] - s[6] - s[7]);
      const kclResBulk = useLvrm ? Math.abs(s[9] - s[1] - s[2]) : 0;
      const kclRes = Math.max(kclResMlcc, kclResBulk);
      if (kclRes > kclResidualMax) kclResidualMax = kclRes;

      timeArr.push(t);
      vDutArr.push(cur_v);
      iLoadArr.push(cur_i);
      if (cur_v < v_min) { v_min = cur_v; t_min = t; }
      if (t >= tStart && t <= firstSpikeEnd && cur_v < firstSpikeMinV) {
        firstSpikeMinV = cur_v;
      }

      const k1 = deriv(s, t);
      const s2 = s.map((val, idx) => val + 0.5 * dt * k1[idx]);
      const k2 = deriv(s2, t + 0.5 * dt);
      const s3 = s.map((val, idx) => val + 0.5 * dt * k2[idx]);
      const k3 = deriv(s3, t + 0.5 * dt);
      const s4 = s.map((val, idx) => val + dt * k3[idx]);
      const k4 = deriv(s4, t + dt);

      for (let j = 0; j < nState; j++) {
        s[j] += (dt / 6) * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j]);
      }
    }

    const maxDroopMv = (Vdc - v_min) * 1e3;
    const firstSpikeDroopMv = (Vdc - firstSpikeMinV) * 1e3;
    const dcDroopMv = (Isink * Rtotal) * 1e3;
    const vsocketMv = (Ldut * (Isink / Trise)) * 1e3;
    return {
      time: timeArr,
      vDut: vDutArr,
      iLoad: iLoadArr,
      iSink: iLoadArr,
      Vdc,
      vDc: Vdc,
      Vmin: v_min,
      vMin: v_min,
      tMin: t_min,
      firstSpikeMinV,
      firstSpikeDroopMv,
      kclResidualMax,
      Isink,
      Tsim,
      Cdie,
      maxDroopMv,
      dcDroopMv,
      vsocketMv,
    };
  }

  // SPICE 식별자 정제(순수 ASCII 영숫자/언더스코어)
  function sanitizeSpiceName(raw, fallback = 'RAIL') {
    let s = String(raw || '').trim().replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    if (!s) s = fallback;
    if (/^[0-9]/.test(s)) s = 'R_' + s;
    return s;
  }

  // T2.3 & T3.6: Valid SPICE netlists (pure ASCII, V_dut 0V source for Model A, R_dc_series for Model B, optional L_vrm)
  function netlistA(params, meta = {}) {
    const isinkDc = meta.isinkDc !== undefined ? meta.isinkDc : 10.0;
    const vdropMv = meta.vdropMv !== undefined ? meta.vdropMv : (params.Rdc * isinkDc * 1e3);
    const lVrm = meta.Lvrm !== undefined ? meta.Lvrm : (params.L_vrm || 0);
    const subcktName = meta.subcktName ? sanitizeSpiceName(meta.subcktName, 'PDN_RLC_MODEL') : 'PDN_RLC_MODEL';
    const railNote = meta.railLabel
      ? `\n* Power Rail: ${String(meta.railLabel).replace(/[^\x20-\x7E]/g, '_')}`
      : '';
    const vrmSection = lVrm > 0
      ? `R_dc      PORT_VRM    n_vrm1       ${params.Rdc.toExponential(6)}\nL_vrm     n_vrm1      Node_PDN     ${lVrm.toExponential(6)}`
      : `R_dc      PORT_VRM    Node_PDN     ${params.Rdc.toExponential(6)}`;
    const cdieNote = meta.Cdie !== undefined
      ? `\n* NOTE: transient preview used on-die C = ${meta.Cdie.toExponential(3)} F (not included in this subckt)`
      : '';
    return (
`* ========================================================
* LTspice / SPICE PDN Multi-Branch Equivalent Model (Model A)${railNote}
* Topology: Single-Bus 3-Branch Parallel Decoupling
* IR Drop: ${vdropMv.toFixed(1)}mV @ ${isinkDc.toFixed(1)}A (R_dc = ${(params.Rdc * 1e3).toFixed(2)}mOhm${lVrm > 0 ? ', L_vrm = ' + (lVrm * 1e9).toFixed(2) + 'nH' : ''})
* ========================================================
.subckt ${subcktName} PORT_VRM PORT_DUT GND
* 1. DC Path Resistance (Power Plane & Contact Loop)
${vrmSection}

* 2. Low-Freq Bulk Decoupling Bank (f_SRF = ${formatFreqAscii(calcSrfHz(params.C_bulk, params.L_bulk))})
R_bulk    Node_PDN    n_b1         ${params.R_bulk.toExponential(6)}
C_bulk    n_b1        n_b2         ${params.C_bulk.toExponential(6)}
L_bulk    n_b2        GND          ${params.L_bulk.toExponential(6)}

* 3. Mid-Freq Decap Bank 1 (f_SRF = ${formatFreqAscii(calcSrfHz(params.C_m1, params.L_m1))})
R_m1      Node_PDN    n_m1a        ${params.R_m1.toExponential(6)}
C_m1      n_m1a       n_m1b        ${params.C_m1.toExponential(6)}
L_m1      n_m1b       GND          ${params.L_m1.toExponential(6)}

* 4. High-Freq Decap Bank 2 (f_SRF = ${formatFreqAscii(calcSrfHz(params.C_m2, params.L_m2))})
R_m2      Node_PDN    n_m2a        ${params.R_m2.toExponential(6)}
C_m2      n_m2a       n_m2b        ${params.C_m2.toExponential(6)}
L_m2      n_m2b       GND          ${params.L_m2.toExponential(6)}

* Direct tie to DUT Pad (0V source, current probe)
V_dut     Node_PDN    PORT_DUT     0
.ends ${subcktName}${cdieNote}`
    );
  }

  function netlistB(params, meta = {}) {
    const rdcSeries = params.R_dc_series !== undefined ? params.R_dc_series : params.Rdc;
    const rTotal = params.R_total !== undefined ? params.R_total : (rdcSeries + params.R_plane);
    const lVrm = meta.Lvrm !== undefined ? meta.Lvrm : (params.L_vrm || 0);
    const isinkDc = meta.isinkDc !== undefined ? meta.isinkDc : 10.0;
    const vdropMv = meta.vdropMv !== undefined ? meta.vdropMv : (rTotal * isinkDc * 1e3);
    const subcktName = meta.subcktName ? sanitizeSpiceName(meta.subcktName, 'PDN_PI_LADDER_MODEL') : 'PDN_PI_LADDER_MODEL';
    const railNote = meta.railLabel
      ? `\n* Power Rail: ${String(meta.railLabel).replace(/[^\x20-\x7E]/g, '_')}`
      : '';
    const vrmSection = lVrm > 0
      ? `R_dc      PORT_VRM    n_vrm1       ${rdcSeries.toExponential(6)}\nL_vrm     n_vrm1      Node_Bulk    ${lVrm.toExponential(6)}`
      : `R_dc      PORT_VRM    Node_Bulk    ${rdcSeries.toExponential(6)}`;
    const cdieNote = meta.Cdie !== undefined
      ? `\n* NOTE: transient preview used on-die C = ${meta.Cdie.toExponential(3)} F (not included in this subckt)`
      : '';
    return (
`* ========================================================
* LTspice / SPICE PDN Pi-Ladder Equivalent Model (Model B)${railNote}
* Topology: VRM -> R_dc${lVrm > 0 ? '+L_vrm' : ''} -> Bulk Cap -> Plane R/L -> Decap Bank 1/2 -> Socket L -> DUT
* IR Drop: ${vdropMv.toFixed(1)}mV @ ${isinkDc.toFixed(1)}A (R_total = ${(rTotal * 1e3).toFixed(2)}mOhm = R_dc ${(rdcSeries * 1e3).toFixed(2)}mOhm + R_plane ${(params.R_plane * 1e3).toFixed(2)}mOhm${lVrm > 0 ? ', L_vrm = ' + (lVrm * 1e9).toFixed(2) + 'nH' : ''})
* ========================================================
.subckt ${subcktName} PORT_VRM PORT_DUT GND
* 1. DC Path Resistance (VRM to Board Bulk; R_dc + R_plane = R_total)
${vrmSection}

* 2. Low-Freq Bulk Decoupling Bank at Node_Bulk (f_SRF = ${formatFreqAscii(calcSrfHz(params.C_bulk, params.L_bulk))})
R_bulk    Node_Bulk   n_b1         ${params.R_bulk.toExponential(6)}
C_bulk    n_b1        n_b2         ${params.C_bulk.toExponential(6)}
L_bulk    n_b2        GND          ${params.L_bulk.toExponential(6)}

* 3. Power Plane Inter-stage Cavity (Node_Bulk to Node_MLCC)
R_plane   Node_Bulk   n_p1         ${params.R_plane.toExponential(6)}
L_plane   n_p1        Node_MLCC    ${params.L_plane.toExponential(6)}

* 4. Mid-Freq Decap Bank 1 at Node_MLCC (f_SRF = ${formatFreqAscii(calcSrfHz(params.C_m1, params.L_m1))})
R_m1      Node_MLCC   n_m1a        ${params.R_m1.toExponential(6)}
C_m1      n_m1a       n_m1b        ${params.C_m1.toExponential(6)}
L_m1      n_m1b       GND          ${params.L_m1.toExponential(6)}

* 5. High-Freq Decap Bank 2 at Node_MLCC (f_SRF = ${formatFreqAscii(calcSrfHz(params.C_m2, params.L_m2))})
R_m2      Node_MLCC   n_m2a        ${params.R_m2.toExponential(6)}
C_m2      n_m2a       n_m2b        ${params.C_m2.toExponential(6)}
L_m2      n_m2b       GND          ${params.L_m2.toExponential(6)}

* 6. Socket / Via / Ball Loop Inductance (Node_MLCC to PORT_DUT)
L_dut     Node_MLCC   PORT_DUT     ${params.L_dut.toExponential(6)}
.ends ${subcktName}${cdieNote}`
    );
  }

  function formatFreq(f) {
    if (!isFinite(f) || f <= 0) return '-';
    if (f >= 1e9) return (f / 1e9).toFixed(2) + ' GHz';
    if (f >= 1e6) return (f / 1e6).toFixed(2) + ' MHz';
    if (f >= 1e3) return (f / 1e3).toFixed(2) + ' kHz';
    return f.toFixed(1) + ' Hz';
  }

  function formatFreqAscii(f) {
    return formatFreq(f);
  }

  // 직렬 RLC 뱅크의 자체 공진 주파수 f_SRF = 1 / (2*pi*sqrt(L*C))
  function calcSrfHz(C, L) {
    if (!isFinite(C) || !isFinite(L) || C <= 0 || L <= 0) return NaN;
    return 1 / (2 * Math.PI * Math.sqrt(C * L));
  }

  // 디캡 뱅크 1(m1, 중주파) <= 디캡 뱅크 2(m2, 고주파) 공진 주파수 순 자동 정렬
  function normalizeDecapBranchOrder(modelName, paramArray, opts = {}) {
    if (!Array.isArray(paramArray)) return false;
    const isB = modelName === 'B' || modelName === 'b';
    const i1 = isB ? 5 : 3; // [C_m1, R_m1, L_m1]
    const i2 = isB ? 8 : 6; // [C_m2, R_m2, L_m2]
    if (paramArray.length <= i2 + 2) return false;

    const fixedMask = opts.fixedMask;
    if (Array.isArray(fixedMask)) {
      for (let k = 0; k < 3; k++) {
        if (fixedMask[i1 + k] || fixedMask[i2 + k]) return false;
      }
    }
    // 사용자가 m1/m2에 비대칭 경계를 수동 지정한 경우 순서를 강제하지 않음
    const bounds = opts.bounds;
    if (Array.isArray(bounds) && bounds.length > i2 + 2) {
      for (let k = 0; k < 3; k++) {
        const b1 = bounds[i1 + k], b2 = bounds[i2 + k];
        if (!b1 || !b2) continue;
        if (Math.abs(b1.lo - b2.lo) / Math.max(1e-30, b1.lo) > 1e-6 ||
            Math.abs(b1.hi - b2.hi) / Math.max(1e-30, b1.hi) > 1e-6) {
          return false;
        }
      }
    }

    const srf1 = calcSrfHz(paramArray[i1], paramArray[i1 + 2]);
    const srf2 = calcSrfHz(paramArray[i2], paramArray[i2 + 2]);
    if (isFinite(srf1) && isFinite(srf2) && srf1 > srf2) {
      for (let k = 0; k < 3; k++) {
        const tmp = paramArray[i1 + k];
        paramArray[i1 + k] = paramArray[i2 + k];
        paramArray[i2 + k] = tmp;
      }
      return true;
    }
    return false;
  }

  // 측정 곡선에서 임의 주파수의 |Z|를 log-log 선형 보간
  function interpolateCurveMag(points, freq) {
    if (!Array.isArray(points) || points.length === 0 || !isFinite(freq) || freq <= 0) return null;
    const valid = points.filter(pt => pt.f > 0 && pt.mag > 0);
    if (valid.length === 0) return null;
    if (freq < valid[0].f * 0.999 || freq > valid[valid.length - 1].f * 1.001) return null;
    if (freq <= valid[0].f) return valid[0].mag;
    if (freq >= valid[valid.length - 1].f) return valid[valid.length - 1].mag;

    let lo = 0, hi = valid.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (valid[mid].f <= freq) lo = mid; else hi = mid;
    }
    const p0 = valid[lo], p1 = valid[hi];
    const lf = Math.log(freq);
    const lf0 = Math.log(p0.f), lf1 = Math.log(p1.f);
    const t = Math.abs(lf1 - lf0) > 1e-12 ? (lf - lf0) / (lf1 - lf0) : 0;
    return Math.exp(Math.log(p0.mag) * (1 - t) + Math.log(p1.mag) * t);
  }

  // 불러온 측정 곡선에서 하단 오차 비교표용 대표 체크포인트 6~7개 자동 추출
  function extractCurveCheckpoints(points, params) {
    if (!Array.isArray(points) || points.length === 0) return [];
    const valid = points.filter(pt => pt.f > 0 && pt.mag > 0);
    if (valid.length === 0) return [];

    const fStart = valid[0].f;
    const fEnd = valid[valid.length - 1].f;
    const findNearest = (targetF) => {
      let best = valid[0], bestD = Infinity;
      for (const pt of valid) {
        const d = Math.abs(Math.log10(pt.f) - Math.log10(targetF));
        if (d < bestD) { bestD = d; best = pt; }
      }
      return best;
    };

    const chosen = [];
    const tryAdd = (pt, name) => {
      if (!pt || !isFinite(pt.f) || !isFinite(pt.mag)) return;
      const lf = Math.log10(pt.f);
      if (chosen.some(c => Math.abs(Math.log10(c.f) - lf) < 0.22)) return;
      chosen.push({ f: pt.f, z: pt.mag, name });
    };

    // 1. 저주파 시작점
    tryAdd(valid[0], '저주파 시작점');

    // 2. 모델 자체 공진(벌크·디캡 1·반공진 피크·디캡 2) 기반 대표 지점
    const srfBulk = params ? calcSrfHz(params.C_bulk, params.L_bulk) : NaN;
    const srf1 = params ? calcSrfHz(params.C_m1, params.L_m1) : NaN;
    const srf2 = params ? calcSrfHz(params.C_m2, params.L_m2) : NaN;

    if (isFinite(srfBulk) && srfBulk >= fStart * 1.4 && srfBulk <= fEnd * 0.8) {
      tryAdd(findNearest(srfBulk), '저주파 벌크 대역 (SRF 부근)');
    }
    if (isFinite(srf1) && srf1 >= fStart * 1.3 && srf1 <= fEnd * 0.85) {
      tryAdd(findNearest(srf1), '중주파 디캡 1 공진 부근');
    }
    if (isFinite(srf1) && isFinite(srf2) && srf2 > srf1 * 1.6) {
      let peakPt = null;
      for (const pt of valid) {
        if (pt.f >= srf1 * 1.05 && pt.f <= srf2 * 0.95) {
          if (!peakPt || pt.mag > peakPt.mag) peakPt = pt;
        }
      }
      if (peakPt) tryAdd(peakPt, '반공진 피크 (Peak)');
    }
    if (isFinite(srf2) && srf2 >= fStart * 1.3 && srf2 <= fEnd * 0.9) {
      tryAdd(findNearest(srf2), '고주파 디캡 2 공진 부근');
    }

    // 3. 전체 곡선 최저점 (아직 포함되지 않았다면)
    let minPt = valid[0];
    for (const pt of valid) if (pt.mag < minPt.mag) minPt = pt;
    tryAdd(minPt, '곡선 최저 임피던스 지점');

    // 4. 고주파 종단점
    tryAdd(valid[valid.length - 1], '고주파 종단점');

    // 5. 지점이 6개 미만이면 로그 균등 분할로 보완 (좁은 대역 파일 대응, 최대 7개 유지)
    const nDesired = Math.min(7, valid.length);
    if (chosen.length < nDesired && fEnd > fStart * 1.1) {
      const log0 = Math.log10(fStart), log1 = Math.log10(fEnd);
      for (let k = 1; k < nDesired - 1; k++) {
        if (chosen.length >= nDesired) break;
        const tf = Math.pow(10, log0 + (log1 - log0) * (k / (nDesired - 1)));
        tryAdd(findNearest(tf), '대역 대표 지점');
      }
    }

    chosen.sort((a, b) => a.f - b.f);
    return chosen;
  }

  function formatOhm(z) {
    if (z >= 1.0) return z.toFixed(3) + ' Ω';
    return (z * 1e3).toFixed(2) + ' mΩ';
  }

  // ----------------------------------------------------
  // Complex Arithmetic & 2-Port Network Conversions
  // ----------------------------------------------------
  function cAdd(a, b) { return { re: a.re + b.re, im: a.im + b.im }; }
  function cSub(a, b) { return { re: a.re - b.re, im: a.im - b.im }; }
  function cMul(a, b) { return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re }; }
  function cDiv(a, b) {
    const d = b.re * b.re + b.im * b.im;
    if (d === 0 || isNaN(d)) return { re: 1e12, im: 0 };
    return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
  }
  function cScale(a, s) { return { re: a.re * s, im: a.im * s }; }

  function wrapAngle(rad) {
    let a = rad;
    while (a > Math.PI) a -= 2 * Math.PI;
    while (a < -Math.PI) a += 2 * Math.PI;
    return a;
  }

  // Exact 2-port Z-matrix of Model B (PORT 1 = VRM, PORT 2 = DUT Die)
  function zMatrixModelB(f, p, RdcSeries) {
    const [Cb, Rb, Lb, Rplane, Lplane, C1, R1, L1, C2, R2, L2, Ldut] = p;
    const w = 2 * Math.PI * f;
    const zBulk = { re: Rb, im: w * Lb - 1 / Math.max(1e-15, w * Cb) };
    const zPlane = { re: Rplane, im: w * Lplane };
    const z1 = { re: R1, im: w * L1 - 1 / Math.max(1e-15, w * C1) };
    const z2 = { re: R2, im: w * L2 - 1 / Math.max(1e-15, w * C2) };

    const inv1 = cInv(z1.re, z1.im);
    const inv2 = cInv(z2.re, z2.im);
    const invMlccShunt = cInv(inv1[0] + inv2[0], inv1[1] + inv2[1]);
    const zMlccShunt = { re: invMlccShunt[0], im: invMlccShunt[1] };

    const zRight = cAdd(zPlane, zMlccShunt);
    const invB = cInv(zBulk.re, zBulk.im);
    const invR = cInv(zRight.re, zRight.im);
    const invNb = cInv(invB[0] + invR[0], invB[1] + invR[1]);
    const zNb = { re: invNb[0], im: invNb[1] };

    const z11 = { re: (RdcSeries || 0) + zNb.re, im: zNb.im };
    const z21 = cDiv(cMul(zNb, zMlccShunt), zRight);
    const z12 = { re: z21.re, im: z21.im };
    const z22 = zModelB(f, p, { vrmPort: 'open' });
    return { z11, z12, z21, z22 };
  }

  // Exact 2-port Z-matrix of Model A (PORT 1 = VRM, PORT 2 = DUT)
  function zMatrixModelA(f, p, Rdc) {
    const z22 = zModelA(f, p, { vrmPort: 'open' });
    const z11 = { re: (Rdc || 0) + z22.re, im: z22.im };
    return { z11, z12: { ...z22 }, z21: { ...z22 }, z22 };
  }

  // Convert 2-port Z-matrix to S-matrix: S = (Z - Z0 I)(Z + Z0 I)^-1
  function z2sMatrix(Z, z0 = 50) {
    const z0c = { re: z0, im: 0 };
    const z11p = cAdd(Z.z11, z0c);
    const z11m = cSub(Z.z11, z0c);
    const z22p = cAdd(Z.z22, z0c);
    const z22m = cSub(Z.z22, z0c);
    const z12z21 = cMul(Z.z12, Z.z21);
    const det = cSub(cMul(z11p, z22p), z12z21);
    return {
      s11: cDiv(cSub(cMul(z11m, z22p), z12z21), det),
      s12: cDiv(cScale(Z.z12, 2 * z0), det),
      s21: cDiv(cScale(Z.z21, 2 * z0), det),
      s22: cDiv(cSub(cMul(z11p, z22m), z12z21), det),
    };
  }

  // Convert 2-port S-matrix to Z-matrix: Z = Z0 (I + S)(I - S)^-1
  function s2zMatrix(S, z0 = 50) {
    const one = { re: 1, im: 0 };
    const om11 = cSub(one, S.s11);
    const op11 = cAdd(one, S.s11);
    const om22 = cSub(one, S.s22);
    const op22 = cAdd(one, S.s22);
    const s12s21 = cMul(S.s12, S.s21);
    const det = cSub(cMul(om11, om22), s12s21);
    return {
      z11: cScale(cDiv(cAdd(cMul(op11, om22), s12s21), det), z0),
      z12: cScale(cDiv(cScale(S.s12, 2), det), z0),
      z21: cScale(cDiv(cScale(S.s21, 2), det), z0),
      z22: cScale(cDiv(cAdd(cMul(om11, op22), s12s21), det), z0),
    };
  }

  function pairToComplex(v1, v2, format) {
    if (format === 'RI') return { re: v1, im: v2 };
    const rad = v2 * Math.PI / 180;
    const mag = format === 'DB' ? Math.pow(10, v1 / 20) : v1;
    return { re: mag * Math.cos(rad), im: mag * Math.sin(rad) };
  }

  // T4.2: Touchstone v1 parser (.s1p / .s2p)
  function parseTouchstone(text, opts = {}) {
    let freqMult = 1e9; // Default: GHz
    let paramType = 'S';
    let format = 'MA';
    let z0 = 50.0;
    let ports = opts.ports || null;

    const lines = String(text).split(/\r?\n/);
    const dataLines = [];
    let optionFound = false;

    for (const rawLine of lines) {
      const noComment = rawLine.split('!')[0].trim();
      if (!noComment) continue;
      if (noComment.startsWith('#')) {
        optionFound = true;
        const toks = noComment.slice(1).trim().split(/\s+/);
        for (let i = 0; i < toks.length; i++) {
          const t = toks[i].toUpperCase();
          if (t === 'HZ') freqMult = 1;
          else if (t === 'KHZ') freqMult = 1e3;
          else if (t === 'MHZ') freqMult = 1e6;
          else if (t === 'GHZ') freqMult = 1e9;
          else if (t === 'S' || t === 'Y' || t === 'Z') paramType = t;
          else if (t === 'RI' || t === 'MA' || t === 'DB') format = t;
          else if (t === 'R' && i + 1 < toks.length) {
            const parsedR = parseFloat(toks[++i]);
            if (!isNaN(parsedR) && parsedR > 0) z0 = parsedR;
          }
        }
        continue;
      }
      if (noComment.startsWith('[')) continue; // Ignore Touchstone v2 bracket keywords if present
      dataLines.push(noComment);
    }

    // Tokenize all numeric values across lines
    const tokens = [];
    for (const dl of dataLines) {
      const parts = dl.split(/\s+/);
      for (const p of parts) {
        const v = parseFloat(p);
        if (!isNaN(v)) tokens.push(v);
      }
    }

    if (!ports) {
      // Infer port count from first line token count or total token count
      const firstLineCount = dataLines.length > 0 ? dataLines[0].split(/\s+/).filter(Boolean).length : 0;
      if (firstLineCount === 3) ports = 1;
      else if (firstLineCount === 9) ports = 2;
      else if (tokens.length % 9 === 0 && tokens.length >= 9) ports = 2;
      else if (tokens.length % 3 === 0 && tokens.length >= 3) ports = 1;
      else ports = 2;
    }

    const stride = ports === 1 ? 3 : 9;
    const points = [];
    let dcPoint = null;

    for (let idx = 0; idx + stride <= tokens.length; idx += stride) {
      const f = tokens[idx] * freqMult;
      if (f < 0) continue;

      if (ports === 1) {
        const p11 = pairToComplex(tokens[idx + 1], tokens[idx + 2], format);
        let z11;
        if (paramType === 'S') {
          const one = { re: 1, im: 0 };
          z11 = cScale(cDiv(cAdd(one, p11), cSub(one, p11)), z0);
        } else if (paramType === 'Z') {
          z11 = cScale(p11, z0);
        } else {
          // Y normalized
          z11 = cDiv({ re: z0, im: 0 }, p11);
        }
        const mag = zMag(z11);
        const rec = { f, z11, z22: z11, re: z11.re, im: z11.im, mag, hasComplex: true };
        if (f === 0) dcPoint = rec;
        else points.push(rec);
      } else {
        // Touchstone v1 2-port order: P11, P21, P12, P22
        const p11 = pairToComplex(tokens[idx + 1], tokens[idx + 2], format);
        const p21 = pairToComplex(tokens[idx + 3], tokens[idx + 4], format);
        const p12 = pairToComplex(tokens[idx + 5], tokens[idx + 6], format);
        const p22 = pairToComplex(tokens[idx + 7], tokens[idx + 8], format);

        let Z;
        if (paramType === 'S') {
          Z = s2zMatrix({ s11: p11, s12: p12, s21: p21, s22: p22 }, z0);
        } else if (paramType === 'Z') {
          Z = {
            z11: cScale(p11, z0), z12: cScale(p12, z0),
            z21: cScale(p21, z0), z22: cScale(p22, z0),
          };
        } else {
          // Y normalized -> invert 2x2 Y and multiply by Z0
          const detY = cSub(cMul(p11, p22), cMul(p12, p21));
          Z = {
            z11: cScale(cDiv(p22, detY), z0),
            z12: cScale(cDiv(cScale(p12, -1), detY), z0),
            z21: cScale(cDiv(cScale(p21, -1), detY), z0),
            z22: cScale(cDiv(p11, detY), z0),
          };
        }

        const portMode = String(opts.port || 'z22').toLowerCase();
        let sel;
        if (portMode === 'shunt_s21' && paramType === 'S') {
          // 2-Port Shunt-Thru VNA measurement: Z_dut = (Z0 / 2) * S21 / (1 - S21)
          sel = cScale(cDiv(p21, cSub({ re: 1, im: 0 }, p21)), z0 / 2);
        } else if (portMode === 'series_y21') {
          // 2-Port Series-Thru extraction: Z_ser = -1 / Y21 (exact, avoids singular I-S inversion)
          if (paramType === 'S') {
            const one = { re: 1, im: 0 };
            const num = cSub(cMul(cAdd(one, p11), cAdd(one, p22)), cMul(p12, p21));
            sel = cScale(cDiv(num, cScale(p21, 2)), z0);
          } else if (paramType === 'Y') {
            sel = cDiv({ re: -z0, im: 0 }, p21);
          } else {
            const detZ = cSub(cMul(Z.z11, Z.z22), cMul(Z.z12, Z.z21));
            sel = cDiv(detZ, Z.z21);
          }
        } else if (portMode === 'z21') {
          sel = Z.z21;
        } else if (portMode === 'z11') {
          sel = Z.z11;
        } else {
          sel = Z.z22;
        }
        const rec = {
          f,
          z11: Z.z11,
          z12: Z.z12,
          z21: Z.z21,
          z22: Z.z22,
          re: sel.re,
          im: sel.im,
          mag: zMag(sel),
          hasComplex: true,
        };
        if (f === 0) dcPoint = rec;
        else points.push(rec);
      }
    }

    points.sort((a, b) => a.f - b.f);
    return { ports, hasTwoPort: ports === 2, freqMult, paramType, format, z0, optionFound, dcPoint, points };
  }

  // T4.2: CSV parser (freq, |Z| OR freq, Re, Im OR freq, Mag, Phase_deg)
  function parseCsvImpedance(text) {
    const lines = String(text).split(/\r?\n/);
    let freqMult = 1.0;
    let zMult = 1.0;
    let isMagPhase = false;
    let phaseRad = false;
    const points = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('!') || line.startsWith('//')) continue;
      const parts = line.split(/[,\t;\s]+/).filter(Boolean);
      if (parts.length < 2) continue;

      const fTest = parseFloat(parts[0]);
      if (isNaN(fTest)) {
        // Header row: inspect hints
        const h = line.toLowerCase();
        if (/\bghz\b|\(ghz\)/.test(h)) freqMult = 1e9;
        else if (/\bmhz\b|\(mhz\)/.test(h)) freqMult = 1e6;
        else if (/\bkhz\b|\(khz\)/.test(h)) freqMult = 1e3;
        if (/\bmohm\b|\(mω\)|\(mohm\)/.test(h)) zMult = 1e-3;
        if (/phase|deg|ang/.test(h)) isMagPhase = true;
        if (/\brad\b|\(rad\)/.test(h)) phaseRad = true;
        continue;
      }

      const f = fTest * freqMult;
      const v1 = parseFloat(parts[1]);
      if (!(f > 0) || isNaN(v1)) continue;

      if (parts.length >= 3 && !isNaN(parseFloat(parts[2]))) {
        const v2 = parseFloat(parts[2]);
        if (isMagPhase) {
          const mag = Math.abs(v1 * zMult);
          const rad = phaseRad ? v2 : (v2 * Math.PI / 180);
          points.push({ f, re: mag * Math.cos(rad), im: mag * Math.sin(rad), mag, hasComplex: true });
        } else {
          const re = v1 * zMult;
          const im = v2 * zMult;
          points.push({ f, re, im, mag: Math.hypot(re, im), hasComplex: true });
        }
      } else {
        const mag = Math.abs(v1 * zMult);
        if (mag > 0) points.push({ f, mag, hasComplex: false });
      }
    }

    points.sort((a, b) => a.f - b.f);
    const hasComplex = points.length > 0 && points.every(p => p.hasComplex);
    return { points, hasComplex };
  }

  // T4.3: Log-frequency curve resampler (linear interpolation in log10(f), preserves 2-port z11/z21/z22 when present)
  function resampleCurveLog(points, nPoints = 150, fMin = 10, fMax = 1e9) {
    if (!points || points.length === 0) return [];
    const sorted = points.slice().filter(p => p.f > 0 && p.mag > 0).sort((a, b) => a.f - b.f);
    if (sorted.length === 0) return [];

    const hasComplex = sorted.every(p => p.hasComplex && isFinite(p.re) && isFinite(p.im));
    const hasTwoPort = sorted.every(
      p => p.z11 && p.z21 && p.z22 &&
        isFinite(p.z11.re) && isFinite(p.z11.im) &&
        isFinite(p.z21.re) && isFinite(p.z21.im) &&
        isFinite(p.z22.re) && isFinite(p.z22.im)
    );
    const logF = sorted.map(p => Math.log10(p.f));

    function prepChannel(getter) {
      const lm = new Array(sorted.length);
      const ph = new Array(sorted.length);
      for (let i = 0; i < sorted.length; i++) {
        const c = getter(sorted[i]);
        const m = Math.max(1e-15, Math.hypot(c.re, c.im));
        lm[i] = Math.log(m);
        const rawPh = Math.atan2(c.im, c.re);
        ph[i] = i === 0 ? rawPh : (ph[i - 1] + wrapAngle(rawPh - ph[i - 1]));
      }
      return { lm, ph };
    }
    function interpChannel(ch, seg, t) {
      const m = Math.exp(ch.lm[seg] + t * (ch.lm[seg + 1] - ch.lm[seg]));
      const a = ch.ph[seg] + t * (ch.ph[seg + 1] - ch.ph[seg]);
      return { re: m * Math.cos(a), im: m * Math.sin(a), mag: m };
    }

    const logMag = sorted.map(p => Math.log(Math.max(1e-15, p.mag)));
    let unwrapped = null;
    if (hasComplex) {
      unwrapped = [Math.atan2(sorted[0].im, sorted[0].re)];
      for (let i = 1; i < sorted.length; i++) {
        const rawPh = Math.atan2(sorted[i].im, sorted[i].re);
        const prev = unwrapped[i - 1];
        unwrapped.push(prev + wrapAngle(rawPh - prev));
      }
    }
    const ch11 = hasTwoPort ? prepChannel(p => p.z11) : null;
    const ch21 = hasTwoPort ? prepChannel(p => p.z21) : null;
    const ch22 = hasTwoPort ? prepChannel(p => p.z22) : null;

    const loF = Math.max(fMin, sorted[0].f);
    const hiF = Math.min(fMax, sorted[sorted.length - 1].f);
    if (hiF <= loF || nPoints <= 1) {
      return sorted.slice(0, 1);
    }

    const loL = Math.log10(loF);
    const hiL = Math.log10(hiF);
    const out = [];
    let seg = 0;

    for (let k = 0; k < nPoints; k++) {
      const lf = loL + (hiL - loL) * (k / (nPoints - 1));
      while (seg < logF.length - 2 && logF[seg + 1] < lf) seg++;
      const f0 = logF[seg], f1 = logF[seg + 1];
      const t = f1 > f0 ? Math.max(0, Math.min(1, (lf - f0) / (f1 - f0))) : 0;
      const mag = Math.exp(logMag[seg] + t * (logMag[seg + 1] - logMag[seg]));
      const f = Math.pow(10, lf);
      let rec;
      if (hasComplex) {
        const ph = unwrapped[seg] + t * (unwrapped[seg + 1] - unwrapped[seg]);
        rec = { f, re: mag * Math.cos(ph), im: mag * Math.sin(ph), mag, hasComplex: true };
      } else {
        rec = { f, mag, hasComplex: false };
      }
      if (hasTwoPort) {
        const i11 = interpChannel(ch11, seg, t);
        const i21 = interpChannel(ch21, seg, t);
        const i22 = interpChannel(ch22, seg, t);
        rec.z11 = { re: i11.re, im: i11.im };
        rec.z21 = { re: i21.re, im: i21.im };
        rec.z12 = { re: i21.re, im: i21.im };
        rec.z22 = { re: i22.re, im: i22.im };
      }
      out.push(rec);
    }
    return out;
  }

  // ----------------------------------------------------
  // Small Dense Linear Algebra (Gaussian elim + Jacobi eigenvalues)
  // ----------------------------------------------------
  function solveLinearSystem(A, b) {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
      let piv = col;
      let maxAbs = Math.abs(M[col][col]);
      for (let r = col + 1; r < n; r++) {
        const v = Math.abs(M[r][col]);
        if (v > maxAbs) { maxAbs = v; piv = r; }
      }
      if (maxAbs < 1e-30) return null;
      if (piv !== col) {
        const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp;
      }
      const diag = M[col][col];
      for (let j = col; j <= n; j++) M[col][j] /= diag;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const factor = M[r][col];
        if (factor === 0) continue;
        for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
      }
    }
    return M.map(row => row[n]);
  }

  function invertMatrix(A) {
    const n = A.length;
    const M = A.map((row, i) => {
      const aug = new Array(2 * n).fill(0);
      for (let j = 0; j < n; j++) aug[j] = row[j];
      aug[n + i] = 1;
      return aug;
    });
    for (let col = 0; col < n; col++) {
      let piv = col;
      let maxAbs = Math.abs(M[col][col]);
      for (let r = col + 1; r < n; r++) {
        const v = Math.abs(M[r][col]);
        if (v > maxAbs) { maxAbs = v; piv = r; }
      }
      if (maxAbs < 1e-30) return null;
      if (piv !== col) {
        const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp;
      }
      const diag = M[col][col];
      for (let j = col; j < 2 * n; j++) M[col][j] /= diag;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const factor = M[r][col];
        if (factor === 0) continue;
        for (let j = col; j < 2 * n; j++) M[r][j] -= factor * M[col][j];
      }
    }
    return M.map(row => row.slice(n));
  }

  function symmetricEigenvalues(A, maxSweeps = 50) {
    const n = A.length;
    if (n === 0) return [];
    const M = A.map(row => row.slice());
    for (let sweep = 0; sweep < maxSweeps; sweep++) {
      let offMax = 0;
      for (let p = 0; p < n; p++) {
        for (let q = p + 1; q < n; q++) {
          const apq = M[p][q];
          const absApq = Math.abs(apq);
          if (absApq > offMax) offMax = absApq;
          if (absApq < 1e-18) continue;
          const app = M[p][p], aqq = M[q][q];
          const tau = (aqq - app) / (2 * apq);
          const t = tau >= 0
            ? 1 / (tau + Math.sqrt(1 + tau * tau))
            : -1 / (-tau + Math.sqrt(1 + tau * tau));
          const c = 1 / Math.sqrt(1 + t * t);
          const s = t * c;
          M[p][p] = app - t * apq;
          M[q][q] = aqq + t * apq;
          M[p][q] = 0; M[q][p] = 0;
          for (let r = 0; r < n; r++) {
            if (r === p || r === q) continue;
            const mrp = M[r][p], mrq = M[r][q];
            M[r][p] = c * mrp - s * mrq;
            M[p][r] = M[r][p];
            M[r][q] = s * mrp + c * mrq;
            M[q][r] = M[r][q];
          }
        }
      }
      if (offMax < 1e-15) break;
    }
    return Array.from({ length: n }, (_, i) => M[i][i]).sort((a, b) => a - b);
  }

  function getDefaultBounds(modelName, rTotal) {
    const isB = modelName === 'B' || modelName === 'b';
    const order = isB ? PARAM_ORDER_B : PARAM_ORDER_A;
    const rPlaneHi = (isFinite(rTotal) && rTotal > 0) ? Math.max(2e-6, 0.95 * rTotal) : 1e-1;
    const map = {
      C_bulk: [1e-4, 1e-1],
      R_bulk: [1e-5, 1e-1],
      L_bulk: [1e-11, 1e-7],
      R_plane: [1e-6, rPlaneHi],
      L_plane: [5e-12, 1e-9],
      C_m1: [1e-7, 1e-2],
      R_m1: [1e-5, 1e-1],
      L_m1: [5e-12, 1e-8],
      C_m2: [1e-7, 1e-2],
      R_m2: [1e-5, 1e-1],
      L_m2: [5e-12, 1e-8],
      L_dut: [5e-12, 1e-9],
    };
    return order.map(name => ({ name, lo: map[name][0], hi: map[name][1] }));
  }

  function evalModelComplex(isB, f, p, opts) {
    const Lvrm = opts.Lvrm > 0 ? opts.Lvrm : 0;
    if (isB) {
      const rdcSeries = (isFinite(opts.R_total) && opts.R_total > 0) ? Math.max(1e-9, opts.R_total - p[3]) : undefined;
      return zModelB(f, p, { vrmPort: opts.vrmPort || 'open', RdcSeries: rdcSeries, Lvrm });
    }
    return zModelA(f, p, { vrmPort: opts.vrmPort || 'open', Rdc: opts.Rdc !== undefined ? opts.Rdc : opts.R_total, Lvrm });
  }

  function evalModelMatrix(isB, f, p, opts) {
    const Lvrm = opts.Lvrm > 0 ? opts.Lvrm : 0;
    let Z;
    if (isB) {
      const rdcSeries = (isFinite(opts.R_total) && opts.R_total > 0) ? Math.max(1e-9, opts.R_total - p[3]) : 0;
      Z = zMatrixModelB(f, p, rdcSeries);
    } else {
      const rdc = opts.Rdc !== undefined ? opts.Rdc : (isFinite(opts.R_total) ? opts.R_total : 0);
      Z = zMatrixModelA(f, p, rdc);
    }
    if (Lvrm > 0) {
      Z.z11 = { re: Z.z11.re, im: Z.z11.im + 2 * Math.PI * f * Lvrm };
    }
    return Z;
  }

  // T4.1: Identifiability analysis via central-difference log-space Jacobian (1-port or 2-port Z22+Z11+Z21)
  function analyzeIdentifiability(modelName, paramArray, dataPoints, opts = {}) {
    const isB = modelName === 'B' || modelName === 'b';
    const order = isB ? PARAM_ORDER_B : PARAM_ORDER_A;
    const nTotal = order.length;
    const fixedMask = opts.fixedMask || new Array(nTotal).fill(false);
    const freeIdx = [];
    for (let j = 0; j < nTotal; j++) {
      if (!fixedMask[j]) freeIdx.push(j);
    }
    const nf = freeIdx.length;
    const twoPort = Boolean(
      opts.twoPort && dataPoints.length > 0 && dataPoints.every(d => d.z11 && d.z21 && d.z22)
    );
    const usePhase = Boolean(opts.usePhase && dataPoints.length > 0 && dataPoints.every(d => d.hasComplex));
    const wPhase = opts.wPhase !== undefined ? opts.wPhase : 0.5;
    const wZ11 = opts.wZ11 !== undefined ? opts.wZ11 : 0.7;
    const wZ21 = opts.wZ21 !== undefined ? opts.wZ21 : 0.5;
    // Bayesian / Tikhonov posterior uncertainty in log-parameter space:
    //   Cov_post = (H / sigmaMeas^2 + I / sigmaPrior^2)^(-1) = sigmaMeas^2 * (H + lambda * I)^(-1)
    // With default sigmaMeas = 0.01 (1% measurement noise) and weak prior sigmaPrior = 2.0:
    //   - Well-determined parameters yield accurate % relative uncertainty (e.g. 0.003 .. 0.15)
    //   - Null-space / collinear parameters saturate near sigmaPrior = 2.0 (> 0.5 -> unidentifiable)
    //     without numerical 1e12 blowup contaminating well-identified parameters.
    const sigmaMeas = opts.sigmaMeas !== undefined ? opts.sigmaMeas : 0.01;
    const sigmaPrior = opts.sigmaPrior !== undefined ? opts.sigmaPrior : 2.0;
    const lambda = opts.lambda !== undefined ? opts.lambda : (sigmaMeas / sigmaPrior) * (sigmaMeas / sigmaPrior);
    const h = 1e-4;

    function residualVec(theta) {
      const p = theta.map(Math.exp);
      const r = [];
      if (twoPort) {
        for (let i = 0; i < dataPoints.length; i++) {
          const dp = dataPoints[i];
          const Zm = evalModelMatrix(isB, dp.f, p, opts);
          const m22d = Math.max(1e-15, zMag(dp.z22));
          const m11d = Math.max(1e-15, zMag(dp.z11));
          const m21d = Math.max(1e-15, zMag(dp.z21));
          const effW21 = (m21d > 1e-6 * m22d) ? wZ21 : 0;

          r.push(Math.log(Math.max(1e-15, zMag(Zm.z22))) - Math.log(m22d));
          if (usePhase) r.push(wrapAngle(Math.atan2(Zm.z22.im, Zm.z22.re) - Math.atan2(dp.z22.im, dp.z22.re)) * wPhase);

          r.push((Math.log(Math.max(1e-15, zMag(Zm.z11))) - Math.log(m11d)) * wZ11);
          if (usePhase) r.push(wrapAngle(Math.atan2(Zm.z11.im, Zm.z11.re) - Math.atan2(dp.z11.im, dp.z11.re)) * wPhase * wZ11);

          r.push((Math.log(Math.max(1e-15, zMag(Zm.z21))) - Math.log(m21d)) * effW21);
          if (usePhase) r.push(wrapAngle(Math.atan2(Zm.z21.im, Zm.z21.re) - Math.atan2(dp.z21.im, dp.z21.re)) * wPhase * effW21);
        }
      } else {
        for (let i = 0; i < dataPoints.length; i++) {
          const dp = dataPoints[i];
          const zm = evalModelComplex(isB, dp.f, p, opts);
          const magM = Math.max(1e-15, zMag(zm));
          const magD = Math.max(1e-15, dp.mag !== undefined ? dp.mag : dp.z);
          r.push(Math.log(magM) - Math.log(magD));
          if (usePhase) {
            const phM = Math.atan2(zm.im, zm.re);
            const phD = Math.atan2(dp.im, dp.re);
            r.push(wrapAngle(phM - phD) * wPhase);
          }
        }
      }
      return r;
    }

    const theta0 = paramArray.map(v => Math.log(Math.max(1e-18, v)));
    const perPt = (twoPort ? 3 : 1) * (usePhase ? 2 : 1);
    const m = dataPoints.length * perPt;
    const Jcols = [];

    for (let k = 0; k < nf; k++) {
      const j = freeIdx[k];
      const tp = theta0.slice(); tp[j] += h;
      const tm = theta0.slice(); tm[j] -= h;
      const rp = residualVec(tp);
      const rm = residualVec(tm);
      const col = new Array(m);
      for (let i = 0; i < m; i++) col[i] = (rp[i] - rm[i]) / (2 * h);
      Jcols.push(col);
    }

    // H = J^T J
    const H = Array.from({ length: nf }, () => new Array(nf).fill(0));
    for (let a = 0; a < nf; a++) {
      for (let b = a; b < nf; b++) {
        let s = 0;
        const ca = Jcols[a], cb = Jcols[b];
        for (let i = 0; i < m; i++) s += ca[i] * cb[i];
        H[a][b] = s;
        H[b][a] = s;
      }
    }

    const eigenvalues = symmetricEigenvalues(H);
    const minEig = eigenvalues.length ? Math.max(0, eigenvalues[0]) : 0;
    const maxEig = eigenvalues.length ? eigenvalues[eigenvalues.length - 1] : 0;
    const conditionNumber = maxEig / Math.max(1e-30, minEig);

    const Hreg = H.map((row, i) => row.map((v, j) => (i === j ? v + lambda : v)));
    const cov = invertMatrix(Hreg);

    const sigmaByName = {};
    const unidentifiableByName = {};
    for (let j = 0; j < nTotal; j++) {
      sigmaByName[order[j]] = 0;
      unidentifiableByName[order[j]] = false;
    }

    for (let k = 0; k < nf; k++) {
      const name = order[freeIdx[k]];
      const diagVal = cov ? Math.max(0, cov[k][k]) : Infinity;
      const sigma = sigmaMeas * Math.sqrt(diagVal);
      sigmaByName[name] = sigma;
      unidentifiableByName[name] = sigma > 0.5;
    }

    const unidentifiableList = order.filter(name => unidentifiableByName[name]);
    return {
      freeCount: nf,
      residualCount: m,
      underdetermined: nf > m,
      eigenvalues,
      minEig,
      maxEig,
      conditionNumber,
      sigmaByName,
      unidentifiableByName,
      unidentifiableList,
    };
  }

  function estimateInitFromCurve(modelName, curve, opts = {}) {
    const isB = modelName === 'B' || modelName === 'b';
    const sorted = curve.slice().sort((a, b) => a.f - b.f);
    const pLow = sorted[0];
    const pHigh = sorted[sorted.length - 1];

    const Cb_init = Math.min(1e-1, Math.max(1e-4, 1 / (2 * Math.PI * pLow.f * pLow.mag)));
    const pShelf = sorted.reduce((best, p) => (Math.abs(Math.log10(p.f) - Math.log10(5e3)) < Math.abs(Math.log10(best.f) - Math.log10(5e3)) ? p : best), sorted[0]);
    const Rb_init = Math.min(1e-1, Math.max(1e-4, pShelf.mag));

    // Find global minimum impedance (Valley 1)
    let v1Idx = 0;
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].mag < sorted[v1Idx].mag) v1Idx = i;
    }
    const fV1 = Math.max(50e3, Math.min(5e6, sorted[v1Idx].f));
    const zV1 = Math.max(1e-4, sorted[v1Idx].mag);

    // Estimate high-freq inductance
    const Lhf = Math.min(5e-10, Math.max(10e-12, pHigh.mag / (2 * Math.PI * pHigh.f)));

    const w1 = 2 * Math.PI * fV1;
    const C1_init = 700e-6;
    const L1_init = Math.min(1e-8, Math.max(5e-12, 1 / (w1 * w1 * C1_init)));
    const fV2 = Math.min(50e6, fV1 * 8);
    const w2 = 2 * Math.PI * fV2;
    const C2_init = 25e-6;
    const L2_init = Math.min(1e-8, Math.max(5e-12, 1 / (w2 * w2 * C2_init)));

    if (isB) {
      const rPlaneInit = (isFinite(opts.R_total) && opts.R_total > 0) ? Math.min(0.0005, 0.2 * opts.R_total) : 0.0005;
      return [
        Cb_init, Rb_init, 5e-9,
        rPlaneInit, 80e-12,
        C1_init, zV1, L1_init,
        C2_init, zV1, L2_init,
        Lhf,
      ];
    }
    return [
      Cb_init, Rb_init, 10e-9,
      C1_init, zV1, L1_init,
      C2_init, zV1, L2_init,
    ];
  }

  // T4.3: Curve-based Complex Levenberg-Marquardt Fitting with Fixed-Seed Multi-Start
  function fitCurveLM(modelName, curvePoints, p0, opts = {}) {
    const t0 = Date.now();
    const isB = modelName === 'B' || modelName === 'b';
    const order = isB ? PARAM_ORDER_B : PARAM_ORDER_A;
    const nBase = order.length;
    const rTotal = opts.R_total;
    const vrmPort = opts.vrmPort || 'open';
    const fitLvrm = Boolean(opts.fitLvrm && vrmPort === 'short');
    const fixedLvrm = opts.Lvrm > 0 ? opts.Lvrm : 0;
    const nTotal = fitLvrm ? nBase + 1 : nBase;
    const nResample = opts.nResample !== undefined ? opts.nResample : 150;
    const fMinUse = (opts.fMin !== undefined && opts.fMin !== null && opts.fMin > 0) ? opts.fMin : 10;
    const fMaxUse = (opts.fMax !== undefined && opts.fMax !== null && opts.fMax > 0) ? opts.fMax : 1e9;
    const resampled = resampleCurveLog(curvePoints, nResample, fMinUse, fMaxUse);
    const hasComplex = resampled.length > 0 && resampled.every(d => d.hasComplex);
    const usePhase = opts.usePhase !== undefined ? (opts.usePhase && hasComplex) : hasComplex;
    const wPhase = opts.wPhase !== undefined ? opts.wPhase : 0.5;
    const maxIter = opts.maxIter !== undefined ? opts.maxIter : 200;
    const nStarts = opts.nStarts !== undefined ? opts.nStarts : 8;

    const defBounds = getDefaultBounds(modelName, rTotal);
    const bounds = defBounds.map((b, i) => {
      const custom = opts.bounds && (opts.bounds[b.name] || opts.bounds[i]);
      let lo = custom && custom.lo > 0 ? custom.lo : b.lo;
      let hi = custom && custom.hi > 0 ? custom.hi : b.hi;
      if (isB && b.name === 'R_plane' && isFinite(rTotal) && rTotal > 0) {
        hi = Math.min(hi, 0.95 * rTotal);
        lo = Math.min(lo, hi * 0.5);
      }
      if (hi < lo) { const tmp = lo; lo = hi; hi = tmp; }
      return { lo, hi, logLo: Math.log(lo), logHi: Math.log(hi) };
    });
    if (fitLvrm) {
      const customLv = opts.bounds && opts.bounds.L_vrm;
      const lo = customLv && customLv.lo > 0 ? customLv.lo : 1e-10;
      const hi = customLv && customLv.hi > 0 ? customLv.hi : 1e-5;
      bounds.push({ lo, hi, logLo: Math.log(lo), logHi: Math.log(hi) });
    }

    const fixedMask = order.map((name, i) => Boolean(opts.fixedMask && (opts.fixedMask[name] || opts.fixedMask[i])));
    if (fitLvrm) fixedMask.push(false);
    const freeIdx = [];
    for (let j = 0; j < nTotal; j++) {
      if (!fixedMask[j]) freeIdx.push(j);
    }
    const nf = freeIdx.length;

    const initCore = (p0 && p0.length === nBase)
      ? p0.slice()
      : estimateInitFromCurve(modelName, resampled, opts);
    const initBase = fitLvrm ? [...initCore, fixedLvrm > 0 ? fixedLvrm : 10e-9] : initCore;

    const logBase = initBase.map((v, j) => {
      const lv = Math.log(Math.max(1e-18, v));
      return fixedMask[j] ? lv : Math.max(bounds[j].logLo, Math.min(bounds[j].logHi, lv));
    });

    const twoPort = Boolean(
      opts.twoPort && resampled.length > 0 && resampled.every(d => d.z11 && d.z21 && d.z22)
    );
    const wZ11 = opts.wZ11 !== undefined ? opts.wZ11 : 0.7;
    const wZ21 = opts.wZ21 !== undefined ? opts.wZ21 : 0.5;
    const nDataRes = resampled.length * (twoPort ? 3 : 1) * (usePhase ? 2 : 1);
    const mTotal = nDataRes + nf; // data residuals + soft boundary penalty residuals
    const evalOptsBase = { vrmPort, R_total: rTotal, Rdc: opts.Rdc !== undefined ? opts.Rdc : rTotal, Lvrm: fixedLvrm };

    // Precompute 2-port data magnitudes/phases for fast inner LM loop
    const tpData = twoPort ? resampled.map(dp => {
      const m22 = Math.max(1e-15, zMag(dp.z22));
      const m11 = Math.max(1e-15, zMag(dp.z11));
      const m21 = Math.max(1e-15, zMag(dp.z21));
      return {
        f: dp.f,
        lm22: Math.log(m22), ph22: Math.atan2(dp.z22.im, dp.z22.re),
        lm11: Math.log(m11), ph11: Math.atan2(dp.z11.im, dp.z11.re),
        lm21: Math.log(m21), ph21: Math.atan2(dp.z21.im, dp.z21.re),
        effW21: (m21 > 1e-6 * m22) ? wZ21 : 0,
      };
    }) : null;

    function evalResiduals(theta) {
      const pAll = theta.map(Math.exp);
      const p = fitLvrm ? pAll.slice(0, nBase) : pAll;
      const evalOpts = fitLvrm ? { ...evalOptsBase, Lvrm: pAll[nBase] } : evalOptsBase;
      const r = new Array(mTotal);
      let idx = 0;
      if (twoPort) {
        for (let i = 0; i < tpData.length; i++) {
          const td = tpData[i];
          const Zm = evalModelMatrix(isB, td.f, p, evalOpts);
          r[idx++] = Math.log(Math.max(1e-15, zMag(Zm.z22))) - td.lm22;
          if (usePhase) r[idx++] = wrapAngle(Math.atan2(Zm.z22.im, Zm.z22.re) - td.ph22) * wPhase;

          r[idx++] = (Math.log(Math.max(1e-15, zMag(Zm.z11))) - td.lm11) * wZ11;
          if (usePhase) r[idx++] = wrapAngle(Math.atan2(Zm.z11.im, Zm.z11.re) - td.ph11) * wPhase * wZ11;

          r[idx++] = (Math.log(Math.max(1e-15, zMag(Zm.z21))) - td.lm21) * td.effW21;
          if (usePhase) r[idx++] = wrapAngle(Math.atan2(Zm.z21.im, Zm.z21.re) - td.ph21) * wPhase * td.effW21;
        }
      } else {
        for (let i = 0; i < resampled.length; i++) {
          const dp = resampled[i];
          const zm = evalModelComplex(isB, dp.f, p, evalOpts);
          const magM = Math.max(1e-15, zMag(zm));
          r[idx++] = Math.log(magM) - Math.log(dp.mag);
          if (usePhase) {
            r[idx++] = wrapAngle(Math.atan2(zm.im, zm.re) - Math.atan2(dp.im, dp.re)) * wPhase;
          }
        }
      }
      // Boundary violation penalty residuals
      for (let k = 0; k < nf; k++) {
        const j = freeIdx[k];
        const v = theta[j];
        if (v < bounds[j].logLo) r[idx++] = 10.0 * (bounds[j].logLo - v);
        else if (v > bounds[j].logHi) r[idx++] = 10.0 * (v - bounds[j].logHi);
        else r[idx++] = 0;
      }
      return r;
    }

    function costOf(r) {
      let s = 0;
      for (let i = 0; i < r.length; i++) s += r[i] * r[i];
      return 0.5 * s;
    }

    function runSingleLM(startTheta) {
      let theta = startTheta.slice();
      let r = evalResiduals(theta);
      let cost = costOf(r);
      if (nf === 0) return { theta, cost };

      let lambda = 1e-2;
      const h = 1e-5;
      const J = Array.from({ length: nf }, () => new Array(mTotal));
      const A = Array.from({ length: nf }, () => new Array(nf));
      const g = new Array(nf);

      for (let iter = 0; iter < maxIter; iter++) {
        // Forward-difference Jacobian for free parameters
        for (let k = 0; k < nf; k++) {
          const j = freeIdx[k];
          const saved = theta[j];
          const stepH = (saved + h <= bounds[j].logHi) ? h : -h;
          theta[j] = saved + stepH;
          const rPert = evalResiduals(theta);
          theta[j] = saved;
          const col = J[k];
          const invH = 1 / stepH;
          for (let i = 0; i < mTotal; i++) col[i] = (rPert[i] - r[i]) * invH;
        }

        // Normal equations: A = J^T J, g = J^T r
        for (let a = 0; a < nf; a++) {
          const ca = J[a];
          let ga = 0;
          for (let i = 0; i < mTotal; i++) ga += ca[i] * r[i];
          g[a] = ga;
          for (let b = a; b < nf; b++) {
            const cb = J[b];
            let s = 0;
            for (let i = 0; i < mTotal; i++) s += ca[i] * cb[i];
            A[a][b] = s;
            A[b][a] = s;
          }
        }

        let accepted = false;
        let maxStep = 0;
        const prevCost = cost;

        for (let tries = 0; tries < 8; tries++) {
          const Adamp = A.map((row, a) => row.map((v, b) => (a === b ? v + lambda * (v + 1e-6) : v)));
          const negG = g.map(v => -v);
          const delta = solveLinearSystem(Adamp, negG);
          if (!delta) {
            lambda = Math.min(1e12, lambda * 10);
            continue;
          }

          const cand = theta.slice();
          maxStep = 0;
          for (let k = 0; k < nf; k++) {
            const j = freeIdx[k];
            const clipped = Math.max(bounds[j].logLo, Math.min(bounds[j].logHi, theta[j] + delta[k]));
            const actualStep = Math.abs(clipped - theta[j]);
            if (actualStep > maxStep) maxStep = actualStep;
            cand[j] = clipped;
          }

          const rCand = evalResiduals(cand);
          const costCand = costOf(rCand);
          if (costCand < cost) {
            theta = cand;
            r = rCand;
            cost = costCand;
            lambda = Math.max(1e-12, lambda / 10);
            accepted = true;
            break;
          }
          lambda = Math.min(1e12, lambda * 10);
        }

        if (!accepted) {
          if (lambda >= 1e11) break;
        } else {
          const relDrop = (prevCost - cost) / (prevCost + 1e-30);
          if ((relDrop < 1e-10 && maxStep < 1e-6) || cost < 1e-14) break;
        }
      }
      return { theta, cost };
    }

    // Fixed-seed LCG multi-start
    let seed = opts.seed !== undefined ? opts.seed : 123456789;
    function nextRand() {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    }

    let best = null;
    let bestStartIdx = 0;
    for (let s = 0; s < nStarts; s++) {
      const startTheta = logBase.slice();
      if (s > 0) {
        for (let k = 0; k < nf; k++) {
          const j = freeIdx[k];
          const perturb = (nextRand() * 2 - 1) * 0.7;
          startTheta[j] = Math.max(bounds[j].logLo, Math.min(bounds[j].logHi, logBase[j] + perturb));
        }
      }
      const res = runSingleLM(startTheta);
      if (!best || res.cost < best.cost) {
        best = res;
        bestStartIdx = s;
      }
      // Early exit if already near-exact fit
      if (best.cost < 1e-10 && s >= 1) break;
    }

    const bestAll = best.theta.map(Math.exp);
    const bestP = fitLvrm ? bestAll.slice(0, nBase) : bestAll;
    // 중주파 디캡 1(m1) <= 고주파 디캡 2(m2) 공진 주파수 순 자동 정렬
    normalizeDecapBranchOrder(modelName, bestP, {
      fixedMask: fixedMask.slice(0, nBase),
      bounds: bounds.slice(0, nBase),
    });
    const bestLvrm = fitLvrm ? bestAll[nBase] : fixedLvrm;
    const evalOptsFinal = { ...evalOptsBase, Lvrm: bestLvrm };
    const params = {};
    for (let j = 0; j < nBase; j++) params[order[j]] = bestP[j];
    if (bestLvrm > 0) params.L_vrm = bestLvrm;
    if (isB && isFinite(rTotal) && rTotal > 0) {
      params.R_total = rTotal;
      params.R_dc_series = Math.max(0, rTotal - params.R_plane);
      params.Rdc = params.R_dc_series;
    }

    // Compute dB error metrics on resampled curve (Z22 primary + optional Z11/Z21 for 2-port mode)
    let sumDb2 = 0, maxDb = 0;
    let sumDb11 = 0, maxDb11 = 0;
    let sumDb21 = 0, maxDb21 = 0, cnt21 = 0;
    for (let i = 0; i < resampled.length; i++) {
      const dp = resampled[i];
      if (twoPort) {
        const Zm = evalModelMatrix(isB, dp.f, bestP, evalOptsFinal);
        const m22d = Math.max(1e-15, zMag(dp.z22));
        const m11d = Math.max(1e-15, zMag(dp.z11));
        const m21d = Math.max(1e-15, zMag(dp.z21));
        const e22 = 20 * Math.abs(Math.log10(Math.max(1e-15, zMag(Zm.z22)) / m22d));
        const e11 = 20 * Math.abs(Math.log10(Math.max(1e-15, zMag(Zm.z11)) / m11d));
        sumDb2 += e22 * e22; if (e22 > maxDb) maxDb = e22;
        sumDb11 += e11 * e11; if (e11 > maxDb11) maxDb11 = e11;
        if (m21d > 1e-6 * m22d) {
          const e21 = 20 * Math.abs(Math.log10(Math.max(1e-15, zMag(Zm.z21)) / m21d));
          sumDb21 += e21 * e21; if (e21 > maxDb21) maxDb21 = e21;
          cnt21++;
        }
      } else {
        const zm = zMag(evalModelComplex(isB, dp.f, bestP, evalOptsFinal));
        const errDb = 20 * Math.abs(Math.log10(Math.max(1e-15, zm) / Math.max(1e-15, dp.mag)));
        sumDb2 += errDb * errDb;
        if (errDb > maxDb) maxDb = errDb;
      }
    }
    const rmsDb = resampled.length > 0 ? Math.sqrt(sumDb2 / resampled.length) : 0;
    const rmsDbZ11 = (twoPort && resampled.length > 0) ? Math.sqrt(sumDb11 / resampled.length) : null;
    const rmsDbZ21 = (twoPort && cnt21 > 0) ? Math.sqrt(sumDb21 / cnt21) : null;

    const identifiability = analyzeIdentifiability(modelName, bestP, resampled, {
      twoPort,
      wZ11,
      wZ21,
      usePhase,
      wPhase,
      vrmPort,
      R_total: rTotal,
      Rdc: opts.Rdc,
      Lvrm: bestLvrm,
      fixedMask: fixedMask.slice(0, nBase),
    });

    return {
      params,
      paramArray: bestP,
      Lvrm: bestLvrm,
      twoPort,
      rmsDb,
      maxDb,
      rmsDbZ11,
      maxDbZ11: twoPort ? maxDb11 : null,
      rmsDbZ21,
      maxDbZ21: twoPort ? maxDb21 : null,
      loss: best.cost,
      identifiability,
      resampledCurve: resampled,
      usePhase,
      bestStartIdx,
      elapsedMs: Date.now() - t0,
    };
  }

  // ----------------------------------------------------
  // 다포트(N-Port) 복소 행렬 연산 및 멀티-파워 Touchstone 엔진
  // ----------------------------------------------------

  // 일반 N x N 복소 행렬 역행렬 (행 우선 Float64Array, 부분 피벗팅 가우스-조르당)
  function invertComplexMatrix(ar, ai, n) {
    const nn = n * n;
    const br = new Float64Array(nn);
    const bi = new Float64Array(nn);
    if (n === 1) {
      const d = ar[0] * ar[0] + ai[0] * ai[0];
      if (!(d > 1e-300) || !isFinite(d)) return { re: br, im: bi, ok: false };
      br[0] = ar[0] / d;
      bi[0] = -ai[0] / d;
      return { re: br, im: bi, ok: true };
    }
    if (n === 2) {
      const dr = ar[0] * ar[3] - ai[0] * ai[3] - (ar[1] * ar[2] - ai[1] * ai[2]);
      const di = ar[0] * ai[3] + ai[0] * ar[3] - (ar[1] * ai[2] + ai[1] * ar[2]);
      const d = dr * dr + di * di;
      if (!(d > 1e-300) || !isFinite(d)) return { re: br, im: bi, ok: false };
      const ir = dr / d, ii = -di / d;
      br[0] = ar[3] * ir - ai[3] * ii; bi[0] = ar[3] * ii + ai[3] * ir;
      br[1] = -(ar[1] * ir - ai[1] * ii); bi[1] = -(ar[1] * ii + ai[1] * ir);
      br[2] = -(ar[2] * ir - ai[2] * ii); bi[2] = -(ar[2] * ii + ai[2] * ir);
      br[3] = ar[0] * ir - ai[0] * ii; bi[3] = ar[0] * ii + ai[0] * ir;
      return { re: br, im: bi, ok: true };
    }
    const m = 2 * n;
    const wr = new Float64Array(n * m);
    const wi = new Float64Array(n * m);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        wr[i * m + j] = ar[i * n + j];
        wi[i * m + j] = ai[i * n + j];
      }
      wr[i * m + n + i] = 1;
    }
    for (let k = 0; k < n; k++) {
      let best = -1, bestMag2 = 0;
      for (let i = k; i < n; i++) {
        const vr = wr[i * m + k], vi = wi[i * m + k];
        const mag2 = vr * vr + vi * vi;
        if (mag2 > bestMag2) { bestMag2 = mag2; best = i; }
      }
      if (best < 0 || !(bestMag2 > 1e-300) || !isFinite(bestMag2)) {
        return { re: br, im: bi, ok: false };
      }
      if (best !== k) {
        for (let j = 0; j < m; j++) {
          let t = wr[k * m + j]; wr[k * m + j] = wr[best * m + j]; wr[best * m + j] = t;
          t = wi[k * m + j]; wi[k * m + j] = wi[best * m + j]; wi[best * m + j] = t;
        }
      }
      const pr = wr[k * m + k] / bestMag2;
      const pi = -wi[k * m + k] / bestMag2;
      for (let j = 0; j < m; j++) {
        const xr = wr[k * m + j], xi = wi[k * m + j];
        wr[k * m + j] = xr * pr - xi * pi;
        wi[k * m + j] = xr * pi + xi * pr;
      }
      for (let i = 0; i < n; i++) {
        if (i === k) continue;
        const fr = wr[i * m + k], fi = wi[i * m + k];
        if (fr === 0 && fi === 0) continue;
        for (let j = 0; j < m; j++) {
          const xr = wr[k * m + j], xi = wi[k * m + j];
          wr[i * m + j] -= fr * xr - fi * xi;
          wi[i * m + j] -= fr * xi + fi * xr;
        }
      }
    }
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        br[i * n + j] = wr[i * m + n + j];
        bi[i * n + j] = wi[i * m + n + j];
      }
    }
    return { re: br, im: bi, ok: true };
  }

  // 일반 N x N 복소 행렬 곱 C = A * B
  function mulComplexMatrix(ar, ai, br, bi, n) {
    const nn = n * n;
    const cr = new Float64Array(nn);
    const ci = new Float64Array(nn);
    for (let i = 0; i < n; i++) {
      const ro = i * n;
      for (let k = 0; k < n; k++) {
        const aR = ar[ro + k], aI = ai[ro + k];
        if (aR === 0 && aI === 0) continue;
        const ko = k * n;
        for (let j = 0; j < n; j++) {
          const bR = br[ko + j], bI = bi[ko + j];
          cr[ro + j] += aR * bR - aI * bI;
          ci[ro + j] += aR * bI + aI * bR;
        }
      }
    }
    return { re: cr, im: ci };
  }

  // N포트 S-행렬 → Z-행렬: Z = Dz (I + S)(I - S)^-1 Dz (저주파 PDN에서 I - S ≈ 2I로 수치 안정)
  function s2zMultiPort(Sr, Si, z0Arr, n) {
    const nn = n * n;
    const omR = new Float64Array(nn);
    const omI = new Float64Array(nn);
    const opR = new Float64Array(nn);
    const opI = new Float64Array(nn);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const idx = i * n + j;
        const eye = i === j ? 1 : 0;
        omR[idx] = eye - Sr[idx];
        omI[idx] = -Si[idx];
        opR[idx] = eye + Sr[idx];
        opI[idx] = Si[idx];
      }
    }
    const inv = invertComplexMatrix(omR, omI, n);
    if (!inv.ok) return { Zr: new Float64Array(nn), Zi: new Float64Array(nn), ok: false };
    const prod = mulComplexMatrix(opR, opI, inv.re, inv.im, n);
    const sq = new Float64Array(n);
    for (let i = 0; i < n; i++) sq[i] = Math.sqrt(Math.max(1e-12, z0Arr ? z0Arr[i] : 50));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const idx = i * n + j;
        const sc = sq[i] * sq[j];
        prod.re[idx] *= sc;
        prod.im[idx] *= sc;
      }
    }
    return { Zr: prod.re, Zi: prod.im, ok: true };
  }

  // N포트 Z-행렬 → S-행렬: S = (Znorm - I)(Znorm + I)^-1
  function z2sMultiPort(Zr, Zi, z0Arr, n) {
    const nn = n * n;
    const sq = new Float64Array(n);
    for (let i = 0; i < n; i++) sq[i] = Math.sqrt(Math.max(1e-12, z0Arr ? z0Arr[i] : 50));
    const zmR = new Float64Array(nn);
    const zmI = new Float64Array(nn);
    const zpR = new Float64Array(nn);
    const zpI = new Float64Array(nn);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const idx = i * n + j;
        const invSc = 1 / (sq[i] * sq[j]);
        const r = Zr[idx] * invSc;
        const im = Zi[idx] * invSc;
        const eye = i === j ? 1 : 0;
        zmR[idx] = r - eye; zmI[idx] = im;
        zpR[idx] = r + eye; zpI[idx] = im;
      }
    }
    const inv = invertComplexMatrix(zpR, zpI, n);
    if (!inv.ok) return { Sr: new Float64Array(nn), Si: new Float64Array(nn), ok: false };
    const prod = mulComplexMatrix(zmR, zmI, inv.re, inv.im, n);
    return { Sr: prod.re, Si: prod.im, ok: true };
  }

  // N포트 Y-행렬 → Z-행렬
  function y2zMultiPort(Yr, Yi, z0Arr, n, normalized = true) {
    const nn = n * n;
    const ar = new Float64Array(nn);
    const ai = new Float64Array(nn);
    const sq = new Float64Array(n);
    for (let i = 0; i < n; i++) sq[i] = Math.sqrt(Math.max(1e-12, z0Arr ? z0Arr[i] : 50));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const idx = i * n + j;
        const sc = normalized ? (1 / (sq[i] * sq[j])) : 1;
        ar[idx] = Yr[idx] * sc;
        ai[idx] = Yi[idx] * sc;
      }
    }
    const inv = invertComplexMatrix(ar, ai, n);
    return { Zr: inv.re, Zi: inv.im, ok: inv.ok };
  }

  // N포트 Z-행렬 → Y-행렬
  function z2yMultiPort(Zr, Zi, n) {
    const inv = invertComplexMatrix(Zr, Zi, n);
    return { Yr: inv.re, Yi: inv.im, ok: inv.ok };
  }

  // Touchstone 주석(!)에서 포트 이름 자동 추출 (Ansys SIwave/HFSS, Cadence PowerSI, Keysight ADS, CST 지원)
  function extractPortNamesFromComments(text, nPorts) {
    const names = new Array(nPorts).fill(null);
    const prio = new Array(nPorts).fill(0);
    const lines = String(text || '').split(/\r?\n|\r/);
    const setName = (idx1Based, rawName, p) => {
      const idx = idx1Based - 1;
      if (idx < 0 || idx >= nPorts) return;
      const cleaned = String(rawName || '').trim().replace(/^["']|["']$/g, '').trim();
      if (!cleaned || /^impedance/i.test(cleaned) || /^\d+(\.\d+)?$/.test(cleaned)) return;
      if (p >= prio[idx]) {
        names[idx] = cleaned;
        prio[idx] = p;
      }
    };
    for (const rawLine of lines) {
      const bang = rawLine.indexOf('!');
      if (bang < 0) continue;
      const comment = rawLine.slice(bang + 1).trim();
      if (!comment) continue;
      // 1) Ansys HFSS/SIwave: ! Port[1] = VRM_VDD
      let m = /^(?:port|pin)\s*\[\s*(\d+)\s*\]\s*[:=]\s*(.+)$/i.exec(comment);
      if (m) { setName(parseInt(m[1], 10), m[2], 3); continue; }
      // 2) Cadence PowerSI / ADS: ! Port 1 = DIE-1 VDD25 또는 ! Port 1: VDD_VRM
      m = /^(?:port|pin)\s+(\d+)\s*[:=]\s*(.+)$/i.exec(comment);
      if (m) { setName(parseInt(m[1], 10), m[2], 3); continue; }
      // 3) CST MWS: ! Touchstone port 1 = CST MWS port 1 ("VDD_PORT")
      m = /^touchstone\s+port\s+(\d+)\s*=\s*.*?\(\s*"([^"]+)"\s*\)/i.exec(comment);
      if (m) { setName(parseInt(m[1], 10), m[2], 2); continue; }
      // 4) Sigrity 상단 헤더: ! Port1_Bump::VDD25 또는 ! Port1 = ...
      m = /^(?:port|pin)\s*(\d+)\s*(?:[:=]\s*(.+)|[_]([^\s].*))$/i.exec(comment);
      if (m) {
        const val = m[2] || m[3] || '';
        if (!/^impedance/i.test(val)) setName(parseInt(m[1], 10), val, 1);
      }
    }
    return names.map((nm, i) => nm || `Port ${i + 1}`);
  }

  // 다포트 Touchstone v1.0 / v2.0 파서 (1~32포트, S/Y/Z, RI/MA/DB, Full/Lower/Upper)
  function parseTouchstoneMultiPort(text, opts = {}) {
    let freqMult = 1e9; // 기본값: GHz
    let paramType = 'S';
    let format = 'MA';
    let r0 = 50.0;
    let version = 1;
    let nDecl = 0;
    let twoPortOrder = '21_12';
    let matrixFormat = 'full';
    let refs = null;
    let refNeed = 0;
    let optionFound = false;
    let stop = false;
    const portsHint = opts.ports ? parseInt(opts.ports, 10) : 0;

    const rawLines = String(text || '').split(/\r?\n|\r/);
    const dataLineTokens = [];

    for (const rawLine of rawLines) {
      if (stop) break;
      const bang = rawLine.indexOf('!');
      const line = (bang >= 0 ? rawLine.slice(0, bang) : rawLine).trim();
      if (!line) continue;

      if (line[0] === '#') {
        if (!optionFound) {
          optionFound = true;
          const toks = line.slice(1).trim().toUpperCase().split(/\s+/).filter(Boolean);
          for (let i = 0; i < toks.length; i++) {
            const t = toks[i];
            if (t === 'HZ') freqMult = 1;
            else if (t === 'KHZ') freqMult = 1e3;
            else if (t === 'MHZ') freqMult = 1e6;
            else if (t === 'GHZ') freqMult = 1e9;
            else if (t === 'S' || t === 'Y' || t === 'Z') paramType = t;
            else if (t === 'RI' || t === 'MA' || t === 'DB') format = t;
            else if (t === 'R' && i + 1 < toks.length) {
              const parsedR = parseFloat(toks[++i]);
              if (!isNaN(parsedR) && parsedR > 0) r0 = parsedR;
            }
          }
        }
        continue;
      }

      if (line[0] === '[') {
        const kw = /^\[([^\]]*)\]\s*(.*)$/.exec(line);
        const key = kw ? kw[1].trim().toLowerCase() : '';
        const val = kw ? kw[2].trim() : '';
        if (key === 'version') version = parseFloat(val) || 2;
        else if (key === 'number of ports') nDecl = parseInt(val, 10) || 0;
        else if (key === 'two-port data order') twoPortOrder = val.replace(/\s/g, '') === '12_21' ? '12_21' : '21_12';
        else if (key === 'matrix format') {
          const mf = val.toLowerCase();
          if (mf === 'full' || mf === 'lower' || mf === 'upper') matrixFormat = mf;
        } else if (key === 'reference') {
          const nums = val.split(/[\s,]+/).filter(Boolean).map(v => Number(v.replace(/[dD]/, 'e'))).filter(v => isFinite(v) && v > 0);
          refs = nums.slice();
          const targetN = nDecl || portsHint;
          refNeed = targetN > 0 ? Math.max(0, targetN - refs.length) : 0;
        } else if (key === 'noise data' || key === 'end') {
          stop = true;
        }
        continue;
      }

      const rawToks = line.split(/[\s,]+/).filter(Boolean);
      const nums = [];
      let allNum = true;
      for (const tk of rawToks) {
        const v = Number(tk.replace(/[dD]/, 'e'));
        if (!isFinite(v)) { allNum = false; break; }
        nums.push(v);
      }
      if (!allNum || nums.length === 0) continue;

      if (refNeed > 0) {
        const take = nums.splice(0, refNeed);
        for (const v of take) refs.push(v);
        refNeed -= take.length;
        if (nums.length === 0) continue;
      }
      dataLineTokens.push(nums);
    }

    const per = (k) => (matrixFormat === 'full' ? 2 * k * k : k * (k + 1));
    let n = nDecl || portsHint;
    if (!n && dataLineTokens.length > 0) {
      // 첫 주파수 묶음의 토큰 수로 포트 수 추론 (첫 줄 홀수 + 이어지는 짝수 줄)
      let cnt = dataLineTokens[0].length;
      for (let i = 1; i < dataLineTokens.length && dataLineTokens[i].length % 2 === 0; i++) {
        cnt += dataLineTokens[i].length;
      }
      for (let t = 1; t <= 32; t++) {
        if (1 + per(t) === cnt) { n = t; break; }
      }
      if (!n) {
        // 총 토큰 수 기준 폴백
        let total = 0;
        for (const arr of dataLineTokens) total += arr.length;
        for (const cand of [2, 1, 4, 6, 8, 3, 5, 10, 12, 16]) {
          const stride = 1 + per(cand);
          if (total >= stride && total % stride === 0) { n = cand; break; }
        }
      }
    }
    if (!n || n < 1 || n > 32) {
      return {
        ports: 0, version, paramType, format, matrixFormat, twoPortOrder,
        z0: new Float64Array(0), z0Nominal: r0, portNames: [], optionFound,
        dcPoint: null, points: [], error: '포트 수를 판별할 수 없습니다(1~32포트 지원).'
      };
    }

    const z0Arr = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      z0Arr[i] = (refs && refs.length >= n) ? refs[i] : ((refs && refs.length === 1) ? refs[0] : r0);
      if (!(z0Arr[i] > 0)) z0Arr[i] = 50.0;
    }

    const vals = [];
    for (const arr of dataLineTokens) {
      for (let i = 0; i < arr.length; i++) vals.push(arr[i]);
    }

    const stride = 1 + per(n);
    const maxM = Math.floor(vals.length / stride);
    const zyNorm = opts.zyNorm !== undefined ? Boolean(opts.zyNorm) : (paramType !== 'S' && version < 2);
    const sq = new Float64Array(n);
    for (let i = 0; i < n; i++) sq[i] = Math.sqrt(z0Arr[i]);

    const points = [];
    let dcPoint = null;
    let prevF = -Infinity;

    for (let k = 0; k < maxM; k++) {
      const base = k * stride;
      const f = vals[base] * freqMult;
      if (f < 0) continue;
      if (k > 0 && f <= prevF) break; // 노이즈 데이터 구간 진입 시 중단
      prevF = f;

      const nn = n * n;
      const Mr = new Float64Array(nn);
      const Mi = new Float64Array(nn);
      let p = base + 1;
      const put = (r, c) => {
        const z = pairToComplex(vals[p], vals[p + 1], format);
        p += 2;
        Mr[r * n + c] = z.re;
        Mi[r * n + c] = z.im;
      };
      if (matrixFormat === 'full') {
        for (let a = 0; a < n; a++) {
          for (let b = 0; b < n; b++) {
            if (n === 2 && twoPortOrder !== '12_21') put(b, a);
            else put(a, b);
          }
        }
      } else if (matrixFormat === 'lower') {
        for (let a = 0; a < n; a++) {
          for (let b = 0; b <= a; b++) {
            put(a, b);
            Mr[b * n + a] = Mr[a * n + b];
            Mi[b * n + a] = Mi[a * n + b];
          }
        }
      } else {
        for (let a = 0; a < n; a++) {
          for (let b = a; b < n; b++) {
            put(a, b);
            Mr[b * n + a] = Mr[a * n + b];
            Mi[b * n + a] = Mi[a * n + b];
          }
        }
      }

      let Sr = null, Si = null, Zr = null, Zi = null, zOk = false;
      if (paramType === 'S') {
        Sr = Mr; Si = Mi;
        const conv = s2zMultiPort(Sr, Si, z0Arr, n);
        Zr = conv.Zr; Zi = conv.Zi; zOk = conv.ok;
      } else if (paramType === 'Z') {
        Zr = new Float64Array(nn); Zi = new Float64Array(nn);
        for (let a = 0; a < n; a++) {
          for (let b = 0; b < n; b++) {
            const idx = a * n + b;
            const sc = zyNorm ? (sq[a] * sq[b]) : 1;
            Zr[idx] = Mr[idx] * sc;
            Zi[idx] = Mi[idx] * sc;
          }
        }
        zOk = true;
      } else {
        const conv = y2zMultiPort(Mr, Mi, z0Arr, n, zyNorm);
        Zr = conv.Zr; Zi = conv.Zi; zOk = conv.ok;
      }

      const rec = { f, Sr, Si, Zr, Zi, zOk };
      if (f === 0) dcPoint = rec;
      else points.push(rec);
    }

    points.sort((a, b) => a.f - b.f);
    const portNames = extractPortNamesFromComments(text, n);
    return {
      ports: n,
      version,
      paramType,
      format,
      matrixFormat,
      twoPortOrder,
      z0: z0Arr,
      z0Nominal: z0Arr[0],
      portNames,
      optionFound,
      dcPoint,
      points,
    };
  }

  // 포트명 역할 점수 (+: VRM/보드/BGA 측, -: DUT/다이/범프/부하 측)
  function scorePortRole(portName) {
    const s = String(portName || '');
    let score = 0;
    if (/(?:^|[\s_:\-\/])(vrm|reg|buck|pmic|ldo|src|source|input|in|bga|ball|pcb|board|brd|bot|pwr_?in)(?:[\s_:\-\/\d]|$)/i.test(s)) score += 2;
    if (/(?:^|[\s_:\-\/])(dut|die|ic|soc|cpu|gpu|chip|bump|sink|load|output|out|core|mem|dram|top)(?:[\s_:\-\/\d]|$)/i.test(s)) score -= 2;
    return score;
  }

  // 포트명 토큰에서 공통 파워 레일명 추론
  function inferRailName(clusterPorts, portNames, fallbackIndex) {
    const ROLE_STOP = /^(port|pin|p\d+|die\d*|bga\d*|bump\d*|ball\d*|vrm\d*|dut\d*|pcb|pkg|board|brd|sink\d*|load\d*|src\d*|source|reg\d*|pmic\d*|buck\d*|ldo\d*|in|out|input|output|top|bot|pad\d*|net|rail|pwr|power|t|ch\d*|\d+)$/i;

    // 역할 접두/접미어를 제거한 정규화 레일명 추출 (예: "DIE1_VDD_CORE" -> "VDD_CORE", "BGA-6 VDD25" -> "VDD25")
    const stripRoleName = (nm) => {
      const words = String(nm || '').trim().split(/[\s,;:=\/\\]+/).filter(Boolean);
      const cleanedWords = [];
      for (const w of words) {
        if (ROLE_STOP.test(w)) continue;
        // 하이픈으로 연결된 역할 접두어(예: DIE-1, BGA-6) 제거
        if (/^(die|bga|bump|ball|vrm|dut|port|pin|sink|load|src|reg|pmic|ch)-?\d+$/i.test(w)) continue;
        const parts = w.split('_').filter(Boolean);
        while (parts.length > 1 && ROLE_STOP.test(parts[0])) parts.shift();
        while (parts.length > 1 && ROLE_STOP.test(parts[parts.length - 1])) parts.pop();
        const joined = parts.join('_');
        if (joined && !ROLE_STOP.test(joined)) cleanedWords.push(joined);
      }
      return cleanedWords.join('_');
    };

    const stripped = clusterPorts.map(p => stripRoleName(portNames[p])).filter(Boolean);
    if (stripped.length === clusterPorts.length && stripped.length > 0) {
      const firstU = stripped[0].toUpperCase();
      if (stripped.every(s => s.toUpperCase() === firstU)) {
        return stripped[0];
      }
    }

    const tokenize = (nm) => {
      const raw = String(nm || '').split(/[\s,;:=\-\/\\]+/).filter(Boolean);
      const out = [];
      const st = stripRoleName(nm);
      if (st) out.push(st);
      for (const piece of raw) {
        out.push(piece);
        if (piece.includes('_')) {
          for (const sub of piece.split('_').filter(Boolean)) out.push(sub);
        }
      }
      return out.filter(tok => !ROLE_STOP.test(tok) && tok.length >= 2);
    };

    const lists = clusterPorts.map(p => tokenize(portNames[p]));
    if (lists.length >= 2) {
      const firstUpper = lists[0].map(t => t.toUpperCase());
      const common = [];
      for (let i = 0; i < lists[0].length; i++) {
        const u = firstUpper[i];
        const inAll = lists.every(lst => lst.some(t => t.toUpperCase() === u));
        if (inAll && !common.some(c => c.toUpperCase() === u)) common.push(lists[0][i]);
      }
      if (common.length > 0) {
        common.sort((a, b) => {
          const ap = /(vdd|vcc|vss|vpp|vtt|vin|vout|avdd|dvdd)/i.test(a) ? 1 : 0;
          const bp = /(vdd|vcc|vss|vpp|vtt|vin|vout|avdd|dvdd)/i.test(b) ? 1 : 0;
          if (ap !== bp) return bp - ap;
          return b.length - a.length;
        });
        return common[0];
      }
    }
    if (stripped.length > 0) return stripped[0];
    if (lists.length >= 1 && lists[0].length > 0) return lists[0][0];
    return `Power_${fallbackIndex + 1}`;
  }

  // 신호선 이름 힌트 판별 (PowerSI 패키지 파일 등에 DATA/CLK 포트가 섞여 있을 때 참고 표시)
  function isSignalRailHint(name) {
    const s = String(name || '');
    if (/(vdd|vcc|vss|vpp|vtt|vin|vout|pwr|power|rail|avdd|dvdd)/i.test(s)) return false;
    return /(?:^|[\s_\-])(data\d*|dq\d*|dqs\d*|clk\d*|tx\d*|rx\d*|addr\d*|cmd\d*|sig\d*|io\d*)(?:[\s_\-]|$)/i.test(s);
  }

  // 다포트 Touchstone에서 개별 파워 레일 자동 인식 (저주파 Z/Y/S 통합 결합도 + 포트명 추론)
  function detectPowerRails(parsed, opts = {}) {
    const n = parsed ? parsed.ports : 0;
    const portNames = (parsed && parsed.portNames) ? parsed.portNames.slice() : Array.from({ length: n }, (_, i) => `Port ${i + 1}`);
    const coupling = Array.from({ length: n }, (_, i) => {
      const row = new Array(n).fill(0);
      row[i] = 1;
      return row;
    });
    if (!parsed || n === 0 || !parsed.points || parsed.points.length === 0) {
      return { rails: [], couplingMatrix: coupling, portNames, detectedAtFreq: null };
    }

    // 최저 주파수 최대 3개 샘플에서 Z/Y/S 통합 결합도 산출
    const validPts = parsed.points.filter(pt => pt.zOk);
    const samplePts = (validPts.length > 0 ? validPts : parsed.points).slice(0, 3);
    const detectedAtFreq = samplePts[0] ? samplePts[0].f : null;

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const vals = [];
        for (const pt of samplePts) {
          let best = 0;
          let hasStrongThru = false;
          if (pt.Sr && pt.Si) {
            const sij = Math.hypot(pt.Sr[i * n + j], pt.Si[i * n + j]);
            const sji = Math.hypot(pt.Sr[j * n + i], pt.Si[j * n + i]);
            best = Math.max(best, Math.min(1, Math.max(sij, sji)));
            // 포트 i 또는 j가 이미 다른 포트와 강한 직렬 통과(|S| >= 0.5)를 이루면
            // 개방/단락 변환에 의한 선로 간 결합 증폭을 막기 위해 S 통과도만 사용
            let maxSi = 0, maxSj = 0;
            for (let k = 0; k < n; k++) {
              if (k !== i) maxSi = Math.max(maxSi, Math.hypot(pt.Sr[i * n + k], pt.Si[i * n + k]));
              if (k !== j) maxSj = Math.max(maxSj, Math.hypot(pt.Sr[j * n + k], pt.Si[j * n + k]));
            }
            if (maxSi >= 0.5 || maxSj >= 0.5) hasStrongThru = true;
          }
          if (!hasStrongThru && pt.zOk && pt.Zr && pt.Zi) {
            const yConv = z2yMultiPort(pt.Zr, pt.Zi, n);
            if (yConv.ok) {
              const yii = Math.hypot(yConv.Yr[i * n + i], yConv.Yi[i * n + i]);
              const yjj = Math.hypot(yConv.Yr[j * n + j], yConv.Yi[j * n + j]);
              const yij = Math.hypot(yConv.Yr[i * n + j], yConv.Yi[i * n + j]);
              const yji = Math.hypot(yConv.Yr[j * n + i], yConv.Yi[j * n + i]);
              const denomY = Math.sqrt(yii * yjj);
              if (denomY > 1e-18 && isFinite(denomY)) {
                const rhoY = Math.max(yij, yji) / denomY;
                if (isFinite(rhoY)) best = Math.max(best, Math.min(1, rhoY));
              }
            }
            // 저임피던스 PDN 영역(|Zii|, |Zjj| < 0.5*Z0)에서만 Z-결합도를 보조 반영
            const zii = Math.hypot(pt.Zr[i * n + i], pt.Zi[i * n + i]);
            const zjj = Math.hypot(pt.Zr[j * n + j], pt.Zi[j * n + j]);
            const z0i = parsed.z0 ? parsed.z0[i] : 50;
            const z0j = parsed.z0 ? parsed.z0[j] : 50;
            if (zii < 0.5 * z0i && zjj < 0.5 * z0j) {
              const zij = Math.hypot(pt.Zr[i * n + j], pt.Zi[i * n + j]);
              const zji = Math.hypot(pt.Zr[j * n + i], pt.Zi[j * n + i]);
              const denomZ = Math.sqrt(zii * zjj);
              if (denomZ > 1e-18 && isFinite(denomZ)) {
                const rhoZ = Math.max(zij, zji) / denomZ;
                if (isFinite(rhoZ)) best = Math.max(best, Math.min(1, rhoZ));
              }
            }
          }
          vals.push(best);
        }
        vals.sort((a, b) => a - b);
        const med = vals.length > 0 ? vals[Math.floor(vals.length / 2)] : 0;
        coupling[i][j] = med;
        coupling[j][i] = med;
      }
    }

    // Union-Find 클러스터링
    const threshold = opts.threshold !== undefined ? opts.threshold : 0.35;
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
    const unite = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); };

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (coupling[i][j] >= threshold) unite(i, j);
      }
    }

    const groupMap = new Map();
    for (let i = 0; i < n; i++) {
      const root = find(i);
      if (!groupMap.has(root)) groupMap.set(root, []);
      groupMap.get(root).push(i);
    }

    const usedNames = new Map();
    const rails = [];
    let idx = 0;
    for (const clusterPorts of groupMap.values()) {
      let baseName = inferRailName(clusterPorts, portNames, idx);
      const key = baseName.toUpperCase();
      const count = (usedNames.get(key) || 0) + 1;
      usedNames.set(key, count);
      const name = count > 1 ? `${baseName}_${count}` : baseName;

      let mode = '1port';
      let vrmPort = null;
      let dutPort = clusterPorts[0];
      let extraPorts = [];
      let internalCoupling = 1;

      if (clusterPorts.length === 2) {
        mode = '2port';
        const pA = clusterPorts[0], pB = clusterPorts[1];
        const sA = scorePortRole(portNames[pA]);
        const sB = scorePortRole(portNames[pB]);
        if (sB > sA) { vrmPort = pB; dutPort = pA; }
        else { vrmPort = pA; dutPort = pB; }
        internalCoupling = coupling[pA][pB];
      } else if (clusterPorts.length >= 3) {
        mode = '2port';
        const ranked = clusterPorts.slice().sort((a, b) => {
          const diff = scorePortRole(portNames[b]) - scorePortRole(portNames[a]);
          return diff !== 0 ? diff : (a - b);
        });
        vrmPort = ranked[0];
        dutPort = ranked[1];
        extraPorts = ranked.slice(2);
        internalCoupling = coupling[vrmPort][dutPort];
      }

      rails.push({
        id: `rail_${idx + 1}`,
        name,
        mode,
        vrmPort,
        dutPort,
        clusterPorts: clusterPorts.slice(),
        extraPorts,
        termination: 'open',
        portExtractMode: mode === '2port' ? 'two_port' : 'z11',
        enabled: true,
        isSignalHint: isSignalRailHint(name),
        internalCoupling,
      });
      idx++;
    }

    return { rails, couplingMatrix: coupling, portNames, detectedAtFreq };
  }

  // 다포트 행렬에서 개별 파워 레일(1포트 또는 2포트) 임피던스 곡선 추출
  function extractRailCurve(parsed, railConfig) {
    if (!parsed || !parsed.points || !railConfig) {
      return {
        points: [], hasComplex: false, isTwoPort: false, twoPortJoint: false,
        portExtractMode: 'z22', termination: 'open', rTotalEst: null,
        maxCrossCoupling: null, shortFallbackCount: 0,
      };
    }
    const n = parsed.ports;
    const is2P = railConfig.mode === '2port' &&
      railConfig.vrmPort !== null && railConfig.vrmPort !== undefined &&
      railConfig.dutPort !== null && railConfig.dutPort !== undefined &&
      railConfig.vrmPort !== railConfig.dutPort &&
      railConfig.vrmPort >= 0 && railConfig.vrmPort < n &&
      railConfig.dutPort >= 0 && railConfig.dutPort < n;

    const K = is2P ? [railConfig.vrmPort, railConfig.dutPort] : [Math.max(0, Math.min(n - 1, railConfig.dutPort || 0))];
    const kLen = K.length;
    const D = [];
    for (let i = 0; i < n; i++) if (!K.includes(i)) D.push(i);
    const dLen = D.length;
    const term = railConfig.termination || 'open';
    const portExtractMode = is2P ? String(railConfig.portExtractMode || 'two_port').toLowerCase() : 'z11';

    const kZ0 = new Float64Array(kLen);
    for (let a = 0; a < kLen; a++) kZ0[a] = parsed.z0 ? parsed.z0[K[a]] : 50;

    // 1개 주파수 점에서 K x K 부분 Z 행렬 및 선택 S21 추출
    function extractSubZ(pt) {
      let sSubR = null, sSubI = null;
      if (term === 'matched' && pt.Sr && pt.Si) {
        sSubR = new Float64Array(kLen * kLen);
        sSubI = new Float64Array(kLen * kLen);
        for (let a = 0; a < kLen; a++) {
          for (let b = 0; b < kLen; b++) {
            sSubR[a * kLen + b] = pt.Sr[K[a] * n + K[b]];
            sSubI[a * kLen + b] = pt.Si[K[a] * n + K[b]];
          }
        }
        const conv = s2zMultiPort(sSubR, sSubI, kZ0, kLen);
        return { Zr: conv.Zr, Zi: conv.Zi, Sr: sSubR, Si: sSubI, ok: conv.ok, fellBack: false };
      }
      if (!pt.zOk || !pt.Zr || !pt.Zi) {
        return { Zr: null, Zi: null, Sr: null, Si: null, ok: false, fellBack: false };
      }

      const zKKr = new Float64Array(kLen * kLen);
      const zKKi = new Float64Array(kLen * kLen);
      for (let a = 0; a < kLen; a++) {
        for (let b = 0; b < kLen; b++) {
          zKKr[a * kLen + b] = pt.Zr[K[a] * n + K[b]];
          zKKi[a * kLen + b] = pt.Zi[K[a] * n + K[b]];
        }
      }

      if (term === 'short' && dLen > 0) {
        const zDDr = new Float64Array(dLen * dLen);
        const zDDi = new Float64Array(dLen * dLen);
        for (let a = 0; a < dLen; a++) {
          for (let b = 0; b < dLen; b++) {
            zDDr[a * dLen + b] = pt.Zr[D[a] * n + D[b]];
            zDDi[a * dLen + b] = pt.Zi[D[a] * n + D[b]];
          }
        }
        const invDD = invertComplexMatrix(zDDr, zDDi, dLen);
        if (!invDD.ok) {
          return { Zr: zKKr, Zi: zKKi, Sr: null, Si: null, ok: true, fellBack: true };
        }
        // Schur 보수: Z_red = Z_KK - Z_KD * Z_DD^-1 * Z_DK
        const tR = new Float64Array(kLen * dLen);
        const tI = new Float64Array(kLen * dLen);
        for (let a = 0; a < kLen; a++) {
          for (let c = 0; c < dLen; c++) {
            let sr = 0, si = 0;
            for (let m = 0; m < dLen; m++) {
              const pR = pt.Zr[K[a] * n + D[m]], pI = pt.Zi[K[a] * n + D[m]];
              const qR = invDD.re[m * dLen + c], qI = invDD.im[m * dLen + c];
              sr += pR * qR - pI * qI;
              si += pR * qI + pI * qR;
            }
            tR[a * dLen + c] = sr;
            tI[a * dLen + c] = si;
          }
        }
        for (let a = 0; a < kLen; a++) {
          for (let b = 0; b < kLen; b++) {
            let sr = 0, si = 0;
            for (let c = 0; c < dLen; c++) {
              const pR = tR[a * dLen + c], pI = tI[a * dLen + c];
              const qR = pt.Zr[D[c] * n + K[b]], qI = pt.Zi[D[c] * n + K[b]];
              sr += pR * qR - pI * qI;
              si += pR * qI + pI * qR;
            }
            zKKr[a * kLen + b] -= sr;
            zKKi[a * kLen + b] -= si;
          }
        }
      }
      return { Zr: zKKr, Zi: zKKi, Sr: null, Si: null, ok: true, fellBack: false };
    }

    const outPoints = [];
    let shortFallbackCount = 0;
    let maxCross = null;

    for (const pt of parsed.points) {
      const sub = extractSubZ(pt);
      if (!sub.ok) continue;
      if (sub.fellBack) shortFallbackCount++;

      // 타 포트와의 최대 상호 결합 진단 (S-파라미터 기준 |Sij|, 수동 회로에서 0~100% 범위)
      if (dLen > 0) {
        let srUse = pt.Sr, siUse = pt.Si;
        if ((!srUse || !siUse) && pt.zOk && pt.Zr && pt.Zi) {
          const sConv = z2sMultiPort(pt.Zr, pt.Zi, parsed.z0, n);
          if (sConv.ok) { srUse = sConv.Sr; siUse = sConv.Si; }
        }
        if (srUse && siUse) {
          for (let a = 0; a < kLen; a++) {
            const ki = K[a];
            for (let b = 0; b < dLen; b++) {
              const dj = D[b];
              const s1 = Math.hypot(srUse[ki * n + dj], siUse[ki * n + dj]);
              const s2 = Math.hypot(srUse[dj * n + ki], siUse[dj * n + ki]);
              const ratio = Math.max(s1, s2);
              if (isFinite(ratio) && (!maxCross || ratio > maxCross.ratio)) {
                maxCross = {
                  ratio,
                  db: 20 * Math.log10(Math.max(1e-12, ratio)),
                  freq: pt.f,
                  fromPort: ki,
                  toPort: dj,
                };
              }
            }
          }
        }
      }

      if (kLen === 1) {
        const z11 = { re: sub.Zr[0], im: sub.Zi[0] };
        const mag = zMag(z11);
        if (isFinite(mag) && mag > 0) {
          outPoints.push({ f: pt.f, z11, z22: z11, re: z11.re, im: z11.im, mag, hasComplex: true });
        }
      } else {
        const z11 = { re: sub.Zr[0], im: sub.Zi[0] };
        const z12 = { re: sub.Zr[1], im: sub.Zi[1] };
        const z21 = { re: sub.Zr[2], im: sub.Zi[2] };
        const z22 = { re: sub.Zr[3], im: sub.Zi[3] };
        let sel = z22;
        if (portExtractMode === 'z11') {
          sel = z11;
        } else if (portExtractMode === 'z21') {
          sel = z21;
        } else if (portExtractMode === 'series_y21') {
          const detZ = cSub(cMul(z11, z22), cMul(z12, z21));
          sel = cDiv(detZ, z21);
        } else if (portExtractMode === 'shunt_s21') {
          const z0Avg = 0.5 * (kZ0[0] + kZ0[1]);
          let s21;
          if (sub.Sr && sub.Si) {
            s21 = { re: sub.Sr[2], im: sub.Si[2] };
          } else {
            s21 = z2sMatrix({ z11, z12, z21, z22 }, z0Avg).s21;
          }
          sel = cScale(cDiv(s21, cSub({ re: 1, im: 0 }, s21)), z0Avg / 2);
        } else {
          sel = z22;
        }
        const mag = zMag(sel);
        if (isFinite(mag) && mag > 0) {
          outPoints.push({ f: pt.f, z11, z12, z21, z22, re: sel.re, im: sel.im, mag, hasComplex: true });
        }
      }
    }

    // 2포트 저주파 직렬 DC 저항 추정치: Re(Z11 + Z22 - 2*Z21)
    let rTotalEst = null;
    if (is2P) {
      const estCandidates = [];
      if (parsed.dcPoint && parsed.dcPoint.zOk) {
        const dcSub = extractSubZ(parsed.dcPoint);
        if (dcSub.ok) {
          const r = dcSub.Zr[0] + dcSub.Zr[3] - 2 * dcSub.Zr[2];
          if (isFinite(r) && r > 1e-7 && r < 100) estCandidates.push(r);
        }
      }
      if (estCandidates.length === 0) {
        for (let i = 0; i < Math.min(3, outPoints.length); i++) {
          const p = outPoints[i];
          const r = p.z11.re + p.z22.re - 2 * p.z21.re;
          if (isFinite(r) && r > 1e-7 && r < 100) estCandidates.push(r);
        }
      }
      if (estCandidates.length > 0) {
        estCandidates.sort((a, b) => a - b);
        rTotalEst = estCandidates[Math.floor(estCandidates.length / 2)];
      }
    }

    return {
      points: outPoints,
      hasComplex: outPoints.length > 0,
      isTwoPort: is2P,
      twoPortJoint: is2P && portExtractMode === 'two_port',
      portExtractMode,
      termination: term,
      rTotalEst,
      maxCrossCoupling: maxCross,
      shortFallbackCount,
    };
  }

  // 멀티-파워 SPICE 넷리스트 생성 (single: 개별 / bundle: 합본 / bundle_wrapper: 합본 + 최상위 통합 래퍼)
  function netlistMultiRail(modelName, entries, opts = {}) {
    const isB = modelName === 'B' || modelName === 'b';
    const exportMode = opts.exportMode || 'single';
    const wrapperName = sanitizeSpiceName(opts.wrapperName || 'PDN_ALL_RAILS', 'PDN_ALL_RAILS');
    const prefix = isB ? 'PDN_PI_LADDER_' : 'PDN_RLC_';
    const valid = (entries || []).filter(e => e && e.params);
    if (valid.length === 0) return '* 피팅 완료된 파워 레일이 없습니다.';

    const usedNames = new Map();
    const resolved = valid.map((e, i) => {
      const base = sanitizeSpiceName(e.name || `RAIL_${i + 1}`, `RAIL_${i + 1}`).toUpperCase();
      const cnt = (usedNames.get(base) || 0) + 1;
      usedNames.set(base, cnt);
      const railId = cnt > 1 ? `${base}_${cnt}` : base;
      const subcktName = `${prefix}${railId}`;
      const meta = Object.assign({}, e.meta || {}, { subcktName, railLabel: e.name || railId });
      const text = isB ? netlistB(e.params, meta) : netlistA(e.params, meta);
      return { railId, subcktName, text, entry: e };
    });

    if (exportMode === 'single') {
      return resolved[0].text;
    }

    const header = [
      '* ========================================================',
      `* Multi-Power PDN Equivalent Netlist Bundle (Model ${isB ? 'B: Pi-Ladder' : 'A: 3-Branch Parallel'})`,
      `* Source: ${String(opts.sourceFile || 'Touchstone').replace(/[^\x20-\x7E]/g, '_')}`,
      `* Included Rails (${resolved.length}): ${resolved.map(r => r.railId).join(', ')}`,
      '* ========================================================',
    ].join('\n');

    const body = resolved.map(r => r.text).join('\n\n');
    if (exportMode !== 'bundle_wrapper') {
      return `${header}\n\n${body}`;
    }

    const pins = [];
    const instLines = [];
    for (const r of resolved) {
      const pVrm = `${r.railId}_VRM`;
      const pDut = `${r.railId}_DUT`;
      pins.push(pVrm, pDut);
      instLines.push(`X_${r.railId}  ${pVrm}  ${pDut}  GND  ${r.subcktName}`);
    }
    const wrapper = [
      '* ========================================================',
      `* Top-Level Multi-Power Wrapper Subcircuit (${resolved.length} Rails)`,
      '* ========================================================',
      `.subckt ${wrapperName} ${pins.join(' ')} GND`,
      ...instLines,
      `.ends ${wrapperName}`,
    ].join('\n');

    return `${header}\n\n${wrapper}\n\n${body}`;
  }

  const PDNCore = {
    PARAM_ORDER_A,
    PARAM_ORDER_B,
    cInv,
    cAdd,
    cSub,
    cMul,
    cDiv,
    cScale,
    wrapAngle,
    zMag,
    zModelA,
    zModelB,
    zMatrixModelA,
    zMatrixModelB,
    z2sMatrix,
    s2zMatrix,
    invertComplexMatrix,
    mulComplexMatrix,
    s2zMultiPort,
    z2sMultiPort,
    y2zMultiPort,
    z2yMultiPort,
    nelderMead,
    parseSmartValue,
    parseSmartValueDetailed,
    parseTouchstone,
    parseTouchstoneMultiPort,
    extractPortNamesFromComments,
    detectPowerRails,
    extractRailCurve,
    parseCsvImpedance,
    resampleCurveLog,
    defaultInitA,
    defaultInitB,
    getDefaultBounds,
    estimateInitFromCurve,
    fitMarkers,
    fitCurveLM,
    analyzeIdentifiability,
    simulateTransientA,
    simulateTransientB,
    sanitizeSpiceName,
    netlistA,
    netlistB,
    netlistMultiRail,
    formatFreq,
    formatOhm,
    calcSrfHz,
    normalizeDecapBranchOrder,
    interpolateCurveMag,
    extractCurveCheckpoints,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PDNCore;
  } else {
    root.PDNCore = PDNCore;
  }
})(typeof window !== 'undefined' ? window : globalThis);
