/* ADS Study Lab — 계산 엔진
 * 2D 정전계 필드솔버(FDM/SOR), ABCD/S-파라미터, FFT 기반 시간영역 응답, PDN, EMI 추정.
 * 브라우저(전역 ENG)와 Node(module.exports) 양쪽에서 동작한다. */
(function (root) {
  'use strict';
  const C0 = 299792458;
  const MU0 = 4e-7 * Math.PI;
  const EPS0 = 1 / (MU0 * C0 * C0);
  const RS_CU = 2.61e-7; // 구리 표면저항 계수 [Ω/sq/√Hz]
  const RHO_CU = 1.72e-8;

  /* ---------- 복소수 [re, im] ---------- */
  const cx = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1]],
    mul: (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]],
    div: (a, b) => {
      const d = b[0] * b[0] + b[1] * b[1];
      return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
    },
    sc: (a, k) => [a[0] * k, a[1] * k],
    abs: (a) => Math.hypot(a[0], a[1]),
    arg: (a) => Math.atan2(a[1], a[0]),
    inv: (a) => { const d = a[0] * a[0] + a[1] * a[1]; return [a[0] / d, -a[1] / d]; },
    cosh: (a) => [Math.cosh(a[0]) * Math.cos(a[1]), Math.sinh(a[0]) * Math.sin(a[1])],
    sinh: (a) => [Math.sinh(a[0]) * Math.cos(a[1]), Math.cosh(a[0]) * Math.sin(a[1])],
  };
  const dB = (m) => 20 * Math.log10(Math.max(m, 1e-12));

  /* ---------- FFT (radix-2, in-place) ---------- */
  function fft(re, im, inverse) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (inverse ? 2 : -2) * Math.PI / len;
      const wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2;
          const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  /* 주기 정상상태 응답: 주기 신호 x(길이 N=2^k, 간격 dt)를 전달함수 H(f)에 통과 */
  function periodicResponse(x, dt, Hs) {
    const n = x.length;
    const re = Float64Array.from(x), im = new Float64Array(n);
    fft(re, im, false);
    const outs = Hs.map(() => [new Float64Array(n), new Float64Array(n)]);
    for (let k = 0; k <= n / 2; k++) {
      const f = Math.max(k / (n * dt), 1);
      for (let m = 0; m < Hs.length; m++) {
        const h = Hs[m](f);
        const yr = re[k] * h[0] - im[k] * h[1], yi = re[k] * h[1] + im[k] * h[0];
        outs[m][0][k] = yr; outs[m][1][k] = yi;
        if (k > 0 && k < n / 2) { outs[m][0][n - k] = yr; outs[m][1][n - k] = -yi; }
      }
    }
    return outs.map((o) => { fft(o[0], o[1], true); return o[0]; });
  }

  /* 선형 램프 에지를 가진 비트열 파형 */
  function bitWave(bits, spb, trSamples, lo, hi) {
    const n = bits.length * spb, x = new Float64Array(n);
    const tr = Math.max(1, Math.round(trSamples));
    for (let b = 0; b < bits.length; b++) {
      const prev = bits[(b - 1 + bits.length) % bits.length], cur = bits[b];
      for (let s = 0; s < spb; s++) {
        let v = cur;
        if (prev !== cur && s < tr) v = prev + (cur - prev) * (s / tr);
        x[b * spb + s] = lo + (hi - lo) * v;
      }
    }
    return x;
  }
  function prbs7(len) {
    let s = 0x7f; const out = [];
    for (let i = 0; i < len; i++) {
      const nb = ((s >> 6) ^ (s >> 5)) & 1;
      s = ((s << 1) | nb) & 0x7f;
      out.push(nb);
    }
    return out;
  }
  const nextPow2 = (v) => { let n = 1; while (n < v) n <<= 1; return n; };

  /* ---------- 지터 통계 ---------- */
  /* 여오차함수 erfc(x). 체비셰프 근사(상대 오차 약 1.2e-7, 꼬리에서도 유지) */
  function erfc(x) {
    const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
    const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
    return x >= 0 ? r : 2 - r;
  }
  /* 가우시안 꼬리 확률 Q(z) = 0.5·erfc(z/√2) 와 그 역함수(BER → Q). 1e-12 → 7.034, 1e-16 → 8.222 */
  const qfunc = (z) => 0.5 * erfc(z / Math.SQRT2);
  function qinv(ber) {
    if (!(ber > 0)) return Infinity; if (ber >= 0.5) return 0;
    let lo = 0, hi = 40;
    for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (qfunc(m) > ber) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }

  /* ---------- ABCD 2포트 ---------- */
  const abcdMul = (m, n) => [
    cx.add(cx.mul(m[0], n[0]), cx.mul(m[1], n[2])),
    cx.add(cx.mul(m[0], n[1]), cx.mul(m[1], n[3])),
    cx.add(cx.mul(m[2], n[0]), cx.mul(m[3], n[2])),
    cx.add(cx.mul(m[2], n[1]), cx.mul(m[3], n[3])),
  ];
  const ONE = [1, 0], ZERO = [0, 0];
  const abcdSeries = (z) => [ONE, z, ZERO, ONE];
  const abcdShunt = (y) => [ONE, ZERO, y, ONE];

  /* 전송선로 전파상수 γ·l. p: {z0, len[m], eeff, tand, w[m](도체손실용), t[m]} */
  function tlGammaL(p, f) {
    const beta = 2 * Math.PI * f * Math.sqrt(p.eeff) / C0;
    let alpha = 0;
    if (p.w > 0) {
      const rdc = RHO_CU / (p.w * (p.t || 35e-6));
      const rac = RS_CU * Math.sqrt(f) / p.w;
      alpha += Math.hypot(rdc, rac) / (2 * p.z0);
    }
    if (p.tand > 0) alpha += Math.PI * f * Math.sqrt(p.eeff) * p.tand / C0;
    return [alpha * p.len, beta * p.len];
  }
  function abcdTL(p, f) {
    const gl = tlGammaL(p, f), ch = cx.cosh(gl), sh = cx.sinh(gl);
    return [ch, cx.sc(sh, p.z0), cx.sc(sh, 1 / p.z0), ch];
  }
  /* 개방 스터브의 병렬 어드미턴스 Y = tanh(γl)/Z0 */
  function stubY(p, f) {
    const gl = tlGammaL(p, f);
    return cx.sc(cx.div(cx.sinh(gl), cx.cosh(gl)), 1 / p.z0);
  }
  function abcdToS(m, zr) {
    const A = m[0], B = cx.sc(m[1], 1 / zr), C = cx.sc(m[2], zr), D = m[3];
    const den = cx.add(cx.add(A, B), cx.add(C, D));
    const det = cx.sub(cx.mul(m[0], m[3]), cx.mul(m[1], m[2]));
    return {
      s11: cx.div(cx.sub(cx.add(A, B), cx.add(C, D)), den),
      s21: cx.div([2, 0], den),
      s12: cx.div(cx.sc(det, 2), den),
      s22: cx.div(cx.sub(cx.add(cx.sub(B, A), D), C), den),
    };
  }

  /* 채널 소자 목록 → ABCD.  el.type: tl | serR | serL | serC | shR | shL | shC | stub */
  function elementABCD(el, f) {
    const w = 2 * Math.PI * f;
    switch (el.type) {
      case 'tl': return abcdTL(el, f);
      case 'serR': return abcdSeries([el.val, 0]);
      case 'serL': return abcdSeries([0, w * el.val]);
      case 'serC': return abcdSeries([el.esr || 0, -1 / (w * el.val)]);
      case 'shR': return abcdShunt([1 / el.val, 0]);
      case 'shL': return abcdShunt([0, -1 / (w * el.val)]);
      case 'shC': return abcdShunt([0, w * el.val]);
      case 'stub': return abcdShunt(stubY(el, f));
      case 'snp': return snpABCD(el.d, f);
      default: return [ONE, ZERO, ZERO, ONE];
    }
  }
  function chainABCD(els, f) {
    let m = [ONE, ZERO, ZERO, ONE];
    for (const el of els) m = abcdMul(m, elementABCD(el, f));
    return m;
  }
  const chainS = (els, f, zr) => abcdToS(chainABCD(els, f), zr || 50);

  /* ---------- Touchstone(.s2p) 2포트 S-파라미터 파일 ----------
   * parseTouchstone: 글 → { name, z0, fmt, unit, f[Hz], d[8] }  (d = S11·S21·S12·S22 의 실수·허수 배열)
   * snpPrep: 보간용 크기·펼친 위상 표.  snpABCD: 주파수 f 에서의 ABCD(파일 범위 밖은 외삽). */
  function parseTouchstone(text, name) {
    const ext = /\.s(\d+)p$/i.exec(name || '');
    if (ext && +ext[1] !== 2) throw new Error(`${ext[1]}포트 파일(.s${ext[1]}p)입니다. 이 실습은 2포트(.s2p)만 읽습니다.`);
    const UNIT = { HZ: 1, KHZ: 1e3, MHZ: 1e6, GHZ: 1e9 };
    let unit = 1e9, unitName = 'GHz', fmt = 'MA', z0 = 50, order = '21_12', opt = false, refNeed = 0, stop = false;
    const rows = []; let buf = [];
    for (let line of String(text).split(/\r?\n|\r/)) {
      if (stop) break;
      const c = line.indexOf('!'); if (c >= 0) line = line.slice(0, c);
      line = line.trim(); if (!line) continue;
      if (line[0] === '#') {
        if (opt) continue; opt = true;
        const tk = line.slice(1).trim().toUpperCase().split(/\s+/);
        for (let i = 0; i < tk.length; i++) {
          const t = tk[i];
          if (UNIT[t]) { unit = UNIT[t]; unitName = t === 'HZ' ? 'Hz' : t[0] + 'Hz'; }
          else if (t === 'DB' || t === 'MA' || t === 'RI') fmt = t;
          else if (t === 'R') { z0 = parseFloat(tk[++i]); }
          else if (t === 'Y' || t === 'Z' || t === 'H' || t === 'G') throw new Error(`${t}-파라미터 파일입니다. S-파라미터 파일(# 줄에 S)만 읽습니다.`);
        }
        continue;
      }
      if (line[0] === '[') {
        const kw = /^\[([^\]]*)\]\s*(.*)$/.exec(line) || [], key = (kw[1] || '').trim().toLowerCase(), val = (kw[2] || '').trim();
        if (key === 'number of ports' && parseInt(val, 10) !== 2) throw new Error(`${val}포트 파일입니다. 이 실습은 2포트(.s2p)만 읽습니다.`);
        else if (key === 'two-port data order') order = val.replace(/\s/g, '') === '12_21' ? '12_21' : '21_12';
        else if (key === 'matrix format' && val && val.toLowerCase() !== 'full') throw new Error('[Matrix Format] Full 형식만 읽습니다.');
        else if (key === 'reference') { const v = val.split(/[\s,]+/).filter(Boolean).map(parseFloat); if (v.length) z0 = v[0]; if (v.length > 1 && v[1] !== v[0]) throw new Error('두 포트의 기준 임피던스가 다른 파일은 읽지 못합니다.'); refNeed = Math.max(0, 2 - v.length); }
        else if (key === 'noise data' || key === 'end') stop = true;
        continue;
      }
      const a = line.split(/[\s,]+/).filter(Boolean).map((t) => { const v = Number(t); if (!isFinite(v)) throw new Error(`숫자가 아닌 값이 있습니다: “${t.slice(0, 20)}”`); return v; });
      if (refNeed > 0) { const r = a.splice(0, refNeed); if (r.length && refNeed === 2) z0 = r[0]; if (r.length === 2 && r[1] !== r[0]) throw new Error('두 포트의 기준 임피던스가 다른 파일은 읽지 못합니다.'); refNeed -= r.length; if (!a.length) continue; }
      // 2포트 데이터 뒤에 붙는 잡음 파라미터(한 줄에 5개, 주파수가 다시 낮아짐)는 읽지 않는다
      if (!buf.length && a.length === 5 && rows.length && a[0] <= rows[rows.length - 1][0]) break;
      // 2포트 파일은 한 주파수를 한 줄에 9개 값으로 적는다. 개수가 다르면 다른 포트 수의 파일을 잘못 묶어 읽게 되므로 받지 않는다.
      if (a.length !== 9) { buf = a; break; }
      rows.push(a);
    }
    if (buf.length) throw new Error(`한 줄의 값이 ${buf.length}개입니다. 2포트 파일은 한 줄에 9개(주파수 + S11·S21·S12·S22 두 값씩)여야 합니다.` + (buf.length === 3 ? ' 1포트(.s1p) 파일로 보입니다.' : ''));
    if (rows.length < 2) throw new Error('주파수 점이 2개 이상 있어야 합니다.');
    if (!(z0 > 0)) throw new Error('기준 임피던스(# 줄의 R 값)를 읽지 못했습니다.');
    const n = rows.length, f = new Array(n), d = [0, 1, 2, 3, 4, 5, 6, 7].map(() => new Array(n));
    const map = order === '12_21' ? [0, 2, 1, 3] : [0, 1, 2, 3]; // 파일의 k번째 쌍 → S11, S21, S12, S22 중 어디
    for (let i = 0; i < n; i++) {
      const r = rows[i]; f[i] = r[0] * unit;
      if (i && !(f[i] > f[i - 1])) throw new Error(`주파수가 커지는 순서가 아닙니다(${i + 1}번째 점).`);
      for (let k = 0; k < 4; k++) {
        const a = r[1 + 2 * k], b = r[2 + 2 * k]; let re, im;
        if (fmt === 'RI') { re = a; im = b; } else { const m = fmt === 'DB' ? Math.pow(10, a / 20) : a, ph = b * Math.PI / 180; re = m * Math.cos(ph); im = m * Math.sin(ph); }
        d[2 * map[k]][i] = re; d[2 * map[k] + 1][i] = im;
      }
    }
    if (f[0] < 0) throw new Error('음수 주파수가 있습니다.');
    return { name: name || '', z0, fmt, unit: unitName, f, d };
  }
  function snpPrep(s) {
    const n = s.f.length, f = s.f, P = [];
    const k0 = Math.min(n - 1, Math.max(1, Math.round(n * 0.03))), k1 = Math.min(n - 1, Math.max(1, Math.round(n * 0.05))), k2 = Math.min(n - 1, Math.max(2, Math.round(n * 0.2)));
    for (let p = 0; p < 4; p++) {
      const re = s.d[2 * p], im = s.d[2 * p + 1], mag = new Float64Array(n), ph = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        mag[i] = Math.hypot(re[i], im[i]);
        let a = Math.atan2(im[i], re[i]);
        if (i) { const prev = ph[i - 1]; a += 2 * Math.PI * Math.round((prev - a) / (2 * Math.PI)); }
        ph[i] = a;
      }
      // 첫 점이 DC에서 멀면 위상이 이미 몇 바퀴 돌았을 수 있다. 처음 몇 점의 기울기(지연)로 0 Hz에서 위상이 0이 되게 2π의 배수를 맞춘다.
      const slopeLo = (ph[k0] - ph[0]) / (f[k0] - f[0]);
      const shift = 2 * Math.PI * Math.round((slopeLo * f[0] - ph[0]) / (2 * Math.PI));
      if (shift) for (let i = 0; i < n; i++) ph[i] += shift;
      // 파일 끝 뒤로는 마지막 구간의 지연(위상 기울기)과, 통과 항(S21·S12)은 손실 기울기(dB/Hz)를 그대로 잇는다
      const slopeHi = (ph[n - 1] - ph[n - 1 - k1]) / (f[n - 1] - f[n - 1 - k1]);
      let dbHi = 0;
      if (p === 1 || p === 2) {
        let sx = 0, sy = 0, sxx = 0, sxy = 0, m = 0;
        for (let i = n - 1 - k2; i < n; i++) { const y = 20 * Math.log10(Math.max(mag[i], 1e-9)); sx += f[i]; sy += y; sxx += f[i] * f[i]; sxy += f[i] * y; m++; }
        const den = m * sxx - sx * sx; dbHi = den > 0 ? Math.min(0, (m * sxy - sx * sy) / den) : 0;
      }
      P.push({ mag, ph, slopeHi, dbHi });
    }
    // 대표 지연: S21 위상 기울기의 평균
    const p21 = P[1], delay = Math.max(0, -(p21.ph[n - 1] - p21.ph[0]) / (2 * Math.PI * (f[n - 1] - f[0])));
    return { f, n, z0: s.z0, P, delay, fmin: f[0], fmax: f[n - 1] };
  }
  function snpAt(d, fq) {
    const f = d.f, n = d.n, out = new Array(4);
    let lo = 0, hi = n - 1, t = 0, mode = 0;
    if (fq <= f[0]) mode = -1; else if (fq >= f[n - 1]) mode = 1;
    else { while (hi - lo > 1) { const m = (lo + hi) >> 1; if (f[m] <= fq) lo = m; else hi = m; } t = (fq - f[lo]) / (f[hi] - f[lo]); }
    for (let p = 0; p < 4; p++) {
      const q = d.P[p]; let m, a;
      if (mode < 0) { m = q.mag[0]; a = f[0] > 0 ? q.ph[0] * fq / f[0] : q.ph[0]; }
      else if (mode > 0) { const df = fq - f[n - 1]; m = q.mag[n - 1] * Math.pow(10, q.dbHi * df / 20); a = q.ph[n - 1] + q.slopeHi * df; }
      else { m = q.mag[lo] + (q.mag[hi] - q.mag[lo]) * t; a = q.ph[lo] + (q.ph[hi] - q.ph[lo]) * t; }
      out[p] = [m * Math.cos(a), m * Math.sin(a)];
    }
    return out; // [S11, S21, S12, S22]
  }
  function snpABCD(d, fq) {
    const s = snpAt(d, fq), s11 = s[0], s12 = s[2], s22 = s[3];
    let s21 = s[1]; const a21 = cx.abs(s21); if (a21 < 1e-7) s21 = a21 > 0 ? cx.sc(s21, 1e-7 / a21) : [1e-7, 0]; // 통과가 0이면 ABCD 가 발산한다
    const x = cx.mul(s12, s21), den = cx.sc(s21, 2);
    const p1 = cx.add(ONE, s11), m1 = cx.sub(ONE, s11), p2 = cx.add(ONE, s22), m2 = cx.sub(ONE, s22);
    return [
      cx.div(cx.add(cx.mul(p1, m2), x), den),
      cx.sc(cx.div(cx.sub(cx.mul(p1, p2), x), den), d.z0),
      cx.sc(cx.div(cx.sub(cx.mul(m1, m2), x), den), 1 / d.z0),
      cx.div(cx.add(cx.mul(m1, p2), x), den),
    ];
  }
  /* 2포트 S-파라미터를 Touchstone 글로. sAt(f) → { s11, s21, s12, s22 } */
  function toTouchstone(sAt, fStart, fStop, fStep, zr, comment) {
    const g = (v) => { const t = v.toExponential(6); return (v < 0 ? '' : ' ') + t; };
    const out = ['! ' + (comment || 'ADS Study Lab'), '! columns: freq(Hz)  S11  S21  S12  S22  (real imag each)', `# Hz S RI R ${zr}`];
    const n = Math.round((fStop - fStart) / fStep);
    for (let i = 0; i <= n; i++) {
      const f = fStart + i * fStep, s = sAt(f);
      out.push([String(Math.round(f)), g(s.s11[0]), g(s.s11[1]), g(s.s21[0]), g(s.s21[1]), g(s.s12[0]), g(s.s12[1]), g(s.s22[0]), g(s.s22[1])].join(' '));
    }
    return out.join('\n') + '\n';
  }

  /* ---------- 대칭 결합선로 4포트 (짝/홀 모드 분해) ----------
   * 포트: 1=가해선 근단, 2=가해선 원단, 3=피해선 근단(NEXT), 4=피해선 원단(FEXT) */
  function coupledS(cp, f, zr) {
    const base = { len: cp.len, tand: cp.tand, w: cp.w, t: cp.t };
    const e = abcdToS(abcdTL(Object.assign({ z0: cp.ze, eeff: cp.ee }, base), f), zr);
    const o = abcdToS(abcdTL(Object.assign({ z0: cp.zo, eeff: cp.eo }, base), f), zr);
    const half = (a, b, sgn) => [(a[0] + sgn * b[0]) / 2, (a[1] + sgn * b[1]) / 2];
    return {
      s11: half(e.s11, o.s11, 1), s21: half(e.s21, o.s21, 1),
      s31: half(e.s11, o.s11, -1), s41: half(e.s21, o.s21, -1),
      sdd11: o.s11, sdd21: o.s21, scc11: e.s11, scc21: e.s21,
    };
  }

  /* ---------- 해석식 (비교용) ---------- */
  function microstripFormula(w, h, t, er) {
    let we = w;
    if (t > 0) we = w + (t / Math.PI) * (1 + Math.log(w / h > 1 / (2 * Math.PI) ? 2 * h / t : 4 * Math.PI * w / t));
    const u = we / h;
    let ee, z0;
    if (u <= 1) {
      ee = (er + 1) / 2 + (er - 1) / 2 * (1 / Math.sqrt(1 + 12 / u) + 0.04 * (1 - u) * (1 - u));
      z0 = 60 / Math.sqrt(ee) * Math.log(8 / u + u / 4);
    } else {
      ee = (er + 1) / 2 + (er - 1) / 2 / Math.sqrt(1 + 12 / u);
      z0 = 120 * Math.PI / (Math.sqrt(ee) * (u + 1.393 + 0.667 * Math.log(u + 1.444)));
    }
    return { z0, eeff: ee };
  }
  function striplineFormula(w, b, t, er) {
    // Cohn/Wheeler 근사(대칭 스트립라인, 두께 보정 포함)
    const x = t / b;
    let we = w;
    if (t > 0) {
      const m = 2 / (1 + 2 * x / (3 * (1 - x)));
      const dw = (x / (Math.PI * (1 - x))) * (1 - 0.5 * Math.log(Math.pow(x / (2 - x), 2) + Math.pow(0.0796 * x / (w / b + 1.1 * x), m)));
      we = w + dw * (b - t);
    }
    const a = 8 * (b - t) / (Math.PI * we);
    const z0 = 30 / Math.sqrt(er) * Math.log(1 + (a / 2) * (a + Math.sqrt(a * a + 6.27)));
    return { z0, eeff: er };
  }

  /* ---------- 2D 필드솔버 ----------
   * g: { type:'ms'|'sl', n:1|2, w, s, t, h(ms: 유전체 두께 / sl: 트레이스 아래), h2(sl: 트레이스 위),
   *      er, maskT, maskEr, guardW }  — 길이 단위는 일관되기만 하면 됨(mm 사용) */
  function buildGrid(g, opts) {
    opts = opts || {};
    const n = g.n || 1, sl = g.type === 'sl';
    let d0 = Math.min(g.w / 14, g.h / 10);
    if (n === 2) d0 = Math.min(d0, g.s / 7);
    if (sl) d0 = Math.min(d0, g.h2 / 10);
    if (g.t > 0) d0 = Math.min(d0, Math.max(g.t / 2, g.w / 110, g.h / 60));
    // 모든 치수를 짝수 셀로 스냅한다(2배 성긴 격자와 형상을 일치시켜 리처드슨 외삽에 쓰기 위함).
    const ev = (v, d) => Math.max(2, 2 * Math.round(v / (2 * d)));
    let d = d0, bestErr = Infinity;
    for (let k = 0; k <= 60; k++) {
      const dd = d0 * (0.55 + 0.55 * k / 60);
      const e = (v, wgt) => wgt * Math.abs(ev(v, dd) * dd - v) / v;
      let err = Math.max(e(g.w, 1), e(g.h, 1), n === 2 ? e(g.s, 0.7) : 0, sl ? e(g.h2, 1) : 0);
      if (g.t > 0) err += Math.min(0.03, 0.1 * Math.abs(2 * Math.round(g.t / (2 * dd)) * dd - g.t) / g.t);
      err -= 0.002 * k / 60; // 오차가 같으면 성긴(빠른) 격자 선호
      if (err < bestErr) { bestErr = err; d = dd; }
    }
    if (opts.d) d = opts.d;
    const nw = ev(g.w, d), ns = n === 2 ? ev(g.s, d) : 0;
    const nt = g.t > 0 ? 2 * Math.round(g.t / (2 * d)) : 0;
    const nh = ev(g.h, d), n2 = sl ? ev(g.h2, d) : 0;
    let ng = 0;
    if (n === 2 && g.guardW > 0) {
      ng = ev(g.guardW, d);
      if ((ns - ng) % 4) ng += 2;
      if (ns - ng < 4) ng = 0;
    }
    const nmask = !sl && g.maskT > 0 ? ev(g.maskT, d) : 0;
    const nbuf = Math.min(24, Math.max(6, ev(g.h, d), nt + nmask + 2));
    // 균일 구간 바깥은 셀 크기를 기하급수로 키워 경계를 멀리 둔다(열린 구조 근사).
    const grow = (dist) => { const o = []; let h = d, tot = 0; while (tot < dist || o.length % 2) { h *= 1.13; o.push(h); tot += h; } return o; };
    const far = (opts.far || 1) * (sl ? 4 * (g.h + g.h2 + g.t) : 40 * g.h + 2 * (n * g.w + (n === 2 ? g.s : 0)));
    const sideCells = grow(far);
    const uni = (cnt) => new Array(cnt).fill(d);
    const hx = [].concat(sideCells.slice().reverse(), uni(nbuf + n * nw + ns + nbuf), sideCells);
    const hy = sl ? uni(nh + nt + n2) : [].concat(uni(nh + nt + nbuf), grow(far));
    const acc = (hs) => { const x = new Float64Array(hs.length + 1); for (let i = 0; i < hs.length; i++) x[i + 1] = x[i] + hs[i]; return x; };
    const erRow = new Float64Array(hy.length).fill(1);
    for (let j = 0; j < hy.length; j++) {
      if (sl || j < nh) erRow[j] = g.er;
      else if (j < nh + nt + nmask) erRow[j] = g.maskEr || 3.5;
    }
    return { d, xs: acc(hx), ys: acc(hy), nx: hx.length + 1, ny: hy.length + 1, erRow,
      ix1: sideCells.length + nbuf, nw, ns, nt, nh, n2, ng, nmask, n, sl,
      omega: opts.omega, thinLost: g.t > 0 && nt === 0, guardLost: n === 2 && g.guardW > 0 && ng === 0 };
  }
  function coarsen(gr) {
    const c = Object.assign({}, gr);
    for (const k of ['nw', 'ns', 'nt', 'nh', 'n2', 'ng', 'ix1']) c[k] = gr[k] / 2;
    c.nx = (gr.nx - 1) / 2 + 1; c.ny = (gr.ny - 1) / 2 + 1; c.d = gr.d * 2;
    c.xs = gr.xs.filter((v, i) => i % 2 === 0); c.ys = gr.ys.filter((v, i) => i % 2 === 0);
    c.erRow = gr.erRow.filter((v, i) => i % 2 === 0);
    return c;
  }

  /* 라플라스 방정식 ∇·(ε∇V)=0 을 비균일 직교 격자에서 SOR로 푼다. 도체1 = 1 V, 나머지 = 0 V */
  function solveLaplace(gr, withDielectric, init) {
    const { nx, ny, nw, ns, nt, nh, ng, ix1, xs, ys } = gr;
    const V = new Float64Array(nx * ny);
    if (init) { // 2배 성긴 격자의 해를 보간해 초기값으로 사용
      const cnx = (nx - 1) / 2 + 1;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const k0 = (j >> 1) * cnx + (i >> 1), ox = i & 1, oy = j & 1;
        V[j * nx + i] = ox && oy ? (init[k0] + init[k0 + 1] + init[k0 + cnx] + init[k0 + cnx + 1]) / 4
          : ox ? (init[k0] + init[k0 + 1]) / 2 : oy ? (init[k0] + init[k0 + cnx]) / 2 : init[k0];
      }
    }
    const fixed = new Uint8Array(nx * ny); // 0 자유, 1 접지 경계, 2 도체1, 3 도체2, 4 가드
    for (let i = 0; i < nx; i++) { fixed[i] = 1; fixed[(ny - 1) * nx + i] = 1; V[i] = 0; V[(ny - 1) * nx + i] = 0; }
    for (let j = 0; j < ny; j++) { fixed[j * nx] = 1; fixed[j * nx + nx - 1] = 1; V[j * nx] = 0; V[j * nx + nx - 1] = 0; }
    const mark = (i0, i1, code, v) => {
      for (let j = nh; j <= nh + nt; j++) for (let i = i0; i <= i1; i++) { fixed[j * nx + i] = code; V[j * nx + i] = v; }
    };
    mark(ix1, ix1 + nw, 2, 1);
    if (gr.n === 2) {
      mark(ix1 + nw + ns, ix1 + 2 * nw + ns, 3, 0);
      if (ng > 0) { const xg = ix1 + nw + (ns - ng) / 2; mark(xg, xg + ng, 4, 0); }
    }
    const ie = new Float64Array(nx), iw = new Float64Array(nx), sh = new Float64Array(nx);
    for (let i = 1; i < nx - 1; i++) { ie[i] = 1 / (xs[i + 1] - xs[i]); iw[i] = 1 / (xs[i] - xs[i - 1]); sh[i] = xs[i + 1] - xs[i - 1]; }
    const cE = new Float64Array(ny), cN = new Float64Array(ny), cS = new Float64Array(ny);
    for (let j = 1; j < ny - 1; j++) {
      const eu = withDielectric ? gr.erRow[j] : 1, ed = withDielectric ? gr.erRow[j - 1] : 1;
      const hN = ys[j + 1] - ys[j], hS = ys[j] - ys[j - 1];
      cE[j] = (eu * hN + ed * hS) / 2; cN[j] = eu / (2 * hN); cS[j] = ed / (2 * hS);
    }
    const rho = (Math.cos(Math.PI / nx) + Math.cos(Math.PI / ny)) / 2;
    // 확장 격자(마이크로스트립)는 균일 격자 공식보다 큰 완화계수가 빠르다(수치 실험으로 1.95 선택).
    const omega = gr.omega || (gr.sl ? 2 / (1 + Math.sqrt(1 - rho * rho)) : 1.95);
    let iter = 0;
    for (; iter < 8000; iter++) {
      let maxd = 0;
      for (let j = 1; j < ny - 1; j++) {
        const ce = cE[j], cn = cN[j], cs = cS[j], row = j * nx;
        for (let i = 1; i < nx - 1; i++) {
          const k = row + i;
          if (fixed[k]) continue;
          const vn = (ce * (ie[i] * V[k + 1] + iw[i] * V[k - 1]) + sh[i] * (cn * V[k + nx] + cs * V[k - nx])) /
            (ce * (ie[i] + iw[i]) + sh[i] * (cn + cs));
          const dv = vn - V[k];
          V[k] += omega * dv;
          if (dv > maxd) maxd = dv; else if (-dv > maxd) maxd = -dv;
        }
      }
      if (maxd < 1e-7) { iter++; break; }
    }
    // 도체 전하: 가우스 법칙(노드를 둘러싼 듀얼 셀 밖으로 나가는 전속의 합)
    const charge = (code) => {
      let q = 0;
      for (let j = 1; j < ny - 1; j++) {
        const ce = cE[j], cn = cN[j], cs = cS[j], row = j * nx;
        for (let i = 1; i < nx - 1; i++) {
          const k = row + i;
          if (fixed[k] !== code) continue;
          q += ce * (ie[i] * (V[k] - V[k + 1]) + iw[i] * (V[k] - V[k - 1])) + sh[i] * (cn * (V[k] - V[k + nx]) + cs * (V[k] - V[k - nx]));
        }
      }
      return q * EPS0;
    };
    return { V, fixed, q1: charge(2), q2: charge(3), iter };
  }

  function solve2D(g, opts) {
    const n = g.n || 1;
    if (!(g.w > 0 && g.h > 0 && g.er >= 1) || (n === 2 && !(g.s > 0)) || (g.type === 'sl' && !(g.h2 > 0)))
      throw new Error('치수 입력을 확인하세요 (w, s, h는 0보다 커야 합니다).');
    const gr = buildGrid(g, opts);
    // 성긴 격자(2d)를 먼저 풀어 초기값으로 쓰고 리처드슨 외삽에도 사용한다.
    const gc = coarsen(gr), ac = solveLaplace(gc, true), bc = solveLaplace(gc, false);
    const a = solveLaplace(gr, true, ac.V), b = solveLaplace(gr, false, bc.V);
    const raw = { q1: a.q1, a1: b.q1, cq1: ac.q1, ca1: bc.q1 };
    if (!(opts && opts.noExtrap)) {
      // 수렴 차수 p: 두께 0(칼날 모서리) ≈ 1.0, 두께 있는 도체(직각 모서리) ≈ 1.2 — 수치 실험으로 확인
      const k = 1 / (Math.pow(2, gr.nt > 0 ? 1.2 : 1) - 1);
      a.q1 += k * (a.q1 - ac.q1); a.q2 += k * (a.q2 - ac.q2);
      b.q1 += k * (b.q1 - bc.q1); b.q2 += k * (b.q2 - bc.q2);
    }
    const out = { raw, grid: gr, V: a.V, fixed: a.fixed, iter: a.iter + b.iter, n };
    out.snap = { w: gr.nw * gr.d, s: gr.ns * gr.d, h: gr.nh * gr.d, t: gr.nt * gr.d };
    if (n === 1) {
      const C = a.q1, Cair = b.q1;
      out.C = C; out.L = MU0 * EPS0 / Cair;
      out.z0 = 1 / (C0 * Math.sqrt(C * Cair));
      out.eeff = C / Cair;
      out.tpd = Math.sqrt(out.eeff) / C0; // s/m
    } else {
      const C11 = a.q1, C12 = a.q2, A11 = b.q1, A12 = b.q2; // C12 < 0
      const det = A11 * A11 - A12 * A12;
      const L11 = MU0 * EPS0 * A11 / det, L12 = -MU0 * EPS0 * A12 / det;
      const Ce = C11 + C12, Co = C11 - C12, Ae = A11 + A12, Ao = A11 - A12;
      out.C11 = C11; out.Cm = -C12; out.L11 = L11; out.Lm = L12;
      out.ze = 1 / (C0 * Math.sqrt(Ce * Ae)); out.zo = 1 / (C0 * Math.sqrt(Co * Ao));
      out.ee = Ce / Ae; out.eo = Co / Ao;
      out.z0 = Math.sqrt(L11 / C11);
      out.eeff = L11 * C11 * C0 * C0;
      out.zdiff = 2 * out.zo; out.zcomm = out.ze / 2;
      out.kL = L12 / L11; out.kC = -C12 / C11;
      out.kb = (out.kL + out.kC) / 4;          // NEXT 포화 계수
      out.kfHalf = (out.kC - out.kL) / 2;      // FEXT = kfHalf · Td/tr
      out.tpd = Math.sqrt(L11 * C11);
    }
    return out;
  }

  /* ---------- PDN ---------- */
  /* branches: [{kind:'vrm', r, l} | {kind:'cap', c, esr, esl, qty}] → |Z| 배열 */
  function pdnZ(branches, f) {
    const w = 2 * Math.PI * f;
    let y = [0, 0];
    const each = [];
    for (const b of branches) {
      let z;
      if (b.kind === 'vrm') z = [b.r, w * b.l];
      else z = [b.esr / b.qty, (w * b.esl - 1 / (w * b.c)) / b.qty];
      each.push(cx.abs(z));
      y = cx.add(y, cx.inv(z));
    }
    return { z: cx.abs(cx.inv(y)), each };
  }
  /* 복소 PDN 임피던스(전원 공급기 → 보드 → 소켓·패키지 → 칩).
   * m: { vrm:{r,l,rflat,lout}, caps:[{c,esr,esl,qty}], pkg:{r,l}|null, die:{c,esr}|null }
   *   전원 공급기 Zv = r + (jωl ∥ rflat) + jω·lout   (rflat·lout 이 0이면 r + jωl)
   *   보드 노드 = Zv ∥ 캡 가지들.  pkg 가 있으면 보드 ─(r + jωl)─ 칩 노드 ─ die(C + ESR) ─ 접지
   * 반환: zb 보드에서 본 Z, zd 칩에서 본 Z, zt 칩에 1 A 를 넣을 때 보드 전압(전달 임피던스), each 가지별 |Z| */
  function pdnZc(m, f) {
    const w = 2 * Math.PI * f, v = m.vrm;
    let zv = [v.r, w * v.l];
    if (v.rflat > 0) zv = cx.add([v.r, 0], cx.div([0, w * v.l * v.rflat], [v.rflat, w * v.l]));
    if (v.lout > 0) zv = cx.add(zv, [0, w * v.lout]);
    let y = cx.inv(zv);
    const each = [cx.abs(zv)];
    for (const b of m.caps) {
      const z = [b.esr / b.qty, (w * b.esl - 1 / (w * b.c)) / b.qty];
      each.push(cx.abs(z)); y = cx.add(y, cx.inv(z));
    }
    const zb = cx.inv(y);
    if (!m.pkg) return { zb, zd: zb, zt: zb, each };
    const zs = cx.add(zb, [m.pkg.r, w * m.pkg.l]);
    let zd = zs, zt = zb;
    if (m.die && m.die.c > 0) {
      const zc = [m.die.esr, -1 / (w * m.die.c)];
      each.push(cx.abs(zc));
      zd = cx.div(cx.mul(zs, zc), cx.add(zs, zc));
      zt = cx.div(cx.mul(zd, zb), zs);
    }
    return { zb, zd, zt, each };
  }
  /* 부하 전류 i(t)(길이 2^k, 간격 dt, 주기 신호)가 만드는 전압 변화 Z ⊛ i.  칩 전압 = V − vd, 보드 전압 = V − vb */
  function pdnDroop(m, i, dt) {
    let lf = -1, lz = null;
    const at = (f) => { if (f !== lf) { lf = f; lz = pdnZc(m, f); } return lz; };
    const o = periodicResponse(i, dt, [(f) => at(f).zd, (f) => at(f).zt]);
    return { vd: o[0], vb: o[1] };
  }
  /* 꺾은선(PWL) [[t, v], …] 을 간격 dt 로 n 점 표본화. 범위 밖은 양 끝 값. */
  function pwlSample(pts, n, dt) {
    const x = new Float64Array(n); let k = 0; const m = pts.length;
    for (let i = 0; i < n; i++) {
      const t = i * dt;
      while (k < m - 1 && pts[k + 1][0] <= t) k++;
      if (t <= pts[0][0]) x[i] = pts[0][1];
      else if (k >= m - 1) x[i] = pts[m - 1][1];
      else { const a = pts[k], b = pts[k + 1], d = b[0] - a[0]; x[i] = d > 0 ? a[1] + (b[1] - a[1]) * (t - a[0]) / d : b[1]; }
    }
    return x;
  }

  /* ---------- EMI 추정 ---------- */
  /* 사다리꼴 파형 n차 고조파 진폭(피크) */
  function trapHarmonic(amp, duty, tr, f0, n) {
    const sinc = (x) => (Math.abs(x) < 1e-9 ? 1 : Math.sin(x) / x);
    return 2 * amp * duty * Math.abs(sinc(n * Math.PI * duty)) * Math.abs(sinc(n * Math.PI * tr * f0));
  }
  const eDM = (f, area, i, r) => 2.632e-14 * f * f * area * i / r;      // 소형 루프(접지면 반사 포함) [V/m]
  const eCM = (f, len, i, r) => {
    const leff = Math.min(len, C0 / f / 4);
    return 1.257e-6 * f * leff * i / r;                                  // 단축 모노폴 근사 [V/m]
  };
  const LIMITS = {
    fccB: { name: 'FCC Part 15 Class B (3 m)', dist: 3, seg: [[30e6, 88e6, 40], [88e6, 216e6, 43.5], [216e6, 960e6, 46], [960e6, 6e9, 54]] },
    fccA: { name: 'FCC Part 15 Class A (10 m)', dist: 10, seg: [[30e6, 88e6, 39.1], [88e6, 216e6, 43.5], [216e6, 960e6, 46.4], [960e6, 6e9, 49.5]] },
    cisprB: { name: 'CISPR 32 Class B (10 m)', dist: 10, seg: [[30e6, 230e6, 30], [230e6, 1e9, 37]] },
    cisprA: { name: 'CISPR 32 Class A (10 m)', dist: 10, seg: [[30e6, 230e6, 40], [230e6, 1e9, 47]] },
  };
  function limitAt(lim, f) {
    for (const s of lim.seg) if (f >= s[0] && f < s[1]) return s[2];
    return null;
  }

  const ENG = {
    C0, MU0, EPS0, cx, dB, fft, periodicResponse, bitWave, prbs7, nextPow2, erfc, qfunc, qinv,
    abcdTL, abcdMul, abcdToS, chainABCD, chainS, elementABCD, tlGammaL, coupledS,
    parseTouchstone, snpPrep, snpAt, toTouchstone,
    microstripFormula, striplineFormula, solve2D, pdnZ, pdnZc, pdnDroop, pwlSample,
    trapHarmonic, eDM, eCM, LIMITS, limitAt,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = ENG;
  else root.ENG = ENG;
})(typeof window !== 'undefined' ? window : globalThis);

/* ADS Study Lab — 회로 해석 엔진
   수정 절점 해석(MNA)으로 선형 회로의 DC · AC · S-파라미터 · 과도 응답을 구한다.
   과도 해석은 신호원을 주기 파형으로 보고 주파수별 해를 겹쳐 시간 파형을 만든다(선형 회로 전용). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.CKT = factory(root.ENG);
})(typeof self !== 'undefined' ? self : this, function (ENG) {
  'use strict';
  const C0 = ENG.C0;

  /* ───────── 값 · 수식 해석 ("2.2 pF", "50 Ohm", "Rt*2") ───────── */
  const UNIT = {};
  (function () {
    const pre = { '': 1, f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12 };
    const base = ['Ohm', 'ohm', 'H', 'F', 'Hz', 'V', 'A', 'S', 'sec', 's', 'W'];
    for (const b of base) for (const p in pre) UNIT[p + b] = pre[p];
    for (const p in pre) if (p) UNIT[p] = pre[p];
    Object.assign(UNIT, { m: 1e-3, mm: 1e-3, um: 1e-6, cm: 1e-2, meter: 1, mil: 2.54e-5, in: 0.0254, deg: 1, dB: 1, Hz: 1, V: 1, A: 1, F: 1, H: 1, S: 1, s: 1, sec: 1, Ohm: 1, ohm: 1 });
  })();
  const FUNCS = { sqrt: Math.sqrt, abs: Math.abs, exp: Math.exp, ln: Math.log, log10: Math.log10, sin: Math.sin, cos: Math.cos };

  function evalExpr(src, vars) {
    const s = String(src == null ? '' : src).trim();
    if (!s) throw new Error('값이 비어 있습니다');
    let i = 0;
    const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
    function primary() {
      ws();
      const c = s[i];
      if (c === '(') { i++; const v = expr(); ws(); if (s[i] !== ')') throw new Error('")" 가 없습니다: ' + s); i++; return v; }
      if (c === '-') { i++; return -power(); }
      if (c === '+') { i++; return power(); }
      const num = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(s.slice(i));
      if (num) {
        i += num[0].length;
        let v = parseFloat(num[0]);
        const save = i; ws();
        const u = /^[A-Za-zµ]+/.exec(s.slice(i));
        if (u && Object.prototype.hasOwnProperty.call(UNIT, u[0])) { i += u[0].length; v *= UNIT[u[0]]; }
        else if (u && save === i) throw new Error('모르는 단위 "' + u[0] + '"');
        else i = save;
        return v;
      }
      const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i));
      if (id) {
        i += id[0].length;
        const name = id[0];
        ws();
        if (s[i] === '(' && FUNCS[name]) { i++; const v = expr(); ws(); if (s[i] !== ')') throw new Error('")" 가 없습니다: ' + s); i++; return FUNCS[name](v); }
        if (name === 'pi') return Math.PI;
        if (vars && Object.prototype.hasOwnProperty.call(vars, name)) return vars[name];
        throw new Error('정의되지 않은 변수 "' + name + '"');
      }
      throw new Error('해석할 수 없는 값: ' + s);
    }
    function power() { const b = primary(); ws(); if (s[i] === '^') { i++; return Math.pow(b, power()); } return b; }
    function term() { let v = power(); for (;;) { ws(); if (s[i] === '*') { i++; v *= power(); } else if (s[i] === '/') { i++; v /= power(); } else return v; } }
    function expr() { let v = term(); for (;;) { ws(); if (s[i] === '+') { i++; v += term(); } else if (s[i] === '-') { i++; v -= term(); } else return v; } }
    const v = expr(); ws();
    if (i < s.length) throw new Error('해석할 수 없는 값: ' + s);
    if (!isFinite(v)) throw new Error('값이 유한하지 않습니다: ' + s);
    return v;
  }

  /* VAR 블록 "a=1 nH\nb=a*2" → {a:1e-9, b:2e-9} */
  function evalVars(lines) {
    const defs = [];
    for (const raw of lines) {
      for (const part of String(raw).split(/[\n;]/)) {
        const t = part.trim(); if (!t) continue;
        const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/.exec(t);
        if (!m) throw new Error('VAR 식을 읽을 수 없습니다: ' + t);
        defs.push([m[1], m[2]]);
      }
    }
    const vars = {};
    let left = defs.slice(), lastErr = null;
    for (let pass = 0; pass < 12 && left.length; pass++) {
      const next = [];
      for (const d of left) { try { vars[d[0]] = evalExpr(d[1], vars); } catch (e) { lastErr = e; next.push(d); } }
      if (next.length === left.length) break;
      left = next;
    }
    if (left.length) throw new Error('VAR ' + left[0][0] + ': ' + (lastErr ? lastErr.message : '계산 실패'));
    return vars;
  }

  /* ───────── 복소 연립방정식 ───────── */
  function solve(n, ar, ai, rhs) {
    for (let c = 0; c < n; c++) {
      let p = c, best = -1;
      for (let r = c; r < n; r++) { const m = ar[r * n + c] * ar[r * n + c] + ai[r * n + c] * ai[r * n + c]; if (m > best) { best = m; p = r; } }
      if (!(best > 1e-28)) throw new Error('SINGULAR');
      if (p !== c) {
        for (let k = c; k < n; k++) { let t = ar[c * n + k]; ar[c * n + k] = ar[p * n + k]; ar[p * n + k] = t; t = ai[c * n + k]; ai[c * n + k] = ai[p * n + k]; ai[p * n + k] = t; }
        for (const b of rhs) { let t = b[0][c]; b[0][c] = b[0][p]; b[0][p] = t; t = b[1][c]; b[1][c] = b[1][p]; b[1][p] = t; }
      }
      const pr = ar[c * n + c], pi = ai[c * n + c], d = pr * pr + pi * pi, ir = pr / d, ii = -pi / d;
      for (let r = c + 1; r < n; r++) {
        const xr = ar[r * n + c], xi = ai[r * n + c];
        if (xr === 0 && xi === 0) continue;
        const fr = xr * ir - xi * ii, fi = xr * ii + xi * ir;
        for (let k = c + 1; k < n; k++) {
          const cr = ar[c * n + k], ci = ai[c * n + k];
          ar[r * n + k] -= fr * cr - fi * ci; ai[r * n + k] -= fr * ci + fi * cr;
        }
        for (const b of rhs) { const cr = b[0][c], ci = b[1][c]; b[0][r] -= fr * cr - fi * ci; b[1][r] -= fr * ci + fi * cr; }
      }
    }
    for (const b of rhs) {
      for (let r = n - 1; r >= 0; r--) {
        let sr = b[0][r], si = b[1][r];
        for (let k = r + 1; k < n; k++) { const cr = ar[r * n + k], ci = ai[r * n + k]; sr -= cr * b[0][k] - ci * b[1][k]; si -= cr * b[1][k] + ci * b[0][k]; }
        const pr = ar[r * n + r], pi = ai[r * n + r], d = pr * pr + pi * pi;
        b[0][r] = (sr * pr + si * pi) / d; b[1][r] = (si * pr - sr * pi) / d;
      }
    }
  }

  /* ───────── 소자 준비 ───────── */
  const BRANCH = { L: 1, V_DC: 1, V_AC: 1, VtPulse: 1, VtStep: 1, VtSine: 1, VtPRBS: 1, I_Probe: 1, TLIN: 2, TLINP: 2, MLIN: 2, SLIN: 2, S2P: 2, CLIN: 4, MCLIN: 4 };
  const VSRC = { V_DC: 1, V_AC: 1, VtPulse: 1, VtStep: 1, VtSine: 1, VtPRBS: 1 };
  const ISRC = { I_DC: 1, I_AC: 1, ItPulse: 1, ItPWL: 1 };
  const mcCache = {};
  // 폭 W 와 기판에서 구한 특성 임피던스. 해석과 회로도 표시(소자 아래의 Z0)가 같은 식을 쓴다. type: 'MLIN' | 'SLIN'
  function lineZ0(type, w, s) {
    if (!(w > 0) || !(s.Er >= 1) || !(s.T >= 0)) throw new Error('W · Er · T 값을 확인하세요');
    if (type === 'SLIN') { if (!(s.B > s.T)) throw new Error('SSUB 의 B 는 T 보다 커야 합니다'); return ENG.striplineFormula(w, s.B, s.T, s.Er); }
    if (!(s.H > 0)) throw new Error('MSUB 의 H 는 0보다 커야 합니다');
    return ENG.microstripFormula(w, s.H, s.T, s.Er);
  }

  function prep(net) {
    const nv = net.nNodes - 1;
    let nb = 0;
    const ports = [];
    for (const c of net.comps) {
      c.b = nv + nb; nb += BRANCH[c.type] || 0;
      const v = c.v;
      if (c.type === 'Term') ports.push(c);
      if (c.type === 'R' && !(Math.abs(v.R) > 0)) v.R = 1e-6;
      if (c.type === 'S2P' && typeof c.abcd !== 'function') throw new Error(c.name + ': S-파라미터 데이터가 지정되지 않았습니다');
      if (c.type === 'VtPRBS') { if (!(v.BitRate > 0)) throw new Error(c.name + ': BitRate 는 0보다 커야 합니다'); c.bits = prbsBits(v.Seed); }
      if (c.type === 'TLIN') { const z = v.Z, e = v.E * Math.PI / 180, f0 = v.F; c.line = (f) => [{ z, a: 0, b: e * f / f0 }]; }
      if (c.type === 'TLINP') {
        const z = v.Z, k = Math.sqrt(v.K), len = v.L, anp = (v.A || 0) / 8.686, f0 = v.F || 0, td = v.TanD || 0;
        c.line = (f) => [{ z, a: (anp * (f0 > 0 ? Math.sqrt(f / f0) : 1) + Math.PI * f * k * td / C0) * len, b: 2 * Math.PI * f * k / C0 * len }];
      }
      if (c.type === 'MLIN' || c.type === 'SLIN') {
        const s = c.sub; if (!s) throw new Error(c.name + ': ' + (c.type === 'SLIN' ? 'SSUB' : 'MSUB') + '(기판 정의)이 회로도에 없습니다');
        let m; try { m = lineZ0(c.type, v.W, s); } catch (e) { throw new Error(c.name + ': ' + e.message); }
        const p = { z0: m.z0, eeff: m.eeff, w: v.W, t: s.T, tand: s.TanD, len: v.L };
        c.info = { z0: m.z0, eeff: m.eeff };
        c.line = (f) => { const g = ENG.tlGammaL(p, f); return [{ z: m.z0, a: g[0], b: g[1] }]; };
      }
      if (c.type === 'CLIN') { const e = v.E * Math.PI / 180, f0 = v.F; c.line = (f) => [{ z: v.Ze, a: 0, b: e * f / f0 }, { z: v.Zo, a: 0, b: e * f / f0 }]; }
      if (c.type === 'MCLIN') {
        const s = c.sub; if (!s) throw new Error(c.name + ': MSUB(기판 정의)이 회로도에 없습니다');
        const key = [v.W, v.S, s.H, s.T, s.Er].map((x) => x.toPrecision(6)).join('|');
        const r = mcCache[key] || (mcCache[key] = ENG.solve2D({ type: 'ms', n: 2, w: v.W * 1e3, s: v.S * 1e3, t: s.T * 1e3, h: s.H * 1e3, er: s.Er }));
        c.info = { ze: r.ze, zo: r.zo, ee: r.ee, eo: r.eo, kb: r.kb };
        const pe = { z0: r.ze, eeff: r.ee, w: v.W, t: s.T, tand: s.TanD, len: v.L }, po = { z0: r.zo, eeff: r.eo, w: v.W, t: s.T, tand: s.TanD, len: v.L };
        c.line = (f) => { const ge = ENG.tlGammaL(pe, f), go = ENG.tlGammaL(po, f); return [{ z: r.ze, a: ge[0], b: ge[1] }, { z: r.zo, a: go[0], b: go[1] }]; };
      }
    }
    ports.sort((a, b) => a.v.Num - b.v.Num);
    return { n: nv + nb, nv, ports };
  }

  /* 선로 ABCD: A=D=cosh(γl), B=Z·sinh(γl), C=sinh(γl)/Z */
  function lineABCD(m) {
    const ca = Math.cosh(m.a), sa = Math.sinh(m.a), cb = Math.cos(m.b), sb = Math.sin(m.b);
    const chr = ca * cb, chi = sa * sb, shr = sa * cb, shi = ca * sb;
    return { ar: chr, ai: chi, br: m.z * shr, bi: m.z * shi, cr: shr / m.z, ci: shi / m.z };
  }

  /* 주파수 f에서 계수 행렬을 채운다. src(c) → 신호원의 복소 진폭 [re, im] */
  function assemble(net, sys, f, src, ar, ai, br, bi) {
    const n = sys.n, w = 2 * Math.PI * f;
    ar.fill(0); ai.fill(0); br.fill(0); bi.fill(0);
    const A = (i, j, re, im) => { if (i >= 0 && j >= 0) { ar[i * n + j] += re; ai[i * n + j] += im || 0; } };
    const Y = (a, b, re, im) => { A(a, a, re, im); A(b, b, re, im); A(a, b, -re, -(im || 0)); A(b, a, -re, -(im || 0)); };
    for (let k = 0; k < sys.nv; k++) ar[k * n + k] += 1e-12;
    for (const c of net.comps) {
      const p = c.n.map((x) => x - 1), v = c.v, b = c.b;
      switch (c.type) {
        case 'R': Y(p[0], p[1], 1 / v.R, 0); break;
        case 'C': Y(p[0], p[1], 0, w * v.C); break;
        case 'Term': Y(p[0], p[1], 1 / v.Z, 0); break;
        case 'L': A(p[0], b, 1); A(p[1], b, -1); A(b, p[0], 1); A(b, p[1], -1); A(b, b, 0, -w * v.L); break;
        case 'I_Probe': case 'V_DC': case 'V_AC': case 'VtPulse': case 'VtStep': case 'VtSine': case 'VtPRBS': {
          A(p[0], b, 1); A(p[1], b, -1); A(b, p[0], 1); A(b, p[1], -1);
          if (c.type !== 'I_Probe') { const e = src(c); br[b] += e[0]; bi[b] += e[1]; }
          break;
        }
        case 'I_DC': case 'I_AC': case 'ItPulse': case 'ItPWL': {
          const e = src(c);
          if (p[0] >= 0) { br[p[0]] -= e[0]; bi[p[0]] -= e[1]; }
          if (p[1] >= 0) { br[p[1]] += e[0]; bi[p[1]] += e[1]; }
          break;
        }
        case 'TLIN': case 'TLINP': case 'MLIN': case 'SLIN': {
          const m = lineABCD(c.line(f)[0]);
          A(p[0], b, 1); A(p[1], b + 1, 1);
          A(b, p[0], 1); A(b, p[1], -m.ar, -m.ai); A(b, b + 1, m.br, m.bi);
          A(b + 1, b, 1); A(b + 1, p[1], -m.cr, -m.ci); A(b + 1, b + 1, m.ar, m.ai);
          break;
        }
        case 'S2P': {
          // 2포트 데이터 소자(핀 1, 2, Ref). ABCD 로 묶는다: V1 = A·V2 + B·I2, I1 = C·V2 + D·I2 (전압은 Ref 기준, I2 는 포트 2에서 나가는 방향)
          const m = c.abcd(Math.max(f, 1)), p1 = p[0], p2 = p[1], pr = p[2];
          A(p1, b, 1); A(p2, b + 1, 1); A(pr, b, -1); A(pr, b + 1, -1);
          A(b, p1, 1); A(b, pr, -1); A(b, p2, -m[0][0], -m[0][1]); A(b, pr, m[0][0], m[0][1]); A(b, b + 1, m[1][0], m[1][1]);
          A(b + 1, b, 1); A(b + 1, p2, -m[2][0], -m[2][1]); A(b + 1, pr, m[2][0], m[2][1]); A(b + 1, b + 1, m[3][0], m[3][1]);
          break;
        }
        case 'CLIN': case 'MCLIN': {
          // 핀 1─4 가 한 선로, 2─3 이 옆 선로.  가지 전류: b(핀1) b+1(핀4) b+2(핀2) b+3(핀3)
          const md = c.line(f), a1 = p[0], a2 = p[3], b1 = p[1], b2 = p[2];
          A(a1, b, 1); A(a2, b + 1, 1); A(b1, b + 2, 1); A(b2, b + 3, 1);
          for (let q = 0; q < 2; q++) {
            const m = lineABCD(md[q]), sg = q === 0 ? 1 : -1, r1 = b + 2 * q, r2 = r1 + 1;
            A(r1, a1, 1); A(r1, b1, sg); A(r1, a2, -m.ar, -m.ai); A(r1, b2, -sg * m.ar, -sg * m.ai); A(r1, b + 1, m.br, m.bi); A(r1, b + 3, sg * m.br, sg * m.bi);
            A(r2, b, 1); A(r2, b + 2, sg); A(r2, a2, -m.cr, -m.ci); A(r2, b2, -sg * m.cr, -sg * m.ci); A(r2, b + 1, m.ar, m.ai); A(r2, b + 3, sg * m.ar, sg * m.ai);
          }
          break;
        }
        default: break;
      }
    }
  }

  function explain(e) {
    if (e && e.message === 'SINGULAR') return new Error('회로 방정식을 풀 수 없습니다. 접지가 없는 섬(떠 있는 부분)이 있거나, 전압원끼리 병렬이거나, 전압원과 인덕터만으로 닫힌 고리가 있는지 확인하세요.');
    return e;
  }
  const ZERO = [0, 0];

  /* ───────── 신호원 파형 ───────── */
  // PRBS7 한 주기(127비트). Seed(1 ~ 127)만큼 시작 위치를 민다: 가해선과 피해선에 서로 다른 패턴을 줄 때 쓴다
  function prbsBits(seed) { const b = ENG.prbs7(127), s = (((Math.round(seed) || 1) - 1) % 127 + 127) % 127; return b.slice(s).concat(b.slice(0, s)); }
  // "pwl(time, 0ns,0A, 10ns,1A, …)" → [[t, 값], …]
  function parsePwl(text, vars) {
    let s = String(text == null ? '' : text).trim();
    const m = /^pwl\s*\(([\s\S]*)\)$/i.exec(s); if (m) s = m[1];
    const parts = []; let depth = 0, cur = '';
    for (const ch of s) { if (ch === '(') depth++; else if (ch === ')') depth--; if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch; }
    if (cur.trim()) parts.push(cur);
    if (parts.length && /^\s*time\s*$/i.test(parts[0])) parts.shift();
    if (parts.length < 4 || parts.length % 2) throw new Error('pwl(time, 시간1,값1, 시간2,값2, …) 꼴로 시간·값 쌍을 두 개 이상 적으세요');
    const pts = [];
    for (let k = 0; k < parts.length; k += 2) pts.push([evalExpr(parts[k], vars), evalExpr(parts[k + 1], vars)]);
    for (let k = 1; k < pts.length; k++) if (pts[k][0] < pts[k - 1][0]) throw new Error('pwl의 시간은 뒤로 갈수록 커져야 합니다');
    return pts;
  }
  function srcAt(c, t) {
    const v = c.v;
    switch (c.type) {
      case 'V_DC': return v.Vdc;
      case 'I_DC': return v.Idc;
      case 'V_AC': return v.Vdc || 0;
      case 'I_AC': return 0;
      case 'VtStep': { const x = t - (v.Delay || 0); if (x <= 0) return v.Vlow; if (x >= v.Rise) return v.Vhigh; return v.Vlow + (v.Vhigh - v.Vlow) * x / v.Rise; }
      case 'VtPulse': {
        let x = t - (v.Delay || 0); if (x < 0) return v.Vlow;
        if (v.Period > 0) x %= v.Period;
        if (x < v.Rise) return v.Vlow + (v.Vhigh - v.Vlow) * x / v.Rise;
        if (x < v.Rise + v.Width) return v.Vhigh;
        if (x < v.Rise + v.Width + v.Fall) return v.Vhigh - (v.Vhigh - v.Vlow) * (x - v.Rise - v.Width) / v.Fall;
        return v.Vlow;
      }
      case 'VtSine': { const x = t - (v.Delay || 0); return (v.Vdc || 0) + (x < 0 ? 0 : v.Amplitude * Math.sin(2 * Math.PI * v.Freq * x)); }
      case 'ItPulse': {
        let x = t - (v.Delay || 0); if (x < 0) return v.I_Low;
        if (v.Period > 0) x %= v.Period;
        if (x < v.Rise) return v.I_Low + (v.I_High - v.I_Low) * x / v.Rise;
        if (x < v.Rise + v.Width) return v.I_High;
        if (x < v.Rise + v.Width + v.Fall) return v.I_High - (v.I_High - v.I_Low) * (x - v.Rise - v.Width) / v.Fall;
        return v.I_Low;
      }
      case 'ItPWL': {
        const p = v.pts; if (!p || !p.length) return 0;
        if (t <= p[0][0]) return p[0][1];
        for (let k = 1; k < p.length; k++) if (t <= p[k][0]) { const a = p[k - 1], b = p[k], d = b[0] - a[0]; return d > 0 ? a[1] + (b[1] - a[1]) * (t - a[0]) / d : b[1]; }
        return p[p.length - 1][1];
      }
      case 'VtPRBS': {
        const bits = c.bits || (c.bits = prbsBits(v.Seed)), n = bits.length, T = 1 / v.BitRate, x = t - (v.Delay || 0), lv = (b) => (b ? v.Vhigh : v.Vlow);
        if (x < 0) return lv(bits[n - 1]); // 시작 전에는 한 주기 앞의 마지막 비트 레벨
        const k = Math.floor(x / T), cur = bits[k % n], prev = bits[(k - 1 + n) % n];
        if (cur === prev) return lv(cur);
        const tr = cur ? v.RiseTime : v.FallTime, u = x - k * T;
        return tr > 0 && u < tr ? lv(prev) + (lv(cur) - lv(prev)) * u / tr : lv(cur);
      }
      default: return 0;
    }
  }

  /* ───────── 해석 ───────── */
  function dc(net) {
    const sys = prep(net), n = sys.n;
    const ar = new Float64Array(n * n), ai = new Float64Array(n * n), b = [new Float64Array(n), new Float64Array(n)];
    assemble(net, sys, 0, (c) => [srcAt(c, 0), 0], ar, ai, b[0], b[1]);
    try { solve(n, ar, ai, [b]); } catch (e) { throw explain(e); }
    const v = new Float64Array(net.nNodes); for (let k = 0; k < sys.nv; k++) v[k + 1] = b[0][k];
    const i = {};
    for (const c of net.comps) if (VSRC[c.type] || c.type === 'I_Probe' || c.type === 'L') i[c.name] = b[0][c.b];
    return { v, i };
  }

  function ac(net, freqs) {
    const sys = prep(net), n = sys.n, nf = freqs.length;
    const ar = new Float64Array(n * n), ai = new Float64Array(n * n), b = [new Float64Array(n), new Float64Array(n)];
    const v = []; for (let k = 0; k < net.nNodes; k++) v.push({ re: new Float64Array(nf), im: new Float64Array(nf) });
    const i = {};
    for (const c of net.comps) if (VSRC[c.type] || c.type === 'I_Probe' || c.type === 'L') i[c.name] = { re: new Float64Array(nf), im: new Float64Array(nf) };
    const src = (c) => {
      if (c.type === 'V_AC') { const ph = (c.v.Phase || 0) * Math.PI / 180; return [c.v.Vac * Math.cos(ph), c.v.Vac * Math.sin(ph)]; }
      if (c.type === 'I_AC') { const ph = (c.v.Phase || 0) * Math.PI / 180; return [c.v.Iac * Math.cos(ph), c.v.Iac * Math.sin(ph)]; }
      return ZERO;
    };
    for (let q = 0; q < nf; q++) {
      assemble(net, sys, freqs[q], src, ar, ai, b[0], b[1]);
      try { solve(n, ar, ai, [b]); } catch (e) { throw explain(e); }
      for (let k = 0; k < sys.nv; k++) { v[k + 1].re[q] = b[0][k]; v[k + 1].im[q] = b[1][k]; }
      for (const c of net.comps) if (i[c.name]) { i[c.name].re[q] = b[0][c.b]; i[c.name].im[q] = b[1][c.b]; }
    }
    return { f: Float64Array.from(freqs), v, i };
  }

  function sp(net, freqs) {
    const sys = prep(net), n = sys.n, nf = freqs.length, np = sys.ports.length;
    if (!np) throw new Error('S-파라미터 해석에는 Term(포트)이 하나 이상 필요합니다');
    const nums = sys.ports.map((p) => p.v.Num);
    if (new Set(nums).size !== np) throw new Error('Term의 Num이 겹칩니다: ' + nums.join(', '));
    const ar = new Float64Array(n * n), ai = new Float64Array(n * n);
    const rhs = sys.ports.map(() => [new Float64Array(n), new Float64Array(n)]);
    const S = sys.ports.map(() => sys.ports.map(() => ({ re: new Float64Array(nf), im: new Float64Array(nf) })));
    const br0 = new Float64Array(n), bi0 = new Float64Array(n);
    for (let q = 0; q < nf; q++) {
      assemble(net, sys, freqs[q], () => ZERO, ar, ai, br0, bi0);
      for (let j = 0; j < np; j++) {
        rhs[j][0].fill(0); rhs[j][1].fill(0);
        const pt = sys.ports[j], a = pt.n[0] - 1, b = pt.n[1] - 1;
        if (a >= 0) rhs[j][0][a] += 2 / pt.v.Z;
        if (b >= 0) rhs[j][0][b] -= 2 / pt.v.Z;
      }
      try { solve(n, ar, ai, rhs); } catch (e) { throw explain(e); }
      for (let j = 0; j < np; j++) for (let i = 0; i < np; i++) {
        const pt = sys.ports[i], a = pt.n[0] - 1, b = pt.n[1] - 1;
        let vr = (a >= 0 ? rhs[j][0][a] : 0) - (b >= 0 ? rhs[j][0][b] : 0), vi = (a >= 0 ? rhs[j][1][a] : 0) - (b >= 0 ? rhs[j][1][b] : 0);
        if (i === j) vr -= 1;
        const k = Math.sqrt(sys.ports[j].v.Z / pt.v.Z);
        S[i][j].re[q] = vr * k; S[i][j].im[q] = vi * k;
      }
    }
    return { f: Float64Array.from(freqs), nums, z: sys.ports.map((p) => p.v.Z), S };
  }

  function tran(net, tstop, tstep) {
    if (!(tstop > 0)) throw new Error('Tran: StopTime 은 0보다 커야 합니다');
    if (!(tstep > 0)) tstep = tstop / 500;
    const sys = prep(net), n = sys.n;
    let N = ENG.nextPow2(Math.ceil(2 * tstop / tstep));
    N = Math.max(512, Math.min(32768, N));
    const win = 2 * tstop, dt = win / N, back = 0.04 * tstop;
    const srcs = net.comps.filter((c) => VSRC[c.type] || ISRC[c.type]);
    const spec = new Map();
    for (const c of srcs) {
      const re = new Float64Array(N), im = new Float64Array(N), x0 = srcAt(c, 0), x1 = srcAt(c, tstop);
      for (let k = 0; k < N; k++) {
        const t = k * dt;
        if (t <= tstop) re[k] = srcAt(c, t);
        else if (t < tstop + back) re[k] = x1 + (x0 - x1) * 0.5 * (1 - Math.cos(Math.PI * (t - tstop) / back));
        else re[k] = x0;
      }
      ENG.fft(re, im, false);
      spec.set(c, [re, im]);
    }
    const ar = new Float64Array(n * n), ai = new Float64Array(n * n), b = [new Float64Array(n), new Float64Array(n)];
    const out = []; for (let k = 0; k < n; k++) out.push([new Float64Array(N), new Float64Array(N)]);
    for (let k = 0; k <= N / 2; k++) {
      const sk = (c) => { const s = spec.get(c); return [s[0][k], s[1][k]]; };
      assemble(net, sys, k / win, sk, ar, ai, b[0], b[1]);
      try { solve(n, ar, ai, [b]); } catch (e) { throw explain(e); }
      for (let u = 0; u < n; u++) {
        out[u][0][k] = b[0][u]; out[u][1][k] = k === N / 2 ? 0 : b[1][u];
        if (k > 0 && k < N / 2) { out[u][0][N - k] = b[0][u]; out[u][1][N - k] = -b[1][u]; }
      }
    }
    const keep = Math.floor(tstop / dt) + 1;
    const t = new Float64Array(keep); for (let k = 0; k < keep; k++) t[k] = k * dt;
    const v = [new Float64Array(keep)];
    for (let u = 0; u < sys.nv; u++) { ENG.fft(out[u][0], out[u][1], true); v.push(out[u][0].slice(0, keep)); }
    const i = {};
    for (const c of net.comps) if (VSRC[c.type] || c.type === 'I_Probe' || c.type === 'L') { ENG.fft(out[c.b][0], out[c.b][1], true); i[c.name] = out[c.b][0].slice(0, keep); }
    return { t, v, i, dt, N };
  }

  /* 주파수 목록: lin(Start, Stop, Step) / dec(Start, Stop, 점/디케이드) */
  function sweep(start, stop, step, mode, cap) {
    const out = [];
    cap = cap || 2001;
    if (!(stop >= start)) throw new Error('Stop 은 Start 보다 커야 합니다');
    if (mode === 'dec') {
      if (!(start > 0)) throw new Error('로그 스윕의 Start 는 0보다 커야 합니다');
      const per = Math.max(1, Math.round(step || 20)), nn = Math.min(cap, Math.max(2, Math.round(Math.log10(stop / start) * per) + 1));
      for (let k = 0; k < nn; k++) out.push(start * Math.pow(stop / start, k / (nn - 1)));
    } else {
      if (!(step > 0)) step = (stop - start) / 200 || 1;
      const nn = Math.min(cap, Math.floor((stop - start) / step + 1e-9) + 1);
      for (let k = 0; k < nn; k++) out.push(start + (stop - start) * (nn === 1 ? 0 : k / (nn - 1)));
    }
    return out;
  }

  return { evalExpr, evalVars, lineZ0, dc, ac, sp, tran, sweep, srcAt, parsePwl, UNIT, BRANCH };
});

/* ADS Study Lab — 캔버스 그래프 (마커 지원) */
(function (root) {
  'use strict';
  const registry = new Set();
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const color = (c) => (c && c.startsWith('--') ? css(c) : c);

  function eng(v, digits) {
    if (!isFinite(v)) return '–';
    if (v === 0) return '0';
    const a = Math.abs(v), units = [[1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']];
    for (const [m, s] of units) if (a >= m * 0.9995) return trim(v / m, digits) + s;
    return v.toExponential(1);
  }
  function trim(v, digits) {
    const d = digits == null ? 3 : digits;
    return String(parseFloat(v.toPrecision(d)));
  }
  function niceTicks(lo, hi, n) {
    const span = hi - lo || 1, raw = span / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / mag, step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag;
    const out = [];
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
    return out;
  }
  function logTicks(lo, hi) {
    const out = [];
    for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
      const v = Math.pow(10, e);
      if (v >= lo * 0.999 && v <= hi * 1.001) out.push(v);
    }
    return out;
  }

  function draw(cv, cfg) {
    if (cfg) cv._cfg = cfg; else cfg = cv._cfg;
    if (!cfg) return;
    registry.add(cv);
    if (!cv._bound) bind(cv);
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const ink = css('--ink'), muted = css('--muted'), line = css('--line');
    const font = '11px ' + (css('--font-mono') || 'monospace');
    ctx.font = font;
    const m = { l: 54, r: 14, t: 12, b: 38 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;

    // 범위 계산
    let xmin = cfg.xMin, xmax = cfg.xMax, ymin = cfg.yMin, ymax = cfg.yMax;
    const need = xmin == null || xmax == null || ymin == null || ymax == null;
    if (need) {
      let ax = Infinity, bx = -Infinity, ay = Infinity, by = -Infinity;
      for (const s of cfg.series) for (let i = 0; i < s.x.length; i++) {
        const x = s.x[i], y = s.y[i];
        if (!isFinite(x) || !isFinite(y)) continue;
        if ((cfg.xMin != null && x < cfg.xMin) || (cfg.xMax != null && x > cfg.xMax)) continue;
        if (x < ax) ax = x; if (x > bx) bx = x; if (y < ay) ay = y; if (y > by) by = y;
      }
      for (const h of cfg.hLines || []) { if (h.y < ay) ay = h.y; if (h.y > by) by = h.y; }
      if (xmin == null) xmin = ax; if (xmax == null) xmax = bx;
      const pad = cfg.yLog ? 0 : (by - ay || 1) * 0.08;
      if (ymin == null) ymin = cfg.yLog ? ay / 1.6 : ay - pad;
      if (ymax == null) ymax = cfg.yLog ? by * 1.6 : by + pad;
    }
    const fx = cfg.xLog ? Math.log10 : (v) => v, fy = cfg.yLog ? Math.log10 : (v) => v;
    const x0 = fx(xmin), x1 = fx(xmax), y0 = fy(ymin), y1 = fy(ymax);
    const sx = (v) => m.l + (fx(v) - x0) / (x1 - x0 || 1) * pw;
    const sy = (v) => m.t + ph - (fy(v) - y0) / (y1 - y0 || 1) * ph;
    cv._map = { sx, sy, m, pw, ph, xmin, xmax, fx, x0, x1 };

    // 격자와 눈금
    const xt = cfg.xLog ? logTicks(xmin, xmax) : niceTicks(xmin, xmax, Math.max(3, Math.floor(pw / 80)));
    const yt = cfg.yLog ? logTicks(ymin, ymax) : niceTicks(ymin, ymax, Math.max(3, Math.floor(ph / 40)));
    const fmtX = cfg.fmtX || ((v) => eng(v)), fmtY = cfg.fmtY || ((v) => eng(v));
    ctx.strokeStyle = line; ctx.lineWidth = 1; ctx.fillStyle = muted;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (const v of xt) {
      const px = Math.round(sx(v)) + 0.5;
      ctx.globalAlpha = 0.7; ctx.beginPath(); ctx.moveTo(px, m.t); ctx.lineTo(px, m.t + ph); ctx.stroke(); ctx.globalAlpha = 1;
      ctx.fillText(fmtX(v), px, m.t + ph + 5);
    }
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (const v of yt) {
      const py = Math.round(sy(v)) + 0.5;
      ctx.globalAlpha = 0.7; ctx.beginPath(); ctx.moveTo(m.l, py); ctx.lineTo(m.l + pw, py); ctx.stroke(); ctx.globalAlpha = 1;
      ctx.fillText(fmtY(v), m.l - 6, py);
    }
    ctx.strokeStyle = muted; ctx.strokeRect(m.l + 0.5, m.t + 0.5, pw, ph);
    ctx.fillStyle = muted; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    if (cfg.xLabel) ctx.fillText(cfg.xLabel, m.l + pw / 2, H - 3);
    if (cfg.yLabel) { ctx.save(); ctx.translate(11, m.t + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textBaseline = 'middle'; ctx.fillText(cfg.yLabel, 0, 0); ctx.restore(); }

    ctx.save();
    ctx.beginPath(); ctx.rect(m.l, m.t, pw, ph); ctx.clip();
    // 영역 표시(한계 초과 등)
    for (const b of cfg.bands || []) {
      ctx.fillStyle = color(b.color); ctx.globalAlpha = b.alpha || 0.12;
      ctx.fillRect(sx(b.x0), m.t, sx(b.x1) - sx(b.x0), ph); ctx.globalAlpha = 1;
    }
    for (const h of cfg.hLines || []) {
      ctx.strokeStyle = color(h.color || '--warn'); ctx.setLineDash([6, 4]); ctx.lineWidth = 1.2;
      const py = sy(h.y); ctx.beginPath(); ctx.moveTo(m.l, py); ctx.lineTo(m.l + pw, py); ctx.stroke(); ctx.setLineDash([]);
      if (h.label) { ctx.fillStyle = color(h.color || '--warn'); ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.fillText(h.label, m.l + pw - 4, py - 2); }
    }
    for (const s of cfg.series) {
      const c = color(s.color);
      ctx.strokeStyle = c; ctx.fillStyle = c; ctx.lineWidth = s.width || 1.6; ctx.globalAlpha = s.alpha || 1;
      ctx.setLineDash(s.dash || []);
      if (s.stems) {
        const base = sy(cfg.yLog ? ymin : Math.max(ymin, Math.min(0, ymax)));
        for (let i = 0; i < s.x.length; i++) {
          if (s.x[i] < xmin || s.x[i] > xmax) continue;
          const px = sx(s.x[i]) + (s.offset || 0), py = sy(Math.max(s.y[i], ymin));
          ctx.beginPath(); ctx.moveTo(px, m.t + ph); ctx.lineTo(px, py); ctx.stroke();
          ctx.beginPath(); ctx.arc(px, py, 2.2, 0, 6.3); ctx.fill();
        }
        void base;
      } else {
        ctx.beginPath();
        let pen = false;
        for (let i = 0; i < s.x.length; i++) {
          const y = s.y[i];
          if (!isFinite(y) || (s.breaks && s.breaks[i])) { pen = false; continue; }
          const px = sx(s.x[i]), py = sy(cfg.yLog ? Math.max(y, ymin / 10) : y);
          if (pen) ctx.lineTo(px, py); else { ctx.moveTo(px, py); pen = true; }
        }
        ctx.stroke();
      }
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    if (cfg.overlay) cfg.overlay(ctx, sx, sy);
    ctx.restore();

    // 범례
    const leg = cfg.series.filter((s) => s.label);
    if (leg.length && cfg.legend !== false) {
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      let lx = m.l + 8, ly = m.t + 10;
      for (const s of leg) {
        const w = ctx.measureText(s.label).width + 26;
        if (lx + w > m.l + pw) { lx = m.l + 8; ly += 14; }
        ctx.strokeStyle = color(s.color); ctx.lineWidth = 2; ctx.setLineDash(s.dash || []);
        ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + 14, ly); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = ink; ctx.fillText(s.label, lx + 18, ly);
        lx += w + 6;
      }
    }

    // 마커 (마우스/터치 위치)
    if (cv._mx != null && cfg.marker !== false) {
      const px = Math.min(m.l + pw, Math.max(m.l, cv._mx));
      const xv = cfg.xLog ? Math.pow(10, x0 + (px - m.l) / pw * (x1 - x0)) : x0 + (px - m.l) / pw * (x1 - x0);
      const rows = [];
      let snapX = null;
      for (const s of cfg.series) {
        if (!s.label || !s.x.length) continue;
        let bi = 0, bd = Infinity;
        for (let i = 0; i < s.x.length; i++) { const d = Math.abs(fx(s.x[i]) - fx(xv)); if (d < bd) { bd = d; bi = i; } }
        if (snapX == null) snapX = s.x[bi];
        if (s.stems && Math.abs(sx(s.x[bi]) - px) > 12) continue;
        rows.push({ c: color(s.color), t: s.label + ': ' + fmtY(s.y[bi]) + (cfg.yUnit || ''), py: sy(s.y[bi]), px: sx(s.x[bi]) });
      }
      if (rows.length) {
        const mxp = sx(snapX);
        ctx.strokeStyle = muted; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(mxp, m.t); ctx.lineTo(mxp, m.t + ph); ctx.stroke(); ctx.setLineDash([]);
        for (const r of rows) { if (r.py >= m.t && r.py <= m.t + ph) { ctx.fillStyle = r.c; ctx.beginPath(); ctx.arc(r.px, r.py, 3.2, 0, 6.3); ctx.fill(); } }
        const head = (cfg.xLabel ? cfg.xLabel.replace(/\s*\(.*\)/, '') + ' ' : '') + fmtX(snapX) + (cfg.xUnit || '');
        const lines = [head].concat(rows.map((r) => r.t));
        const bw = Math.max.apply(null, lines.map((t) => ctx.measureText(t).width)) + 14, bh = lines.length * 14 + 8;
        let bx = mxp + 10; if (bx + bw > W - 4) bx = mxp - bw - 10;
        const by = m.t + 6;
        ctx.fillStyle = css('--panel'); ctx.globalAlpha = 0.94; ctx.fillRect(bx, by, bw, bh); ctx.globalAlpha = 1;
        ctx.strokeStyle = line; ctx.strokeRect(bx + 0.5, by + 0.5, bw, bh);
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        lines.forEach((t, i) => { ctx.fillStyle = i === 0 ? muted : rows[i - 1].c; ctx.fillText(t, bx + 7, by + 11 + i * 14); });
      }
    }
  }

  function bind(cv) {
    cv._bound = true;
    const move = (e) => { const r = cv.getBoundingClientRect(); cv._mx = e.clientX - r.left; draw(cv); };
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerdown', move);
    cv.addEventListener('pointerleave', () => { cv._mx = null; draw(cv); });
  }
  function redrawAll() { registry.forEach((cv) => { if (cv.isConnected) draw(cv); else registry.delete(cv); }); }
  let rt = null;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(redrawAll, 80); });
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) mq.addEventListener('change', redrawAll);
  }
  new MutationObserver(redrawAll).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  root.PLOT = { draw, redrawAll, eng, trim, css };
})(window);

/* ADS Study Lab — 실습실 "입력값이 가리키는 곳" 그림 (SVG)
 * 그림 속 이름표는 data-p="입력 id" 를 달고 있어서, 입력 칸과 서로 강조·이동이 연결된다(labs.js). */
(function () {
  'use strict';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const r = (v) => Math.round(v * 10) / 10;
  // 글자 폭 어림(이름표 바탕 크기용): 한글은 넓게, 영문·숫자는 좁게
  const tw = (s, fs) => { let w = 0; for (const ch of String(s)) w += ch.charCodeAt(0) > 0x2e80 ? 0.96 : ch === ' ' ? 0.3 : 0.6; return w * (fs || 12); };

  function tagBox(x, y, text, anchor) {
    const w = tw(text) + 12, h = 19;
    return { x0: anchor === 's' ? x : anchor === 'e' ? x - w : x - w / 2, y0: y - h / 2, w, h };
  }
  function tag(x, y, text, o) {
    o = o || {};
    const b = tagBox(x, y, text, o.anchor);
    return `<rect class="tagbg" x="${r(b.x0)}" y="${r(b.y0)}" width="${r(b.w)}" height="${b.h}" rx="4"/><text x="${r(b.x0 + b.w / 2)}" y="${r(y)}">${esc(text)}</text>`;
  }
  const note = (x, y, text, cls) => `<text class="note${cls ? ' ' + cls : ''}" x="${r(x)}" y="${r(y)}">${esc(text)}</text>`;
  const pp = (p, inner) => `<g class="pp" data-p="${p}">${inner}</g>`;
  const ah = (x, y, d) => { // 화살촉: 끝점 (x,y), 가리키는 방향 d
    const s = 6, h = 2.8;
    const q = d === 'r' ? [[x, y], [x - s, y - h], [x - s, y + h]] : d === 'l' ? [[x, y], [x + s, y - h], [x + s, y + h]] : d === 'u' ? [[x, y], [x - h, y + s], [x + h, y + s]] : [[x, y], [x - h, y - s], [x + h, y - s]];
    return `<path class="dimf" d="M${q.map((p) => r(p[0]) + ' ' + r(p[1])).join('L')}Z"/>`;
  };
  // 가로 치수선. 구간이 좁으면 화살표를 바깥에서 안쪽으로 그린다. o.ext = 보조선이 시작하는 y
  function dimH(x1, x2, y, o) {
    o = o || {};
    let s = '';
    if (o.ext != null) s += `<path class="ext" d="M${r(x1)} ${r(o.ext)}V${r(y)}M${r(x2)} ${r(o.ext)}V${r(y)}"/>`;
    if (x2 - x1 >= 18) s += `<path class="dim" d="M${r(x1)} ${r(y)}H${r(x2)}"/>` + ah(x1, y, 'l') + ah(x2, y, 'r');
    else s += `<path class="dim" d="M${r(x1 - 14)} ${r(y)}H${r(x1)}M${r(x2)} ${r(y)}H${r(x2 + 14)}"/>` + ah(x1, y, 'r') + ah(x2, y, 'l');
    return s;
  }
  function dimV(x, y1, y2, o) {
    o = o || {};
    let s = '';
    if (o.ext != null) s += `<path class="ext" d="M${r(o.ext)} ${r(y1)}H${r(x)}M${r(o.ext)} ${r(y2)}H${r(x)}"/>`;
    if (y2 - y1 >= 18) s += `<path class="dim" d="M${r(x)} ${r(y1)}V${r(y2)}"/>` + ah(x, y1, 'u') + ah(x, y2, 'd');
    else s += `<path class="dim" d="M${r(x)} ${r(y1 - 14)}V${r(y1)}M${r(x)} ${r(y2)}V${r(y2 + 14)}"/>` + ah(x, y1, 'd') + ah(x, y2, 'u');
    return s;
  }
  // 두 단자 소자: (x,y)에서 시작해 길이 len, vert면 아래로
  function el(kind, x, y, len, vert) {
    let d;
    if (kind === 'R') { const a = (len - 30) / 2; d = `<path class="w" d="M0 0h${a}l2.5 -5l5 10l5 -10l5 10l5 -10l5 10l2.5 -5h${a}"/>`; }
    else if (kind === 'L') { const a = (len - 32) / 2; d = `<path class="w" d="M0 0h${a}a4 4 0 0 1 8 0a4 4 0 0 1 8 0a4 4 0 0 1 8 0a4 4 0 0 1 8 0h${a}"/>`; }
    else if (kind === 'C') { const a = (len - 6) / 2; d = `<path class="w" d="M0 0h${a}M${a} -8v16M${a + 6} -8v16M${a + 6} 0h${a}"/>`; }
    else d = `<path class="w" d="M0 0h8M${len - 8} 0h8"/><rect class="tl" x="8" y="-6" width="${len - 16}" height="12"/>`;
    return `<g transform="translate(${r(x)} ${r(y)})${vert ? ' rotate(90)' : ''}">${d}</g>`;
  }
  const gnd = (x, y) => `<path class="w" d="M${x - 8} ${y}h16M${x - 5} ${y + 3.5}h10M${x - 2} ${y + 7}h4"/>`;
  const dot = (x, y) => `<circle class="dot" cx="${x}" cy="${y}" r="2.6"/>`;
  const wire = (d) => `<path class="w" d="${d}"/>`;
  const src = (x, y, kind) => `<circle class="w" cx="${x}" cy="${y}" r="13"/>` +
    (kind === 'step' ? `<path class="w" d="M${x - 7} ${y + 4}h4l5 -8h5"/>` : kind === 'i' ? `<path class="w" d="M${x} ${y - 7}v12"/>` + ah(x, y + 8, 'd') : `<path class="w" d="M${x - 4} ${y - 5}h8M${x} ${y - 9}v8M${x - 4} ${y + 6}h8"/>`);
  const port = (x, y, n) => `<circle class="portc" cx="${x}" cy="${y}" r="10"/><text class="portn" x="${x}" y="${y}">${n}</text>`;
  const svg = (W, H, body, label, minW) => `<svg class="pg" viewBox="0 0 ${W} ${H}" style="min-width:${Math.min(W, minW || 560)}px;max-width:${Math.round(W * 1.25)}px" role="img" aria-label="${esc(label)}">${body}</svg>`;

  /* ---------- 2. 채널: 소자 사슬 ---------- */
  const ELTXT = {
    tl: (e) => ['전송선로', `Z0 ${e.z0} Ω · ${e.len} mm`, `εeff ${e.eeff} · tanδ ${e.tand}`, `폭 ${e.w} mm`],
    stub: (e) => ['개방 스터브', `Z0 ${e.z0} Ω · ${e.len} mm`, `εeff ${e.eeff}`],
    shC: (e) => ['병렬 C', `${e.val} pF`], serL: (e) => ['직렬 L', `${e.val} nH`], serC: (e) => ['직렬 C', `${e.val} nF`],
    serR: (e) => ['직렬 R', `${e.val} Ω`], shR: (e) => ['병렬 R', `${e.val} Ω`], shL: (e) => ['병렬 L', `${e.val} nH`],
    snp: (e) => {
      const n = e.f ? e.f.length : 0, g = (f) => (f >= 1e9 ? r(f / 1e8) / 10 + ' GHz' : r(f / 1e5) / 10 + ' MHz');
      const nm = String(e.name || ''), short = nm.length > 17 ? nm.slice(0, 15) + '…' : nm;
      return n > 1 ? ['S-파라미터 파일', short, `${n}점 · ~ ${g(e.f[n - 1])}`, `기준 ${e.z0} Ω`] : ['S-파라미터 파일', '파일을 선택하세요'];
    },
  };
  function channel(v, els) {
    const SL = 126, x0 = 160, y = 62, n = els.length, xe = x0 + n * SL, m50 = !v.mode || v.mode === '50', W = xe + (m50 ? 120 : 196), H = m50 ? 214 : 236;
    let o = port(136, y, 1) + wire(`M146 ${y}H${x0}`) + note(136, y - 22, m50 ? '포트 1 · 송신 (50 Ω)' : '포트 1 · 송신');
    if (!m50) o += pp('ch-ron', tag(8, 184, `송신 Ron ${v.ron} Ω`, { anchor: 's' })) + pp('ch-vddq', tag(8, 208, `VDDQ ${v.vddq} V`, { anchor: 's' }));
    o += pp('ch-rate', tag(8, 108, `데이터 속도 ${v.rate} Gbps`, { anchor: 's' }));
    o += pp('ch-tdr', tag(8, 132, `TDR 상승시간 ${v.tdr} ps`, { anchor: 's' }));
    o += note(8, 156, '둘 다 포트 1에서 넣는 신호', 's');
    els.forEach((e, i) => {
      const xs = x0 + i * SL, cx = xs + SL / 2;
      let g = `<rect class="hit" x="${xs + 2}" y="${y - 44}" width="${SL - 4}" height="${H - y + 40}"/>`;
      if (e.type === 'tl') g += el('TL', xs, y, SL);
      else if (e.type === 'serL') g += el('L', xs, y, SL);
      else if (e.type === 'serC') g += el('C', xs, y, SL);
      else if (e.type === 'serR') g += el('R', xs, y, SL);
      else if (e.type === 'snp') g += wire(`M${xs} ${y}h22M${xs + SL - 22} ${y}h22`) + `<rect class="tl" x="${xs + 22}" y="${y - 16}" width="${SL - 44}" height="32" rx="3"/><text class="name" x="${cx}" y="${y}">S2P</text>` + note(xs + 30, y - 7, '1') + note(xs + SL - 30, y - 7, '2');
      else {
        g += wire(`M${xs} ${y}h${SL}`) + dot(cx, y);
        if (e.type === 'stub') g += wire(`M${cx} ${y}v8`) + `<rect class="tl" x="${cx - 6}" y="${y + 8}" width="12" height="44"/>` + note(cx + 12, y + 46, '끝이 열림', 's');
        else g += el(e.type === 'shC' ? 'C' : e.type === 'shR' ? 'R' : 'L', cx, y, 46, true) + gnd(cx, y + 46);
      }
      g += `<circle class="badge" cx="${cx}" cy="${y - 30}" r="9"/><text class="badgen" x="${cx}" y="${y - 30}">${i + 1}</text>`;
      (ELTXT[e.type] ? ELTXT[e.type](e) : [e.type]).forEach((t, k) => { g += `<text class="${k ? 'note' : 'name'}" x="${cx}" y="${y + 84 + k * 15}">${esc(t)}</text>`; });
      o += pp('ch-el-' + i, g);
    });
    o += wire(`M${xe} ${y}h24`) + port(xe + 34, y, 2) + note(xe + 34, y - 22, m50 ? '포트 2 · 수신 (50 Ω)' : '포트 2 · 수신') + note(xe + 34, y + 26, 'EYE를 보는 곳');
    if (!m50) {
      o += pp('ch-term', tag(xe + 12, y + 56, v.termText, { anchor: 's' }));
      if (v.mode !== 'open') o += pp('ch-odt', tag(xe + 12, y + 80, `ODT ${v.odt} Ω`, { anchor: 's' }));
      o += pp('ch-cio', tag(xe + 12, y + (v.mode !== 'open' ? 104 : 80), `입력 C ${v.cio} pF`, { anchor: 's' }));
    }
    return svg(W, H, o, '채널 구성도: 포트 1에서 포트 2까지 소자가 놓인 순서', Math.round(W * 0.82));
  }

  /* ---------- 3. 크로스토크: 위에서 본 배치 ---------- */
  function xtalkTop(v) {
    const W = 780, H = 266, xa = 182, xb = 592, ya = 86, yv = 136, gy = 176;
    let o = `<rect class="cu" x="${xa}" y="${ya - 5}" width="${xb - xa}" height="10"/><rect class="cu" x="${xa}" y="${yv - 5}" width="${xb - xa}" height="10"/>`;
    o += note(xa + 44, ya - 15, '가해선 (aggressor) — 에지가 오른쪽으로 진행 →', 's') + note(xa + 44, yv + 17, '피해선 (victim)', 's');
    o += pp('xt-len', dimH(xa, xb, 50, { ext: ya - 7 }) + tag((xa + xb) / 2, 34, `결합 길이 ${v.len} mm`));
    o += pp('xt-s', dimV(xb - 150, ya + 5, yv - 5) + tag(xb - 140, (ya + yv) / 2, `S ${v.s} mm`, { anchor: 's' }));
    o += pp('xt-w', dimV(xa + 190, yv - 5, yv + 5) + tag(xa + 200, yv + 24, `W ${v.w} mm`, { anchor: 's' }));
    if (v.guard) o += pp('xt-guard xt-gw', `<rect class="cu" x="${xa}" y="${(ya + yv) / 2 - 2}" width="${xb - xa}" height="4"/>` + dot(xa + 4, (ya + yv) / 2) + dot((xa + xb) / 2 - 80, (ya + yv) / 2) + dot(xb - 4, (ya + yv) / 2) + tag(xa + 140, (ya + yv) / 2, `가드 폭 ${v.gw} mm · 점 = 접지 비아`));
    // 포트와 종단
    let term = el('R', 62, ya, 62) + wire(`M124 ${ya}H${xa - 24}`);                      // 포트 1: 소스 직렬 저항
    term += wire(`M${xa - 24} ${yv}H102`) + el('R', 102, yv, gy - yv, true) + gnd(102, gy);  // 포트 3
    term += wire(`M${xb + 24} ${ya}H708`) + el('R', 708, ya, 56, true) + wire(`M708 ${ya + 56}V${gy}`) + gnd(708, gy); // 포트 2
    term += wire(`M${xb + 24} ${yv}H656`) + el('R', 656, yv, gy - yv, true) + gnd(656, gy);  // 포트 4
    o += pp('xt-term', term + tag(W - 8, 212, `종단 4곳: ${v.term}`, { anchor: 'e' }));
    o += port(xa - 14, ya, 1) + port(xb + 14, ya, 2) + port(xa - 14, yv, 3) + port(xb + 14, yv, 4);
    o += note(xa - 14, ya - 20, '가해 근단') + note(xb + 14, ya - 20, '가해 원단');
    o += `<text class="name c1" x="${xa - 34}" y="${yv + 24}">근단 → NEXT</text><text class="name c2" x="${xb + 6}" y="${yv + 24}">원단 → FEXT</text>`;
    o += pp('xt-v', src(42, 132, 'step') + wire(`M62 ${ya}H42V119M42 145V${gy}`) + gnd(42, gy) + tag(8, 200, `가해선 진폭 ${v.v} V`, { anchor: 's' }));
    o += pp('xt-tr', tag(8, 222, `상승시간 ${v.tr} ps`, { anchor: 's' }));
    o += pp('xt-loss', tag(W - 8, 16, `선로 손실: ${v.loss ? '포함 (tanδ 0.02 + 표피효과)' : '없음 (이상적인 선로)'}`, { anchor: 'e' }));
    // EYE 계산 조건(아래 줄): 피해선은 포트 3 → 4, 가해선은 방향에 따라 1 → 2 또는 2 → 1
    let tx = 8; const ty = 250;
    const put = (p, text) => { const b = tagBox(tx, ty, text, 's'); o += pp(p, tag(tx, ty, text, { anchor: 's' })); tx += b.w + 8; };
    put('xt-rate', `EYE: 데이터 속도 ${v.rate} Gbps`);
    put('xt-dir', `피해선 3→4 · 가해선 ${v.dir === 'opp' ? '2→1 (반대 방향)' : '1→2 (같은 방향)'}`);
    put('xt-nagg', `가해선 ${v.nagg === '2' ? '양쪽 2개' : '1개'}`);
    put('xt-skew', `시간 차 ${v.skew} UI`);
    return svg(W, H, o, '위에서 본 결합 선로: 포트 번호, 결합 길이, 종단 위치', 620);
  }

  /* ---------- 4. 반사 · 종단: 회로 ---------- */
  function reflect(v) {
    const W = 800, H = 236, y = 94, gy = 174;
    let o = pp('rf-vdd', src(64, 134, 'step') + wire(`M64 121V${y}H96M64 147V${gy}`) + gnd(64, gy) + tag(64, 200, `구동 전압 ${v.vdd} V`));
    o += pp('rf-tr', tag(64, 222, `상승시간 ${v.tr} ps`));
    o += pp('rf-rdrv', el('R', 96, y, 70) + tag(131, y - 28, `드라이버 출력저항 ${v.rdrv} Ω`));
    o += pp('rf-rser', el('R', 176, y, 70) + tag(211, y + 24, `직렬 종단 저항 ${v.rser} Ω`));
    o += wire(`M166 ${y}h10M246 ${y}h54`) + dot(272, y) + `<text class="name c3" x="272" y="${y - 28}">송신단 (선로 입구)</text><path class="ext" d="M272 ${y - 19}V${y - 4}"/>`;
    o += pp('rf-z0', el('TL', 300, y, 200) + tag(400, y - 28, `선로 Z0 ${v.z0} Ω`));
    o += pp('rf-len', dimH(308, 492, y + 22, { ext: y + 8 }) + tag(400, y + 38, `선로 길이 ${v.len} mm`));
    o += pp('rf-eeff', tag(400, y + 60, `εeff ${v.eeff}`));
    o += wire(`M500 ${y}h60`) + dot(530, y) + `<text class="name c1" x="530" y="${y - 28}">수신단</text><path class="ext" d="M530 ${y - 19}V${y - 4}"/>`;
    o += pp('rf-cl', el('C', 560, y, gy - y, true) + gnd(560, gy) + tag(560, 200, `수신단 입력 C ${v.cl} pF`));
    o += wire(`M560 ${y}h100`);
    if (v.term === 'par') o += pp('rf-rt', el('R', 660, y, gy - y, true) + gnd(660, gy) + tag(676, y + 40, `종단 R ${v.rt} Ω`, { anchor: 's' }));
    else if (v.term === 'ac') {
      o += pp('rf-rt', el('R', 660, y, 40, true) + tag(676, y + 20, `종단 R ${v.rt} Ω`, { anchor: 's' }));
      o += pp('rf-ct', el('C', 660, y + 40, 40, true) + gnd(660, gy) + tag(676, y + 60, `종단 C ${v.ct} pF`, { anchor: 's' }));
    } else o += `<circle class="w" cx="663" cy="${y}" r="3"/>` + note(672, y + 1, '열려 있음', 's');
    o += pp('rf-term', tag(W - 8, y - 56, `수신단 종단: ${v.termText}`, { anchor: 'e' }));
    return svg(W, H, o, '반사 실습 회로: 전원, 드라이버 저항, 선로, 수신단 순서', 640);
  }

  /* ---------- 5. PDN: 전원 공급기 → 보드 → (소켓·패키지) → 칩 ---------- */
  function pdn(v, caps) {
    const y = 80, gy = 208, SP = 78, n = caps.length, v4 = v.vrm === '4', pk = v.topo === 'pkg';
    const xr = v4 ? 262 : 190, xc0 = xr + 56, xp = xc0 + n * SP + 24;
    const xs0 = xp + 152, xd = pk ? xs0 + 146 : xp + 170, xi = pk ? xd + 66 : xd, W = xi + 172, H = 282;
    let o = `<circle class="w" cx="44" cy="144" r="13"/><text class="note" x="44" y="144">VRM</text>` + wire(`M44 131V${y}H70M44 157V${gy}`);
    o += pp('pd-vrm', tag(8, 12, `전원 공급기 · ${v4 ? '4소자 모델' : '2소자 모델'}`, { anchor: 's' }));
    o += pp('pd-rv', el('R', 70, y, 60) + tag(100, y + 26, `R0 ${v.rv} mΩ`));
    o += pp('pd-lv', el('L', 130, y, 60) + tag(160, y + 50, `L ${v.lv} nH`));
    if (v4) {
      o += pp('pd-rflat', wire(`M130 ${y}V${y - 30}M190 ${y}V${y - 30}`) + el('R', 130, y - 30, 60) + tag(166, y - 47, `Rflat ${v.rflat} mΩ`));
      o += pp('pd-lout', el('L', 190, y, 72) + tag(234, y + 26, `Lout ${v.lout} nH`));
    }
    o += wire(`M${xr} ${y}H${pk ? xs0 : xi}M44 ${gy}H${xi}`) + gnd(150, gy);
    caps.forEach((c, i) => {
      const x = xc0 + i * SP;
      let g = `<rect class="hit" x="${x - 14}" y="${y - 34}" width="${SP - 4}" height="${gy - y + 40}"/>` + dot(x, y);
      g += el('C', x, y, 40, true) + el('R', x, y + 40, 44, true) + el('L', x, y + 84, 44, true);
      g += note(x + 13, y + 20, `${c.c} µF`, 's') + note(x + 13, y + 62, `ESR ${c.esr} mΩ`, 's') + note(x + 13, y + 106, `ESL ${c.esl} nH`, 's');
      g += tag(x + 8, y - 20, `× ${c.qty}개`);
      o += pp('pd-cap-' + i, g);
    });
    // 플레인
    o += dot(xp, y) + wire(`M${xp} ${y}V130M${xp} 159V${gy}`) + `<rect class="cu" x="${xp - 34}" y="130" width="68" height="5"/><rect class="cu" x="${xp - 34}" y="154" width="68" height="5"/>`;
    o += pp('pd-area', tag(xp + 10, 108, `플레인 면적 ${v.area} cm²`, { anchor: 's' }));
    o += pp('pd-d', dimV(xp + 44, 135, 154) + tag(xp + 54, 144.5, `두께 ${v.d} mm`, { anchor: 's' }));
    o += pp('pd-er', tag(xp + 54, 178, `εr ${v.er}`, { anchor: 's' }));
    // 소켓 · 패키지 · 칩 쪽 C
    if (pk) {
      o += note(xp, y - 14, '보드 노드');
      o += pp('pd-topo', `<text class="name" x="${xs0 + 60}" y="${y - 46}">소켓 · 패키지</text>`);
      o += pp('pd-rp', el('R', xs0, y, 60) + tag(xs0 + 28, y - 22, `${v.rp} mΩ`));
      o += pp('pd-lp', el('L', xs0 + 60, y, 60) + tag(xs0 + 94, y - 22, `${v.lp} nH`));
      o += wire(`M${xs0 + 120} ${y}H${xi}`) + dot(xd, y) + note(xd + 4, y - 14, '칩 노드');
      o += pp('pd-cd', el('C', xd, y, 52, true) + tag(xd - 14, y + 26, `칩 쪽 C ${v.cd} nF`, { anchor: 'e' }));
      o += pp('pd-rd', el('R', xd, y + 52, gy - y - 52, true) + tag(xd - 14, y + 90, `ESR ${v.rd} mΩ`, { anchor: 'e' }));
    } else o += pp('pd-topo', dot(xd, y)) + note(xd - 12, y - 14, '← 여기서 보는 |Z|', 'e');
    // 칩(부하 전류)
    o += note(xi, y - 34, '칩 (부하)');
    o += pp('pd-i', src(xi, 144, 'i') + wire(`M${xi} ${y}V131M${xi} 157V${gy}`) + tag(xi + 22, 144, `과도 전류 ΔI ${v.i} A`, { anchor: 's' }));
    o += pp('pd-v', tag(xi + 22, 96, `전원 전압 ${v.v} V`, { anchor: 's' }));
    o += pp('pd-rip', tag(xi + 22, 118, `허용 리플 ±${v.rip} %`, { anchor: 's' }));
    o += pp('pd-fmax', tag(xi + 22, 170, `관심 대역 ~ ${v.fmax} MHz`, { anchor: 's' }));
    o += note(44, gy + 30, `목표 임피던스 = 전원 전압 × 허용 리플 ÷ 과도 전류 = ${v.zt} mΩ   ·   플레인 C = ε0 · εr · 면적 ÷ 두께 = ${v.cpl} nF`, 's');
    // 부하 전류 설정 이름표(아래 줄)
    let tx = 44; const ty = gy + 58;
    const put = (p, text) => { const b = tagBox(tx, ty, text, 's'); o += pp(p, tag(tx, ty, text, { anchor: 's' })); tx += b.w + 8; };
    put('pd-prof', `부하 전류 모양: ${v.profText}`);
    if (v.prof !== 'pwl') { put('pd-i0', `대기 전류 ${v.i0} A`); put('pd-tr', `상승·하강 ${v.tr} ns`); }
    if (v.prof === 'train') { put('pd-fp', `반복 ${v.fp} MHz`); put('pd-duty', `듀티 ${v.duty} %`); }
    put('pd-tobs', `관찰 시간 ${v.tobs} µs`);
    return svg(W, H, o, 'PDN 등가 회로: 전원 공급기, 캐패시터 가지, 플레인, 소켓·패키지, 칩', Math.round(W * 0.8));
  }

  /* ---------- 6. EMI: 보드 · 케이블 · 안테나 ---------- */
  function emi(v) {
    const W = 790, H = 338, yb = 322, yt = 286;
    let o = `<rect class="pcb" x="30" y="52" width="310" height="130" rx="4"/>` + note(38, 64, 'PCB (위에서 본 모습)', 's');
    o += `<rect class="tl" x="60" y="94" width="44" height="56" rx="2"/><rect class="tl" x="266" y="94" width="44" height="56" rx="2"/>` + note(82, 122, '구동 IC') + note(288, 122, '부하');
    o += pp('em-area', `<rect class="area" x="104" y="106" width="162" height="32"/>` + wire('M104 106H266M266 138H104') + tag(185, 122, `루프 면적 ${v.area} cm²`));
    o += pp('em-i', ah(214, 106, 'r') + ah(156, 138, 'l') + tag(185, 82, `신호 전류 ${v.i} mA (피크)`)) + note(185, 152, '아래쪽 선 = 돌아오는 전류');
    o += `<path class="rad c1s" d="M170 46a16 16 0 0 1 30 0M160 40a26 26 0 0 1 50 0"/><text class="name c1" x="185" y="10">차동모드 방사 (루프)</text>`;
    o += pp('em-cab', `<path class="cable" d="M340 122H566"/>` + dimH(340, 566, 150, { ext: 126 }) + tag(453, 166, `케이블 길이 ${v.cab} m`));
    o += pp('em-icm', ah(430, 122, 'r') + ah(500, 122, 'r') + tag(453, 98, `공통모드 전류 ${v.icm} µA`));
    o += `<path class="rad c2s" d="M438 80a16 16 0 0 1 30 0M428 74a26 26 0 0 1 50 0"/><text class="name c2" x="453" y="44">공통모드 방사 (케이블)</text>`;
    o += wire('M724 60V184M706 72h36M710 86h28M714 100h20') + note(724, 196, '수신 안테나');
    o += pp('em-lim', dimH(185, 724, 218, { ext: 188 }) + tag(455, 234, `측정 거리 ${v.dist} m · ${v.lim}`));
    // 신호 전류 파형
    o += wire(`M40 ${yb}H70L84 ${yt}H150L164 ${yb}H230L244 ${yt}H310L324 ${yb}H360`);
    o += pp('em-f0', dimH(77, 237, yt - 14, { ext: yt + 14 }) + tag(157, yt - 30, `주기 = 1 ÷ 클록 주파수 (${v.f0} MHz → ${v.period})`));
    o += pp('em-duty', tag(117, (yb + yt) / 2, `듀티 ${v.duty} %`));
    o += pp('em-tr', dimH(310, 324, yb + 9) + tag(338, (yb + yt) / 2, `상승/하강 ${v.tr} ns`, { anchor: 's' }));
    o += note(452, (yb + yt) / 2, '← 신호 전류 파형 (사다리꼴로 근사)', 's');
    return svg(W, H, o, 'EMI 추정 구성: 보드의 신호 루프, 케이블, 수신 안테나, 클록 파형', 640);
  }

  /* ---------- 1. 스택업: 교과서·규격 문서 방식의 치수 정의 그림 ----------
   * 실제 비율이 아니라 "어느 치수가 어디인지"만 보여 준다(빗금 = 도체). 스트립라인은 B = H + T + H2 도 함께 표시한다.
   * v: { pfx, type:'ms'|'sl', n:1|2, w, s, h, h2, t, er, b } — 표시용 문자열. hr = H/(H+H2) (스트립라인에서 도체 위치) */
  function stackDef(v) {
    const p = v.pfx || 'st', sl = v.type === 'sl', pair = +v.n === 2;
    const bx0 = 170, bx1 = 620, xH = 580, W = 760, th = 30;
    const hid = 'pgh-' + p;
    const hat = (x, y, w, h) => `<rect class="hatbg" x="${x}" y="${y}" width="${w}" height="${h}"/><rect class="hatbox" x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#${hid})"/>`;
    const lead = (x1, y1, x2, y2) => { // 이름 → 대상 지시선(끝에 화살촉)
      const a = Math.atan2(y2 - y1, x2 - x1), s = 7, h = 3;
      const q = [[x2, y2], [x2 - s * Math.cos(a) + h * Math.sin(a), y2 - s * Math.sin(a) - h * Math.cos(a)], [x2 - s * Math.cos(a) - h * Math.sin(a), y2 - s * Math.sin(a) + h * Math.cos(a)]];
      return `<path class="lead" d="M${r(x1)} ${r(y1)}L${r(x2)} ${r(y2)}"/><path class="leadf" d="M${q.map((c) => r(c[0]) + ' ' + r(c[1])).join('L')}Z"/>`;
    };
    const mm = (s) => s + ' mm';
    const tr = pair ? [[265, 365], [425, 525]] : [[335, 455]];
    const xe = tr[tr.length - 1][1];
    let o = `<defs><pattern id="${hid}" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path class="hat" d="M0 0V7"/></pattern></defs>`;
    let H, yt, yb;
    if (!sl) {
      H = 222; yt = 62; yb = yt + th;
      const yd = 172; // 유전체 아랫면 = 접지면 윗면
      o += `<rect class="diel" x="${bx0}" y="${yb}" width="${bx1 - bx0}" height="${yd - yb}"/>` + hat(bx0, yd, bx1 - bx0, 24);
      tr.forEach((t) => { o += hat(t[0], yt, t[1] - t[0], th); });
      o += note(bx1 - 4, 40, '공기 (Er = 1)', 'e');
      o += note(160, 44, '트레이스 (TRACE)', 'e') + lead(164, 47, tr[0][0] - 3, yt + th / 2);
      o += note(160, yd + 12, '접지면 (GROUND PLANE)', 'e') + lead(163, yd + 12, bx0 - 1, yd + 12);
      o += pp(p + '-er', tag(bx0 + 12, (yb + yd) / 2, '유전체 (DIELECTRIC) · Er ' + v.er, { anchor: 's' }));
      o += pp(p + '-h', `<path class="ext" d="M${xH - 8} ${yb}H${xH + 8}M${xH - 8} ${yd}H${xH + 8}"/>` + dimV(xH, yb, yd) + tag(xH - 8, (yb + yd) / 2, 'H ' + mm(v.h), { anchor: 'e' }));
    } else {
      H = 270;
      const y0 = 54, y1 = 222, free = y1 - y0 - th; // 유전체: y0..y1
      const hr = Math.max(0.4, Math.min(0.6, isFinite(v.hr) ? v.hr : 0.5));
      yb = Math.round(y1 - free * hr); yt = yb - th;
      o += hat(bx0, y0 - 24, bx1 - bx0, 24) + `<rect class="diel" x="${bx0}" y="${y0}" width="${bx1 - bx0}" height="${y1 - y0}"/>` + hat(bx0, y1, bx1 - bx0, 24);
      tr.forEach((t) => { o += hat(t[0], yt, t[1] - t[0], th); });
      o += note(84, 124, '접지·전원면') + note(84, 139, '(GROUND,') + note(84, 153, 'POWER PLANES)');
      o += lead(120, 114, bx0 + 34, y0 - 10) + lead(120, 163, bx0 + 34, y1 + 10);
      const cx = (tr[0][0] + tr[0][1]) / 2;
      o += note(cx, yb + 33, '매립 트레이스 (EMBEDDED TRACE)') + lead(cx, yb + 25, cx, yb + 2);
      o += pp(p + '-er', tag(bx0 + 12, y0 + 16, '유전체 · Er ' + v.er, { anchor: 's' }));
      o += pp(p + '-h2', `<path class="ext" d="M${xe + 3} ${yt}H${xH + 8}"/>` + dimV(xH, y0, yt) + tag(xH - 8, (y0 + yt) / 2, 'H2 ' + mm(v.h2), { anchor: 'e' }));
      o += pp(p + '-h', `<path class="ext" d="M${xe + 3} ${yb}H${xH + 8}"/>` + dimV(xH, yb, y1) + tag(xH - 8, (yb + y1) / 2, 'H ' + mm(v.h), { anchor: 'e' }));
      // B: 두 기준면 사이 전체 간격 — 판 바깥 오른쪽에
      const xB = 648;
      o += pp(`${p}-h ${p}-t ${p}-h2`, `<path class="ext" d="M${bx1 + 3} ${y0}H${xB + 8}M${bx1 + 3} ${y1}H${xB + 8}"/>` + dimV(xB, y0, y1) + tag(xB + 8, (y0 + y1) / 2 - 10, 'B ' + mm(v.b), { anchor: 's' }) + note(xB + 10, (y0 + y1) / 2 + 12, '= H + T + H2', 's'));
    }
    // W · S: 도체 위쪽
    o += pp(p + '-w', dimH(tr[0][0], tr[0][1], yt - 10, { ext: yt - 2 }) + tag((tr[0][0] + tr[0][1]) / 2, yt - 27, 'W ' + mm(v.w)));
    if (pair) o += pp(p + '-s', dimH(tr[0][1], tr[1][0], yt - 10, { ext: yt - 2 }) + tag((tr[0][1] + tr[1][0]) / 2, yt - 27, 'S ' + mm(v.s)));
    // T: 마지막 도체 오른쪽
    o += pp(p + '-t', dimV(xe + 18, yt, yb, { ext: xe + 3 }) + tag(xe + 27, (yt + yb) / 2, 'T ' + mm(v.t), { anchor: 's' }));
    return svg(W, H, o, (sl ? '스트립라인' : '마이크로스트립') + ' 단면의 치수 정의', 600);
  }

  window.PG = { esc, tagBox, tag, note, pp, dimH, dimV, ah, channel, xtalkTop, reflect, pdn, emi, stackDef };
})();

/* ADS Study Lab — 실습실 6종 */
(function () {
  'use strict';
  const E = window.ENG, P = window.PLOT;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const STORE = {
    get(k, d) { try { const v = localStorage.getItem('adslab.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('adslab.' + k, JSON.stringify(v)); } catch (e) { /* 저장 불가 환경에서는 무시 */ } },
  };
  window.STORE = STORE;
  const LAST = {};
  const fx = (v, d) => (isFinite(v) ? v.toFixed(d == null ? 2 : d) : '–');
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const near = (a, b, tol) => Math.abs(a - b) <= (tol == null ? 1e-6 : tol);

  /* ---------- 입력 컨트롤 ---------- */
  const showAttr = (o) => (o && o.show ? ` data-show="${o.show}"` : '');
  const fld = (id, label, val, unit, o) => {
    o = o || {};
    return `<label class="fld"${showAttr(o)}><span class="fl">${label}</span><span class="inp"><input type="number" id="${id}" value="${val}" step="${o.step || 'any'}"${o.min != null ? ` min="${o.min}"` : ''} inputmode="decimal">${unit ? `<i>${unit}</i>` : ''}</span></label>`;
  };
  const sel = (id, label, opts, val, o) =>
    `<label class="fld"${showAttr(o)}><span class="fl">${label}</span><span class="inp"><select id="${id}">${opts.map(([v, t]) => `<option value="${v}"${v === val ? ' selected' : ''}>${t}</option>`).join('')}</select></span></label>`;
  const chk = (id, label, on, o) =>
    `<label class="fld chk"${showAttr(o)}><input type="checkbox" id="${id}"${on ? ' checked' : ''}><span>${label}</span></label>`;
  const val = (id) => { const el = $('#' + id); return el.type === 'checkbox' ? el.checked : el.tagName === 'SELECT' ? el.value : parseFloat(el.value); };
  const raw = (id) => { const el = $('#' + id); return !el ? '' : el.type === 'checkbox' ? el.checked : el.value; };
  const selText = (id) => { const el = $('#' + id); return el && el.selectedOptions && el.selectedOptions[0] ? el.selectedOptions[0].textContent : ''; };
  const setVal = (id, v) => { const el = $('#' + id); if (el.type === 'checkbox') el.checked = !!v; else el.value = v; };
  function updateShow(root) {
    $$('[data-show]', root).forEach((el) => {
      const ok = el.dataset.show.split('&').every((cond) => {
        const [id, vals] = cond.split('=');
        return vals.split('|').includes(String(val(id)));
      });
      el.hidden = !ok;
    });
  }
  function metrics(el, rows) {
    el.innerHTML = rows.filter(Boolean).map((r) =>
      `<div class="metric${r[4] ? ' ' + r[4] : ''}"><span class="ml">${r[0]}</span><span class="mv">${r[1]}<i>${r[2] || ''}</i></span>${r[3] ? `<span class="mn">${r[3]}</span>` : ''}</div>`).join('');
  }
  function saveForm(key) {
    const o = {};
    $$('#f-' + key + ' input[id], #f-' + key + ' select[id]').forEach((el) => { o[el.id] = el.type === 'checkbox' ? el.checked : el.value; });
    STORE.set('form.' + key, o);
  }
  function loadForm(key) {
    const o = STORE.get('form.' + key, null);
    if (!o) return;
    for (const id in o) { const el = document.getElementById(id); if (el) { if (el.type === 'checkbox') el.checked = !!o[id]; else el.value = o[id]; } }
  }
  const hex2rgb = (h) => { h = h.replace('#', ''); if (h.length === 3) h = h.split('').map((c) => c + c).join(''); const n = parseInt(h, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };

  /* ---------- 단면 + 전위 분포 그리기 ---------- */
  function drawXsec(cv, g, r, mode) {
    cv._xsec = { g, r, mode };
    const gr = r.grid, xs = gr.xs, ys = gr.ys, nx = gr.nx, V = r.V;
    const xa = xs[gr.ix1], xb = xs[gr.ix1 + gr.n * gr.nw + gr.ns];
    const yT0 = ys[gr.nh], yT1 = ys[gr.nh + gr.nt];
    const padX = Math.max(2.2 * yT0, 0.3 * (xb - xa));
    const x0 = xa - padX, x1 = xb + padX;
    const W = cv.clientWidth; if (!W) return;
    // 열린 구조는 도체 위 공기를 치수 이름표가 들어갈 만큼(화면에서 약 74px) 보여 준다
    const yTop = gr.sl ? ys[gr.ny - 1] : Math.min(ys[gr.ny - 1], yT1 + Math.max(1.8 * yT0, 0.12 * (x1 - x0), 74 * (x1 - x0) / W));
    const vw = x1 - x0, vh = yTop;
    const H = clamp(Math.round(W * vh / vw) + 34, 150, 330);
    cv.style.height = H + 'px';
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const sc = Math.min(W / vw, (H - 34) / vh);
    const ox = (W - vw * sc) / 2, oy = H - 14;
    const X = (x) => ox + (x - x0) * sc, Y = (y) => oy - y * sc;
    const hot = hex2rgb(P.css('--s2')), cold = hex2rgb(P.css('--s1'));
    const copper = P.css('--copper'), ink = P.css('--ink'), muted = P.css('--muted');
    const total = xs[nx - 1];
    const locate = (arr, n, x) => { // 구간 인덱스와 보간 비율
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arr[mid] <= x) lo = mid; else hi = mid; }
      return [lo, clamp((x - arr[lo]) / (arr[hi] - arr[lo]), 0, 1)];
    };
    const B = 3, cols = [], mcols = [];
    for (let px = Math.floor(X(x0)); px < X(x1); px += B) {
      const x = x0 + (px + B / 2 - ox) / sc;
      cols.push([px, locate(xs, nx, x)]); mcols.push(locate(xs, nx, total - x));
    }
    const samp = (ci, cj) => {
      const k = cj[0] * nx + ci[0], fxv = ci[1], fyv = cj[1];
      return (V[k] * (1 - fxv) + V[k + 1] * fxv) * (1 - fyv) + (V[k + nx] * (1 - fxv) + V[k + nx + 1] * fxv) * fyv;
    };
    for (let py = Math.floor(Y(yTop)); py < oy; py += B) {
      const y = (oy - (py + B / 2)) / sc;
      if (y < 0 || y > yTop) continue;
      const cj = locate(ys, gr.ny, y);
      for (let c = 0; c < cols.length; c++) {
        let q = samp(cols[c][1], cj);
        if (mode === 'odd') q -= samp(mcols[c], cj); else if (mode === 'even') q += samp(mcols[c], cj);
        q = Math.round(q * 12) / 12;
        if (Math.abs(q) < 0.04) continue;
        const col = q > 0 ? hot : cold;
        ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${Math.min(1, Math.abs(q)) * 0.8})`;
        ctx.fillRect(cols[c][0], py, B, B);
      }
    }
    // 유전체 경계와 접지면
    ctx.font = '11px ' + P.css('--font-mono'); ctx.textBaseline = 'middle';
    if (!gr.sl) {
      ctx.strokeStyle = muted; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(X(x0), Y(yT0)); ctx.lineTo(X(x1), Y(yT0)); ctx.stroke(); ctx.setLineDash([]);
      if (gr.nmask) {
        ctx.fillStyle = P.css('--accent'); ctx.globalAlpha = 0.18;
        ctx.fillRect(X(x0), Y(ys[gr.nh + gr.nt + gr.nmask]), (x1 - x0) * sc, (ys[gr.nh + gr.nt + gr.nmask] - yT0) * sc); ctx.globalAlpha = 1;
      }
      ctx.fillStyle = muted; ctx.textAlign = 'left';
      ctx.fillText('공기 (εr = 1)', X(x0) + 6, Y(yTop) + 10);
    }
    ctx.fillStyle = copper;
    ctx.fillRect(X(x0), oy, (x1 - x0) * sc, 7);
    if (gr.sl) ctx.fillRect(X(x0), Y(yTop) - 7, (x1 - x0) * sc, 7);
    ctx.fillStyle = muted; ctx.textAlign = 'right';
    ctx.fillText('GND', X(x1) - 4, oy + 3.5 > H - 6 ? H - 6 : oy + 3.5);
    // 도체
    const cond = (i0, n, label) => {
      const cx = X(xs[i0]), cw = (xs[i0 + n] - xs[i0]) * sc, chh = Math.max(2.5, (yT1 - yT0) * sc);
      ctx.fillStyle = copper; ctx.fillRect(cx, Y(yT0) - chh, cw, chh);
      ctx.strokeStyle = ink; ctx.lineWidth = 1; ctx.strokeRect(cx + 0.5, Y(yT0) - chh + 0.5, cw - 1, chh - 1);
      ctx.fillStyle = ink; ctx.textAlign = 'center';
      ctx.fillText(label, cx + cw / 2, Y(yT0) - chh - 9);
    };
    const lab1 = mode === 'even' || mode === 'odd' ? '+1 V' : '1 V';
    cond(gr.ix1, gr.nw, gr.n === 2 ? lab1 : '1 V');
    if (gr.n === 2) {
      cond(gr.ix1 + gr.nw + gr.ns, gr.nw, mode === 'odd' ? '−1 V' : mode === 'even' ? '+1 V' : '0 V');
      if (gr.ng) cond(gr.ix1 + gr.nw + (gr.ns - gr.ng) / 2, gr.ng, '가드');
    }
    drawDims(cv, g, gr, { W, H, X, Y, oy, yT0, yT1, yTop, x0, x1 });
  }
  /* 단면 위에 입력 치수(W · S · H · T · Er …)를 겹쳐 그린다. 이름표는 입력 칸과 연결된다. */
  function drawDims(cv, g, gr, m) {
    const ov = cv.parentNode && cv.parentNode.querySelector('svg.xov'); if (!ov) return;
    const G = window.PG, pfx = cv.id.split('-')[0], xs = gr.xs, ys = gr.ys, { W, H, X, Y, oy } = m;
    const mm = (v) => P.trim(v, 4) + (W < 480 ? '' : ' mm'); // 좁은 화면에서는 단위를 줄인다(모두 mm)
    const trBot = Y(m.yT0), trTop = trBot - Math.max(2.5, trBot - Y(m.yT1));
    const c1 = X(xs[gr.ix1]), c1e = X(xs[gr.ix1 + gr.nw]), cL = X(xs[gr.ix1 + gr.n * gr.nw + gr.ns]);
    const boxes = [];
    let o = '';
    const keep = (x, y, w, h) => boxes.push({ x0: x - w / 2, y0: y - h / 2, w, h });
    const put = (p, body, x, y, text, anchor, dir) => { // 이름표가 서로 겹치면 dir 방향으로 한 줄씩 옮긴다
      let b = G.tagBox(x, y, text, anchor);
      const dx = Math.max(0, 3 - b.x0) - Math.max(0, b.x0 + b.w - (W - 3)); x += dx; b.x0 += dx;
      for (let k = 0; k < 5 && boxes.some((q) => b.x0 < q.x0 + q.w + 3 && q.x0 < b.x0 + b.w + 3 && b.y0 < q.y0 + q.h + 2 && q.y0 < b.y0 + b.h + 2); k++) { y += dir * 20; b.y0 += dir * 20; }
      boxes.push(b); o += G.pp(pfx + '-' + p, body + G.tag(x, y, text, { anchor }));
    };
    // 도체 위의 전압 글자 자리는 비워 둔다
    keep((c1 + c1e) / 2, trTop - 9, 34, 14);
    if (gr.n === 2) keep((X(xs[gr.ix1 + gr.nw + gr.ns]) + cL) / 2, trTop - 9, 34, 14);
    // Er: 유전체 왼쪽 아래 — 가장 먼저 놓아 다른 이름표에 밀려 유전체 밖으로 나가지 않게 한다
    put('er', '', X(m.x0) + 6, oy - 13, '유전체 Er ' + g.er, 's', -1);
    // W: 첫 도체 위(공간이 없으면 아래)
    const roomUp = trTop - Y(m.yTop);
    if (roomUp > 50) put('w', G.dimH(c1, c1e, trTop - 24, { ext: trTop - 2 }), (c1 + c1e) / 2, trTop - 38, 'W ' + mm(g.w), 'm', -1);
    else put('w', G.dimH(c1, c1e, trBot + 14, { ext: trBot + 2 }), (c1 + c1e) / 2, trBot + 28, 'W ' + mm(g.w), 'm', 1);
    if (gr.n === 2) {
      const g1 = c1e, g2 = X(xs[gr.ix1 + gr.nw + gr.ns]);
      if (gr.ng) {
        const ga = X(xs[gr.ix1 + gr.nw + (gr.ns - gr.ng) / 2]), gb = X(xs[gr.ix1 + gr.nw + (gr.ns - gr.ng) / 2 + gr.ng]);
        keep((ga + gb) / 2, trTop - 9, 30, 14);
        put('gw', G.dimH(ga, gb, trTop - 24, { ext: trTop - 2 }), (ga + gb) / 2, trTop - 38, '가드 ' + mm(g.guardW), 'm', -1);
      }
      // S: 두 도체 사이, 도체 아래쪽에
      if (oy - trBot > 44) put('s', G.dimH(g1, g2, trBot + 14, { ext: trBot + 2 }), (g1 + g2) / 2, trBot + 28, 'S ' + mm(g.s), 'm', 1);
      else put('s', G.dimH(g1, g2, trTop - 46, { ext: trTop - 2 }), (g1 + g2) / 2, trTop - 60, 'S ' + mm(g.s), 'm', -1);
    }
    // H(· H2 · 마스크): 마지막 도체 오른쪽에 세로로
    const xH = Math.max(cL + 12, Math.min(cL + 46, X(m.x1) - 84));
    put('h', G.dimV(xH, trBot, oy), xH + 8, (trBot + oy) / 2, 'H ' + mm(g.h), 's', -1);
    if (gr.sl) put('h2', G.dimV(xH, Y(m.yTop), trTop), xH + 8, (Y(m.yTop) + trTop) / 2, 'H2 ' + mm(g.h2), 's', 1);
    else if (gr.nmask) { const ym = Y(ys[gr.nh + gr.nt + gr.nmask]); put('mask', G.dimV(xH, ym, trTop), xH + 8, ym - 4, '마스크 ' + mm(g.maskT), 's', -1); }
    // T: 첫 도체 왼쪽
    put('t', G.dimV(c1 - 12, trTop, trBot), c1 - 22, (trTop + trBot) / 2, 'T ' + mm(g.t), 'e', -1);
    ov.setAttribute('viewBox', `0 0 ${W} ${H}`); ov.style.height = H + 'px';
    ov.innerHTML = o;
    applyHl(pfx === 'st' ? 'stackup' : 'xtalk');
  }
  function redrawXsecs() { $$('canvas.xsec').forEach((cv) => { if (cv._xsec && cv.clientWidth) drawXsec(cv, cv._xsec.g, cv._xsec.r, cv._xsec.mode); }); }
  let rz = null;
  window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(redrawXsecs, 100); });
  new MutationObserver(redrawXsecs).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (window.matchMedia) { const mq = window.matchMedia('(prefers-color-scheme: dark)'); if (mq.addEventListener) mq.addEventListener('change', redrawXsecs); }

  const geomFields = (p, pairOnly, w0) => [
    sel(p + '-type', '구조', [['ms', '마이크로스트립 (외층)'], ['sl', '스트립라인 (내층)']], 'ms'),
    pairOnly ? '' : sel(p + '-n', '트레이스', [['1', '단일 선로'], ['2', '결합 쌍 (차동/인접 선로)']], '1'),
    fld(p + '-w', '폭 W', w0 || 0.35, 'mm', { min: 0.01 }),
    fld(p + '-s', '간격 S', 0.35, 'mm', { min: 0.01, show: pairOnly ? '' : p + '-n=2' }).replace(' data-show=""', ''),
    fld(p + '-h', '유전체 두께 H', 0.2, 'mm', { min: 0.01 }),
    fld(p + '-h2', '위쪽 유전체 H2', 0.2, 'mm', { min: 0.01, show: p + '-type=sl' }),
    fld(p + '-t', '동박 두께 T', 0.035, 'mm', { min: 0 }),
    fld(p + '-er', '비유전율 Er (εr)', 4.3, '', { min: 1 }),
  ].join('');
  const xsecBox = (id) => `<div class="xwrap"><canvas class="xsec" id="${id}"></canvas><svg class="pg xov" aria-hidden="true"></svg></div>`;
  // ADS 대응표에서 함께 쓰는 줄 (pfx = 'st' 또는 'xt')
  const geomMap = (p, g) => [
    ['폭 W', 'MLIN · MCLIN (스트립라인은 SLIN · SCLIN) 의 <b>W</b>', '같습니다. LineCalc에서는 Physical 칸의 W입니다.', p + '-w'],
    g.n === 2 ? ['간격 S', 'MCLIN · SCLIN 의 <b>S</b>', '같습니다. 두 도체의 마주 보는 가장자리 사이 거리입니다(중심 사이 거리가 아닙니다).', p + '-s'] : null,
    g.type === 'ms'
      ? ['유전체 두께 H', 'MSUB 의 <b>H</b>', '같습니다. 접지면에서 도체 아랫면까지의 높이입니다.', p + '-h']
      : ['유전체 두께 H · 위쪽 유전체 H2', 'SSUB 의 <b>B</b>', `<b>다릅니다.</b> ADS는 두 접지면 사이의 전체 간격 B 하나만 받습니다. 지금 값으로는 B = H + T + H2 = ${P.trim(g.h + g.t + g.h2, 4)} mm. SLIN · SCLIN은 도체가 한가운데 있는 구조이므로 H = H2일 때만 이 실습과 같은 구조가 됩니다(한쪽으로 치우친 구조는 SLINO).`, p + '-h ' + p + '-h2'],
    ['동박 두께 T', 'MSUB · SSUB 의 <b>T</b>', '같습니다. ADS에서는 단위를 붙여 적습니다(예: 35 um).', p + '-t'],
    ['비유전율 Er', 'MSUB · SSUB 의 <b>Er</b>', '같습니다.', p + '-er'],
  ];
  const readGeom = (p, n) => ({
    type: val(p + '-type'), n: n || parseInt(val(p + '-n'), 10), w: val(p + '-w'), s: val(p + '-s'), h: val(p + '-h'),
    h2: val(p + '-h2'), t: val(p + '-t'), er: val(p + '-er'),
  });
  const gridNote = (r) => {
    const g = r.grid, notes = [`격자 ${g.nx}×${g.ny}`, `셀 ${fx(g.d * 1000, 1)} µm`];
    if (g.thinLost) notes.push('동박이 격자보다 얇아 두께 0으로 근사');
    if (g.guardLost) notes.push('가드가 들어갈 간격이 부족해 무시됨');
    return notes.join(' · ');
  };

  /* ---------- 임피던스 간이식: 교과서·규격 문서의 치수 그림 옆에 함께 실리는 IPC-2141 계열 식 ----------
   * 지금 입력값을 식에 넣은 계산 과정과, 필드솔버 결과와의 차이 · 식의 적용 범위를 보여 준다. */
  const mfrac = (a, b) => `<span class="frac"><span>${a}</span><span>${b}</span></span>`;
  const msqrt = (a) => `<span class="sqrt">√<span>${a}</span></span>`;
  const mpar = (a) => `<span class="par">(</span>${a}<span class="par">)</span>`;
  const mvar = (sym, id) => `<var data-p="${id}">${sym}</var>`;
  function stackFormula() {
    const g = readGeom('st'), sl = g.type === 'sl', pair = g.n === 2;
    if (![g.w, g.h, g.t, g.er].every(isFinite) || (sl && !isFinite(g.h2)) || (pair && !isFinite(g.s))) throw new Error('입력 중');
    const T4 = (v) => P.trim(v, 4), b = g.h + g.t + g.h2, den = 0.8 * g.w + g.t;
    const W = mvar('W', 'st-w'), H = mvar('H', 'st-h'), Tt = mvar('T', 'st-t'), Er = mvar('Er', 'st-er'), S = mvar('S', 'st-s'), B = mvar('B', 'st-h st-t st-h2');
    const Z0 = 'Z<sub>0</sub>', Zd = 'Z<sub>diff</sub>';
    const z0 = sl ? 60 / Math.sqrt(g.er) * Math.log(1.9 * b / den) : 87 / Math.sqrt(g.er + 1.41) * Math.log(5.98 * g.h / den);
    let h = '<div class="fx">';
    if (sl) h += `<div class="fxrow sub"><span>${B} = ${H} + ${Tt} + ${mvar('H2', 'st-h2')} = ${T4(g.h)} + ${T4(g.t)} + ${T4(g.h2)} = <b>${T4(b)} mm</b></span><span class="fxn">두 기준면 사이의 전체 간격</span></div>`;
    h += `<div class="fxrow"><span>${Z0} =</span>${sl ? mfrac('60', msqrt(Er)) : mfrac('87', msqrt(`${Er} + 1.41`))}<span>· ln</span>${mpar(mfrac(sl ? `1.9 · ${B}` : `5.98 · ${H}`, `0.8 · ${W} + ${Tt}`))}</div>`;
    h += `<div class="fxrow sub"><span>=</span>${sl ? mfrac('60', msqrt(T4(g.er))) : mfrac('87', msqrt(`${T4(g.er)} + 1.41`))}<span>· ln</span>${mpar(mfrac(sl ? `1.9 × ${T4(b)}` : `5.98 × ${T4(g.h)}`, `0.8 × ${T4(g.w)} + ${T4(g.t)}`))}<span>= <b class="res">${fx(z0, 1)} Ω</b></span></div>`;
    let zd = NaN;
    if (pair) {
      const k = sl ? '0.347' : '0.48', a = sl ? '2.9' : '0.96', hb = sl ? b : g.h;
      zd = 2 * z0 * (1 - (+k) * Math.exp(-(+a) * g.s / hb));
      h += `<div class="fxrow"><span>${Zd} ≈ 2 · ${Z0} ·</span>${mpar(`<span>1 − ${k} · e<sup>−${a} · ${S} / ${sl ? B : H}</sup></span>`)}</div>`;
      h += `<div class="fxrow sub"><span>= 2 × ${fx(z0, 1)} ×</span>${mpar(`<span>1 − ${k} × e<sup>−${a} × ${T4(g.s)} / ${T4(hb)}</sup></span>`)}<span>= <b class="res">${fx(zd, 1)} Ω</b></span></div>`;
    }
    h += '</div>';
    // 필드솔버와 비교: 마지막으로 해석한 입력이 지금 입력과 같을 때만 숫자를 보여 준다
    const L = LAST.stackup, mask = sl ? 0 : val('st-mask');
    const fresh = !!L && ['type', 'n', 'w', 'h', 't', 'er'].every((k) => L.g[k] === g[k]) && (!pair || L.g.s === g.s) && (!sl || L.g.h2 === g.h2) && (L.g.maskT || 0) === (mask || 0);
    const ref = fresh ? (pair ? L.r.zdiff : L.r.z0) : NaN;
    const diff = (v) => (isFinite(ref) && isFinite(v) ? (v >= ref ? '+' : '−') + fx(Math.abs(v / ref - 1) * 100, 1) + ' %' : '–');
    const rows = [];
    if (pair) rows.push(['차동 간이식 (위 식)', zd]);
    else {
      const f = sl ? E.striplineFormula(g.w, b, g.t, g.er) : E.microstripFormula(g.w, g.h, g.t, g.er);
      rows.push(['그림과 함께 실리는 간이식 (위 식)', z0], [sl ? '더 정밀한 근사식 (Wheeler)' : '더 정밀한 근사식 (Hammerstad)', f.z0]);
    }
    h += `<div class="tablewrap"><table class="data fxcmp"><tr><th>계산 방법</th><th>${pair ? Zd : Z0}</th><th>필드솔버와의 차이</th></tr>` +
      rows.map((r) => `<tr><td>${r[0]}</td><td>${fx(r[1], 1)} Ω</td><td>${diff(r[1])}</td></tr>`).join('') +
      `<tr><td>이 실습의 2D 필드솔버</td><td>${isFinite(ref) ? fx(ref, 1) + ' Ω' : '해석 실행(F7) 후 표시'}</td><td>${isFinite(ref) ? '기준' : '–'}</td></tr></table></div>`;
    // 식의 적용 범위
    const li = (ok, text) => `<li class="${ok ? 'ok' : 'bad'}"><b>${ok ? '범위 안' : '범위 밖'}</b>${text}</li>`;
    const chk = [];
    if (sl) {
      chk.push(li(g.w / (b - g.t) < 0.35, `${W} / (${B} − ${Tt}) = ${fx(g.w / (b - g.t), 2)} — 이 식은 0.35보다 작을 때 씁니다.`),
        li(g.t / b < 0.25, `${Tt} / ${B} = ${fx(g.t / b, 3)} — 0.25보다 작아야 합니다.`),
        li(Math.abs(g.h - g.h2) <= 1e-9 * (g.h + g.h2), Math.abs(g.h - g.h2) <= 1e-9 * (g.h + g.h2) ? `${H} = ${mvar('H2', 'st-h2')} — 선로가 두 기준면의 한가운데 있습니다(이 식의 전제).` : `${H} ≠ ${mvar('H2', 'st-h2')} — 이 식은 선로가 두 기준면의 한가운데 있을 때의 식입니다. 치우친 구조에는 맞지 않습니다.`));
    } else {
      chk.push(li(g.w / g.h > 0.1 && g.w / g.h < 2, `${W} / ${H} = ${fx(g.w / g.h, 2)} — 이 식은 0.1 ~ 2.0에서 씁니다.`),
        li(z0 >= 50 && z0 <= 100, `${Z0} = ${fx(z0, 1)} Ω — 이 식은 50 ~ 100 Ω 구간에서 가장 잘 맞습니다.`));
      if (mask > 0) chk.push(li(false, `솔더마스크 ${T4(mask)} mm — 이 식에는 솔더마스크가 들어가지 않습니다. 필드솔버 값에는 들어가 있습니다.`));
    }
    chk.push(li(g.er > 1 && g.er < 15, `${Er} = ${T4(g.er)} — 1 ~ 15에서 씁니다.`));
    h += `<ul class="fxchk">${chk.join('')}</ul>`;
    h += `<p class="cap">위 식은 IPC-2141 계열의 간이식으로, 반도체 회사 응용 노트(예: Analog Devices MT-094)나 PCB 설계 자료의 치수 그림 옆에 함께 실리는 형태입니다. 해석 결과에 곡선을 맞춰 만든 어림식이라 범위 안에서도 몇 %는 다르게 나오고, 범위 밖에서는 차이가 크게 벌어집니다.${pair ? ' 차동 간이식은 그보다 더 거친 어림값이므로 대략적인 확인용으로만 쓰세요.' : ''} 이 실습의 값은 단면을 직접 푼 결과입니다. 식의 글자에 마우스를 올리면 그림과 입력 칸에서 같은 치수가 강조됩니다.</p>`;
    return h;
  }

  /* =================================================================
   * 1. 스택업 · 임피던스
   * ================================================================= */
  const LABS = {};
  LABS.stackup = {
    no: 1, title: '스택업 · 임피던스 설계', ads: 'LineCalc, Controlled Impedance Line Designer(CILD)',
    lead: '단면 치수를 정하면 2D 필드솔버가 단위 길이당 L·C 행렬을 풀어 임피던스를 계산합니다. 색으로 칠해진 전위 분포에서 전기장이 어디에 몰리는지 함께 보세요.',
    controls: () => geomFields('st', false, 0.25) +
      fld('st-mask', '솔더마스크 두께', 0, 'mm', { min: 0, show: 'st-type=ms' }) +
      sel('st-mode', '전위 표시', [['single', '한 선만 1 V'], ['odd', '홀수 모드 (+1 / −1)'], ['even', '짝수 모드 (+1 / +1)']], 'single', { show: 'st-n=2' }) +
      `<div class="subrow"><label class="fld"><span class="fl">목표 임피던스</span><span class="inp"><input type="number" id="st-target" value="50" step="any"><i>Ω</i></span></label><button type="button" class="ghost" id="st-fit">폭 자동 찾기</button></div>`,
    results: `<div class="card"><h3>단면과 전위 분포 — 입력 치수의 위치</h3>${xsecBox('st-xsec')}<p class="cap" id="st-grid"></p><p class="cap">입력 칸을 선택하거나 마우스를 올리면 그림에서 그 치수가 강조됩니다. 그림의 이름표를 누르면 해당 입력 칸으로 갑니다. 그림은 실제 비율입니다.</p></div>
      <div class="card"><h3>해석 결과</h3><div class="metrics" id="st-out"></div></div>`,
    tips: ['폭 W를 두 배로 늘리면 Z0는 얼마나 내려갑니까? 절반이 되지는 않습니다.', 'H를 줄이면(기준면에 가까이) Z0와 결합 계수 Kb가 함께 내려갑니다.',
      '결합 쌍에서 S를 좁히면 Zdiff는 내려가고 Zeven은 올라갑니다. 홀수·짝수 모드 전위를 번갈아 보세요.', '스트립라인은 홀수·짝수 모드의 εeff가 같습니다. 마이크로스트립은 다릅니다. 이 차이가 FEXT의 원인입니다.'],
    recipe: ['Schematic 창에서 <b>Tools &gt; LineCalc &gt; Start LineCalc</b>. Type에서 MLIN(단일) 또는 MCLIN(결합)을 고릅니다.',
      'Substrate Parameters에 Er, H, T, TanD를 이 실습의 값과 같게 넣습니다. Freq는 관심 주파수(예: 1 GHz).',
      'Physical의 W(및 S)를 넣고 <b>Analyze ▲</b>를 누르면 Z0(또는 ZE/ZO)와 전기적 길이가 나옵니다. 반대로 Electrical에 Z0를 넣고 <b>Synthesize ▼</b>를 누르면 폭을 구해 줍니다.',
      '실제 다층 스택업은 <b>Tools &gt; Controlled Impedance Line Designer</b>에서 substrate(.subst)를 불러와 같은 방식으로 폭·간격을 스윕합니다.',
      '이 실습 결과와 LineCalc 값이 1~3% 안에서 일치하는지 비교해 보세요. 차이가 크면 두께 T와 솔더마스크 조건을 먼저 의심합니다.'],
    guideTitle: '치수 정의 — 교과서·규격 문서의 그림과 같은 방식',
    guide() {
      const g = readGeom('st');
      if (![g.w, g.h, g.t, g.er].every(isFinite) || (g.type === 'sl' && !isFinite(g.h2))) throw new Error('입력 중');
      return PG.stackDef({ pfx: 'st', type: g.type, n: g.n, w: raw('st-w'), s: raw('st-s'), h: raw('st-h'), h2: raw('st-h2'), t: raw('st-t'), er: raw('st-er'), b: P.trim(g.h + g.t + g.h2, 4), hr: g.h / (g.h + g.h2) }) +
        '<p class="cap pgnote">빗금 친 곳이 도체입니다. 이 그림은 치수가 어디인지 보여 주는 약도이고, 실제 비율의 단면은 아래 “단면과 전위 분포”에 있습니다.</p>';
    },
    formulaTitle: '임피던스 식 — 위 그림의 치수를 식에 넣으면',
    formula: () => stackFormula(),
    adsmap() {
      const g = readGeom('st');
      return geomMap('st', g).concat([
        g.type === 'ms' ? ['솔더마스크 두께', '(MSUB에 없음)', '<b>다릅니다.</b> MSUB · MLIN 모델에는 솔더마스크 칸이 없습니다. LineCalc와 비교할 때는 0으로 두세요. 마스크까지 넣으려면 다층 substrate 정의에서 도체 위에 유전체 층을 하나 더 둡니다.', 'st-mask'] : null,
        g.n === 2 ? ['전위 표시 (홀수 · 짝수 모드)', '(입력 칸 없음)', '그림을 바꿔 보는 선택일 뿐 계산 결과는 같습니다. 결과의 Zodd · Zeven이 LineCalc MCLIN의 <b>ZO · ZE</b>입니다.', 'st-mode'] : null,
        ['목표 임피던스 · 폭 자동 찾기', 'LineCalc 의 <b>Synthesize</b>', 'Electrical 칸에 Z0를 적고 Synthesize를 누르는 것과 같은 일입니다. “해석 실행”은 Analyze에 해당합니다.', 'st-target'],
        ['(입력 칸 없음)', 'MSUB 의 TanD · Cond · Rough · Hu', '이 실습의 임피던스는 손실이 없는 정전계 해석이라 받지 않습니다. Hu(덮개 높이)는 ADS 기본값처럼 덮개가 없는 열린 구조로 둔 것과 같습니다.'],
        ['(입력 칸 없음)', 'LineCalc 의 Freq · L', '이 실습의 결과는 주파수와 무관한 저주파(준정적) 값입니다. LineCalc는 Freq에 따라 Z0와 K_Eff가 조금 달라지므로 1 GHz 안팎에서 비교하세요. 결과의 εeff가 LineCalc의 <b>K_Eff</b>입니다.'],
      ]);
    },
    run() {
      const g = readGeom('st');
      g.maskT = g.type === 'ms' ? val('st-mask') : 0; g.maskEr = 3.5;
      const r = E.solve2D(g);
      LAST.stackup = { g, r };
      const mode = g.n === 2 ? val('st-mode') : 'single';
      drawXsec($('#st-xsec'), g, r, mode);
      $('#st-grid').textContent = gridNote(r) + ' · 주황 = 양(+) 전위, 파랑 = 음(−) 전위';
      const f = g.type === 'ms' ? E.microstripFormula(g.w, g.h, g.t, g.er) : E.striplineFormula(g.w, g.h + g.h2 + g.t, g.t, g.er);
      const rows = [];
      if (g.n === 1) {
        rows.push(['특성 임피던스 Z0', fx(r.z0, 1), 'Ω', `근사식 ${fx(f.z0, 1)} Ω`, 'big'],
          ['유효 유전율 εeff', fx(r.eeff, 2), '', `근사식 ${fx(f.eeff, 2)}`],
          ['전파 지연', fx(r.tpd * 1e9, 2), 'ps/mm', `${fx(r.tpd * 1e9 * 25.4, 0)} ps/inch`],
          ['전파 속도', fx(100 / Math.sqrt(r.eeff), 1), '% c'],
          ['정전용량 C', fx(r.C * 1e10, 2), 'pF/cm'], ['인덕턴스 L', fx(r.L * 1e7, 2), 'nH/cm']);
      } else {
        rows.push(['차동 임피던스 Zdiff', fx(r.zdiff, 1), 'Ω', '= 2 × Zodd', 'big'],
          ['단일 선로 Z0', fx(r.z0, 1), 'Ω', '옆 선이 접지된 조건'],
          ['Zodd / Zeven', fx(r.zo, 1) + ' / ' + fx(r.ze, 1), 'Ω'], ['공통모드 Zcomm', fx(r.zcomm, 1), 'Ω', '= Zeven / 2'],
          ['εeff 홀수 / 짝수', fx(r.eo, 2) + ' / ' + fx(r.ee, 2), '', g.type === 'sl' ? '같음 → FEXT ≈ 0' : '다름 → FEXT 발생'],
          ['유도 결합 Lm/L', fx(r.kL * 100, 2), '%'], ['용량 결합 Cm/C', fx(r.kC * 100, 2), '%'],
          ['NEXT 계수 Kb', fx(r.kb * 100, 2), '%', '= (Lm/L + Cm/C) / 4'],
          ['Lm', fx(r.Lm * 1e7, 3), 'nH/cm'], ['Cm', fx(r.Cm * 1e10, 3), 'pF/cm']);
      }
      metrics($('#st-out'), rows);
    },
    init() {
      $('#st-fit').addEventListener('click', () => {
        const target = val('st-target'), st = $('#st-stackup');
        if (!(target > 0)) return;
        st.textContent = '폭 탐색 중…';
        setTimeout(() => {
          try {
            const base = readGeom('st'); base.maskT = base.type === 'ms' ? val('st-mask') : 0; base.maskEr = 3.5;
            const zOf = (w) => { const r = E.solve2D(Object.assign({}, base, { w })); return base.n === 2 ? r.zdiff : r.z0; };
            let w0 = base.w, z0 = zOf(w0), best = [w0, z0];
            let w1 = clamp(w0 * Math.pow(z0 / target, 1.3), w0 / 4, w0 * 4), z1 = zOf(w1);
            for (let i = 0; i < 7; i++) {
              if (Math.abs(z1 - target) < Math.abs(best[1] - target)) best = [w1, z1];
              if (Math.abs(z1 - target) < 0.15 || z1 === z0) break;
              const lw = Math.log(w1) + (target - z1) * (Math.log(w1) - Math.log(w0)) / (z1 - z0);
              w0 = w1; z0 = z1; w1 = clamp(Math.exp(lw), w1 / 3, w1 * 3); z1 = zOf(w1);
            }
            if (Math.abs(z1 - target) < Math.abs(best[1] - target)) best = [w1, z1];
            setVal('st-w', parseFloat(best[0].toPrecision(3)));
            runLab('stackup');
          } catch (e) { st.textContent = '오류: ' + e.message; }
        }, 20);
      });
    },
  };

  /* =================================================================
   * 2. 채널 S-파라미터 · TDR · EYE
   * ================================================================= */
  const ELDEF = {
    tl: { name: '전송선로', f: [['z0', 'Z0', 'Ω', 50], ['len', '길이', 'mm', 100], ['eeff', 'εeff', '', 3.3], ['tand', 'tanδ', '', 0.02], ['w', '폭', 'mm', 0.15]] },
    stub: { name: '개방 스터브 (비아 스터브)', f: [['z0', 'Z0', 'Ω', 40], ['len', '길이', 'mm', 2], ['eeff', 'εeff', '', 4.2]] },
    shC: { name: '병렬 C (패드·비아 기생)', f: [['val', 'C', 'pF', 0.5]] },
    serL: { name: '직렬 L (커넥터·본드와이어)', f: [['val', 'L', 'nH', 1]] },
    serC: { name: '직렬 C (AC 커플링)', f: [['val', 'C', 'nF', 100]] },
    serR: { name: '직렬 R', f: [['val', 'R', 'Ω', 10]] },
    shR: { name: '병렬 R', f: [['val', 'R', 'Ω', 100]] },
    shL: { name: '병렬 L', f: [['val', 'L', 'nH', 10]] },
    snp: { name: 'S-파라미터 파일 (.s2p)', f: [] },
  };
  const escH = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fHz = (f) => (f >= 1e9 ? P.trim(f / 1e9, 4) + ' GHz' : f >= 1e6 ? P.trim(f / 1e6, 4) + ' MHz' : f >= 1e3 ? P.trim(f / 1e3, 4) + ' kHz' : P.trim(f, 4) + ' Hz');
  // S-파라미터 파일 소자: { type:'snp', name, z0, fmt, f[Hz], d[8] }. 보간용 표는 주파수 배열을 열쇠로 한 번만 만든다.
  const SNPCACHE = new WeakMap();
  const snpData = (el) => { let p = SNPCACHE.get(el.f); if (!p) { p = E.snpPrep(el); SNPCACHE.set(el.f, p); } return p; };
  const snpHas = (el) => !!(el.f && el.f.length > 1 && el.d && el.d.length === 8);
  let snpPaste = -1;
  function setSnp(i, text, name) {
    let s;
    try { s = E.parseTouchstone(text, name); } catch (e) { toast('S-파라미터 파일을 읽지 못했습니다. ' + e.message, 7000); return; }
    chEls[i] = { type: 'snp', name: s.name || '붙여넣은 데이터', z0: s.z0, fmt: s.fmt, f: s.f, d: s.d.map((a) => a.map((v) => +v.toPrecision(7))) };
    snpPaste = -1; setVal('ch-preset', ''); renderEls(); runLab('channel');
  }
  function snpRow(el, i) {
    const info = snpHas(el)
      ? `<b>${escH(el.name)}</b> · ${el.f.length}점 · ${fHz(el.f[0])} ~ ${fHz(el.f[el.f.length - 1])} · 형식 ${escH(el.fmt || '')} · 기준 ${P.trim(el.z0, 4)} Ω`
      : (el.big ? `<b>${escH(el.name)}</b>은 점이 많아 브라우저에 저장하지 않았습니다. 파일을 다시 선택하세요.` : '2포트 Touchstone 파일(.s2p)을 선택하세요. 파일은 이 브라우저 안에서만 읽고 어디에도 올리지 않습니다.');
    return `<div class="elsnp"><div class="snpbtn"><label class="ghost filebtn">파일 선택<input type="file" class="sr snpfile" data-i="${i}" accept=".s2p,.txt,text/plain"></label><button type="button" class="ghost" data-snpdemo="${i}" title="커넥터 기생 + AC 커플링 캡 예제 채널을 .s2p 데이터로 만들어 넣습니다">예제 데이터</button><button type="button" class="ghost" data-snppaste="${i}">붙여넣기</button></div><p class="cap">${info}</p>` +
      (snpPaste === i ? `<textarea class="snptext" rows="5" spellcheck="false" aria-label="Touchstone 내용" placeholder="# GHz S MA R 50&#10;0.01  0.02 -5   0.99 -3   0.99 -3   0.02 -5&#10;…"></textarea><button type="button" class="ghost" data-snpapply="${i}">붙여넣은 내용 적용</button>` : '') + '</div>';
  }
  // 파일로 저장하고 실제로 쓴 파일 이름을 돌려준다(사용자가 취소하면 빈 문자열).
  async function saveText(name, text) {
    const hasUse = window.claude && typeof window.claude.use === 'function';
    if (hasUse || /claude/i.test(location.hostname)) {
      // claude.ai 아티팩트 보기에서는 페이지가 직접 내려받지 못한다. 플랫폼의 저장 기능이 허용돼 있으면 그것을 쓰는데(.s2p 확장자는 받지 않아 .txt 로 저장), 없으면 안 된다고 알린다.
      const dl = hasUse ? await window.claude.use('downloads') : null;
      if (!dl) throw new Error('이 화면에서는 파일 저장을 쓸 수 없습니다. cafeliant.com/circuit.html에서 내보내 주세요.');
      const alt = name.replace(/\.s2p$/i, '_s2p.txt');
      try { await dl.save({ filename: alt, data: text }); } catch (e) { if (e && e.code === 'declined') return ''; throw new Error('저장이 거부됐습니다' + (e && e.code ? ` (${e.code})` : '') + '.'); }
      return alt;
    }
    const a = document.createElement('a'), url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    return name;
  }
  // 메모리 데이터 채널 예시: 앞의 두 소자는 보드, 나머지는 소켓·패키지. 숫자는 설명을 위한 값이며 특정 제품의 값이 아니다.
  const MEM_BOARD = [{ type: 'tl', z0: 50, len: 80, eeff: 3.6, tand: 0.02, w: 0.1 }, { type: 'shC', val: 0.4 }];
  const MEM_PKG = [{ type: 'serL', val: 0.8 }, { type: 'shC', val: 0.3 }, { type: 'tl', z0: 45, len: 6, eeff: 3.4, tand: 0.01, w: 0.04 }, { type: 'serL', val: 0.6 }];
  const MEM_SET = { 'ch-term': 'pod', 'ch-vddq': 1.2, 'ch-ron': 34, 'ch-odt': 48, 'ch-cio': 1 };
  const CH_TERM_TXT = { pod: 'ODT → VDDQ (POD)', vss: 'ODT → VSSQ (LVSTL)', vtt: 'ODT → VDDQ/2 (SSTL)', open: '종단 없음 (ODT 끔)' };
  // 소자 묶음을 .s2p 데이터로 바꿔 S-파라미터 파일 소자로 만든다(예제용)
  const demoSnp = (list, name) => { const src = list.map(toEng), s = E.parseTouchstone(E.toTouchstone((f) => E.chainS(src, f, 50), 20e6, 20e9, 20e6, 50, 'ADS Study Lab example'), name); return { type: 'snp', name, z0: s.z0, fmt: s.fmt, f: s.f, d: s.d.map((a) => a.map((v) => +v.toPrecision(7))) }; };
  const CH_PRESETS = {
    matched: { name: '정합된 150 mm 선로', rate: 10, els: [{ type: 'tl', z0: 50, len: 150, eeff: 3.3, tand: 0.02, w: 0.15 }] },
    step: { name: '임피던스 불연속 (50–35–50 Ω)', rate: 10, els: [{ type: 'tl', z0: 50, len: 60, eeff: 3.3, tand: 0.02, w: 0.15 }, { type: 'tl', z0: 35, len: 20, eeff: 3.3, tand: 0.02, w: 0.3 }, { type: 'tl', z0: 50, len: 60, eeff: 3.3, tand: 0.02, w: 0.15 }] },
    // 분기 정합 짝: 50 Ω 선로가 60 Ω 선로 두 개로 갈라지면 분기점에서 60 ∥ 60 = 30 Ω 이 보인다. 두 갈래를 30 Ω 선로 하나로 바꿔 그렸고(두 갈래가 같을 때 같은 회로),
    // 끝의 병렬 75 Ω 은 포트 2(50 Ω)와 합쳐 30 Ω 종단이 되게 한 것이다(75 ∥ 50 = 30). 테이퍼는 50 → 30 Ω 을 같은 비율(×0.88)로 네 번에 나눈다.
    tstep: { name: '분기 정합 ① 계단 한 번 (50 → 30 Ω)', rate: 10, els: [{ type: 'tl', z0: 50, len: 60, eeff: 3.3, tand: 0.02, w: 0.15 }, { type: 'tl', z0: 30, len: 60, eeff: 3.3, tand: 0.02, w: 0.33 }, { type: 'shR', val: 75 }] },
    taper: { name: '분기 정합 ② 4단 테이퍼 (50 → 44 → 38.7 → 34.1 → 30 Ω)', rate: 10, els: [{ type: 'tl', z0: 50, len: 60, eeff: 3.3, tand: 0.02, w: 0.15 }, { type: 'tl', z0: 44, len: 10, eeff: 3.3, tand: 0.02, w: 0.19 }, { type: 'tl', z0: 38.7, len: 10, eeff: 3.3, tand: 0.02, w: 0.23 }, { type: 'tl', z0: 34.1, len: 10, eeff: 3.3, tand: 0.02, w: 0.28 }, { type: 'tl', z0: 30, len: 60, eeff: 3.3, tand: 0.02, w: 0.33 }, { type: 'shR', val: 75 }] },
    stub: { name: '비아 스터브 공진', rate: 20, els: [{ type: 'tl', z0: 50, len: 80, eeff: 3.3, tand: 0.01, w: 0.15 }, { type: 'stub', z0: 40, len: 3, eeff: 4.2 }, { type: 'tl', z0: 50, len: 80, eeff: 3.3, tand: 0.01, w: 0.15 }] },
    conn: { name: '커넥터 기생 + AC 커플링 캡', rate: 10, els: [{ type: 'tl', z0: 50, len: 50, eeff: 3.3, tand: 0.02, w: 0.15 }, { type: 'shC', val: 0.5 }, { type: 'serL', val: 1.2 }, { type: 'shC', val: 0.5 }, { type: 'tl', z0: 50, len: 50, eeff: 3.3, tand: 0.02, w: 0.15 }, { type: 'serC', val: 100 }, { type: 'tl', z0: 50, len: 30, eeff: 3.3, tand: 0.02, w: 0.15 }] },
    mem: { name: '메모리 데이터 채널 (보드 + 소켓 + 패키지) · ODT 켬', rate: 3.2, set: MEM_SET, els: MEM_BOARD.concat(MEM_PKG) },
    memoff: { name: '같은 메모리 채널 · ODT 끔', rate: 3.2, set: Object.assign({}, MEM_SET, { 'ch-term': 'open' }), els: MEM_BOARD.concat(MEM_PKG) },
    cascade: { name: 'S-파라미터 파일 두 개 잇기 (보드 .s2p + 패키지 .s2p)', rate: 3.2, set: MEM_SET, make: () => [demoSnp(MEM_BOARD, '예제_보드.s2p'), demoSnp(MEM_PKG, '예제_소켓_패키지.s2p')] },
  };
  let chEls = STORE.get('chEls', null) || JSON.parse(JSON.stringify(CH_PRESETS.step.els));
  const toEng = (el) => {
    switch (el.type) {
      case 'tl': return { type: 'tl', z0: el.z0, len: el.len * 1e-3, eeff: el.eeff, tand: el.tand, w: el.w * 1e-3 };
      case 'stub': return { type: 'stub', z0: el.z0, len: el.len * 1e-3, eeff: el.eeff, tand: 0.02, w: 0 };
      case 'shC': return { type: 'shC', val: el.val * 1e-12 };
      case 'serC': return { type: 'serC', val: el.val * 1e-9 };
      case 'serL': case 'shL': return { type: el.type, val: el.val * 1e-9 };
      case 'snp': return { type: 'snp', d: snpData(el) };
      default: return { type: el.type, val: el.val };
    }
  };
  // 회로도 연습장의 S2P 소자가 고를 수 있는 데이터. 예제는 위의 메모리 채널 소자에서 바로 만들고, lab2_channel.s2p 는 이 실습에 지금 놓인 채널이다.
  const SNPLIB = {
    'example_board.s2p': { desc: '예제 — 보드: 50 Ω 선로 80 mm + 패드 C 0.4 pF', els: () => MEM_BOARD.map(toEng) },
    'example_pkg.s2p': { desc: '예제 — 소켓 · 패키지: 0.8 nH · 0.3 pF · 45 Ω 6 mm · 0.6 nH', els: () => MEM_PKG.map(toEng) },
    'example_conn.s2p': { desc: '예제 — 커넥터 기생 + AC 커플링 캡이 있는 130 mm 채널', els: () => CH_PRESETS.conn.els.map(toEng) },
    'lab2_channel.s2p': { desc: '실습실 2에 지금 놓여 있는 채널(직접 넣은 .s2p 파일 포함)', els: () => { if (!chEls.length || chEls.some((e) => e.type === 'snp' && !snpHas(e))) throw new Error('실습실 2의 채널이 비어 있거나 파일이 지정되지 않은 소자가 있습니다'); return chEls.map(toEng); } },
  };
  const SNP = { files: Object.keys(SNPLIB).map((k) => [k, SNPLIB[k].desc]), abcd(name) { const it = SNPLIB[name]; if (!it) throw new Error('S-파라미터 데이터 “' + name + '”이 없습니다'); const els = it.els(); return (f) => E.chainABCD(els, f); } };
  function renderEls() {
    const box = $('#ch-els');
    box.innerHTML = chEls.map((el, i) => {
      const d = ELDEF[el.type];
      return `<div class="elrow"><div class="elhead"><span class="elno">${i + 1}</span><select data-i="${i}" class="eltype" aria-label="소자 종류">${Object.keys(ELDEF).map((k) => `<option value="${k}"${k === el.type ? ' selected' : ''}>${ELDEF[k].name}</option>`).join('')}</select><button type="button" class="icon" data-up="${i}" title="앞으로" aria-label="앞으로">↑</button><button type="button" class="icon" data-del="${i}" title="삭제" aria-label="삭제">×</button></div>${el.type === 'snp' ? snpRow(el, i) : ''}<div class="elf">${d.f.map((f) => `<label><span>${f[1]}</span><input type="number" step="any" data-i="${i}" data-k="${f[0]}" value="${el[f[0]]}">${f[2] ? `<i>${f[2]}</i>` : ''}</label>`).join('')}</div></div>`;
    }).join('');
    updateGuide('channel');
  }
  LABS.channel = {
    no: 2, title: '채널 S-파라미터 · TDR · EYE', ads: 'S_Param + Term, SnP, TDR(FrontPanel), ChannelSim',
    lead: '송신기에서 수신기까지를 소자의 연결로 만들고, 같은 채널을 주파수 영역(S21·S11), 시간 영역(TDR 임피던스), EYE 다이어그램 세 가지 눈으로 봅니다. EYE는 송신 출력저항(Ron) · 수신 종단(ODT) · 입력 C를 넣은 조건으로도 볼 수 있고, 지터(DJ · RJ → TJ)와 마스크 여유까지 계산합니다. 보드와 패키지처럼 따로 받은 S-파라미터 파일은 소자로 나란히 놓으면 이어 붙여집니다.',
    controls: () => sel('ch-preset', '예제 불러오기', [['', '직접 편집 중']].concat(Object.keys(CH_PRESETS).map((k) => [k, CH_PRESETS[k].name])), '') +
      `<div class="ellist" id="ch-els"></div><div class="chbtn"><button type="button" class="ghost" id="ch-add">+ 소자 추가</button><button type="button" class="ghost" id="ch-export" title="지금 채널의 S-파라미터를 Touchstone 파일로 저장합니다. ADS의 S2P 소자에 그대로 넣을 수 있습니다.">.s2p로 내보내기</button></div>` +
      fld('ch-rate', '데이터 속도', 10, 'Gbps', { min: 0.1 }) + fld('ch-tdr', 'TDR 상승시간', 35, 'ps', { min: 5 }) +
      grp('송신 · 수신 조건 (EYE 계산)') + sel('ch-term', '종단', [['50', '50 Ω 측정 조건 (양쪽 50 Ω)'], ['pod', 'ODT → VDDQ (POD)'], ['vss', 'ODT → VSSQ (LVSTL)'], ['vtt', 'ODT → VDDQ/2 (SSTL · CTT)'], ['open', '종단 없음 (ODT 끔)']], '50') +
      fld('ch-vddq', 'VDDQ', 1.2, 'V', { min: 0.1, show: 'ch-term=pod|vss|vtt|open' }) + fld('ch-ron', '송신 출력저항 Ron', 34, 'Ω', { min: 1, show: 'ch-term=pod|vss|vtt|open' }) +
      fld('ch-odt', '수신 종단 ODT', 48, 'Ω', { min: 1, show: 'ch-term=pod|vss|vtt' }) + fld('ch-cio', '수신 입력 C (Cio)', 1, 'pF', { min: 0, show: 'ch-term=pod|vss|vtt|open' }) +
      grp('지터 · 마스크') + fld('ch-rj', '랜덤 지터 RJ (rms)', 1, 'ps', { min: 0 }) + fld('ch-dj', '추가 DJ (pk-pk)', 0, 'ps', { min: 0 }) +
      sel('ch-ber', '목표 BER', [['1e-9', '1e-9'], ['1e-12', '1e-12'], ['1e-15', '1e-15'], ['1e-16', '1e-16']], '1e-12') +
      chk('ch-mask', 'EYE 마스크 검사', false) + fld('ch-mw', '마스크 폭', 0.25, 'UI', { min: 0.01, show: 'ch-mask=true' }) + fld('ch-mh', '마스크 높이', 100, 'mV', { min: 1, show: 'ch-mask=true' }),
    results: `<div class="card"><h3>삽입손실 S21 · 반사손실 S11</h3><canvas class="plot" id="ch-sp"></canvas><div class="metrics" id="ch-out"></div></div>
      <div class="card"><h3>TDR 임피던스 프로파일</h3><canvas class="plot" id="ch-tdrp"></canvas><p class="cap">포트 1에서 계단파를 넣고 돌아오는 반사로 계산한 임피던스입니다. 위로 솟으면 유도성(임피던스 높음), 아래로 꺼지면 용량성(임피던스 낮음) 불연속입니다.</p></div>
      <div class="card"><h3>EYE 다이어그램 (PRBS7) — 수신단</h3><canvas class="plot tall" id="ch-eye"></canvas><div class="metrics" id="ch-eyeout"></div><p class="cap" id="ch-eyecap"></p><p class="cap" id="ch-note" hidden></p></div>
      <div class="card"><h3>지터와 BER — 욕조 곡선</h3><canvas class="plot tall" id="ch-bath"></canvas><div class="metrics" id="ch-jit"></div><p class="cap">EYE 그림은 127비트 한 바퀴의 파형이라 채널이 만든 흔들림(ISI)만 담고 있습니다. 여기서는 그 퍼짐을 DJ로 재고, 입력한 RJ · 추가 DJ와 합쳐 목표 BER에서 교차점이 차지하는 폭 TJ = DJ + 2·Q·RJ를 계산합니다(dual-Dirac 모델. Q는 BER = ½·erfc(Q/√2)에서 구한 값으로 1e-12에서 2Q ≈ 14.07, 1e-16에서 ≈ 16.44). 파형에서 잰 DJ를 pk-pk 그대로 더했으므로 통계로 맞춘 dual-Dirac DJ보다 조금 보수적인 결과입니다.</p></div>`,
    tips: ['“임피던스 불연속” 예제에서 35 Ω 구간 길이를 5 mm와 40 mm로 바꿔 보세요. S11의 리플 간격과 TDR의 꺼진 폭이 어떻게 달라집니까?',
      '“분기 정합 ①”과 “분기 정합 ②” 예제를 번갈아 불러 S11과 TDR을 비교하세요. 50 Ω 선로가 60 Ω 두 갈래로 나뉘는 곳(합쳐서 30 Ω)을 ①은 한 번에, ②는 네 번에 나눠 내려갑니다. ①의 S11은 어느 주파수에서나 −12 dB 근처인데 ②는 약 2 · 4 · 6 GHz에서 깊게 꺼집니다. 그런데 “S11 최악값”은 둘이 같습니다. 왜 낮은 주파수에서는 테이퍼가 소용없을까요?',
      '“분기 정합 ②”에서 테이퍼 구간 세 개(44 · 38.7 · 34.1 Ω)의 길이를 10 → 5 mm로 줄이면 S11이 꺼지는 주파수가 어디로 옮겨 갑니까? f ≈ c / (8·L·√εeff)로 확인하세요(네 번의 반사가 서로 지우는 첫 주파수). 길이를 1 mm로 줄이면 ①과 거의 같아지는 것도 확인하세요.',
      '“비아 스터브” 예제에서 스터브 길이를 3 → 0.5 mm로 줄이면(백드릴) S21의 깊은 골이 어디로 이동합니까? f ≈ c / (4·L·√εeff)로 확인하세요.',
      'tanδ를 0.02(FR-4)에서 0.004(저손실 재료)로 바꾸고 나이퀴스트 주파수의 손실과 EYE 높이를 비교하세요.', '병렬 C 0.5 pF 하나가 10 Gbps와 25 Gbps에서 각각 얼마나 EYE를 닫는지 비교하세요.',
      '측정하거나 추출한 채널이 있으면 소자 종류를 <b>S-파라미터 파일 (.s2p)</b>로 바꾸고 파일을 선택하세요. 파일이 없으면 “예제 데이터”로 먼저 해 볼 수 있고, “.s2p로 내보내기”로 지금 채널을 파일로 저장해 ADS의 S2P 소자에 넣어 비교할 수도 있습니다.',
      '“메모리 데이터 채널” 예제에서 종단을 “ODT → VDDQ”와 “종단 없음”으로 바꿔 비교하세요. 스윙, EYE 높이(mV), DJ가 각각 어떻게 달라집니까? Ron을 34 → 48 Ω으로 바꾸면 종단이 없어도 울림이 줄어드는 이유를 실습실 4(반사 · 종단)와 연결해 보세요.',
      'RJ를 1 → 3 ps로 올리고 목표 BER을 1e-12와 1e-16으로 바꿔 보세요. 파형으로 잰 EYE 폭은 그대로인데 “BER에서의 EYE 폭”만 줄어듭니다. RJ에만 2Q가 곱해지는 이유는 무엇입니까?',
      '“S-파라미터 파일 두 개 잇기” 예제는 보드와 소켓·패키지를 각각 .s2p로 만들어 나란히 놓은 것입니다. 소자로 만든 “메모리 데이터 채널” 예제와 EYE가 같은지, 두 파일의 순서를 바꾸면(↑ 버튼) 무엇이 달라지는지 확인하세요.'],
    recipe: ['새 Schematic에 <b>Simulation-S_Param</b> 팔레트의 <b>S_Param</b> 컨트롤러와 <b>Term</b> 두 개(Num=1, 2, Z=50 Ohm)를 놓습니다.',
      '<b>TLines-Microstrip</b> 팔레트에서 <b>MSUB</b>(H, Er, T, TanD)와 <b>MLIN</b>(W, L)을 놓고 Term 사이에 직렬로 연결합니다. 이상적인 선로로 먼저 해 보려면 <b>TLines-Ideal</b>의 <b>TLIN</b>(Z, E, F)이나 <b>TLINP</b>(Z, L, K, A, TanD)를 씁니다.',
      'S_Param을 더블클릭해 Start = 10 MHz, Stop = 20 GHz, Step = 10 MHz로 설정하고 <b>F7</b>로 실행합니다.',
      'Data Display에서 Rectangular Plot을 놓고 <code>dB(S(2,1))</code>, <code>dB(S(1,1))</code>을 추가합니다. Marker &gt; New로 나이퀴스트 주파수에 마커를 찍습니다.',
      'TDR은 Data Display의 <b>Tools &gt; FrontPanel &gt; SP TDR</b>을 쓰거나, Transient 시뮬레이션에서 VtStep + 50 Ω 소스로 직접 반사 파형을 봅니다.',
      'EYE 다이어그램은 <b>Simulation-ChannelSim</b> 팔레트의 <b>ChannelSim</b> 컨트롤러, <b>Tx_Diff / Rx_Diff</b>(또는 단일 종단 Tx/Rx), <b>Eye_Probe</b>로 구성합니다. 측정한 채널이 있으면 <b>SnP</b>(S2P/S4P) 소자에 Touchstone 파일을 지정해 그대로 넣습니다.',
      '보드와 패키지(또는 소켓)를 따로 받았다면 <b>S2P/S4P</b> 소자를 직렬로 이어 놓습니다. 파일마다 어느 포트가 보드 쪽이고 어느 포트가 칩 쪽인지 먼저 확인하고, 기준 임피던스와 주파수 범위·간격이 서로 맞는지 봅니다.',
      '메모리 인터페이스처럼 종단이 50 Ω이 아닌 경우에도 S-파라미터 해석의 Term은 50 Ω 그대로 둡니다. 종단 조건은 시간 영역 해석(Tran, ChannelSim)에서 드라이버·리시버를 IBIS 모델이나 R · C · 전원 소자로 그려 넣습니다.',
      '지터는 ChannelSim의 송신기·수신기 설정에서 넣고 <b>Eye_Probe</b>의 BER 관련 측정으로 봅니다. Tran 결과에서 직접 EYE를 접을 때는 Data Display의 <code>eye(파형, 데이터 속도)</code> 함수를 씁니다.'],
    guideTitle: '채널 구성 — 소자가 놓인 순서',
    guide: () => PG.channel({ rate: raw('ch-rate'), tdr: raw('ch-tdr'), mode: raw('ch-term'), termText: CH_TERM_TXT[raw('ch-term')] || '', vddq: raw('ch-vddq'), ron: raw('ch-ron'), odt: raw('ch-odt'), cio: raw('ch-cio') }, chEls),
    adsmap() {
      const t = chEls.find((e) => e.type === 'tl');
      const eDeg = t ? P.trim(360 * 1e9 * t.len * 1e-3 * Math.sqrt(t.eeff) / E.C0, 4) : null;
      return [
        ['포트 1 · 포트 2', '<b>Term</b> 의 Num · Z', '같습니다. S-파라미터와 TDR은 두 포트 모두 50 Ω 기준으로 계산합니다(EYE만 아래의 종단 조건을 따릅니다).'],
        ['전송선로의 Z0 · 길이 · εeff', '<b>TLINP</b> 의 Z · L · K', '같습니다(K가 유효 유전율). <b>TLIN</b>을 쓰면 <b>다릅니다</b>: 길이 대신 전기적 길이 E(도)와 기준 주파수 F를 적습니다. E = 360 × F × 길이 × √εeff ÷ c.' + (t ? ` 지금 첫 선로는 F = 1 GHz에서 E ≈ ${eDeg}°.` : '')],
        ['전송선로의 tanδ', 'TLINP 의 <b>TanD</b>', '같습니다. 실제 스택업으로 그릴 때는 MSUB의 TanD입니다.'],
        ['전송선로의 폭', 'MLIN 의 W (손실은 MSUB 의 Cond · T)', '<b>다릅니다.</b> 이 실습의 폭은 도체(표피효과) 손실 계산에만 쓰이고 Z0는 따로 입력합니다. ADS의 MLIN은 W에서 Z0와 손실을 함께 계산합니다. TLINP에서는 손실을 A(dB/m)와 F로 직접 적습니다.'],
        ['개방 스터브', '<b>TLOC</b> (Z · E · F) 또는 MLOC', '끝이 열린 선로 가지입니다. 비아 스터브를 이렇게 흉내 냅니다.'],
        ['병렬 C · 직렬 L · 직렬 C · R', 'Lumped-Components 의 <b>C · L · R</b>', '같습니다. “병렬”은 한쪽을 GROUND에, “직렬”은 선로 사이에 끼워 넣습니다.'],
        ['S-파라미터 파일 (.s2p)', 'Data Items 팔레트의 <b>S2P</b> 소자 — File 칸에 파일 지정', '같은 일을 합니다: 측정·추출한 2포트 데이터를 소자 하나처럼 사슬에 끼웁니다. 포트 1이 송신 쪽, 포트 2가 수신 쪽입니다. <b>다른 점</b>: 이 실습은 2포트만 읽고(.s4p 차동 채널은 안 됨), 파일 범위 밖을 외삽하는 방법이 ADS와 다릅니다.'],
        ['데이터 속도', 'ChannelSim 송신기(Tx)의 비트 속도', 'S-파라미터 해석에는 없는 값입니다. EYE 다이어그램을 그릴 때만 쓰입니다.', 'ch-rate'],
        ['TDR 상승시간', 'VtStep 의 <b>Rise</b>', 'Tran으로 TDR을 직접 만들 때의 대응입니다. 이 실습은 0→100% 직선 기준입니다.', 'ch-tdr'],
        ['종단 · VDDQ · Ron · ODT · Cio', '시간 영역 해석의 드라이버·리시버 — <b>IBIS</b> 모델, 또는 V_DC + R(Ron), R(ODT) + 종단 전원, C(Cio)', '<b>다릅니다.</b> ADS의 Term은 S-파라미터 해석용 포트입니다. EYE를 볼 때의 종단은 Tran · ChannelSim 회로에 드라이버(전압원 + Ron)와 리시버(ODT 저항을 VDDQ · VSSQ · VDDQ/2 전원에 연결, 입력 C)를 직접 그려 넣습니다. 이 실습은 드라이버를 선형 저항으로 봅니다.', 'ch-term ch-vddq ch-ron ch-odt ch-cio'],
        ['RJ · 추가 DJ · 목표 BER', 'ChannelSim 송신기·수신기의 지터 설정, <b>Eye_Probe</b> 의 BER 측정', '<b>다릅니다.</b> 이 실습은 파형에서 잰 DJ에 입력값을 더해 TJ = DJ + 2·Q·RJ를 계산만 합니다. ChannelSim은 지터를 통계에 직접 넣어 BER 등고선과 욕조 곡선을 그립니다.', 'ch-rj ch-dj ch-ber'],
        ['마스크 폭 · 높이', 'EYE 측정의 마스크 검사', '직사각형 마스크를 EYE 가운데에 놓고 파형이 걸리는지 봅니다. DDR4 데이터 수신 마스크는 폭 TdIVW · 높이 VdIVW로 정의됩니다. 값은 해당 속도 등급의 JEDEC 규격이나 데이터시트에서 가져와 넣으세요(이 실습의 기본값은 임의의 예시입니다).', 'ch-mask ch-mw ch-mh'],
      ];
    },
    init() {
      renderEls();
      const box = $('#ch-els');
      box.addEventListener('change', (e) => {
        const t = e.target, i = +t.dataset.i;
        if (t.classList.contains('snpfile')) {
          const file = t.files && t.files[0]; if (!file) return;
          if (file.size > 30e6) { toast('파일이 너무 큽니다(30 MB 초과).', 5000); return; }
          const rd = new FileReader();
          rd.onload = () => setSnp(i, String(rd.result), file.name);
          rd.onerror = () => toast('파일을 읽지 못했습니다.', 5000);
          rd.readAsText(file);
          return;
        }
        if (t.classList.contains('snptext')) return;
        if (t.classList.contains('eltype')) { const d = ELDEF[t.value]; chEls[i] = { type: t.value }; d.f.forEach((f) => { chEls[i][f[0]] = f[3]; }); if (t.value === 'snp') Object.assign(chEls[i], { name: '', z0: 50, f: [], d: [] }); snpPaste = -1; renderEls(); }
        else if (t.dataset.k) chEls[i][t.dataset.k] = parseFloat(t.value);
        setVal('ch-preset', '');
      });
      box.addEventListener('input', (e) => { const t = e.target; if (t.dataset.k && isFinite(parseFloat(t.value))) chEls[+t.dataset.i][t.dataset.k] = parseFloat(t.value); });
      box.addEventListener('click', (e) => {
        const t = e.target;
        if (t.dataset.del != null) { chEls.splice(+t.dataset.del, 1); snpPaste = -1; renderEls(); }
        else if (t.dataset.up != null) { const i = +t.dataset.up; if (i > 0) { const x = chEls[i]; chEls[i] = chEls[i - 1]; chEls[i - 1] = x; snpPaste = -1; renderEls(); } }
        else if (t.dataset.snpdemo != null) {
          const src = CH_PRESETS.conn.els.map(toEng);
          setSnp(+t.dataset.snpdemo, E.toTouchstone((f) => E.chainS(src, f, 50), 20e6, 40e9, 20e6, 50, 'ADS Study Lab example channel'), '예제_커넥터_채널.s2p');
        }
        else if (t.dataset.snppaste != null) { const i = +t.dataset.snppaste; snpPaste = snpPaste === i ? -1 : i; renderEls(); const ta = $('#ch-els .snptext'); if (ta) ta.focus(); }
        else if (t.dataset.snpapply != null) { const ta = $('#ch-els .snptext'); if (ta && ta.value.trim()) setSnp(+t.dataset.snpapply, ta.value, ''); else toast('붙여넣은 내용이 없습니다.'); }
      });
      $('#ch-export').addEventListener('click', async () => {
        try {
          const bad = chEls.findIndex((e) => e.type === 'snp' && !snpHas(e)); if (bad >= 0) throw new Error(`${bad + 1}번 소자에 S-파라미터 파일을 지정하세요.`);
          if (!chEls.length) throw new Error('소자를 하나 이상 추가하세요.');
          const els = chEls.map(toEng), files = els.filter((e) => e.type === 'snp');
          const f0 = Math.max.apply(null, [10e6].concat(files.map((e) => Math.ceil(e.d.fmin / 10e6) * 10e6))), f1 = Math.min.apply(null, [40e9].concat(files.map((e) => Math.floor(e.d.fmax / 10e6) * 10e6)));
          if (!(f1 > f0)) throw new Error('넣은 파일의 주파수 범위가 너무 좁아 내보낼 수 없습니다.');
          const saved = await saveText('ads_study_channel.s2p', E.toTouchstone((f) => E.chainS(els, f, 50), f0, f1, 10e6, 50, 'ADS Study Lab channel (port 1 = Tx side, port 2 = Rx side)'));
          if (saved) toast(`${saved}로 저장했습니다 (${fHz(f0)} ~ ${fHz(f1)}, 10 MHz 간격).` + (/\.txt$/.test(saved) ? ' ADS에서 쓰려면 확장자를 .s2p로 바꾸세요.' : ''), 6000);
        } catch (e) { toast('내보내지 못했습니다. ' + e.message, 6000); }
      });
      $('#ch-add').addEventListener('click', () => { chEls.push({ type: 'tl', z0: 50, len: 50, eeff: 3.3, tand: 0.02, w: 0.15 }); renderEls(); });
      $('#ch-preset').addEventListener('change', (e) => {
        const p = CH_PRESETS[e.target.value]; if (!p) return;
        try { chEls = p.make ? p.make() : JSON.parse(JSON.stringify(p.els)); } catch (err) { toast('예제를 만들지 못했습니다. ' + err.message, 6000); return; }
        setVal('ch-rate', p.rate);
        const st = Object.assign({ 'ch-term': '50' }, p.set || {}); Object.keys(st).forEach((id) => setVal(id, st[id]));
        updateShow($('#f-channel')); renderEls(); runLab('channel');
      });
    },
    run() {
      if (!chEls.length) throw new Error('소자를 하나 이상 추가하세요.');
      // 점이 아주 많은 파일은 브라우저 저장소를 채우므로 내용은 빼고 이름만 남긴다(다시 열면 파일을 다시 고르게 된다)
      STORE.set('chEls', chEls.map((e) => (e.type === 'snp' && e.f && e.f.length > 6000 ? { type: 'snp', name: e.name, z0: e.z0, fmt: e.fmt, f: [], d: [], big: true } : e)));
      const noFile = chEls.findIndex((e) => e.type === 'snp' && !snpHas(e));
      if (noFile >= 0) throw new Error(`${noFile + 1}번 소자에 S-파라미터 파일을 지정하세요.`);
      const els = chEls.map(toEng), rate = val('ch-rate') * 1e9, nyq = rate / 2;
      const files = els.map((e, i) => (e.type === 'snp' ? { i, d: e.d } : null)).filter(Boolean);
      const fileTop = files.length ? Math.min.apply(null, files.map((x) => x.d.fmax)) : Infinity;
      const cache = new Map();
      const S = (f) => { let s = cache.get(f); if (!s) { s = E.chainS(els, f, 50); cache.set(f, s); } return s; };
      // 주파수 응답
      const fmax = Math.max(2.5 * nyq, 5e9), nf = 500, fs = [], s21 = [], s11 = [];
      let rlWorst = -200;
      for (let i = 1; i <= nf; i++) {
        const f = fmax * i / nf, s = E.chainS(els, f, 50);
        fs.push(f / 1e9); s21.push(E.dB(E.cx.abs(s.s21))); s11.push(E.dB(E.cx.abs(s.s11)));
        if (f <= nyq && s11[i - 1] > rlWorst) rlWorst = s11[i - 1];
      }
      const ilNyq = E.dB(E.cx.abs(E.chainS(els, nyq, 50).s21));
      P.draw($('#ch-sp'), {
        series: [{ x: fs, y: s21, color: '--s1', label: 'S21 (삽입손실)' }, { x: fs, y: s11, color: '--s2', label: 'S11 (반사손실)' }],
        xLabel: '주파수 (GHz)', yLabel: 'dB', yMin: -50, yMax: 2, xMin: 0, xUnit: ' GHz', yUnit: ' dB', fmtX: (v) => P.trim(v, 4), fmtY: (v) => P.trim(v, 3),
        overlay(ctx, sx, sy) { ctx.strokeStyle = P.css('--muted'); ctx.setLineDash([2, 4]); ctx.beginPath(); ctx.moveTo(sx(nyq / 1e9), sy(2)); ctx.lineTo(sx(nyq / 1e9), sy(-50)); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = P.css('--muted'); ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.fillText('나이퀴스트', sx(nyq / 1e9) + 4, sy(-50) - 3);
          if (fileTop < fmax) { ctx.strokeStyle = P.css('--warn'); ctx.setLineDash([5, 4]); ctx.beginPath(); ctx.moveTo(sx(fileTop / 1e9), sy(2)); ctx.lineTo(sx(fileTop / 1e9), sy(-50)); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = P.css('--warn'); ctx.textAlign = 'right'; ctx.textBaseline = 'top'; ctx.fillText('파일 끝 · 오른쪽은 외삽', sx(fileTop / 1e9) - 4, sy(2) + 3); } },
      });
      // TDR
      const td = els.reduce((a, e) => a + (e.type === 'tl' ? e.len * Math.sqrt(e.eeff) / E.C0 : e.type === 'snp' ? e.d.delay : 0), 0);
      const tr = val('ch-tdr') * 1e-12;
      let dt = tr / 12; const tw = 2.6 * td + 14 * tr;
      let N = E.nextPow2(2.4 * tw / dt); if (N > 32768) { N = 32768; dt = 2.4 * tw / N; }
      const x = new Float64Array(N), i0 = Math.round(2 * tr / dt), trS = tr / dt;
      for (let i = 0; i < N; i++) x[i] = i < N / 2 + i0 ? clamp((i - i0) / trS, 0, 1) : clamp(1 - (i - N / 2 - i0) / trS, 0, 1);
      const rho = E.periodicResponse(x, dt, [(f) => S(f).s11])[0];
      const tt = [], zz = [], nShow = Math.min(N / 2, Math.round(tw / dt));
      for (let i = 0; i < nShow; i++) { tt.push(i * dt * 1e9); zz.push(50 * (1 + rho[i]) / Math.max(1e-3, 1 - rho[i])); }
      P.draw($('#ch-tdrp'), { series: [{ x: tt, y: zz, color: '--s3', label: 'Z(t)' }], xLabel: '시간 (ns)', yLabel: 'Ω', hLines: [{ y: 50, color: '--muted', label: '50 Ω' }], xUnit: ' ns', yUnit: ' Ω', yMin: Math.max(0, Math.min.apply(null, zz) - 8), yMax: Math.min(200, Math.max.apply(null, zz) + 8), fmtX: (v) => P.trim(v, 3), fmtY: (v) => P.trim(v, 3) });
      // EYE 다이어그램 — 수신단에서 본 전압
      const cxm = E.cx, mode = val('ch-term'), spb = 64, bits = E.prbs7(127).concat([0]), ui = 1 / rate, dte = ui / spb;
      const xe = E.bitWave(bits, spb, 0.3 * spb, 0, 1);
      const cache2 = new Map();
      let H, amp = 1, off = 0, swing = 1, lvLo = 0, lvHi = 1, vddq = 1, ron = 50, odt = 50, cio = 0;
      if (mode === '50') H = (f) => { let s = cache2.get(f); if (!s) { s = E.chainS(els, f, 50).s21; cache2.set(f, s); } return s; };
      else {
        vddq = val('ch-vddq'); ron = val('ch-ron'); odt = mode === 'open' ? Infinity : val('ch-odt'); cio = val('ch-cio') * 1e-12;
        if (!(vddq > 0) || !(ron > 0) || !(odt > 0) || !(cio >= 0)) throw new Error('VDDQ · Ron · ODT · Cio 값을 확인하세요.');
        const g = isFinite(odt) ? 1 / odt : 0, vtt = mode === 'pod' ? vddq : mode === 'vtt' ? vddq / 2 : 0, k = g > 0 ? odt / (ron + odt) : 1;
        // V수신 ÷ V송신원 = 1 ÷ (A + B·YL + Ron·(C + D·YL)),  YL = 1/ODT + jωCio  (A·B·C·D 는 사슬 전체의 ABCD)
        H = (f) => { const m = E.chainABCD(els, f), yl = [g, 2 * Math.PI * f * cio]; return cxm.inv(cxm.add(cxm.add(m[0], cxm.mul(m[1], yl)), cxm.sc(cxm.add(m[2], cxm.mul(m[3], yl)), ron))); };
        // 종단 전원이 수신 노드를 끌어당기는 정도(DC): 수신 노드에서 채널 쪽을 본 임피던스(송신 Ron 포함)와 ODT의 분압
        if (g > 0) { const m0 = E.chainABCD(els, 1), zin = cxm.div(cxm.add(cxm.sc(m0[3], ron), m0[1]), cxm.add(cxm.sc(m0[2], ron), m0[0])); off = vtt * cxm.div(zin, cxm.add(zin, [odt, 0]))[0]; }
        amp = vddq; swing = vddq * k; lvLo = vtt * (1 - k); lvHi = lvLo + swing;
      }
      const y0 = E.periodicResponse(xe, dte, [H])[0], Ne = y0.length, y = new Float64Array(Ne);
      let vmid = 0; for (let i = 0; i < Ne; i++) { y[i] = off + amp * y0[i]; vmid += y[i]; } vmid /= Ne; // 1과 0이 같은 수라 평균이 곧 가운데 레벨
      // 각 표본이 1을 보낸 비트의 것인지 0을 보낸 비트의 것인지 알아야 EYE가 닫힌 구간(1의 최저가 0의 최고보다 낮은 곳)을 가릴 수 있다.
      // 문턱값으로 나누면 차이가 늘 양수가 되어 EYE 폭이 항상 1 UI로 나온다. 보낸 파형과 상관이 가장 큰 지연으로 비트 경계를 맞춘다.
      const corr = (d, st) => { let c = 0; for (let i = 0; i < Ne; i += st) c += (xe[i] - 0.5) * y[(i + d) % Ne]; return c; };
      let lag = 0, cBest = -Infinity;
      for (let d = 0; d < Ne; d += 4) { const c = corr(d, 8); if (c > cBest) { cBest = c; lag = d; } }
      { const l0 = lag; cBest = -Infinity; for (let d = l0 - 4; d <= l0 + 4; d++) { const dd = ((d % Ne) + Ne) % Ne, c = corr(dd, 2); if (c > cBest) { cBest = c; lag = dd; } } }
      // 지터: 비트가 바뀔 때마다 가운데 레벨을 지나는 시각(비트 경계 기준, UI)을 모은다 → 그 퍼짐이 채널(ISI)이 만든 DJ
      const yAt = (k) => y[((k % Ne) + Ne) % Ne], tc = []; let lost = 0;
      for (let b = 0; b < bits.length; b++) {
        const pb = bits[(b - 1 + bits.length) % bits.length], cb = bits[b]; if (pb === cb) continue;
        const c0 = lag + b * spb + 0.15 * spb, dir = cb ? 1 : -1; let tb = null, bd = Infinity;
        for (let k = Math.floor(c0 - 0.5 * spb); k < c0 + 0.5 * spb; k++) {
          const a = (yAt(k) - vmid) * dir, c = (yAt(k + 1) - vmid) * dir;
          if (a < 0 && c >= 0) { const t = k + a / (a - c); if (Math.abs(t - c0) < bd) { bd = Math.abs(t - c0); tb = t; } }
        }
        if (tb == null) lost++; else tc.push((tb - (lag + b * spb)) / spb);
      }
      let tcMean = 0.15, djIsi = NaN;
      if (!lost && tc.length > 1) { let a = Infinity, b = -Infinity, s = 0; tc.forEach((t) => { if (t < a) a = t; if (t > b) b = t; s += t; }); tcMean = s / tc.length; djIsi = (b - a) * ui; }
      // EYE 열림: 교차점 평균을 위상 0으로 놓고(교차점에서 다음 교차점까지가 한 칸), 위상마다 1을 보낸 비트의 최저와 0을 보낸 비트의 최고를 구한다
      const sh = Math.round(tcMean * spb), base0 = lag + sh;
      const lo = new Float64Array(spb).fill(Infinity), hi = new Float64Array(spb).fill(-Infinity);
      for (let b = 0; b < bits.length; b++) {
        const base = base0 + b * spb;
        if (bits[b]) { for (let p = 0; p < spb; p++) { const v = y[(base + p) % Ne]; if (v < lo[p]) lo[p] = v; } }
        else for (let p = 0; p < spb; p++) { const v = y[(base + p) % Ne]; if (v > hi[p]) hi[p] = v; }
      }
      let best = { h: -Infinity, p: 0 }; const hAt = [];
      for (let p = 0; p < spb; p++) { const h = lo[p] - hi[p]; hAt.push(h); if (h > best.h) best = { h, p }; }
      let wCount = 0; if (best.h > 0) { wCount = 1; for (let k = 1; k < spb && hAt[(best.p + k) % spb] > 0; k++) wCount++; for (let k = 1; k < spb && hAt[(best.p - k + spb) % spb] > 0; k++) wCount++; wCount = Math.min(wCount, spb); }
      const eyeHv = Math.max(0, best.h), eyeH = eyeHv / swing, eyeW = wCount / spb;
      const closed = lost > 0 || tc.length < 2 || eyeHv <= 0;
      if (closed) djIsi = NaN;
      const rj = Math.max(0, val('ch-rj') || 0) * 1e-12, djAdd = Math.max(0, val('ch-dj') || 0) * 1e-12, berTxt = val('ch-ber'), ber = parseFloat(berTxt), Q = E.qinv(ber);
      const dj = djIsi + djAdd, tj = dj + 2 * Q * rj, ewBer = closed ? 0 : Math.max(0, ui - tj) / ui;
      // 마스크: 가운데가 가장 높이 열린 위상의 중간 전압에 놓인 직사각형
      let mk = null;
      if (val('ch-mask')) {
        const mw = val('ch-mw'), mh = val('ch-mh') * 1e-3;
        if (!(mw > 0 && mw < 1) || !(mh > 0)) throw new Error('마스크 폭(0 ~ 1 UI)과 높이를 확인하세요.');
        const vc = (lo[best.p] + hi[best.p]) / 2, top = vc + mh / 2, bot = vc - mh / 2;
        const open = (p) => { const q = ((p % spb) + spb) % spb; return lo[q] >= top && hi[q] <= bot; };
        let L = 0, R = 0;
        if (open(best.p)) { while (L + R + 1 < spb && open(best.p - L - 1)) L++; while (L + R + 1 < spb && open(best.p + R + 1)) R++; }
        const wMask = open(best.p) ? (L + R + 1) / spb : 0, pc = best.p + (R - L) / 2;
        let vM = Infinity; const half = Math.floor(mw / 2 * spb);
        for (let d = -half; d <= half; d++) { const q = ((Math.round(pc) + d) % spb + spb) % spb; vM = Math.min(vM, lo[q] - top, bot - hi[q]); }
        const tM = (wMask - mw) / 2;
        mk = { mw, mh, vc, top, bot, pc, wMask, tM, vM, ok: tM >= 0 && vM >= 0 };
      }
      const ex = [], ey = [];
      for (let b = 0; b < bits.length; b++) {
        for (let k = 0; k <= 2 * spb; k++) { ex.push(k / spb); ey.push(yAt(base0 + b * spb + best.p - spb + k)); }
        ex.push(NaN); ey.push(NaN);
      }
      const xL = 1 + tcMean - (sh + best.p) / spb, xR = xL + 1; // 그림에서 왼쪽·오른쪽 교차점의 평균 위치
      P.draw($('#ch-eye'), {
        series: [{ x: ex, y: ey, color: '--s1', width: 1, alpha: 0.45 }], xLabel: '시간 (UI)', yLabel: mode === '50' ? 'V (송신 스윙 1 V 기준)' : '수신단 전압 (V)', xMin: 0, xMax: 2, marker: false, fmtX: (v) => P.trim(v, 2), fmtY: (v) => P.trim(v, 3),
        overlay(ctx, sx, sy) {
          if (!closed && tj > 0) { // 목표 BER에서 교차점이 차지하는 폭(TJ)
            ctx.fillStyle = P.css('--s2'); ctx.globalAlpha = 0.28;
            [xL, xR].forEach((xc) => ctx.fillRect(sx(xc - tj / ui / 2), sy(vmid) - 7, sx(xc + tj / ui / 2) - sx(xc - tj / ui / 2), 14));
            ctx.globalAlpha = 1; ctx.fillStyle = P.css('--s2'); ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.fillText(`TJ @ BER ${berTxt}`, sx(xL), sy(vmid) - 10);
          }
          if (mk) {
            const xc = 1 + (mk.pc - best.p) / spb, c = P.css(mk.ok ? '--ok' : '--warn');
            ctx.fillStyle = c; ctx.globalAlpha = 0.22; ctx.fillRect(sx(xc - mk.mw / 2), sy(mk.top), sx(xc + mk.mw / 2) - sx(xc - mk.mw / 2), sy(mk.bot) - sy(mk.top));
            ctx.globalAlpha = 1; ctx.strokeStyle = c; ctx.lineWidth = 1.4; ctx.strokeRect(sx(xc - mk.mw / 2), sy(mk.top), sx(xc + mk.mw / 2) - sx(xc - mk.mw / 2), sy(mk.bot) - sy(mk.top));
            ctx.fillStyle = c; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('마스크', sx(xc), sy(mk.vc));
          }
        },
      });
      metrics($('#ch-out'), [['S21 @ 나이퀴스트', fx(ilNyq, 2), 'dB', `${fx(nyq / 1e9, 2)} GHz`], ['S11 최악값 (DC~나이퀴스트)', fx(rlWorst, 1), 'dB', rlWorst > -10 ? '−10 dB보다 나쁨' : '−10 dB보다 좋음', rlWorst > -10 ? 'bad' : 'good'], ['총 전파 지연', fx(td * 1e9, 2), 'ns']]);
      const TERM_TXT = { pod: `ODT ${odt} Ω → VDDQ`, vss: `ODT ${odt} Ω → VSSQ`, vtt: `ODT ${odt} Ω → VDDQ/2`, open: '종단 없음' };
      metrics($('#ch-eyeout'), [
        mode === '50' ? ['EYE 높이', fx(eyeH * 100, 0), '%', eyeHv <= 0 ? 'EYE가 닫힘' : '', eyeH < 0.3 ? 'bad' : 'good']
          : ['EYE 높이', fx(eyeHv * 1e3, 0), 'mV', eyeHv <= 0 ? 'EYE가 닫힘' : `이상적인 스윙 ${fx(swing * 1e3, 0)} mV의 ${fx(eyeH * 100, 0)} %`, eyeH < 0.3 ? 'bad' : 'good'],
        ['EYE 폭', fx(eyeW, 2), 'UI', `${fx(eyeW * ui * 1e12, 1)} ps · 파형이 실제로 지나간 범위`], ['1 UI', fx(ui * 1e12, 1), 'ps'],
        mode === '50' ? null : ['이상적인 수신 레벨', `${fx(lvLo, 3)} / ${fx(lvHi, 3)}`, 'V', `Low / High · ${TERM_TXT[mode]}`],
        mk ? ['마스크 판정', mk.ok ? '통과' : '걸림', '', `폭 ${mk.mw} UI × 높이 ${fx(mk.mh * 1e3, 0)} mV`, mk.ok ? 'good' : 'bad'] : null,
        mk ? ['마스크 전압 여유', fx(mk.vM * 1e3, 0), 'mV', '마스크 위·아래 변에서 가장 가까운 파형까지', mk.vM >= 0 ? 'good' : 'bad'] : null,
        mk ? ['마스크 시간 여유', fx(mk.tM * ui * 1e12, 1), 'ps', `한쪽 기준 · ${fx(mk.tM, 3)} UI`, mk.tM >= 0 ? 'good' : 'bad'] : null,
      ]);
      $('#ch-eyecap').innerHTML = (mode === '50'
        ? '송신 50 Ω · 수신 50 Ω 조건에서 송신 스윙을 1 V로 놓은 파형입니다(S21을 그대로 통과한 모습).'
        : `송신은 0 ↔ ${P.trim(vddq, 4)} V를 내는 전압원에 Ron ${P.trim(ron, 4)} Ω이 붙은 것으로, 수신은 ${TERM_TXT[mode]}${cio > 0 ? ` + 입력 C ${P.trim(cio * 1e12, 3)} pF` : ''}로 계산했습니다. 드라이버를 선형 저항으로 본 것이므로, 풀업·풀다운의 비대칭이나 슬루율 제어까지 보려면 ADS에서 IBIS 모델을 써야 합니다.`)
        + ` 송신 상승·하강 시간은 0.3 UI(= ${fx(0.3 * ui * 1e12, 1)} ps, 0 → 100 %)입니다.`;
      // 욕조 곡선(dual-Dirac): 교차점 분포 = ±DJ/2 두 점 + 가우시안 RJ
      const bx = [], by = [];
      for (let k = 0; k <= 240; k++) {
        const x = k / 240 * ui; let v = 0.5;
        if (!closed) { const l = x <= dj / 2 ? 0.5 : rj > 0 ? E.qfunc((x - dj / 2) / rj) : 0, r = ui - x <= dj / 2 ? 0.5 : rj > 0 ? E.qfunc((ui - x - dj / 2) / rj) : 0; v = Math.min(0.5, l + r); }
        bx.push(k / 240); by.push(Math.max(1e-18, v));
      }
      P.draw($('#ch-bath'), {
        series: [{ x: bx, y: by, color: '--s1', width: 2, label: 'BER (샘플 위치별)' }], yLog: true, yMin: 1e-18, yMax: 1, xMin: 0, xMax: 1, xLabel: '샘플 위치 (UI, 왼쪽 교차점 평균 = 0)', yLabel: 'BER',
        hLines: [{ y: ber, color: '--warn', label: `목표 BER ${berTxt}` }], fmtX: (v) => P.trim(v, 2), fmtY: (v) => '1e' + Math.round(Math.log10(v)), xUnit: ' UI', yUnit: '',
        overlay(ctx, sx, sy) {
          if (closed || !(ewBer > 0)) return;
          const a = tj / 2 / ui, b = 1 - tj / 2 / ui, py = sy(ber);
          ctx.strokeStyle = P.css('--ok'); ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(sx(a), py + 9); ctx.lineTo(sx(b), py + 9); ctx.stroke();
          ctx.fillStyle = P.css('--ok'); ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillText(`열린 폭 ${fx(ewBer, 2)} UI`, sx(0.5), py + 13);
        },
      });
      metrics($('#ch-jit'), [
        ['DJ — 채널 ISI', closed ? '–' : fx(djIsi * 1e12, 1), 'ps', closed ? 'EYE가 닫혀 교차점을 잴 수 없음' : `pk-pk · ${fx(djIsi / ui, 3)} UI · 가운데 레벨을 지나는 시각의 퍼짐`],
        ['DJ — 추가 입력', fx(djAdd * 1e12, 1), 'ps', 'pk-pk · 클록·송신기 등 다른 원인'],
        ['RJ', fx(rj * 1e12, 2), 'ps', 'rms · 입력값'],
        [`TJ @ BER ${berTxt}`, closed ? '–' : fx(tj * 1e12, 1), 'ps', closed ? '' : `= DJ ${fx(dj * 1e12, 1)} + 2 × ${fx(Q, 3)} × RJ`, 'big'],
        [`EYE 폭 @ BER ${berTxt}`, fx(ewBer, 2), 'UI', closed ? '' : `= 1 UI − TJ = ${fx(ewBer * ui * 1e12, 1)} ps`, ewBer > 0.2 ? 'good' : 'bad'],
      ]);
      // 파일이 계산에 쓰이는 대역을 덮지 못하면 그 바깥은 외삽한 값이다. 어디가 외삽인지 알린다.
      const warn = [];
      files.forEach((x) => {
        const no = `${x.i + 1}번 파일`;
        if (x.d.fmax < 1.5 * rate) warn.push(`${no}은 ${fHz(x.d.fmax)}까지라 EYE 계산에 쓰이는 대역(데이터 속도의 약 1.5배 = ${fHz(1.5 * rate)})보다 좁습니다.`);
        if (x.d.fmax < 0.5 / tr) warn.push(`${no}은 TDR 상승시간 ${P.trim(tr * 1e12, 3)} ps에 필요한 대역(약 ${fHz(0.5 / tr)})보다 좁아, TDR 프로파일이 실제보다 뭉개지거나 어긋날 수 있습니다.`);
        if (x.d.fmin > rate / 100) warn.push(`${no}의 가장 낮은 점이 ${fHz(x.d.fmin)}라, 그 아래(같은 비트가 길게 이어지는 구간)는 외삽입니다.`);
      });
      const note = $('#ch-note');
      if (note) { note.hidden = !files.length; note.innerHTML = files.length ? (warn.length ? '<b>주의.</b> ' + warn.join(' ') + ' ' : '') + '파일 범위 밖은 외삽합니다: 아래쪽은 첫 점의 크기를 유지하고 위상을 0 Hz에서 0이 되게 잇고, 위쪽은 마지막 구간의 손실 기울기와 지연을 그대로 연장합니다. 측정 파일은 가능한 한 낮은 주파수부터 데이터 속도의 2배 이상까지 있는 것을 쓰세요.' : ''; note.classList.toggle('warnnote', warn.length > 0); }
      LAST.channel = { els: chEls.slice(), rate: rate / 1e9, eyeH, eyeW, ilNyq, rlWorst, tlLen: chEls.reduce((a, e) => a + (e.type === 'tl' ? e.len : 0), 0), stubMax: Math.max.apply(null, [0].concat(chEls.filter((e) => e.type === 'stub').map((e) => e.len))), hasStub: chEls.some((e) => e.type === 'stub'),
        mode, vddq, eyeHv, swing, ron, odt, djIsi, djAdd, rj, tj, ber, ewBer, closed, mask: mk ? { ok: mk.ok, mw: mk.mw, mh: mk.mh, vM: mk.vM, tM: mk.tM } : null, nSnp: files.length };
    },
  };

  /* ---------- EYE 재기 (실습 3에서 사용) ---------- */
  // 받은 파형 y가 보낸 파형 x(0 ~ 1)보다 몇 표본 늦는지: 상관이 가장 큰 지연
  function eyeLag(x, y) {
    const n = y.length, corr = (d, st) => { let c = 0; for (let i = 0; i < n; i += st) c += (x[i] - 0.5) * y[(i + d) % n]; return c; };
    let lag = 0, best = -Infinity;
    for (let d = 0; d < n; d += 4) { const c = corr(d, 8); if (c > best) { best = c; lag = d; } }
    const l0 = lag; best = -Infinity;
    for (let d = l0 - 4; d <= l0 + 4; d++) { const dd = ((d % n) + n) % n, c = corr(dd, 2); if (c > best) { best = c; lag = dd; } }
    return lag;
  }
  // 비트열 bits(비트당 spb 표본)를 보낸 결과 y에서 교차점의 퍼짐(DJ, UI)과 EYE 높이·폭을 잰다.
  // lag = 비트 경계의 지연(표본), e0 = 교차점이 비트 경계보다 늦는 정도의 예상값(UI), ref = 위상 기준을 고정할 때 넘기는 앞선 결과
  function eyeScan(y, bits, spb, lag, e0, ref) {
    const n = y.length, nb = bits.length, at = (k) => y[((k % n) + n) % n];
    let vmid = 0; for (let i = 0; i < n; i++) vmid += y[i]; vmid /= n;
    const tc = []; let lost = 0;
    for (let b = 0; b < nb; b++) {
      const pb = bits[(b - 1 + nb) % nb], cb = bits[b]; if (pb === cb) continue;
      const c0 = lag + (b + e0) * spb, dir = cb ? 1 : -1; let tb = null, bd = Infinity;
      for (let k = Math.floor(c0 - 0.5 * spb); k < c0 + 0.5 * spb; k++) {
        const a = (at(k) - vmid) * dir, c = (at(k + 1) - vmid) * dir;
        if (a < 0 && c >= 0) { const t = k + a / (a - c); if (Math.abs(t - c0) < bd) { bd = Math.abs(t - c0); tb = t; } }
      }
      if (tb == null) lost++; else tc.push((tb - (lag + b * spb)) / spb);
    }
    let tcMean = e0, dj = NaN;
    if (!lost && tc.length > 1) { let a = Infinity, b = -Infinity, s = 0; for (const t of tc) { if (t < a) a = t; if (t > b) b = t; s += t; } tcMean = s / tc.length; dj = b - a; }
    const sh = ref ? ref.sh : Math.round(tcMean * spb), base0 = lag + sh;
    const lo = new Float64Array(spb).fill(Infinity), hi = new Float64Array(spb).fill(-Infinity);
    for (let b = 0; b < nb; b++) {
      const base = base0 + b * spb;
      if (bits[b]) { for (let p = 0; p < spb; p++) { const v = at(base + p); if (v < lo[p]) lo[p] = v; } }
      else for (let p = 0; p < spb; p++) { const v = at(base + p); if (v > hi[p]) hi[p] = v; }
    }
    // 높이는 수신기가 실제로 샘플하는 자리, 곧 교차점 평균에서 0.5 UI 뒤(EYE 가운데)에서 잰다.
    // 가장 높은 위상을 고르면 좁은 잡음 펄스를 피해 다니게 되어 크로스토크의 영향이 가려진다.
    const p0 = spb >> 1, hAt = new Float64Array(spb);
    for (let p = 0; p < spb; p++) hAt[p] = lo[p] - hi[p];
    const h = hAt[p0]; let w = 0;
    if (h > 0) { w = 1; for (let k = 1; k < spb && hAt[(p0 + k) % spb] > 0; k++) w++; for (let k = 1; k < spb && hAt[(p0 - k + spb) % spb] > 0; k++) w++; w = Math.min(w, spb); }
    const closed = lost > 0 || tc.length < 2 || !(h > 0);
    return { vmid, tcMean, dj: closed ? NaN : dj, sh, base0, p: p0, h: Math.max(0, h), w: w / spb, closed };
  }

  /* =================================================================
   * 3. 크로스토크 (NEXT / FEXT)
   * ================================================================= */
  LABS.xtalk = {
    no: 3, title: '크로스토크 NEXT · FEXT', ads: 'MCLIN / ML2CTL + Term×4, S_Param, Transient(VtPulse)',
    lead: '나란히 달리는 두 선로에서 가해선(aggressor)의 에지가 피해선(victim)의 근단과 원단에 만드는 잡음을 계산합니다. 간격·기준면 거리·결합 길이·상승시간을 바꿔 가며 무엇이 NEXT를, 무엇이 FEXT를 좌우하는지 확인하세요.',
    controls: () => geomFields('xt', true) +
      chk('xt-guard', '가드 트레이스(양끝·중간 접지 가정) 넣기', false) + fld('xt-gw', '가드 폭', 0.2, 'mm', { min: 0.01, show: 'xt-guard=true' }) +
      fld('xt-len', '결합 길이', 100, 'mm', { min: 1 }) + fld('xt-tr', '상승시간 (0→100%)', 100, 'ps', { min: 5 }) + fld('xt-v', '가해선 진폭', 1, 'V', { min: 0.01 }) +
      sel('xt-term', '4개 포트 종단', [['match', '정합: √(Zeven·Zodd)'], ['50', '50 Ω 고정']], 'match') + chk('xt-loss', '선로 손실 포함 (tanδ 0.02, 표피효과)', false) +
      grp('EYE에 주는 영향') + fld('xt-rate', '데이터 속도', 5, 'Gbps', { min: 0.1 }) +
      sel('xt-dir', '가해선의 신호 방향', [['same', '피해선과 같은 방향 → 원단 잡음(FEXT)'], ['opp', '피해선과 반대 방향 → 근단 잡음(NEXT)']], 'same') +
      sel('xt-nagg', '가해선 수', [['1', '한쪽에 1개'], ['2', '양쪽에 1개씩 (잡음 2배로 어림)']], '1') +
      fld('xt-skew', '가해선 시간 차 (−0.5 ~ 0.5)', 0, 'UI', { step: 0.05 }),
    results: `<div class="card"><h3>단면 — 가해선만 1 V일 때의 전위</h3>${xsecBox('xt-xsec')}<p class="cap" id="xt-grid"></p></div>
      <div class="card"><h3>시간 영역 — 피해선의 근단(NEXT)과 원단(FEXT) 잡음</h3><canvas class="plot" id="xt-td"></canvas><div class="metrics" id="xt-out"></div></div>
      <div class="card"><h3>주파수 영역 — S31(NEXT), S41(FEXT)</h3><canvas class="plot" id="xt-fd"></canvas><p class="cap">포트 1 = 가해선 근단, 2 = 가해선 원단, 3 = 피해선 근단, 4 = 피해선 원단. NEXT는 결합 길이가 λ/4일 때 최대가 되고 λ/2마다 골이 생깁니다.</p></div>
      <div class="card"><h3>크로스토크가 EYE에 주는 영향 — 피해선 수신단 (PRBS7)</h3><canvas class="plot tall" id="xt-eye"></canvas><div class="metrics" id="xt-eyeout"></div>
        <h4 class="subh">한 UI 안에서 잡음이 몰리는 곳 — 가해선 비트 패턴이 가장 불리할 때의 pk-pk</h4><canvas class="plot short" id="xt-pda"></canvas><p class="cap" id="xt-eyecap"></p></div>`,
    tips: ['간격 S를 W의 1배 → 2배 → 3배로 늘리며 NEXT %를 기록하세요. “3W 규칙”이 어느 정도의 누화를 뜻하는지 숫자로 알게 됩니다.',
      '결합 길이를 20 mm에서 200 mm까지 늘려 보세요. NEXT는 포화 길이를 넘으면 더 커지지 않고 폭만 넓어집니다. FEXT는 길이에 비례해 계속 커집니다.',
      '구조를 스트립라인으로 바꾸면 FEXT가 거의 사라집니다. 왜 그런지 실습 1의 홀수·짝수 εeff로 설명해 보세요.',
      '상승시간을 100 ps → 400 ps로 늦추면 FEXT 피크는 약 1/4이 됩니다. NEXT는 포화 조건이 유지되는 한 그대로입니다.',
      '가드 트레이스를 넣고 효과를 보세요. 실제 보드에서는 가드를 촘촘한 비아로 접지해야 이 결과에 가까워집니다.',
      '“가해선 시간 차”를 0 → 0.25 → 0.5 UI로 바꿔 보세요. 같은 방향(FEXT)에서는 잡음이 교차점에서 EYE 가운데로 옮겨 가면서 지터는 줄고 높이가 깎입니다. 버스 안에서 신호끼리 길이(스큐)를 맞추는 일이 크로스토크에도 영향을 준다는 뜻입니다.',
      '가해선 방향을 “반대 방향(NEXT)”으로 바꾸고 결합 길이를 20 → 200 mm로 늘려 보세요. NEXT 피크는 포화돼도 EYE는 계속 나빠집니다. 왕복 지연이 여러 UI에 걸치면 무슨 일이 생깁니까?',
      '구조를 스트립라인으로 바꾸면 같은 방향 조건의 EYE는 거의 그대로이고, 반대 방향 조건의 EYE만 깎입니다. FEXT와 NEXT 중 어느 쪽이 수신단에 오는지는 신호 방향이 정한다는 점을 확인하세요.'],
    recipe: ['<b>TLines-Microstrip</b> 팔레트에서 <b>MSUB</b>와 <b>MCLIN</b>(W, S, L)을 놓습니다. 스트립라인이면 <b>SSUB</b>와 <b>SCLIN</b>, 다층 스택업이면 <b>TLines-Multilayer</b>의 결합선로(ML2CTL 계열)를 씁니다.',
      'MCLIN 심볼에서 어느 두 핀이 같은 도체의 양끝인지 먼저 확인합니다. 그 다음 <b>Term</b> 4개를 Num=1(가해 근단), 2(가해 원단), 3(피해 근단), 4(피해 원단)로 붙입니다. S 인덱스는 소자 핀 번호가 아니라 Term의 Num을 따릅니다.',
      '<b>S_Param</b> 컨트롤러로 10 MHz ~ 20 GHz를 스윕하고, Data Display에서 <code>dB(S(3,1))</code>(NEXT)과 <code>dB(S(4,1))</code>(FEXT)을 그립니다.',
      '시간 영역은 Term 대신 저항으로 종단하고, 가해 근단에 <b>VtPulse</b>(Vlow=0, Vhigh=2 V, Rise=100 psec, 직렬 50 Ω)를 연결한 뒤 <b>Tran</b> 컨트롤러(StopTime ≈ 5 nsec, MaxTimeStep ≈ 5 psec)로 실행합니다. 피해선 양끝 노드에 Wire Label(예: vnext, vfext)을 붙여 플롯합니다.',
      'W, S, L을 <b>VAR</b> 변수로 만들고 <b>Simulate &gt; Tuning</b>으로 슬라이더를 움직이면 이 실습처럼 실시간으로 변화를 볼 수 있습니다.',
      '이 실습과 ADS의 NEXT 피크가 10~20% 안에서 맞으면 정상입니다. 모델(MCLIN은 닫힌 형태의 식, 이 실습은 필드솔버)과 종단 조건 차이를 먼저 확인하세요.',
      'EYE로 보려면 VtPulse를 비트열 전원 <b>VtPRBS</b>(Sources-Time Domain 팔레트)로 바꿉니다. 피해선 근단과 가해선(같은 방향이면 근단, 반대 방향이면 원단)에 하나씩 달고, 두 전원의 패턴이 서로 다르게 설정합니다. Tran의 StopTime은 비트 수백 개 분량으로 늘립니다.',
      'Data Display에서 <code>eye(v수신, 데이터 속도)</code>로 피해선 수신단 파형을 접습니다. 가해선 전원을 끈 결과(Vhigh = Vlow)와 나란히 놓으면 크로스토크가 깎은 높이와 늘린 지터를 바로 읽을 수 있습니다. 가해선 전원의 지연을 변수로 두고 Parameter Sweep을 돌리면 가장 나쁜 시간 차를 찾을 수 있습니다.'],
    guideTitle: '위에서 본 배치 — 포트 번호 · 결합 길이 · 종단',
    guide: () => PG.xtalkTop({ len: raw('xt-len'), s: raw('xt-s'), w: raw('xt-w'), guard: raw('xt-guard'), gw: raw('xt-gw'), v: raw('xt-v'), tr: raw('xt-tr'), loss: raw('xt-loss'), term: selText('xt-term'), rate: raw('xt-rate'), dir: raw('xt-dir'), nagg: raw('xt-nagg'), skew: raw('xt-skew') }),
    adsmap() {
      const g = readGeom('xt', 2);
      return geomMap('xt', g).concat([
        ['결합 길이', 'MCLIN · SCLIN 의 <b>L</b>', '같습니다.', 'xt-len'],
        ['상승시간 (0→100%)', 'VtPulse 의 <b>Rise</b>', '같습니다(Edge = linear일 때 0→100% 직선 시간). 측정기에서 읽는 10–90%나 20–80% 값과는 정의가 다르니 섞지 마세요.', 'xt-tr'],
        ['가해선 진폭', 'VtPulse 의 <b>Vhigh</b>', '<b>다릅니다.</b> 이 실습의 진폭은 선로에 실제로 들어간 전압입니다. ADS에서 전원 뒤에 종단 저항을 직렬로 두면 전압이 절반으로 나뉘므로 Vhigh는 2배로 줍니다.', 'xt-v'],
        ['4개 포트 종단', 'R 4개 (또는 Term 의 Z)', '“정합”은 √(Zeven·Zodd) 값입니다. ADS에는 자동 정합이 없으니 결과의 종단 값을 R에 직접 적습니다.', 'xt-term'],
        ['가드 트레이스', '(MCLIN에 없음)', '<b>다릅니다.</b> MCLIN은 두 선만 다룹니다. 가드까지 넣으려면 TLines-Multilayer의 3선 결합선로나 EM 해석을 씁니다.', 'xt-guard'],
        ['선로 손실 포함', 'MSUB 의 TanD · Cond', '체크하면 TanD = 0.02와 구리의 표피효과 손실을 넣습니다. 끄면 TanD = 0에 완전 도체인 것과 같습니다.', 'xt-loss'],
        ['데이터 속도 (EYE)', '비트열 전원 <b>VtPRBS</b> 의 BitRate, <code>eye(파형, 데이터 속도)</code>', '계단파 대신 피해선과 가해선에 각각 비트열 전원(직렬 저항 포함)을 달고 Tran으로 풉니다. 피해선 수신단 파형을 Data Display의 eye() 함수로 접으면 같은 그림이 됩니다. 에지는 위의 상승시간을 그대로 씁니다.', 'xt-rate'],
        ['가해선의 신호 방향 · 가해선 수', '가해선 전원을 어느 끝에 다는가 · 결합선로를 몇 개 두는가', '같은 방향이면 가해선 전원을 포트 1 쪽에, 반대 방향이면 포트 2 쪽에 답니다(피해선은 포트 3에서 보내 포트 4에서 받음). <b>다른 점</b>: “양쪽 2개”는 한 개일 때의 잡음을 2배로 한 어림입니다. ADS에서는 3선 결합선로를 그려야 정확합니다.', 'xt-dir xt-nagg'],
        ['가해선 시간 차', '가해선 전원의 <b>Delay</b>', '가해선 비트 경계가 피해선보다 늦는 정도입니다(1 UI = 1 ÷ 데이터 속도). ADS에서는 Delay를 변수로 두고 Parameter Sweep으로 가장 나쁜 값을 찾습니다. 가해선 비트 패턴은 피해선과 다른 것을 써야 합니다(이 실습은 같은 PRBS7을 한 비트씩 밀어 가며 가장 불리한 정렬을 찾습니다).', 'xt-skew'],
      ]);
    },
    run() {
      const g = readGeom('xt', 2);
      g.guardW = val('xt-guard') ? val('xt-gw') : 0;
      const r = E.solve2D(g);
      drawXsec($('#xt-xsec'), g, r, 'single');
      $('#xt-grid').textContent = gridNote(r) + ` · S/W = ${fx(g.s / g.w, 2)}, S/H = ${fx(g.s / g.h, 2)}`;
      const len = val('xt-len') * 1e-3, tr = val('xt-tr') * 1e-12, v0 = val('xt-v'), loss = val('xt-loss');
      const zr = val('xt-term') === '50' ? 50 : Math.sqrt(r.ze * r.zo);
      const cp = { ze: r.ze, zo: r.zo, ee: r.ee, eo: r.eo, len, tand: loss ? 0.02 : 0, w: loss ? g.w * 1e-3 : 0, t: (g.t || 0.035) * 1e-3 };
      const tdl = len * r.tpd;
      let dt = tr / 24; const tw = 3.2 * tdl + 8 * tr;
      let N = E.nextPow2(2.4 * tw / dt); if (N > 32768) { N = 32768; dt = 2.4 * tw / N; }
      const x = new Float64Array(N), i0 = Math.round(2 * tr / dt), trS = tr / dt;
      for (let i = 0; i < N; i++) x[i] = v0 * (i < N / 2 + i0 ? clamp((i - i0) / trS, 0, 1) : clamp(1 - (i - N / 2 - i0) / trS, 0, 1));
      let lf = -1, ls = null;
      const S = (f) => { if (f !== lf) { lf = f; ls = E.coupledS(cp, f, zr); } return ls; };
      const [nx, fe] = E.periodicResponse(x, dt, [(f) => S(f).s31, (f) => S(f).s41]);
      const nShow = Math.min(N / 2, Math.round(tw / dt)), tt = [], yn = [], yf = [];
      let np = 0, fp = 0;
      for (let i = 0; i < nShow; i++) {
        tt.push((i - i0) * dt * 1e9); yn.push(nx[i] * 1e3); yf.push(fe[i] * 1e3);
        if (Math.abs(nx[i]) > Math.abs(np)) np = nx[i]; if (Math.abs(fe[i]) > Math.abs(fp)) fp = fe[i];
      }
      const nextTh = r.kb * v0 * Math.min(1, 2 * tdl / tr), fextTh = r.kfHalf * (tdl / tr) * v0;
      P.draw($('#xt-td'), {
        series: [{ x: tt, y: yn, color: '--s1', label: 'NEXT (근단)' }, { x: tt, y: yf, color: '--s2', label: 'FEXT (원단)' }],
        xLabel: '시간 (ns)', yLabel: 'mV', xUnit: ' ns', yUnit: ' mV', fmtX: (v) => P.trim(v, 3), fmtY: (v) => P.trim(v, 3),
        hLines: [{ y: nextTh * 1e3, color: '--s1', label: 'Kb·V 이론값' }],
      });
      const fmax = Math.max(5e9, 2 / tr), fs = [], a31 = [], a41 = [], a21 = [];
      for (let i = 1; i <= 400; i++) { const f = fmax * i / 400, s = E.coupledS(cp, f, zr); fs.push(f / 1e9); a31.push(E.dB(E.cx.abs(s.s31))); a41.push(E.dB(E.cx.abs(s.s41))); a21.push(E.dB(E.cx.abs(s.s21))); }
      P.draw($('#xt-fd'), { series: [{ x: fs, y: a31, color: '--s1', label: 'S31 (NEXT)' }, { x: fs, y: a41, color: '--s2', label: 'S41 (FEXT)' }, { x: fs, y: a21, color: '--s3', label: 'S21 (통과)', dash: [5, 3] }], xLabel: '주파수 (GHz)', yLabel: 'dB', yMin: -80, yMax: 3, xMin: 0, xUnit: ' GHz', yUnit: ' dB', fmtX: (v) => P.trim(v, 4), fmtY: (v) => P.trim(v, 3) });
      const lsat = tr / (2 * r.tpd) * 1e3;
      const np100 = Math.abs(np) / v0 * 100, fp100 = Math.abs(fp) / v0 * 100;
      metrics($('#xt-out'), [
        ['NEXT 피크', fx(np * 1e3, 1), 'mV', `${fx(np100, 2)} % · 이론 ${fx(nextTh * 1e3, 1)} mV`, np100 > 5 ? 'bad' : np100 > 2 ? '' : 'good'],
        ['FEXT 피크', fx(fp * 1e3, 1), 'mV', `${fx(fp100, 2)} % · 이론 ${fx(fextTh * 1e3, 1)} mV`, fp100 > 5 ? 'bad' : fp100 > 2 ? '' : 'good'],
        ['NEXT 계수 Kb', fx(r.kb * 100, 2), '%', `Lm/L ${fx(r.kL * 100, 1)} %, Cm/C ${fx(r.kC * 100, 1)} %`],
        ['편도 지연 Td', fx(tdl * 1e12, 0), 'ps'],
        ['NEXT 포화 길이', fx(lsat, 1), 'mm', len * 1e3 >= lsat ? '결합 길이가 더 김 → 포화' : '결합 길이가 더 짧음 → 미포화'],
        ['Zodd / Zeven', fx(r.zo, 1) + ' / ' + fx(r.ze, 1), 'Ω', `종단 ${fx(zr, 1)} Ω`],
      ]);
      // ---- 크로스토크가 EYE에 주는 영향: 피해선은 포트 3에서 보내 포트 4(수신단)에서 받는다 ----
      const rate = val('xt-rate') * 1e9, same = val('xt-dir') !== 'opp', nAgg = val('xt-nagg') === '2' ? 2 : 1, skew = clamp(val('xt-skew') || 0, -0.5, 0.5);
      if (!(rate > 0)) throw new Error('데이터 속도를 확인하세요.');
      const ui = 1 / rate, trE = Math.min(tr, 0.9 * ui), spb = trE >= ui / 8 ? 64 : trE >= ui / 16 ? 128 : 256, dte = ui / spb;
      const bits = E.prbs7(127).concat([0]), nb = bits.length, Ne = nb * spb, trSm = Math.max(1, Math.round(trE / dte)), e0 = trSm / 2 / spb, sk = Math.round(skew * spb);
      const one = new Array(nb).fill(0); one[4] = 1;
      const xv = E.bitWave(bits, spb, trSm, 0, 1), xp1 = E.bitWave(one, spb, trSm, 0, 1);
      const HX = same ? (f) => S(f).s41 : (f) => S(f).s31; // 같은 방향: 가해선을 포트 1에서 구동 → S41. 반대 방향: 포트 2에서 구동 → S42 = S31(대칭)
      const [yv0, yx0] = E.periodicResponse(xv, dte, [(f) => S(f).s21, HX]), c1 = E.periodicResponse(xp1, dte, [HX])[0];
      const ka = v0 * nAgg, yv = new Float64Array(Ne), yx = new Float64Array(Ne), wrapE = (k) => ((k % Ne) + Ne) % Ne;
      for (let i = 0; i < Ne; i++) { yv[i] = v0 * yv0[i]; yx[i] = ka * yx0[i]; }
      const lag = eyeLag(xv, yv), sc0 = eyeScan(yv, bits, spb, lag, e0);
      // 가해선은 같은 PRBS7을 rot 비트 밀고 시간 차만큼 늦춘 것. 128가지 정렬을 모두 겹쳐 보고 EYE 높이가 가장 낮은 것을 고른다
      const yt = new Float64Array(Ne), mix = (rot) => { const sft = rot * spb + sk; for (let i = 0; i < Ne; i++) yt[i] = yv[i] + yx[wrapE(i - sft)]; };
      let worst = null, wr = 0, djMax = 0, djLost = false;
      for (let rot = 0; rot < nb; rot++) {
        mix(rot); const s = eyeScan(yt, bits, spb, lag, e0, sc0);
        if (!worst || s.h < worst.h) { worst = s; wr = rot; }
        if (isFinite(s.dj)) { if (s.dj > djMax) djMax = s.dj; } else djLost = true;
      }
      mix(wr);
      // 최악 패턴(피크 왜곡 해석): 한 비트 응답 c의 절댓값을 UI 간격으로 모두 더하면, 그 시각에 생길 수 있는 잡음의 pk-pk 한계가 된다
      const npp = new Float64Array(spb); for (let i = 0; i < Ne; i++) npp[i % spb] += Math.abs(c1[i]) * ka;
      const qOf = (X) => (((Math.round(sc0.base0 + sc0.p - spb + X * spb) - sk) % spb) + spb) % spb;
      const xL = 1 + sc0.tcMean - (sc0.sh + sc0.p) / spb;
      let qm = 0, nMin = npp[0]; for (let q = 1; q < spb; q++) { if (npp[q] > npp[qm]) qm = q; if (npp[q] < nMin) nMin = npp[q]; }
      const nC = npp[qOf(1)], nX = npp[qOf(xL)], nFlat = nMin > 0.9 * npp[qm]; // 한 UI 내내 비슷하면 시간 차로 피할 수 없다
      // 잡음이 가장 큰 구간(최댓값의 90% 이상)의 한가운데가 EYE 가운데에 오게 하는 시간 차
      let qL = 0, qR = 0; while (qL + qR + 1 < spb && npp[(qm - qL - 1 + spb) % spb] >= 0.9 * npp[qm]) qL++; while (qL + qR + 1 < spb && npp[(qm + qR + 1) % spb] >= 0.9 * npp[qm]) qR++;
      let skW = ((((sc0.base0 + sc0.p - Math.round(qm + (qR - qL) / 2)) % spb) + spb) % spb) / spb; if (skW > 0.5) skW -= 1;
      const seg = (yy) => { const ex = [], ey = []; for (let b = 0; b < nb; b++) { const k0 = sc0.base0 + b * spb + sc0.p - spb; for (let k = 0; k <= 2 * spb; k++) { ex.push(k / spb); ey.push(yy[wrapE(k0 + k)]); } ex.push(NaN); ey.push(NaN); } return [ex, ey]; };
      const [ex1, ey1] = seg(yt), [ex0, ey0] = seg(yv);
      P.draw($('#xt-eye'), {
        series: [{ x: ex1, y: ey1, color: '--s1', width: 1, alpha: 0.45, label: '크로스토크 포함' }, { x: ex0, y: ey0, color: '--s3', width: 1, alpha: 0.55, label: '피해선만' }],
        xLabel: '시간 (UI)', yLabel: '피해선 수신단 전압 (V)', xMin: 0, xMax: 2, marker: false, fmtX: (v) => P.trim(v, 2), fmtY: (v) => P.trim(v, 3),
      });
      const px = [], py = []; let pyMax = 0;
      for (let k = 0; k <= 2 * spb; k++) { const v = npp[qOf(k / spb)] * 1e3; px.push(k / spb); py.push(v); if (v > pyMax) pyMax = v; }
      const pTop = Math.max(1, pyMax * 1.25);
      P.draw($('#xt-pda'), {
        series: [{ x: px, y: py, color: '--s2', width: 2, label: '최악 패턴 잡음 pk-pk' }], legend: false, xLabel: '시간 (UI) — 위 EYE 그림과 같은 가로축', yLabel: 'mV', xMin: 0, xMax: 2, yMin: 0, yMax: pTop, xUnit: ' UI', yUnit: ' mV', fmtX: (v) => P.trim(v, 2), fmtY: (v) => P.trim(v, 3),
        overlay(ctx, sx, sy) {
          ctx.setLineDash([3, 4]); ctx.lineWidth = 1; ctx.textBaseline = 'top'; ctx.textAlign = 'center';
          [[xL, '교차점'], [1, 'EYE 가운데'], [xL + 1, '교차점']].forEach(([xc, t]) => {
            if (xc < 0 || xc > 2) return;
            ctx.strokeStyle = P.css('--muted'); ctx.beginPath(); ctx.moveTo(sx(xc), sy(0)); ctx.lineTo(sx(xc), sy(pTop)); ctx.stroke();
            ctx.fillStyle = P.css('--muted'); ctx.fillText(t, sx(xc), sy(pTop) + 3);
          });
          ctx.setLineDash([]);
        },
      });
      const h0 = sc0.h, h1 = worst.h, lossV = Math.max(0, h0 - h1), lossPct = h0 > 0 ? lossV / h0 * 100 : 0;
      const dj0 = sc0.dj * ui, dj1 = djLost ? NaN : djMax * ui, djAdd = dj1 - dj0;
      metrics($('#xt-eyeout'), [
        ['EYE 높이 — 피해선만', fx(h0 * 1e3, 0), 'mV', sc0.closed ? '크로스토크가 없어도 EYE가 닫힘' : `폭 ${fx(sc0.w, 2)} UI · DJ ${fx(dj0 * 1e12, 1)} ps`],
        ['EYE 높이 — 크로스토크 포함', fx(h1 * 1e3, 0), 'mV', sc0.closed ? '' : `${fx(lossV * 1e3, 0)} mV 잃음 (${fx(lossPct, 1)} %) · 폭 ${fx(worst.w, 2)} UI`, lossPct > 10 ? 'bad' : lossPct <= 3 ? 'good' : ''],
        ['DJ — 크로스토크 포함', fx(dj1 * 1e12, 1), 'ps', isFinite(djAdd) ? `크로스토크로 ${fx(djAdd * 1e12, 1)} ps 늘어남 (${fx(djAdd / ui, 3)} UI)` : '교차점을 잴 수 없음', isFinite(djAdd) && djAdd / ui <= 0.03 ? 'good' : djAdd / ui > 0.1 || !isFinite(djAdd) ? 'bad' : ''],
        ['최악 패턴 잡음 — EYE 가운데', fx(nC * 1e3, 1), 'mV', 'pk-pk · EYE 높이를 깎는 양의 한계'],
        ['최악 패턴 잡음 — 교차점', fx(nX * 1e3, 1), 'mV', 'pk-pk · 에지에 실려 지터가 되는 잡음'],
        nFlat ? ['높이를 가장 많이 깎는 시간 차', '–', '', '잡음이 한 UI 내내 비슷해 시간 차로는 피할 수 없음']
          : ['높이를 가장 많이 깎는 시간 차', fx(skW, 2), 'UI', `그때 EYE 가운데 잡음 ${fx(npp[qm] * 1e3, 1)} mV · 지금 ${fx(sk / spb, 2)} UI`],
      ]);
      $('#xt-eyecap').innerHTML = `피해선은 포트 3에서 보내 포트 4에서 받고, 가해선은 ${same ? '포트 1에서 같은 방향으로 보내므로 원단 잡음(FEXT, S41)이' : '포트 2에서 반대 방향으로 보내므로 근단 잡음(NEXT, S31과 같은 크기)이'} 수신단에 겹칩니다. 두 선 모두 진폭 ${P.trim(v0, 4)} V · 상승시간 ${P.trim(trE * 1e12, 4)} ps${trE < tr ? '(1 UI에 맞춰 줄임)' : ''}의 PRBS7이며, 가해선은 같은 패턴을 한 비트씩 밀어 본 128가지 정렬 중 EYE 높이가 가장 낮은 경우를 그렸습니다${nAgg === 2 ? '(양쪽 가해선은 잡음을 2배로 한 어림)' : ''}. EYE 높이는 수신기가 샘플하는 자리(교차점 평균에서 0.5 UI 뒤)에서 잰 값입니다. `
        + (same ? 'FEXT는 가해선 에지가 수신단에 도착하는 순간에만 생기는 좁은 펄스입니다. 시간 차가 0이면 피해선의 교차점에 겹쳐 주로 지터가 되고, 0.5 UI에 가까워지면 EYE 가운데에 겹쳐 높이를 깎습니다. 아래 그림에서 잡음이 솟은 자리가 교차점과 EYE 가운데 중 어디에 있는지 보세요.'
          : `NEXT는 가해선 에지가 결합 구간을 지나는 동안(왕복 지연 2·Td = ${fx(2 * tdl * 1e12, 0)} ps = ${fx(2 * tdl / ui, 2)} UI) 계속 이어지는 잡음이라, 여러 비트의 잡음이 겹쳐 쌓이고 시간 차를 바꿔도 잘 피해지지 않습니다.`);
      LAST.xtalk = { g, r, len: len * 1e3, tr: tr * 1e12, nextPct: np100, fextPct: fp100, guard: g.guardW > 0 && !r.grid.guardLost,
        eye: { rate: rate / 1e9, same, nAgg, skew: sk / spb, h0, h1, lossPct, dj0, dj1, djAdd, closed0: sc0.closed, nC, nX } };
    },
  };

  /* =================================================================
   * 4. 반사 · 종단
   * ================================================================= */
  LABS.reflect = {
    no: 4, title: '반사 · 종단', ads: 'Transient(VtPulse/VtStep) + TLIN/MLIN, R·C 종단',
    lead: '드라이버 출력저항, 선로 임피던스, 부하가 서로 맞지 않으면 에지가 양끝에서 반사되어 링잉이 됩니다. 종단 방식과 값을 바꿔 수신단 파형을 다듬어 보세요.',
    controls: () => fld('rf-vdd', '구동 전압', 3.3, 'V', { min: 0.1 }) + fld('rf-rdrv', '드라이버 출력저항', 15, 'Ω', { min: 0 }) + fld('rf-rser', '직렬 종단 저항', 0, 'Ω', { min: 0 }) +
      fld('rf-z0', '선로 Z0', 50, 'Ω', { min: 1 }) + fld('rf-len', '선로 길이', 150, 'mm', { min: 1 }) + fld('rf-eeff', 'εeff', 3.3, '', { min: 1 }) + fld('rf-tr', '상승시간 (0→100%)', 300, 'ps', { min: 5 }) +
      fld('rf-cl', '수신단 입력 C', 3, 'pF', { min: 0 }) +
      sel('rf-term', '수신단 종단', [['none', '없음 (고임피던스 입력)'], ['par', '병렬 R (GND로)'], ['ac', 'AC 종단 (R + C 직렬)']], 'none') +
      fld('rf-rt', '종단 R', 50, 'Ω', { min: 1, show: 'rf-term=par|ac' }) + fld('rf-ct', '종단 C', 100, 'pF', { min: 1, show: 'rf-term=ac' }),
    results: `<div class="card"><h3>송신단·수신단 파형</h3><canvas class="plot" id="rf-td"></canvas><div class="metrics" id="rf-out"></div></div>
      <div class="card"><h3>반사 계산표 (래티스 다이어그램을 숫자로)</h3><div class="tablewrap"><table class="data" id="rf-lat"></table></div><p class="cap">이상적인 계단파와 저항성 종단을 가정한 손계산입니다. 위 파형의 계단 높이와 비교해 보세요.</p></div>`,
    tips: ['직렬 종단 저항을 0 → 35 Ω으로 올려 드라이버 저항과의 합을 Z0에 맞추세요. 수신단 오버슈트가 사라지는 지점을 찾습니다.',
      '직렬 종단에서 송신단 파형이 중간에 “선반(shelf)”을 만드는 이유를 반사 계산표로 설명해 보세요.',
      '병렬 종단 50 Ω은 반사를 없애지만 수신단 최종 전압이 낮아집니다. 드라이버 저항과의 분압을 확인하세요.',
      '선로 길이를 20 mm로 줄이면 종단이 없어도 파형이 깨끗합니다. 상승시간 동안 왕복이 여러 번 끝나기 때문입니다(임계 길이).'],
    recipe: ['<b>Sources-Time Domain</b> 팔레트의 <b>VtPulse</b>(Vlow=0, Vhigh=3.3 V, Rise=300 psec, Width와 Period는 충분히 길게)를 놓고, 드라이버 출력저항을 나타내는 <b>R</b>을 직렬로 붙입니다.',
      '<b>TLines-Ideal</b>의 <b>TLIN</b>(Z=50 Ohm, E와 F로 길이 지정) 또는 <b>TLINP</b>(Z, L, K=εeff)를 연결합니다. 실제 스택업이면 MSUB + MLIN을 씁니다.',
      '수신단에 <b>C</b>(입력 용량)와 종단 소자를 붙이고, 송신단·수신단 노드에 <b>Insert &gt; Wire/Pin Label</b>로 이름(vtx, vrx)을 붙입니다.',
      '<b>Simulation-Transient</b>의 <b>Tran</b> 컨트롤러에서 StopTime = 20 nsec, MaxTimeStep = 10 psec로 설정하고 <b>F7</b>로 실행합니다.',
      'Data Display에서 vtx, vrx를 같은 Rectangular Plot에 그리고 마커로 오버슈트를 읽습니다. 종단 R을 <b>VAR</b>로 만들어 <b>Tuning</b>하면 최적값을 빨리 찾을 수 있습니다.'],
    guideTitle: '회로 — 입력값이 놓인 자리',
    guide: () => PG.reflect({ vdd: raw('rf-vdd'), tr: raw('rf-tr'), rdrv: raw('rf-rdrv'), rser: raw('rf-rser'), z0: raw('rf-z0'), len: raw('rf-len'), eeff: raw('rf-eeff'), cl: raw('rf-cl'), term: raw('rf-term'), termText: selText('rf-term'), rt: raw('rf-rt'), ct: raw('rf-ct') }),
    adsmap() {
      const eDeg = P.trim(360 * 1e9 * val('rf-len') * 1e-3 * Math.sqrt(val('rf-eeff')) / E.C0, 4);
      return [
        ['구동 전압', 'VtPulse 의 <b>Vhigh</b> (Vlow = 0)', '같습니다.', 'rf-vdd'],
        ['상승시간 (0→100%)', 'VtPulse 의 <b>Rise</b>', '같습니다(Edge = linear).', 'rf-tr'],
        ['드라이버 출력저항 · 직렬 종단 저항', '<b>R</b> 두 개를 직렬로', '<b>다릅니다.</b> ADS의 전원에는 “출력저항” 칸이 없습니다. 전원 바로 뒤에 R을 직접 놓아야 합니다(빼먹으면 0 Ω 드라이버가 됩니다).', 'rf-rdrv rf-rser'],
        ['선로 Z0 · 길이 · εeff', '<b>TLINP</b> 의 Z · L · K', `같습니다. <b>TLIN</b>을 쓰면 길이 대신 E · F를 적습니다: 지금 값은 F = 1 GHz에서 E ≈ ${eDeg}°.`, 'rf-z0 rf-len rf-eeff'],
        ['수신단 입력 C', '<b>C</b> (한쪽을 GROUND로)', '같습니다.', 'rf-cl'],
        ['수신단 종단 · 종단 R · 종단 C', '<b>R</b>, 또는 R + C 직렬 (GROUND로)', '같습니다. 종류를 고르는 칸은 없고 소자를 직접 놓습니다.', 'rf-term rf-rt rf-ct'],
        ['(입력 칸 없음)', 'TLINP 의 TanD', '이 실습은 선로에 tanδ = 0.005의 작은 손실을 넣어 둡니다. 완전히 같게 하려면 TLINP의 TanD에 0.005를 적습니다.'],
      ];
    },
    run() {
      const vdd = val('rf-vdd'), rs = val('rf-rdrv') + val('rf-rser'), z0 = val('rf-z0'), len = val('rf-len') * 1e-3, eeff = val('rf-eeff');
      const tr = val('rf-tr') * 1e-12, cl = val('rf-cl') * 1e-12, term = val('rf-term'), rt = val('rf-rt'), ct = val('rf-ct') * 1e-12;
      const tl = { z0, len, eeff, tand: 0.005, w: 0 }, td = len * Math.sqrt(eeff) / E.C0, cx = E.cx;
      const H = (f) => {
        const w = 2 * Math.PI * f, m = E.abcdTL(tl, f);
        let yl = [0, w * cl];
        if (term === 'par') yl = cx.add(yl, [1 / rt, 0]);
        else if (term === 'ac') yl = cx.add(yl, cx.inv([rt, -1 / (w * ct)]));
        const a = cx.add(m[0], cx.mul(m[1], yl)), b = cx.add(m[2], cx.mul(m[3], yl));
        const h2 = cx.inv(cx.add(a, cx.sc(b, rs)));
        return [cx.mul(h2, a), h2];
      };
      let dt = Math.min(tr / 16, td / 30); const tw = 44 * td + 12 * tr + (term === 'ac' ? 6 * rt * ct : 0);
      let N = E.nextPow2(2.2 * tw / dt); if (N > 65536) { N = 65536; dt = 2.2 * tw / N; }
      const x = new Float64Array(N), i0 = Math.round(Math.max(2 * tr, 0.5 * td) / dt), trS = tr / dt;
      for (let i = 0; i < N; i++) x[i] = vdd * (i < N / 2 + i0 ? clamp((i - i0) / trS, 0, 1) : clamp(1 - (i - N / 2 - i0) / trS, 0, 1));
      let lf = -1, lh = null;
      const HH = (f) => { if (f !== lf) { lf = f; lh = H(f); } return lh; };
      const [v1, v2] = E.periodicResponse(x, dt, [(f) => HH(f)[0], (f) => HH(f)[1]]);
      const nShow = Math.min(N / 2 - 1, Math.round((16 * td + 8 * tr) / dt)), tt = [], y1 = [], y2 = [];
      const vfin = term === 'par' ? vdd * rt / (rs + rt) : vdd;
      let vmax = -Infinity, vminAfter = Infinity, peakI = 0;
      for (let i = 0; i < nShow; i++) { tt.push((i - i0) * dt * 1e9); y1.push(v1[i]); y2.push(v2[i]); if (v2[i] > vmax) { vmax = v2[i]; peakI = i; } }
      for (let i = peakI; i < nShow; i++) if (v2[i] < vminAfter) vminAfter = v2[i];
      const over = Math.max(0, (vmax - vfin) / vfin * 100), ring = Math.max(0, (vfin - vminAfter) / vfin * 100);
      P.draw($('#rf-td'), { series: [{ x: tt, y: y1, color: '--s3', label: '송신단 (선로 입구)' }, { x: tt, y: y2, color: '--s1', label: '수신단' }], xLabel: '시간 (ns)', yLabel: 'V', hLines: [{ y: vfin, color: '--muted', label: '최종값' }], xUnit: ' ns', yUnit: ' V', fmtX: (v) => P.trim(v, 3), fmtY: (v) => P.trim(v, 3) });
      const gs = (rs - z0) / (rs + z0), gl = term === 'par' ? (rt - z0) / (rt + z0) : 1;
      const vi = vdd * z0 / (rs + z0), crit = tr / 6 / (Math.sqrt(eeff) / E.C0) * 1e3;
      metrics($('#rf-out'), [
        ['오버슈트', fx(over, 1), '%', `최대 ${fx(vmax, 2)} V`, over > 15 ? 'bad' : over > 5 ? '' : 'good'],
        ['링백(되돌림)', fx(over > 0.5 ? ring : 0, 1), '%'],
        ['소스 반사계수 Γs', fx(gs, 2), '', `Rs = ${fx(rs, 0)} Ω`], ['부하 반사계수 ΓL', fx(gl, 2), '', term === 'ac' ? '에지에서는 R로 종단' : term === 'none' ? '개방에 가까움' : ''],
        ['첫 입사파', fx(vi, 2), 'V', '= V·Z0/(Rs+Z0)'], ['편도 지연 Td', fx(td * 1e12, 0), 'ps', `tr/Td = ${fx(tr / td, 2)}`],
        ['임계 길이 (tr/6)', fx(crit, 0), 'mm', len * 1e3 > crit ? '선로가 더 김 → 전송선로로 취급' : '선로가 더 짧음 → 집중소자로 취급 가능'],
      ]);
      const glr = term === 'ac' ? (rt - z0) / (rt + z0) : gl;
      let rows = '<tr><th>도착 순서</th><th>시각</th><th>수신단 전압</th><th>계산</th></tr>', acc = 0;
      for (let k = 0; k < 5; k++) {
        acc += vi * (1 + glr) * Math.pow(gs * glr, k);
        rows += `<tr><td>${k + 1}번째</td><td>${2 * k + 1}·Td = ${fx((2 * k + 1) * td * 1e9, 2)} ns</td><td>${fx(acc, 2)} V</td><td>${k === 0 ? `Vi·(1+ΓL) = ${fx(vi, 2)}×${fx(1 + glr, 2)}` : `+ Vi·(1+ΓL)·(Γs·ΓL)<sup>${k}</sup>`}</td></tr>`;
      }
      $('#rf-lat').innerHTML = rows;
      LAST.reflect = { over, vfin, vdd, len: len * 1e3, tr: tr * 1e12, rdrv: val('rf-rdrv') };
    },
  };

  /* =================================================================
   * 5. PDN 임피던스 · Vdroop
   * ================================================================= */
  const PDN_PRESETS = {
    bulk: { name: '벌크 캡만', caps: [{ c: 100, esr: 15, esl: 3, qty: 2 }] },
    same: { name: '0.1 µF만 여러 개', caps: [{ c: 100, esr: 15, esl: 3, qty: 2 }, { c: 0.1, esr: 30, esl: 0.8, qty: 10 }] },
    mix: { name: '값을 섞은 구성', caps: [{ c: 100, esr: 15, esl: 3, qty: 2 }, { c: 10, esr: 8, esl: 1.2, qty: 4 }, { c: 1, esr: 12, esl: 0.8, qty: 6 }, { c: 0.1, esr: 30, esl: 0.6, qty: 10 }] },
  };
  let pdnCaps = STORE.get('pdnCaps', null) || JSON.parse(JSON.stringify(PDN_PRESETS.same.caps));
  const PWL_DEF = '0 0.2\n10 0.2\n10.01 2.2\n40 2.2\n40.01 1.2\n70 1.2\n70.01 0.2';
  // 상황 예제: 입력 전체를 한 번에 바꾼다. 숫자는 설명을 위한 예시이며 특정 장비·제품의 값이 아니다.
  const PDN_BASE = { 'pd-v': 1, 'pd-rip': 5, 'pd-i': 2, 'pd-fmax': 50, 'pd-vrm': '2', 'pd-rv': 2, 'pd-lv': 30, 'pd-rflat': 20, 'pd-lout': 5, 'pd-area': 50, 'pd-d': 0.1, 'pd-er': 4.3,
    'pd-topo': 'node', 'pd-rp': 1, 'pd-lp': 0.3, 'pd-cd': 20, 'pd-rd': 30, 'pd-prof': 'step', 'pd-i0': 0.2, 'pd-tr': 10, 'pd-tobs': 100, 'pd-fp': 4, 'pd-duty': 50 };
  const PDN_SCN = {
    basic: { name: '기본 — 보드 위 VRM · 계단 부하', set: {}, caps: PDN_PRESETS.same.caps },
    reson: { name: '반공진 주파수로 반복되는 부하', set: { 'pd-prof': 'train', 'pd-tobs': 20 }, caps: PDN_PRESETS.same.caps, autoFp: true },
    tester: { name: '테스터 전원 → 보드 → 소켓 → 패키지 → 칩', set: { 'pd-v': 1.2, 'pd-i': 1, 'pd-fmax': 100, 'pd-vrm': '4', 'pd-rv': 3, 'pd-lv': 300, 'pd-rflat': 30, 'pd-lout': 15, 'pd-area': 80,
      'pd-topo': 'pkg', 'pd-rp': 3, 'pd-lp': 0.25, 'pd-cd': 30, 'pd-rd': 50, 'pd-prof': 'pulse', 'pd-i0': 0.1, 'pd-tr': 3, 'pd-tobs': 200 },
      caps: [{ c: 470, esr: 10, esl: 4, qty: 2 }, { c: 22, esr: 5, esl: 1, qty: 6 }, { c: 1, esr: 15, esl: 0.6, qty: 10 }, { c: 0.1, esr: 30, esl: 0.5, qty: 10 }] },
  };
  let pdnAutoFp = false;
  const grp = (t) => `<h3 class="fgrp">${t}</h3>`;
  function renderCaps() {
    $('#pd-caps').innerHTML = '<div class="caprow caphead"><span>C (µF)</span><span>ESR (mΩ)</span><span>ESL (nH)</span><span>수량</span><span></span></div>' +
      pdnCaps.map((c, i) => `<div class="caprow">${['c', 'esr', 'esl', 'qty'].map((k) => `<input type="number" step="any" min="0" data-i="${i}" data-k="${k}" value="${c[k]}" aria-label="${k}">`).join('')}<button type="button" class="icon" data-del="${i}" aria-label="삭제">×</button></div>`).join('');
    updateGuide('pdn');
  }
  /* 입력 칸 → 계산용 모델 */
  function pdnModelOf() {
    const cpl = E.EPS0 * val('pd-er') * val('pd-area') * 1e-4 / (val('pd-d') * 1e-3);
    const four = val('pd-vrm') === '4', pk = val('pd-topo') === 'pkg';
    const caps = pdnCaps.filter((c) => c.c > 0 && c.qty > 0);
    const br = caps.map((c) => ({ c: c.c * 1e-6, esr: Math.max(1e-5, c.esr * 1e-3), esl: Math.max(1e-12, c.esl * 1e-9), qty: c.qty, label: `${c.c} µF ×${c.qty}` }));
    if (cpl > 0) br.push({ c: cpl, esr: 1e-3, esl: 1e-12, qty: 1, label: '플레인' });
    const num = (id, name, min) => { const x = val(id); if (!(x >= min)) throw new Error(`${name} 값을 확인하세요.`); return x; };
    const m = {
      vrm: { r: num('pd-rv', '출력저항 R0', 1e-6) * 1e-3, l: num('pd-lv', '유효 인덕턴스 L', 1e-6) * 1e-9, rflat: four ? num('pd-rflat', 'Rflat', 1e-6) * 1e-3 : 0, lout: four ? num('pd-lout', 'Lout', 0) * 1e-9 : 0 },
      caps: br,
      pkg: pk ? { r: num('pd-rp', '소켓·패키지 저항', 0) * 1e-3, l: num('pd-lp', '소켓·패키지 인덕턴스', 1e-6) * 1e-9 } : null,
      die: pk && num('pd-cd', '칩 쪽 캐패시턴스', 0) > 0 ? { c: val('pd-cd') * 1e-9, esr: Math.max(1e-5, num('pd-rd', '칩 쪽 C의 ESR', 0) * 1e-3) } : null,
    };
    return { m, caps, cpl, four, pk };
  }
  /* 시간–전류 표(µs, A) → [[t(s), i(A)], …] */
  function parsePwl(text) {
    const pts = [];
    String(text).split(/[\r\n;]+/).forEach((ln, k) => {
      const s = ln.replace(/[#!].*$/, '').trim(); if (!s) return;
      const a = s.split(/[\s,]+/).map(Number);
      if (a.length < 2 || !isFinite(a[0]) || !isFinite(a[1])) throw new Error(`전류 표 ${k + 1}번째 줄을 읽지 못했습니다: “${s.slice(0, 20)}” — 시간(µs)과 전류(A)를 빈칸으로 띄워 적습니다.`);
      pts.push([a[0] * 1e-6, a[1]]);
    });
    if (pts.length < 2) throw new Error('전류 표에는 점이 2개 이상 있어야 합니다.');
    if (pts[0][0] < 0) throw new Error('전류 표의 시간은 0 이상이어야 합니다.');
    for (let i = 1; i < pts.length; i++) if (pts[i][0] < pts[i - 1][0]) throw new Error(`전류 표의 시간이 커지는 순서가 아닙니다(${i + 1}번째 점).`);
    return pts;
  }
  // 부드럽게 되돌아가는 구간(올림 코사인). 보이지 않는 뒤쪽 절반에서 전류를 처음 값으로 돌려 주기 신호로 만든다.
  const rcos = (t0, t1, a, b) => { const o = []; for (let k = 1; k <= 40; k++) { const u = k / 40; o.push([t0 + (t1 - t0) * u, a + (b - a) * (1 - Math.cos(Math.PI * u)) / 2]); } return o; };
  /* 부하 전류 꺾은선 → { prof, pts, T(보이는 구간), W(계산 주기 = 2T), tr(가장 빠른 에지), tE(확대해 볼 에지), fp, Tp, tEnd, notes } */
  function pdnLoad() {
    const prof = val('pd-prof'), notes = [];
    let T = val('pd-tobs') * 1e-6, pts, tr, tE, fp = 0, Tp = 0, tEnd = 0, duty = 0, nper = 0;
    if (!(T > 0)) throw new Error('관찰 시간을 0보다 크게 넣으세요.');
    if (prof === 'pwl') {
      const u = parsePwl($('#pd-pwl').value), tl = u[u.length - 1][0];
      if (tl > T) { T = tl * 1.1; notes.push(`전류 표가 관찰 시간보다 길어서 ${fx(T * 1e6, 1)} µs까지 계산했습니다.`); }
      tr = Infinity; let best = 0; tE = u[0][0];
      for (let i = 1; i < u.length; i++) {
        const dv = Math.abs(u[i][1] - u[i - 1][1]); if (!(dv > 0)) continue;
        const dd = Math.max(u[i][0] - u[i - 1][0], T * 1e-6);
        if (dd < tr) tr = dd;
        if (dv / dd > best) { best = dv / dd; tE = u[i - 1][0]; }
      }
      if (!isFinite(tr)) throw new Error('전류 표의 전류가 한 번도 바뀌지 않습니다.');
      pts = u.slice();
      if (pts[0][0] > 0) pts.unshift([0, pts[0][1]]);
      const a = pts[pts.length - 1][1], b = pts[0][1];
      pts.push([T, a]);
      if (a !== b) pts = pts.concat(rcos(T, 1.5 * T, a, b));
      pts.push([2 * T, b]);
    } else {
      const i0 = val('pd-i0'), i1 = i0 + val('pd-i'); tr = val('pd-tr') * 1e-9;
      if (!(i0 >= 0)) throw new Error('대기 전류를 0 이상으로 넣으세요.');
      if (!(tr > 0)) throw new Error('전류 상승·하강 시간을 0보다 크게 넣으세요.');
      const t1 = 0.1 * T; tE = t1;
      if (prof === 'step') {
        if (tr > 0.5 * T) { tr = 0.5 * T; notes.push('상승 시간이 관찰 시간에 비해 길어서 관찰 시간의 절반으로 줄여 계산했습니다.'); }
        pts = [[0, i0], [t1, i0], [t1 + tr, i1], [T, i1]].concat(rcos(T, 1.5 * T, i1, i0)); pts.push([2 * T, i0]);
      } else if (prof === 'pulse') {
        const t2 = 0.55 * T;
        if (tr > 0.3 * T) { tr = 0.3 * T; notes.push('상승·하강 시간이 관찰 시간에 비해 길어서 관찰 시간의 30 %로 줄여 계산했습니다.'); }
        pts = [[0, i0], [t1, i0], [t1 + tr, i1], [t2, i1], [t2 + tr, i0], [2 * T, i0]];
      } else {
        fp = val('pd-fp') * 1e6;
        if (!(fp > 0)) throw new Error('반복 주파수를 0보다 크게 넣으세요.');
        Tp = 1 / fp; duty = clamp(val('pd-duty') / 100, 0.05, 0.95);
        if (!isFinite(duty)) throw new Error('듀티를 5 ~ 95 % 사이로 넣으세요.');
        if (Tp > 0.6 * T) throw new Error(`반복 주기(${P.eng(Tp)}s)가 관찰 시간에 비해 깁니다. 관찰 시간을 ${P.eng(4 * Tp)}s 이상으로 늘리거나 반복 주파수를 높이세요.`);
        const n = Math.max(1, Math.floor(0.6 * T / Tp + 1e-9)), trMax = 0.45 * Math.min(duty, 1 - duty) * Tp;
        if (tr > trMax) { tr = trMax; notes.push(`상승·하강 시간이 한 주기에 들어가지 않아 ${P.eng(tr)}s로 줄여 계산했습니다.`); }
        pts = [[0, i0]];
        for (let p = 0; p < n; p++) { const ts = t1 + p * Tp; pts.push([ts, i0], [ts + tr, i1], [ts + duty * Tp, i1], [ts + duty * Tp + tr, i0]); }
        pts.push([2 * T, i0]);
        tEnd = t1 + n * Tp; nper = n;
      }
    }
    return { prof, pts, T, W: 2 * T, tr, tE, fp, Tp, tEnd, duty, nper, notes };
  }
  /* 긴 파형을 화면용으로 줄인다: 구간마다 최소·최대를 남겨 뾰족한 값이 사라지지 않게 한다. x 는 xs 배(단위 환산) */
  function envelope(y, k0, k1, dt, xs, f, maxB) {
    const n = k1 - k0, B = maxB || 1200, X = [], Y = [];
    if (n <= 2 * B) { for (let k = k0; k < k1; k++) { X.push(k * dt * xs); Y.push(f(y[k])); } return { x: X, y: Y }; }
    const st = n / B;
    for (let b = 0; b < B; b++) {
      const a = k0 + Math.floor(b * st), e = Math.min(k1, k0 + Math.floor((b + 1) * st));
      let lo = Infinity, hi = -Infinity, il = a, ih = a;
      for (let k = a; k < e; k++) { const v = f(y[k]); if (v < lo) { lo = v; il = k; } if (v > hi) { hi = v; ih = k; } }
      if (il <= ih) { X.push(il * dt * xs, ih * dt * xs); Y.push(lo, hi); } else { X.push(ih * dt * xs, il * dt * xs); Y.push(hi, lo); }
    }
    return { x: X, y: Y };
  }
  const PROF_TXT = { step: '계단', pulse: '펄스', train: '반복 펄스', pwl: '직접 입력' };
  LABS.pdn = {
    no: 5, title: 'PDN 임피던스 · Vdroop', ads: 'PIPro(AC 임피던스), 회로 수준 AC · Transient 시뮬레이션',
    lead: '전원 분배망(PDN)을 전원 공급기(VRM), 디커플링 캐패시터, 전원·접지 플레인, 소켓·패키지의 회로로 보고, 칩이 바라보는 임피던스가 목표 아래에 있는지(주파수 영역)와 부하 전류가 바뀔 때 전압이 얼마나 내려가는지(시간 영역, Vdroop)를 함께 확인합니다.',
    controls: () => sel('pd-scn', '상황 예제', [['', '직접 편집 중']].concat(Object.keys(PDN_SCN).map((k) => [k, PDN_SCN[k].name])), '') +
      grp('목표') + fld('pd-v', '전원 전압', 1.0, 'V', { min: 0.1 }) + fld('pd-rip', '허용 리플 (±)', 5, '%', { min: 0.1 }) + fld('pd-i', '과도 전류 ΔI', 2, 'A', { min: 0.01 }) + fld('pd-fmax', '관심 최대 주파수', 50, 'MHz', { min: 0.1 }) +
      grp('전원 공급기 (VRM · 테스터 전원)') + sel('pd-vrm', '모델', [['2', 'R0 + L (2소자)'], ['4', 'R0 + (L ∥ Rflat) + Lout (4소자)']], '2') +
      fld('pd-rv', '출력저항 R0', 2, 'mΩ', { min: 0.01 }) + fld('pd-lv', '유효 인덕턴스 L', 30, 'nH', { min: 0.01 }) +
      fld('pd-rflat', 'L과 병렬인 저항 Rflat', 20, 'mΩ', { min: 0.01, show: 'pd-vrm=4' }) + fld('pd-lout', '출력 경로 인덕턴스 Lout', 5, 'nH', { min: 0, show: 'pd-vrm=4' }) +
      grp('보드') + fld('pd-area', '플레인 면적', 50, 'cm²', { min: 0 }) + fld('pd-d', '플레인 간 두께', 0.1, 'mm', { min: 0.005 }) + fld('pd-er', '플레인 유전체 εr', 4.3, '', { min: 1 }) +
      sel('pd-preset', '캡 구성 예제', [['', '직접 편집 중']].concat(Object.keys(PDN_PRESETS).map((k) => [k, PDN_PRESETS[k].name])), '') +
      `<div class="caplist" id="pd-caps"></div><button type="button" class="ghost" id="pd-add">+ 캐패시터 종류 추가</button>` +
      grp('소켓 · 패키지 · 칩') + sel('pd-topo', '칩까지의 경로', [['node', '넣지 않음 (보드에서 봄)'], ['pkg', '넣음 (칩에서 봄)']], 'node') +
      fld('pd-rp', '소켓·패키지 저항', 1, 'mΩ', { min: 0, show: 'pd-topo=pkg' }) + fld('pd-lp', '소켓·패키지 인덕턴스', 0.3, 'nH', { min: 0.001, show: 'pd-topo=pkg' }) +
      fld('pd-cd', '칩 쪽 캐패시턴스', 20, 'nF', { min: 0, show: 'pd-topo=pkg' }) + fld('pd-rd', '칩 쪽 C의 ESR', 30, 'mΩ', { min: 0, show: 'pd-topo=pkg' }) +
      grp('부하 전류 (Vdroop)') + sel('pd-prof', '전류 모양', [['step', '계단 (켜짐)'], ['pulse', '펄스 (켜졌다 꺼짐)'], ['train', '반복 펄스 (버스트)'], ['pwl', '직접 입력 (시간–전류 표)']], 'step') +
      fld('pd-i0', '대기 전류', 0.2, 'A', { min: 0, show: 'pd-prof=step|pulse|train' }) + fld('pd-tr', '전류 상승·하강 시간', 10, 'ns', { min: 0.01, show: 'pd-prof=step|pulse|train' }) +
      fld('pd-fp', '반복 주파수', 4, 'MHz', { min: 0.0001, show: 'pd-prof=train' }) + fld('pd-duty', '듀티', 50, '%', { min: 5, show: 'pd-prof=train' }) +
      `<button type="button" class="ghost" id="pd-worst" data-show="pd-prof=train">|Z|가 가장 높은 주파수로 맞추기</button>` +
      `<div class="pwlbox" data-show="pd-prof=pwl"><span class="fl">시간(µs) 전류(A) — 한 줄에 한 점, 사이는 직선</span><textarea id="pd-pwl" rows="7" spellcheck="false" aria-label="시간–전류 표"></textarea></div>` +
      fld('pd-tobs', '관찰 시간', 100, 'µs', { min: 0.001 }),
    results: `<div class="card"><h3>PDN 임피던스 |Z(f)|</h3><canvas class="plot tall" id="pd-plot"></canvas><div class="metrics" id="pd-out"></div></div>
      <div class="card"><h3>부하 전류와 전압 (Vdroop)</h3><canvas class="plot short" id="pd-ip"></canvas><canvas class="plot" id="pd-vp"></canvas>
        <h4 class="subh" id="pd-zh">확대</h4><canvas class="plot" id="pd-vz"></canvas><div class="metrics" id="pd-vout"></div><p class="cap" id="pd-vnote"></p></div>
      <div class="card"><h3>캐패시터별 자기공진과 반공진 피크</h3><div class="tablewrap"><table class="data" id="pd-tab"></table></div></div>`,
    tips: ['“0.1 µF만 여러 개” 예제에서 벌크 캡과 0.1 µF 사이에 생기는 반공진 피크를 찾으세요. 그 사이 값을 추가하면 피크와 Vdroop의 울림이 함께 줄어드는 것을 확인하세요.',
      '전류 모양을 “반복 펄스”로 바꾸고 <b>|Z|가 가장 높은 주파수로 맞추기</b>를 누르세요. 같은 ΔI인데도 계단 한 번보다 전압이 훨씬 크게 흔들립니다. 반복 주파수를 피크에서 조금만 벗어나게 바꿔 비교해 보세요.',
      '전류 상승 시간을 10 ns → 1 µs로 늘려 보세요. 빠른 울림은 사라지고 느린 강하(전원 공급기와 벌크 캡의 응답)만 남습니다. 에지가 품은 주파수 성분(≈ 0.35 ÷ 상승 시간)과 피크 위치를 비교해 보세요.',
      '“칩까지의 경로”를 넣고 소켓·패키지 인덕턴스를 0.1 ↔ 1 nH로 바꿔 보세요. 보드에서 잰 전압(점선)은 거의 같은데 칩 전압만 달라집니다. 보드 캡을 아무리 늘려도 이 피크가 남는 이유를 생각해 보세요.',
      '같은 캡의 수량을 두 배로 늘리면 곡선이 6 dB(절반) 내려갑니다. ESL을 절반으로 줄이는 것(짧은 비아, 작은 패키지)과 비교해 보세요.',
      'ESR이 너무 낮은 캡끼리는 반공진 피크가 날카롭습니다. ESR을 조금 올려 피크가 눌리는 것을 확인하세요.'],
    recipe: ['회로 수준으로 먼저 재현합니다. Schematic에 캡마다 <b>C + R(ESR) + L(ESL)</b> 직렬 가지를 만들고 모두 병렬로 묶습니다. 전원 공급기는 R + L 직렬 가지로 둡니다.',
      '묶인 노드에 <b>Term</b>(Num=1) 하나를 달고 <b>S_Param</b> 컨트롤러에서 Sweep Type을 Log(1 kHz ~ 1 GHz, 디케이드당 50점)로 설정합니다. 컨트롤러의 Parameters 탭에서 Z-parameters 계산을 켭니다.',
      'Data Display에서 <code>mag(Z(1,1))</code>을 로그-로그 축으로 그리고, 목표 임피던스를 Eqn으로 정의해 같이 그립니다.',
      'Vdroop은 같은 회로에서 전원 공급기 가지 뒤에 <b>V_DC</b>(전원 전압)를 두고, 칩 노드와 접지 사이에 전류원 <b>ItPulse</b>(반복·계단 부하) 또는 <b>ItPWL</b>(시간–전류 표)을 달아 <b>Tran</b> 해석으로 봅니다. StopTime은 느린 응답이 가라앉을 만큼, MaxTimeStep은 전류 상승 시간의 1/10 이하로 잡습니다.',
      '실제 보드는 Layout 창에서 <b>Tools &gt; SIPro/PIPro Setup</b>으로 PIPro를 열어 <b>Power Plane AC Analysis</b>를 만듭니다. VRM 포트와 칩 포트를 지정하고 디커플링 캡 모델을 할당합니다.',
      'PIPro는 플레인의 퍼짐 인덕턴스와 공진까지 포함합니다. 이 실습(집중소자 모델)보다 수백 MHz 이상에서 피크가 더 많이 보이는 것이 정상입니다.'],
    guideTitle: '등가 회로 — 전원 공급기에서 칩까지',
    guide() {
      const zt = val('pd-v') * val('pd-rip') / 100 / val('pd-i'), cpl = E.EPS0 * val('pd-er') * val('pd-area') * 1e-4 / (val('pd-d') * 1e-3);
      return PG.pdn({ rv: raw('pd-rv'), lv: raw('pd-lv'), vrm: raw('pd-vrm'), rflat: raw('pd-rflat'), lout: raw('pd-lout'), area: raw('pd-area'), d: raw('pd-d'), er: raw('pd-er'), v: raw('pd-v'), rip: raw('pd-rip'), i: raw('pd-i'), fmax: raw('pd-fmax'),
        topo: raw('pd-topo'), rp: raw('pd-rp'), lp: raw('pd-lp'), cd: raw('pd-cd'), rd: raw('pd-rd'), prof: raw('pd-prof'), profText: PROF_TXT[raw('pd-prof')] || '', i0: raw('pd-i0'), tr: raw('pd-tr'), fp: raw('pd-fp'), duty: raw('pd-duty'), tobs: raw('pd-tobs'),
        zt: fx(zt * 1e3, 1), cpl: fx(cpl * 1e9, 2) }, pdnCaps);
    },
    adsmap() {
      const four = raw('pd-vrm') === '4', pk = raw('pd-topo') === 'pkg', prof = raw('pd-prof');
      return [
        ['캐패시터의 C · ESR · ESL · 수량', '<b>C + R + L</b> 직렬 가지', '<b>다릅니다.</b> ADS에는 “수량” 칸이 없습니다. 같은 가지를 수량만큼 병렬로 놓거나, C × n · ESR ÷ n · ESL ÷ n으로 바꿔 가지 하나로 만듭니다. 제조사가 주는 S-파라미터(SnP) 모델을 쓰면 더 정확합니다.'],
        ['전원 공급기의 R0 · L' + (four ? ' · Rflat · Lout' : ''), four ? '<b>R</b> + (<b>L</b> ∥ <b>R</b>) + <b>L</b>' : '<b>R + L</b> 직렬 가지', four ? '같습니다. 제어 루프가 따라가는 대역에서는 R0, 그 위에서는 L 때문에 올라가다가 Rflat에서 평평해지고, 더 위에서는 출력 경로의 Lout이 정합니다. 장비·VRM 제조사가 주는 모델이 있으면 그 회로를 그대로 그립니다.' : '같습니다. 장비·VRM 제조사가 주는 출력 임피던스 모델이 있으면 그 회로를 그대로 그립니다.', 'pd-vrm pd-rv pd-lv pd-rflat pd-lout'],
        ['플레인 면적 · 두께 · εr', '<b>C</b> 하나 (= ε0 · εr · 면적 ÷ 두께)', '<b>다릅니다.</b> 회로도에서는 계산한 정전용량 하나로 넣습니다. PIPro는 플레인 모양에서 직접 계산하고 플레인 공진까지 포함합니다.', 'pd-area pd-d pd-er'],
        pk ? ['소켓·패키지 저항 · 인덕턴스, 칩 쪽 C · ESR', '<b>R + L</b> 직렬 가지, <b>C + R</b> 가지', '같습니다. 전원·접지 핀(볼) 여러 쌍이 병렬이므로 한 쌍의 값 ÷ 쌍 수를 넣습니다. 패키지·칩 모델을 S-파라미터나 SPICE 회로로 받았다면 그것으로 바꿉니다.', 'pd-topo pd-rp pd-lp pd-cd pd-rd'] : ['칩까지의 경로 (넣지 않음)', '—', '보드의 한 점에서 본 임피던스만 계산합니다. 칩이 실제로 보는 값은 소켓·패키지를 넣어야 나옵니다.', 'pd-topo'],
        ['전원 전압 · 허용 리플 · 과도 전류', 'Data Display 의 <b>Eqn</b>', '<b>다릅니다.</b> ADS에는 목표 임피던스 칸이 없습니다. 목표 = 전압 × 리플 ÷ 전류를 식으로 적어 같은 그래프에 직접 그립니다.', 'pd-v pd-rip pd-i'],
        ['관심 최대 주파수', 'AC · S_Param 컨트롤러의 <b>Stop</b>', '판정에 쓰는 범위입니다. ADS에서는 스윕 범위로 정합니다.', 'pd-fmax'],
        ['(칩 위치 — 임피던스)', '<b>I_AC</b> 1 A, 또는 Term', '칩 자리에 1 A 전류원을 놓고 그 노드 전압을 보면 값이 곧 임피던스(Ω)입니다. 회로도 연습장의 “PDN 임피던스” 예제가 이 방법입니다.'],
        prof === 'pwl' ? ['부하 전류: 시간–전류 표', '<b>ItPWL</b> 의 I_Tran = pwl(time, t1, i1, t2, i2, …)', '같습니다. 표의 점을 순서대로 pwl( ) 안에 적습니다(시간 단위에 주의: 이 실습의 표는 µs).', 'pd-prof'] :
          ['부하 전류: 모양 · 대기 전류 · ΔI · 상승 시간' + (prof === 'train' ? ' · 반복 주파수 · 듀티' : ''), '<b>ItPulse</b> 의 I_Low · I_High · Delay · Rise · Fall · Width · Period', '<b>다릅니다.</b> ADS에는 “ΔI”와 “듀티” 칸이 없습니다. I_Low = 대기 전류, I_High = 대기 전류 + ΔI, Period = 1 ÷ 반복 주파수, Width = 듀티 × Period로 바꿔 넣습니다. 이 실습의 “반복 펄스”는 관찰 시간의 10 %에서 시작해 70 %에서 끝나는 버스트입니다.', 'pd-prof pd-i0 pd-i pd-tr pd-fp pd-duty'],
        ['관찰 시간', '<b>Tran</b> 컨트롤러의 StopTime', '<b>다릅니다.</b> ADS는 MaxTimeStep도 직접 정합니다. 이 실습은 가장 빠른 에지의 1/4 이하가 되도록 시간 간격을 스스로 정합니다(점 수 한계 안에서).', 'pd-tobs'],
      ];
    },
    init() {
      renderCaps();
      const box = $('#pd-caps'), form = $('#f-pdn');
      $('#pd-pwl').value = STORE.get('pdnPwl', PWL_DEF);
      box.addEventListener('change', (e) => { const t = e.target; if (t.dataset.k) { pdnCaps[+t.dataset.i][t.dataset.k] = parseFloat(t.value); setVal('pd-preset', ''); } });
      box.addEventListener('input', (e) => { const t = e.target; if (t.dataset.k && isFinite(parseFloat(t.value))) pdnCaps[+t.dataset.i][t.dataset.k] = parseFloat(t.value); });
      box.addEventListener('click', (e) => { if (e.target.dataset.del != null) { pdnCaps.splice(+e.target.dataset.del, 1); setVal('pd-preset', ''); setVal('pd-scn', ''); renderCaps(); } });
      $('#pd-add').addEventListener('click', () => { pdnCaps.push({ c: 1, esr: 10, esl: 0.8, qty: 4 }); setVal('pd-preset', ''); setVal('pd-scn', ''); renderCaps(); });
      $('#pd-preset').addEventListener('change', (e) => { const p = PDN_PRESETS[e.target.value]; if (!p) return; pdnCaps = JSON.parse(JSON.stringify(p.caps)); renderCaps(); runLab('pdn'); });
      form.addEventListener('input', (e) => { if (e.target.id !== 'pd-scn') setVal('pd-scn', ''); });
      $('#pd-scn').addEventListener('change', (e) => {
        const s = PDN_SCN[e.target.value]; if (!s) return;
        const all = Object.assign({}, PDN_BASE, s.set);
        Object.keys(all).forEach((id) => setVal(id, all[id]));
        pdnCaps = JSON.parse(JSON.stringify(s.caps)); setVal('pd-preset', '');
        pdnAutoFp = !!s.autoFp;
        renderCaps(); updateShow(form); runLab('pdn');
      });
      $('#pd-worst').addEventListener('click', () => { pdnAutoFp = true; setVal('pd-scn', ''); runLab('pdn'); });
    },
    run() {
      STORE.set('pdnCaps', pdnCaps); STORE.set('pdnPwl', $('#pd-pwl').value);
      const V = val('pd-v'), rip = val('pd-rip'), dI = val('pd-i');
      if (!(V > 0) || !(rip > 0) || !(dI > 0)) throw new Error('전원 전압 · 허용 리플 · 과도 전류를 0보다 크게 넣으세요.');
      const zt = V * rip / 100 / dI, fmaxI = val('pd-fmax') * 1e6;
      const md = pdnModelOf(), m = md.m, caps = md.caps;
      /* ----- 주파수 영역 ----- */
      const labels = ['전원 공급기'].concat(m.caps.map((b) => b.label)); if (m.die) labels.push('칩 쪽 C');
      const fs = [], zs = [], zbs = [], each = labels.map(() => []);
      const n = 500, f0 = 1e3, f1 = 1e9;
      for (let i = 0; i <= n; i++) {
        const f = f0 * Math.pow(f1 / f0, i / n), z = E.pdnZc(m, f);
        fs.push(f); zs.push(E.cx.abs(z.zd)); zbs.push(E.cx.abs(z.zb)); z.each.forEach((v, k) => each[k].push(v));
      }
      // 반공진 피크가 어느 두 가지 사이에서 생겼는지: 그 주파수에서 |Z|가 가장 낮은 유도성 가지와 용량성 가지
      const cause = (i) => {
        if (md.pk) { // 보드에서 본 곡선에는 없는 피크라면 소켓·패키지와 칩 쪽 C가 만든 것
          let onBoard = false;
          for (let j = Math.max(1, i - 4); j <= Math.min(n - 1, i + 4); j++) if (zbs[j] > zbs[j - 1] && zbs[j] > zbs[j + 1]) onBoard = true;
          if (!onBoard) return '소켓·패키지의 인덕턴스 ↔ 칩 쪽 C';
        }
        const w = 2 * Math.PI * fs[i]; let bl = -1, bc = -1;
        for (let k = 0; k <= m.caps.length; k++) {
          const ind = k === 0 ? true : w * m.caps[k - 1].esl - 1 / (w * m.caps[k - 1].c) > 0;
          if (ind) { if (bl < 0 || each[k][i] < each[bl][i]) bl = k; } else if (bc < 0 || each[k][i] < each[bc][i]) bc = k;
        }
        return bl >= 0 && bc >= 0 ? `${labels[bl]}의 인덕턴스 ↔ ${labels[bc]}의 정전용량` : '';
      };
      let worst = 0, worstF = 0; const bands = []; let bs = null; const peaks = [];
      for (let i = 0; i <= n; i++) {
        const inR = fs[i] <= fmaxI;
        if (inR && zs[i] > worst) { worst = zs[i]; worstF = fs[i]; }
        const bad = inR && zs[i] > zt;
        if (bad && bs == null) bs = fs[i];
        if (!bad && bs != null) { bands.push({ x0: bs, x1: fs[i], color: '--warn' }); bs = null; }
        if (i > 0 && i < n && zs[i] > zs[i - 1] && zs[i] > zs[i + 1]) peaks.push([fs[i], zs[i], cause(i)]);
      }
      if (bs != null) bands.push({ x0: bs, x1: fmaxI, color: '--warn' });
      const cols = ['--s2', '--s3', '--s4', '--s5'];
      const series = each.map((y, k) => ({ x: fs, y, color: k === 0 ? '--muted' : cols[(k - 1) % 4], alpha: 0.6, width: 1, dash: [4, 3], label: labels[k] }));
      if (md.pk) series.push({ x: fs, y: zbs, color: '--ink', alpha: 0.55, width: 1.4, dash: [7, 3], label: '보드에서 본 |Z|' });
      series.push({ x: fs, y: zs, color: '--s1', width: 2.2, label: md.pk ? '칩에서 본 |Z|' : '전체 |Z|' });
      P.draw($('#pd-plot'), {
        series, bands, xLog: true, yLog: true, xMin: f0, xMax: f1, yMin: Math.min(zt / 30, 1e-3), yMax: Math.max(10, zt * 30),
        xLabel: '주파수 (Hz)', yLabel: '|Z| (Ω)', hLines: [{ y: zt, color: '--warn', label: `목표 ${fx(zt * 1e3, 1)} mΩ` }], fmtX: (v) => P.eng(v), fmtY: (v) => P.eng(v), xUnit: 'Hz', yUnit: 'Ω',
        overlay(ctx, sx, sy) { ctx.strokeStyle = P.css('--muted'); ctx.setLineDash([2, 4]); ctx.beginPath(); ctx.moveTo(sx(fmaxI), sy(1e9)); ctx.lineTo(sx(fmaxI), sy(1e-9)); ctx.stroke(); ctx.setLineDash([]); },
      });
      const total = caps.reduce((a, c) => a + c.qty, 0), pass = worst <= zt;
      metrics($('#pd-out'), [
        ['목표 임피던스', fx(zt * 1e3, 1), 'mΩ', '= V × 리플 / ΔI', 'big'],
        ['최대 |Z| (관심 대역)', fx(worst * 1e3, 1), 'mΩ', `${P.eng(worstF)}Hz에서`, pass ? 'good' : 'bad'],
        ['판정', pass ? '만족' : '초과', '', pass ? `여유 ${fx(20 * Math.log10(zt / worst), 1)} dB` : `${fx(20 * Math.log10(worst / zt), 1)} dB 초과`, pass ? 'good' : 'bad'],
        ['캐패시터 총 수량', String(total), '개'], ['플레인 정전용량', fx(md.cpl * 1e9, 2), 'nF'],
      ]);
      let tab = '<tr><th>항목</th><th>주파수</th><th>|Z|</th><th>비고</th></tr>';
      caps.forEach((c) => { const f = 1 / (2 * Math.PI * Math.sqrt(c.c * 1e-6 * c.esl * 1e-9)); tab += `<tr><td>${c.c} µF ×${c.qty} 자기공진</td><td>${P.eng(f)}Hz</td><td>${fx(c.esr / c.qty, 2)} mΩ</td><td>ESR/수량 (골의 바닥)</td></tr>`; });
      if (m.pkg && m.die) tab += `<tr><td>소켓·패키지 L ↔ 칩 쪽 C (식으로 어림)</td><td>${P.eng(1 / (2 * Math.PI * Math.sqrt(m.pkg.l * m.die.c)))}Hz</td><td>–</td><td>1 ÷ (2π√(L·C)). 보드 쪽 인덕턴스가 더해지면 조금 낮아집니다.</td></tr>`;
      peaks.forEach((p) => { tab += `<tr class="${p[1] > zt && p[0] <= fmaxI ? 'bad' : ''}"><td>반공진 피크</td><td>${P.eng(p[0])}Hz</td><td>${fx(p[1] * 1e3, 1)} mΩ</td><td>${p[1] > zt ? (p[0] <= fmaxI ? '목표 초과' : '관심 대역 밖') : '목표 이내'}${p[2] ? ' · ' + p[2] : ''}</td></tr>`; });
      $('#pd-tab').innerHTML = tab;

      /* ----- 시간 영역: 부하 전류 → 전압 ----- */
      if (pdnAutoFp) { // 반복 주파수를 관심 대역에서 |Z|가 가장 높은 곳에 맞추고, 버스트에 12주기 이상 들어가도록 관찰 시간을 늘린다
        pdnAutoFp = false; setVal('pd-fp', +(worstF / 1e6).toPrecision(4));
        if (0.6 * val('pd-tobs') * 1e-6 * worstF < 12) setVal('pd-tobs', +(20 / worstF * 1e6).toPrecision(3));
      }
      const ld = pdnLoad();
      const N = clamp(E.nextPow2(Math.ceil(ld.W / (ld.tr / 4))), 8192, 262144), dt = ld.W / N;
      const it = E.pwlSample(ld.pts, N, dt), dr = E.pdnDroop(m, it, dt);
      const nv = Math.min(N, Math.round(ld.T / dt));
      let vmin = Infinity, vmax = -Infinity, kmin = 0, imin = Infinity, imax = -Infinity;
      for (let k = 0; k < nv; k++) {
        const v = V - dr.vd[k]; if (v < vmin) { vmin = v; kmin = k; } if (v > vmax) vmax = v;
        if (it[k] < imin) imin = it[k]; if (it[k] > imax) imax = it[k];
      }
      const lo = V * (1 - rip / 100), hi = V * (1 + rip / 100), ok = vmin >= lo && vmax <= hi;
      const rdc = m.vrm.r + (m.pkg ? m.pkg.r : 0);
      const US = 1e6, tfmt = (v) => P.trim(v, 4);
      const cur = envelope(it, 0, nv, dt, US, (v) => v), vd = envelope(dr.vd, 0, nv, dt, US, (v) => V - v);
      const vser = (a, b, mk) => {
        const s = [];
        if (md.pk) { const e = envelope(dr.vb, a, b, dt, US, (v) => V - v, mk); s.push({ x: e.x, y: e.y, color: '--ink', alpha: 0.55, width: 1.3, dash: [7, 3], label: '보드 전압' }); }
        const e = a === 0 && b === nv && !mk ? vd : envelope(dr.vd, a, b, dt, US, (v) => V - v, mk);
        s.push({ x: e.x, y: e.y, color: '--s1', width: 1.8, label: md.pk ? '칩 전압' : '전압' });
        return s;
      };
      const hl = [{ y: hi, color: '--warn', label: `상한 ${fx(hi, 3)} V` }, { y: lo, color: '--warn', label: `하한 ${fx(lo, 3)} V` }, { y: V, color: '--muted', label: `설정 ${fx(V, 3)} V` }];
      P.draw($('#pd-ip'), { series: [{ x: cur.x, y: cur.y, color: '--s3', width: 1.6, label: '부하 전류' }], xMin: 0, xMax: ld.T * US, xLabel: '시간 (µs)', yLabel: '전류 (A)', fmtX: tfmt, fmtY: (v) => P.trim(v, 3), xUnit: ' µs', yUnit: ' A' });
      P.draw($('#pd-vp'), { series: vser(0, nv), hLines: hl, xMin: 0, xMax: ld.T * US, xLabel: '시간 (µs)', yLabel: '전압 (V)', fmtX: tfmt, fmtY: (v) => P.trim(v, 4), xUnit: ' µs', yUnit: ' V' });
      // 확대 구간: 계단·펄스·표는 가장 가파른 에지 뒤, 반복 펄스는 버스트의 마지막 몇 주기
      let z0, z1, ztxt;
      if (ld.prof === 'train') { z0 = Math.max(0, ld.tEnd - 3 * ld.Tp); z1 = Math.min(ld.T, ld.tEnd + 2 * ld.Tp); ztxt = '확대 — 버스트의 마지막 세 주기와 끝난 직후'; }
      else {
        // 에지가 흔들 수 있는(주파수 ≤ 1 ÷ 상승 시간) 피크 가운데 가장 높은 것의 여덟 주기를 보여 준다
        let fr = 0, top = 0; peaks.forEach((p) => { if (p[0] <= 1 / ld.tr && p[1] > top) { top = p[1]; fr = p[0]; } });
        const span = clamp(fr > 0 ? 8 / fr : 0, Math.max(40 * ld.tr, ld.T / 400), 0.5 * ld.T);
        z0 = Math.max(0, ld.tE - 0.12 * span); z1 = Math.min(ld.T, ld.tE + span); ztxt = '확대 — 전류가 가장 가파르게 바뀌는 순간';
      }
      const ka = Math.max(0, Math.floor(z0 / dt)), kb = Math.min(nv, Math.ceil(z1 / dt) + 1);
      $('#pd-zh').textContent = `${ztxt} (${tfmt(z0 * US)} ~ ${tfmt(z1 * US)} µs)`;
      P.draw($('#pd-vz'), { series: vser(ka, kb, 900), hLines: hl, xMin: z0 * US, xMax: z1 * US, xLabel: '시간 (µs)', yLabel: '전압 (V)', fmtX: tfmt, fmtY: (v) => P.trim(v, 4), xUnit: ' µs', yUnit: ' V' });
      const est = (imax - imin) * worst;
      metrics($('#pd-vout'), [
        ['최대 강하 (Vdroop)', fx((V - vmin) * 1e3, 1), 'mV', `설정 전압의 ${fx((V - vmin) / V * 100, 2)} %`, 'big'],
        ['최저 전압', fx(vmin, 4), 'V', `${tfmt(kmin * dt * US)} µs에서 · 하한 ${fx(lo, 3)} V`, vmin >= lo ? 'good' : 'bad'],
        ['최고 전압', fx(vmax, 4), 'V', `상한 ${fx(hi, 3)} V`, vmax <= hi ? 'good' : 'bad'],
        ['판정', ok ? '범위 안' : '범위 벗어남', '', `허용 ${fx(lo, 3)} ~ ${fx(hi, 3)} V`, ok ? 'good' : 'bad'],
        ['DC 강하 (I × R)', fx(imax * rdc * 1e3, 2), 'mV', `최대 전류 ${fx(imax, 2)} A × 직류 저항 ${fx(rdc * 1e3, 2)} mΩ`],
        ['ΔI × 최대 |Z|', fx(est * 1e3, 1), 'mV', '주파수 영역으로 어림한 값 (관심 대역)'],
      ]);
      const notes = ld.notes.slice();
      if (ld.prof === 'train') {
        const zf = E.cx.abs(E.pdnZc(m, ld.fp).zd), a1 = 2 * (imax - imin) / Math.PI * Math.sin(Math.PI * ld.duty);
        notes.push(`반복 주파수 ${P.eng(ld.fp)}Hz에서 |Z| = ${fx(zf * 1e3, 1)} mΩ입니다. 전류의 기본파 진폭(≈ 2ΔI/π × sin(π·듀티) = ${fx(a1, 2)} A)에 이 값을 곱한 ${fx(a1 * zf * 1e3, 1)} mV가 버스트가 충분히 이어졌을 때의 리플 진폭(위아래 한쪽) 어림값입니다.`);
      } else notes.push(`에지가 품은 주파수 성분은 대략 0.35 ÷ 상승 시간 = ${P.eng(0.35 / ld.tr)}Hz까지입니다. 이보다 낮은 주파수의 피크들이 울림으로 나타납니다. 전류가 한 번 바뀔 때는 피크를 잠깐만 흔들기 때문에 보통 “ΔI × 최대 |Z|”보다 덜 내려가고, 피크 주파수로 반복되는 부하에서는 그 값에 가까워집니다.`);
      const exp0 = V - it[0] * rdc;
      if (Math.abs((V - dr.vd[0]) - exp0) > Math.max(2e-4, 0.03 * (vmax - vmin))) notes.push('<b>관찰 시간이 짧습니다.</b> 응답이 다 가라앉기 전에 계산 구간이 끝나 앞부분에 꼬리가 섞였습니다. 관찰 시간을 늘리세요.');
      if (dt > ld.tr / 1.9) notes.push(`<b>시간 간격이 거칩니다</b>(Δt = ${P.eng(dt)}s). 관찰 시간을 줄이거나 상승 시간을 늘리면 에지 직후가 더 정확해집니다.`);
      notes.push(`계산: 전류의 주파수 성분마다 V(f) = Z(f) · I(f)를 구해 합쳤습니다(선형 회로, ${N.toLocaleString('en-US')}점 · Δt = ${P.eng(dt)}s). 전원 공급기는 설정 전압을 내는 이상 전원 뒤에 위 그림의 소자가 붙은 것으로 봅니다.`);
      $('#pd-vnote').innerHTML = notes.join(' ');
      $('#pd-vnote').className = 'cap' + (notes.some((t) => t.indexOf('<b>') >= 0) ? ' warnnote' : '');
      LAST.pdn = { zt, worst, pass, total, fmaxI, v: V, rip, i: dI, fpk: worstF, prof: ld.prof, tr: ld.tr * 1e9, fp: ld.fp, vmin, vmax, droop: V - vmin, droopOk: ok, pkg: md.pk, swing: imax - imin, duty: ld.duty, nper: ld.nper };
    },
  };

  /* =================================================================
   * 6. EMI 방사 추정
   * ================================================================= */
  LABS.emi = {
    no: 6, title: 'EMI 방사 추정', ads: 'EMPro / Momentum far-field (정밀 해석), 이 실습은 손계산 수준 추정',
    lead: '클록 신호의 고조파가 신호 루프(차동모드)와 케이블(공통모드)을 통해 얼마나 방사되는지 추정하고 규격 한계선과 비교합니다. 정밀 해석이 아니라 설계 초기에 “어느 쪽이 문제인가”를 가늠하는 도구입니다.',
    controls: () => fld('em-f0', '클록 주파수', 50, 'MHz', { min: 0.1 }) + fld('em-i', '신호 전류 (피크)', 20, 'mA', { min: 0 }) + fld('em-duty', '듀티', 50, '%', { min: 1 }) + fld('em-tr', '상승/하강 시간', 1, 'ns', { min: 0.01 }) +
      fld('em-area', '신호 루프 면적', 2, 'cm²', { min: 0 }) + fld('em-icm', '공통모드 전류 (기본파 피크)', 20, 'µA', { min: 0 }) + fld('em-cab', '케이블 길이', 1, 'm', { min: 0 }) +
      sel('em-lim', '규격 한계', Object.keys(E.LIMITS).map((k) => [k, E.LIMITS[k].name]), 'fccB'),
    results: `<div class="card"><h3>방사 전계 추정과 한계선</h3><canvas class="plot tall" id="em-plot"></canvas><div class="metrics" id="em-out"></div></div>
      <div class="card"><h3>여유가 가장 작은 고조파</h3><div class="tablewrap"><table class="data" id="em-tab"></table></div><p class="cap">차동모드: E = 2.63×10⁻¹⁴·f²·A·I / r, 공통모드: E = 1.26×10⁻⁶·f·L·I / r (L은 λ/4로 제한). 개방 시험장에서 접지면 반사를 포함한 최악 조건 근사입니다.</p></div>`,
    tips: ['공통모드 전류를 0으로 두고 루프 면적만으로 한계를 넘기려면 면적이 얼마나 커야 합니까? 반대로 20 µA의 공통모드 전류가 얼마나 강력한지 비교하세요.',
      '상승시간을 1 ns → 3 ns로 늦추면 어느 주파수부터 고조파가 눈에 띄게 내려갑니까? 두 번째 꺾임점 1/(π·tr)을 확인하세요.',
      '듀티를 정확히 50%로 두면 짝수 고조파가 사라집니다. 49%로 바꾸면 어떻게 됩니까?', '루프 면적을 절반으로 줄이면 차동모드 방사는 6 dB 내려갑니다. 기준면 바로 위로 배선하는 이유입니다.'],
    recipe: ['ADS 회로 시뮬레이터는 방사를 직접 계산하지 않습니다. 먼저 <b>Transient</b> 또는 <b>Harmonic Balance</b>로 신호 전류의 스펙트럼을 구합니다(Data Display에서 <code>fs()</code> 함수로 시간 파형을 스펙트럼으로 변환).',
      '보드 형상에서 나오는 방사는 Layout에서 <b>Momentum</b>(평면 구조) 또는 <b>EMPro</b>(3D, 케이블·섀시 포함)로 EM 해석을 한 뒤 Far Field 결과를 확인합니다.',
      '공통모드 전류의 원인(기준면 슬롯을 넘는 배선, 커넥터 접지 불량)은 SIPro로 리턴 경로를 포함해 추출한 모델에서 찾습니다.',
      '이 실습의 손계산 식으로 “루프 면적과 공통모드 전류 중 무엇이 지배적인가”를 먼저 판단하고, 문제가 되는 구조만 EM 해석으로 확인하는 순서가 효율적입니다.'],
    guideTitle: '구성 — 무엇이 방사하고 어디서 재는가',
    guide() {
      const lim = E.LIMITS[val('em-lim')], f0 = val('em-f0');
      return PG.emi({ f0: raw('em-f0'), period: f0 > 0 ? P.eng(1 / (f0 * 1e6)).replace(/([a-zµ]?)$/, ' $1s') : '–', i: raw('em-i'), duty: raw('em-duty'), tr: raw('em-tr'), area: raw('em-area'), icm: raw('em-icm'), cab: raw('em-cab'), dist: lim ? lim.dist : '', lim: lim ? lim.name : '' });
    },
    adsmap() {
      return [
        ['클록 주파수 · 듀티 · 상승/하강 시간', 'VtPulse 의 <b>Period · Width · Rise · Fall</b>', '<b>다릅니다.</b> ADS는 주파수 대신 주기(Period = 1 ÷ 주파수)를, 듀티 대신 높은 구간의 길이(Width)를 받습니다. Rise = Fall일 때 듀티 ≈ (Width + Rise) ÷ Period입니다.', 'em-f0 em-duty em-tr'],
        ['신호 전류 (피크)', '<b>I_Probe</b> 로 읽은 전류', 'Tran 결과의 전류 파형을 Data Display에서 <code>fs()</code>로 스펙트럼으로 바꿔 고조파 크기를 봅니다.', 'em-i'],
        ['신호 루프 면적 · 케이블 길이 · 공통모드 전류', '(회로 해석에 없음)', '<b>다릅니다.</b> 회로도에는 모양이 없으므로 이런 값이 없습니다. Layout에서 Momentum · EMPro로 EM 해석을 해야 나옵니다.', 'em-area em-cab em-icm'],
        ['규격 한계', 'Data Display 에 직접 그림', '한계선과 측정 거리는 ADS에 내장되어 있지 않습니다. 식으로 그려 넣습니다.', 'em-lim'],
      ];
    },
    run() {
      const f0 = val('em-f0') * 1e6, I = val('em-i') * 1e-3, duty = val('em-duty') / 100, tr = val('em-tr') * 1e-9;
      const area = val('em-area') * 1e-4, icm1 = val('em-icm') * 1e-6, cab = val('em-cab'), lim = E.LIMITS[val('em-lim')];
      const fstop = lim.seg[lim.seg.length - 1][1] <= 1e9 ? 1e9 : 3e9, r = lim.dist;
      const c1 = E.trapHarmonic(1, duty, tr, f0, 1) || 1e-12;
      const xd = [], yd = [], xc = [], yc = [], rowsAll = [];
      const toDb = (e) => 20 * Math.log10(Math.max(e, 1e-12) / 1e-6);
      for (let n = 1; n * f0 <= fstop && n <= 400; n++) {
        const f = n * f0, cn = E.trapHarmonic(1, duty, tr, f0, n);
        const ed = E.eDM(f, area, I * cn / Math.SQRT2, r), ec = E.eCM(f, cab, icm1 * (cn / c1) / Math.SQRT2, r);
        if (f < 30e6) continue;
        const dd = toDb(ed), dc = toDb(ec), tot = toDb(Math.hypot(ed, ec)), l = E.limitAt(lim, f);
        xd.push(f); yd.push(dd); xc.push(f); yc.push(dc);
        if (l != null) rowsAll.push({ n, f, dd, dc, tot, l, margin: l - tot });
      }
      const lx = [], ly = [];
      lim.seg.forEach((s) => { lx.push(s[0], Math.min(s[1], fstop)); ly.push(s[2], s[2]); });
      P.draw($('#em-plot'), {
        series: [{ x: xd, y: yd, color: '--s1', label: '차동모드 (루프)', stems: true, offset: -2 }, { x: xc, y: yc, color: '--s2', label: '공통모드 (케이블)', stems: true, offset: 2 }, { x: lx, y: ly, color: '--warn', label: '한계선', width: 2 }],
        xLog: true, xMin: 30e6, xMax: fstop, yMin: 0, yMax: Math.max(70, Math.max.apply(null, yd.concat(yc).concat([0])) + 16), xLabel: '주파수 (Hz)', yLabel: 'dBµV/m', fmtX: (v) => P.eng(v), fmtY: (v) => P.trim(v, 3), xUnit: 'Hz', yUnit: ' dBµV/m',
      });
      rowsAll.sort((a, b) => a.margin - b.margin);
      const w = rowsAll[0];
      metrics($('#em-out'), w ? [
        ['최소 여유', fx(w.margin, 1), 'dB', `${w.n}차 고조파 ${P.eng(w.f)}Hz`, w.margin < 0 ? 'bad' : w.margin < 6 ? '' : 'good'],
        ['지배적인 방사', w.dc > w.dd ? '공통모드' : '차동모드', '', `차동 ${fx(w.dd, 1)} / 공통 ${fx(w.dc, 1)} dBµV/m`],
        ['스펙트럼 첫 꺾임점', P.eng(f0 / (Math.PI * duty)), 'Hz', '1/(π·τ), 이후 −20 dB/dec'],
        ['둘째 꺾임점', P.eng(1 / (Math.PI * tr)), 'Hz', '1/(π·tr), 이후 −40 dB/dec'],
        ['측정 거리', String(r), 'm', lim.name],
      ] : [['고조파 없음', '–', '', '30 MHz 이상에 고조파가 없습니다']]);
      let tab = '<tr><th>차수</th><th>주파수</th><th>차동모드</th><th>공통모드</th><th>합계</th><th>한계</th><th>여유</th></tr>';
      rowsAll.slice(0, 6).forEach((q) => { tab += `<tr class="${q.margin < 0 ? 'bad' : ''}"><td>${q.n}</td><td>${P.eng(q.f)}Hz</td><td>${fx(q.dd, 1)}</td><td>${fx(q.dc, 1)}</td><td>${fx(q.tot, 1)}</td><td>${fx(q.l, 1)}</td><td>${fx(q.margin, 1)} dB</td></tr>`; });
      $('#em-tab').innerHTML = tab;
      LAST.emi = { margin: w ? w.margin : 99, f0: f0 / 1e6, i: I * 1e3, lim: val('em-lim'), icm: icm1 * 1e6, area: area * 1e4 };
    },
  };

  /* ---------- 미션 ---------- */
  const MISSIONS = [
    { id: 'z50', lab: 'stackup', title: '50 Ω 마이크로스트립', desc: '마이크로스트립 단일 선로, Er 4.3, H 0.2 mm, T 0.035 mm에서 Z0가 50 ± 1 Ω이 되는 폭을 찾으세요.', ok: (L) => { const s = L.stackup; return s && s.g.type === 'ms' && s.g.n === 1 && near(s.g.h, 0.2) && near(s.g.er, 4.3) && near(s.g.t, 0.035) && Math.abs(s.r.z0 - 50) <= 1; } },
    { id: 'd100', lab: 'stackup', title: '100 Ω 차동 스트립라인', desc: '스트립라인 결합 쌍에서 Zdiff가 100 ± 2 Ω이 되는 W와 S를 찾으세요. (H = H2 = 0.2 mm, Er 4.3)', ok: (L) => { const s = L.stackup; return s && s.g.type === 'sl' && s.g.n === 2 && near(s.g.h, 0.2) && near(s.g.h2, 0.2) && Math.abs(s.r.zdiff - 100) <= 2; } },
    { id: 'eye', lab: 'channel', title: '스터브를 잘라 EYE 열기', desc: '“비아 스터브 공진” 예제(20 Gbps)에서 스터브를 없애지 않고 길이만 줄여 EYE 높이를 50% 이상으로 만드세요. 그보다 더 줄여도 EYE가 더 열리지 않는 이유도 생각해 보세요.', ok: (L) => { const c = L.channel; return c && c.hasStub && c.stubMax >= 0.1 && c.rate >= 20 && c.tlLen >= 150 && c.eyeH >= 0.5; } },
    { id: 'odt', lab: 'channel', title: 'ODT와 Ron으로 스윙과 지터 함께 잡기', desc: '“메모리 데이터 채널 · ODT 켬” 예제(ODT → VDDQ, VDDQ 1.2 V)에서 데이터 속도를 6.4 Gbps 이상으로 올리고, 소자는 지우지 않은 채 EYE 높이 600 mV 이상과 DJ(채널 ISI) 9 ps 이하를 함께 만족시키세요. ODT를 키우면 스윙은 커지지만 수신단 반사도 커집니다. 그 반사를 어디에서 흡수할 수 있을까요?', ok: (L) => { const c = L.channel; return c && c.mode === 'pod' && near(c.vddq, 1.2) && c.rate >= 6.4 - 1e-9 && c.els.length >= 6 && c.tlLen >= 86 - 1e-9 && !c.closed && c.eyeHv >= 0.6 && c.djIsi <= 9e-12; } },
    { id: 'casc', lab: 'channel', title: 'S-파라미터로 이은 채널의 속도 한계 찾기', desc: '“S-파라미터 파일 두 개 잇기” 예제(3.2 Gbps)에서 파일 소자 두 개를 둔 채로 데이터 속도를 7 Gbps 이상으로 올리고, RJ 2 ps 이상 · 목표 BER 1e-16 조건에서 “BER에서의 EYE 폭” 0.7 UI 이상과 마스크(폭 0.3 UI · 높이 150 mV 이상) 통과를 함께 확인하세요. 속도를 더 올리면 어느 속도부터 0.7 UI 아래로 내려갑니까? RJ가 차지하는 시간(ps)은 그대로인데 UI만 줄어든다는 점을 떠올려 보세요.', ok: (L) => { const c = L.channel, m = c && c.mask; return c && c.nSnp >= 2 && c.rate >= 7 - 1e-9 && c.rj >= 2e-12 - 1e-18 && c.ber <= 1.01e-16 && c.ewBer >= 0.7 && m && m.ok && m.mw >= 0.3 - 1e-9 && m.mh >= 0.15 - 1e-9; } },
    { id: 'next1', lab: 'xtalk', title: 'NEXT 1% 이하', desc: '마이크로스트립, W 0.35 mm, H 0.2 mm, 결합 길이 100 mm 이상, 가드 없이 NEXT를 1% 이하로 만드는 간격을 찾으세요.', ok: (L) => { const x = L.xtalk; return x && x.g.type === 'ms' && near(x.g.w, 0.35) && near(x.g.h, 0.2) && x.len >= 100 && !x.guard && x.nextPct <= 1; } },
    { id: 'fext0', lab: 'xtalk', title: 'FEXT 없애기', desc: '간격을 W의 2배 이하로 유지한 채(S ≤ 2W), 결합 길이 100 mm 이상·상승시간 100 ps 이하에서 FEXT를 0.5% 이하로 만드세요.', ok: (L) => { const x = L.xtalk; return x && x.g.s <= 2 * x.g.w + 1e-9 && x.len >= 100 && x.tr <= 100 && !x.guard && x.fextPct <= 0.5; } },
    { id: 'xteye', lab: 'xtalk', title: '버스 안에서 EYE 지키기', desc: '가해선이 양쪽에 1개씩 있고 피해선과 같은 방향으로 달리는 조건(5 Gbps 이상, 결합 길이 100 mm 이상, 상승시간 100 ps 이하, 가해선 시간 차 ±0.25 UI 이상)에서, 크로스토크로 잃는 EYE 높이를 10% 이하, 늘어나는 DJ를 0.05 UI 이하로 만드세요. 간격을 벌리는 방법과 구조를 바꾸는 방법 중 어느 쪽이 배선 면적을 덜 씁니까?', ok: (L) => { const x = L.xtalk, e = x && x.eye; return e && e.same && e.nAgg === 2 && e.rate >= 5 - 1e-9 && x.len >= 100 && x.tr <= 100 && Math.abs(e.skew) >= 0.25 - 1e-9 && !e.closed0 && e.lossPct <= 10 && isFinite(e.djAdd) && e.djAdd * e.rate * 1e9 <= 0.05; } },
    { id: 'term', lab: 'reflect', title: '오버슈트 5% 이하', desc: '드라이버 15 Ω, 선로 150 mm 이상, 상승시간 300 ps 이하 조건에서 수신단 오버슈트를 5% 이하로 만들되 최종 전압은 구동 전압의 90% 이상을 유지하세요.', ok: (L) => { const r = L.reflect; return r && near(r.rdrv, 15) && r.len >= 150 && r.tr <= 300 && r.over <= 5 && r.vfin >= 0.9 * r.vdd; } },
    { id: 'pdn', lab: 'pdn', title: '목표 임피던스 만족', desc: '1.0 V, 리플 5%, 과도전류 2 A(목표 25 mΩ), 관심 대역 50 MHz 이상 조건에서 캐패시터 총 12개 이하로 목표를 만족시키세요.', ok: (L) => { const p = L.pdn; return p && near(p.v, 1) && near(p.rip, 5) && p.i >= 2 && p.fmaxI >= 50e6 && p.total <= 12 && p.pass; } },
    { id: 'droop', lab: 'pdn', title: '계단 부하에서 전압 지키기', desc: '1.0 V, 리플 ±5%, 계단 부하(ΔI 2 A 이상, 상승 시간 10 ns 이하), 캐패시터 총 12개 이하 조건에서 전압이 0.95 ~ 1.05 V를 벗어나지 않게 만드세요. 목표 임피던스를 만족시킨 구성이 여기서도 통하는지 비교해 보세요.', ok: (L) => { const p = L.pdn; return p && p.prof === 'step' && near(p.v, 1) && near(p.rip, 5) && p.i >= 2 && p.tr <= 10 + 1e-9 && p.total <= 12 && p.droopOk; } },
    { id: 'reson', lab: 'pdn', title: '최악 주파수 부하 버티기', desc: '“반복 펄스” 부하(ΔI 2 A 이상, 듀티 40 ~ 60%, 버스트 안에 10주기 이상)의 반복 주파수를 |Z|가 가장 높은 주파수에 맞춘 채로(버튼 사용) 1.0 V ±5% 범위를 지키세요. 캐패시터는 모두 16개 이하입니다.', ok: (L) => { const p = L.pdn; return p && p.prof === 'train' && near(p.v, 1) && near(p.rip, 5) && p.i >= 2 && p.fpk > 0 && Math.abs(p.fp - p.fpk) / p.fpk <= 0.05 && p.duty >= 0.4 - 1e-9 && p.duty <= 0.6 + 1e-9 && p.nper >= 10 && p.total <= 16 && p.droopOk; } },
    { id: 'emi', lab: 'emi', title: 'Class B 6 dB 여유', desc: '클록 50 MHz 이상, 신호 전류 20 mA 이상, 공통모드 전류 5 µA 이상을 유지하면서 FCC Class B 한계에 6 dB 이상 여유를 확보하세요.', ok: (L) => { const e = L.emi; return e && e.f0 >= 50 && e.i >= 20 && e.icm >= 5 && e.lim === 'fccB' && e.margin >= 6; } },
  ];
  function missionState() { return STORE.get('missions', {}); }
  function renderMissions(key) {
    const box = $('#ms-' + key); if (!box) return;
    const done = missionState();
    box.innerHTML = MISSIONS.filter((m) => m.lab === key).map((m) => `<li class="${done[m.id] ? 'done' : ''}"><span class="badge">${done[m.id] ? '달성' : '도전'}</span><div><b>${m.title}</b><p>${m.desc}</p></div></li>`).join('');
  }
  function checkMissions(key) {
    const done = missionState(); let changed = false;
    MISSIONS.filter((m) => m.lab === key).forEach((m) => { let ok = false; try { ok = !!m.ok(LAST); } catch (e) { ok = false; } if (ok && !done[m.id]) { done[m.id] = true; changed = true; toast('미션 달성: ' + m.title); } });
    if (changed) { STORE.set('missions', done); document.dispatchEvent(new CustomEvent('adslab:progress')); }
    renderMissions(key);
  }
  function toast(msg, ms) {
    const t = $('#toast'); if (!t) return;
    t.textContent = msg; t.classList.add('on'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), ms || 3200);
  }

  /* ---------- 실습실 화면 구성 ---------- */
  function build(key) {
    const lab = LABS[key], root = $('#view-lab-' + key);
    root.innerHTML = `<header class="vhead"><p class="eyebrow">실습실 ${lab.no} · ADS 대응 기능: ${lab.ads}</p><h1>${lab.title}</h1><p class="lead">${lab.lead}</p></header>
      <div class="labgrid">
        <form class="panel controls" id="f-${key}" autocomplete="off"><h2>입력</h2>${lab.controls()}
          <div class="runrow"><button type="submit" class="run">해석 실행 <kbd>F7</kbd></button><span class="status" id="st-${key}" role="status"></span></div></form>
        <div class="results">${lab.guide ? `<div class="card"><h3>${lab.guideTitle || '입력값이 가리키는 곳'}</h3><div class="pgwrap" id="pg-${key}"></div><p class="cap">입력 칸을 선택하거나 마우스를 올리면 그림에서 그 값의 자리가 강조됩니다. 그림의 이름표를 누르면 해당 입력 칸으로 갑니다. 값을 고치면 그림의 숫자도 바로 바뀝니다.</p></div>` : ''}${lab.results}${lab.formula ? `<div class="card"><h3>${lab.formulaTitle}</h3><div class="fxwrap" id="fx-${key}"></div></div>` : ''}</div>
      </div>
      <div class="labfoot">
        <section class="panel"><h2>미션</h2><ul class="missions" id="ms-${key}"></ul></section>
        <section class="panel"><h2>이렇게 바꿔 보세요</h2><ul class="tips">${lab.tips.map((t) => `<li>${t}</li>`).join('')}</ul></section>
        ${lab.adsmap ? `<section class="panel wide"><h2>입력값을 ADS 파라미터와 맞춰 보기</h2><p class="cap">이 실습의 입력 칸이 ADS에서는 어느 소자의 어느 파라미터인지, 그리고 정의가 다른 곳은 어디인지 정리했습니다. 줄에 마우스를 올리면 위 그림과 입력 칸에서 같은 값이 강조됩니다.</p><div class="tablewrap"><table class="data adsmap" id="am-${key}"></table></div></section>` : ''}
        <section class="panel wide"><h2>ADS에서 같은 실험 하기</h2><ol class="recipe">${lab.recipe.map((t) => `<li>${t}</li>`).join('')}</ol><p class="cap">메뉴 이름과 위치는 ADS 버전에 따라 조금씩 다릅니다. 찾기 어려우면 ADS의 Help &gt; Topics and Index에서 소자 이름으로 검색하세요.</p></section>
      </div>`;
    loadForm(key);
    const form = $('#f-' + key);
    updateShow(form);
    form.addEventListener('change', () => { updateShow(form); updateGuide(key); });
    form.addEventListener('input', () => { updateGuide(key); $$('.xwrap', root).forEach((w) => w.classList.add('stale')); });
    form.addEventListener('submit', (e) => { e.preventDefault(); runLab(key); });
    // 입력 칸 ↔ 그림 연결: 올리거나 선택하면 양쪽이 함께 강조되고, 그림의 이름표를 누르면 입력 칸으로 간다
    const st = hlState[key] = { focus: '', hover: '' };
    form.addEventListener('focusin', (e) => {
      st.focus = pidOf(e.target); applyHl(key);
      // 그림이 카드보다 넓어 가로로 밀려 있으면, 선택한 입력의 이름표가 보이는 곳까지 그림을 옮긴다
      const wrap = $('#pg-' + key), hit = wrap && st.focus ? wrap.querySelector('.pp.pghl') : null;
      if (hit && wrap.scrollWidth > wrap.clientWidth + 1) {
        const a = hit.getBoundingClientRect(), b = wrap.getBoundingClientRect();
        if (a.left < b.left + 4) wrap.scrollLeft += a.left - b.left - 12;
        else if (a.right > b.right - 4) wrap.scrollLeft += a.right - b.right + 12;
      }
    });
    form.addEventListener('focusout', () => { st.focus = ''; applyHl(key); });
    root.addEventListener('mouseover', (e) => {
      const g = e.target.closest ? e.target.closest('[data-p]') : null;
      const id = form.contains(e.target) ? pidOf(e.target) : g ? g.getAttribute('data-p') : '';
      if (id !== st.hover) { st.hover = id; applyHl(key); }
    });
    root.addEventListener('mouseleave', () => { st.hover = ''; applyHl(key); });
    root.addEventListener('click', (e) => {
      const g = e.target.closest ? e.target.closest('[data-p]') : null; if (!g || form.contains(g)) return;
      const inp = g.getAttribute('data-p').split(' ').map(inputOf).find((el) => el && !el.closest('[hidden]')); if (!inp) return;
      inp.focus(); if (inp.select && inp.type !== 'checkbox') inp.select();
      st.focus = pidOf(inp); applyHl(key);
    });
    if (lab.init) lab.init();
    updateGuide(key);
    renderMissions(key);
    lab.built = true;
  }
  /* ---------- 입력값 안내 그림 · ADS 대응표 ---------- */
  const hlState = {};
  function pidOf(t) { // 입력 요소 → 그림에서 쓰는 이름
    if (!t || !t.closest) return '';
    const row = t.closest('.elrow, .caprow');
    if (row) { const inp = row.querySelector('[data-i]'); return inp ? (row.classList.contains('elrow') ? 'ch-el-' : 'pd-cap-') + inp.dataset.i : ''; }
    const fl = t.closest('.fld'), inp = fl ? fl.querySelector('input[id], select[id]') : null;
    return inp ? inp.id : '';
  }
  function inputOf(id) {
    let m = /^ch-el-(\d+)$/.exec(id); if (m) return $('#ch-els [data-i="' + m[1] + '"][data-k]') || $('#ch-els [data-i="' + m[1] + '"]');
    m = /^pd-cap-(\d+)$/.exec(id); if (m) return $('#pd-caps [data-i="' + m[1] + '"]');
    return document.getElementById(id);
  }
  function applyHl(key) {
    const root = $('#view-lab-' + key), st = hlState[key]; if (!root || !st) return;
    $$('.pghl', root).forEach((el) => el.classList.remove('pghl'));
    (st.hover || st.focus || '').split(' ').filter(Boolean).forEach((id) => { // 한 이름표가 입력 여러 개를 가리킬 수 있다
      $$('[data-p~="' + id + '"]', root).forEach((el) => el.classList.add('pghl'));
      const inp = inputOf(id), box = inp ? inp.closest('.elrow, .caprow, .fld') : null;
      if (box && !box.hidden) box.classList.add('pghl');
    });
  }
  function updateGuide(key) {
    const lab = LABS[key], g = $('#pg-' + key), m = $('#am-' + key), f = $('#fx-' + key);
    try {
      if (g && lab.guide) g.innerHTML = lab.guide();
      if (f && lab.formula) f.innerHTML = lab.formula();
      if (m && lab.adsmap) m.innerHTML = '<tr><th>이 실습의 입력</th><th>ADS에서는</th><th>같은 점 · 다른 점</th></tr>' + lab.adsmap().filter(Boolean).map((r) => `<tr${r[3] ? ` data-p="${r[3]}"` : ''}><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('');
    } catch (e) { /* 입력을 고치는 도중(빈 칸 등)에는 이전 그림을 그대로 둔다 */ }
    applyHl(key);
  }
  function runLab(key) {
    const lab = LABS[key], st = $('#st-' + key);
    st.textContent = '해석 중…'; st.className = 'status busy';
    setTimeout(() => {
      try {
        const t0 = performance.now();
        lab.run();
        st.textContent = `완료 · ${Math.round(performance.now() - t0)} ms`; st.className = 'status';
        saveForm(key); checkMissions(key);
        $$('.xwrap', $('#view-lab-' + key)).forEach((w) => w.classList.remove('stale'));
        updateGuide(key);
      } catch (e) { st.textContent = '오류: ' + e.message; st.className = 'status err'; if (window.console) console.error(e); }
    }, 20);
  }
  function show(key) {
    const lab = LABS[key]; if (!lab) return;
    if (!lab.built) { build(key); runLab(key); } else { P.redrawAll(); redrawXsecs(); }
  }
  window.LAB = { show, run: runLab, LABS, MISSIONS, missionState, LAST, toast, snp: SNP, saveText };
})();

/* ADS Study Lab — 단축키 · 퀴즈 · 용어 */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const STORE = window.STORE;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; } return a; };

  /* ---------- 단축키 ---------- */
  // src: 1 = ADS Schematic Capture and Layout 매뉴얼(2011.01), 2 = ADS Data Display 매뉴얼(2011.01), 3 = Iowa State EE507 ADS 튜토리얼
  const KEYS = [
    ['Schematic', 'F7', 'Simulate — 시뮬레이션 실행', 3],
    ['Schematic', 'F5', 'Move Component Text — 소자 이름·파라미터 글자만 옮기기', '1, 3'],
    ['Schematic', 'Ctrl + R', 'Rotate — 선택한 소자를 90° 회전', '1, 3'],
    ['Schematic', 'Ctrl + M', 'Move — 선택한 대상 이동', 3],
    ['Schematic', 'Ctrl + C', 'Copy — 복사', 3],
    ['Schematic / Layout', 'Ctrl + Z', 'Undo — 마지막 편집 취소', '1, 3'],
    ['Schematic / Layout', 'Ctrl + Y', 'Redo — 취소한 편집 다시 실행', 1],
    ['Schematic / Layout', 'Esc', 'End Command — 진행 중인 명령(배선, 배치, 눈금자 등) 끝내기', 1],
    ['Schematic / Layout', 'Shift + 클릭', '선택 집합에 추가하거나 빼기', 1],
    ['Layout', 'Ctrl + Shift + C', '클릭한 도형의 레이어를 현재 입력 레이어로 지정', 1],
    ['Layout', ', (쉼표)', '트레이스 입력 중 한 층 아래 배선 레이어로 전환', 1],
    ['Layout', '. (마침표)', '트레이스 입력 중 한 층 위 배선 레이어로 전환', 1],
    ['Data Display', 'Ctrl + N', 'New — 새 Data Display', 2],
    ['Data Display', 'Ctrl + O', 'Open — 열기', 2],
    ['Data Display', 'Ctrl + S', 'Save — 저장', 2],
    ['Data Display', 'Ctrl + P', 'Print — 인쇄', 2],
    ['Data Display', 'Ctrl + F', 'View All — 전체 보기', 2],
    ['Data Display', 'Ctrl + A', 'Select All — 모두 선택', 2],
    ['Data Display', 'Ctrl + X / C / V', 'Cut / Copy / Paste', 2],
    ['Data Display', 'Del', 'Delete — 선택 항목 삭제', 2],
    ['Data Display', 'Ctrl + Shift + D', 'Window > New — 같은 표시를 새 창으로', 2],
    ['Data Display', 'Ctrl + F4', 'Window > Close — 창 닫기', 2],
    ['Data Display', 'F1', 'Help — Topics and Index', 2],
    ['Data Display', 'Shift + F1', "What's This? — 클릭한 항목의 도움말", 2],
  ];
  const SUGGEST = [
    ['Z', 'View > Zoom Area', '확대할 영역을 자주 지정하므로'],
    ['S', 'Simulate > Simulation Setup', '데이터셋 이름을 바꿔 가며 비교할 때'],
    ['A', 'Activate', '꺼 둔 소자·컨트롤러 다시 켜기'],
    ['D', 'Deactivate', '소자를 지우지 않고 잠시 빼기'],
    ['X', 'Edit > Move > Move & Disconnect', '배선을 끊으며 이동'],
  ];
  const MY_DEFAULT = ['Insert > Wire (배선)', 'Insert > Wire/Pin Label (노드 이름)', 'View > View All (Schematic)', 'View > Zoom Area', 'Push Into Hierarchy / Pop Out', 'Deactivate or Activate', 'Simulate > Tuning', 'Insert > GROUND', 'Insert > VAR', 'Marker > New (Data Display)', 'Insert > Path / Trace (Layout)', 'Insert > Ruler (Layout)'];

  function renderKeys() {
    const srcName = { 1: '매뉴얼①', 2: '매뉴얼②', 3: '튜토리얼③' };
    const srcTxt = (s) => String(s).split(',').map((x) => srcName[x.trim()]).join(' · ');
    const body = (rows) => rows.map((k) => `<tr data-q="${esc((k[0] + ' ' + k[1] + ' ' + k[2]).toLowerCase())}"><td>${k[0]}</td><td><kbd>${esc(k[1])}</kbd></td><td>${esc(k[2])}</td><td class="src">${srcTxt(k[3])}</td></tr>`).join('');
    $('#keys-table').innerHTML = '<tr><th>창</th><th>키</th><th>명령</th><th>확인한 자료</th></tr>' + body(KEYS);
    $('#keys-suggest').innerHTML = '<tr><th>키</th><th>명령</th><th>이유</th></tr>' + SUGGEST.map((s) => `<tr><td><kbd>${s[0]}</kbd></td><td>${s[1]}</td><td>${s[2]}</td></tr>`).join('');
    $('#keys-search').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      $$('#keys-table tr[data-q]').forEach((tr) => { tr.hidden = q && !tr.dataset.q.includes(q); });
    });
    renderMy();
    $('#my-add').addEventListener('click', () => { const my = getMy(); my.push({ cmd: '', key: '' }); STORE.set('mykeys', my); renderMy(); });
    $('#my-table').addEventListener('change', (e) => {
      const t = e.target; if (t.dataset.i == null) return;
      const my = getMy(); my[+t.dataset.i][t.dataset.k] = t.value; STORE.set('mykeys', my);
    });
    $('#my-table').addEventListener('click', (e) => { if (e.target.dataset.del == null) return; const my = getMy(); my.splice(+e.target.dataset.del, 1); STORE.set('mykeys', my); renderMy(); });
    $('#kq-start').addEventListener('click', startKeyQuiz);
  }
  function getMy() { return STORE.get('mykeys', null) || MY_DEFAULT.map((c) => ({ cmd: c, key: '' })); }
  function renderMy() {
    const my = getMy();
    $('#my-table').innerHTML = '<tr><th>명령</th><th>내 ADS에서 확인한 키</th><th></th></tr>' + my.map((m, i) =>
      `<tr><td><input type="text" data-i="${i}" data-k="cmd" value="${esc(m.cmd)}" aria-label="명령" placeholder="메뉴 > 명령"></td><td><input type="text" data-i="${i}" data-k="key" value="${esc(m.key)}" aria-label="키" placeholder="예: Ctrl + W"></td><td><button type="button" class="icon" data-del="${i}" aria-label="삭제">×</button></td></tr>`).join('');
  }
  let kq = null;
  function startKeyQuiz() {
    const pool = KEYS.map((k) => ({ win: k[0], key: k[1], cmd: k[2] })).concat(getMy().filter((m) => m.cmd && m.key).map((m) => ({ win: '내 단축키', key: m.key, cmd: m.cmd })));
    kq = { list: shuffle(pool).slice(0, 10), i: 0, ok: 0, pool };
    nextKeyQ();
  }
  function nextKeyQ() {
    const box = $('#kq-box');
    if (kq.i >= kq.list.length) {
      box.innerHTML = `<p class="qresult"><b>${kq.ok} / ${kq.list.length}</b> 정답</p><p class="cap">틀린 항목은 ADS를 열어 직접 세 번씩 눌러 보세요. 손이 기억합니다.</p>`;
      const best = STORE.get('kqBest', 0); if (kq.ok > best) STORE.set('kqBest', kq.ok);
      return;
    }
    const q = kq.list[kq.i];
    const others = shuffle(kq.pool.filter((p) => p.key !== q.key).map((p) => p.key).filter((v, i, a) => a.indexOf(v) === i)).slice(0, 3);
    const opts = shuffle(others.concat([q.key]));
    box.innerHTML = `<p class="qnum">${kq.i + 1} / ${kq.list.length} · ${esc(q.win)} 창</p><p class="qtext">${esc(q.cmd)}</p><div class="opts">${opts.map((o) => `<button type="button" class="opt" data-v="${esc(o)}"><kbd>${esc(o)}</kbd></button>`).join('')}</div><p class="qfb" id="kq-fb"></p>`;
    $$('.opt', box).forEach((b) => b.addEventListener('click', () => {
      if (box.dataset.lock === '1') return; box.dataset.lock = '1';
      const good = b.dataset.v === q.key; if (good) kq.ok++;
      $$('.opt', box).forEach((x) => { if (x.dataset.v === q.key) x.classList.add('right'); else if (x === b) x.classList.add('wrong'); });
      $('#kq-fb').textContent = good ? '맞았습니다.' : `정답은 ${q.key} 입니다.`;
      setTimeout(() => { box.dataset.lock = '0'; kq.i++; nextKeyQ(); }, good ? 700 : 1600);
    }));
  }

  /* ---------- 퀴즈 ---------- */
  const QUIZ = [
    ['SI', '50 Ω 선로 끝이 개방(고임피던스 입력)되어 있습니다. 끝에서의 반사계수는?', ['−1', '0', '+0.5', '+1'], 3, 'Γ = (ZL − Z0)/(ZL + Z0)에서 ZL → ∞이면 +1입니다. 입사파와 같은 크기의 파가 같은 부호로 되돌아가 끝단 전압이 두 배가 됩니다.'],
    ['SI', '마이크로스트립의 폭을 넓히면 특성 임피던스는?', ['올라간다', '내려간다', '변하지 않는다', '유전율에 따라 다르다'], 1, '폭이 넓어지면 단위 길이당 C가 커지고 L은 작아져 Z0 = √(L/C)가 내려갑니다.'],
    ['SI', '상승시간 200 ps인 신호의 유효 대역폭(무릎 주파수)에 가장 가까운 값은?', ['350 MHz', '1.75 GHz', '5 GHz', '20 GHz'], 1, 'BW ≈ 0.35 / tr = 0.35 / 200 ps = 1.75 GHz. 클록 주파수가 아니라 에지 속도가 대역폭을 정합니다.'],
    ['SI', '드라이버 출력저항이 15 Ω, 선로가 50 Ω일 때 직렬 종단 저항으로 알맞은 값은?', ['35 Ω', '50 Ω', '65 Ω', '100 Ω'], 0, '드라이버 저항 + 직렬 저항 = Z0가 되도록 합니다. 50 − 15 = 35 Ω.'],
    ['SI', 'TDR 파형에서 임피던스가 순간적으로 아래로 꺼졌다가 돌아옵니다. 가장 그럴듯한 원인은?', ['직렬 인덕턴스(본드와이어)', '병렬 정전용량(패드, 비아)', '개방 끝', '선로 손실'], 1, '용량성 불연속은 순간적으로 임피던스를 낮춥니다. 유도성 불연속은 위로 솟습니다.'],
    ['S-파라미터', 'S11 = −20 dB는 입사 전압의 몇 %가 반사된다는 뜻입니까?', ['0.1 %', '1 %', '5 %', '10 %'], 3, '20·log10(0.1) = −20 dB. 전압 기준 10 %, 전력 기준 1 %입니다.'],
    ['S-파라미터', 'S21 곡선에 특정 주파수에서만 깊은 골이 생겼습니다. 가장 먼저 의심할 것은?', ['유전체 손실(TanD)이 큰 기판 재질', '표피 효과로 늘어난 도체 저항', '비아 스터브 같은 1/4 파장 공진', '측정 장비의 바닥 잡음'], 2, '손실은 주파수에 따라 완만하게 늘어납니다. 좁고 깊은 골은 스터브 공진의 특징이며 f ≈ c/(4·L·√εr)에서 나타납니다.'],
    ['S-파라미터', '4포트 S-파라미터에서 포트 1→2, 3→4가 각각 한 선로일 때 S31이 뜻하는 것은?', ['삽입손실', '반사손실', '근단 누화(NEXT)', '원단 누화(FEXT)'], 2, '포트 3은 피해선의 근단(가해 신호가 들어간 쪽)이므로 S31은 NEXT, S41은 FEXT입니다. 포트 번호 규약은 파일마다 다르니 항상 먼저 확인하세요.'],
    ['S-파라미터', '수동 소자로만 이루어진 채널의 S21 크기가 어떤 주파수에서 0 dB를 넘습니다. 이 데이터는?', ['정상이다 (공진이면 넘을 수 있다)', '수동성(passivity)을 위반했다', '상호성(reciprocity)을 위반했다', '인과성(causality)을 위반했다'], 1, '수동 회로는 에너지를 만들 수 없습니다. 측정·보정 오류나 보간 문제를 의심하고, 시간 영역 시뮬레이션 전에 바로잡아야 합니다.'],
    ['크로스토크', '충분히 긴 결합 구간에서 결합 길이를 두 배로 늘리면 NEXT 피크는?', ['길이에 비례해 두 배가 된다', '손실 때문에 절반으로 줄어든다', '거의 그대로이고 폭만 넓어진다', '길이의 제곱에 비례해 네 배가 된다'], 2, 'NEXT는 왕복 지연이 상승시간보다 길어지면 Kb·V에서 포화됩니다. 길이가 늘면 펄스 폭(2·Td)만 늘어납니다.'],
    ['크로스토크', '이상적인 스트립라인에서 FEXT가 거의 0인 이유는?', ['기준면이 두 개라 결합 자체가 없어서', '용량 결합과 유도 결합의 비율이 같아서', '유전체 손실이 누화를 모두 흡수해서', '임피던스가 낮아 유도 전압이 작아서'], 1, '균질한 유전체에서는 Cm/C = Lm/L이 되어 원단으로 가는 두 성분이 상쇄됩니다. 짝수·홀수 모드의 속도가 같다는 말과 같습니다.'],
    ['크로스토크', '누화를 줄이는 데 가장 효과가 작은 방법은?', ['선 간격을 넓힌다', '기준면과의 거리를 줄인다', '선 폭을 넓힌다', '결합 길이를 줄인다'], 2, '간격과 기준면 거리가 결합을 직접 결정합니다. 폭을 넓히는 것은 임피던스를 바꿀 뿐, 같은 간격이면 결합을 크게 줄이지 못합니다.'],
    ['PI', '1.0 V 전원, 허용 리플 5 %, 과도 전류 2 A일 때 목표 임피던스는?', ['0.25 mΩ', '2.5 mΩ', '10 mΩ', '25 mΩ'], 3, 'Zt = V × 리플 / ΔI = 1.0 × 0.05 / 2 = 25 mΩ.'],
    ['PI', '0.1 µF 캐패시터의 장착 인덕턴스가 1 nH입니다. 자기공진 주파수에 가장 가까운 값은?', ['16 MHz', '50 MHz', '160 MHz', '1.6 GHz'], 0, 'f = 1/(2π√(LC)) = 1/(2π√(1e-9 × 1e-7)) ≈ 15.9 MHz. 이 위에서는 캐패시터가 인덕터처럼 보입니다.'],
    ['PI', '두 종류의 캐패시터 사이 주파수에서 PDN 임피던스가 뾰족하게 솟았습니다. 이 현상은?', ['자기공진(직렬 공진)', '반공진(병렬 공진)', '표피 효과(도체 저항 증가)', 'IR 드롭(직류 전압 강하)'], 1, '큰 캡의 ESL과 작은 캡의 C가 병렬 공진해 피크를 만듭니다. 중간 값을 추가하거나 ESR·수량으로 누릅니다.'],
    ['EMI', '케이블에 흐르는 공통모드 전류가 차동모드 루프 전류보다 훨씬 작아도 방사가 큰 이유는?', ['공통모드 전류의 주파수가 항상 더 높아서', '케이블이 루프보다 훨씬 효율적인 안테나라서', '케이블에 걸리는 전압이 보드보다 높아서', '공통모드에는 더 엄격한 한계가 적용돼서'], 1, '수 cm² 루프에 비해 1 m 케이블은 전기적으로 큰 안테나입니다. 수 µA의 공통모드 전류만으로 Class B 한계를 넘을 수 있습니다.'],
    ['EMI', '클록의 상승시간을 늦추면 스펙트럼에서 달라지는 것은?', ['기본파의 크기가 가장 크게 줄어든다', '모든 고조파가 같은 비율로 줄어든다', '1/(π·tr) 위의 고조파가 더 빨리 줄어든다', '짝수 고조파만 골라서 사라진다'], 2, '사다리꼴 파형의 포락선은 1/(π·tr)부터 −40 dB/decade로 떨어집니다. 상승시간을 늦추면 이 꺾임점이 낮은 주파수로 내려옵니다.'],
    ['EMI', '고속 신호선이 기준면의 슬롯(분할)을 가로지르면 생기는 문제는?', ['선로 임피던스가 그 구간에서 낮아진다', '리턴 전류가 돌아가며 루프 면적이 커진다', '유전체 손실이 줄어 파형이 날카로워진다', '전파 지연이 줄어 타이밍이 앞당겨진다'], 1, '리턴 전류가 슬롯을 돌아가면서 루프 인덕턴스와 방사가 커지고, 이웃 신호와 공통 임피던스 결합도 생깁니다.'],
    ['ADS', 'ADS Schematic에서 S-파라미터 시뮬레이션에 반드시 필요한 두 가지는?', ['Tran 컨트롤러와 VtPulse', 'S_Param 컨트롤러와 Term', 'DC 컨트롤러와 V_DC', 'HB 컨트롤러와 P_1Tone'], 1, 'Term이 포트(기준 임피던스)를 정의하고 S_Param 컨트롤러가 주파수 스윕을 정의합니다.'],
    ['ADS', 'MLIN 소자를 놓았는데 시뮬레이션이 기판 정보를 찾지 못한다는 오류가 납니다. 빠뜨린 것은?', ['Term', 'MSUB', 'VAR', 'GROUND'], 1, '마이크로스트립 소자는 기판 정의 소자 MSUB(H, Er, T, TanD 등)를 참조합니다. Subst 파라미터의 이름이 MSUB 인스턴스 이름과 같아야 합니다.'],
    ['SI', 'RJ 2 ps(rms), DJ 10 ps인 링크에서 BER 10⁻¹² 기준 총 지터(TJ)에 가장 가까운 값은? (듀얼 디랙, 2Q = 14.07)', ['12 ps', '24 ps', '38 ps', '52 ps'], 2, 'TJ = DJ + 2Q · RJ = 10 + 14.07 × 2 = 38.1 ps. RJ는 rms 값에 BER에 따른 배수를 곱해 더합니다.'],
    ['SI', 'POD 종단(ODT가 VDDQ에 연결)에서 VDDQ 1.2 V, Ron 40 Ω, ODT 60 Ω입니다. 선형 모델로 본 Low 레벨은?', ['0 V', '0.48 V', '0.60 V', '0.72 V'], 1, 'Low = VDDQ × Ron / (Ron + ODT) = 1.2 × 40 / 100 = 0.48 V. High는 VDDQ 그대로이므로 스윙은 0.72 V, 가운데는 0.84 V입니다.'],
    ['SI', '수신단 ODT를 키워 스윙을 늘렸더니 EYE의 교차점이 퍼졌습니다. 송신 쪽에서 할 수 있는 가장 직접적인 대책은?', ['Ron을 선로 임피던스에 가깝게 맞춘다', 'Ron을 낼 수 있는 가장 낮은 값으로 내린다', '출력 상승시간을 지금보다 더 빠르게 한다', '데이터 속도를 높여 UI를 줄인다'], 0, '수신단에서 반사된 파가 송신단에서 다시 튕겨 ISI가 됩니다. Ron이 Z0와 같으면 되돌아온 반사를 흡수합니다.'],
    ['S-파라미터', '보드 .s2p와 패키지 .s2p를 직렬로 이은 채널의 S21을 구하는 올바른 방법은?', ['두 파일의 S21을 dB로 더하면 항상 정확하다', '두 S-행렬을 그대로 곱한 뒤 정규화한다', '각각 ABCD(또는 T) 행렬로 바꿔 곱한 뒤 S로 되돌린다', '두 S11을 더한 값을 1에서 빼서 구한다'], 2, 'S-행렬은 직렬 연결에서 곱해지지 않습니다. dB 덧셈은 경계에서 반사가 없을 때만 맞는 근사입니다. ADS에서는 S2P 소자를 배선으로 이으면 해석기가 이 계산을 합니다.'],
    ['S-파라미터', '측정한 S-파라미터에서 픽스처(커넥터 · 인입 선로)의 영향을 빼는 작업은?', ['수동성 보정', '디임베딩', '재정규화', '외삽'], 1, '측정 = 픽스처 · DUT · 픽스처이므로 픽스처 행렬의 역행렬을 앞뒤에 곱해 DUT만 남깁니다. 픽스처 모델은 2x-thru 측정이나 EM 해석으로 얻습니다.'],
    ['S-파라미터', '20 MHz에서 시작하는 .s2p로 PRBS 과도 해석을 했더니 0이 길게 이어진 뒤의 레벨이 이상합니다. 가장 먼저 확인할 것은?', ['최고 주파수', 'DC 점의 외삽', '기준 임피던스', '포트 수'], 1, '0이나 1이 길게 이어질 때의 레벨은 DC 응답이 정합니다. 파일에 DC 점이 없으면 해석기가 외삽하므로, 외삽된 값이 저항 분압으로 계산한 값과 맞는지 봅니다.'],
    ['크로스토크', '같은 방향으로 달리는 버스에서 가해선과 피해선의 에지가 동시에 도착합니다(시간 차 0). FEXT가 주로 닫는 것은?', ['EYE 높이', 'EYE 폭(지터)', 'DC 레벨', '어느 것도 아니다'], 1, 'FEXT 펄스는 가해선 에지와 함께 도착하므로, 피해선의 에지와 겹치면 에지 시점을 밀어 지터가 됩니다. 반 UI 어긋나면 EYE 가운데에 떨어져 높이를 깎습니다.'],
    ['크로스토크', '옆 선이 반대 방향으로 신호를 보냅니다. 이 가해선이 피해선 수신단에 주는 누화의 특징은?', ['좁은 펄스라 시간 차를 맞추면 피할 수 있다', '넓고 낮은 펄스라 시간 차로 피하기 어렵다', '결합 길이에 비례해 끝없이 커진다', '상승시간이 느릴수록 오히려 커진다'], 1, '반대 방향 가해선의 근단이 피해선의 수신단 쪽이므로 NEXT가 들어옵니다. NEXT는 폭이 왕복 지연만큼 넓어 어느 시점에 샘플링해도 걸립니다. 간격과 기준면 거리로 줄여야 합니다.'],
    ['PI', '캐패시터들의 합성 ESL이 0.5 nH입니다. 부하 전류가 10 ns 동안 2 A 늘면 처음 순간의 전압 강하는?', ['1 mV', '10 mV', '100 mV', '1 V'], 2, 'ΔV = L · ΔI / tr = 0.5 nH × 2 A / 10 ns = 100 mV. 처음 순간의 깊이는 C가 아니라 인덕턴스와 전류 기울기가 정합니다.'],
    ['PI', 'PDN 임피던스에 5 MHz, 100 mΩ 봉우리가 있습니다. 부하 전류 1 A(pk-pk)가 5 MHz 사각파로 반복되면 전압 리플(pk-pk)은 대략?', ['25 mV', '64 mV', '127 mV', '400 mV'], 2, '사각파의 기본파 성분이 봉우리를 계속 때립니다. Vpk-pk ≈ (4/π) × Z × ΔI = 1.27 × 0.1 × 1 = 127 mV. 계단 한 번보다 훨씬 큽니다.'],
    ['PI', '보드에서 본 PDN 임피던스는 목표를 만족하는데 칩에서는 전압이 크게 꺼집니다. 가장 그럴듯한 원인은?', ['보드 벌크 캐패시터의 용량이 모자라서', '소켓·패키지 인덕턴스와 칩 쪽 캐패시턴스의 반공진', '전원 공급기 출력의 직류 저항이 커서', '전원 플레인의 면적이 지나치게 넓어서'], 1, '칩은 패키지 인덕턴스 뒤에서 PDN을 봅니다. 이 L과 칩 쪽 C가 수십 ~ 수백 MHz에서 병렬 공진해, 보드에서는 보이지 않는 봉우리를 만듭니다.'],
    ['ADS', 'ADS에서 칩의 부하 전류를 “시간–전류 표”로 넣어 Vdroop을 볼 때 쓰는 소자와 컨트롤러는?', ['VtPulse + S_Param', 'ItPWL + Tran', 'I_AC + AC', 'Term + S_Param'], 1, 'ItPWL은 I_Tran = pwl(time, t1, i1, …)로 구간별 직선 전류를 만듭니다. 계단 · 반복 펄스는 ItPulse가 편합니다. 임피던스(주파수 영역)는 I_AC + AC로 봅니다.'],
    ['ADS', 'ADS Data Display에서 eye(vout, □)로 과도 해석 파형을 EYE 다이어그램으로 접습니다. □에 넣는 값은?', ['신호의 상승시간', '데이터 속도(심벌 속도)', '해석 종료 시간(StopTime)', '시간 간격(MaxTimeStep)'], 1, 'eye(data, symbolRate, Cycles, Delay) 함수는 심벌 속도로 정해지는 UI 단위로 파형을 잘라 겹칩니다. 속도를 잘못 넣으면 파형이 겹치지 않고 흐트러집니다. ChannelSim에서는 Eye_Probe가 높이 · 폭을 바로 잽니다.'],
  ];
  let qz = null;
  function startQuiz() { qz = { list: shuffle(QUIZ.map((q, i) => i)).slice(0, 10), i: 0, ok: 0, wrong: [] }; nextQ(); }
  function nextQ() {
    const box = $('#quiz-box');
    if (qz.i >= qz.list.length) {
      const best = STORE.get('quizBest', 0); if (qz.ok > best) STORE.set('quizBest', qz.ok);
      document.dispatchEvent(new CustomEvent('adslab:progress'));
      const topics = qz.wrong.reduce((m, t) => { m[t] = (m[t] || 0) + 1; return m; }, {});
      const weak = Object.keys(topics).sort((a, b) => topics[b] - topics[a]);
      box.innerHTML = `<p class="qresult"><b>${qz.ok} / ${qz.list.length}</b> 정답</p>${weak.length ? `<p>다시 볼 주제: ${weak.map((t) => `<span class="tag">${t}</span>`).join(' ')}</p>` : '<p>모두 맞혔습니다. 실습실 미션으로 넘어가세요.</p>'}<button type="button" class="run" id="quiz-again">새 문제로 다시</button>`;
      $('#quiz-again').addEventListener('click', startQuiz);
      return;
    }
    const q = QUIZ[qz.list[qz.i]];
    // 보기 순서: 숫자 보기는 크기 순서 그대로 두고, 문장 보기는 매번 섞어 정답 자리가 한쪽으로 쏠리지 않게 한다
    const idx = q[2].map((o, k) => k), order = q[2].every((o) => /^[\d.+\-−±]/.test(o)) ? idx : shuffle(idx);
    box.innerHTML = `<p class="qnum">${qz.i + 1} / ${qz.list.length} · <span class="tag">${q[0]}</span></p><p class="qtext">${esc(q[1])}</p><div class="opts col">${order.map((k) => `<button type="button" class="opt" data-k="${k}">${esc(q[2][k])}</button>`).join('')}</div><div class="qexp" id="quiz-exp" hidden></div>`;
    $$('.opt', box).forEach((b) => b.addEventListener('click', () => {
      if (box.dataset.lock === '1') return; box.dataset.lock = '1';
      const k = +b.dataset.k, good = k === q[3];
      if (good) qz.ok++; else qz.wrong.push(q[0]);
      $$('.opt', box).forEach((x) => { if (+x.dataset.k === q[3]) x.classList.add('right'); else if (x === b) x.classList.add('wrong'); x.disabled = true; });
      const ex = $('#quiz-exp'); ex.hidden = false;
      ex.innerHTML = `<p><b>${good ? '맞았습니다.' : '틀렸습니다.'}</b> ${esc(q[4])}</p><button type="button" class="run" id="quiz-next">다음 문제</button>`;
      $('#quiz-next').addEventListener('click', () => { box.dataset.lock = '0'; qz.i++; nextQ(); });
      $('#quiz-next').focus();
    }));
  }

  /* ---------- 용어 ---------- */
  const TERMS = [
    ['특성 임피던스', 'Characteristic impedance, Z0', '진행하는 파가 선로에서 느끼는 전압/전류 비. Z0 = √(L/C). 길이와 무관하며 단면 형상과 유전율로 정해진다.'],
    ['유효 유전율', 'Effective dielectric constant, εeff', '전기장이 공기와 유전체에 나뉘어 있을 때 파가 느끼는 평균 유전율. 속도 v = c/√εeff.'],
    ['전파 지연', 'Propagation delay, Tpd', '단위 길이를 지나는 데 걸리는 시간. FR-4 스트립라인에서 약 6.7~7 ps/mm.'],
    ['반사계수', 'Reflection coefficient, Γ', '경계에서 반사되는 전압의 비율. Γ = (Z2 − Z1)/(Z2 + Z1).'],
    ['반사손실', 'Return loss, RL', '−20·log|S11|. 값이 클수록(예: 20 dB) 반사가 적다.'],
    ['삽입손실', 'Insertion loss, IL', '−20·log|S21|. 채널을 지나며 줄어든 신호 크기.'],
    ['S-파라미터', 'Scattering parameters', '각 포트의 입사파와 반사·투과파의 비를 주파수별로 적은 행렬. 다른 모든 포트를 기준 임피던스로 종단한 조건에서 정의한다.'],
    ['Touchstone', '.s2p / .s4p', 'S-파라미터를 담는 표준 텍스트 파일. 헤더 예: # GHz S MA R 50.'],
    ['혼합모드 S-파라미터', 'Mixed-mode S-parameters', '차동쌍을 차동모드와 공통모드로 나눠 표현한 것. Sdd21(차동 삽입손실), Scd21(모드 변환) 등.'],
    ['수동성', 'Passivity', '수동 회로가 에너지를 만들지 않는다는 조건. S-행렬의 특이값이 1 이하.'],
    ['인과성', 'Causality', '입력보다 출력이 먼저 나오지 않는다는 조건. 위반 시 시간 영역 파형에 입력 이전의 응답이 보인다.'],
    ['TDR', 'Time-domain reflectometry', '빠른 계단파를 넣고 반사를 시간축으로 보아 위치별 임피던스를 읽는 방법.'],
    ['EYE 다이어그램', 'Eye diagram', '긴 비트열 파형을 1~2 UI 간격으로 겹쳐 그린 것. 높이와 폭이 수신 여유를 나타낸다.'],
    ['UI', 'Unit interval', '한 비트의 시간. 10 Gbps에서 100 ps.'],
    ['나이퀴스트 주파수', 'Nyquist frequency', '데이터 속도의 절반. NRZ 신호에서 0101 패턴의 기본 주파수이며 손실을 따지는 기준점.'],
    ['ISI', 'Inter-symbol interference', '채널 손실·반사 때문에 이전 비트의 꼬리가 다음 비트에 겹치는 현상.'],
    ['지터', 'Jitter', '에지의 시간 흔들림. 랜덤 지터(RJ)와 결정적 지터(DJ)로 나눈다.'],
    ['표피 효과', 'Skin effect', '고주파 전류가 도체 표면에만 흐르는 현상. 구리에서 표피 깊이 ≈ 66 µm/√f(MHz). 도체 손실이 √f에 비례하게 된다.'],
    ['손실 탄젠트', 'Loss tangent, tanδ (Df)', '유전체 손실의 척도. FR-4 ≈ 0.02, 저손실 재료 ≈ 0.002~0.005.'],
    ['비아 스터브', 'Via stub', '관통 비아에서 신호가 쓰지 않는 남은 부분. 1/4 파장 공진으로 S21에 골을 만든다. 백드릴로 제거한다.'],
    ['차동 임피던스', 'Differential impedance, Zdiff', '두 선을 반대 극성으로 구동할 때의 임피던스. Zdiff = 2·Zodd.'],
    ['홀수/짝수 모드', 'Odd / even mode', '결합된 두 선을 반대 극성(홀수) 또는 같은 극성(짝수)으로 구동하는 두 기본 상태. 임의의 구동은 두 모드의 합으로 표현된다.'],
    ['모드 변환', 'Mode conversion', '차동 신호의 일부가 공통모드로 바뀌는 현상. 쌍 내 길이 차이(스큐)나 비대칭이 원인이며 EMI로 이어진다.'],
    ['크로스토크', 'Crosstalk', '인접 선로의 전기장(Cm)과 자기장(Lm) 결합으로 생기는 잡음.'],
    ['NEXT', 'Near-end crosstalk', '피해선에서 가해 신호가 들어간 쪽 끝에 나타나는 누화. 뒤로 흐르는(backward) 성분. 계수 Kb = (Cm/C + Lm/L)/4.'],
    ['FEXT', 'Far-end crosstalk', '피해선의 먼 쪽 끝에 나타나는 누화. 결합 길이에 비례하고 상승시간에 반비례. 균질 유전체에서는 0.'],
    ['가해선 / 피해선', 'Aggressor / victim', '잡음을 주는 선과 받는 선.'],
    ['3W 규칙', '3W rule', '선 중심 간 거리를 폭의 3배 이상으로 두라는 경험칙. 기준면 거리 h에 따라 실제 효과가 달라지므로 숫자로 확인해야 한다.'],
    ['가드 트레이스', 'Guard trace', '두 신호 사이에 넣는 접지선. 촘촘한 비아로 기준면에 연결해야 효과가 있다.'],
    ['리턴 경로', 'Return path', '신호 전류가 되돌아오는 길. 고주파에서는 신호선 바로 아래 기준면을 따라 흐른다.'],
    ['PDN', 'Power distribution network', 'VRM에서 칩까지 전력을 전달하는 모든 경로: 플레인, 비아, 캐패시터, 패키지.'],
    ['목표 임피던스', 'Target impedance', 'PDN이 넘지 말아야 할 임피던스. Zt = Vdd × 허용 리플 / 과도 전류.'],
    ['ESR / ESL', 'Equivalent series R / L', '캐패시터의 직렬 기생 저항과 인덕턴스. ESL은 부품 자체보다 장착(패드·비아) 인덕턴스가 지배한다.'],
    ['자기공진 주파수', 'Self-resonant frequency, SRF', '캐패시터의 C와 ESL이 직렬 공진하는 주파수. 임피던스가 ESR까지 내려간다.'],
    ['반공진', 'Anti-resonance', '서로 다른 캐패시터(또는 캡과 플레인)가 병렬 공진해 임피던스가 솟는 현상.'],
    ['IR 드롭', 'IR drop', '플레인·비아의 DC 저항 때문에 생기는 전압 강하.'],
    ['SSN', 'Simultaneous switching noise', '여러 출력이 동시에 바뀔 때 전원·접지 인덕턴스에 생기는 잡음. V = L·di/dt. 그라운드 바운스라고도 한다.'],
    ['VRM', 'Voltage regulator module', '전원 전압을 만드는 레귤레이터. 제어 루프 대역(수십 kHz) 아래에서만 낮은 임피던스를 유지한다.'],
    ['차동모드 방사', 'Differential-mode radiation', '신호 전류와 리턴 전류가 이루는 루프에서 나오는 방사. 루프 면적과 f²에 비례.'],
    ['공통모드 방사', 'Common-mode radiation', '케이블 등에 같은 방향으로 흐르는 불평형 전류가 내는 방사. 케이블 길이와 f에 비례하며 대개 지배적이다.'],
    ['dBµV/m', '', '전계 세기 단위. 1 µV/m를 기준으로 한 dB. 100 µV/m = 40 dBµV/m.'],
    ['Class A / Class B', '', 'EMI 규격의 기기 등급. Class B(가정용)가 Class A(산업용)보다 약 10 dB 엄격하다.'],
    ['준첨두값', 'Quasi-peak, QP', 'EMI 측정 검파 방식. 반복률이 낮은 잡음에 가중치를 낮게 준다. 연속적인 클록 고조파에서는 피크값과 거의 같다.'],
    ['Term', 'ADS 소자', 'S-파라미터 시뮬레이션의 포트. Num이 S 행렬의 인덱스가 되고 Z가 기준 임피던스가 된다.'],
    ['MSUB / MLIN / MCLIN', 'ADS 소자', '마이크로스트립 기판 정의 / 단일 선로 / 결합 선로 모델.'],
    ['데이터셋', 'Dataset (.ds)', 'ADS 시뮬레이션 결과 파일. Data Display(.dds)가 이를 읽어 그래프로 보여 준다.'],
    ['Momentum / SIPro / PIPro', 'ADS EM 솔버', 'Momentum은 평면 구조용 MoM 솔버, SIPro는 고속 신호 채널 추출, PIPro는 PDN의 DC·AC·공진 해석용.'],
    ['결정적 지터', 'Deterministic jitter, DJ', '크기에 한계가 있는 지터. ISI(데이터 의존), 듀티 왜곡, 주기적 잡음, 누화에서 온다. pk-pk로 적는다.'],
    ['랜덤 지터', 'Random jitter, RJ', '열잡음 등에서 오는 가우시안 지터. 한계가 없어 rms로 적고, BER에 따른 배수(10⁻¹²에서 14.07)를 곱해 총 지터에 더한다.'],
    ['총 지터', 'Total jitter, TJ', '주어진 BER에서의 지터 폭. 듀얼 디랙 모델에서 TJ = DJ + 2Q · RJ.'],
    ['BER', 'Bit error ratio', '보낸 비트 가운데 잘못 판정된 비율. 10⁻¹²은 1조 비트에 한 번.'],
    ['욕조 곡선', 'Bathtub curve', '샘플링 시점을 UI 안에서 옮기며 그린 BER 곡선. 양쪽 벽 사이의 폭이 그 BER에서의 EYE 폭이다.'],
    ['EYE 마스크', 'Eye mask', 'EYE 안에 놓은 금지 영역. 파형이 들어오면 불합격. DDR4 데이터 수신은 폭 TdIVW, 높이 VdIVW의 직사각형으로 정한다.'],
    ['PRBS', 'Pseudo-random bit sequence', '시프트 레지스터로 만든 의사난수 비트열. PRBS7은 127비트 주기. 긴 0 · 1 연속과 빠른 교대가 고루 섞여 ISI를 드러낸다.'],
    ['ODT', 'On-die termination', '수신 칩 안에 넣은 종단 저항. 켜고 끄거나 값을 고를 수 있다.'],
    ['Ron', 'Driver output resistance', '출력 버퍼가 켜졌을 때의 저항. 선로 임피던스에 가까우면 되돌아온 반사를 흡수한다.'],
    ['POD', 'Pseudo open drain', 'ODT를 VDDQ에 묶는 종단 방식(DDR4 데이터). High에서 종단 전류가 흐르지 않고, 판정 전압이 VDDQ/2보다 높다.'],
    ['SSTL / LVSTL', '', '메모리 신호 규격. SSTL은 VTT = VDDQ/2로 가운데 종단(DDR3), LVSTL은 VSSQ로 종단(LPDDR4).'],
    ['Vref', 'Reference voltage', '수신기가 0과 1을 가르는 판정 전압. POD에서는 스윙의 가운데가 VDDQ/2가 아니어서 수신기가 맞춰 찾는다(training).'],
    ['캐스케이드', 'Cascade', '2포트 블록을 직렬로 잇는 것. ABCD 또는 T 행렬의 곱으로 계산한다.'],
    ['ABCD 행렬', 'ABCD (chain) matrix', '입력 전압 · 전류를 출력 전압 · 전류로 나타낸 2포트 행렬. 직렬 연결이 행렬 곱이 된다.'],
    ['디임베딩', 'De-embedding', '측정값에서 픽스처(프로브 · 커넥터 · 인입 선로)의 영향을 수학적으로 빼는 일.'],
    ['2x-thru', '', '픽스처 두 개를 맞붙인 기준 구조. 측정해 반으로 가르면 픽스처 한쪽의 모델이 된다.'],
    ['첨두 왜곡 분석', 'Peak distortion analysis, PDA', '한 비트 응답을 UI 간격으로 샘플링해 절댓값을 모두 더하는 방법. 가능한 모든 패턴 가운데 최악의 ISI · 누화를 준다.'],
    ['Vdroop', 'Voltage droop', '부하 전류가 갑자기 늘 때 전원 전압이 일시적으로 꺼지는 현상. 처음 깊이는 L · di/dt, 뒤의 울림은 반공진이 정한다.'],
    ['부하 과도', 'Load transient, load step', '칩이 끌어 가는 전류의 급격한 변화. 크기 ΔI와 상승 시간으로 적는다.'],
    ['1차 · 2차 · 3차 드룹', 'First / second / third droop', '부하 계단 뒤 전압이 꺼지는 세 단계. 칩 · 패키지(50 ~ 200 MHz), 패키지 · 소켓(MHz 대역), 보드 · 벌크 캡(kHz 대역)의 공진이 차례로 나타난다.'],
    ['온다이 캐패시턴스', 'On-die capacitance', '칩 안의 디커플링 캐패시턴스. 패키지 인덕턴스 뒤에서 가장 빠른 전류를 댄다.'],
    ['VtPRBS / ItPulse / ItPWL', 'ADS 소자', '시간 영역 전원. PRBS 전압원, 펄스 전류원, 구간별 직선(시간–전류 표) 전류원. Sources-Time Domain 팔레트.'],
    ['SnP (S2P, S4P)', 'ADS 소자', 'Touchstone 파일을 불러오는 소자. Data Items 팔레트에 있고, 포트 핀 외에 기준(Ref) 핀이 있다.'],
    ['ChannelSim / Eye_Probe', 'ADS', '고속 채널 전용 해석기와 EYE 측정 프로브. 긴 비트열과 낮은 BER을 통계적으로 다룬다.'],
    ['IBIS', 'I/O buffer information specification', '입출력 버퍼의 전압–전류 · 전압–시간 특성을 표로 담은 모델 형식. 회로 내부를 공개하지 않고 드라이버 · 수신기를 시뮬레이션한다.'],
  ];
  function renderTerms() {
    const list = $('#terms-list');
    const draw = (q) => {
      q = q.trim().toLowerCase();
      const rows = TERMS.filter((t) => !q || (t[0] + ' ' + t[1] + ' ' + t[2]).toLowerCase().includes(q));
      list.innerHTML = rows.length ? rows.map((t) => `<div class="term"><dt>${esc(t[0])}${t[1] ? `<span>${esc(t[1])}</span>` : ''}</dt><dd>${esc(t[2])}</dd></div>`).join('') : '<p class="cap">일치하는 용어가 없습니다.</p>';
      $('#terms-count').textContent = rows.length + '개';
    };
    $('#terms-search').addEventListener('input', (e) => draw(e.target.value));
    draw('');
  }

  window.CONTENT = { init() { renderKeys(); renderTerms(); $('#quiz-start').addEventListener('click', startQuiz); }, QUIZ, TERMS };
})();

/* ADS Study Lab — 회로도 연습장의 예제와 연습 과제 */
(function () {
  'use strict';
  const near = (a, b, tol) => Math.abs(a - b) <= (tol || 0.02) * Math.abs(b);

  /* 분기 비교용 회로 두 개. 위: 50 Ω 선로가 60 Ω 두 갈래로 바로 나뉜다(분기점에서 30 Ω, 반사 −0.25). 아래: 분기 앞에 44 · 38.7 · 34.1 · 30 Ω 구간(각 약 61 ps)을
     넣어 네 번에 나눠 내려가고, 마지막 30 Ω 구간이 두 갈래의 합성 임피던스와 같다. 두 회로는 접지(와 기판)만 같이 쓴다.
     line = BR_IDEAL: 개념용. 선로를 임피던스 Z 와 전기적 길이 E 로 적는다(TLIN, 손실 없음).
     line = BR_LAYOUT: Layout 용. 같은 선로를 폭 W 와 길이 L 로 적는다(SLIN + SSUB, 손실 있음). 폭은 SSUB(B 0.4 mm, Er 3.3, T 18 um)에서 위 임피던스가 나오도록
     맞춘 값이라, 기판을 바꾸면 폭도 다시 정해야 한다. */
  const tlin = (Z, E) => ['TLIN', { Z: Z + ' Ohm', E, F: '1 GHz' }], slin = (W, L) => ['SLIN', { W: W + ' mm', L: L + ' mm' }];
  const BR_IDEAL = { main: tlin('50', '360'), arm: tlin('60', '180'), taper: ['44', '38.7', '34.1', '30'].map((z) => tlin(z, '22')) };
  const BR_LAYOUT = { main: slin('0.201', '165'), arm: slin('0.137', '82.5'), taper: ['0.254', '0.315', '0.384', '0.462'].map((w) => slin(w, '10')), sub: { B: '0.4 mm', Er: '3.3', T: '18 um', TanD: '0.004' } };
  function branchPair(b, line, src, end) {
    const tl = (x, y, d) => b.add(d[0], x, y, 0, d[1]);
    const feed = (y) => { b.add(src[0], 6, y + 8, 0, src[1]); b.add('GROUND', 6, y + 10); b.add('R', 12, y, 0, { R: '50 Ohm' }); b.wire(6, y + 6, 6, y, 10, y); tl(21, y, line.main); b.wire(14, y, 18, y); };
    const split = (x, y, tag) => {
      tl(x + 7, y, line.arm); b.wire(x, y, x + 4, y); b.wire(x + 10, y, x + 16, y, x + 16, y + 2); b.label(x + 12, y, 'Vdut_' + tag);
      b.add(end[0], x + 16, y + 4, 1, end[1]); b.add('GROUND', x + 16, y + 6);
      tl(x + 7, y + 10, line.arm); b.wire(x, y, x, y + 10, x + 4, y + 10); b.wire(x + 10, y + 10, x + 16, y + 10, x + 16, y + 12);
      b.add(end[0], x + 16, y + 14, 1, end[1]); b.add('GROUND', x + 16, y + 16);
    };
    if (line.sub) b.add('SSUB', 78, 6, 0, line.sub);
    feed(8); b.wire(24, 8, 30, 8); split(30, 8, 'step');
    feed(32); line.taper.forEach((d, i) => { const x = 29 + 8 * i; tl(x, 32, d); b.wire(x - 5, 32, x - 3, 32); });
    b.wire(56, 32, 60, 32); split(60, 32, 'taper');
  }
  const branchStep = (line) => (b) => {
    branchPair(b, line, ['VtStep', { Vlow: '0 V', Vhigh: '1 V', Delay: '0.2 nsec', Rise: '0.05 nsec' }], ['R', { R: '60 Ohm' }]);
    b.label(15, 8, 'Vin_step'); b.label(15, 32, 'Vin_taper');
    b.add('Tran', 58, 6, 0, { StopTime: '5 nsec', MaxTimeStep: '0.005 nsec' });
  };
  const branchEye = (line) => (b) => {
    branchPair(b, line, ['VtPRBS', { Vlow: '0 V', Vhigh: '1 V', BitRate: '5 GHz', RiseTime: '60 psec', FallTime: '60 psec' }], ['C', { C: '1 pF' }]);
    b.add('Tran', 58, 6, 0, { StopTime: '25.4 nsec', MaxTimeStep: '5 psec' });
  };
  const BR_WHAT = '위 회로는 50 Ω 선로가 곧바로 두 갈래로 나뉘고, 아래 회로는 <b>테이퍼 임피던스 선로(Tapered Impedance Line)</b> 네 구간(TL5 ~ TL8)을 거쳐 나뉩니다. ';
  const aboutIdeal = (n) => '<b>개념용</b> — 선로를 임피던스 <b>Z</b> 값으로만 적었습니다(손실 없음). ' + BR_WHAT + '같은 회로를 실제 배선의 폭 · 길이로 그린 것이 예제 ' + n + '입니다. <button type="button" class="ghost" data-taskex="' + (n - 1) + '">예제 ' + n + ' 열기</button>';
  const aboutLayout = (n) => '<b>Layout용</b> — 같은 선로를 스트립라인의 폭 <b>W</b> · 길이 <b>L</b>과 기판(SSub1)으로 그렸습니다(손실 있음). ' + BR_WHAT + '구간을 두 번 클릭해 W나 L을 바꾸면 소자 아래의 Z0가 바로 바뀌고, {k:sim}로 다시 해석하면 결과가 따라옵니다. <button type="button" class="ghost" data-taskex="' + (n - 1) + '">개념용 예제 ' + n + ' 열기</button>';

  /* 좌표는 격자 단위. 2핀 소자는 중심에서 ±2, 선로는 ±3, 전원·Term은 위(+)·아래(−) ±2 */
  const EXAMPLES = [
    { title: '1 전압 분배기 (DC)', short: '전압 분배기', kind: 'DC', build(b) {
      b.add('V_DC', 10, 18, 0, { Vdc: '5 V' }); b.add('GROUND', 10, 20);
      b.add('R', 16, 10, 0, { R: '1 kOhm' }); b.add('R', 24, 14, 1, { R: '1 kOhm' }); b.add('GROUND', 24, 16);
      b.wire(10, 16, 10, 10, 14, 10); b.wire(18, 10, 24, 10, 24, 12); b.label(22, 10, 'Vout');
      b.add('DC', 34, 9);
    } },
    { title: '2 RC 저역통과 (AC)', short: 'RC 저역통과', kind: 'AC', build(b) {
      b.add('V_AC', 10, 18, 0, { Vac: '1 V' }); b.add('GROUND', 10, 20);
      b.add('R', 16, 10, 0, { R: '1 kOhm' }); b.add('C', 24, 14, 1, { C: '159 pF' }); b.add('GROUND', 24, 16);
      b.wire(10, 16, 10, 10, 14, 10); b.wire(18, 10, 24, 10, 24, 12); b.label(22, 10, 'Vout');
      b.add('AC', 34, 9, 0, { Sweep: 'Log', Start: '1 kHz', Stop: '1 GHz', Dec: '20' });
    } },
    { title: '3 LC 저역통과 필터 (S-파라미터)', short: 'LC 필터', kind: 'S_Param', build(b) {
      b.add('Term', 8, 14, 0, { Num: '1' }); b.add('GROUND', 8, 16);
      b.add('C', 16, 14, 1, { C: '3.18 pF' }); b.add('GROUND', 16, 16);
      b.add('L', 24, 10, 0, { L: '15.9 nH' });
      b.add('C', 32, 14, 1, { C: '3.18 pF' }); b.add('GROUND', 32, 16);
      b.add('Term', 41, 14, 0, { Num: '2' }); b.add('GROUND', 41, 16);
      b.wire(8, 12, 8, 10, 22, 10); b.wire(16, 10, 16, 12); b.wire(26, 10, 41, 10, 41, 12); b.wire(32, 10, 32, 12);
      b.add('S_Param', 52, 9, 0, { Start: '0.05 GHz', Stop: '3 GHz', Step: '0.01 GHz' });
    } },
    { title: '4 전송선로 반사 (Tran)', short: '선로 반사', kind: 'Tran', build(b) {
      b.add('VtPulse', 8, 18, 0, { Delay: '1 nsec', Rise: '0.1 nsec', Fall: '0.1 nsec', Width: '8 nsec', Period: '20 nsec' }); b.add('GROUND', 8, 20);
      b.add('R', 14, 10, 0, { R: '10 Ohm' }); b.add('TLIN', 25, 10, 0, { Z: '50 Ohm', E: '360', F: '1 GHz' });
      b.add('R', 36, 14, 1, { R: '1 MOhm' }); b.add('GROUND', 36, 16);
      b.wire(8, 16, 8, 10, 12, 10); b.wire(16, 10, 22, 10); b.wire(28, 10, 36, 10, 36, 12);
      b.label(18, 10, 'Vnear'); b.label(31, 10, 'Vfar');
      b.add('Tran', 46, 9, 0, { StopTime: '12 nsec', MaxTimeStep: '0.01 nsec' });
    } },
    { title: '5 크로스토크 NEXT · FEXT (MCLIN, Tran)', short: '크로스토크', kind: 'Tran', build(b) {
      b.add('MSUB', 10, 4);
      b.add('VtPulse', 8, 24, 0, { Delay: '0.5 nsec', Rise: '0.1 nsec', Fall: '0.1 nsec', Width: '5 nsec', Period: '20 nsec' }); b.add('GROUND', 8, 26);
      b.add('R', 14, 16, 0, { R: '50 Ohm' });
      b.add('MCLIN', 28, 17, 0, { W: '0.35 mm', S: '0.35 mm', L: '100 mm' });
      b.add('R', 44, 22, 1, { R: '50 Ohm' }); b.add('GROUND', 44, 24);
      b.add('R', 21, 29, 1, { R: '50 Ohm' }); b.add('GROUND', 21, 31);
      b.add('R', 37, 29, 1, { R: '50 Ohm' }); b.add('GROUND', 37, 31);
      b.wire(8, 22, 8, 16, 12, 16); b.wire(16, 16, 25, 16); b.wire(31, 16, 44, 16, 44, 20);
      b.wire(25, 18, 21, 18, 21, 27); b.wire(31, 18, 37, 18, 37, 27);
      b.label(19, 16, 'Vin'); b.label(39, 16, 'Vout'); b.label(21, 21, 'NEXT'); b.label(37, 21, 'FEXT');
      b.add('Tran', 44, 4, 0, { StopTime: '5 nsec', MaxTimeStep: '0.005 nsec' });
    } },
    { title: '6 PDN 임피던스 (I_AC 1 A → 전압 = 임피던스)', short: 'PDN 임피던스', kind: 'AC', build(b) {
      b.add('I_AC', 4, 16, 0, { Iac: '1 A' }); b.add('GROUND', 4, 18);
      b.wire(4, 14, 4, 10, 41, 10); b.label(8, 10, 'Z');
      b.add('R', 14, 12, 1, { R: '1 mOhm' }); b.add('L', 14, 16, 1, { L: '10 nH' }); b.add('GROUND', 14, 18);
      [[23, '10 mOhm', '2 nH', '100 uF'], [32, '20 mOhm', '0.5 nH', '100 nF'], [41, '30 mOhm', '0.4 nH', '10 nF']].forEach((q) => {
        b.add('R', q[0], 12, 1, { R: q[1] }); b.add('L', q[0], 16, 1, { L: q[2] }); b.add('C', q[0], 20, 1, { C: q[3] }); b.add('GROUND', q[0], 22);
      });
      b.add('AC', 53, 8, 0, { Sweep: 'Log', Start: '1 kHz', Stop: '1 GHz', Dec: '30' });
    } },
    { title: '7 Vdroop — 전원 공급기 · 캐패시터 · 펄스 부하 (ItPulse, Tran)', short: 'Vdroop', kind: 'Tran', build(b) {
      b.add('V_DC', 4, 16, 0, { Vdc: '1.0 V' }); b.add('GROUND', 4, 18);
      b.add('R', 8, 10, 0, { R: '2 mOhm' }); b.add('L', 16, 10, 0, { L: '20 nH' });
      b.wire(4, 14, 4, 10, 6, 10); b.wire(10, 10, 14, 10); b.wire(18, 10, 52, 10); b.label(21, 10, 'Vrail');
      [[25, '5 mOhm', '2 nH', '220 uF'], [34, '3 mOhm', '0.5 nH', '22 uF']].forEach((q) => {
        b.add('R', q[0], 12, 1, { R: q[1] }); b.add('L', q[0], 16, 1, { L: q[2] }); b.add('C', q[0], 20, 1, { C: q[3] }); b.add('GROUND', q[0], 22);
      });
      b.add('ItPulse', 52, 14, 2, { I_Low: '0.1 A', I_High: '2.1 A', Delay: '2 usec', Rise: '10 nsec', Fall: '10 nsec', Width: '8 usec', Period: '40 usec' }); b.add('GROUND', 52, 16);
      b.wire(52, 10, 52, 12);
      b.add('Tran', 67, 8, 0, { StopTime: '20 usec', MaxTimeStep: '2 nsec' });
    } },
    { title: '8 PDN 임피던스 — 보드에서 본 것과 칩에서 본 것 (AC)', short: '보드 · 칩 PDN', kind: 'AC', build(b) {
      b.wire(14, 10, 49, 10); b.label(27, 10, 'Zboard');
      b.add('R', 14, 12, 1, { R: '2 mOhm' }); b.add('L', 14, 16, 1, { L: '20 nH' }); b.add('GROUND', 14, 18);
      [[23, '5 mOhm', '2 nH', '220 uF'], [32, '3 mOhm', '0.5 nH', '22 uF'], [41, '5 mOhm', '0.15 nH', '1 uF']].forEach((q) => {
        b.add('R', q[0], 12, 1, { R: q[1] }); b.add('L', q[0], 16, 1, { L: q[2] }); b.add('C', q[0], 20, 1, { C: q[3] }); b.add('GROUND', q[0], 22);
      });
      b.add('R', 51, 10, 0, { R: '2 mOhm' }); b.add('L', 58, 10, 0, { L: '0.2 nH' }); b.wire(53, 10, 56, 10); b.wire(60, 10, 75, 10); b.label(70, 10, 'Zdie');
      b.add('C', 65, 12, 1, { C: '30 nF' }); b.add('R', 65, 16, 1, { R: '50 mOhm' }); b.add('GROUND', 65, 18);
      b.add('I_AC', 75, 16, 0, { Iac: '1 A' }); b.add('GROUND', 75, 18); b.wire(75, 14, 75, 10);
      b.add('AC', 86, 8, 0, { Sweep: 'Log', Start: '1 kHz', Stop: '1 GHz', Dec: '40' });
    } },
    { title: '9 메모리 데이터 채널 EYE — Ron · ODT → VDDQ (VtPRBS, Tran)', eye: true, short: '메모리 채널', kind: 'EYE', build(b) {
      b.add('VtPRBS', 4, 16, 0, { Vlow: '0 V', Vhigh: '1.2 V', BitRate: '3.2 GHz', RiseTime: '94 psec', FallTime: '94 psec' }); b.add('GROUND', 4, 18);
      b.add('R', 9, 10, 0, { R: '34 Ohm' }); b.wire(4, 14, 4, 10, 7, 10);
      b.add('TLINP', 19, 10, 0, { Z: '50 Ohm', L: '80 mm', K: '3.6', A: '7.2', F: '1 GHz', TanD: '0.02' }); b.wire(11, 10, 16, 10);
      b.add('C', 24, 19, 1, { C: '0.4 pF' }); b.add('GROUND', 24, 21); b.wire(24, 10, 24, 17);
      b.add('L', 29, 10, 0, { L: '0.8 nH' }); b.wire(22, 10, 27, 10);
      b.add('C', 34, 19, 1, { C: '0.3 pF' }); b.add('GROUND', 34, 21); b.wire(34, 10, 34, 17);
      b.add('TLINP', 41, 10, 0, { Z: '45 Ohm', L: '6 mm', K: '3.4', A: '19.9', F: '1 GHz', TanD: '0.01' }); b.wire(31, 10, 38, 10);
      b.add('L', 51, 10, 0, { L: '0.6 nH' }); b.wire(44, 10, 49, 10);
      b.wire(53, 10, 66, 10); b.label(55, 10, 'Vrx');
      b.add('C', 59, 19, 1, { C: '1 pF' }); b.add('GROUND', 59, 21); b.wire(59, 10, 59, 17);
      b.add('R', 66, 12, 1, { R: '48 Ohm' }); b.add('V_DC', 66, 16, 0, { Vdc: '1.2 V' }); b.add('GROUND', 66, 18);
      b.add('Tran', 76, 8, 0, { StopTime: '40 nsec', MaxTimeStep: '10 psec' });
    } },
    { title: '10 S2P 두 개 잇기 — 보드 + 소켓·패키지 (S2P, VtPRBS, Tran)', eye: true, short: 'S2P 잇기', kind: 'EYE', build(b) {
      b.add('VtPRBS', 4, 16, 0, { Vlow: '0 V', Vhigh: '1.2 V', BitRate: '3.2 GHz', RiseTime: '94 psec', FallTime: '94 psec' }); b.add('GROUND', 4, 18);
      b.add('R', 9, 10, 0, { R: '34 Ohm' }); b.wire(4, 14, 4, 10, 7, 10);
      b.add('S2P', 18, 10, 0, { File: 'example_board.s2p' }).ty = 1.6; b.add('GROUND', 18, 12); b.wire(11, 10, 15, 10);
      b.add('S2P', 36, 10, 0, { File: 'example_pkg.s2p' }).ty = 1.6; b.add('GROUND', 36, 12); b.wire(21, 10, 33, 10);
      b.wire(39, 10, 56, 10); b.label(42, 10, 'Vrx');
      b.add('C', 47, 17, 1, { C: '1 pF' }); b.add('GROUND', 47, 19); b.wire(47, 10, 47, 15);
      b.add('R', 56, 12, 1, { R: '48 Ohm' }); b.add('V_DC', 56, 16, 0, { Vdc: '1.2 V' }); b.add('GROUND', 56, 18);
      b.add('Tran', 66, 8, 0, { StopTime: '40 nsec', MaxTimeStep: '10 psec' });
    } },
    { title: '11 S2P 두 개를 이은 채널의 S-파라미터 (S2P, S_Param)', short: 'S2P 잇기', kind: 'S_Param', build(b) {
      b.add('Term', 8, 14, 0, { Num: '1' }); b.add('GROUND', 8, 16); b.wire(8, 12, 8, 10, 15, 10);
      b.add('S2P', 18, 10, 0, { File: 'example_board.s2p' }).ty = 1.6; b.add('GROUND', 18, 12);
      b.add('S2P', 36, 10, 0, { File: 'example_pkg.s2p' }).ty = 1.6; b.add('GROUND', 36, 12); b.wire(21, 10, 33, 10);
      b.add('Term', 48, 14, 0, { Num: '2' }); b.add('GROUND', 48, 16); b.wire(39, 10, 48, 10, 48, 12);
      b.add('S_Param', 58, 8, 0, { Start: '0.02 GHz', Stop: '10 GHz', Step: '0.02 GHz' });
    } },
    /* 예제 12 ~ 15 는 같은 두 회로(branchPair)다. 12 · 13 = 개념용(임피던스 Z), 14 · 15 = Layout 용(폭 W · 길이 L). 12 · 14 = 계단파, 13 · 15 = EYE. */
    { title: '12 분기와 테이퍼 임피던스 선로(Tapered Impedance Line) 개념 — 임피던스 Z로 비교 (TLIN, Tran)', short: '분기 · 테이퍼 개념', kind: 'Tran', about: aboutIdeal(14), build: branchStep(BR_IDEAL) },
    /* EYE 예제의 조건: 갈래 끝을 60 Ω 으로 정합하면(예제 12 · 14) 분기점 반사는 정합된 송신단에서 사라져 두 회로의 EYE 가 거의 같다(Z 375 대 375, W · L 299 대 303 mV).
       그래서 갈래 끝을 종단 없이 입력 용량 1 pF 만 달았다: DUT 에서 되돌아온 반사가 분기점을 다시 지나야 하므로 분기점의 모양이 EYE 에 드러난다
       (5 Gbps: Z 348 대 412 mV, W · L 279 대 315 mV). 테이퍼가 늘 이기지는 않는다: 입력 용량을 2 pF 로 올리면 둘 다 뒤집힌다(175 대 159, 127 대 96 mV).
       StopTime 25.4 ns 는 PRBS7 한 주기(127비트)라 접은 그림이 정상 상태다. */
    { title: '13 분기와 테이퍼 임피던스 선로(Tapered Impedance Line) 개념 — EYE로 비교 (TLIN, VtPRBS, Tran)', eye: true, short: '분기 · 테이퍼 개념', kind: 'EYE', about: aboutIdeal(15), build: branchEye(BR_IDEAL) },
    { title: '14 테이퍼 임피던스 선로(Tapered Impedance Line) Layout — 폭 W · 길이 L로 비교 (SLIN, Tran)', short: '분기 · 테이퍼 Layout', kind: 'Tran', about: aboutLayout(12), build: branchStep(BR_LAYOUT) },
    { title: '15 테이퍼 임피던스 선로(Tapered Impedance Line) Layout — EYE로 비교 (SLIN, VtPRBS, Tran)', eye: true, short: '분기 · 테이퍼 Layout', kind: 'EYE', about: aboutLayout(13), build: branchEye(BR_LAYOUT) }
  ];

  /* 과제는 빈 화면에 직접 그리는 연습이고, ex 는 그 완성본인 예제의 번호(0부터)다. 화면에서는 과제 옆에 "완성본 ① …" 칩으로,
     예제 줄에서는 그 칩에 "과제 n 완성본" 표시로 짝을 보인다. 예제 6 · 8 · 10 ~ 15 는 짝이 없는 보기용이다. */
  const TASKS = [
    { id: 't1', ex: 0, title: '전압 분배기 — 배치 · 배선 · DC',
      goal: '소자를 놓고, 돌리고, 잇고, 값을 고치고, 해석하는 기본 순서를 한 번 끝까지 해 봅니다. 목표: Vout = 2.5 V.',
      steps: [
        { t: '왼쪽 위 <b>Palette List</b>를 <code>Sources-Freq Domain</code>으로 바꾸고 <b>V_DC</b>를 눌러 화면에 놓으세요. 놓은 뒤 <kbd>Esc</kbd>로 명령을 끝냅니다.', ok: (c) => c.n('V_DC') >= 1 },
        { t: 'Palette List를 <code>Lumped-Components</code>로 바꿔 <b>R</b>을 두 개 놓으세요. 두 번째는 클릭하기 전에 {k:rotate} 키를 눌러 세로로 돌립니다.', ok: (c) => c.n('R') >= 2 && c.all('R').some((r) => r.rot % 2 === 1) && c.key('rotate') },
        { t: '툴바의 ⏚ 또는 <b>Insert &gt; GROUND</b>({k:gnd})로 접지를 놓으세요. 전원의 아래(−) 단자와 세로 저항의 아래 핀에 하나씩 붙이면 편합니다.', ok: (c) => c.n('GROUND') >= 1 },
        { t: '<b>Insert &gt; Wire</b>({k:wire})로 전원(+) → 가로 저항 → 세로 저항을 잇습니다. 핀을 클릭해 시작하고, 꺾을 곳을 클릭하고, 다음 핀을 클릭하면 끝납니다. 빨간 마름모(열린 핀)가 모두 사라져야 합니다.', ok: (c) => c.wires >= 2 && c.open === 0 && c.n('V_DC') >= 1 && c.n('R') >= 2 },
        { t: '소자를 <b>두 번 클릭</b>해 값을 바꿉니다: <code>Vdc=5 V</code>, 두 저항 모두 <code>R=1 kOhm</code>.', ok: (c) => c.all('V_DC').some((s) => near(c.val(s, 'Vdc'), 5)) && c.all('R').filter((r) => near(c.val(r, 'R'), 1000)).length >= 2 },
        { t: '<b>Insert &gt; Wire/Pin Label</b>({k:label})로 두 저항 사이 배선에 <code>Vout</code> 이름을 붙이세요.', ok: (c) => c.label('Vout') },
        { t: 'Palette List <code>Simulation-DC</code>의 <b>DC</b> 컨트롤러를 빈 곳에 놓고 <kbd>F7</kbd>을 누르세요. 아래 Data Display에서 Vout = 2.5 V인지 확인합니다. <b>Simulate &gt; Annotate DC Solution</b>을 켜면 회로도 위에도 나옵니다.', ok: (c) => !!(c.RES && c.RES.dc) && near(c.node('dc', 'Vout'), 2.5, 0.01) && c.key('sim') }
      ] },
    { id: 't2', ex: 1, title: 'RC 저역통과 — AC 스윕',
      goal: '주파수를 로그로 훑어 차단 주파수(−3 dB)를 읽습니다. f = 1/(2πRC) = 1/(2π·1 kΩ·159 pF) ≈ 1 MHz.',
      steps: [
        { t: '<b>V_AC</b>(Sources-Freq Domain), <b>R</b>, <b>C</b>, <b>GROUND</b>를 놓으세요. C는 세로로 돌려 한쪽을 접지에 붙입니다.', ok: (c) => c.n('V_AC') >= 1 && c.n('R') >= 1 && c.n('C') >= 1 && c.n('GROUND') >= 1 },
        { t: '값: <code>R=1 kOhm</code>, <code>C=159 pF</code>.', ok: (c) => c.all('R').some((r) => near(c.val(r, 'R'), 1000)) && c.all('C').some((r) => near(c.val(r, 'C'), 159e-12)) },
        { t: '전원 → R → C 순서로 배선하고, R과 C 사이 노드에 <code>Vout</code> 라벨을 붙이세요. 열린 핀이 없어야 합니다.', ok: (c) => c.label('Vout') && c.open === 0 && c.wires >= 2 },
        { t: '<code>Simulation-AC</code>의 <b>AC</b> 컨트롤러를 놓고 두 번 클릭해 <code>Sweep=Log</code>, <code>Start=1 kHz</code>, <code>Stop=1 GHz</code>로 바꾸세요.', ok: (c) => c.all('AC').some((a) => a.p.Sweep === 'Log' && near(c.val(a, 'Start'), 1e3) && near(c.val(a, 'Stop'), 1e9)) },
        { t: '<kbd>F7</kbd>로 해석하고, 그래프에 마우스를 올려 dB(Vout)가 −3 dB가 되는 주파수가 약 1 MHz인지 확인하세요.', ok: (c) => Math.abs(c.acdb('Vout', 1e6) + 3.01) < 0.7 }
      ] },
    { id: 't3', ex: 2, title: 'LC 저역통과 필터 — S-파라미터',
      goal: 'Term 두 개 사이에 C–L–C 필터를 넣고 S21(통과)과 S11(반사)을 봅니다. 3차 버터워스, 차단 1 GHz.',
      steps: [
        { t: '<code>Simulation-S_Param</code> 팔레트에서 <b>Term</b>을 두 개 놓으세요(Num이 1, 2로 자동 증가). 각 Term의 아래 단자에 GROUND를 붙입니다.', ok: (c) => c.n('Term') >= 2 && c.n('GROUND') >= 2 },
        { t: '세로 <b>C</b> 두 개(<code>3.18 pF</code>, 아래는 접지)와 그 사이에 가로 <b>L</b> 하나(<code>15.9 nH</code>)를 놓으세요.', ok: (c) => c.all('C').filter((x) => near(c.val(x, 'C'), 3.18e-12)).length >= 2 && c.all('L').some((x) => near(c.val(x, 'L'), 15.9e-9)) },
        { t: 'Term1 → (C1 ∥) → L → (C2 ∥) → Term2 로 배선하세요. 열린 핀이 없어야 합니다.', ok: (c) => c.open === 0 && c.wires >= 4 && c.n('Term') >= 2 },
        { t: '<b>S_Param</b> 컨트롤러를 놓고 <code>Start=0.05 GHz</code>, <code>Stop=3 GHz</code>, <code>Step=0.01 GHz</code>로 바꾸세요. (ADS 기본값 1~10 GHz, 1 GHz 간격으로는 곡선이 거칩니다.)', ok: (c) => c.all('S_Param').some((a) => c.val(a, 'Start') <= 0.2e9 && c.val(a, 'Stop') >= 2e9 && c.val(a, 'Step') <= 0.05e9) },
        { t: '<kbd>F7</kbd> — dB(S(2,1))이 1 GHz에서 −3 dB인지 마커로 확인하세요. 표시를 <b>Smith</b>로 바꾸면 S(1,1)이 중심(정합)에서 바깥으로 나가는 모습이 보입니다.', ok: (c) => Math.abs(c.sdb(2, 1, 1e9) + 3.01) < 0.6 },
        { t: '<b>Simulate &gt; Tuning</b>({k:tune})을 켜고 L을 선택해 슬라이더를 움직여 보세요. 차단 주파수가 움직입니다.', ok: (c) => (c.STAT.n.tune || 0) > 0 }
      ] },
    { id: 't4', ex: 3, title: '전송선로 반사 — Tran과 튜닝',
      goal: '출력 임피던스가 낮은 드라이버가 50 Ω 선로를 몰면 끝이 열린 수신단에서 크게 튑니다. 직렬 저항으로 잡습니다.',
      steps: [
        { t: '<b>VtPulse</b>(Sources-Time Domain) → 가로 <b>R</b>(<code>10 Ohm</code>) → <b>TLIN</b>(TLines-Ideal, <code>Z=50 Ohm</code>, <code>E=360</code>, <code>F=1 GHz</code> = 지연 1 ns) → 세로 <b>R</b>(<code>1 MOhm</code>) → GROUND 순서로 놓으세요.', ok: (c) => c.n('VtPulse') >= 1 && c.n('TLIN') >= 1 && c.n('R') >= 2 && c.all('TLIN').some((t) => near(c.val(t, 'E'), 360)) },
        { t: 'VtPulse를 두 번 클릭해 <code>Delay=1 nsec</code>, <code>Rise=0.1 nsec</code>, <code>Width=8 nsec</code>, <code>Period=20 nsec</code>로 바꾸세요.', ok: (c) => c.all('VtPulse').some((s) => near(c.val(s, 'Rise'), 1e-10) && c.val(s, 'Width') >= 5e-9) },
        { t: '배선한 뒤 선로 입력에 <code>Vnear</code>, 부하 쪽에 <code>Vfar</code> 라벨을 붙이세요. 열린 핀이 없어야 합니다.', ok: (c) => c.label('Vnear') && c.label('Vfar') && c.open === 0 },
        { t: '<b>Tran</b> 컨트롤러: <code>StopTime=12 nsec</code>, <code>MaxTimeStep=0.01 nsec</code>. <kbd>F7</kbd>로 해석해 Vfar가 1 V를 크게 넘는 것을 확인하세요.', ok: (c) => !!(c.RES && c.RES.tran) && c.tmax('Vfar') > 0.5 },
        { t: '<b>Simulate &gt; Tuning</b>을 켜고 직렬 저항을 선택해 슬라이더를 움직이세요. Vfar 최대값이 <b>1.05 V 이하</b>가 되는 값을 찾습니다(이론: R + 드라이버 임피던스 = Z0).', ok: (c) => c.tmax('Vfar') > 0.9 && c.tmax('Vfar') <= 1.05 }
      ] },
    { id: 't5', ex: 4, title: '크로스토크 — MCLIN으로 NEXT · FEXT 보기',
      goal: '결합 선로의 한쪽(핀 1→4)에 펄스를 보내고, 옆 선로의 근단(핀 2)과 원단(핀 3)에 생기는 잡음을 봅니다.',
      steps: [
        { t: '<code>TLines-Microstrip</code> 팔레트에서 <b>MSUB</b>(기판)와 <b>MCLIN</b>을 놓고, MCLIN을 <code>W=0.35 mm</code>, <code>S=0.35 mm</code>, <code>L=100 mm</code>로 바꾸세요.', ok: (c) => c.n('MSUB') >= 1 && c.all('MCLIN').some((m) => near(c.val(m, 'L'), 0.1)) },
        { t: '공격 선로: <b>VtPulse</b> → <b>R</b>(50 Ohm) → MCLIN 핀 1, 핀 4 → <b>R</b>(50 Ohm) → GROUND.', ok: (c) => c.n('VtPulse') >= 1 && c.n('R') >= 2 },
        { t: '피해 선로: 핀 2와 핀 3에 각각 <b>R</b>(50 Ohm)을 달아 접지로 종단하고, 핀 2 쪽에 <code>NEXT</code>, 핀 3 쪽에 <code>FEXT</code> 라벨을 붙이세요. 열린 핀이 없어야 합니다.', ok: (c) => c.n('R') >= 4 && c.label('NEXT') && c.label('FEXT') && c.open === 0 },
        { t: '<b>Tran</b>: <code>StopTime=5 nsec</code>, <code>MaxTimeStep=0.005 nsec</code>. <kbd>F7</kbd> — NEXT는 낮고 긴 펄스(길이 = 왕복 지연), FEXT는 좁은 음의 펄스로 나옵니다.', ok: (c) => !!(c.RES && c.RES.tran) && c.tabs('NEXT') > 0.0005 && c.tabs('FEXT') > 0.0005 },
        { t: 'MCLIN의 간격 <code>S</code>를 넓혀(Tuning 또는 직접 입력) NEXT 피크를 <b>10 mV 이하</b>로 만드세요. 처음 값의 절반 이하입니다.', ok: (c) => c.tabs('NEXT') > 0.0005 && c.tabs('NEXT') <= 0.010 }
      ] },
    // drill: 회로를 새로 그리는 과제가 아니라 아무 회로에서나 하는 훈련 — ex 는 완성본이 아니라 '연습할 회로'다
    { id: 't6', ex: 0, drill: true, title: '단축키 훈련 — 메뉴 없이 키보드로',
      goal: '같은 동작을 메뉴 대신 키로 합니다. 표시된 키는 이 연습장의 현재 설정이며, Tools > Hot Key/Toolbar Configuration에서 내 ADS와 똑같이 맞출 수 있습니다.',
      steps: [
        { t: '<b>Tools &gt; Hot Key/Toolbar Configuration</b>을 열어 명령 하나의 키를 바꿔 보세요. ADS에서도 같은 메뉴에서 바꿉니다.', ok: (c) => (c.STAT.n.hotkey || 0) > 0 },
        { t: '툴바의 <b>Component History</b> 칸에 <code>R</code>을 입력하고 <kbd>Enter</kbd> — 팔레트를 찾지 않고 바로 놓습니다.', ok: (c) => (c.STAT.n['place:hist'] || 0) > 0 },
        { t: '소자를 선택하고 키로: Rotate {k:rotate}, Copy {k:copy} → Paste {k:paste}, Undo {k:undo}, Redo {k:redo}.', ok: (c) => c.key('rotate') && c.key('copy') && c.key('paste') && c.key('undo') && c.key('redo') },
        { t: 'Wire 명령을 키({k:wire})로 시작해 한 줄 긋고 <kbd>Esc</kbd>(End Command)로 끝내세요.', ok: (c) => c.key('wire') && c.key('end') },
        { t: '소자를 선택하고 Move를 키({k:move})로 실행해 옮기세요. 이어서 Move Component Text 키({k:movetext})를 누르고 소자를 클릭한 뒤 글자를 새 자리에 놓으세요.', ok: (c) => c.key('move') && c.key('movetext') && (c.STAT.n.movetext || 0) > 0 },
        { t: 'View All({k:viewall})과 Zoom Area({k:zoomarea})를 키로 실행하세요. Zoom Area는 키를 누른 뒤 영역을 끌어서 지정합니다.', ok: (c) => c.key('viewall') && c.key('zoomarea') && (c.STAT.n.zoomarea || 0) > 0 },
        { t: '<kbd>F7</kbd>로 해석하세요.', ok: (c) => c.key('sim') }
      ] },
    { id: 't7', ex: 6, title: 'Vdroop — 부하 전류에 꺼지는 전원 (ItPulse, Tran)',
      goal: '전원 공급기(V_DC + R + L)와 캐패시터 가지(ESR + ESL + C)로 전원망을 만들고, 칩이 갑자기 끌어 가는 전류를 ItPulse로 흉내 내어 전원 전압이 얼마나 꺼지는지 봅니다. 목표: 2 A 계단(상승 10 ns)에서 Vrail이 1 V ± 5% 안에 머무는 것.',
      steps: [
        { t: '<b>V_DC</b>(<code>Vdc=1 V</code>)에 가로 <b>R</b>(<code>2 mOhm</code>)과 <b>L</b>(<code>20 nH</code>)을 직렬로 이어 전원 공급기를 만들고, L 오른쪽 배선에 <code>Vrail</code> 라벨을 붙이세요.', ok: (c) => c.all('V_DC').some((s) => near(c.val(s, 'Vdc'), 1)) && c.all('L').some((l) => near(c.val(l, 'L'), 20e-9)) && c.label('Vrail') },
        { t: 'Vrail과 접지 사이에 캐패시터 가지를 두 개 만드세요. 가지 하나는 세로로 <b>R</b>(ESR) → <b>L</b>(ESL) → <b>C</b> → GROUND 순서입니다. 값: <code>5 mOhm · 2 nH · 220 uF</code>, <code>3 mOhm · 0.5 nH · 22 uF</code>.', ok: (c) => c.all('C').some((x) => near(c.val(x, 'C'), 220e-6)) && c.all('C').some((x) => near(c.val(x, 'C'), 22e-6)) && c.n('L') >= 3 && c.n('R') >= 3 },
        { t: '<code>Sources-Time Domain</code> 팔레트의 <b>ItPulse</b>를 Vrail과 접지 사이에 놓으세요. 전류는 화살표 방향으로 흐르므로, 클릭하기 전에 {k:rotate}를 두 번 눌러 화살표가 아래(접지)를 향하게 합니다. 열린 핀이 없어야 합니다.', ok: (c) => c.n('ItPulse') >= 1 && c.open === 0 },
        { t: 'ItPulse 값: <code>I_Low=0.1 A</code>, <code>I_High=2.1 A</code>, <code>Delay=2 usec</code>, <code>Rise=10 nsec</code>, <code>Fall=10 nsec</code>, <code>Width=8 usec</code>, <code>Period=40 usec</code>.', ok: (c) => c.all('ItPulse').some((s) => c.val(s, 'I_High') - c.val(s, 'I_Low') >= 2 - 1e-9 && c.val(s, 'Rise') <= 10.001e-9 && c.val(s, 'Width') >= 1e-6) },
        { t: '<b>Tran</b>: <code>StopTime=20 usec</code>, <code>MaxTimeStep=2 nsec</code>. <kbd>F7</kbd>로 해석하세요. 전류가 뛰는 순간 Vrail이 꺼졌다가 출렁이며 돌아옵니다. 그래프 아래에 최소 · 최대값이 나옵니다(전압이 오히려 올라가면 ItPulse의 방향이 반대입니다).', ok: (c) => !!(c.RES && c.RES.tran) && c.n('ItPulse') >= 1 && c.tmin('Vrail') < 0.9995 && c.tmin('Vrail') > 0 },
        { t: '지금은 0.95 V 아래로 내려갑니다. 처음 꺼지는 깊이는 ESL이 정하므로(L · di/dt), ESL이 작은 가지를 하나 더 달아 보세요. 예: <code>5 mOhm · 0.15 nH · 1 uF</code>. Vrail이 <b>0.95 ~ 1.05 V</b> 안에 들어오면 완료입니다.', ok: (c) => c.all('ItPulse').some((s) => c.val(s, 'I_High') - c.val(s, 'I_Low') >= 2 - 1e-9 && c.val(s, 'Rise') <= 10.001e-9) && c.tmin('Vrail') >= 0.95 && c.tmax('Vrail') <= 1.05 && c.tmin('Vrail') < 0.9995 }
      ] },
    { id: 't8', ex: 8, title: '메모리 채널 EYE — VtPRBS · ODT · EYE 보기',
      goal: '송신 출력저항(Ron) → 보드 선로 → 수신 종단(ODT → VDDQ)으로 메모리 데이터 채널을 만들고, PRBS 비트열을 보내 수신단의 EYE를 봅니다. 목표: Vrx의 EYE 높이 650 mV 이상이면서 교차점 퍼짐 5 ps 이하.',
      steps: [
        { t: '<code>Sources-Time Domain</code>의 <b>VtPRBS</b>를 놓고 <code>Vlow=0 V</code>, <code>Vhigh=1.2 V</code>, <code>BitRate=3.2 GHz</code>, <code>RiseTime=94 psec</code>, <code>FallTime=94 psec</code>로 바꾸세요. 아래 단자에는 GROUND를 붙입니다.', ok: (c) => c.all('VtPRBS').some((s) => near(c.val(s, 'Vhigh'), 1.2) && near(c.val(s, 'BitRate'), 3.2e9)) && c.n('GROUND') >= 1 },
        { t: '전원 뒤에 가로 <b>R</b>(<code>34 Ohm</code> = 송신 Ron)과 <b>TLINP</b>(TLines-Ideal: <code>Z=50 Ohm</code>, <code>L=80 mm</code>, <code>K=3.6</code>, <code>A=7.2</code>, <code>TanD=0.02</code>)를 직렬로 이으세요. A는 F(1 GHz)에서의 도체 손실(dB/m)이고, K는 유효 유전율입니다.', ok: (c) => c.n('R') >= 1 && c.all('TLINP').some((t) => near(c.val(t, 'L'), 0.08) && near(c.val(t, 'Z'), 50)) },
        { t: '선로 끝(수신단) 배선에 <code>Vrx</code> 라벨을 붙이고, 세로 <b>C</b>(<code>1 pF</code> = 수신 입력 C)를 접지로, 세로 <b>R</b>(<code>48 Ohm</code> = ODT)을 <b>V_DC</b>(<code>1.2 V</code> = VDDQ)로 연결하세요. V_DC의 아래 단자는 GROUND입니다. 열린 핀이 없어야 합니다.', ok: (c) => c.label('Vrx') && c.all('V_DC').some((s) => near(c.val(s, 'Vdc'), 1.2)) && c.all('C').some((x) => near(c.val(x, 'C'), 1e-12)) && c.n('R') >= 2 && c.open === 0 },
        { t: '<b>Tran</b>: <code>StopTime=40 nsec</code>(약 127비트), <code>MaxTimeStep=10 psec</code>. <kbd>F7</kbd>로 해석하세요.', ok: (c) => !!(c.RES && c.RES.tran) && c.n('VtPRBS') >= 1 && c.all('Tran').some((t) => c.val(t, 'StopTime') >= 20e-9 && c.val(t, 'MaxTimeStep') <= 20.001e-12) },
        { t: 'Data Display에서 <b>표시</b>를 <code>eye</code>로 바꾸세요. 시간 파형이 2 UI 폭으로 접혀 EYE 다이어그램이 됩니다. ADS에서는 Data Display에 <code>eye(Vrx, 3.2e9)</code> 수식을 Trace로 추가합니다.', ok: (c) => c.fmt('tran') === 'eye' && c.eyeH('Vrx') > 0 },
        { t: 'ODT를 <code>240 Ohm</code>으로 바꿔 다시 해석해 보세요. 스윙은 커지지만 수신단 반사 때문에 교차점이 퍼집니다. 이제 Ron과 ODT를 함께 조절해(Tuning을 쓰면 편합니다) EYE 높이 <b>650 mV 이상</b> · 교차점 퍼짐 <b>5 ps 이하</b>를 만드세요. 반사를 송신 쪽에서 흡수하려면 Ron이 얼마여야 합니까?', ok: (c) => c.fmt('tran') === 'eye' && c.eyeH('Vrx') >= 0.65 && c.eyeJ('Vrx') <= 5e-12 }
      ] }
  ];

  window.SCHX = { EXAMPLES, TASKS };
})();

/* ADS Study Lab — 회로도 연습장
   ADS Schematic 창을 본뜬 편집기: 팔레트·Component History·메뉴·툴바·단축키로 소자를 놓고 배선한 뒤
   컨트롤러(DC, AC, S_Param, Tran)를 놓아 F7로 해석하고, 아래 Data Display에서 결과를 본다. */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const STORE = window.STORE, CKT = window.CKT, PLOT = window.PLOT;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const toast = (m, ms) => window.LAB && window.LAB.toast(m, ms);

  /* ───────── 소자 정의 ───────── */
  const P2H = [[-2, 0], [2, 0]], P2V = [[0, -2], [0, 2]], P4 = [[-3, -1], [-3, 1], [3, 1], [3, -1]];
  const SRC = { sym: 'src', pins: P2V, bb: [-1, -2, 1, 2], pre: 'SRC' };
  const SNPFILES = window.LAB && window.LAB.snp ? window.LAB.snp.files : [];
  const DEF = {
    R: { sym: 'R', pre: 'R', pins: P2H, bb: [-2, -0.7, 2, 0.7], params: [['R', '50 Ohm']], desc: '저항' },
    L: { sym: 'L', pre: 'L', pins: P2H, bb: [-2, -0.7, 2, 0.5], params: [['L', '1.0 nH']], desc: '인덕터' },
    C: { sym: 'C', pre: 'C', pins: P2H, bb: [-2, -0.9, 2, 0.9], params: [['C', '1.0 pF']], desc: '캐패시터' },
    GROUND: { sym: 'gnd', pre: 'G', pins: [[0, 0]], bb: [-0.9, 0, 0.9, 1.5], params: [], desc: '접지', noname: 1 },
    V_DC: Object.assign({}, SRC, { params: [['Vdc', '1.0 V']], desc: '직류 전압원' }),
    V_AC: Object.assign({}, SRC, { params: [['Vac', '1 V'], ['Phase', '0']], desc: '교류 전압원(AC 해석용)' }),
    I_DC: Object.assign({}, SRC, { pins: [[0, 2], [0, -2]], params: [['Idc', '1 mA']], desc: '직류 전류원' }),
    I_AC: Object.assign({}, SRC, { pins: [[0, 2], [0, -2]], params: [['Iac', '1 A'], ['Phase', '0']], desc: '교류 전류원(AC 해석용)' }),
    VtPulse: Object.assign({}, SRC, { params: [['Vlow', '0 V'], ['Vhigh', '1 V'], ['Delay', '0 nsec'], ['Rise', '0.1 nsec'], ['Fall', '0.1 nsec'], ['Width', '3 nsec'], ['Period', '10 nsec']], show: ['Vlow', 'Vhigh', 'Rise', 'Width', 'Period'], desc: '펄스 전압원(Tran 해석용)' }),
    VtStep: Object.assign({}, SRC, { params: [['Vlow', '0 V'], ['Vhigh', '1 V'], ['Delay', '0 nsec'], ['Rise', '0.1 nsec']], desc: '계단 전압원(Tran 해석용)' }),
    VtSine: Object.assign({}, SRC, { params: [['Vdc', '0 V'], ['Amplitude', '1 V'], ['Freq', '1 GHz'], ['Delay', '0 nsec']], desc: '사인 전압원(Tran 해석용)' }),
    VtPRBS: Object.assign({}, SRC, { params: [['Vlow', '0 V'], ['Vhigh', '1 V'], ['BitRate', '1 GHz'], ['RiseTime', '100 psec'], ['FallTime', '100 psec'], ['Delay', '0 nsec'], ['Seed', '1']], show: ['Vlow', 'Vhigh', 'BitRate', 'RiseTime'], desc: 'PRBS 비트열 전압원(Tran 해석용). 이 연습장은 PRBS7 고정이고 Seed(1~127)는 패턴의 시작 위치입니다' }),
    ItPulse: Object.assign({}, SRC, { pins: [[0, 2], [0, -2]], params: [['I_Low', '0 A'], ['I_High', '1 A'], ['Delay', '0 nsec'], ['Rise', '1 nsec'], ['Fall', '1 nsec'], ['Width', '3 nsec'], ['Period', '10 nsec']], show: ['I_Low', 'I_High', 'Rise', 'Width', 'Period'], desc: '펄스 전류원(Tran 해석용). 전류는 화살표 방향으로 흐릅니다' }),
    ItPWL: Object.assign({}, SRC, { pins: [[0, 2], [0, -2]], params: [['I_Tran', 'pwl(time, 0ns,0A, 10ns,0A, 11ns,1A, 30ns,1A, 31ns,0A)', 'str']], desc: '구간 선형(PWL) 전류원. I_Tran=pwl(time, 시간,값, 시간,값, …)' }),
    Term: { sym: 'term', pre: 'Term', pins: P2V, bb: [-0.9, -2, 0.9, 2], params: [['Num', '1'], ['Z', '50 Ohm']], desc: '포트 종단(S-파라미터)' },
    I_Probe: { sym: 'probe', pre: 'I_Probe', pins: P2H, bb: [-2, -0.9, 2, 0.9], params: [], desc: '전류 프로브' },
    TLIN: { sym: 'tl', pre: 'TL', pins: [[-3, 0], [3, 0]], bb: [-3, -0.6, 3, 0.6], params: [['Z', '50.0 Ohm'], ['E', '90'], ['F', '1 GHz']], desc: '이상 전송선로 (전기적 길이 E도 @F)' },
    TLINP: { sym: 'tl', pre: 'TL', pins: [[-3, 0], [3, 0]], bb: [-3, -0.6, 3, 0.6], params: [['Z', '50.0 Ohm'], ['L', '50 mm'], ['K', '3.2'], ['A', '0'], ['F', '1 GHz'], ['TanD', '0.02']], show: ['Z', 'L', 'K', 'A', 'TanD'], desc: '물리 길이 전송선로 (K=유효 유전율, A=도체 손실 dB/m @F, √f 로 커짐)' },
    CLIN: { sym: 'cl', pre: 'CLin', pins: P4, bb: [-3, -1.5, 3, 1.5], params: [['Ze', '60 Ohm'], ['Zo', '42 Ohm'], ['E', '90'], ['F', '1 GHz']], desc: '이상 결합 선로 (핀 1─4, 2─3)' },
    MSUB: { sym: 'block', pre: 'MSub', pins: [], bb: [-1.6, -1, 1.6, 1], params: [['H', '0.2 mm'], ['Er', '4.2'], ['T', '35 um'], ['TanD', '0.02']], head: 'MSub', desc: '마이크로스트립 기판 정의', nonel: 1 },
    MLIN: { sym: 'tl', pre: 'TL', pins: [[-3, 0], [3, 0]], bb: [-3, -0.6, 3, 0.6], params: [['Subst', 'MSub1', 'str'], ['W', '0.35 mm'], ['L', '50 mm']], desc: '마이크로스트립 선로' },
    SSUB: { sym: 'block', pre: 'SSub', pins: [], bb: [-1.6, -1, 1.6, 1], params: [['B', '0.4 mm'], ['Er', '3.3'], ['T', '18 um'], ['TanD', '0.004']], head: 'SSub', desc: '스트립라인 기판 정의 (B=두 접지면 사이 간격, 도체는 한가운데)', nonel: 1 },
    SLIN: { sym: 'tl', pre: 'TL', pins: [[-3, 0], [3, 0]], bb: [-3, -0.6, 3, 0.6], params: [['Subst', 'SSub1', 'str'], ['W', '0.2 mm'], ['L', '50 mm']], desc: '스트립라인 선로. 폭 W 가 특성 임피던스를, 길이 L 이 지연을 정합니다' },
    S2P: { sym: 's2p', pre: 'SNP', pins: [[-3, 0], [3, 0], [0, 2]], bb: [-3, -1.2, 3, 2], params: [['File', 'example_board.s2p', 'enum', SNPFILES.map((x) => x[0])]], desc: '2포트 S-파라미터 파일 소자 (핀 1 · 2 · Ref)' },
    MCLIN: { sym: 'cl', pre: 'CLin', pins: P4, bb: [-3, -1.5, 3, 1.5], params: [['Subst', 'MSub1', 'str'], ['W', '0.35 mm'], ['S', '0.35 mm'], ['L', '50 mm']], desc: '마이크로스트립 결합 선로 (핀 1─4, 2─3)' },
    VAR: { sym: 'block', pre: 'VAR', pins: [], bb: [-1.6, -1, 1.6, 1], params: [['eq', 'X=1.0', 'text']], head: 'VAR', desc: '변수 · 수식', nonel: 1 },
    DC: { sym: 'block', pre: 'DC', pins: [], bb: [-1.6, -1, 1.6, 1], params: [], head: 'DC', ctrl: 1, nonel: 1, desc: 'DC 해석 컨트롤러' },
    AC: { sym: 'block', pre: 'AC', pins: [], bb: [-1.6, -1, 1.6, 1], params: [['Sweep', 'Linear', 'enum', ['Linear', 'Log']], ['Start', '1.0 GHz'], ['Stop', '10.0 GHz'], ['Step', '1.0 GHz'], ['Dec', '20']], head: 'AC', ctrl: 1, nonel: 1, desc: 'AC 해석 컨트롤러' },
    S_Param: { sym: 'block', pre: 'SP', pins: [], bb: [-1.6, -1, 1.6, 1], params: [['Start', '1.0 GHz'], ['Stop', '10.0 GHz'], ['Step', '1.0 GHz']], head: 'S-PARAMETERS', ctrl: 1, nonel: 1, desc: 'S-파라미터 해석 컨트롤러' },
    Tran: { sym: 'block', pre: 'Tran', pins: [], bb: [-1.6, -1, 1.6, 1], params: [['StopTime', '100.0 nsec'], ['MaxTimeStep', '1.0 nsec']], head: 'TRANSIENT', ctrl: 1, nonel: 1, desc: '과도 해석 컨트롤러' }
  };
  const PALETTES = [
    ['Lumped-Components', ['R', 'L', 'C']],
    ['Sources-Freq Domain', ['V_DC', 'V_AC', 'I_DC', 'I_AC']],
    ['Sources-Time Domain', ['VtPulse', 'VtStep', 'VtSine', 'VtPRBS', 'ItPulse', 'ItPWL']],
    ['Simulation-DC', ['DC']],
    ['Simulation-AC', ['AC']],
    ['Simulation-S_Param', ['S_Param', 'Term']],
    ['Simulation-Transient', ['Tran']],
    ['TLines-Ideal', ['TLIN', 'TLINP', 'CLIN']],
    ['TLines-Microstrip', ['MSUB', 'MLIN', 'MCLIN']],
    ['TLines-Stripline', ['SSUB', 'SLIN']],
    ['Data Items', ['S2P']],
    ['Probe Components', ['I_Probe']]
  ];

  /* ───────── 명령 · 단축키 ───────── */
  // src: 'ads' = 매뉴얼에서 확인한 ADS 기본값, 'std' = Windows 공통 관례, 'lab' = 이 연습장에서 정한 키
  const CMD = {
    new: { t: 'New', path: 'File' }, save: { t: 'Save', k: 'Ctrl+S', src: 'std', path: 'File' },
    undo: { t: 'Undo', k: 'Ctrl+Z', src: 'ads', path: 'Edit' }, redo: { t: 'Redo', k: 'Ctrl+Y', src: 'ads', path: 'Edit' },
    end: { t: 'End Command', k: 'Esc', src: 'ads', path: 'Edit' },
    cut: { t: 'Cut', k: 'Ctrl+X', src: 'std', path: 'Edit' }, copy: { t: 'Copy', k: 'Ctrl+C', src: 'ads', path: 'Edit' }, paste: { t: 'Paste', k: 'Ctrl+V', src: 'std', path: 'Edit' },
    del: { t: 'Delete', k: 'Del', src: 'std', path: 'Edit' },
    rotate: { t: 'Rotate', k: 'Ctrl+R', alt: 'Shift+R', src: 'ads', path: 'Edit' }, mirx: { t: 'Mirror About X', k: 'Shift+X', src: 'lab', path: 'Edit' }, miry: { t: 'Mirror About Y', k: 'Shift+Y', src: 'lab', path: 'Edit' },
    move: { t: 'Move', k: 'Ctrl+M', src: 'ads', path: 'Edit > Move' }, movetext: { t: 'Move Component Text', k: 'F5', alt: 'Shift+T', src: 'ads', path: 'Edit > Move' },
    params: { t: 'Edit Component Parameters...', k: 'E', src: 'lab', path: 'Edit > Component' }, deact: { t: 'Deactivate/Activate', k: 'D', src: 'lab', path: 'Edit > Component' },
    selall: { t: 'Select All', k: 'Ctrl+A', src: 'std', path: 'Select' }, desel: { t: 'Deselect All', path: 'Select' },
    viewall: { t: 'View All', k: 'F', src: 'lab', path: 'View' }, zoomin: { t: 'Zoom In x2', k: '+', src: 'lab', path: 'View > Zoom' }, zoomout: { t: 'Zoom Out x2', k: '-', src: 'lab', path: 'View > Zoom' }, zoomarea: { t: 'Zoom Area', k: 'Z', src: 'lab', path: 'View > Zoom' },
    grid: { t: 'Grid Display (Dots/None)', path: 'Options > Preferences' },
    wire: { t: 'Wire', k: 'W', src: 'lab', path: 'Insert' }, gnd: { t: 'GROUND', k: 'G', src: 'lab', path: 'Insert' }, var: { t: 'VAR', path: 'Insert' }, label: { t: 'Wire/Pin Label...', k: 'L', src: 'lab', path: 'Insert' },
    sim: { t: 'Simulate', k: 'F7', src: 'ads', path: 'Simulate' }, tune: { t: 'Tuning...', k: 'T', src: 'lab', path: 'Simulate' }, annot: { t: 'Annotate DC Solution', path: 'Simulate' },
    check: { t: 'Check Design', path: 'Tools' }, hotkeys: { t: 'Hot Key/Toolbar Configuration...', path: 'Tools' },
    dds: { t: 'Data Display 보기', path: 'Window' }, help: { t: '조작법 요약', path: 'Help' }
  };
  const MENUS = [
    ['File', ['new', 'save', '-', '#Open Example']],
    ['Edit', ['undo', 'redo', 'end', '-', 'cut', 'copy', 'paste', 'del', '-', 'rotate', 'mirx', 'miry', '-', 'move', 'movetext', '-', 'params', 'deact']],
    ['Select', ['selall', 'desel']],
    ['View', ['viewall', 'zoomarea', 'zoomin', 'zoomout']],
    ['Insert', ['wire', 'label', 'gnd', 'var']],
    ['Options', ['grid']],
    ['Tools', ['check', 'hotkeys']],
    ['Simulate', ['sim', 'tune', 'annot']],
    ['Window', ['dds']],
    ['Help', ['help']]
  ];
  const TOOLBAR = [['new', '▢'], ['save', '▣'], '|', ['end', '↖'], ['undo', '↶'], ['redo', '↷'], ['del', '✕'], '|', ['rotate', '⟳'], ['mirx', '⇅'], ['miry', '⇄'], '|', ['wire', '┘'], ['gnd', '⏚'], ['var', 'VAR'], ['label', 'ab'], '|', ['viewall', '⛶'], ['zoomin', '＋'], ['zoomout', '－'], '|', ['sim', '⚙'], ['tune', '♪'], ['dds', '▤']];
  const SRCNAME = { ads: 'ADS 기본값(매뉴얼 확인)', std: 'Windows 공통', lab: '연습장 지정' };
  let KEYS = {};
  function loadKeys() { const saved = STORE.get('schKeys', null); KEYS = {}; for (const id in CMD) KEYS[id] = saved && id in saved ? saved[id] : (CMD[id].k || ''); }
  // 보조 키(alt): ADS 기본 키가 브라우저의 새로고침(Ctrl+R, F5)과 겹치는 명령에만 둔다. 연습장에서 정한 키이고,
  // 사용자가 같은 키를 다른 명령에 지정하면 그 보조 키는 꺼진다.
  const altOf = (id) => { const a = CMD[id].alt; return a && !Object.keys(KEYS).some((c) => KEYS[c] === a) ? a : ''; };
  const keysOf = (id) => [KEYS[id], altOf(id)].filter(Boolean);
  const cmdOfKey = (k) => Object.keys(KEYS).find((c) => KEYS[c] === k && ACT[c]) || Object.keys(CMD).find((c) => ACT[c] && altOf(c) === k) || '';
  const RELOADKEY = { 'Ctrl+R': 1, F5: 1 };
  const TEXTKEY = { 'Ctrl+A': 1, 'Ctrl+C': 1, 'Ctrl+V': 1, 'Ctrl+X': 1, 'Ctrl+Z': 1, 'Ctrl+Y': 1 };
  const keyOf = (e) => {
    let k = e.key || '';
    if (!k || k === 'Control' || k === 'Shift' || k === 'Alt' || k === 'Meta') return '';
    // 한글 입력 상태에서는 e.key 가 자모나 'Process' 로 올 수 있다. 그럴 때는 자판 위치(e.code)로 글자를 정한다.
    if ((k === 'Process' || k === 'Unidentified' || k.length === 1 && k.charCodeAt(0) > 126) && /^Key[A-Z]$/.test(e.code || '')) k = e.code.slice(3);
    if (k === 'Process' || k === 'Unidentified' || k === 'Dead') return '';
    if (k === 'Escape') k = 'Esc'; else if (k === 'Delete') k = 'Del'; else if (k === ' ') k = 'Space'; else if (k.length === 1) k = k.toUpperCase();
    const sym = k.length === 1 && !/[A-Z0-9]/.test(k);
    return (e.ctrlKey || e.metaKey ? 'Ctrl+' : '') + (e.shiftKey && !sym ? 'Shift+' : '') + (e.altKey ? 'Alt+' : '') + (k === '=' ? '+' : k === '_' ? '-' : k);
  };

  /* ───────── 상태 ───────── */
  const blank = () => ({ comps: [], wires: [], labels: [], nid: 1 });
  let S = blank();
  let sel = new Set(), mode = { t: 'idle' }, view = { s: 10, ox: 60, oy: 60 };
  let undoStack = [], redoStack = [], clip = null, RES = null, annot = false, showGrid = true, cur = [0, 0], tuneOn = false;
  const STAT = Object.assign({ key: {}, menu: {}, tool: {}, n: {} }, STORE.get('schStat', {}));
  let cv, ctx, dirtyTimer = 0;

  const rotP = (x, y, r, m) => { if (m) x = -x; switch (r & 3) { case 1: return [-y, x]; case 2: return [-x, -y]; case 3: return [y, -x]; default: return [x, y]; } };
  const pinsOf = (c) => DEF[c.type].pins.map((p) => { const q = rotP(p[0], p[1], c.rot, c.mir); return [c.x + q[0], c.y + q[1]]; });
  const bbOf = (c) => { const b = DEF[c.type].bb, a = rotP(b[0], b[1], c.rot, c.mir), d = rotP(b[2], b[3], c.rot, c.mir); return [c.x + Math.min(a[0], d[0]), c.y + Math.min(a[1], d[1]), c.x + Math.max(a[0], d[0]), c.y + Math.max(a[1], d[1])]; };
  const onSeg = (p, w) => {
    const ax = w.a[0], ay = w.a[1], bx = w.b[0], by = w.b[1];
    if (p[0] < Math.min(ax, bx) || p[0] > Math.max(ax, bx) || p[1] < Math.min(ay, by) || p[1] > Math.max(ay, by)) return false;
    return (bx - ax) * (p[1] - ay) === (by - ay) * (p[0] - ax);
  };
  const byId = (id) => S.comps.find((c) => c.id === id) || S.wires.find((w) => w.id === id) || S.labels.find((l) => l.id === id);
  const selComps = () => S.comps.filter((c) => sel.has(c.id));

  function newComp(type, x, y, rot, mir, p) {
    const d = DEF[type], c = { id: S.nid++, type, x, y, rot: rot || 0, mir: !!mir, p: {} };
    for (const q of d.params) c.p[q[0]] = q[1];
    if (p) Object.assign(c.p, p);
    if (!d.noname) { let n = 1; const used = new Set(S.comps.map((k) => k.name)); while (used.has(d.pre + n)) n++; c.name = d.pre + n; }
    if (type === 'Term') { const nums = S.comps.filter((k) => k.type === 'Term').map((k) => parseInt(k.p.Num, 10) || 0); if (!(p && p.Num)) c.p.Num = String(Math.max(0, ...nums) + 1); }
    return c;
  }

  /* ───────── 실행 취소 · 저장 ───────── */
  const snap = () => { undoStack.push(JSON.stringify(S)); if (undoStack.length > 120) undoStack.shift(); redoStack = []; };
  function changed(noSim) {
    clearTimeout(dirtyTimer);
    dirtyTimer = setTimeout(() => STORE.set('sch', S), 250);
    draw(); checkTasks();
    if (tuneOn && !noSim && RES) simulate('auto');
  }
  function restore(json) { S = JSON.parse(json); sel = new Set(); mode = { t: 'idle' }; changed(true); }

  /* ───────── 연결 추출 ───────── */
  function extract() {
    const par = new Map();
    const add = (k) => { if (!par.has(k)) par.set(k, k); return k; };
    const find = (k) => { let r = k; while (par.get(r) !== r) r = par.get(r); while (par.get(k) !== r) { const n = par.get(k); par.set(k, r); k = n; } return r; };
    const uni = (a, b) => { a = find(add(a)); b = find(add(b)); if (a !== b) par.set(a, b); };
    const key = (p) => p[0] + ',' + p[1];
    const pts = [], pins = [];
    for (const w of S.wires) { uni(key(w.a), key(w.b)); pts.push(w.a, w.b); }
    for (const c of S.comps) if (!c.off) pinsOf(c).forEach((p, i) => { add(key(p)); pts.push(p); pins.push({ c, i, p }); });
    for (const l of S.labels) { add(key([l.x, l.y])); pts.push([l.x, l.y]); }
    for (const p of pts) for (const w of S.wires) if (onSeg(p, w)) uni(key(p), key(w.a));
    const first = {};
    for (const l of S.labels) { const k = key([l.x, l.y]); if (first[l.name]) uni(k, first[l.name]); else first[l.name] = k; }
    let gnd = null;
    for (const q of pins) if (q.c.type === 'GROUND') { const k = key(q.p); if (gnd) uni(k, gnd); else gnd = k; }
    const idx = new Map(), names = ['gnd'], pos = [null];
    if (gnd) idx.set(find(gnd), 0);
    const nodeAt = (p) => { const r = find(key(p)); if (!idx.has(r)) { idx.set(r, names.length); names.push(null); pos.push(p); } return idx.get(r); };
    const map = new Map();
    for (const q of pins) { const n = nodeAt(q.p); if (!map.has(q.c.id)) map.set(q.c.id, []); map.get(q.c.id)[q.i] = n; }
    const labeled = [];
    for (const l of S.labels) { const n = nodeAt([l.x, l.y]); if (n > 0) { if (!names[n]) labeled.push(l.name); names[n] = l.name; pos[n] = [l.x, l.y]; } }
    for (let i = 1; i < names.length; i++) if (!names[i]) names[i] = '_n' + i;
    const open = [];
    for (const q of pins) {
      let deg = 0;
      for (const o of pins) if (o !== q && o.p[0] === q.p[0] && o.p[1] === q.p[1]) deg++;
      for (const w of S.wires) if (onSeg(q.p, w)) deg++;
      for (const l of S.labels) if (l.x === q.p[0] && l.y === q.p[1]) deg++;
      if (!deg) open.push(q);
    }
    return { map, names, pos, labeled, nNodes: names.length, hasGnd: !!gnd, open, pins };
  }

  const SUBOF = { MLIN: 'MSUB', MCLIN: 'MSUB', SLIN: 'SSUB' };
  // 폭으로 임피던스가 정해지는 선로(MLIN · SLIN)의 지금 Z0. 회로도에 계산값으로 적어 준다 — 해석하기 전에도, 값을 고치는 중에도 바로 바뀐다. 못 구하면 null
  function lineZ(c) {
    if (c.type !== 'MLIN' && c.type !== 'SLIN') return null;
    const list = S.comps.filter((x) => x.type === SUBOF[c.type] && !x.off), sb = list.find((x) => x.name === c.p.Subst) || (list.length === 1 ? list[0] : null); if (!sb) return null;
    try {
      const vars = CKT.evalVars(S.comps.filter((x) => x.type === 'VAR' && !x.off).map((x) => x.p.eq)), s = {};
      for (const q of DEF[sb.type].params) s[q[0]] = CKT.evalExpr(sb.p[q[0]], vars);
      const z = CKT.lineZ0(c.type, CKT.evalExpr(c.p.W, vars), s).z0; return isFinite(z) && z > 0 ? z : null;
    } catch (e) { return null; }
  }

  function buildNet() {
    const ex = extract();
    const act = S.comps.filter((c) => !c.off);
    const vars = CKT.evalVars(act.filter((c) => c.type === 'VAR').map((c) => c.p.eq));
    const num = (c) => {
      const v = {};
      for (const q of DEF[c.type].params) {
        if (q[2] === 'str' || q[2] === 'text' || q[2] === 'enum') { v[q[0]] = c.p[q[0]]; continue; }
        try { v[q[0]] = CKT.evalExpr(c.p[q[0]], vars); } catch (e) { const er = new Error(c.name + ' 의 ' + q[0] + ': ' + e.message); er.comp = c.id; throw er; }
      }
      return v;
    };
    const subs = { MSUB: {}, SSUB: {} };
    for (const c of act) if (subs[c.type]) subs[c.type][c.name] = num(c);
    const comps = [], ctrl = [];
    for (const c of act) {
      const d = DEF[c.type];
      if (d.ctrl) { ctrl.push({ type: c.type, name: c.name, v: num(c) }); continue; }
      if (d.nonel || c.type === 'GROUND') continue;
      const e = { type: c.type, name: c.name, n: ex.map.get(c.id), v: num(c), id: c.id };
      const fail = (what, er) => { const x = new Error(c.name + what + er.message); x.comp = c.id; return x; };
      if (c.type === 'ItPWL') { try { e.v.pts = CKT.parsePwl(c.p.I_Tran, vars); } catch (er) { throw fail(' 의 I_Tran: ', er); } }
      if (c.type === 'S2P') { try { e.abcd = window.LAB.snp.abcd(c.p.File); } catch (er) { throw fail(': ', er); } }
      if (SUBOF[c.type]) { const m = subs[SUBOF[c.type]], k = Object.keys(m); e.sub = m[c.p.Subst] || (k.length === 1 ? m[k[0]] : null); }
      comps.push(e);
    }
    return { net: { nNodes: ex.nNodes, comps }, ex, ctrl, vars };
  }

  /* ───────── 해석 ───────── */
  const fmtEng = (v, u) => PLOT.eng(v, 4) + (u || '');
  function log(lines) { const el = $('#sch-log'); if (el) el.textContent = lines.join('\n'); }
  function simulate(via) {
    const out = [], t0 = performance.now(), st = $('#sch-status');
    let B;
    try {
      B = buildNet();
      if (!B.ctrl.length) throw new Error('시뮬레이션 컨트롤러가 없습니다. 팔레트의 Simulation-DC / AC / S_Param / Transient 에서 컨트롤러를 하나 놓으세요.');
      if (!B.net.comps.length) throw new Error('해석할 소자가 없습니다.');
      if (!B.ex.hasGnd) throw new Error('접지(GROUND)가 없습니다. Insert > GROUND 로 기준 전위를 정하세요.');
      out.push('ADS Study Lab 회로 해석기', '', 'Netlist:');
      for (const c of B.net.comps) out.push('  ' + c.type + ':' + c.name + '  ' + c.n.map((n) => B.ex.names[n]).join(' ') + '  ' + Object.keys(c.v).filter((k) => typeof c.v[k] === 'number').map((k) => k + '=' + PLOT.trim(c.v[k], 4)).join(' '));
      out.push('');
      if (B.ex.open.length) out.push('경고: 연결되지 않은 핀 ' + B.ex.open.length + '개 — ' + B.ex.open.slice(0, 6).map((q) => (q.c.name || q.c.type) + '.' + (q.i + 1)).join(', '), '');
      const res = { names: B.ex.names, labeled: B.ex.labeled, pos: B.ex.pos, net: B.net, at: Date.now() };
      for (const c of B.ctrl) {
        const t1 = performance.now(), v = c.v;
        if (c.type === 'DC') res.dc = CKT.dc(B.net);
        if (c.type === 'AC') res.ac = CKT.ac(B.net, v.Sweep === 'Log' ? CKT.sweep(v.Start, v.Stop, v.Dec, 'dec') : CKT.sweep(v.Start, v.Stop, v.Step, 'lin'));
        if (c.type === 'S_Param') res.sp = CKT.sp(B.net, CKT.sweep(v.Start, v.Stop, v.Step, 'lin'));
        if (c.type === 'Tran') res.tran = CKT.tran(B.net, v.StopTime, v.MaxTimeStep);
        const np = c.type === 'DC' ? 1 : c.type === 'Tran' ? res.tran.t.length : (res[c.type === 'AC' ? 'ac' : 'sp'].f.length);
        out.push(c.type + ' ' + c.name + ': 완료 — ' + np + '점, ' + (performance.now() - t1).toFixed(0) + ' ms');
      }
      for (const c of B.net.comps) if (c.info) out.push(c.name + ': ' + Object.keys(c.info).map((k) => k + '=' + PLOT.trim(c.info[k], 4)).join(' '));
      out.push('', 'Simulation finished: ' + (performance.now() - t0).toFixed(0) + ' ms');
      RES = res;
      if (st) { st.textContent = '해석 완료 · ' + (performance.now() - t0).toFixed(0) + ' ms'; st.className = 'status'; }
    } catch (e) {
      out.push('오류: ' + e.message);
      if (st) { st.textContent = '오류: ' + e.message; st.className = 'status err'; }
      if (e.comp) { sel = new Set([e.comp]); }
      if (via !== 'auto') toast('해석 실패 — Simulation Status를 확인하세요');
      log(out); draw(); return false;
    }
    log(out);
    renderDDS(via === 'auto');
    draw(); checkTasks();
    return true;
  }

  /* ───────── Data Display ───────── */
  const DSEL = {}, DALL = {}, DFMT = { sp: 'dB', ac: 'dB', tran: 'time' }, DEYE = { rate: 0 };
  const COLORS = ['--s1', '--s2', '--s3', '--s4', '--s5'];
  function traces(kind) {
    const out = [];
    if (kind === 'sp') { const r = RES.sp; r.nums.forEach((a, i) => r.nums.forEach((b, j) => out.push({ id: 'S(' + a + ',' + b + ')', z: r.S[i][j] }))); }
    else {
      const r = RES[kind];
      RES.names.forEach((n, i) => { if (i > 0) out.push({ id: n, z: kind === 'ac' ? r.v[i] : null, y: kind === 'tran' ? r.v[i] : null, internal: n[0] === '_' }); });
      for (const n in r.i) out.push({ id: n + '.i', z: kind === 'ac' ? r.i[n] : null, y: kind === 'tran' ? r.i[n] : null, cur: 1, internal: !/^I_Probe/.test(n) });
    }
    return out;
  }
  // 숫자 타일 하나: 이름(앞에 그래프의 선 색) · 큰 숫자 + 단위 · 덧붙임. 값은 fmtEng 의 '916.8m' 같은 글을 숫자와 접두어로 나눠 쓴다
  function mtile(label, v, unit, note, color) {
    const m = /^(-?[0-9.]+(?:e-?[0-9]+)?)(.*)$/.exec(String(v));
    return '<div class="metric"><span class="ml">' + (color ? '<i class="sw" style="background:var(' + color + ')"></i>' : '') + esc(label) + '</span><span class="mv">' + esc(m ? m[1] : String(v)) + (m && (m[2] || unit) ? '<i>' + esc((m[2] + (unit || '')).trim()) + '</i>' : '') + '</span>' + (note ? '<span class="mn">' + esc(note) + '</span>' : '') + '</div>';
  }
  function defaultSel(kind) {
    const tr = traces(kind);
    if (kind === 'sp') { const n = RES.sp.nums; return tr.filter((t) => new RegExp(',' + n[0] + '\\)$').test(t.id)).slice(0, 4).map((t) => t.id); }
    const named = tr.filter((t) => !t.internal);
    return (named.length ? named : tr.filter((t) => !t.cur)).slice(0, 4).map((t) => t.id);
  }
  function renderDDS(keep) {
    const host = $('#sch-dds'); if (!host || !RES) return;
    const kinds = ['dc', 'ac', 'sp', 'tran'].filter((k) => RES[k]);
    let html = '';
    for (const k of kinds) {
      if (k === 'dc') {
        const r = RES.dc;
        const named = RES.names.map((n, i) => (i > 0 && n[0] !== '_' ? mtile(n, fmtEng(r.v[i]), 'V') : '')).join('');
        html += '<div class="ddsblock"><h3>DC 해석 결과</h3>' + (named ? '<div class="metrics ddsnum">' + named + '</div>' : '') + '<div class="tablewrap"><table class="data"><tr><th>노드 / 가지</th><th>값</th></tr>' +
          RES.names.map((n, i) => (i > 0 && n[0] !== '_' ? '<tr><td>' + esc(n) + '</td><td>' + fmtEng(r.v[i], 'V') + '</td></tr>' : '')).join('') +
          RES.names.map((n, i) => (i > 0 && n[0] === '_' ? '<tr><td class="src">' + esc(n) + '</td><td>' + fmtEng(r.v[i], 'V') + '</td></tr>' : '')).join('') +
          Object.keys(r.i).map((n) => '<tr><td>' + esc(n) + '.i</td><td>' + fmtEng(r.i[n], 'A') + '</td></tr>').join('') + '</table></div><p class="cap">Simulate &gt; Annotate DC Solution 을 켜면 회로도 위에도 표시됩니다. 전압원의 전류는 +단자에서 소자 안으로 들어가는 방향이 양수라, 전력을 공급하는 전원은 음수로 나옵니다.</p></div>';
        continue;
      }
      const all = traces(k);
      const sig = all.map((t) => t.id).join('|');
      if (!DSEL[k] || !DSEL[k].length || DALL[k] !== sig) DSEL[k] = defaultSel(k);
      DALL[k] = sig;
      const title = k === 'sp' ? 'S-파라미터' : k === 'ac' ? 'AC 해석' : '과도 해석 (Tran)';
      const fmts = k === 'sp' ? ['dB', 'mag', 'phase', 'Smith'] : k === 'ac' ? ['dB', 'mag', 'phase'] : ['time', 'eye'];
      const eyeIn = k === 'tran' && DFMT.tran === 'eye' ? '<label class="ddsfmt">데이터 속도 <input type="number" step="any" min="0" data-eyerate value="' + PLOT.trim(eyeRate() / 1e9, 5) + '" style="width:5.5em"> Gbps</label>' : '';
      html += '<div class="ddsblock" data-kind="' + k + '"><div class="ddshead"><h3>' + title + '</h3>' +
        (fmts.length ? '<label class="ddsfmt">표시 <select data-fmt="' + k + '">' + fmts.map((f) => '<option' + (DFMT[k] === f ? ' selected' : '') + '>' + f + '</option>').join('') + '</select></label>' : '') + eyeIn + '</div>' +
        '<div class="chips">' + all.map((t) => '<label class="chip' + (t.internal ? ' dim' : '') + '"><input type="checkbox" data-tr="' + k + '" value="' + esc(t.id) + '"' + (DSEL[k].includes(t.id) ? ' checked' : '') + '>' + esc(t.id) + '</label>').join('') + '</div>' +
        '<canvas class="plot tall" id="dds-' + k + '"></canvas><div class="metrics ddsnum" id="dds-num-' + k + '"></div><p class="cap" id="dds-cap-' + k + '"></p></div>';
    }
    host.innerHTML = html || '<p class="cap">아직 결과가 없습니다.</p>';
    kinds.forEach((k) => k !== 'dc' && plotDDS(k));
  }
  function plotDDS(k) {
    const cvs = $('#dds-' + k); if (!cvs) return;
    const all = traces(k).filter((t) => DSEL[k].includes(t.id));
    const cap = $('#dds-cap-' + k), num = $('#dds-num-' + k);
    num.innerHTML = '';
    if (k === 'tran' && DFMT.tran === 'eye') {
      const rate = eyeRate(), ui = 1 / rate, T = RES.tran.t;
      if (!(rate > 0) || T[T.length - 1] < 8 * ui) { PLOT.draw(cvs, { series: [], xLabel: 'time (UI)', yLabel: 'V' }); cap.textContent = 'EYE를 그리려면 Tran의 StopTime이 8 UI(= 8 ÷ 데이터 속도)보다 길어야 합니다. 데이터 속도와 StopTime을 확인하세요.'; return; }
      const folds = all.map((t) => eyeFold(T, t.y, ui));
      PLOT.draw(cvs, { series: all.map((t, i) => ({ x: folds[i].x, y: folds[i].y, color: COLORS[i % 5], label: t.id, width: 1, alpha: 0.5 })), xLabel: 'time (UI)', yLabel: 'V · A', xMin: 0, xMax: 2, marker: false });
      num.innerHTML = all.map((t, i) => mtile(t.id + ' · EYE 높이', folds[i].h > 0 ? fmtEng(folds[i].h) : '닫힘', folds[i].h > 0 ? (t.cur ? 'A' : 'V') : '', '', COLORS[i % 5]) +
        mtile(t.id + ' · 교차점 퍼짐', isFinite(folds[i].jit) ? fmtEng(folds[i].jit) : '–', isFinite(folds[i].jit) ? 's' : '', '', COLORS[i % 5])).join('') + mtile('1 UI', fmtEng(ui), 's', '데이터 속도 ' + PLOT.trim(rate / 1e9, 5) + ' Gbps');
      cap.textContent = '처음 2 UI는 빼고 접었고, 높이는 가운데(±0.05 UI)에서 잰 값입니다. ADS Data Display에서는 eye(파형, 데이터 속도) 함수가 같은 일을 합니다.';
      return;
    }
    if (k === 'tran') {
      PLOT.draw(cvs, { series: all.map((t, i) => ({ x: RES.tran.t, y: t.y, color: COLORS[i % 5], label: t.id })), xLabel: 'time (s)', yLabel: 'V · A', xUnit: 's' });
      // 파형마다 최소 · 최대. 파형 크기의 1/1000 에 못 미치는 값(계산 잡음 수준)은 0 으로 적는다: 500 mV 계단 옆의 -3.9 µV 가 눈을 끌지 않게
      num.innerHTML = all.map((t, i) => { let lo = Infinity, hi = -Infinity; for (const v of t.y) { if (v < lo) lo = v; if (v > hi) hi = v; } const u = t.cur ? 'A' : 'V', big = Math.max(Math.abs(lo), Math.abs(hi)), z = (v) => (Math.abs(v) < big * 1e-3 ? 0 : v); return mtile(t.id + ' · 최소', fmtEng(z(lo)), u, '', COLORS[i % 5]) + mtile(t.id + ' · 최대', fmtEng(z(hi)), u, '', COLORS[i % 5]); }).join('');
      cap.textContent = '그래프 위에 마우스를 올리면 그 시각의 값이 나옵니다. ADS Data Display에서는 마커(Marker)를 놓아 같은 값을 읽습니다.';
      return;
    }
    const f = RES[k].f, fmt = DFMT[k];
    if (fmt === 'Smith') { smith(cvs, all); cap.textContent = '스미스 차트: 중심이 정합(Γ=0), 오른쪽 끝이 개방, 왼쪽 끝이 단락입니다. 반사 계수 S(i,i)를 보는 데 씁니다.'; cvs._cfg = null; return; }
    const conv = (z, q) => fmt === 'dB' ? 20 * Math.log10(Math.max(Math.hypot(z.re[q], z.im[q]), 1e-10)) : fmt === 'mag' ? Math.hypot(z.re[q], z.im[q]) : Math.atan2(z.im[q], z.re[q]) * 180 / Math.PI;
    const wrap = (id) => fmt === 'dB' ? 'dB(' + id + ')' : fmt === 'mag' ? 'mag(' + id + ')' : 'phase(' + id + ')';
    const ser = all.map((t, i) => { const y = new Float64Array(f.length); for (let q = 0; q < f.length; q++) y[q] = conv(t.z, q); return { x: f, y, color: COLORS[i % 5], label: wrap(t.id) }; });
    const xLog = f.length > 2 && f[0] > 0 && Math.abs(f[1] / f[0] - f[2] / f[1]) < 1e-6 && f[1] / f[0] > 1.0001;
    PLOT.draw(cvs, { series: ser, xLabel: 'freq (Hz)', yLabel: fmt === 'dB' ? 'dB' : fmt === 'phase' ? 'deg' : '크기', xUnit: 'Hz', xLog, yMin: fmt === 'dB' ? Math.max(-60, Math.min(...ser.map((s) => Math.min(...s.y))) - 3) : undefined });
    // 곡선마다 가장 높은 곳과 낮은 곳(공진 · 반공진 · 차단을 찾는 출발점). 위상은 최대 · 최소가 뜻이 없어 뺀다
    if (fmt !== 'phase') num.innerHTML = ser.map((c, i) => {
      let a = 0, b = 0; for (let q = 1; q < f.length; q++) { if (c.y[q] > c.y[a]) a = q; if (c.y[q] < c.y[b]) b = q; }
      const u = fmt === 'dB' ? 'dB' : k === 'sp' ? '' : all[i].cur ? 'A' : 'V', val = (q) => fmt === 'mag' ? fmtEng(c.y[q]) : (+c.y[q].toFixed(2) || 0).toFixed(2), at = (q) => '@ ' + fmtEng(f[q]).replace(/^([0-9.]+)/, '$1 ') + 'Hz';
      return mtile(c.label + ' · 최대', val(a), u, at(a), COLORS[i % 5]) + mtile(c.label + ' · 최소', val(b), u, at(b), COLORS[i % 5]);
    }).join('');
    cap.textContent = '그래프 위에 마우스를 올리면 마커 값이 나옵니다. ADS Data Display에서는 같은 이름의 수식(' + (ser[0] ? ser[0].label : 'dB(S(2,1))') + ')을 Trace로 추가합니다.';
  }
  // EYE 보기에 쓸 데이터 속도: 직접 입력한 값이 있으면 그 값, 없으면 회로의 첫 VtPRBS 의 BitRate
  function eyeRate() {
    if (DEYE.rate > 0) return DEYE.rate;
    const s = RES && RES.net ? RES.net.comps.find((c) => c.type === 'VtPRBS') : null;
    return s ? s.v.BitRate : 1e9;
  }
  // 시간 파형을 2 UI 폭으로 접는다(ADS 의 eye() 함수). 교차점의 평균 위치가 0.5 · 1.5 UI 에 오도록 맞추고, 가운데에서 높이를, 교차점에서 퍼짐을 잰다
  function eyeFold(T, y, ui) {
    const n = T.length; let k0 = 0, lo = Infinity, hi = -Infinity;
    while (k0 < n - 2 && T[k0] < 2 * ui) k0++;
    for (let k = k0; k < n; k++) { if (y[k] < lo) lo = y[k]; if (y[k] > hi) hi = y[k]; }
    const mid = (lo + hi) / 2, tcs = []; let sx = 0, sy = 0;
    for (let k = k0 + 1; k < n; k++) {
      const a = y[k - 1] - mid, b = y[k] - mid; if ((a < 0) === (b < 0)) continue;
      const tc = T[k - 1] + (T[k] - T[k - 1]) * a / (a - b), th = 2 * Math.PI * (tc % ui) / ui;
      tcs.push(tc); sx += Math.cos(th); sy += Math.sin(th);
    }
    const ph = tcs.length ? ((Math.atan2(sy, sx) / (2 * Math.PI)) * ui + ui) % ui : 0, off = ph - 0.5 * ui;
    const ex = [], ey = []; let px = -1, l1 = Infinity, h0 = -Infinity;
    for (let k = k0; k < n; k++) {
      let x = ((T[k] - off) / ui) % 2; if (x < 0) x += 2;
      if (x < px) { ex.push(NaN); ey.push(NaN); }
      ex.push(x); ey.push(y[k]); px = x;
      const c = x % 1; if (c < 0.05 || c > 0.95) { if (y[k] >= mid) { if (y[k] < l1) l1 = y[k]; } else if (y[k] > h0) h0 = y[k]; }
    }
    let d0 = Infinity, d1 = -Infinity;
    for (const tc of tcs) { let d = (tc - ph) % ui; if (d > ui / 2) d -= ui; else if (d < -ui / 2) d += ui; if (d < d0) d0 = d; if (d > d1) d1 = d; }
    return { x: ex, y: ey, h: l1 - h0, jit: tcs.length > 1 ? d1 - d0 : NaN, n: tcs.length };
  }
  function smith(cvs, all) {
    const dpr = window.devicePixelRatio || 1, W = cvs.clientWidth, H = cvs.clientHeight;
    cvs.width = Math.round(W * dpr); cvs.height = Math.round(H * dpr);
    const c = cvs.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
    const R = Math.min(W, H) / 2 - 14, cx = W / 2, cy = H / 2;
    c.strokeStyle = css('--line'); c.lineWidth = 1;
    c.save(); c.beginPath(); c.arc(cx, cy, R, 0, 2 * Math.PI); c.clip();
    for (const r of [0, 0.2, 0.5, 1, 2, 5]) { c.beginPath(); c.arc(cx + R * r / (1 + r), cy, R / (1 + r), 0, 2 * Math.PI); c.stroke(); }
    for (const x of [0.2, 0.5, 1, 2, 5]) for (const sg of [1, -1]) { c.beginPath(); c.arc(cx + R, cy - sg * R / x, R / x, 0, 2 * Math.PI); c.stroke(); }
    c.beginPath(); c.moveTo(cx - R, cy); c.lineTo(cx + R, cy); c.stroke();
    c.restore();
    c.strokeStyle = css('--muted'); c.beginPath(); c.arc(cx, cy, R, 0, 2 * Math.PI); c.stroke();
    c.font = '11px ' + css('--font-mono'); c.textBaseline = 'top';
    all.forEach((t, i) => {
      const col = css(COLORS[i % 5]); c.strokeStyle = col; c.fillStyle = col; c.lineWidth = 2; c.beginPath();
      for (let q = 0; q < t.z.re.length; q++) { const x = cx + R * t.z.re[q], y = cy - R * t.z.im[q]; if (q) c.lineTo(x, y); else c.moveTo(x, y); }
      c.stroke();
      c.beginPath(); c.arc(cx + R * t.z.re[0], cy - R * t.z.im[0], 3.5, 0, 2 * Math.PI); c.fill();
      c.fillText(t.id + ' (● 시작 주파수)', 8, 6 + 15 * i);
    });
  }

  /* ───────── 그리기 ───────── */
  function sym(c2, type, d) {
    const L = (a) => { c2.beginPath(); for (let i = 0; i < a.length; i += 2) { if (i) c2.lineTo(a[i], a[i + 1]); else c2.moveTo(a[i], a[i + 1]); } c2.stroke(); };
    switch (d.sym) {
      case 'R': L([-2, 0, -1.2, 0, -1, -0.5, -0.6, 0.5, -0.2, -0.5, 0.2, 0.5, 0.6, -0.5, 1, 0.5, 1.2, 0, 2, 0]); break;
      case 'L': L([-2, 0, -1.2, 0]); L([1.2, 0, 2, 0]); for (let k = 0; k < 4; k++) { c2.beginPath(); c2.arc(-0.9 + 0.6 * k, 0, 0.3, Math.PI, 0); c2.stroke(); } break;
      case 'C': L([-2, 0, -0.25, 0]); L([0.25, 0, 2, 0]); L([-0.25, -0.8, -0.25, 0.8]); L([0.25, -0.8, 0.25, 0.8]); break;
      case 'gnd': L([0, 0, 0, 0.8]); L([-0.8, 0.8, 0.8, 0.8]); L([-0.5, 1.1, 0.5, 1.1]); L([-0.2, 1.4, 0.2, 1.4]); break;
      case 'probe': L([-2, 0, -0.8, 0]); L([0.8, 0, 2, 0]); c2.beginPath(); c2.arc(0, 0, 0.8, 0, 2 * Math.PI); c2.stroke(); L([-0.45, 0, 0.45, 0]); L([0.15, -0.3, 0.45, 0, 0.15, 0.3]); break;
      case 'tl': L([-3, 0, -2, 0]); L([2, 0, 3, 0]); c2.strokeRect(-2, -0.45, 4, 0.9); break;
      case 'cl': for (const y of [-1, 1]) { L([-3, y, -2, y]); L([2, y, 3, y]); c2.strokeRect(-2, y - 0.35, 4, 0.7); } break;
      case 'term': L([0, -2, 0, -1.2, -0.45, -1, 0.45, -0.6, -0.45, -0.2, 0.45, 0.2, -0.45, 0.6, 0.45, 1, 0, 1.2, 0, 2]); c2.strokeRect(-0.85, -1.45, 1.7, 2.9); break;
      case 'src': {
        L([0, -2, 0, -1]); L([0, 1, 0, 2]); c2.beginPath(); c2.arc(0, 0, 1, 0, 2 * Math.PI); c2.stroke();
        if (type === 'V_DC') { L([-0.3, -0.45, 0.3, -0.45]); L([0, -0.75, 0, -0.15]); L([-0.3, 0.5, 0.3, 0.5]); }
        else if (type === 'I_DC' || type === 'I_AC' || type === 'ItPulse' || type === 'ItPWL') { L([0, 0.6, 0, -0.6]); L([-0.3, -0.25, 0, -0.6, 0.3, -0.25]); if (type === 'ItPulse') L([0.3, 0.55, 0.45, 0.55, 0.45, 0.2, 0.7, 0.2, 0.7, 0.55, 0.85, 0.55]); else if (type === 'ItPWL') L([0.3, 0.55, 0.5, 0.2, 0.7, 0.4, 0.85, 0.15]); }
        else if (type === 'VtPRBS') L([-0.7, 0.35, -0.45, 0.35, -0.45, -0.35, -0.2, -0.35, -0.2, 0.35, 0.2, 0.35, 0.2, -0.35, 0.7, -0.35]);
        else if (type === 'VtPulse') L([-0.6, 0.35, -0.3, 0.35, -0.3, -0.35, 0.25, -0.35, 0.25, 0.35, 0.6, 0.35]);
        else if (type === 'VtStep') L([-0.6, 0.35, -0.1, 0.35, 0.1, -0.35, 0.6, -0.35]);
        else { c2.beginPath(); for (let k = 0; k <= 20; k++) { const x = -0.6 + 1.2 * k / 20, y = -0.35 * Math.sin(2 * Math.PI * k / 20); if (k) c2.lineTo(x, y); else c2.moveTo(x, y); } c2.stroke(); }
        if (type !== 'V_DC' && type[0] === 'V') { L([-0.75, -1.35, -0.45, -1.35]); L([-0.6, -1.5, -0.6, -1.2]); }
        break;
      }
      case 's2p': L([-3, 0, -2, 0]); L([2, 0, 3, 0]); L([0, 1, 0, 2]); c2.strokeRect(-2, -1, 4, 2); L([-1.3, 0.4, -0.65, -0.45, 0, 0.4, 0.65, -0.45, 1.3, 0.4]); break;
      default: c2.strokeRect(-1.6, -1, 3.2, 2); L([-1.6, -0.45, 1.6, -0.45]); break;
    }
  }
  function textOf(c) {
    const d = DEF[c.type], out = [];
    if (d.head) out.push(d.head);
    if (c.name) out.push(c.name);
    if (c.type === 'VAR') return out.concat(String(c.p.eq).split(/[\n;]/).filter((x) => x.trim()));
    const show = d.show || d.params.map((q) => q[0]);
    for (const k of show) { if (c.type === 'AC' && ((k === 'Step' && c.p.Sweep === 'Log') || (k === 'Dec' && c.p.Sweep !== 'Log'))) continue; out.push(k + '=' + c.p[k]); }
    const z = lineZ(c); if (z) out.push('(Z0 ' + z.toFixed(1) + ' Ω)');
    return out;
  }
  function textPos(c) { const b = bbOf(c), d = DEF[c.type]; const base = d.sym === 'block' ? [b[0], b[3] + 0.4] : (b[2] - b[0] >= b[3] - b[1] ? [b[0] + 0.2, b[3] + 0.3] : [b[2] + 0.4, b[1] + 0.3]); return [base[0] + (c.tx || 0), base[1] + (c.ty || 0)]; }
  const X = (x) => x * view.s + view.ox, Y = (y) => y * view.s + view.oy;
  const toGrid = (px, py) => [(px - view.ox) / view.s, (py - view.oy) / view.s];

  function drawComp(c, col, ghost) {
    const d = DEF[c.type];
    ctx.save(); ctx.translate(X(c.x), Y(c.y)); ctx.scale(view.s, view.s); ctx.rotate((c.rot & 3) * Math.PI / 2); if (c.mir) ctx.scale(-1, 1);
    ctx.lineWidth = 1.5 / view.s; ctx.strokeStyle = col; ctx.lineJoin = 'round'; ctx.globalAlpha = ghost ? 0.55 : c.off ? 0.4 : 1;
    sym(ctx, c.type, d);
    ctx.restore();
    const fs = Math.max(9, Math.min(16, view.s * 1.05));
    ctx.font = fs + 'px ' + css('--font-mono'); ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    ctx.globalAlpha = ghost ? 0.55 : c.off ? 0.4 : 1;
    if (d.sym === 'cl') { ctx.fillStyle = css('--muted'); pinsOf(c).forEach((p, i) => ctx.fillText(String(i + 1), X(p[0]) + 2, Y(p[1]) - fs - 1)); }
    if (d.sym === 's2p') { ctx.fillStyle = css('--muted'); pinsOf(c).forEach((p, i) => ctx.fillText(['1', '2', 'Ref'][i], X(p[0]) + 2, Y(p[1]) - fs - 1)); }
    if (c.type === 'Term') { ctx.fillStyle = css('--muted'); const p = pinsOf(c)[0]; ctx.fillText('+', X(p[0]) + 3, Y(p[1]) + 1); }
    const tp = textPos(c), lines = textOf(c);
    const val = css('--val') || css('--ink'), mut = css('--muted'), mono = css('--font-mono'), far = view.s < 6.5;
    lines.forEach((t, i) => {
      const x = X(tp[0]), y = Y(tp[1]) + i * fs * 1.2, q = t.indexOf('=');
      if (i === 0 || q < 0) { if (far && i > 0) return; ctx.font = (i === 0 ? '700 ' : '') + fs + 'px ' + mono; ctx.fillStyle = i > 0 && t[0] === '(' ? css('--accent') : col; ctx.fillText(t, x, y); return; }
      if (far) return;
      const k = t.slice(0, q + 1);
      ctx.font = fs + 'px ' + mono; ctx.fillStyle = mut; ctx.fillText(k, x, y);
      const w = ctx.measureText(k).width;
      ctx.font = '600 ' + fs + 'px ' + mono; ctx.fillStyle = val; ctx.fillText(t.slice(q + 1), x + w, y);
    });
    ctx.font = fs + 'px ' + mono;
    if (d.sym === 'block' && d.head) { ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.fillText('⚙', X(c.x), Y(c.y) - fs * 0.2); ctx.textAlign = 'left'; }
    ctx.globalAlpha = 1;
    if (c.off && !ghost) { const b = bbOf(c); ctx.strokeStyle = css('--warn'); ctx.lineWidth = 1; ctx.strokeRect(X(b[0]), Y(b[1]), (b[2] - b[0]) * view.s, (b[3] - b[1]) * view.s); ctx.beginPath(); ctx.moveTo(X(b[0]), Y(b[1])); ctx.lineTo(X(b[2]), Y(b[3])); ctx.moveTo(X(b[2]), Y(b[1])); ctx.lineTo(X(b[0]), Y(b[3])); ctx.stroke(); }
  }

  function draw() {
    if (!cv || !cv.clientWidth) return;
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const ink = css('--ink'), accent = css('--accent'), copper = css('--copper'), warn = css('--warn'), muted = css('--muted');
    if (showGrid && view.s >= 5) {
      ctx.fillStyle = css('--line');
      const g0 = toGrid(0, 0), g1 = toGrid(W, H), st = view.s < 8 ? 2 : 1;
      for (let x = Math.ceil(g0[0] / st) * st; x <= g1[0]; x += st) for (let y = Math.ceil(g0[1] / st) * st; y <= g1[1]; y += st) ctx.fillRect(X(x) - 0.75, Y(y) - 0.75, 1.5, 1.5);
    }
    const ex = extract();
    // 배선
    ctx.lineCap = 'round';
    for (const w of S.wires) { ctx.strokeStyle = sel.has(w.id) ? copper : accent; ctx.lineWidth = sel.has(w.id) ? 2.6 : 1.8; ctx.beginPath(); ctx.moveTo(X(w.a[0]), Y(w.a[1])); ctx.lineTo(X(w.b[0]), Y(w.b[1])); ctx.stroke(); }
    // 분기점
    const seen = new Set();
    for (const w of S.wires) for (const p of [w.a, w.b]) {
      const k = p[0] + ',' + p[1]; if (seen.has(k)) continue; seen.add(k);
      let deg = 0;
      for (const o of S.wires) { if ((o.a[0] === p[0] && o.a[1] === p[1]) || (o.b[0] === p[0] && o.b[1] === p[1])) deg++; else if (onSeg(p, o)) deg += 2; }
      for (const q of ex.pins) if (q.p[0] === p[0] && q.p[1] === p[1]) deg++;
      if (deg >= 3) { ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(X(p[0]), Y(p[1]), Math.max(2.5, view.s * 0.28), 0, 2 * Math.PI); ctx.fill(); }
    }
    for (const c of S.comps) drawComp(c, sel.has(c.id) ? copper : ink);
    // 핀: 연결 안 된 핀은 빨간 마름모
    for (const q of ex.pins) {
      const open = ex.open.includes(q), x = X(q.p[0]), y = Y(q.p[1]), r = Math.max(2.5, view.s * 0.3);
      if (open) { ctx.strokeStyle = warn; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath(); ctx.stroke(); }
    }
    // 라벨
    const fs = Math.max(9, Math.min(15, view.s * 1.1));
    ctx.font = '600 ' + fs + 'px ' + css('--font-mono'); ctx.textBaseline = 'bottom'; ctx.textAlign = 'left';
    for (const l of S.labels) { ctx.fillStyle = sel.has(l.id) ? copper : css('--s1'); ctx.fillText(l.name, X(l.x) + 3, Y(l.y) - 3); ctx.fillRect(X(l.x) - 2, Y(l.y) - 2, 4, 4); }
    // DC 주석
    if (annot && RES && RES.dc) {
      ctx.font = fs + 'px ' + css('--font-mono'); ctx.fillStyle = css('--s2'); ctx.textBaseline = 'top';
      RES.pos.forEach((p, i) => { if (i > 0 && p && i < RES.dc.v.length) ctx.fillText(fmtEng(RES.dc.v[i], 'V'), X(p[0]) + 4, Y(p[1]) + 3); });
    }
    // 진행 중인 명령
    if (mode.t === 'place') drawComp(Object.assign({}, mode.c, { x: cur[0], y: cur[1] }), copper, true);
    if (mode.t === 'paste') { for (const c of mode.items.comps) drawComp(Object.assign({}, c, { x: c.x + cur[0], y: c.y + cur[1] }), copper, true); ctx.strokeStyle = copper; ctx.globalAlpha = 0.55; ctx.lineWidth = 1.8; for (const w of mode.items.wires) { ctx.beginPath(); ctx.moveTo(X(w.a[0] + cur[0]), Y(w.a[1] + cur[1])); ctx.lineTo(X(w.b[0] + cur[0]), Y(w.b[1] + cur[1])); ctx.stroke(); } ctx.globalAlpha = 1; }
    if (mode.t === 'wire') {
      ctx.strokeStyle = copper; ctx.lineWidth = 1.8; ctx.setLineDash([5, 4]);
      if (mode.last) { ctx.beginPath(); ctx.moveTo(X(mode.last[0]), Y(mode.last[1])); ctx.lineTo(X(cur[0]), Y(mode.last[1])); ctx.lineTo(X(cur[0]), Y(cur[1])); ctx.stroke(); }
      ctx.setLineDash([]); ctx.strokeRect(X(cur[0]) - 4, Y(cur[1]) - 4, 8, 8);
    }
    if (mode.t === 'label' || mode.t === 'movetext') { ctx.strokeStyle = copper; ctx.lineWidth = 1.5; ctx.strokeRect(X(cur[0]) - 4, Y(cur[1]) - 4, 8, 8); }
    if ((mode.t === 'box' || mode.t === 'zoombox') && mode.b) { ctx.strokeStyle = copper; ctx.setLineDash([4, 3]); ctx.lineWidth = 1; ctx.strokeRect(X(mode.a[0]), Y(mode.a[1]), (mode.b[0] - mode.a[0]) * view.s, (mode.b[1] - mode.a[1]) * view.s); ctx.setLineDash([]); }
    const xy = $('#sch-xy'); if (xy) xy.textContent = cur[0] + ', ' + cur[1] + '   ·   소자 ' + S.comps.length + ' · 배선 ' + S.wires.length + (ex.open.length ? '   ·   열린 핀 ' + ex.open.length : '');
    prompt();
  }
  const COARSE = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  function prompt() {
    const el = $('#sch-prompt'); if (!el) return;
    const P = {
      idle: COARSE ? 'Select: 소자를 눌러 선택 · 끌어서 이동 · 빈 곳을 끌면 화면 이동 · 두 번 누르면 파라미터 편집' : 'Select: 소자를 클릭해 선택 · 끌어서 이동 · 두 번 클릭하면 파라미터 편집',
      place: '소자 놓을 위치를 클릭하세요 — ' + (mode.c ? mode.c.type : '') + ' (회전 ' + (keysOf('rotate').join(' 또는 ') || 'Edit > Rotate') + ', 끝내기 Esc)',
      wire: mode.last ? '다음 꼭짓점 또는 핀을 클릭 — 핀·배선에 닿으면 끝납니다 (자유 끝점은 두 번 클릭, 끝내기 Esc)' : 'Wire: 시작할 핀이나 지점을 클릭하세요',
      label: '라벨 "' + (mode.name || '') + '" 을 붙일 배선이나 핀을 클릭하세요',
      move: '옮길 위치를 클릭하세요', paste: '붙여 넣을 위치를 클릭하세요',
      movetext: mode.c ? '글자를 놓을 위치를 클릭하세요' : 'Move Component Text: 글자를 옮길 소자를 클릭하세요',
      zoom: 'Zoom Area: 확대할 영역을 끌어서 지정하세요', zoombox: 'Zoom Area: 확대할 영역을 끌어서 지정하세요', box: '끌어서 영역 선택', drag: '이동 중', pan: '화면 이동 중'
    };
    el.textContent = mode.hint || P[mode.t] || '';
  }

  /* ───────── 찾기 ───────── */
  function hit(g) {
    for (const l of S.labels) if (Math.abs(g[0] - l.x) < 1.6 && g[1] > l.y - 1.4 && g[1] < l.y + 0.4 && g[0] > l.x - 0.4) return l;
    for (let i = S.comps.length - 1; i >= 0; i--) { const b = bbOf(S.comps[i]); if (g[0] >= b[0] - 0.3 && g[0] <= b[2] + 0.3 && g[1] >= b[1] - 0.3 && g[1] <= b[3] + 0.3) return S.comps[i]; }
    for (const w of S.wires) {
      const dx = w.b[0] - w.a[0], dy = w.b[1] - w.a[1], len2 = dx * dx + dy * dy || 1;
      let t = ((g[0] - w.a[0]) * dx + (g[1] - w.a[1]) * dy) / len2; t = Math.max(0, Math.min(1, t));
      if (Math.hypot(g[0] - w.a[0] - t * dx, g[1] - w.a[1] - t * dy) < 0.45) return w;
    }
    return null;
  }
  const isConn = (p) => extract().pins.some((q) => q.p[0] === p[0] && q.p[1] === p[1]) || S.wires.some((w) => onSeg(p, w));

  /* ───────── 명령 실행 ───────── */
  function setMode(m) { mode = m; cv.style.cursor = m.t === 'idle' ? 'default' : 'crosshair'; draw(); }
  function startPlace(type, via) {
    if (!DEF[type]) return;
    STAT.n['place:' + via] = (STAT.n['place:' + via] || 0) + 1;
    const h = $('#sch-hist'); if (h) h.value = type;
    setMode({ t: 'place', c: newComp(type, cur[0], cur[1], 0, false) });
    cv.focus({ preventScroll: true });
  }
  function addWireSeg(a, b) { if (a[0] === b[0] && a[1] === b[1]) return; S.wires.push({ id: S.nid++, a: a.slice(), b: b.slice() }); }
  function selectionItems() {
    return { comps: S.comps.filter((c) => sel.has(c.id)), wires: S.wires.filter((w) => sel.has(w.id)), labels: S.labels.filter((l) => sel.has(l.id)) };
  }
  function transformSel(fn) {
    if (mode.t === 'place') { fn(mode.c, 0, 0, true); draw(); return true; }
    const cs = selComps(); if (!cs.length) { toast('먼저 소자를 선택하세요'); return false; }
    snap();
    const cx = Math.round(cs.reduce((s, c) => s + c.x, 0) / cs.length), cy = Math.round(cs.reduce((s, c) => s + c.y, 0) / cs.length);
    for (const c of cs) fn(c, cx, cy, cs.length === 1);
    changed(); return true;
  }
  const ACT = {
    new() { const had = S.comps.length > 0; snap(); if (had) toast('새 회로도 — 이전 회로는 Ctrl+Z로 되돌릴 수 있습니다'); S = blank(); sel = new Set(); RES = null; view = { s: 10, ox: 60, oy: 60 }; $('#sch-dds').innerHTML = '<p class="cap">아직 결과가 없습니다. 컨트롤러를 놓고 F7을 누르세요.</p>'; log(['']); changed(true); },
    save() { STORE.set('sch', S); toast('이 브라우저에 저장했습니다'); },
    undo() { if (!undoStack.length) return toast('되돌릴 작업이 없습니다'); redoStack.push(JSON.stringify(S)); restore(undoStack.pop()); },
    redo() { if (!redoStack.length) return toast('다시 실행할 작업이 없습니다'); undoStack.push(JSON.stringify(S)); restore(redoStack.pop()); },
    end() { closeMenus(); setMode({ t: 'idle' }); },
    del() { if (!sel.size) return toast('먼저 지울 대상을 선택하세요'); snap(); S.comps = S.comps.filter((c) => !sel.has(c.id)); S.wires = S.wires.filter((w) => !sel.has(w.id)); S.labels = S.labels.filter((l) => !sel.has(l.id)); sel = new Set(); changed(); },
    copy() { if (!sel.size) return toast('먼저 복사할 대상을 선택하세요'); clip = JSON.stringify(selectionItems()); toast('복사했습니다 — ' + (KEYS.paste || 'Edit > Paste') + ' 로 붙여 넣기'); },
    cut() { if (!sel.size) return; ACT.copy(); ACT.del(); },
    paste() {
      if (!clip) return toast('복사한 내용이 없습니다');
      const it = JSON.parse(clip), xs = [], ys = [];
      it.comps.forEach((c) => { xs.push(c.x); ys.push(c.y); }); it.wires.forEach((w) => { xs.push(w.a[0], w.b[0]); ys.push(w.a[1], w.b[1]); }); it.labels.forEach((l) => { xs.push(l.x); ys.push(l.y); });
      const ox = Math.round(Math.min(...xs)), oy = Math.round(Math.min(...ys));
      it.comps.forEach((c) => { c.x -= ox; c.y -= oy; }); it.wires.forEach((w) => { w.a[0] -= ox; w.b[0] -= ox; w.a[1] -= oy; w.b[1] -= oy; }); it.labels.forEach((l) => { l.x -= ox; l.y -= oy; });
      setMode({ t: 'paste', items: it });
    },
    rotate() { transformSel((c, cx, cy, solo) => { if (!solo) { const dx = c.x - cx, dy = c.y - cy; c.x = cx - dy; c.y = cy + dx; } c.rot = (c.rot + 1) & 3; }); },
    mirx() { transformSel((c, cx, cy, solo) => { if (!solo) c.y = 2 * cy - c.y; c.mir = !c.mir; c.rot = (c.rot + 2) & 3; }); },
    miry() { transformSel((c, cx, cy, solo) => { if (!solo) c.x = 2 * cx - c.x; c.mir = !c.mir; }); },
    move() { if (!sel.size) return toast('먼저 옮길 대상을 선택하세요'); beginDrag(cur, true); },
    movetext() { setMode({ t: 'movetext', c: null }); },
    params() { const cs = selComps(); if (cs.length !== 1) return toast('파라미터를 고칠 소자를 하나만 선택하세요'); paramDialog(cs[0]); },
    deact() { const cs = selComps(); if (!cs.length) return toast('먼저 소자를 선택하세요'); snap(); cs.forEach((c) => { c.off = !c.off; }); changed(); },
    selall() { sel = new Set([...S.comps, ...S.wires, ...S.labels].map((o) => o.id)); draw(); renderTune(); },
    desel() { sel = new Set(); draw(); renderTune(); },
    viewall() {
      const xs = [], ys = [];
      S.comps.forEach((c) => { const b = bbOf(c), tp = textPos(c), tl = textOf(c); xs.push(b[0], b[2], tp[0] + Math.max(0, ...tl.map((t) => t.length)) * 0.66); ys.push(b[1], b[3], tp[1] + tl.length * 1.3); }); S.wires.forEach((w) => { xs.push(w.a[0], w.b[0]); ys.push(w.a[1], w.b[1]); });
      if (!xs.length) { view = { s: 10, ox: 60, oy: 60 }; return draw(); }
      const x0 = Math.min(...xs) - 2, x1 = Math.max(...xs) + 2, y0 = Math.min(...ys) - 3, y1 = Math.max(...ys) + 2;
      // 좁은 캔버스(휴대폰)에서는 글자가 읽히는 배율(격자 8 px) 아래로 줄이지 않는다. 그래서 다 안 들어오면 왼쪽 위부터 보이고 나머지는 끌어서 본다.
      const W = cv.clientWidth, H = cv.clientHeight;
      view.s = Math.max(W < 700 ? 8 : 4, Math.min(22, Math.min(W / (x1 - x0), H / (y1 - y0))));
      view.ox = (x1 - x0) * view.s > W ? -x0 * view.s : (W - (x0 + x1) * view.s) / 2;
      view.oy = (y1 - y0) * view.s > H ? -y0 * view.s : (H - (y0 + y1) * view.s) / 2; draw();
    },
    zoomin() { zoomAt(cv.clientWidth / 2, cv.clientHeight / 2, 2); }, zoomout() { zoomAt(cv.clientWidth / 2, cv.clientHeight / 2, 0.5); },
    zoomarea() { setMode({ t: 'zoom' }); },
    grid() { showGrid = !showGrid; draw(); },
    wire() { setMode({ t: 'wire', last: null }); },
    gnd() { startPlace('GROUND', 'cmd'); }, var() { startPlace('VAR', 'cmd'); },
    label() {
      dialog('<h3>Wire/Pin Label</h3><p class="cap">배선에 이름을 붙이면 그 노드 전압이 결과 데이터에 그 이름으로 나옵니다. 같은 이름끼리는 선 없이도 연결됩니다.</p><label class="dfld">Net name<input type="text" id="dlg-name" value="Vout" autocomplete="off"></label>', () => {
        const n = $('#dlg-name').value.trim(); if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) { toast('이름은 영문자로 시작하고 영문·숫자·_ 만 씁니다'); return false; }
        setMode({ t: 'label', name: n }); return true;
      });
    },
    sim() { simulate('user'); const el = $('#sch-dds'); if (el && RES && el.getBoundingClientRect().top > window.innerHeight - 80) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); },
    tune() { tuneOn = !tuneOn; renderTune(); if (tuneOn && !RES) simulate('user'); },
    annot() { annot = !annot; if (annot && !(RES && RES.dc)) toast('DC 컨트롤러를 놓고 해석하면 노드 전압이 표시됩니다'); draw(); },
    check() {
      const ex = extract(), msg = [];
      if (!ex.hasGnd) msg.push('접지(GROUND)가 없습니다.');
      if (ex.open.length) msg.push('연결되지 않은 핀 ' + ex.open.length + '개: ' + ex.open.map((q) => (q.c.name || q.c.type) + '.' + (q.i + 1)).join(', '));
      if (!S.comps.some((c) => DEF[c.type].ctrl && !c.off)) msg.push('시뮬레이션 컨트롤러가 없습니다.');
      try { buildNet(); } catch (e) { msg.push(e.message); }
      log(['Check Design', ''].concat(msg.length ? msg : ['문제를 찾지 못했습니다.'])); toast(msg.length ? '점검 결과 ' + msg.length + '건 — Simulation Status 참고' : '문제를 찾지 못했습니다');
    },
    hotkeys() { hotkeyDialog(); },
    dds() { const el = $('#sch-dds'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
    help() { const el = $('#sch-help'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  };
  function exec(id, via) {
    if (!ACT[id]) return;
    STAT[via] = STAT[via] || {}; STAT[via][id] = (STAT[via][id] || 0) + 1;
    ACT[id]();
    if (via !== 'key' && keysOf(id).length && id !== 'hotkeys') { mode.hint = CMD[id].t + ' — 단축키 ' + keysOf(id).join(' 또는 '); prompt(); mode.hint = null; }
    checkTasks();
  }
  function zoomAt(px, py, f) { const g = toGrid(px, py); view.s = Math.max(3, Math.min(40, view.s * f)); view.ox = px - g[0] * view.s; view.oy = py - g[1] * view.s; draw(); }

  /* ───────── 포인터 ───────── */
  function beginDrag(g, click) {
    const it = selectionItems(), att = [];
    const pinPts = []; it.comps.forEach((c) => pinsOf(c).forEach((p) => pinPts.push(p)));
    for (const w of S.wires) if (!sel.has(w.id)) for (const e of ['a', 'b']) if (pinPts.some((p) => p[0] === w[e][0] && p[1] === w[e][1])) att.push({ w, e, o: w[e].slice() });
    for (const l of S.labels) if (!sel.has(l.id) && pinPts.some((p) => p[0] === l.x && p[1] === l.y)) it.labels.push(l);
    setMode({ t: click ? 'move' : 'drag', g0: g.slice(), it, att, orig: { c: it.comps.map((c) => [c.x, c.y]), w: it.wires.map((w) => [w.a.slice(), w.b.slice()]), l: it.labels.map((l) => [l.x, l.y]) }, before: JSON.stringify(S), moved: false });
  }
  function applyDrag(g) {
    const dx = g[0] - mode.g0[0], dy = g[1] - mode.g0[1], o = mode.orig;
    if (dx || dy) mode.moved = true;
    mode.it.comps.forEach((c, i) => { c.x = o.c[i][0] + dx; c.y = o.c[i][1] + dy; });
    mode.it.wires.forEach((w, i) => { w.a = [o.w[i][0][0] + dx, o.w[i][0][1] + dy]; w.b = [o.w[i][1][0] + dx, o.w[i][1][1] + dy]; });
    mode.it.labels.forEach((l, i) => { l.x = o.l[i][0] + dx; l.y = o.l[i][1] + dy; });
    mode.att.forEach((a) => { a.w[a.e] = [a.o[0] + dx, a.o[1] + dy]; });
  }
  function endDrag() {
    if (mode.moved) { undoStack.push(mode.before); redoStack = []; S.wires = S.wires.filter((w) => w.a[0] !== w.b[0] || w.a[1] !== w.b[1]); }
    const moved = mode.moved; mode = { t: 'idle' }; cv.style.cursor = 'default';
    if (moved) changed(); else draw();
    renderTune();
  }
  function capture(e) { try { cv.setPointerCapture(e.pointerId); } catch (x) { /* 합성 이벤트 */ } }
  function pos(e) { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  function onDown(e) {
    cv.focus({ preventScroll: true }); closeMenus();
    const p = pos(e), gf = toGrid(p[0], p[1]), g = [Math.round(gf[0]), Math.round(gf[1])];
    cur = g;
    if (e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey)) {
      if (e.button === 2 && mode.t !== 'idle') { exec('end', 'tool'); return; }
      mode = { t: 'pan', p0: p, o0: [view.ox, view.oy], prev: mode }; capture(e); return;
    }
    if (e.button !== 0) return;
    capture(e);
    switch (mode.t) {
      case 'place': { snap(); const c = mode.c; c.x = g[0]; c.y = g[1]; S.comps.push(c); mode.c = newComp(c.type, g[0], g[1], c.rot, c.mir); changed(); break; }
      case 'paste': {
        snap(); sel = new Set();
        for (const c of mode.items.comps) { const n = newComp(c.type, c.x + g[0], c.y + g[1], c.rot, c.mir, c.p); if (c.off) n.off = true; S.comps.push(n); sel.add(n.id); }
        for (const w of mode.items.wires) { const id = S.nid++; S.wires.push({ id, a: [w.a[0] + g[0], w.a[1] + g[1]], b: [w.b[0] + g[0], w.b[1] + g[1]] }); sel.add(id); }
        for (const l of mode.items.labels) S.labels.push({ id: S.nid++, x: l.x + g[0], y: l.y + g[1], name: l.name });
        mode = { t: 'idle' }; cv.style.cursor = 'default'; changed(); break;
      }
      case 'wire': {
        if (!mode.last) { mode.last = g; mode.snapped = false; draw(); break; }
        if (g[0] === mode.last[0] && g[1] === mode.last[1]) { mode.last = null; draw(); break; }
        const hitConn = isConn(g);
        if (!mode.snapped) { snap(); mode.snapped = true; }
        if (g[0] !== mode.last[0] && g[1] !== mode.last[1]) { addWireSeg(mode.last, [g[0], mode.last[1]]); addWireSeg([g[0], mode.last[1]], g); } else addWireSeg(mode.last, g);
        mode.last = hitConn ? null : g; if (hitConn) mode.snapped = false;
        STAT.n.wire = (STAT.n.wire || 0) + 1;
        changed(); break;
      }
      case 'label': {
        if (!isConn(g)) { toast('배선이나 핀 위를 클릭하세요'); break; }
        snap(); S.labels = S.labels.filter((l) => !(l.x === g[0] && l.y === g[1])); S.labels.push({ id: S.nid++, x: g[0], y: g[1], name: mode.name });
        mode = { t: 'idle' }; cv.style.cursor = 'default'; changed(); break;
      }
      case 'movetext': {
        if (!mode.c) { const h = hit(gf); if (h && h.type) { mode.c = h; mode.base = textPos(Object.assign({}, h, { tx: 0, ty: 0 })); draw(); } break; }
        snap(); mode.c.tx = gf[0] - mode.base[0]; mode.c.ty = gf[1] - mode.base[1]; STAT.n.movetext = (STAT.n.movetext || 0) + 1; mode = { t: 'idle' }; cv.style.cursor = 'default'; changed(true); break;
      }
      case 'move': applyDrag(g); endDrag(); break;
      case 'zoom': mode = { t: 'zoombox', a: gf, b: null }; break;
      default: {
        const h = hit(gf);
        if (h) {
          if (e.shiftKey) { if (sel.has(h.id)) sel.delete(h.id); else sel.add(h.id); draw(); break; }
          if (!sel.has(h.id)) sel = new Set([h.id]);
          beginDrag(g, false);
        } else if (e.pointerType === 'touch') { sel = new Set(); renderTune(); mode = { t: 'pan', p0: p, o0: [view.ox, view.oy], prev: { t: 'idle' } }; draw(); }
        else { if (!e.shiftKey) sel = new Set(); mode = { t: 'box', a: gf, b: null, add: e.shiftKey }; draw(); }
      }
    }
  }
  function onMove(e) {
    const p = pos(e), gf = toGrid(p[0], p[1]), g = [Math.round(gf[0]), Math.round(gf[1])];
    if (mode.t === 'pan') { view.ox = mode.o0[0] + p[0] - mode.p0[0]; view.oy = mode.o0[1] + p[1] - mode.p0[1]; draw(); return; }
    const same = g[0] === cur[0] && g[1] === cur[1]; cur = g;
    if (mode.t === 'drag' && e.buttons) { applyDrag(g); draw(); return; }
    if (mode.t === 'move') { applyDrag(g); draw(); return; }
    if (mode.t === 'box' || mode.t === 'zoombox') { mode.b = gf; draw(); return; }
    if (!same || mode.t === 'movetext') draw();
  }
  function onUp(e) {
    if (mode.t === 'pan') { mode = mode.prev || { t: 'idle' }; draw(); return; }
    if (mode.t === 'drag') { endDrag(); return; }
    if (mode.t === 'box') {
      if (mode.b) { const x0 = Math.min(mode.a[0], mode.b[0]), x1 = Math.max(mode.a[0], mode.b[0]), y0 = Math.min(mode.a[1], mode.b[1]), y1 = Math.max(mode.a[1], mode.b[1]);
        for (const c of S.comps) { const b = bbOf(c); if (b[0] >= x0 && b[2] <= x1 && b[1] >= y0 && b[3] <= y1) sel.add(c.id); }
        for (const w of S.wires) if (Math.min(w.a[0], w.b[0]) >= x0 && Math.max(w.a[0], w.b[0]) <= x1 && Math.min(w.a[1], w.b[1]) >= y0 && Math.max(w.a[1], w.b[1]) <= y1) sel.add(w.id);
        for (const l of S.labels) if (l.x >= x0 && l.x <= x1 && l.y >= y0 && l.y <= y1) sel.add(l.id); }
      mode = { t: 'idle' }; draw(); renderTune(); return;
    }
    if (mode.t === 'zoombox') {
      if (mode.b && Math.abs(mode.b[0] - mode.a[0]) > 1 && Math.abs(mode.b[1] - mode.a[1]) > 1) {
        const x0 = Math.min(mode.a[0], mode.b[0]), x1 = Math.max(mode.a[0], mode.b[0]), y0 = Math.min(mode.a[1], mode.b[1]), y1 = Math.max(mode.a[1], mode.b[1]);
        view.s = Math.max(3, Math.min(40, Math.min(cv.clientWidth / (x1 - x0), cv.clientHeight / (y1 - y0)))); view.ox = (cv.clientWidth - (x0 + x1) * view.s) / 2; view.oy = (cv.clientHeight - (y0 + y1) * view.s) / 2;
        STAT.n.zoomarea = (STAT.n.zoomarea || 0) + 1;
      }
      mode = { t: 'idle' }; cv.style.cursor = 'default'; draw(); checkTasks(); return;
    }
    renderTune();
  }
  function onDbl(e) {
    const p = pos(e), gf = toGrid(p[0], p[1]);
    if (mode.t === 'wire') { mode.last = null; draw(); return; }
    if (mode.t !== 'idle') return;
    const h = hit(gf);
    if (h && h.type) { sel = new Set([h.id]); STAT.n.dbl = (STAT.n.dbl || 0) + 1; paramDialog(h); }
    else if (h && h.name && !h.a) { sel = new Set([h.id]); draw(); dialog('<h3>Wire/Pin Label</h3><label class="dfld">Net name<input type="text" id="dlg-name" value="' + esc(h.name) + '" autocomplete="off"></label>', () => { const n = $('#dlg-name').value.trim(); if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) { toast('이름은 영문자로 시작하고 영문·숫자·_ 만 씁니다'); return false; } snap(); h.name = n; changed(); return true; }); }
  }

  /* ───────── 대화 상자 ───────── */
  let dlgOk = null, keyCapture = null;
  function dialog(html, ok, wide) {
    const w = $('#sch-dlg'); dlgOk = ok;
    w.innerHTML = '<div class="dlg' + (wide ? ' wide' : '') + '" role="dialog" aria-modal="true">' + html + '<div class="dlgbtn"><button type="button" class="run" id="dlg-ok">OK</button><button type="button" class="ghost" id="dlg-cancel">Cancel</button></div></div>';
    w.hidden = false;
    const f = $('input, textarea, select', w); if (f) { f.focus(); if (f.select) f.select(); }
    $('#dlg-ok').onclick = () => { if (!dlgOk || dlgOk() !== false) closeDialog(); };
    $('#dlg-cancel').onclick = closeDialog;
  }
  function closeDialog() { keyCapture = null; const w = $('#sch-dlg'); w.hidden = true; w.innerHTML = ''; dlgOk = null; if (cv) cv.focus({ preventScroll: true }); }
  function paramDialog(c) {
    const d = DEF[c.type];
    if (c.type === 'GROUND') return toast('GROUND에는 파라미터가 없습니다');
    let h = '<h3>Edit Instance Parameters</h3><p class="cap">' + esc(c.type) + ' — ' + esc(d.desc) + '</p><label class="dfld">Instance Name<input type="text" id="dlg-inst" value="' + esc(c.name) + '" autocomplete="off"></label>';
    for (const q of d.params) {
      const v = c.p[q[0]];
      if (q[2] === 'text') h += '<label class="dfld col">' + (c.type === 'VAR' ? 'Variable or Equation (한 줄에 하나: 이름=값)' : q[0]) + '<textarea data-p="' + q[0] + '" rows="5" spellcheck="false">' + esc(v) + '</textarea></label>';
      else if (q[2] === 'enum') h += '<label class="dfld">' + q[0] + '<select data-p="' + q[0] + '">' + q[3].map((o) => '<option' + (o === v ? ' selected' : '') + '>' + o + '</option>').join('') + '</select></label>';
      else h += '<label class="dfld">' + q[0] + '<input type="text" data-p="' + q[0] + '" value="' + esc(v) + '" autocomplete="off" spellcheck="false"></label>';
    }
    const isW = c.type === 'MLIN' || c.type === 'SLIN'; // 폭을 고치는 동안 그 폭의 Z0 를 바로 보여 준다
    if (isW) h += '<p class="cap" id="dlg-z0"></p>';
    if (c.type === 'S2P') h += '<p class="cap">' + SNPFILES.map((x) => '<b>' + esc(x[0]) + '</b> — ' + esc(x[1])).join('<br>') + '<br>내 파일을 쓰려면 실습실 2에서 소자 종류를 “S-파라미터 파일 (.s2p)”로 바꿔 파일을 넣은 뒤 여기서 lab2_channel.s2p를 고르세요. ADS의 S2P는 File 칸에 파일 경로를 직접 적습니다.</p>';
    if (c.type === 'ItPulse' || c.type === 'ItPWL') h += '<p class="cap">전류는 기호의 화살표 방향으로 흐릅니다. 전원 레일에서 전류를 끌어 쓰는 부하로 쓰려면 화살표가 접지를 향하도록 돌려 놓으세요.</p>';
    h += '<p class="cap">값에는 단위를 붙일 수 있습니다: 50 Ohm, 1 kOhm, 2.2 pF, 10 nH, 1 GHz, 100 psec, 5 mm, 35 um. VAR에 정의한 변수와 수식(예: Rs*2)도 됩니다.' + (c.type === 'AC' ? ' Sweep=Log 이면 Dec(디케이드당 점 수)를, Linear 이면 Step을 씁니다.' : '') + '</p>';
    dialog(h, () => {
      const name = $('#dlg-inst').value.trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) { toast('Instance Name은 영문자로 시작해야 합니다'); return false; }
      if (S.comps.some((k) => k !== c && k.name === name)) { toast('같은 이름의 소자가 이미 있습니다'); return false; }
      snap(); c.name = name;
      $$('#sch-dlg [data-p]').forEach((el) => { c.p[el.dataset.p] = el.value.trim() || c.p[el.dataset.p]; });
      STAT.n.edit = (STAT.n.edit || 0) + 1;
      changed(); renderTune(); return true;
    });
    if (isW) {
      const show = () => {
        const q = Object.assign({}, c, { p: Object.assign({}, c.p) }), el = $('#dlg-z0'); if (!el) return;
        $$('#sch-dlg [data-p]').forEach((k) => { q.p[k.dataset.p] = k.value.trim(); });
        const z = lineZ(q);
        el.innerHTML = z ? '이 폭의 특성 임피던스 <b>Z0 = ' + z.toFixed(1) + ' Ω</b> (기판 값과 W로 계산)' : 'Z0를 계산할 수 없습니다. W 값과 기판(' + SUBOF[c.type] + ')을 확인하세요.';
      };
      $$('#sch-dlg [data-p]').forEach((k) => k.addEventListener('input', show)); show();
    }
  }
  function hotkeyDialog() {
    let capture = null;
    const rows = () => Object.keys(CMD).filter((id) => ACT[id]).map((id) => '<tr><td>' + esc(CMD[id].path) + ' &gt; ' + esc(CMD[id].t) + '</td><td>' + (KEYS[id] ? '<kbd>' + esc(KEYS[id]) + '</kbd>' : '<span class="cap">없음</span>') + (altOf(id) ? ' <kbd>' + esc(altOf(id)) + '</kbd>' : '') + '</td><td class="src">' + (KEYS[id] && KEYS[id] === CMD[id].k ? SRCNAME[CMD[id].src] : KEYS[id] ? '내가 지정' : '') + (altOf(id) ? (KEYS[id] ? ' · ' : '') + '보조 키는 연습장 지정' : '') + '</td><td><button type="button" class="ghost" data-set="' + id + '">' + (capture === id ? '키를 누르세요…' : '지정') + '</button></td></tr>').join('');
    const body = () => '<h3>Hot Key/Toolbar Configuration</h3><p class="cap">ADS의 Tools &gt; Hot Key/Toolbar Configuration과 같은 일을 합니다. “지정”을 누른 뒤 원하는 키 조합을 누르세요. 이미 다른 명령이 쓰던 키면 그쪽에서는 지워집니다(ADS도 경고 없이 바꿉니다). 브라우저가 가로채는 Ctrl+W · Ctrl+N · Ctrl+T는 쓸 수 없어, 배선 같은 명령은 한 글자 키로 정해 두었습니다. <b>Ctrl+R</b>과 <b>F5</b>는 브라우저의 새로고침 키이기도 합니다. 이 연습장 화면에서는 이 두 키로 새로고침되지 않게 해 두었고(명령을 다른 키로 옮겨도 마찬가지입니다), 브라우저나 앱에 따라 막지 못할 수 있어 보조 키 <b>Shift+R</b>(Rotate) · <b>Shift+T</b>(Move Component Text)도 함께 받습니다. 보조 키는 이 연습장에서 정한 키입니다. 내 ADS의 실제 키는 각 메뉴 항목 오른쪽에 표시되니 그에 맞춰 바꿔 연습하세요.</p><div class="tablewrap hk"><table class="data"><tr><th>명령</th><th>키</th><th>출처</th><th></th></tr>' + rows() + '</table></div><p><button type="button" class="ghost" id="hk-reset">기본값으로 되돌리기</button></p>';
    const paint = () => { const d = $('#sch-dlg .dlg'); const btn = $('.dlgbtn', d); d.innerHTML = body(); d.appendChild(btn); bind(); };
    const bind = () => {
      $$('#sch-dlg [data-set]').forEach((b) => { b.onclick = () => { capture = b.dataset.set; keyCapture = onKey; paint(); }; });
      $('#hk-reset').onclick = () => { STORE.set('schKeys', null); loadKeys(); capture = null; paint(); buildMenus(); };
    };
    const onKey = (k) => {
      if (k !== 'Esc') { for (const id in KEYS) if (KEYS[id] === k) KEYS[id] = ''; KEYS[capture] = k; STORE.set('schKeys', KEYS); STAT.n.hotkey = (STAT.n.hotkey || 0) + 1; }
      capture = null; keyCapture = null; paint(); buildMenus(); checkTasks();
    };
    dialog(body(), () => { buildMenus(); return true; }, true);
    bind();
  }

  /* ───────── 튜닝 ───────── */
  function renderTune() {
    const host = $('#sch-tune'); if (!host) return;
    if (!tuneOn) { host.hidden = true; host.innerHTML = ''; return; }
    host.hidden = false;
    const cs = selComps().filter((c) => !DEF[c.type].ctrl && DEF[c.type].params.length);
    let h = '<div class="tunehead"><b>Tune Parameters</b><span class="cap">소자를 선택하고 슬라이더를 움직이면 바로 다시 해석합니다.</span><button type="button" class="ghost" id="tune-close">닫기</button></div>';
    if (!cs.length) h += '<p class="cap">회로도에서 값을 바꿔 볼 소자(R, L, C, 선로 등)를 선택하세요. Shift+클릭으로 여러 개를 고를 수 있습니다.</p>';
    for (const c of cs.slice(0, 4)) for (const q of DEF[c.type].params) {
      if (q[2]) continue;
      const m = /^\s*(-?\d+\.?\d*(?:[eE][-+]?\d+)?)\s*([A-Za-zµ]*)\s*$/.exec(c.p[q[0]]); if (!m) continue;
      const v = parseFloat(m[1]); if (!(v > 0) || q[0] === 'Num') continue;
      h += '<label class="tunerow"><span>' + esc(c.name + '.' + q[0]) + '</span><input type="range" min="-1" max="1" step="0.01" value="0" data-c="' + c.id + '" data-k="' + q[0] + '" data-v="' + v + '" data-u="' + esc(m[2]) + '"><output>' + esc(c.p[q[0]]) + '</output></label>';
    }
    host.innerHTML = h;
    $('#tune-close').onclick = () => { tuneOn = false; renderTune(); };
    let first = true;
    $$('input[type=range]', host).forEach((el) => {
      el.oninput = () => {
        const c = byId(+el.dataset.c); if (!c) return;
        if (first) { snap(); first = false; }
        const nv = parseFloat(el.dataset.v) * Math.pow(5, parseFloat(el.value));
        c.p[el.dataset.k] = PLOT.trim(nv, 3) + (el.dataset.u ? ' ' + el.dataset.u : '');
        el.parentNode.querySelector('output').textContent = c.p[el.dataset.k];
        STAT.n.tune = (STAT.n.tune || 0) + 1;
        clearTimeout(dirtyTimer); dirtyTimer = setTimeout(() => STORE.set('sch', S), 250);
        simulate('auto');
      };
    });
  }

  /* ───────── 메뉴 · 툴바 · 팔레트 ───────── */
  function closeMenus() { $$('#sch-menu .mopen').forEach((m) => m.classList.remove('mopen')); }
  function buildMenus() {
    const bar = $('#sch-menu'); if (!bar) return;
    bar.innerHTML = MENUS.map((m) => '<div class="mtop"><button type="button" class="mbtn" aria-haspopup="true">' + m[0] + '</button><div class="mdrop" role="menu">' + m[1].map((id) => {
      if (id === '-') return '<hr>';
      if (id[0] === '#') return '<p class="mhead">' + id.slice(1) + '</p>' + (window.SCHX ? window.SCHX.EXAMPLES.map((ex, i) => '<button type="button" role="menuitem" data-ex="' + i + '"><span>' + esc(ex.title) + '</span></button>').join('') : '');
      return '<button type="button" role="menuitem" data-cmd="' + id + '"><span>' + esc(CMD[id].t) + '</span><kbd>' + esc(keysOf(id).join(' / ')) + '</kbd></button>';
    }).join('') + '</div></div>').join('');
    $('#sch-tool').innerHTML = TOOLBAR.map((t) => t === '|' ? '<i class="tsep"></i>' : '<button type="button" class="tbtn" data-cmd="' + t[0] + '" title="' + esc(CMD[t[0]].t + (keysOf(t[0]).length ? '  (' + keysOf(t[0]).join(' / ') + ')' : '')) + '" aria-label="' + esc(CMD[t[0]].t) + '">' + t[1] + '</button>').join('') +
      '<label class="hist"><span class="sr">Component History</span><input type="text" id="sch-hist" list="sch-histlist" placeholder="Component History" autocomplete="off" spellcheck="false" title="소자 이름을 입력하고 Enter (예: R, TLIN, Term)"></label><datalist id="sch-histlist">' + Object.keys(DEF).map((k) => '<option value="' + k + '">').join('') + '</datalist>';
    $('#sch-hist').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const v = e.target.value.trim(), k = Object.keys(DEF).find((t) => t.toLowerCase() === v.toLowerCase());
      if (k) startPlace(k, 'hist'); else toast('"' + v + '" 라는 소자가 없습니다');
      checkTasks();
    });
  }
  function buildPalette(name) {
    const pal = $('#sch-pal'); if (!pal) return;
    const curName = name || (PALETTES.find((p) => p[0] === STORE.get('schPal', '')) || PALETTES[0])[0];
    STORE.set('schPal', curName);
    const items = PALETTES.find((p) => p[0] === curName)[1];
    pal.innerHTML = '<label class="sr" for="sch-pallist">Palette List</label><select id="sch-pallist" title="Palette List">' + PALETTES.map((p) => '<option' + (p[0] === curName ? ' selected' : '') + '>' + p[0] + '</option>').join('') + '</select><div class="palgrid">' +
      items.map((t) => '<button type="button" class="palbtn" data-type="' + t + '" title="' + esc(DEF[t].desc) + '"><canvas width="60" height="42" data-ico="' + t + '"></canvas><span>' + t + '</span></button>').join('') + '</div>';
    $('#sch-pallist').onchange = (e) => { STAT.n.pal = (STAT.n.pal || 0) + 1; buildPalette(e.target.value); };
    $$('canvas[data-ico]', pal).forEach((c) => {
      const t = c.dataset.ico, d = DEF[t], x = c.getContext('2d'), b = d.bb, sc = Math.min(52 / (b[2] - b[0]), 36 / (b[3] - b[1]));
      x.translate(30 - (b[0] + b[2]) / 2 * sc, 21 - (b[1] + b[3]) / 2 * sc); x.scale(sc, sc); x.lineWidth = 1.4 / sc; x.strokeStyle = css('--ink'); x.lineJoin = 'round';
      sym(x, t, d);
    });
  }

  /* ───────── 과제 ───────── */
  function taskCtx() {
    const ex = extract(); let vars = {};
    try { vars = CKT.evalVars(S.comps.filter((c) => c.type === 'VAR' && !c.off).map((c) => c.p.eq)); } catch (e) { /* 미완성 수식 */ }
    const val = (c, k) => { try { return CKT.evalExpr(c.p[k], vars); } catch (e) { return NaN; } };
    return {
      S, RES, STAT, KEYS, ex, val,
      all: (t) => S.comps.filter((c) => c.type === t && !c.off), n: (t) => S.comps.filter((c) => c.type === t && !c.off).length,
      label: (n) => S.labels.some((l) => l.name === n), open: ex.open.length, wires: S.wires.length,
      key: (id) => (STAT.key[id] || 0) > 0,
      acdb: (name, f) => { if (!RES || !RES.ac) return NaN; const i = RES.names.indexOf(name); if (i < 1) return NaN; let q = 0, best = Infinity; RES.ac.f.forEach((x, k) => { if (Math.abs(x - f) < best) { best = Math.abs(x - f); q = k; } }); if (best > f * 0.1) return NaN; return 20 * Math.log10(Math.max(Math.hypot(RES.ac.v[i].re[q], RES.ac.v[i].im[q]), 1e-10)); },
      tmin: (name) => { if (!RES || !RES.tran) return NaN; const i = RES.names.indexOf(name); if (i < 1) return NaN; let m = Infinity; for (const v of RES.tran.v[i]) if (v < m) m = v; return m; },
      fmt: (k) => DFMT[k],
      eyeJ: (name) => { if (!RES || !RES.tran) return NaN; const i = RES.names.indexOf(name), r = eyeRate(); if (i < 1 || !(r > 0) || RES.tran.t[RES.tran.t.length - 1] < 8 / r) return NaN; return eyeFold(RES.tran.t, RES.tran.v[i], 1 / r).jit; },
      eyeH: (name) => { if (!RES || !RES.tran) return NaN; const i = RES.names.indexOf(name), r = eyeRate(); if (i < 1 || !(r > 0) || RES.tran.t[RES.tran.t.length - 1] < 8 / r) return NaN; return eyeFold(RES.tran.t, RES.tran.v[i], 1 / r).h; },
      tmax: (name) => { if (!RES || !RES.tran) return NaN; const i = RES.names.indexOf(name); if (i < 1) return NaN; let m = -Infinity; for (const v of RES.tran.v[i]) if (v > m) m = v; return m; },
      tabs: (name) => { if (!RES || !RES.tran) return NaN; const i = RES.names.indexOf(name); if (i < 1) return NaN; let m = 0; for (const v of RES.tran.v[i]) if (Math.abs(v) > m) m = Math.abs(v); return m; },
      node: (kind, name) => { if (!RES || !RES[kind]) return null; const i = RES.names.indexOf(name); return i > 0 ? RES[kind].v[i] : null; },
      sdb: (i, j, f) => { if (!RES || !RES.sp) return NaN; const a = RES.sp.nums.indexOf(i), b = RES.sp.nums.indexOf(j); if (a < 0 || b < 0) return NaN; let q = 0, best = Infinity; RES.sp.f.forEach((x, k) => { if (Math.abs(x - f) < best) { best = Math.abs(x - f); q = k; } }); if (best > f * 0.06) return NaN; const z = RES.sp.S[a][b]; return 20 * Math.log10(Math.max(Math.hypot(z.re[q], z.im[q]), 1e-10)); }
    };
  }
  let curTask = 0, deep = -1, reloaded = false, reloadKeySeen = '', stepsOpen = false, exShown = null, exTaskShown = -1;
  function checkTasks() {
    const host = $('#sch-tasks'); if (!host || !window.SCHX) return;
    STORE.set('schStat', STAT);
    const T = window.SCHX.TASKS, done = STORE.get('schTasks', {}), t = T[curTask], cx = taskCtx();
    const kb = (h) => h.replace(/\{k:(\w+)\}/g, (m, id) => (keysOf(id).map((x) => '<kbd>' + esc(x) + '</kbd>').join(' 또는 ') || '(키 없음 — Hot Key 설정에서 지정)'));
    let all = true, firstOpen = -1;
    const st = t.steps.map((s, i) => { let ok = false; try { ok = !!s.ok(cx); } catch (e) { ok = false; } if (!ok) { all = false; if (firstOpen < 0) firstOpen = i; } return ok; });
    if (all && !done[t.id]) { done[t.id] = true; STORE.set('schTasks', done); toast('과제 완료: ' + t.title); document.dispatchEvent(new CustomEvent('adslab:progress')); }
    const nDone = T.filter((x) => done[x.id]).length;
    // 번호 탭: 지금 과제는 채운 색, 끝낸 과제는 초록 + 체크.
    // 회로도 위에 한 줄로 놓이는 배치(화면이 아주 넓지 않을 때)에서는 "지금 할 일" 한 단계만 크게 보이고 목표 설명 · 전체 단계는 접어 둔다.
    // 옆 단으로 놓이는 넓은 배치에서는 CSS가 전체 단계를 항상 펼치고 "지금 할 일" 상자와 펼침 버튼을 숨긴다.
    host.classList.toggle('open', stepsOpen);
    // 예제와 과제의 짝: 예제 = 완성본을 열어 보는 것, 과제 = 빈 화면에 직접 그리는 것. 과제마다 완성본이 예제에 있다(단축키 훈련은 '연습할 회로').
    // 과제 쪽에는 완성본을 예제 줄과 같은 모양의 칩으로 보이고, 화면에 예제가 열려 있으면 그것이 이 과제와 어떤 사이인지 한 줄로 알린다.
    const E = window.SCHX.EXAMPLES, scr = S.ex == null ? -1 : S.ex, pe = E[t.ex];
    const pairBtn = '<button type="button" class="exchip' + (scr === t.ex ? ' on' : '') + '" data-taskex="' + t.ex + '" title="예제 ' + (t.ex + 1) + ' ' + esc(pe.short || pe.title) + ' 열기"><b>' + (t.ex + 1) + '</b><span>' + esc(pe.short || pe.title) + '</span></button>';
    let note = '';
    if (scr >= 0) {
      const other = T.findIndex((x) => x.ex === scr && !x.drill);
      note = scr === t.ex
        ? (t.drill ? '지금 화면: <b>예제 ' + (scr + 1) + '</b> · 이 과제를 연습할 회로입니다.' : '지금 화면: 이 과제의 <b>완성본</b>(예제 ' + (scr + 1) + ')입니다. 그래서 단계가 미리 ✓ 됩니다. 직접 그리려면 ‘빈 회로도로 시작’을 누르세요.')
        : '지금 화면: <b>예제 ' + (scr + 1) + (E[scr].about ? ' ' + esc(E[scr].short) : '') + '</b> · ' + (t.drill ? '' : '과제 ' + (curTask + 1) + '의 회로가 아닙니다. ') + (other >= 0 ? '과제 ' + (other + 1) + '의 완성본입니다. <button type="button" class="ghost" data-task="' + other + '">과제 ' + (other + 1) + ' 열기</button>' : '보기용 예제라 따라 그리는 과제가 없습니다.');
      if (E[scr] && E[scr].about) note += '<br>' + kb(E[scr].about);
    }
    host.innerHTML = '<div class="taskhead"><h2>연습 과제<small>직접 그리기</small></h2><span class="tprog"><b>' + nDone + '</b> / ' + T.length + ' 완료</span></div>' +
      '<div class="tasktabs" role="group" aria-label="과제 번호">' + T.map((x, i) => '<button type="button" class="ttab' + (i === curTask ? ' on' : '') + (done[x.id] ? ' done' : '') + '" data-task="' + i + '" title="' + esc((i + 1) + '. ' + x.title) + (done[x.id] ? ' (완료)' : '') + '"' + (i === curTask ? ' aria-current="true"' : '') + '>' + (i + 1) + '</button>').join('') + '</div>' +
      '<div class="taskinfo"><h3><span class="tno">과제 ' + (curTask + 1) + '</span> ' + esc(t.title) + (done[t.id] ? ' <span class="tag ok">완료</span>' : '') + '</h3><p class="cap">' + kb(t.goal) + '</p></div>' +
      '<button type="button" class="stepstoggle" id="task-steps" aria-expanded="' + stepsOpen + '">' + (stepsOpen ? '단계 접기' : '전체 ' + t.steps.length + '단계 보기') + '</button>' +
      '<p class="taskbtn"><button type="button" class="ghost" id="task-clear">빈 회로도로 시작</button><span class="pairlab">' + (t.drill ? '연습할 회로' : '완성본') + '</span>' + pairBtn + '</p>' +
      (note ? '<p class="tasknote">' + note + '</p>' : '') +
      (all ? '<div class="nowstep fin"><span class="nowlab">모든 단계 완료</span><div>' + (curTask < T.length - 1 ? '다음 과제로 넘어가세요. <button type="button" class="ghost" data-task="' + (curTask + 1) + '">과제 ' + (curTask + 2) + ' 열기</button>' : '마지막 과제까지 마쳤습니다.') + '</div></div>'
        : '<div class="nowstep"><span class="nowlab">지금 할 일 · ' + (firstOpen + 1) + ' / ' + t.steps.length + ' 단계</span><div>' + kb(t.steps[firstOpen].t) + '</div></div>') +
      '<ol class="steps' + (stepsOpen ? '' : ' collapsed') + '">' +
      t.steps.map((s, i) => '<li class="' + (st[i] ? 'ok' : i === firstOpen ? 'now' : '') + '"><span class="ck">' + (st[i] ? '✓' : i + 1) + '</span><div>' + kb(s.t) + '</div></li>').join('') + '</ol>';
    if (exShown !== scr || exTaskShown !== curTask) renderExbar();
  }
  /* 예제 줄: 번호 + 짧은 이름 + 해석 종류. 지금 열려 있는 예제를 채운 색으로, 지금 과제의 완성본인 예제에는 "과제 n 완성본" 표시를 붙인다 */
  function renderExbar() {
    const host = $('#sch-exbar'); if (!host || !window.SCHX) return;
    const old = $('.exchips', host), keep = old ? old.scrollLeft : 0;
    exShown = S.ex == null ? -1 : S.ex; exTaskShown = curTask;
    const tk = window.SCHX.TASKS[curTask], pair = tk ? tk.ex : -1, pairText = tk ? '과제 ' + (curTask + 1) + (tk.drill ? ' 연습용' : ' 완성본') : '';
    host.innerHTML = '<h2>예제 회로<small>완성본 열어 보기</small></h2><div class="exchips">' + window.SCHX.EXAMPLES.map((ex, i) =>
      '<button type="button" class="exchip' + (i === exShown ? ' on' : '') + (i === pair ? ' pair' : '') + '" data-ex="' + i + '" title="' + esc(ex.title) + (i === pair ? ' — ' + pairText : '') + '"' + (i === exShown ? ' aria-current="true"' : '') + '><b>' + (i + 1) + '</b><span>' + esc(ex.short || ex.title) + '</span>' + (ex.kind ? '<i>' + esc(ex.kind) + '</i>' : '') + (i === pair ? '<em>' + pairText + '</em>' : '') + '</button>').join('') + '</div>';
    const row = $('.exchips', host); if (row && keep) row.scrollLeft = keep;
    revealChip();
  }
  // 좁은 화면에서는 예제 줄이 가로로 밀린다. 열린 예제의 칩이 줄 밖에 걸쳐 있으면 다 보이는 데까지만 민다(이미 보이면 그대로 둔다)
  function revealChip() {
    const row = $('#sch-exbar .exchips'), chip = $('#sch-exbar .exchip.on');
    if (!row || !chip || row.scrollWidth <= row.clientWidth + 1) return;
    const rr = row.getBoundingClientRect(), cr = chip.getBoundingClientRect(), pad = 16;
    if (cr.left < rr.left + pad) row.scrollLeft += cr.left - rr.left - pad;
    else if (cr.right > rr.right - pad) row.scrollLeft += cr.right - rr.right + pad;
  }
  function loadExample(i) {
    const ex = window.SCHX.EXAMPLES[i]; if (!ex) return;
    snap(); S = blank(); sel = new Set(); RES = null; DEYE.rate = 0; DFMT.tran = ex.eye ? 'eye' : 'time';
    ex.build({ add: (type, x, y, rot, p, name) => { const c = newComp(type, x, y, rot || 0, false, p); if (name) c.name = name; S.comps.push(c); return c; }, wire: (...pts) => { for (let k = 0; k + 3 < pts.length; k += 2) addWireSeg([pts[k], pts[k + 1]], [pts[k + 2], pts[k + 3]]); }, label: (x, y, name) => S.labels.push({ id: S.nid++, x, y, name }) });
    S.ex = i; mode = { t: 'idle' }; changed(true); ACT.viewall(); simulate('user'); toast('예제: ' + ex.title);
  }

  /* ───────── 초기화 ───────── */
  function active() { const v = $('#view-sch'); return v && !v.hidden; }
  function init() {
    cv = $('#sch-cv'); if (!cv) return;
    loadKeys();
    const saved = STORE.get('sch', null); if (saved && saved.comps) S = saved;
    // 브라우저나 앱이 Ctrl+R · F5 를 페이지보다 먼저 가져가면 새로고침을 막을 수 없다. 그때도 잃는 것이 없도록
    // 떠나기 직전에 마지막 변경까지 저장하고(자동 저장은 0.25초 늦게 돈다), 돌아오면 보조 키를 알려 준다.
    window.addEventListener('pagehide', () => { clearTimeout(dirtyTimer); STORE.set('sch', S); });
    const nav = window.performance && performance.getEntriesByType ? performance.getEntriesByType('navigation')[0] : null;
    reloaded = !!(nav && nav.type === 'reload' && location.hash === '#sch');
    // 새로고침 직전에 이 화면이 새로고침 키를 받았는가: 받았는데도 다시 읽혔다면 브라우저가 페이지의 막기를 무시한 것이고,
    // 받은 적이 없다면 키가 페이지까지 오지 않은 것이다(주소창 등 페이지 밖에 초점이 있었거나 새로고침 버튼을 누른 경우).
    try {
      const rk = (sessionStorage.getItem('adslab.rk') || '').split('|'); sessionStorage.removeItem('adslab.rk');
      if (reloaded && rk[1] && Math.abs((performance.timeOrigin || 0) - +rk[0]) < 1500) reloadKeySeen = rk[1];
    } catch (err) { /* 저장소를 못 쓰는 환경 */ }
    buildMenus(); buildPalette();
    cv.addEventListener('pointerdown', onDown); cv.addEventListener('pointermove', onMove); cv.addEventListener('pointerup', onUp); cv.addEventListener('dblclick', onDbl);
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('wheel', (e) => { e.preventDefault(); const p = pos(e); zoomAt(p[0], p[1], e.deltaY < 0 ? 1.2 : 1 / 1.2); }, { passive: false });
    const win = $('#sch-win');
    win.addEventListener('click', (e) => {
      const mb = e.target.closest('.mbtn');
      if (mb) { const top = mb.parentNode, was = top.classList.contains('mopen'); closeMenus(); if (!was) top.classList.add('mopen'); return; }
      const b = e.target.closest('[data-cmd]');
      if (b) { const inMenu = !!b.closest('.mdrop'); closeMenus(); exec(b.dataset.cmd, inMenu ? 'menu' : 'tool'); return; }
      const x = e.target.closest('[data-ex]'); if (x) { closeMenus(); loadExample(+x.dataset.ex); return; }
      const p = e.target.closest('[data-type]'); if (p) { startPlace(p.dataset.type, 'pal'); checkTasks(); return; }
      if (!e.target.closest('.mtop')) closeMenus();
    });
    win.addEventListener('mouseover', (e) => { const mb = e.target.closest('.mbtn'); if (mb && $('#sch-menu .mopen') && !mb.parentNode.classList.contains('mopen')) { closeMenus(); mb.parentNode.classList.add('mopen'); } });
    document.addEventListener('click', (e) => { if (!e.target.closest('#sch-menu')) closeMenus(); });
    $('#view-sch').addEventListener('click', (e) => {
      const t = e.target.closest('[data-task]'); if (t) { curTask = +t.dataset.task; STORE.set('schTask', curTask); checkTasks(); return; }
      const x = e.target.closest('[data-taskex]'); if (x) { loadExample(+x.dataset.taskex); return; }
      const xb = e.target.closest('#sch-exbar [data-ex]'); if (xb) { loadExample(+xb.dataset.ex); $('#sch-win').scrollIntoView({ block: 'nearest' }); return; }
      if (e.target.closest('#task-steps')) { stepsOpen = !stepsOpen; checkTasks(); return; }
      if (e.target.id === 'task-clear') { ACT.new(); }
    });
    $('#view-sch').addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset.tr) { const k = t.dataset.tr; DSEL[k] = $$('input[data-tr="' + k + '"]:checked').map((i) => i.value); plotDDS(k); }
      if (t.dataset.fmt) { DFMT[t.dataset.fmt] = t.value; renderDDS(true); checkTasks(); }
      if (t.dataset.eyerate != null) { const r = parseFloat(t.value) * 1e9; DEYE.rate = r > 0 ? r : 0; plotDDS('tran'); checkTasks(); }
    });
    // Ctrl+R · F5 는 브라우저의 새로고침이기도 하다. 이 화면에서는 ADS 명령 키이므로, 명령에 묶여 있든 아니든
    // (Hot Key 설정에서 Rotate 를 다른 키로 옮기면 Ctrl+R 은 빈 키가 된다) 입력 칸·대화상자 안이든 페이지가 다시 읽히지 않게
    // 다른 처리보다 먼저(window 캡처 단계) 막는다. 눌린 시각을 남겨 두어, 그래도 새로고침됐을 때 원인을 가린다(init 참고).
    window.addEventListener('keydown', (e) => {
      if (!active()) return;
      const k = keyOf(e); if (!RELOADKEY[k]) return;
      e.preventDefault();
      try { sessionStorage.setItem('adslab.rk', Date.now() + '|' + k); } catch (err) { /* 저장소를 못 쓰는 환경 */ }
    }, true);
    document.addEventListener('keydown', (e) => {
      if (!active()) return;
      const k = keyOf(e);
      if (keyCapture) { if (!k) return; e.preventDefault(); keyCapture(k); return; }
      const id = k ? cmdOfKey(k) : '';
      const dlgOpen = !$('#sch-dlg').hidden;
      if (dlgOpen) { if (e.key === 'Escape') { e.preventDefault(); closeDialog(); } else if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON') { e.preventDefault(); $('#dlg-ok').click(); } return; }
      const tag = e.target.tagName;
      const typing = tag === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (!k) return;
      // 입력 칸 안에서는 글자 키와 글 편집용 Ctrl 조합(전체 선택·복사·붙여넣기·실행 취소)은 입력 칸의 것이다.
      // 그 밖의 Ctrl 조합(Ctrl+R, Ctrl+M …)과 F 키, Esc 는 입력 칸에 뜻이 없으므로 명령으로 넘긴다.
      if (typing && !/^F\d+$/.test(k) && k !== 'Esc' && (!/^Ctrl\+/.test(k) || TEXTKEY[k])) return;
      if (id) { e.preventDefault(); if (typing) e.target.blur(); exec(id, 'key'); return; }
      if (RELOADKEY[k]) {
        const home = Object.keys(CMD).find((c) => CMD[c].k === k);
        toast(k + '에는 지금 지정된 명령이 없습니다.' + (home ? ' ' + CMD[home].t + ' 키는 ' + (keysOf(home).join(' 또는 ') || '없음') + '입니다.' : '') + ' 이 화면에서는 이 키로 새로고침되지 않습니다.', 5000);
      }
    });
    window.addEventListener('resize', () => { if (active()) { draw(); revealChip(); } });
    const mq = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)'); if (mq && mq.addEventListener) mq.addEventListener('change', () => { buildPalette(); draw(); });
    new MutationObserver(() => { buildPalette(); draw(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    curTask = Math.min(STORE.get('schTask', 0), window.SCHX ? window.SCHX.TASKS.length - 1 : 0);
    const dl = /[?&]ex=(\d+)/.exec(location.search); if (dl && window.SCHX && window.SCHX.EXAMPLES[+dl[1] - 1]) { deep = +dl[1] - 1; }
    checkTasks();
  }
  function show() {
    if (!cv) return; if (deep >= 0) { const d = deep; deep = -1; show.once = true; loadExample(d); } draw(); if (S.comps.length && !show.once) { show.once = true; ACT.viewall(); } checkTasks(); if (RES) renderDDS(true);
    revealChip(); setTimeout(revealChip, 400);   // 처음 읽을 때는 글꼴이 잡히며 칩 폭이 조금 바뀔 수 있어 한 번 더 본다
    if (reloaded) {
      reloaded = false;
      const kept = S.comps.length ? ' 그리던 회로는 그대로 남아 있습니다.' : '', alt = altOf('rotate');
      if (reloadKeySeen) {
        const home = Object.keys(CMD).find((c) => CMD[c].k === reloadKeySeen), a = home ? altOf(home) : '';
        toast('페이지가 새로고침됐습니다.' + kept + ' 이 브라우저에서는 ' + reloadKeySeen + ' 새로고침을 페이지가 막지 못했습니다.' + (a ? ' ' + CMD[home].t + '에는 ' + a + ' 키를 쓰세요.' : ''), 9000);
      } else if (kept || alt) {
        toast('페이지가 새로고침됐습니다.' + kept + (alt ? ' Ctrl+R로 회전하려던 것이라면 회로도 안쪽을 한 번 클릭한 뒤 누르거나 ' + alt + ' 키를 쓰세요.' : ''), 9000);
      }
    }
  }

  window.SCH = { init, show, DEF, STAT, state: () => S, res: () => RES, exec, simulate, taskCount: () => { const d = STORE.get('schTasks', {}); return [Object.keys(d).filter((k) => d[k]).length, window.SCHX ? window.SCHX.TASKS.length : 0]; } };
})();

/* ADS Study Lab — S-파라미터 → RLC 등가회로 변환 엔진
 * Touchstone(1~8포트, S·Y·Z) 읽기 → Y/Z 행렬 → 포트 사이 가지(π형)별 어드미턴스를 유리함수로 맞춤(벡터 피팅으로 극점 찾기)
 * → R·L·C 가지로 합성 → 소자값 다듬기(Z · Y 곡선 기준) → 수동성 점검 → SPICE 넷리스트 쓰기 · 다시 읽어 검산 → 부하 전류 응답(Vdroop) 비교.
 * 브라우저(전역 RLCFIT)와 Node(module.exports) 양쪽에서 동작한다. 다른 파일에 기대지 않는다. */
(function (root) {
  'use strict';
  const TWO_PI = 2 * Math.PI;
  const hyp = Math.hypot;
  const median = (a) => { const s = Array.from(a).sort((x, y) => x - y), m = s.length >> 1; return s.length ? (s.length & 1 ? s[m] : (s[m - 1] + s[m]) / 2) : NaN; };
  const pctl = (a, p) => { const s = Array.from(a).sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };
  /* 오래 걸리는 계산은 생성기(function*)로 써서 중간중간 yield 한다 — 화면 쪽에서는 그 틈에 그리기와 입력을 처리한다.
   * 틈이 필요 없는 곳(Node 시험, 짧은 계산)에서는 drain 으로 끝까지 한 번에 돌린다. */
  const drain = (g) => { let r = g.next(); while (!r.done) r = g.next(); return r.value; };

  /* =====================================================================
   * 1. 작은 선형대수 (행렬은 열 우선: (i, j) → A[j*m + i])
   * ===================================================================== */
  // Householder 반사로 위삼각꼴 R 을 만든다(A 를 덮어씀). b 가 있으면 Qᵀb 로 바꾼다.
  function qr(A, m, n, b) {
    const kn = Math.min(m, n);
    for (let k = 0; k < kn; k++) {
      const col = k * m;
      let s = 0; for (let i = k; i < m; i++) s += A[col + i] * A[col + i];
      if (s === 0) continue;
      const norm = Math.sqrt(s), akk = A[col + k], alpha = akk > 0 ? -norm : norm, vk = akk - alpha, v2 = s - akk * akk + vk * vk;
      if (v2 === 0) { A[col + k] = alpha; continue; }
      A[col + k] = vk;
      const f = 2 / v2;
      for (let j = k + 1; j < n; j++) {
        const cj = j * m; let d = 0;
        for (let i = k; i < m; i++) d += A[col + i] * A[cj + i];
        d *= f; if (d !== 0) for (let i = k; i < m; i++) A[cj + i] -= d * A[col + i];
      }
      if (b) { let d = 0; for (let i = k; i < m; i++) d += A[col + i] * b[i]; d *= f; if (d !== 0) for (let i = k; i < m; i++) b[i] -= d * A[col + i]; }
      A[col + k] = alpha;
      for (let i = k + 1; i < m; i++) A[col + i] = 0;
    }
  }
  function rsolve(A, m, n, b) {
    const x = new Float64Array(n); let dmax = 0;
    for (let k = 0; k < n; k++) dmax = Math.max(dmax, Math.abs(A[k * m + k]));
    for (let k = n - 1; k >= 0; k--) {
      let s = b[k]; for (let j = k + 1; j < n; j++) s -= A[j * m + k] * x[j];
      const d = A[k * m + k]; x[k] = Math.abs(d) > 1e-12 * dmax ? s / d : 0;
    }
    return x;
  }
  // 최소제곱 min‖Ax − b‖ (m ≥ n). 열 크기를 맞춘 뒤 QR 로 푼다. A, b 는 건드리지 않는다.
  function lstsq(A0, m, n, b0) {
    if (m < n) throw new Error('식의 수가 미지수보다 적습니다.');
    const A = Float64Array.from(A0), b = Float64Array.from(b0), cn = new Float64Array(n);
    for (let j = 0; j < n; j++) { let s = 0; const c = j * m; for (let i = 0; i < m; i++) s += A[c + i] * A[c + i]; s = Math.sqrt(s) || 1; cn[j] = s; for (let i = 0; i < m; i++) A[c + i] /= s; }
    qr(A, m, n, b); const x = rsolve(A, m, n, b);
    for (let j = 0; j < n; j++) x[j] /= cn[j];
    return x;
  }
  // 음이 아닌 최소제곱 min‖Ax − b‖, x ≥ 0 (Lawson–Hanson)
  function nnls(A0, m, n, b0) {
    const A = Float64Array.from(A0), cn = new Float64Array(n);
    for (let j = 0; j < n; j++) { let s = 0; const c = j * m; for (let i = 0; i < m; i++) s += A[c + i] * A[c + i]; s = Math.sqrt(s) || 1; cn[j] = s; for (let i = 0; i < m; i++) A[c + i] /= s; }
    const x = new Float64Array(n), inP = new Uint8Array(n), ban = new Uint8Array(n), r = Float64Array.from(b0);
    let bn = 0; for (let i = 0; i < m; i++) bn += b0[i] * b0[i]; bn = Math.sqrt(bn) || 1;
    const tol = 1e-9 * bn;
    const sub = () => {
      const idx = []; for (let j = 0; j < n; j++) if (inP[j]) idx.push(j);
      const p = idx.length, As = new Float64Array(m * p), bs = Float64Array.from(b0);
      for (let t = 0; t < p; t++) As.set(A.subarray(idx[t] * m, idx[t] * m + m), t * m);
      qr(As, m, p, bs);
      return { idx, s: rsolve(As, m, p, bs) };
    };
    for (let it = 0; it < 3 * n + 20; it++) {
      let jm = -1, wm = tol;
      for (let j = 0; j < n; j++) if (!inP[j] && !ban[j]) { let d = 0; const c = j * m; for (let i = 0; i < m; i++) d += A[c + i] * r[i]; if (d > wm) { wm = d; jm = j; } }
      if (jm < 0) break;
      let np = 0; for (let j = 0; j < n; j++) np += inP[j];
      if (np >= m) break;
      inP[jm] = 1;
      let first = true, ok = true;
      for (let guard = 0; guard < 2 * n + 10; guard++) {
        const { idx, s } = sub();
        if (first) { first = false; if (!(s[idx.indexOf(jm)] > 0)) { inP[jm] = 0; ban[jm] = 1; ok = false; break; } }
        let alpha = 1, lim = -1;
        for (let t = 0; t < idx.length; t++) if (!(s[t] > 0)) { const xj = x[idx[t]], a = xj / (xj - s[t]); if (!(a >= 0)) { alpha = 0; lim = t; } else if (a < alpha || lim < 0) { alpha = Math.min(alpha, a); lim = t; } }
        if (lim < 0) { for (let t = 0; t < idx.length; t++) x[idx[t]] = s[t]; break; }
        for (let t = 0; t < idx.length; t++) { const j = idx[t]; x[j] += alpha * (s[t] - x[j]); }
        x[idx[lim]] = 0;
        for (let t = 0; t < idx.length; t++) { const j = idx[t]; if (!(x[j] > 0)) { x[j] = 0; inP[j] = 0; } }
      }
      if (ok) ban.fill(0);
      r.set(b0);
      for (let j = 0; j < n; j++) if (x[j] !== 0) { const c = j * m, xj = x[j]; for (let i = 0; i < m; i++) r[i] -= A[c + i] * xj; }
    }
    for (let j = 0; j < n; j++) x[j] /= cn[j];
    return x;
  }
  /* 부등식 조건이 붙은 최소제곱: min‖Ax − b‖, 조건 C·x ≥ d  (Lawson–Hanson 의 LSI → LDP → NNLS).
   * A: m×n(열 우선, 열 계수 가득 차 있어야 함), C: 조건마다 길이 n 인 배열, d: 조건 수만큼. 반환 { x, feasible } */
  function lsi(A0, m, n, b0, C, d) {
    const A = Float64Array.from(A0), b = Float64Array.from(b0), cn = new Float64Array(n), mc = C.length;
    for (let j = 0; j < n; j++) { let q = 0; const c = j * m; for (let i = 0; i < m; i++) q += A[c + i] * A[c + i]; q = Math.sqrt(q) || 1; cn[j] = q; for (let i = 0; i < m; i++) A[c + i] /= q; }
    qr(A, m, n, b);
    const z = new Float64Array(n); let feasible = true;
    if (mc) {
      const re = n + 1, E = new Float64Array(re * mc), f = new Float64Array(re); f[n] = 1;
      for (let q = 0; q < mc; q++) {
        const col = q * re; let h = d[q];
        for (let j = 0; j < n; j++) { let v = C[q][j] / cn[j]; for (let i = 0; i < j; i++) v -= E[col + i] * A[j * m + i]; v /= A[j * m + j]; E[col + j] = v; h -= v * b[j]; }
        E[col + n] = h;
      }
      const u = nnls(E, re, mc, f), r = new Float64Array(re);
      for (let i = 0; i < re; i++) { let v = -f[i]; for (let q = 0; q < mc; q++) v += E[q * re + i] * u[q]; r[i] = v; }
      if (!(Math.abs(r[n]) > 1e-13)) feasible = false; else for (let j = 0; j < n; j++) z[j] = -r[j] / r[n];
    }
    const rhs = new Float64Array(n); for (let j = 0; j < n; j++) rhs[j] = z[j] + b[j];
    const x = rsolve(A, m, n, rhs); for (let j = 0; j < n; j++) x[j] /= cn[j];
    return { x, feasible };
  }
  /* lsi 와 같은 문제를 풀되, A 가 블록으로 갈라져 있을 때(열 묶음끼리 식을 나눠 갖지 않을 때) 블록마다 따로 QR 한다.
   * 통째로 QR 하는 것과 답이 같고(R 이 블록 대각이 된다), 드는 계산은 블록 수만큼 줄어든다.
   * blocks: [{ cols: [전체에서의 열 번호…](오름차순), m: 식의 수, A: m×(열 수) 열 우선(덮어씀), b: 길이 m (덮어씀) }]  n: 전체 열 수 */
  function lsiB(blocks, n, C, d) {
    const cn = new Float64Array(n).fill(1), bt = new Float64Array(n), mc = C.length;
    for (const B of blocks) {
      const m = B.m, nk = B.cols.length, A = B.A;
      for (let t = 0; t < nk; t++) { let q = 0; const c = t * m; for (let i = 0; i < m; i++) q += A[c + i] * A[c + i]; q = Math.sqrt(q) || 1; cn[B.cols[t]] = q; for (let i = 0; i < m; i++) A[c + i] /= q; }
      qr(A, m, nk, B.b);
      for (let t = 0; t < nk; t++) bt[B.cols[t]] = B.b[t];
    }
    const z = new Float64Array(n); let feasible = true;
    if (mc) {
      const re = n + 1, E = new Float64Array(re * mc), f = new Float64Array(re); f[n] = 1;
      for (let q = 0; q < mc; q++) {
        const col = q * re; let h = d[q];
        for (const B of blocks) {
          const m = B.m, A = B.A, cols = B.cols, nk = cols.length;
          for (let t = 0; t < nk; t++) { const j = cols[t]; let v = C[q][j] / cn[j]; for (let s = 0; s < t; s++) v -= E[col + cols[s]] * A[t * m + s]; v /= A[t * m + t]; E[col + j] = v; h -= v * bt[j]; }
        }
        E[col + n] = h;
      }
      const u = nnls(E, re, mc, f), r = new Float64Array(re);
      for (let i = 0; i < re; i++) { let v = -f[i]; for (let q = 0; q < mc; q++) v += E[q * re + i] * u[q]; r[i] = v; }
      if (!(Math.abs(r[n]) > 1e-13)) feasible = false; else for (let j = 0; j < n; j++) z[j] = -r[j] / r[n];
    }
    let dmax = 0; for (const B of blocks) for (let t = 0; t < B.cols.length; t++) dmax = Math.max(dmax, Math.abs(B.A[t * B.m + t]));
    const x = new Float64Array(n);
    for (const B of blocks) {
      const m = B.m, A = B.A, cols = B.cols, nk = cols.length;
      for (let t = nk - 1; t >= 0; t--) { let s = z[cols[t]] + bt[cols[t]]; for (let v = t + 1; v < nk; v++) s -= A[v * m + t] * x[cols[v]]; const dd = A[t * m + t]; x[cols[t]] = Math.abs(dd) > 1e-12 * dmax ? s / dd : 0; }
    }
    for (let j = 0; j < n; j++) x[j] /= cn[j];
    return { x, feasible };
  }
  // 대칭 양의 정부호 행렬(행 우선 n×n, 덮어씀)의 촐레스키 분해를 열 하나만큼 진행한다. 양의 정부호가 아니면 false.
  function cholCol(A, n, j) {
    let d = A[j * n + j]; for (let k = 0; k < j; k++) d -= A[j * n + k] * A[j * n + k];
    if (!(d > 0)) return false;
    d = Math.sqrt(d); A[j * n + j] = d;
    for (let i = j + 1; i < n; i++) { let s = A[i * n + j]; for (let k = 0; k < j; k++) s -= A[i * n + k] * A[j * n + k]; A[i * n + j] = s / d; }
    return true;
  }
  // 분해가 끝난 행렬로 Ax = b 를 푼다
  function cholBack(A, n, b) {
    const x = Float64Array.from(b);
    for (let i = 0; i < n; i++) { let s = x[i]; for (let k = 0; k < i; k++) s -= A[i * n + k] * x[k]; x[i] = s / A[i * n + i]; }
    for (let i = n - 1; i >= 0; i--) { let s = x[i]; for (let k = i + 1; k < n; k++) s -= A[k * n + i] * x[k]; x[i] = s / A[i * n + i]; }
    return x;
  }
  // 대칭 양의 정부호 계 풀기 (행 우선 n×n, 덮어씀). 실패하면 null.
  function cholSolve(A, n, b) {
    for (let j = 0; j < n; j++) if (!cholCol(A, n, j)) return null;
    return cholBack(A, n, b);
  }
  // 실수 일반 행렬의 고유값 (균형 → Hessenberg → 이중 이동 QR). Ain: 행 배열의 배열.
  function eigReal(Ain, n) {
    const H = new Array(n); for (let i = 0; i < n; i++) H[i] = Float64Array.from(Ain[i]);
    const wr = new Float64Array(n), wi = new Float64Array(n);
    if (n === 0) return { wr, wi };
    if (n === 1) { wr[0] = H[0][0]; return { wr, wi }; }
    for (let done = false, guard = 0; !done && guard < 80; guard++) {
      done = true;
      for (let i = 0; i < n; i++) {
        let c = 0, r = 0;
        for (let j = 0; j < n; j++) if (j !== i) { c += Math.abs(H[j][i]); r += Math.abs(H[i][j]); }
        if (c === 0 || r === 0) continue;
        let g = r / 2, f = 1; const s = c + r;
        while (c < g) { f *= 2; c *= 4; }
        g = r * 2;
        while (c > g) { f /= 2; c /= 4; }
        if ((c + r) / f < 0.95 * s) { done = false; g = 1 / f; for (let j = 0; j < n; j++) H[i][j] *= g; for (let j = 0; j < n; j++) H[j][i] *= f; }
      }
    }
    const ort = new Float64Array(n), high = n - 1;
    for (let m = 1; m <= high - 1; m++) {
      let scale = 0; for (let i = m; i <= high; i++) scale += Math.abs(H[i][m - 1]);
      if (scale === 0) continue;
      let h = 0; for (let i = high; i >= m; i--) { ort[i] = H[i][m - 1] / scale; h += ort[i] * ort[i]; }
      let g = Math.sqrt(h); if (ort[m] > 0) g = -g;
      h -= ort[m] * g; ort[m] -= g;
      for (let j = m; j < n; j++) { let f = 0; for (let i = high; i >= m; i--) f += ort[i] * H[i][j]; f /= h; for (let i = m; i <= high; i++) H[i][j] -= f * ort[i]; }
      for (let i = 0; i <= high; i++) { let f = 0; for (let j = high; j >= m; j--) f += ort[j] * H[i][j]; f /= h; for (let j = m; j <= high; j++) H[i][j] -= f * ort[j]; }
      H[m][m - 1] = scale * g;
      for (let i = m + 1; i <= high; i++) H[i][m - 1] = 0;
    }
    const eps = 2.220446049250313e-16;
    let en = n - 1, exshift = 0, p = 0, q = 0, r = 0, s = 0, z = 0, w, x, y, iter = 0, norm = 0;
    for (let i = 0; i < n; i++) for (let j = Math.max(i - 1, 0); j < n; j++) norm += Math.abs(H[i][j]);
    while (en >= 0) {
      let l = en;
      while (l > 0) { s = Math.abs(H[l - 1][l - 1]) + Math.abs(H[l][l]); if (s === 0) s = norm; if (Math.abs(H[l][l - 1]) < eps * s) break; l--; }
      if (l === en) { H[en][en] += exshift; wr[en] = H[en][en]; wi[en] = 0; en--; iter = 0; }
      else if (l === en - 1) {
        w = H[en][en - 1] * H[en - 1][en]; p = (H[en - 1][en - 1] - H[en][en]) / 2; q = p * p + w; z = Math.sqrt(Math.abs(q));
        H[en][en] += exshift; H[en - 1][en - 1] += exshift; x = H[en][en];
        if (q >= 0) { z = p >= 0 ? p + z : p - z; wr[en - 1] = x + z; wr[en] = wr[en - 1]; if (z !== 0) wr[en] = x - w / z; wi[en - 1] = 0; wi[en] = 0; }
        else { wr[en - 1] = x + p; wr[en] = x + p; wi[en - 1] = z; wi[en] = -z; }
        en -= 2; iter = 0;
      } else {
        x = H[en][en]; y = 0; w = 0;
        if (l < en) { y = H[en - 1][en - 1]; w = H[en][en - 1] * H[en - 1][en]; }
        if (iter === 10) { exshift += x; for (let i = 0; i <= en; i++) H[i][i] -= x; s = Math.abs(H[en][en - 1]) + Math.abs(H[en - 1][en - 2]); x = y = 0.75 * s; w = -0.4375 * s * s; }
        if (iter === 30) { s = (y - x) / 2; s = s * s + w; if (s > 0) { s = Math.sqrt(s); if (y < x) s = -s; s = x - w / ((y - x) / 2 + s); for (let i = 0; i <= en; i++) H[i][i] -= s; exshift += s; x = y = w = 0.964; } }
        if (++iter > 500) throw new Error('고유값 계산이 수렴하지 않았습니다.');
        let m = en - 2;
        while (m >= l) {
          z = H[m][m]; r = x - z; s = y - z;
          p = (r * s - w) / H[m + 1][m] + H[m][m + 1]; q = H[m + 1][m + 1] - z - r - s; r = H[m + 2][m + 1];
          s = Math.abs(p) + Math.abs(q) + Math.abs(r); p /= s; q /= s; r /= s;
          if (m === l) break;
          if (Math.abs(H[m][m - 1]) * (Math.abs(q) + Math.abs(r)) < eps * (Math.abs(p) * (Math.abs(H[m - 1][m - 1]) + Math.abs(z) + Math.abs(H[m + 1][m + 1])))) break;
          m--;
        }
        for (let i = m + 2; i <= en; i++) { H[i][i - 2] = 0; if (i > m + 2) H[i][i - 3] = 0; }
        for (let k = m; k <= en - 1; k++) {
          const notlast = k !== en - 1;
          if (k !== m) { p = H[k][k - 1]; q = H[k + 1][k - 1]; r = notlast ? H[k + 2][k - 1] : 0; x = Math.abs(p) + Math.abs(q) + Math.abs(r); if (x === 0) continue; p /= x; q /= x; r /= x; }
          s = Math.sqrt(p * p + q * q + r * r); if (p < 0) s = -s;
          if (s !== 0) {
            if (k !== m) H[k][k - 1] = -s * x; else if (l !== m) H[k][k - 1] = -H[k][k - 1];
            p += s; x = p / s; y = q / s; z = r / s; q /= p; r /= p;
            for (let j = k; j < n; j++) { p = H[k][j] + q * H[k + 1][j]; if (notlast) { p += r * H[k + 2][j]; H[k + 2][j] -= p * z; } H[k][j] -= p * x; H[k + 1][j] -= p * y; }
            const iTop = Math.min(en, k + 3);
            for (let i = 0; i <= iTop; i++) { p = x * H[i][k] + y * H[i][k + 1]; if (notlast) { p += z * H[i][k + 2]; H[i][k + 2] -= p * r; } H[i][k] -= p; H[i][k + 1] -= p * q; }
          }
        }
      }
    }
    return { wr, wi };
  }
  // 작은 대칭 행렬(행 우선 n×n)의 가장 작은 고유값
  function symMinEig(g, n) {
    if (n === 1) return g[0];
    if (n === 2) { const a = g[0], d = g[3], b = (g[1] + g[2]) / 2, m = (a + d) / 2, h = (a - d) / 2; return m - Math.sqrt(h * h + b * b); }
    const a = Float64Array.from(g);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const v = (a[i * n + j] + a[j * n + i]) / 2; a[i * n + j] = a[j * n + i] = v; }
    for (let sweep = 0; sweep < 40; sweep++) {
      let off = 0, dg = 0;
      for (let p = 0; p < n; p++) { dg += a[p * n + p] * a[p * n + p]; for (let q = p + 1; q < n; q++) off += a[p * n + q] * a[p * n + q]; }
      if (off <= 1e-30 * (dg + 1e-300)) break;
      for (let p = 0; p < n - 1; p++) for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q]; if (apq === 0) continue;
        const th = (a[q * n + q] - a[p * n + p]) / (2 * apq), t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) { const kp = a[k * n + p], kq = a[k * n + q]; a[k * n + p] = c * kp - s * kq; a[k * n + q] = s * kp + c * kq; }
        for (let k = 0; k < n; k++) { const pk = a[p * n + k], qk = a[q * n + k]; a[p * n + k] = c * pk - s * qk; a[q * n + k] = s * pk + c * qk; }
      }
    }
    let mn = Infinity; for (let i = 0; i < n; i++) mn = Math.min(mn, a[i * n + i]);
    return mn;
  }
  // 실대칭 행렬의 가장 작은 고유값과 그 고유벡터 (야코비 회전)
  function symMinVec(g, n) {
    if (n === 1) return { lam: g[0], v: Float64Array.of(1) };
    const a = Float64Array.from(g), V = new Float64Array(n * n);
    for (let i = 0; i < n; i++) { V[i * n + i] = 1; for (let j = i + 1; j < n; j++) { const v = (a[i * n + j] + a[j * n + i]) / 2; a[i * n + j] = a[j * n + i] = v; } }
    for (let sweep = 0; sweep < 40; sweep++) {
      let off = 0, dg = 0;
      for (let p = 0; p < n; p++) { dg += a[p * n + p] * a[p * n + p]; for (let q = p + 1; q < n; q++) off += a[p * n + q] * a[p * n + q]; }
      if (off <= 1e-30 * (dg + 1e-300)) break;
      for (let p = 0; p < n - 1; p++) for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q]; if (apq === 0) continue;
        const th = (a[q * n + q] - a[p * n + p]) / (2 * apq), t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) { const kp = a[k * n + p], kq = a[k * n + q]; a[k * n + p] = c * kp - s * kq; a[k * n + q] = s * kp + c * kq; }
        for (let k = 0; k < n; k++) { const pk = a[p * n + k], qk = a[q * n + k]; a[p * n + k] = c * pk - s * qk; a[q * n + k] = s * pk + c * qk; }
        for (let k = 0; k < n; k++) { const kp = V[k * n + p], kq = V[k * n + q]; V[k * n + p] = c * kp - s * kq; V[k * n + q] = s * kp + c * kq; }
      }
    }
    let im = 0; for (let i = 1; i < n; i++) if (a[i * n + i] < a[im * n + im]) im = i;
    const v = new Float64Array(n); for (let k = 0; k < n; k++) v[k] = V[k * n + im];
    return { lam: a[im * n + im], v };
  }
  // 작은 복소 행렬(행 우선 n×n)의 역행렬. 반환값은 역조건수 어림(0 이면 특이).
  function cinv(n, ar, ai, br, bi) {
    if (n === 1) { const d = ar[0] * ar[0] + ai[0] * ai[0]; if (!(d > 0)) return 0; br[0] = ar[0] / d; bi[0] = -ai[0] / d; return 1; }
    if (n === 2) {
      const dr = ar[0] * ar[3] - ai[0] * ai[3] - (ar[1] * ar[2] - ai[1] * ai[2]), di = ar[0] * ai[3] + ai[0] * ar[3] - (ar[1] * ai[2] + ai[1] * ar[2]);
      const d = dr * dr + di * di; let nrm = 0; for (let k = 0; k < 4; k++) nrm += ar[k] * ar[k] + ai[k] * ai[k];
      if (!(d > 0) || !isFinite(d)) return 0;
      const ir = dr / d, ii = -di / d, a0r = ar[0], a0i = ai[0], a1r = ar[1], a1i = ai[1], a2r = ar[2], a2i = ai[2], a3r = ar[3], a3i = ai[3];
      br[0] = a3r * ir - a3i * ii; bi[0] = a3r * ii + a3i * ir;
      br[1] = -(a1r * ir - a1i * ii); bi[1] = -(a1r * ii + a1i * ir);
      br[2] = -(a2r * ir - a2i * ii); bi[2] = -(a2r * ii + a2i * ir);
      br[3] = a0r * ir - a0i * ii; bi[3] = a0r * ii + a0i * ir;
      return Math.sqrt(d) / (nrm || 1);
    }
    const m = 2 * n, wr = new Float64Array(n * m), wi = new Float64Array(n * m);
    for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) { wr[i * m + j] = ar[i * n + j]; wi[i * m + j] = ai[i * n + j]; } wr[i * m + n + i] = 1; }
    let pmin = Infinity, pmax = 0;
    for (let k = 0; k < n; k++) {
      let best = -1, bm = 0;
      for (let i = k; i < n; i++) { const v = wr[i * m + k] * wr[i * m + k] + wi[i * m + k] * wi[i * m + k]; if (v > bm) { bm = v; best = i; } }
      if (best < 0 || !(bm > 0)) return 0;
      if (best !== k) for (let j = 0; j < m; j++) { let t = wr[k * m + j]; wr[k * m + j] = wr[best * m + j]; wr[best * m + j] = t; t = wi[k * m + j]; wi[k * m + j] = wi[best * m + j]; wi[best * m + j] = t; }
      const pm = Math.sqrt(bm); pmin = Math.min(pmin, pm); pmax = Math.max(pmax, pm);
      const pr = wr[k * m + k] / bm, pi = -wi[k * m + k] / bm;
      for (let j = 0; j < m; j++) { const xr = wr[k * m + j], xi = wi[k * m + j]; wr[k * m + j] = xr * pr - xi * pi; wi[k * m + j] = xr * pi + xi * pr; }
      for (let i = 0; i < n; i++) if (i !== k) {
        const fr = wr[i * m + k], fi = wi[i * m + k]; if (fr === 0 && fi === 0) continue;
        for (let j = 0; j < m; j++) { const xr = wr[k * m + j], xi = wi[k * m + j]; wr[i * m + j] -= fr * xr - fi * xi; wi[i * m + j] -= fr * xi + fi * xr; }
      }
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { br[i * n + j] = wr[i * m + n + j]; bi[i * n + j] = wi[i * m + n + j]; }
    return pmin / pmax;
  }
  // 고속 푸리에 변환 (길이 2^k)
  function fft(re, im, inverse) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (inverse ? 2 : -2) * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  /* =====================================================================
   * 2. Touchstone 읽기 · 쓰기
   * ===================================================================== */
  const ulpOf = (tok) => { // 적힌 숫자의 마지막 자리 크기
    const m = /^[-+]?(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/.exec(tok); if (!m) return 0;
    return Math.pow(10, (m[3] ? parseInt(m[3], 10) : 0) - (m[2] ? m[2].length : 0));
  };
  /* 글 → { name, n, type('S'|'Y'|'Z'), fmt, unit, version, z0[n], f[Hz], re, im (M·n·n, 행 우선), q:{abs, rel}, zyNorm }
   * q.abs: 크기가 1 근처인 값에 적힌 자릿수로 본 절대 오차, q.rel: 상대 오차. */
  function parseTouchstone(text, name) {
    const UNIT = { HZ: 1, KHZ: 1e3, MHZ: 1e6, GHZ: 1e9 }, UNAME = { HZ: 'Hz', KHZ: 'kHz', MHZ: 'MHz', GHZ: 'GHz' };
    let unit = 1e9, unitName = 'GHz', fmt = 'MA', type = 'S', r0 = 50, optSeen = false, version = 1, nDecl = 0, order = '', matFmt = 'full', refs = null, refNeed = 0, stop = false, mixed = false;
    const ext = /\.[sS](\d+)[pP]\s*$/.exec(name || ''), nExt = ext ? +ext[1] : 0, lines = [];
    for (let raw of String(text).split(/\r\n|\n|\r/)) {
      if (stop) break;
      const c = raw.indexOf('!'); if (c >= 0) raw = raw.slice(0, c);
      const line = raw.trim(); if (!line) continue;
      if (line[0] === '#') {
        if (optSeen) continue; optSeen = true;
        const tk = line.slice(1).trim().toUpperCase().split(/\s+/).filter(Boolean);
        for (let i = 0; i < tk.length; i++) {
          const t = tk[i];
          if (UNIT[t]) { unit = UNIT[t]; unitName = UNAME[t]; }
          else if (t === 'DB' || t === 'MA' || t === 'RI') fmt = t;
          else if (t === 'S' || t === 'Y' || t === 'Z') type = t;
          else if (t === 'H' || t === 'G') throw new Error(t + '-파라미터 파일은 읽지 못합니다. S · Y · Z 가운데 하나로 내보내세요.');
          else if (t === 'R') r0 = parseFloat(tk[++i]);
        }
        continue;
      }
      if (line[0] === '[') {
        const kw = /^\[([^\]]*)\]\s*(.*)$/.exec(line) || [], key = (kw[1] || '').trim().toLowerCase(), val = (kw[2] || '').trim();
        if (key === 'version') version = parseFloat(val) || 2;
        else if (key === 'number of ports') nDecl = parseInt(val, 10);
        else if (key === 'two-port data order') order = val.replace(/\s/g, '');
        else if (key === 'matrix format') matFmt = (val || 'full').toLowerCase();
        else if (key === 'mixed-mode order') mixed = true;
        else if (key === 'reference') { refs = val.split(/[\s,]+/).filter(Boolean).map(Number); refNeed = Math.max(0, (nDecl || nExt) - refs.length); }
        else if (key === 'noise data' || key === 'end') stop = true;
        continue;
      }
      let tk = line.split(/[\s,]+/).filter(Boolean);
      if (refNeed > 0) { const take = tk.splice(0, refNeed); take.forEach((t) => refs.push(Number(t))); refNeed -= take.length; if (!tk.length) continue; }
      lines.push(tk);
    }
    if (mixed) throw new Error('혼합 모드([Mixed-Mode Order]) 파일은 읽지 못합니다. 단일 종단(single-ended) 포트로 내보내세요.');
    if (!lines.length) throw new Error('데이터 줄이 없습니다.');
    if (matFmt !== 'full' && matFmt !== 'lower' && matFmt !== 'upper') throw new Error('[Matrix Format] ' + matFmt + ' 형식은 읽지 못합니다.');
    const per = (k) => (matFmt === 'full' ? 2 * k * k : k * (k + 1));
    let n = nDecl || nExt;
    if (!n) { // 포트 수를 모르면 첫 주파수 묶음(홀수 개로 시작하는 줄 + 짝수 개인 이어지는 줄)의 값 개수로 정한다
      let cnt = lines[0].length;
      for (let i = 1; i < lines.length && lines[i].length % 2 === 0; i++) cnt += lines[i].length;
      for (let t = 1; t <= 8; t++) if (1 + per(t) === cnt) n = t;
      if (!n) throw new Error('포트 수를 알아내지 못했습니다(첫 주파수의 값이 ' + cnt + '개). 파일 이름을 .s2p처럼 쓰거나 [Number of Ports] 줄을 넣으세요.');
    }
    if (!(n >= 1 && n <= 8)) throw new Error(n + '포트 파일입니다. 8포트까지 읽습니다.');
    const L = 1 + per(n), vals = [], toks = [];
    for (const tk of lines) for (const t of tk) { const v = Number(t.replace(/[dD]/, 'e')); if (!isFinite(v)) throw new Error('숫자가 아닌 값이 있습니다: “' + t.slice(0, 20) + '”'); vals.push(v); toks.push(t); }
    let M = Math.floor(vals.length / L), cut = false;
    const f = [];
    for (let k = 0; k < M; k++) { const fk = vals[k * L] * unit; if (k && !(fk > f[k - 1])) { M = k; cut = true; break; } f.push(fk); }
    if (!cut && M * L !== vals.length) throw new Error('값의 개수가 ' + n + '포트 형식과 맞지 않습니다(주파수 하나에 ' + L + '개씩이어야 하는데 모두 ' + vals.length + '개). 포트 수나 파일 형식을 확인하세요.');
    if (M < 2) throw new Error('주파수 점이 2개 이상 있어야 합니다.');
    if (f[0] < 0) throw new Error('음수 주파수가 있습니다.');
    const z0 = new Float64Array(n);
    for (let i = 0; i < n; i++) { z0[i] = refs && refs.length >= n ? refs[i] : refs && refs.length === 1 ? refs[0] : r0; if (!(z0[i] > 0)) throw new Error('기준 임피던스를 읽지 못했습니다.'); }
    const nn = n * n, re = new Float64Array(M * nn), im = new Float64Array(M * nn), ea = [], er = [];
    const put = (k, r, c, a, b, ta, tb) => {
      let x, y, mag, err;
      if (fmt === 'RI') { x = a; y = b; mag = hyp(a, b); err = Math.max(ulpOf(ta), ulpOf(tb)) / 2; }
      else { mag = fmt === 'DB' ? Math.pow(10, a / 20) : a; const ph = b * Math.PI / 180; x = mag * Math.cos(ph); y = mag * Math.sin(ph); err = Math.max(fmt === 'DB' ? mag * ulpOf(ta) * Math.LN10 / 40 : ulpOf(ta) / 2, mag * ulpOf(tb) * Math.PI / 360); }
      re[k * nn + r * n + c] = x; im[k * nn + r * n + c] = y;
      if (k < 80 && err > 0) { if (mag >= 0.05) ea.push(err); if (mag > 0) er.push(err / mag); }
    };
    for (let k = 0; k < M; k++) {
      let p = k * L + 1;
      const one = (r, c) => { put(k, r, c, vals[p], vals[p + 1], toks[p], toks[p + 1]); p += 2; };
      if (matFmt === 'full') for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) { if (n === 2 && order !== '12_21') one(b, a); else one(a, b); }
      else if (matFmt === 'lower') for (let a = 0; a < n; a++) for (let b = 0; b <= a; b++) { one(a, b); re[k * nn + b * n + a] = re[k * nn + a * n + b]; im[k * nn + b * n + a] = im[k * nn + a * n + b]; }
      else for (let a = 0; a < n; a++) for (let b = a; b < n; b++) { one(a, b); re[k * nn + b * n + a] = re[k * nn + a * n + b]; im[k * nn + b * n + a] = im[k * nn + a * n + b]; }
    }
    const q = { abs: ea.length ? pctl(ea, 0.75) : (er.length ? pctl(er, 0.75) : 0), rel: er.length ? pctl(er, 0.75) : 0 };
    return { name: name || '', n, type, fmt, unit: unitName, version, z0, f: Float64Array.from(f), re, im, q, zyNorm: type !== 'S' && version < 2 };
  }
  /* Y(행 우선, 한 주파수) → S 를 Touchstone 글로. yAt(w, yr, yi) 가 n×n 어드미턴스를 채운다. */
  function writeTouchstone(freqs, n, yAt, o) {
    o = Object.assign({ z0: 50, digits: 12, comment: 'ADS Study Lab', type: 'S' }, o || {});
    const nn = n * n, yr = new Float64Array(nn), yi = new Float64Array(nn), ar = new Float64Array(nn), ai = new Float64Array(nn), br = new Float64Array(nn), bi = new Float64Array(nn), sr = new Float64Array(nn), si = new Float64Array(nn);
    const g = (v) => { const t = v.toExponential(Math.max(1, o.digits - 1)); return (v < 0 ? '' : ' ') + t; };
    const out = ['! ' + o.comment, '# Hz ' + o.type + ' RI R ' + o.z0];
    for (const f of freqs) {
      yAt(TWO_PI * f, yr, yi);
      if (o.type === 'Y') { for (let e = 0; e < nn; e++) { sr[e] = yr[e] * o.z0; si[e] = yi[e] * o.z0; } }
      else if (o.type === 'Z') { cinv(n, yr, yi, sr, si); for (let e = 0; e < nn; e++) { sr[e] /= o.z0; si[e] /= o.z0; } }
      else { // S = (I − z0Y)(I + z0Y)^-1 = 2(I + z0Y)^-1 − I  (뒤의 꼴이 자릿수를 덜 잃는다)
        for (let e = 0; e < nn; e++) { ar[e] = o.z0 * yr[e]; ai[e] = o.z0 * yi[e]; }
        for (let i = 0; i < n; i++) ar[i * n + i] += 1;
        cinv(n, ar, ai, br, bi);
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { sr[i * n + j] = 2 * br[i * n + j] - (i === j ? 1 : 0); si[i * n + j] = 2 * bi[i * n + j]; }
      }
      const cells = [];
      for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) { const e = n === 2 ? b * n + a : a * n + b; cells.push(g(sr[e]) + ' ' + g(si[e])); }
      if (n <= 2) out.push(String(f) + ' ' + cells.join(' '));
      else for (let a = 0; a < n; a++) for (let b = 0; b < n; b += 4) out.push((a === 0 && b === 0 ? String(f) : '   ') + ' ' + cells.slice(a * n + b, a * n + Math.min(n, b + 4)).join(' '));
    }
    return out.join('\n') + '\n';
  }

  /* =====================================================================
   * 3. 파일 데이터 → 포트 어드미턴스 행렬 (포트 고르기, 잡음 어림)
   * net: { n, f, Yr, Yi (M·n·n), epsY[M], epsZ[M], sv[M](S 의 최대 특이값), asym[M], ports[], z0, type }
   * ===================================================================== */
  function toNet(ts, o) {
    o = o || {};
    const n0 = ts.n, nn0 = n0 * n0, M = ts.f.length;
    const keep = (o.keep && o.keep.length ? o.keep : Array.from({ length: n0 }, (_, i) => i)).slice(), n = keep.length, nn = n * n;
    const drop = []; for (let i = 0; i < n0; i++) if (keep.indexOf(i) < 0) drop.push(i);
    const zyNorm = o.zyNorm == null ? ts.zyNorm : !!o.zyNorm, dropShort = o.drop === 'short';
    const Yr = new Float64Array(M * nn), Yi = new Float64Array(M * nn), epsY = new Float64Array(M), epsZ = new Float64Array(M), sv = new Float64Array(M), asym = new Float64Array(M);
    const ar = new Float64Array(nn0), ai = new Float64Array(nn0), br = new Float64Array(nn0), bi = new Float64Array(nn0), yr = new Float64Array(nn0), yi = new Float64Array(nn0), zr = new Float64Array(nn), zi = new Float64Array(nn), tr = new Float64Array(nn), ti = new Float64Array(nn);
    const sq = Array.from(ts.z0, Math.sqrt); let zref = 0; for (let i = 0; i < n0; i++) zref += ts.z0[i] / n0;
    const nd = drop.length, dr = new Float64Array(nd * nd), di = new Float64Array(nd * nd), er = new Float64Array(nd * nd), ei = new Float64Array(nd * nd);
    const vr = new Float64Array(n0), vi = new Float64Array(n0), ur = new Float64Array(n0), ui = new Float64Array(n0);
    let bad = 0;
    for (let k = 0; k < M; k++) {
      const o0 = k * nn0;
      if (ts.type === 'S') {
        for (let e = 0; e < nn0; e++) { ar[e] = ts.re[o0 + e]; ai[e] = ts.im[o0 + e]; }
        for (let i = 0; i < n0; i++) ar[i * n0 + i] += 1;
        if (!(cinv(n0, ar, ai, br, bi) > 0)) { bad++; for (let i = 0; i < n0; i++) ar[i * n0 + i] += 1e-12; cinv(n0, ar, ai, br, bi); }
        for (let i = 0; i < n0; i++) for (let j = 0; j < n0; j++) { // Y = D (I+S)^-1 (I−S) D
          let xr = 0, xi = 0;
          for (let m = 0; m < n0; m++) { const mr = (m === j ? 1 : 0) - ts.re[o0 + m * n0 + j], mi = -ts.im[o0 + m * n0 + j]; xr += br[i * n0 + m] * mr - bi[i * n0 + m] * mi; xi += br[i * n0 + m] * mi + bi[i * n0 + m] * mr; }
          const d = 1 / (sq[i] * sq[j]); yr[i * n0 + j] = xr * d; yi[i * n0 + j] = xi * d;
        }
        // 수동성: SᴴS 의 가장 큰 고유값(거듭제곱법). 시작 벡터는 대칭 회로의 고유벡터와 겹치지 않게 비대칭으로 둔다.
        for (let i = 0; i < n0; i++) { vr[i] = 1 / (i + 1); vi[i] = 0.37 * ((i * 7) % 5 - 2); }
        let lam = 0;
        for (let it = 0; it < 200; it++) {
          for (let i = 0; i < n0; i++) { let xr = 0, xi = 0; for (let j = 0; j < n0; j++) { const a = ts.re[o0 + i * n0 + j], b = ts.im[o0 + i * n0 + j]; xr += a * vr[j] - b * vi[j]; xi += a * vi[j] + b * vr[j]; } ur[i] = xr; ui[i] = xi; }
          let nv = 0;
          for (let j = 0; j < n0; j++) { let xr = 0, xi = 0; for (let i = 0; i < n0; i++) { const a = ts.re[o0 + i * n0 + j], b = -ts.im[o0 + i * n0 + j]; xr += a * ur[i] - b * ui[i]; xi += a * ui[i] + b * ur[i]; } vr[j] = xr; vi[j] = xi; nv += xr * xr + xi * xi; }
          nv = Math.sqrt(nv); if (!(nv > 0)) break;
          const prev = lam; lam = nv; for (let j = 0; j < n0; j++) { vr[j] /= nv; vi[j] /= nv; }
          if (Math.abs(lam - prev) < 1e-12 * lam) break;
        }
        sv[k] = Math.sqrt(lam);
      } else {
        const sgn = zyNorm ? 1 : 0;
        for (let i = 0; i < n0; i++) for (let j = 0; j < n0; j++) {
          const e = i * n0 + j, sc = sgn ? (ts.type === 'Z' ? sq[i] * sq[j] : 1 / (sq[i] * sq[j])) : 1;
          ar[e] = ts.re[o0 + e] * sc; ai[e] = ts.im[o0 + e] * sc;
        }
        if (ts.type === 'Y') { yr.set(ar); yi.set(ai); }
        else if (!(cinv(n0, ar, ai, yr, yi) > 0)) { bad++; yr.fill(0); yi.fill(0); }
        sv[k] = NaN;
      }
      // 뺀 포트: 열어 두면 Schur 보수, 접지로 단락하면 남긴 부분만
      const o1 = k * nn;
      if (nd && !dropShort) {
        for (let a = 0; a < nd; a++) for (let b = 0; b < nd; b++) { dr[a * nd + b] = yr[drop[a] * n0 + drop[b]]; di[a * nd + b] = yi[drop[a] * n0 + drop[b]]; }
        const okd = cinv(nd, dr, di, er, ei) > 0;
        for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
          let xr = yr[keep[a] * n0 + keep[b]], xi = yi[keep[a] * n0 + keep[b]];
          if (okd) for (let c = 0; c < nd; c++) for (let d = 0; d < nd; d++) {
            const pr = yr[keep[a] * n0 + drop[c]], pi = yi[keep[a] * n0 + drop[c]], qr2 = er[c * nd + d], qi2 = ei[c * nd + d], sr2 = yr[drop[d] * n0 + keep[b]], si2 = yi[drop[d] * n0 + keep[b]];
            const mr = pr * qr2 - pi * qi2, mi = pr * qi2 + pi * qr2; xr -= mr * sr2 - mi * si2; xi -= mr * si2 + mi * sr2;
          }
          Yr[o1 + a * n + b] = xr; Yi[o1 + a * n + b] = xi;
        }
      } else for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) { Yr[o1 + a * n + b] = yr[keep[a] * n0 + keep[b]]; Yi[o1 + a * n + b] = yi[keep[a] * n0 + keep[b]]; }
      // 상호성: 비대칭 정도를 재고 평균으로 맞춘다
      let ymax = 0, am = 0;
      for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) ymax = Math.max(ymax, hyp(Yr[o1 + a * n + b], Yi[o1 + a * n + b]));
      for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
        const e1 = o1 + a * n + b, e2 = o1 + b * n + a; am = Math.max(am, hyp(Yr[e1] - Yr[e2], Yi[e1] - Yi[e2]));
        const mr = (Yr[e1] + Yr[e2]) / 2, mi = (Yi[e1] + Yi[e2]) / 2; Yr[e1] = Yr[e2] = mr; Yi[e1] = Yi[e2] = mi;
      }
      asym[k] = ymax > 0 ? am / ymax : 0;
      // 잡음 어림(적힌 자릿수가 만드는 오차)
      for (let e = 0; e < nn; e++) { tr[e] = Yr[o1 + e]; ti[e] = Yi[o1 + e]; }
      let zmax = Infinity; if (cinv(n, tr, ti, zr, zi) > 1e-14) { zmax = 0; for (let e = 0; e < nn; e++) zmax = Math.max(zmax, hyp(zr[e], zi[e])); }
      if (ts.type === 'S') { epsY[k] = zref / 2 * (ymax + 1 / zref) * (ymax + 1 / zref) * ts.q.abs; epsZ[k] = zref / 2 * (1 + zmax / zref) * (1 + zmax / zref) * ts.q.abs; }
      else if (ts.type === 'Z') { epsZ[k] = ts.q.rel * zmax; epsY[k] = epsZ[k] * ymax * ymax; }
      else { epsY[k] = ts.q.rel * ymax; epsZ[k] = epsY[k] * zmax * zmax; }
      if (!isFinite(epsY[k])) epsY[k] = 0;
    }
    return { n, f: Float64Array.from(ts.f), Yr, Yi, epsY, epsZ, sv, asym, ports: keep.map((i) => i + 1), z0: zref, type: ts.type, name: ts.name, singular: bad };
  }
  // Z = Y⁻¹ (주파수마다). ok[k] 가 0 이면 그 주파수에서는 Z 가 정의되지 않는다.
  function netZ(net) {
    if (net._Z) return net._Z;
    const n = net.n, nn = n * n, M = net.f.length, re = new Float64Array(M * nn), im = new Float64Array(M * nn), ok = new Uint8Array(M);
    const a = new Float64Array(nn), b = new Float64Array(nn), c = new Float64Array(nn), d = new Float64Array(nn);
    for (let k = 0; k < M; k++) {
      for (let e = 0; e < nn; e++) { a[e] = net.Yr[k * nn + e]; b[e] = net.Yi[k * nn + e]; }
      if (cinv(n, a, b, c, d) > 1e-13) { ok[k] = 1; for (let e = 0; e < nn; e++) { re[k * nn + e] = c[e]; im[k * nn + e] = d[e]; } }
    }
    return (net._Z = { re, im, ok });
  }
  /* 데이터 점검 값 */
  function qa(ts, net, fmin, fmax) {
    const n = net.n, nn = n * n, Z = netZ(net), F = net.f;
    const o = { svMax: 0, svF: 0, asymMax: 0, asymF: 0, zMin: Infinity, zMinF: 0, zMax: 0, zMaxF: 0, epsZ: 0, fLo: 0, fHi: 0, pts: 0, hasDc: F[0] === 0, digitsAbs: ts ? ts.q.abs : 0, digitsRel: ts ? ts.q.rel : 0, type: net.type, phJump: 0, phJumpF: 0, stepMax: 0 };
    const prevPh = new Float64Array(n).fill(NaN); let prevF = 0;
    for (let k = 0; k < F.length; k++) {
      if (F[k] === 0 || F[k] < (fmin || 0) || F[k] > (fmax || Infinity)) continue;
      if (!o.pts) o.fLo = F[k]; o.fHi = F[k]; o.pts++;
      if (net.sv[k] > o.svMax) { o.svMax = net.sv[k]; o.svF = F[k]; }
      if (net.asym[k] > o.asymMax) { o.asymMax = net.asym[k]; o.asymF = F[k]; }
      if (Z.ok[k]) for (let i = 0; i < n; i++) {
        const zr = Z.re[k * nn + i * n + i], zi = Z.im[k * nn + i * n + i], m = hyp(zr, zi); if (m < o.zMin) { o.zMin = m; o.zMinF = F[k]; o.epsZ = net.epsZ[k]; } if (m > o.zMax) { o.zMax = m; o.zMaxF = F[k]; }
        const ph = Math.atan2(zi, zr) * 180 / Math.PI;
        if (isFinite(prevPh[i])) { let d = Math.abs(ph - prevPh[i]); if (d > 180) d = 360 - d; if (d > o.phJump) { o.phJump = d; o.phJumpF = Math.sqrt(prevF * F[k]); } }
        prevPh[i] = ph;
      } else prevPh.fill(NaN);
      if (prevF > 0) o.stepMax = Math.max(o.stepMax, F[k] / prevF);
      prevF = F[k];
    }
    o.ppd = o.pts > 1 ? (o.pts - 1) / Math.log10(o.fHi / o.fLo) : 0;
    return o;
  }

  /* =====================================================================
   * 4. 가지(π형)와 가지 하나를 이루는 소자 묶음
   *  가지: [a, b]  (b = −1 이면 포트 a ↔ 기준(접지), 아니면 포트 a ↔ 포트 b)
   *  묶음(section): { a, b, type, R, L, C }. 값이 음수이면 묶음 전체가 음(−)의 계수를 뜻한다(한 묶음의 값은 부호가 같다).
   *   R   저항                C    캐패시터
   *   RL  R─L 직렬            RC   R─C 직렬           RLC  R─L─C 직렬 (디커플링 캡 한 종류와 같은 꼴)
   *   LCR L ─ (C ∥ R)         CRL  C ─ (R ∥ L)
   * ===================================================================== */
  const KEYS = { R: ['R'], C: ['C'], RL: ['R', 'L'], RC: ['R', 'C'], RLC: ['R', 'L', 'C'], LCR: ['L', 'C', 'R'], CRL: ['C', 'R', 'L'] };
  function branchList(n) { const br = []; for (let i = 0; i < n; i++) br.push([i, -1]); for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) br.push([i, j]); return br; }
  function branchData(net) {
    const n = net.n, nn = n * n, M = net.f.length;
    return branchList(n).map((br) => {
      const re = new Float64Array(M), im = new Float64Array(M);
      for (let k = 0; k < M; k++) {
        if (br[1] < 0) { let xr = 0, xi = 0; for (let j = 0; j < n; j++) { xr += net.Yr[k * nn + br[0] * n + j]; xi += net.Yi[k * nn + br[0] * n + j]; } re[k] = xr; im[k] = xi; }
        else { re[k] = -net.Yr[k * nn + br[0] * n + br[1]]; im[k] = -net.Yi[k * nn + br[0] * n + br[1]]; }
      }
      return { re, im };
    });
  }
  function secY(s, w, out) { // 묶음의 어드미턴스 y(jw)
    let zr, zi, d;
    switch (s.type) {
      case 'R': out[0] = 1 / s.R; out[1] = 0; return;
      case 'C': out[0] = 0; out[1] = w * s.C; return;
      case 'RL': zr = s.R; zi = w * s.L; break;
      case 'RC': if (w === 0) { out[0] = out[1] = 0; return; } zr = s.R; zi = -1 / (w * s.C); break;
      case 'RLC': if (w === 0) { out[0] = out[1] = 0; return; } zr = s.R; zi = w * s.L - 1 / (w * s.C); break;
      case 'LCR': { const gr = 1 / s.R, gi = w * s.C; d = gr * gr + gi * gi; zr = gr / d; zi = w * s.L - gi / d; break; }
      case 'CRL': { if (w === 0) { out[0] = out[1] = 0; return; } const gr = 1 / s.R, gi = -1 / (w * s.L); d = gr * gr + gi * gi; zr = gr / d; zi = -gi / d - 1 / (w * s.C); break; }
      default: throw new Error('모르는 묶음 종류: ' + s.type);
    }
    d = zr * zr + zi * zi; out[0] = zr / d; out[1] = -zi / d;
  }
  const secG0 = (s) => (s.type === 'R' || s.type === 'RL' || s.type === 'LCR' ? 1 / s.R : 0);   // 직류 컨덕턴스
  const secNeg = (s) => s[KEYS[s.type][0]] < 0;
  // 묶음 → 표준꼴 계수: k·1, k·s, k/(s+σ), k·s/(s+σ), k·s/D, k·(s+2α)/D, k·s(s+ω0²/2α)/D   (D = s² + 2αs + ω0²)
  function canon(s) {
    switch (s.type) {
      case 'R': return { k: 1 / s.R };
      case 'C': return { k: s.C };
      case 'RL': return { k: 1 / s.L, sig: s.R / s.L };
      case 'RC': return { k: 1 / s.R, sig: 1 / (s.R * s.C) };
      case 'RLC': return { k: 1 / s.L, al: s.R / (2 * s.L), w2: 1 / (s.L * s.C) };
      case 'LCR': return { k: 1 / s.L, al: 1 / (2 * s.R * s.C), w2: 1 / (s.L * s.C) };
      default: return { k: 1 / s.R, al: 1 / (2 * s.R * s.C), w2: 1 / (s.L * s.C) };
    }
  }
  function addY(yr, yi, off, n, a, b, re, im) {
    yr[off + a * n + a] += re; yi[off + a * n + a] += im;
    if (b >= 0) { yr[off + b * n + b] += re; yi[off + b * n + b] += im; yr[off + a * n + b] -= re; yi[off + a * n + b] -= im; yr[off + b * n + a] -= re; yi[off + b * n + a] -= im; }
  }
  const TMP = new Float64Array(2);
  function modelY(model, w, yr, yi) { // 모델의 포트 어드미턴스 행렬 (w = 0 이면 직류)
    yr.fill(0); yi.fill(0);
    for (const s of model.sections) { secY(s, w, TMP); addY(yr, yi, 0, model.n, s.a, s.b, TMP[0], TMP[1]); }
  }
  // 원자 함수 A(jw): 극점은 정해 두고 계수만 구할 때 쓰는 기저. 묶음 종류와 일대일로 짝이 된다.
  function atomVal(a, w, out) {
    switch (a.t) {
      case 'R': out[0] = 1; out[1] = 0; return;
      case 'C': out[0] = 0; out[1] = w; return;
      case 'RL': { const d = a.sig * a.sig + w * w; out[0] = a.sig / d; out[1] = -w / d; return; }
      case 'RC': { const d = a.sig * a.sig + w * w; out[0] = w * w / d; out[1] = w * a.sig / d; return; }
      default: {
        const dr = a.w2 - w * w, di = 2 * a.al * w, d = dr * dr + di * di; let nr, ni;
        if (a.t === 'RLC') { nr = 0; ni = w; } else if (a.t === 'LCR') { nr = 2 * a.al; ni = w; } else { nr = -w * w; ni = w * a.w2 / (2 * a.al); }
        out[0] = (nr * dr + ni * di) / d; out[1] = (ni * dr - nr * di) / d;
      }
    }
  }
  const atomDc = (a) => (a.t === 'R' ? 1 : a.t === 'RL' ? 1 / a.sig : a.t === 'LCR' ? 2 * a.al / a.w2 : 0);
  function mkSec(a, k, pa, pb) {
    const s = { a: pa, b: pb, type: a.t };
    switch (a.t) {
      case 'R': s.R = 1 / k; break;
      case 'C': s.C = k; break;
      case 'RL': s.L = 1 / k; s.R = a.sig / k; break;
      case 'RC': s.R = 1 / k; s.C = k / a.sig; break;
      case 'RLC': s.L = 1 / k; s.R = 2 * a.al / k; s.C = k / a.w2; break;
      case 'LCR': s.L = 1 / k; s.C = k / a.w2; s.R = a.w2 / (2 * a.al * k); break;
      default: s.R = 1 / k; s.C = k / (2 * a.al); s.L = 2 * a.al / (k * a.w2);
    }
    return s;
  }

  /* =====================================================================
   * 5. 벡터 피팅: 여러 함수가 함께 쓰는 극점 찾기 (완화형, Gustavsen)
   *  wn: 정규화한 각주파수(0 = 직류 점 포함 가능), Fr/Fi: 함수값, Wt: 가중. 반환 { reals:[σ], pairs:[[α, β]] } (정규화 단위, 모두 안정).
   * ===================================================================== */
  function basisRow(w, pr, pi, N, R, I, off) {
    for (let q = 0; q < N; q++) {
      if (pi[q] === 0) { const d = pr[q] * pr[q] + w * w; R[off + q] = -pr[q] / d; I[off + q] = -w / d; }
      else {
        const a = pr[q], b = pi[q], d1 = a * a + (w - b) * (w - b), d2 = a * a + (w + b) * (w + b);
        const t1r = -a / d1, t1i = -(w - b) / d1, t2r = -a / d2, t2i = -(w + b) / d2;
        R[off + q] = t1r + t2r; I[off + q] = t1i + t2i; R[off + q + 1] = -(t1i - t2i); I[off + q + 1] = t1r - t2r; q++;
      }
    }
  }
  // ctl 을 주면 가지 하나를 볼 때마다 틈을 내주고(yield), ctl.over() 이면 그때까지 구한 극점에서 끝낸다.
  function* vfG(wn, Fr, Fi, Wt, N, iters, ctl) {
    const M = wn.length, K = Fr.length; let cut = false;
    let wlo = Infinity, whi = 0; for (let i = 0; i < M; i++) if (wn[i] > 0) { if (wn[i] < wlo) wlo = wn[i]; if (wn[i] > whi) whi = wn[i]; }
    let pr = new Float64Array(N), pi = new Float64Array(N);
    { const np = N >> 1; for (let k = 0; k < np; k++) { const b = np === 1 ? Math.sqrt(wlo * whi) : wlo * Math.pow(whi / wlo, k / (np - 1)); pr[2 * k] = pr[2 * k + 1] = -b / 100; pi[2 * k] = b; pi[2 * k + 1] = -b; } if (N & 1) pr[N - 1] = -Math.sqrt(wlo * whi); }
    const nf = N + 2, nc = nf + N + 1, rows = 2 * M, n1 = N + 1, sr = K * n1 + 1;
    const PhR = new Float64Array(M * N), PhI = new Float64Array(M * N), A = new Float64Array(rows * nc), S = new Float64Array(sr * n1), rhs = new Float64Array(sr);
    let scale = 0; for (let k = 0; k < K; k++) for (let i = 0; i < M; i++) { const m = Wt[k][i] * hyp(Fr[k][i], Fi[k][i]); scale += m * m; }
    scale = Math.sqrt(scale) / M || 1;
    for (let it = 0; it < iters && !cut; it++) {
      for (let i = 0; i < M; i++) basisRow(wn[i], pr, pi, N, PhR, PhI, i * N);
      S.fill(0); rhs.fill(0);
      for (let k = 0; k < K; k++) {
        if (ctl && ctl.due()) { yield ctl.tick; ctl.mark(); if (ctl.over()) { cut = true; break; } }
        A.fill(0);
        for (let i = 0; i < M; i++) {
          const w = Wt[k][i]; if (w === 0) continue;
          const fr = Fr[k][i], fi = Fi[k][i], r0 = 2 * i, r1 = r0 + 1;
          for (let q = 0; q < N; q++) {
            const a = PhR[i * N + q], b = PhI[i * N + q];
            A[q * rows + r0] = w * a; A[q * rows + r1] = w * b;
            A[(nf + q) * rows + r0] = -w * (fr * a - fi * b); A[(nf + q) * rows + r1] = -w * (fr * b + fi * a);
          }
          A[N * rows + r0] = w; A[(N + 1) * rows + r1] = w * wn[i];
          A[(nf + N) * rows + r0] = -w * fr; A[(nf + N) * rows + r1] = -w * fi;
        }
        qr(A, rows, nc, null);
        for (let r = 0; r < n1; r++) for (let c = r; c < n1; c++) S[c * sr + k * n1 + r] = A[(nf + c) * rows + nf + r];
      }
      if (cut) break;
      for (let q = 0; q < N; q++) { let s = 0; for (let i = 0; i < M; i++) s += PhR[i * N + q]; S[q * sr + sr - 1] = s * scale; }
      S[N * sr + sr - 1] = M * scale; rhs[sr - 1] = M * scale;
      let x = lstsq(S, sr, n1, rhs), d = x[N];
      if (!(Math.abs(d) > 1e-8) || !isFinite(d)) { // 완화형이 무너지면 σ 의 상수항을 1 로 두고 다시 푼다
        const m2 = sr - 1, S2 = new Float64Array(m2 * N), r2 = new Float64Array(m2);
        for (let c = 0; c < N; c++) for (let r = 0; r < m2; r++) S2[c * m2 + r] = S[c * sr + r];
        for (let r = 0; r < m2; r++) r2[r] = -S[N * sr + r];
        x = lstsq(S2, m2, N, r2); d = 1;
      }
      const H = []; for (let r = 0; r < N; r++) H.push(new Float64Array(N));
      for (let q = 0; q < N; q++) {
        if (pi[q] === 0) { for (let c = 0; c < N; c++) H[q][c] = -x[c] / d; H[q][q] += pr[q]; }
        else { for (let c = 0; c < N; c++) H[q][c] = -2 * x[c] / d; H[q][q] += pr[q]; H[q][q + 1] += pi[q]; H[q + 1][q] = -pi[q]; H[q + 1][q + 1] = pr[q]; q++; }
      }
      const e = eigReal(H, N), reals = [], pairs = [];
      for (let i = 0; i < N; i++) {
        let a = e.wr[i]; const b = e.wi[i];
        if (!isFinite(a) || !isFinite(b)) continue;
        if (a > 0) a = -a;
        if (Math.abs(b) <= 1e-9 * Math.abs(a) || b === 0) reals.push(a < 0 ? a : -1e-6 * wlo);
        else if (b > 0) pairs.push([Math.min(a, -b / 20000), b]);
      }
      while (reals.length + 2 * pairs.length > N) { if (reals.length) reals.pop(); else pairs.pop(); }
      while (reals.length + 2 * pairs.length < N) reals.push(reals.length ? reals[reals.length - 1] * 1.37 : -Math.sqrt(wlo * whi));
      reals.sort((u, v) => v - u); pairs.sort((u, v) => u[1] - v[1]);
      for (let i = 1; i < reals.length; i++) if (Math.abs(reals[i] - reals[i - 1]) < 1e-6 * Math.abs(reals[i])) reals[i] *= 1.001;
      pr = new Float64Array(N); pi = new Float64Array(N);
      let q = 0; for (const p of pairs) { pr[q] = pr[q + 1] = p[0]; pi[q] = p[1]; pi[q + 1] = -p[1]; q += 2; }
      for (const a of reals) pr[q++] = a;
    }
    const out = { reals: [], pairs: [] };
    for (let q = 0; q < N; q++) { if (pi[q] === 0) out.reals.push(-pr[q]); else { out.pairs.push([-pr[q], pi[q]]); q++; } }
    return out;
  }
  function vf(wn, Fr, Fi, Wt, N, iters) { return drain(vfG(wn, Fr, Fi, Wt, N, iters, null)); }

  /* =====================================================================
   * 6. 맞춤: 데이터 → 모델
   * ===================================================================== */
  // 대역 안의 점 가운데 맞춤에 쓸 점: 로그 간격으로 고르고, 봉우리 · 골 주변을 더한다
  function pickPoints(net, B, Z, band, maxPts) {
    if (band.length <= maxPts) return band.slice();
    const F = net.f, sel = new Uint8Array(F.length), nb = band.length, la = Math.log(F[band[0]]), lb = Math.log(F[band[nb - 1]]), T = Math.round(maxPts * 0.7);
    let p = 0;
    for (let t = 0; t < T; t++) { const lf = la + (lb - la) * t / (T - 1); while (p < nb - 1 && Math.abs(Math.log(F[band[p + 1]]) - lf) <= Math.abs(Math.log(F[band[p]]) - lf)) p++; sel[band[p]] = 1; }
    const series = B.map((b) => (j) => hyp(b.re[j], b.im[j])), nn = net.n * net.n;
    for (let e = 0; e < nn; e++) series.push((j) => (Z.ok[j] ? hyp(Z.re[j * nn + e], Z.im[j * nn + e]) : NaN));
    const ext = [];
    for (const g of series) for (let q = 1; q < nb - 1; q++) { const a = g(band[q - 1]), b = g(band[q]), c = g(band[q + 1]); if (!(a > 0 && b > 0 && c > 0)) continue; if ((b > a && b > c) || (b < a && b < c)) ext.push([Math.abs(Math.log(b / a)) + Math.abs(Math.log(b / c)), q]); }
    ext.sort((u, v) => v[0] - u[0]);
    let budget = maxPts - T;
    for (const e of ext) { if (budget <= 0) break; for (let d = -1; d <= 1; d++) { const j = band[e[1] + d]; if (!sel[j]) { sel[j] = 1; budget--; } } }
    return band.filter((j) => sel[j]);
  }
  // 가지 하나가 직류에서 열려 있는지(캐패시터만), 이어져 있는지(저항 경로)와 직류 컨덕턴스
  function dcKind(net, b, band, dcI, br) {
    const F = net.f;
    if (dcI >= 0) { const g = b.re[dcI], sc = hyp(b.re[band[0]], b.im[band[0]]); return g > 1e-9 * sc ? { open: false, g0: g, flat: true, src: 'dc' } : { open: true, g0: 0, flat: true, src: 'dc' }; }
    const m = Math.max(3, Math.min(12, Math.round(band.length * 0.06))), ix = band.slice(0, m);
    let noisy = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, ph = 0;
    for (const j of ix) { const mag = hyp(b.re[j], b.im[j]); if (mag < 3 * net.epsY[j]) noisy++; const x = Math.log(F[j]), y = Math.log(mag + 1e-300); sx += x; sy += y; sxx += x * x; sxy += x * y; ph += Math.atan2(b.im[j], b.re[j]); }
    ph /= m; const slope = (m * sxy - sx * sy) / (m * sxx - sx * sx || 1);
    if (noisy > m / 2) return { open: true, g0: 0, flat: false, src: 'noise' };
    if (slope > 0.5 && ph > 0.5) return { open: true, g0: 0, flat: true, src: 'auto' };
    const rr = ix.map((j) => b.re[j] / (b.re[j] * b.re[j] + b.im[j] * b.im[j])), r0 = median(rr.slice(0, 3));
    if (!(r0 > 0)) return { open: true, g0: 0, flat: false, src: 'auto' };
    let flat = false; if (rr[0] > 0 && rr[m - 1] > 0) flat = Math.abs(Math.log(rr[m - 1] / rr[0]) / Math.log(F[ix[m - 1]] / F[ix[0]])) < 0.15;
    return { open: false, g0: 1 / r0, flat, src: 'auto' };
  }
  function atomsFor(pol, open, positive, extra) {
    const out = [];
    if (!open) out.push({ t: 'R' });
    out.push({ t: 'C' });
    const reals = positive && extra ? pol.reals.concat(extra) : pol.reals;
    for (const sig of reals) { if (!open) out.push({ t: 'RL', sig }); if (open || positive) out.push({ t: 'RC', sig }); }
    for (const p of pol.pairs) { const al = p[0], w2 = p[0] * p[0] + p[1] * p[1]; out.push({ t: 'RLC', al, w2 }); if (!open) out.push({ t: 'LCR', al, w2 }); if (open || positive) out.push({ t: 'CRL', al, w2 }); }
    return out;
  }
  // 극점을 정해 둔 채 가지 하나의 계수를 구한다. dc: { g0, wt } 이면 직류 컨덕턴스 줄을 더한다.
  function solveBranch(at, ws, fr, fi, wt, dc, positive) {
    const M = ws.length, n = at.length, rows = 2 * M + (dc ? 1 : 0), A = new Float64Array(rows * n), b = new Float64Array(rows), t = new Float64Array(2);
    for (let j = 0; j < n; j++) { for (let i = 0; i < M; i++) { atomVal(at[j], ws[i], t); A[j * rows + 2 * i] = wt[i] * t[0]; A[j * rows + 2 * i + 1] = wt[i] * t[1]; } if (dc) A[j * rows + 2 * M] = dc.wt * atomDc(at[j]); }
    for (let i = 0; i < M; i++) { b[2 * i] = wt[i] * fr[i]; b[2 * i + 1] = wt[i] * fi[i]; }
    if (dc) b[2 * M] = dc.wt * dc.g0;
    const x = positive ? nnls(A, rows, n, b) : lstsq(A, rows, n, b);
    let rss = 0, imp = new Float64Array(n), res = new Float64Array(2 * M);
    for (let i = 0; i < 2 * M; i++) { let s = -b[i]; for (let j = 0; j < n; j++) s += A[j * rows + i] * x[j]; res[i] = s; rss += s * s; }
    for (let j = 0; j < n; j++) { let m = 0; for (let i = 0; i < M; i++) m = Math.max(m, hyp(A[j * rows + 2 * i], A[j * rows + 2 * i + 1])); imp[j] = Math.abs(x[j]) * Math.max(m, dc ? Math.abs(A[j * rows + 2 * M]) / 30 : 0); }
    return { x, rss, imp, res };
  }

  /* 모델과 데이터의 차이. 데이터의 자릿수 한계(반올림 오차)보다 작은 차이는 0 으로 치고, 그것을 넘는 만큼만 데이터 크기에 대한 비율로 센다.
   * 포트 어드미턴스 Y(직렬 경로에 민감)와 임피던스 Z(접지 쪽 가지에 민감)를 함께 본다. T 는 mkTargets 가 만든 표. */
  function* compareG(model, T, ctl) {
    const n = T.n, nn = n * n, m = T.w.length, yr = new Float64Array(nn), yi = new Float64Array(nn), zr = new Float64Array(nn), zi = new Float64Array(nn);
    const ef = new Float64Array(m), o = { rms: 0, max: 0, fMax: 0, what: '', rmsZ: 0, maxZ: 0, rmsY: 0, maxY: 0, ef };
    let sy = 0, cy = 0, sz = 0, cz = 0;
    for (let i = 0; i < m; i++) {
      if (ctl && (i & 15) === 15 && ctl.due()) { yield ctl.tick; ctl.mark(); }   // 점이 수만 개인 파일에서도 화면이 멈추지 않게
      modelY(model, T.w[i], yr, yi);
      const zok = n > 1 && T.zok[i] && cinv(n, yr, yi, zr, zi) > 1e-14;
      for (let a = 0; a < n; a++) for (let b = a; b < n; b++) {
        const e = a * n + b, k = i * nn + e;
        let r = Math.max(0, hyp(yr[e] - T.Yr[k], yi[e] - T.Yi[k]) - T.ey[i]) / (hyp(T.Yr[k], T.Yi[k]) + T.ey[i] + T.fy[i]); sy += r * r; cy++;
        if (r > o.maxY) o.maxY = r; if (r > ef[i]) ef[i] = r; if (r > o.max) { o.max = r; o.fMax = T.w[i] / TWO_PI; o.what = 'Y' + (a + 1) + (b + 1); }
        if (zok) { r = Math.max(0, hyp(zr[e] - T.Zr[k], zi[e] - T.Zi[k]) - T.ez[i]) / (hyp(T.Zr[k], T.Zi[k]) + T.ez[i] + T.fz[i]); sz += r * r; cz++; if (r > o.maxZ) o.maxZ = r; if (r > ef[i]) ef[i] = r; if (r > o.max) { o.max = r; o.fMax = T.w[i] / TWO_PI; o.what = 'Z' + (a + 1) + (b + 1); } }
      }
    }
    o.rmsY = Math.sqrt(sy / (cy || 1)); o.rmsZ = Math.sqrt(sz / (cz || 1)); o.rms = Math.sqrt((sy + sz) / ((cy + cz) || 1));
    return o;
  }
  function compare(model, T) { return drain(compareG(model, T, null)); }
  const KY = 2, KZ = 1.5;   // 잡음 어림에 곱하는 여유(시험에서 실제 반올림 오차는 어림의 2배 · 1.25배를 넘지 않았다)
  function mkTargets(net, Z, ix, dcT) {
    const n = net.n, nn = n * n, m = ix.length;
    const T = { n, w: new Float64Array(m), Yr: new Float64Array(m * nn), Yi: new Float64Array(m * nn), Zr: new Float64Array(m * nn), Zi: new Float64Array(m * nn), zok: new Uint8Array(m), wy: new Float64Array(m * nn), wz: new Float64Array(m * nn),
      ey: new Float64Array(m), ez: new Float64Array(m), fy: new Float64Array(m), fz: new Float64Array(m), dc: dcT || [] };
    for (let i = 0; i < m; i++) {
      const j = ix[i]; T.w[i] = TWO_PI * net.f[j];
      let ym = 0, zm = 0;
      for (let e = 0; e < nn; e++) { T.Yr[i * nn + e] = net.Yr[j * nn + e]; T.Yi[i * nn + e] = net.Yi[j * nn + e]; ym = Math.max(ym, hyp(net.Yr[j * nn + e], net.Yi[j * nn + e])); }
      const zok = Z.ok[j] && isFinite(net.epsZ[j]); T.zok[i] = zok ? 1 : 0;
      if (zok) for (let e = 0; e < nn; e++) { T.Zr[i * nn + e] = Z.re[j * nn + e]; T.Zi[i * nn + e] = Z.im[j * nn + e]; zm = Math.max(zm, hyp(Z.re[j * nn + e], Z.im[j * nn + e])); }
      T.ey[i] = KY * net.epsY[j]; T.ez[i] = zok ? KZ * net.epsZ[j] : 0; T.fy[i] = 3e-3 * ym; T.fz[i] = 1e-3 * zm;
      for (let e = 0; e < nn; e++) {
        T.wy[i * nn + e] = 1 / (hyp(T.Yr[i * nn + e], T.Yi[i * nn + e]) + net.epsY[j] + 1e-4 * ym + 1e-300);
        T.wz[i * nn + e] = zok ? 1 / (hyp(T.Zr[i * nn + e], T.Zi[i * nn + e]) + net.epsZ[j] + 1e-4 * zm + 1e-300) : 0;
      }
    }
    return T;
  }
  /* 소자값 다듬기: 묶음의 틀(종류 · 부호)은 그대로 두고 값의 크기만 움직여, 포트에서 본 Y 와 Z 가 데이터와 겹치게 한다(Levenberg–Marquardt).
   * pen = { w: [각주파수…], mu } 를 주면 그 주파수들에서 Re Y 의 가장 작은 고유값이 음수가 되는 만큼을 벌점으로 더한다(수동성 쪽으로 민다).
   * qlim(ω0) 를 주면 공진 묶음의 감쇠 α 가 그 값보다 작아지는 만큼을 벌점으로 더한다(점 사이에 숨는 뾰족한 공진을 막는다).
   *
   * 계산 방법. 묶음 하나의 어드미턴스가 Δy 만큼 바뀌면 포트 Y 는 그 가지가 잇는 포트 자리에서만 Δy 만큼, 포트 Z 는 −Δy·(Z·u)(uᵀ·Z) 만큼 바뀐다
   * (u: 가지가 잇는 포트를 가리키는 벡터). 그래서 "식의 수 × 값의 수" 크기의 야코비안을 통째로 만들지 않고, 주파수마다 "가지 × 가지" 행렬 H 와
   * 가지별 벡터 v 만 만들어 JᵀJ 와 Jᵀr 을 조립한다. 값의 수 P, 다듬기 점 수 M 일 때 조립에 P²·M 쯤이 들고 포트 수에는 거의 매이지 않는다.
   * 직류 저항 · 수동성 벌점 · 감쇠 벌점처럼 몇 줄 안 되는 식은 줄마다 따로 더한다.
   *
   * 도는 횟수는 예전 계산량(값의 수² × 식의 수)을 기준으로 줄인다: 값이 230개쯤까지는 30번, 500개면 6번, 그보다 크면 4번.
   * ctl = { due(), mark(), over(), tick } 을 주면 오래 걸릴 때 중간중간 yield 하고(화면이 멈추지 않게), over() 이면 그때까지 받아들인 값에서 끝낸다. */
  function* polishG(model, T, maxIt, pen, qlim, ctl) {
    const n = T.n, nn = n * n, Mp = T.w.length, secs = model.sections, ns = secs.length, par = [], pfirst = new Int32Array(ns).fill(-1);
    secs.forEach((s, si) => { if (!s.comp) { pfirst[si] = par.length; for (const key of KEYS[s.type]) par.push({ s: si, key }); } });
    const P = par.length; if (!P || !Mp) return { it: 0 };
    if (ctl && ctl.over()) return { it: 0, cut: true };
    const qs = []; if (qlim) secs.forEach((s, si) => { if (!s.comp && (s.type === 'RLC' || s.type === 'LCR' || s.type === 'CRL')) qs.push(si); });
    const np = n * (n + 1) / 2, useZ = n > 1, perF = 2 * np * (useZ ? 2 : 1), R0 = Mp * perF + T.dc.length, Gp = pen ? pen.w.length : 0, R1 = R0 + Gp, R = R1 + qs.length, M2 = 2 * Mp;
    // 가지 번호(모델에 실제로 있는 가지만)와 포트 쌍 → 위삼각 번호
    const bmap = new Map(), ba = [], bb = [], sb = new Int32Array(ns);
    secs.forEach((s, si) => { const key = s.a + ':' + s.b; let k = bmap.get(key); if (k === undefined) { k = ba.length; bmap.set(key, k); ba.push(s.a); bb.push(s.b); } sb[si] = k; });
    const nb = ba.length, eu = new Int32Array(nn); { let u = 0; for (let a = 0; a < n; a++) for (let b = a; b < n; b++) { eu[a * n + b] = eu[b * n + a] = u++; } }
    const pb = new Int32Array(P); for (let p = 0; p < P; p++) pb[p] = sb[par[p].s];
    const qVal = (q) => { const c = canon(secs[qs[q]]), a = c.w2 > 0 ? qlim(Math.sqrt(c.w2)) : 0, v = Math.abs(c.al); return v < a ? Math.log(a / v) : 0; };
    const sy = new Float64Array(ns * Mp * 2), YbR = new Float64Array(Mp * nn), YbI = new Float64Array(Mp * nn), res = new Float64Array(R);
    const ZaR = new Float64Array(Mp * nn), ZaI = new Float64Array(Mp * nn), zokA = new Uint8Array(Mp);
    const yr = new Float64Array(nn), yi = new Float64Array(nn), zr = new Float64Array(nn), zi = new Float64Array(nn), t = new Float64Array(2);
    const pg = Gp ? new Float64Array(ns * Gp) : null, PbR = Gp ? new Float64Array(Gp * nn) : null, psc = Gp ? new Float64Array(Gp) : null, gr = new Float64Array(nn);
    const fill = (i, out) => {
      let o = i * perF;
      for (let a = 0; a < n; a++) for (let b = a; b < n; b++) { const e = a * n + b, k = i * nn + e, w = T.wy[k]; out[o++] = w * (yr[e] - T.Yr[k]); out[o++] = w * (yi[e] - T.Yi[k]); }
      if (useZ) {
        const ok = T.zok[i] && cinv(n, yr, yi, zr, zi) > 1e-14;
        zokA[i] = ok ? 1 : 0; if (ok) { ZaR.set(zr, i * nn); ZaI.set(zi, i * nn); }
        for (let a = 0; a < n; a++) for (let b = a; b < n; b++) { const e = a * n + b, k = i * nn + e, w = ok ? T.wz[k] : 0; out[o++] = w * (zr[e] - T.Zr[k]); out[o++] = w * (zi[e] - T.Zi[k]); }
      }
    };
    const dcRes = (out) => { T.dc.forEach((d, q) => { let g = 0; for (const s of secs) if (s.a === d.a && s.b === d.b) g += secG0(s); out[Mp * perF + q] = d.wt * (g - d.g0) / d.g0; }); };
    const penAt = (g, out) => { const l = symMinEig(gr, n) - 1e-6 * psc[g]; out[R0 + g] = l < 0 ? pen.mu * l / psc[g] : 0; };
    const addG = (M, off, a, b, v) => { M[off + a * n + a] += v; if (b >= 0) { M[off + b * n + b] += v; M[off + a * n + b] -= v; M[off + b * n + a] -= v; } };
    const evalAll = () => {
      YbR.fill(0); YbI.fill(0);
      for (let si = 0; si < ns; si++) { const s = secs[si]; for (let i = 0; i < Mp; i++) { secY(s, T.w[i], t); sy[(si * Mp + i) * 2] = t[0]; sy[(si * Mp + i) * 2 + 1] = t[1]; addY(YbR, YbI, i * nn, n, s.a, s.b, t[0], t[1]); } }
      for (let i = 0; i < Mp; i++) { for (let e = 0; e < nn; e++) { yr[e] = YbR[i * nn + e]; yi[e] = YbI[i * nn + e]; } fill(i, res); }
      dcRes(res);
      if (Gp) {
        PbR.fill(0);
        for (let si = 0; si < ns; si++) { const s = secs[si]; for (let g = 0; g < Gp; g++) { secY(s, pen.w[g], t); pg[si * Gp + g] = t[0]; addG(PbR, g * nn, s.a, s.b, t[0]); } }
        for (let g = 0; g < Gp; g++) { for (let e = 0; e < nn; e++) gr[e] = PbR[g * nn + e]; penAt(g, res); }
      }
      for (let q = 0; q < qs.length; q++) res[R1 + q] = qVal(q);
      let c = 0; for (let r = 0; r < R; r++) c += res[r] * res[r];
      return isFinite(c) ? c : Infinity;
    };
    if (Gp) for (let g = 0; g < Gp; g++) { modelY(model, pen.w[g], yr, yi); let sc = 0; for (let e = 0; e < nn; e++) sc = Math.max(sc, hyp(yr[e], yi[e])); psc[g] = sc || 1; }
    let cost = evalAll(), lam = 1e-3, it = 0, small = 0, cut = false; const cost0 = cost, h = 1e-6, itMax = Math.max(4, Math.min(maxIt || 30, Math.floor(3e9 / (0.5 * P * P * R + 8 * P * R))));
    const JTJ = new Float64Array(P * P), g = new Float64Array(P), Aw = new Float64Array(P * P), old = new Float64Array(P), nbv = new Float64Array(P), jrow = new Float64Array(P);
    const D = new Float64Array(P * M2), V = new Float64Array(nb * M2), Hr = new Float64Array(nb * nb * Mp), Hi = new Float64Array(nb * nb * Mp), XY = new Float64Array(nb * M2);
    const CY = new Float64Array(nb * np), AZr = new Float64Array(nb * np), AZi = new Float64Array(nb * np), Lr = new Float64Array(n), Li = new Float64Array(n), Rr = new Float64Array(n), Ri = new Float64Array(n), quadB = new Float64Array(nb), jq = new Float64Array(3);
    // 값 p 를 조금(1+h 배) 키웠을 때 그 묶음의 어드미턴스가 바뀌는 비율 dy/d(ln p): 다듬기 점마다 (실수, 허수)
    const fdRow = (p) => {
      const si = par[p].s, s = secs[si], key = par[p].key, v0 = s[key], o = p * M2;
      s[key] = v0 * (1 + h);
      for (let i = 0; i < Mp; i++) { secY(s, T.w[i], t); D[o + 2 * i] = (t[0] - sy[(si * Mp + i) * 2]) / h; D[o + 2 * i + 1] = (t[1] - sy[(si * Mp + i) * 2 + 1]) / h; }
      s[key] = v0;
    };
    // 다듬기 점 i 에서: 가지 k 의 어드미턴스가 1 만큼 바뀔 때 잔차가 바뀌는 양 A_k(성분마다) → H_kl = Σ conj(A_k)·A_l,  v_k = Σ conj(A_k)·r
    const buildH = (i) => {
      const o = i * perF, zok = useZ && zokA[i] === 1;
      CY.fill(0);
      for (let k = 0; k < nb; k++) {
        const a = ba[k], b = bb[k], kk = k * np;
        CY[kk + eu[a * n + a]] = T.wy[i * nn + a * n + a];
        if (b >= 0) { const lo = Math.min(a, b), hi = Math.max(a, b); CY[kk + eu[b * n + b]] = T.wy[i * nn + b * n + b]; CY[kk + eu[lo * n + hi]] = -T.wy[i * nn + lo * n + hi]; }
        if (zok) {
          for (let r = 0; r < n; r++) {
            Lr[r] = ZaR[i * nn + r * n + a]; Li[r] = ZaI[i * nn + r * n + a]; Rr[r] = ZaR[i * nn + a * n + r]; Ri[r] = ZaI[i * nn + a * n + r];
            if (b >= 0) { Lr[r] -= ZaR[i * nn + r * n + b]; Li[r] -= ZaI[i * nn + r * n + b]; Rr[r] -= ZaR[i * nn + b * n + r]; Ri[r] -= ZaI[i * nn + b * n + r]; }
          }
          for (let p = 0; p < n; p++) for (let q = p; q < n; q++) { const w = T.wz[i * nn + p * n + q], u = kk + eu[p * n + q]; AZr[u] = -w * (Lr[p] * Rr[q] - Li[p] * Ri[q]); AZi[u] = -w * (Lr[p] * Ri[q] + Li[p] * Rr[q]); }
        }
      }
      for (let k = 0; k < nb; k++) {
        const kk = k * np; let vr = 0, vi = 0;
        for (let u = 0; u < np; u++) {
          const c = CY[kk + u]; if (c !== 0) { vr += c * res[o + 2 * u]; vi += c * res[o + 2 * u + 1]; }
          if (zok) { const ar = AZr[kk + u], ai = AZi[kk + u], rr = res[o + 2 * np + 2 * u], ri = res[o + 2 * np + 2 * u + 1]; vr += ar * rr + ai * ri; vi += ar * ri - ai * rr; }
        }
        V[k * M2 + 2 * i] = vr; V[k * M2 + 2 * i + 1] = vi;
        for (let l = k; l < nb; l++) {
          const ll = l * np; let hr = 0, hi = 0;
          for (let u = 0; u < np; u++) { hr += CY[kk + u] * CY[ll + u]; if (zok) { const ar = AZr[kk + u], ai = AZi[kk + u], br = AZr[ll + u], bi = AZi[ll + u]; hr += ar * br + ai * bi; hi += ar * bi - ai * br; } }
          Hr[(k * nb + l) * Mp + i] = hr; Hi[(k * nb + l) * Mp + i] = hi;
          if (l !== k) { Hr[(l * nb + k) * Mp + i] = hr; Hi[(l * nb + k) * Mp + i] = -hi; }
        }
      }
    };
    // JᵀJ 의 p 행(위삼각)과 Jᵀr 의 p 번째: (JᵀJ)pq = Σ_i Re[conj(dy_p)·dy_q·H(가지 p, 가지 q)],  (Jᵀr)p = Σ_i Re[conj(dy_p)·v(가지 p)]
    const asmRow = (p) => {
      const kp = pb[p], op = p * M2;
      for (let l = 0; l < nb; l++) {
        const hb = (kp * nb + l) * Mp, xo = l * M2;
        for (let i = 0; i < Mp; i++) { const dr = D[op + 2 * i], di = D[op + 2 * i + 1], hr = Hr[hb + i], hi = Hi[hb + i]; XY[xo + 2 * i] = dr * hr + di * hi; XY[xo + 2 * i + 1] = di * hr - dr * hi; }
      }
      let s = 0; const vo = kp * M2; for (let i = 0; i < M2; i++) s += D[op + i] * V[vo + i]; g[p] = s;
      for (let q = p; q < P; q++) { const oq = q * M2, xo = pb[q] * M2; let d = 0; for (let i = 0; i < M2; i++) d += D[oq + i] * XY[xo + i]; JTJ[p * P + q] = d; }
    };
    // 직류 저항 식: 그 가지의 묶음 가운데 직류로 이어지는 것만 관여한다
    const dcRows = () => {
      for (let q = 0; q < T.dc.length; q++) {
        const d = T.dc[q], k = bmap.get(d.a + ':' + d.b); if (k === undefined) continue;
        const idx = [], val = [], rq = res[Mp * perF + q];
        for (let p = 0; p < P; p++) if (pb[p] === k) { const s = secs[par[p].s], key = par[p].key, v0 = s[key], g0 = secG0(s); s[key] = v0 * (1 + h); const j = d.wt * (secG0(s) - g0) / d.g0 / h; s[key] = v0; if (j !== 0) { idx.push(p); val.push(j); } }
        for (let x = 0; x < idx.length; x++) { g[idx[x]] += val[x] * rq; for (let y = x; y < idx.length; y++) JTJ[idx[x] * P + idx[y]] += val[x] * val[y]; }
      }
    };
    // 수동성 벌점 식(지금 음수인 주파수만): 가장 작은 고유값의 변화 = 고유벡터 v 로 본 가지의 몫 (v_a − v_b)² × Re(dy)
    const penRow = (gI) => {
      const rg = res[R0 + gI]; if (rg === 0) return;
      for (let e = 0; e < nn; e++) gr[e] = PbR[gI * nn + e];
      const vv = symMinVec(gr, n).v, f = pen.mu / psc[gI];
      for (let k = 0; k < nb; k++) { const dq = bb[k] < 0 ? vv[ba[k]] : vv[ba[k]] - vv[bb[k]]; quadB[k] = dq * dq; }
      for (let p = 0; p < P; p++) { const si = par[p].s, s = secs[si], key = par[p].key, v0 = s[key]; s[key] = v0 * (1 + h); secY(s, pen.w[gI], t); s[key] = v0; jrow[p] = f * ((t[0] - pg[si * Gp + gI]) / h) * quadB[pb[p]]; }
      for (let p = 0; p < P; p++) { const a = jrow[p]; if (a === 0) continue; g[p] += a * rg; const o = p * P; for (let q = p; q < P; q++) JTJ[o + q] += a * jrow[q]; }
    };
    // 감쇠 벌점 식: 자기 묶음의 값에만 매인다
    const qRows = () => {
      for (let q = 0; q < qs.length; q++) {
        const si = qs[q], s = secs[si], p0 = pfirst[si], cnt = KEYS[s.type].length, base = res[R1 + q]; let any = false;
        for (let c = 0; c < cnt; c++) { const key = par[p0 + c].key, v0 = s[key]; s[key] = v0 * (1 + h); jq[c] = (qVal(q) - base) / h; s[key] = v0; if (jq[c] !== 0) any = true; }
        if (!any) continue;
        for (let c = 0; c < cnt; c++) { if (jq[c] === 0) continue; g[p0 + c] += jq[c] * base; for (let e = c; e < cnt; e++) JTJ[(p0 + c) * P + p0 + e] += jq[c] * jq[e]; }
      }
    };
    for (; it < itMax && !cut; it++) {
      for (let p = 0; p < P; p++) fdRow(p);
      for (let i = 0; i < Mp; i++) buildH(i);
      for (let p = 0; p < P && !cut; p++) { asmRow(p); if (ctl && (p & 7) === 7 && ctl.due()) { yield ctl.tick; ctl.mark(); if (ctl.over()) cut = true; } }
      if (cut) break;
      dcRows();
      for (let gI = 0; gI < Gp && !cut; gI++) { penRow(gI); if (ctl && ctl.due()) { yield ctl.tick; ctl.mark(); if (ctl.over()) cut = true; } }
      if (cut) break;
      qRows();
      for (let a = 0; a < P; a++) for (let b = a + 1; b < P; b++) JTJ[b * P + a] = JTJ[a * P + b];
      let done = false, dmax = 0; for (let a = 0; a < P; a++) dmax = Math.max(dmax, JTJ[a * P + a]);
      for (let tr = 0; tr < 12 && !done && !cut; tr++) {
        Aw.set(JTJ); for (let a = 0; a < P; a++) Aw[a * P + a] += lam * (JTJ[a * P + a] + 1e-9 * dmax);   // 민감도가 0 에 가까운 값이 있어도 풀리게 가장 큰 대각 성분에 견준 바닥을 둔다
        let pd = true;
        for (let j = 0; j < P; j++) {
          if (!cholCol(Aw, P, j)) { pd = false; break; }
          if (ctl && (j & 15) === 15 && ctl.due()) { yield ctl.tick; ctl.mark(); if (ctl.over()) { cut = true; break; } }
        }
        if (cut) break;
        if (!pd) { lam *= 10; continue; }
        for (let a = 0; a < P; a++) nbv[a] = -g[a];
        const d = cholBack(Aw, P, nbv);
        for (let p = 0; p < P; p++) { const s = secs[par[p].s]; old[p] = s[par[p].key]; s[par[p].key] = old[p] * Math.exp(Math.max(-1.5, Math.min(1.5, d[p]))); }
        const c2 = evalAll();
        if (c2 < cost) { small = (cost - c2) < 1e-5 * cost ? small + 1 : 0; cost = c2; lam = Math.max(lam / 4, 1e-10); done = true; }
        else { for (let p = 0; p < P; p++) secs[par[p].s][par[p].key] = old[p]; lam *= 5; }
      }
      if (cut) break;
      if (!done) { evalAll(); break; }
      if (small >= 2 || cost < 1e-22) break;
    }
    return { it, cost0, cost, cut };
  }
  function polish(model, T, maxIt, pen, qlim) { return drain(polishG(model, T, maxIt, pen, qlim, null)); }
  /* 묶음마다 "자기 가지 전체 어드미턴스에서 차지하는 몫"의 최댓값(맞춤 점 전체와 직류에서). */
  function secShare(model, ws) {
    const secs = model.sections, t = new Float64Array(2), M = ws.length, key = (s) => s.a + ':' + s.b, tot = new Map(), g0 = new Map();
    const ys = secs.map((s) => { const a = new Float64Array(2 * M); for (let i = 0; i < M; i++) { secY(s, ws[i], t); a[2 * i] = t[0]; a[2 * i + 1] = t[1]; } return a; });
    secs.forEach((s, q) => { const k = key(s); if (!tot.has(k)) { tot.set(k, new Float64Array(2 * M)); g0.set(k, 0); } const T = tot.get(k); for (let i = 0; i < 2 * M; i++) T[i] += ys[q][i]; g0.set(k, g0.get(k) + secG0(s)); });
    return secs.map((s, q) => {
      const T = tot.get(key(s)), G = g0.get(key(s)); let m = 0;
      for (let i = 0; i < M; i++) { const d = hyp(T[2 * i], T[2 * i + 1]); if (d > 0) m = Math.max(m, hyp(ys[q][2 * i], ys[q][2 * i + 1]) / d); }
      if (G !== 0) m = Math.max(m, Math.abs(secG0(s) / G));
      return m;
    });
  }
  /* 맞춤 점 어디에서도 자기 가지 전체 어드미턴스의 thr 배를 못 넘는 묶음은 뺀다(잡음에 맞춰진 허수 묶음). 뺀 개수를 돌려준다. */
  function prune(model, ws, thr) {
    const secs = model.sections, sh = secShare(model, ws), keep = secs.filter((s, q) => s.comp || sh[q] >= thr);
    if (!keep.length || keep.length === secs.length) return 0;
    model.sections = keep; return secs.length - keep.length;
  }
  /* 대역 안에서는 아무 차이도 못 만들면서 값만 터무니없이 큰(작은) 소자를 다듬는다. 회로 해석기의 자릿수 손실을 막기 위한 것.
   *  - 직렬 캐패시터가 대역 맨 아래에서도 나머지의 1만분의 1보다 작은 임피던스이면 그 값에서 멈춘다(직류 차단은 유지).
   *  - 직렬 인덕터가 대역 맨 위에서도 무시할 만하면 뺀다. 직렬 저항이 무시할 만하면 뺀다. */
  function tidy(model, wlo, whi) {
    let changed = 0;
    for (const s of model.sections) {
      const sg = secNeg(s) ? -1 : 1, R = Math.abs(s.R || 0), L = Math.abs(s.L || 0), C = Math.abs(s.C || 0);
      if (s.type === 'RLC') {
        const cmax = 1e4 / (wlo * Math.max(R, wlo * L)); if (C > cmax) { s.C = sg * cmax; changed++; }
        if (whi * L < 1e-5 * Math.max(R, 1 / (whi * Math.abs(s.C)))) { s.type = 'RC'; delete s.L; changed++; }
      }
      if (s.type === 'RC') {
        const cmax = 1e4 / (wlo * R); if (Math.abs(s.C) > cmax) { s.C = sg * cmax; changed++; }
        if (sg > 0 && R < 1e-6 / (whi * Math.abs(s.C))) { s.type = 'C'; delete s.R; changed++; }
      } else if (s.type === 'RL') {
        if (whi * L < 1e-5 * R) { s.type = 'R'; delete s.L; changed++; }
        else if (R < 1e-9 * wlo * L) { s.R = sg * 1e-9 * wlo * L; changed++; }
      }
    }
    return changed;
  }
  /* 수동성: Re Y(jw) 의 가장 작은 고유값이 음수가 되는 곳이 있는지 촘촘히 본다. */
  function* passivityG(model, wlo, whi, ctl) {
    const n = model.n, nn = n * n, yr = new Float64Array(nn), yi = new Float64Array(nn), grid = [];
    const a = Math.log(wlo / 1e3), b = Math.log(whi * 1e3), steps = Math.ceil((b - a) / Math.LN10 * 60);
    for (let i = 0; i <= steps; i++) grid.push(Math.exp(a + (b - a) * i / steps));
    for (const s of model.sections) { const c = canon(s); if (c.w2) { const w0 = Math.sqrt(c.w2), q = Math.min(0.5, Math.abs(c.al) / w0); for (const m of [-3, -1.5, -0.7, -0.3, 0, 0.3, 0.7, 1.5, 3]) { const w = w0 * (1 + m * q); if (w > 0) grid.push(w); } } else if (c.sig) grid.push(Math.abs(c.sig)); }
    grid.sort((x, y) => x - y);
    const G = grid.length, lam = new Float64Array(G), bad = new Uint8Array(G), bands = [];
    let minRel = 0, wMin = 0, minLam = 0;
    for (let i = 0; i < G; i++) {
      if (ctl && (i & 31) === 31 && ctl.due()) { yield ctl.tick; ctl.mark(); }
      modelY(model, grid[i], yr, yi);
      let sc = 0; for (let e = 0; e < nn; e++) sc = Math.max(sc, Math.abs(yr[e]), Math.abs(yi[e]));
      const l = symMinEig(yr, n); lam[i] = l;
      if (l < -1e-9 * sc) { bad[i] = 1; if (l / sc < minRel) { minRel = l / sc; wMin = grid[i]; minLam = l; } }
    }
    for (let i = 0; i < G; i++) if (bad[i]) { let j = i, dep = 0, ip = i; while (j < G && bad[j]) { if (-lam[j] > dep) { dep = -lam[j]; ip = j; } j++; } bands.push({ i1: i, i2: j - 1, w1: grid[i], w2: grid[j - 1], wp: grid[ip], depth: dep, lo: i === 0, hi: j === G }); i = j; }
    modelY(model, 0, yr, yi); const dcLam = symMinEig(yr, n); let dsc = 0; for (let e = 0; e < nn; e++) dsc = Math.max(dsc, Math.abs(yr[e]));
    const dcBad = dcLam < -1e-9 * dsc;
    return { ok: !bands.length && !dcBad, bands, dcBad, dcLam, minRel, minLam, fMin: wMin / TWO_PI, points: G };
  }
  function passivity(model, wlo, whi) { return drain(passivityG(model, wlo, whi, null)); }
  // 수동성이 깨진 대역마다 포트에 작은 양(+)의 가지를 더해 메운다. 더한 가지 수를 돌려준다.
  function* compensateG(model, wlo, whi, ctl) {
    let added = 0;
    for (let round = 0; round < 12; round++) {
      const p = yield* passivityG(model, wlo, whi, ctl); if (p.ok) break;
      const boost = 1.5 * Math.pow(1.6, round), add = [];
      if (p.dcBad) add.push({ type: 'R', R: 1 / (1.05 * -p.dcLam * boost) });
      for (const bd of p.bands) {
        if (bd.lo) { const sig = bd.w2, g = boost * bd.depth * (bd.wp * bd.wp + sig * sig) / (bd.wp * bd.wp); add.push({ type: 'RC', R: 1 / g, C: g / sig }); }
        else if (bd.hi) { const sig = bd.w1 / 2, g = boost * bd.depth / 0.8; add.push({ type: 'RC', R: 1 / g, C: g / sig }); }
        else { const w0 = bd.wp, al2 = Math.max(1.5 * (bd.w2 - bd.w1), w0 / 10), g = boost * bd.depth, R = 1 / g, L = R / al2; add.push({ type: 'RLC', R, L, C: 1 / (L * w0 * w0) }); }
      }
      for (const s of add) for (let i = 0; i < model.n; i++) { model.sections.push(Object.assign({ a: i, b: -1, comp: true }, s)); added++; }
    }
    return added;
  }
  function compensate(model, wlo, whi) { return drain(compensateG(model, wlo, whi, null)); }
  function modelStats(model) {
    const o = { sections: 0, R: 0, L: 0, C: 0, neg: 0, comp: 0 };
    for (const s of model.sections) { o.sections++; if (secNeg(s)) o.neg++; if (s.comp) o.comp++; for (const k of KEYS[s.type]) o[k]++; }
    return o;
  }

  /* 수동성 맞추기(선형). 묶음마다 어드미턴스 배율 c 를 미지수로 두고(c = 1 이 지금 값), 맞춤 점에서의 응답 변화를 가장 작게 하면서
   * 위반 주파수에서 vᵀ·Re Y·v ≥ (작은 양수) 가 되도록 다시 푼다(v: 그 주파수에서 가장 작은 고유값의 고유벡터). 부등식 조건이라
   * 이미 넉넉한 곳을 일부러 끌어내리지 않는다. 위반이 없어질 때까지 조건을 늘려 가며 되풀이한다.
   * 묶음 하나는 자기 가지의 식에만 나오므로 식을 가지별 블록으로 나눠 푼다(lsiB) — 포트가 많아도 가지 하나 크기의 계산만 든다.
   * E = { ws, brs, wt, dcRow }. 반환 { rounds, ok }.  ctl 을 주면 바퀴 사이에 yield 하고, over() 이면 그만둔다. */
  function* enforceG(model, E, wlo, whi, maxRounds, ctl) {
    const n = model.n, nn = n * n, M = E.ws.length, K = E.brs.length, t = new Float64Array(2), yr = new Float64Array(nn), yi = new Float64Array(nn);
    const RHO = 1e-2, MARG = 5e-5, cons = [];
    const quad = (s, v) => { const d = s.b < 0 ? v[s.a] : v[s.a] - v[s.b]; return d * d; };
    const reAt = (s, w) => { if (w === 0) return secG0(s); secY(s, w, t); return t[0]; };
    let rounds = 0, p = yield* passivityG(model, wlo, whi, ctl);
    while (!p.ok && rounds < (maxRounds || 30)) {
      if (ctl) { if (ctl.over()) break; if (ctl.due()) { yield ctl.tick; ctl.mark(); if (ctl.over()) break; } }
      rounds++;
      const addCon = (w) => { if (!cons.some((c) => Math.abs(c.w - w) <= 1e-9 * w)) cons.push({ w, v: null, sc: 1 }); };
      if (p.dcBad) addCon(0);
      for (const b of p.bands) { addCon(b.wp); if (b.w2 > 1.02 * b.w1) { addCon(Math.sqrt(b.w1 * b.wp)); addCon(Math.sqrt(b.wp * b.w2)); } if (b.lo || b.hi) { addCon(b.w1); addCon(b.w2); } }
      // 조건마다 고유벡터와 크기 기준을 지금 모델로 잡는다
      for (const c of cons) { modelY(model, c.w, yr, yi); let sc = 0; for (let e = 0; e < nn; e++) sc = Math.max(sc, Math.abs(yr[e]), Math.abs(yi[e])); c.sc = sc || 1; c.v = symMinVec(yr, n).v; }
      const secs = model.sections.filter((s) => !s.comp), fixed = model.sections.filter((s) => s.comp), P = secs.length; if (!P) break;
      const kb = secs.map((s) => E.brs.findIndex((b) => b[0] === s.a && b[1] === s.b));
      /* 가지 k 의 블록: [맞춤 점 식 2M 줄] + [직류 식 1줄] + [묶음마다 "지금 값 그대로" 쪽으로 당기는 식 1줄].
       * 목표는 "지금 모델 그대로"(c = 1): 조건을 채우는 데 필요한 만큼만 대역 안 응답을 바꾼다.
       * (첫 블록이 아니면 맨 위에 빈 줄을 묶음 수만큼 둔다: 통째로 QR 하던 때와 같은 순서로 계산해 같은 숫자가 나오게 하려는 것.) */
      const blocks = [];
      for (let k = -1; k < K; k++) {
        const cols = []; for (let j = 0; j < P; j++) if (kb[j] === k) cols.push(j);
        if (!cols.length) continue;
        const nk = cols.length, data = k >= 0 ? 2 * M : 0, dcr = k >= 0 && E.dcRow[k] ? 1 : 0, z0 = k === 0 && cols[0] === 0 ? 0 : nk, m = z0 + data + dcr + nk;
        const A = new Float64Array(m * nk), rhs = new Float64Array(m);
        for (let c = 0; c < nk; c++) {
          const s = secs[cols[c]], col = c * m + z0;
          if (data) for (let i = 0; i < M; i++) { secY(s, E.ws[i], t); A[col + 2 * i] = E.wt[k][i] * t[0]; A[col + 2 * i + 1] = E.wt[k][i] * t[1]; }
          if (dcr) A[col + data] = E.dcRow[k].wt * secG0(s);
          A[col + data + dcr + c] = RHO;
        }
        for (let c = 0; c < nk; c++) { const col = c * m; for (let i = 0; i < m; i++) rhs[i] += A[col + i]; }
        blocks.push({ cols, m, A, b: rhs });
        if (ctl && ctl.due()) { yield ctl.tick; ctl.mark(); }
      }
      blocks.sort((x, y) => x.cols[0] - y.cols[0]);
      const C = [], d = [];
      for (const c of cons) {
        const row = new Float64Array(P); for (let j = 0; j < P; j++) row[j] = reAt(secs[j], c.w) * quad(secs[j], c.v) / c.sc;
        let fx = 0; for (const s of fixed) fx += reAt(s, c.w) * quad(s, c.v);
        C.push(row); d.push(MARG - fx / c.sc);
      }
      // 순수 캐패시터 묶음은 부호를 바꾸지 않는다(음의 캐패시터는 만들지 않는다)
      secs.forEach((q, j) => { if (q.type === 'C') { const row = new Float64Array(P); row[j] = 1; C.push(row); d.push(0.05); } });
      const sol = lsiB(blocks, P, C, d), x = sol.x;
      if (!sol.feasible || x.some((v) => !isFinite(v))) break;
      // 한 번에 너무 멀리 가지 않는다(고유벡터를 고정해 둔 1차 근사이므로): 가장 큰 변화가 2 를 넘으면 줄여서 간다
      let mx = 0; for (let j = 0; j < P; j++) mx = Math.max(mx, Math.abs(x[j] - 1));
      if (mx > 2) for (let j = 0; j < P; j++) x[j] = 1 + (x[j] - 1) * 2 / mx;
      const drop = new Set();
      secs.forEach((s, j) => { const c = x[j]; if (Math.abs(c) < 1e-7) { drop.add(s); return; } for (const key of KEYS[s.type]) s[key] = key === 'C' ? s[key] * c : s[key] / c; });
      if (drop.size) model.sections = model.sections.filter((s) => !drop.has(s));
      p = yield* passivityG(model, wlo, whi, ctl);
    }
    return { rounds, ok: p.ok };
  }
  function enforce(model, E, wlo, whi, maxRounds) { return drain(enforceG(model, E, wlo, whi, maxRounds, null)); }

  /* fitGen(net, opt) — 조금씩 돌릴 수 있는 생성기. 끝나면 결과를 돌려준다. 내놓는 값은 두 가지:
   *   { stage: 'poles' | 'model' | 'note', msg }       한 단계가 끝났다(극점 한 벌 · 모델 하나 · 알림)
   *   { stage: 'work', phase, what, step }              계산 도중이다(opt.slice ms 마다 한 번). 화면이 멈추지 않게 차례를 넘기는 것.
   * opt: { mode: 'auto' | 'pos' | 'signed', order: 0(자동) | 극점 수, tol: 목표 오차(0.01 = 1 %), fmin, fmax, rdc: 직류 저항[Ω] (1 · 2포트), maxPts, log(msg), noComp,
   *        stop(): 참을 돌려주면 그만둔다, maxMs: 이 시간을 넘기면 그만둔다(0 = 제한 없음), slice: 계산 도중에 차례를 넘기는 간격[ms] }
   *   그만둘 때: 만들던 모델을 그 자리에서 마무리하고, 그때까지의 후보 가운데 가장 좋은 것을 돌려준다(결과의 stopped = true).
   * 결과: { model, err, errRaw, alt, order, band, dc[], used('pos'|'signed'), passive, comp, enforced, nfit, npts, tries[], stat, met } */
  function* fitGen(net, opt) {
    const o = Object.assign({ mode: 'auto', order: 0, tol: 0.01, fmin: 0, fmax: Infinity, rdc: 0, maxPts: 200, log: null, noComp: false, stop: null, maxMs: 0, slice: 40 }, opt || {});
    const tStart = Date.now();
    const say = (m) => { if (o.log) o.log(m); return { msg: m }; };
    /* 오래 걸리는 계산을 잘게 나눠 돌리기 위한 것.
     *   over(): 그만하라는 신호(o.stop() 이 참이거나 o.maxMs 를 넘김). 참이 되면 다듬기 · 보정을 건너뛰고 지금 만들던 모델을 바로 마무리한다.
     *   ctl.due(): 마지막으로 차례를 넘긴 뒤 o.slice(ms) 가 지났는가. 지났으면 { stage: 'work', what } 을 yield 해 화면이 그려지고 입력을 받을 틈을 준다. */
    const over = () => !!((o.stop && o.stop()) || (o.maxMs > 0 && Date.now() - tStart > o.maxMs));
    const tick = { stage: 'work', phase: 'poles', what: '', step: '' };   // phase: 'poles' | 'model' | 'slim',  what: 지금 만드는 것,  step: 그 안의 단계
    const ctl = { tick, last: Date.now(), due() { return Date.now() - this.last >= o.slice; }, mark() { this.last = Date.now(); }, over };
    const pause = function* () { if (ctl.due()) { yield tick; ctl.mark(); } };
    const emit = function* (v) { yield v; ctl.mark(); };
    const n = net.n, nn = n * n, brs = branchList(n), K = brs.length, F = net.f, band = [];
    let dcI = -1;
    for (let i = 0; i < F.length; i++) { if (F[i] === 0) { dcI = i; continue; } if (F[i] >= o.fmin && F[i] <= o.fmax) band.push(i); }
    if (band.length < 8) throw new Error('맞출 주파수 점이 8개보다 적습니다. 대역을 넓히세요.');
    const fa = F[band[0]], fb = F[band[band.length - 1]], wref = TWO_PI * Math.sqrt(fa * fb), wlo = TWO_PI * fa, whi = TWO_PI * fb;
    const B = branchData(net), Z = netZ(net), pts = pickPoints(net, B, Z, band, o.maxPts), M = pts.length;
    const ws = new Float64Array(M); for (let i = 0; i < M; i++) ws[i] = TWO_PI * F[pts[i]];
    const dc = brs.map((br, k) => dcKind(net, B[k], band, dcI, br));
    if (o.rdc > 0) { const k = n === 1 ? 0 : n === 2 ? 2 : -1; if (k >= 0) dc[k] = { open: false, g0: 1 / o.rdc, flat: true, src: 'user' }; }
    // 가지 데이터(맞춤 점)와 가중: 상대 오차 기준, 데이터의 잡음 한계 아래는 덜 믿는다. dz 는 "잡음으로 볼 차이"의 크기.
    const fr = [], fi = [], wt = [], dz = [], fl = new Float64Array(M);
    for (let i = 0; i < M; i++) { const j = pts[i]; let ym = 0; for (let e = 0; e < nn; e++) ym = Math.max(ym, hyp(net.Yr[j * nn + e], net.Yi[j * nn + e])); fl[i] = ym; }
    brs.forEach((br, k) => {
      const a = new Float64Array(M), b = new Float64Array(M), w = new Float64Array(M), d = new Float64Array(M), shunt = br[1] < 0;
      for (let i = 0; i < M; i++) { const j = pts[i]; a[i] = B[k].re[j]; b[i] = B[k].im[j]; w[i] = 1 / (hyp(a[i], b[i]) + (shunt ? Math.sqrt(n) : 1) * net.epsY[j] + 1e-6 * fl[i] + 1e-300); d[i] = KY * (shunt ? n : 1) * net.epsY[j]; }
      fr.push(a); fi.push(b); wt.push(w); dz.push(d);
    });
    const dcRow = dc.map((d) => (d.open ? null : { g0: d.g0, wt: 30 / d.g0 }));
    // 벡터 피팅용 표: 맨 앞에 직류 점을 둔다
    const wn = new Float64Array(M + 1), Vr = [], Vi = [], Vw = [];
    for (let i = 0; i < M; i++) wn[i + 1] = ws[i] / wref;
    brs.forEach((br, k) => {
      const a = new Float64Array(M + 1), b = new Float64Array(M + 1), w = new Float64Array(M + 1);
      a.set(fr[k], 1); b.set(fi[k], 1); w.set(wt[k], 1);
      if (dc[k].open) { a[0] = 0; w[0] = 30 * wt[k][0]; } else { a[0] = dc[k].g0; w[0] = 30 / dc[k].g0; }
      Vr.push(a); Vi.push(b); Vw.push(w);
    });
    const denorm = (p) => ({ reals: p.reals.map((s) => s * wref), pairs: p.pairs.map((q) => [q[0] * wref, q[1] * wref]) });
    /* 데이터 점 간격으로는 볼 수 없는 뾰족한 공진을 만들지 않는다(점과 점 사이에 숨은 가짜 공진을 막는다):
     * 극점 쌍의 감쇠 α 를 그 근처 맞춤 점 간격의 1/4 이상으로 둔다. 대역 밖의 쌍은 ω0/4 이상(Q ≤ 2). */
    const alMin = (w0) => {
      if (w0 >= ws[M - 1] || w0 <= ws[0]) return w0 / 4;
      let lo = 0, hi = M - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ws[mid] <= w0) lo = mid; else hi = mid; }
      return Math.min(0.25 * (ws[hi] - ws[lo]), w0 / 4);
    };
    const limitQ = (pol) => { for (const q of pol.pairs) { const w0 = hyp(q[0], q[1]), a = alMin(w0); if (q[0] < a) { q[0] = a; q[1] = Math.sqrt(w0 * w0 - a * a); } } return pol; };
    const capQ = (m) => {
      let ch = 0;
      for (const s of m.sections) {
        if (s.comp || !(s.type === 'RLC' || s.type === 'LCR' || s.type === 'CRL')) continue;
        const c = canon(s); if (!(c.w2 > 0)) continue;
        const a = alMin(Math.sqrt(c.w2));
        if (Math.abs(c.al) < 0.999 * a) { if (s.type === 'RLC') s.R = 2 * a * s.L; else s.R = 1 / (2 * a * s.C); ch++; }
      }
      return ch;
    };
    const extra = []; { const lo = wlo / 3, hi = whi * 3, cnt = Math.max(2, Math.round(Math.log10(hi / lo) * 2)); for (let i = 0; i <= cnt; i++) extra.push(lo * Math.pow(hi / lo, i / cnt)); }
    // 극점 세트 하나로 모델을 만든다. e: 가지별 맞춤 오차(잡음 한계를 넘는 만큼만 센 것)
    const synthBr = (pol, positive, k, secs, acc) => {
      const br = brs[k];
      let at = atomsFor(pol, dc[k].open, positive, extra);
      if (at.length > 2 * M) at = atomsFor(pol, dc[k].open, positive, null);
      let r = solveBranch(at, ws, fr[k], fi[k], wt[k], dcRow[k], positive);
      if (!positive) { const ic = at.findIndex((a) => a.t === 'C'); if (ic >= 0 && r.x[ic] < 0) { at.splice(ic, 1); r = solveBranch(at, ws, fr[k], fi[k], wt[k], dcRow[k], false); } }
      const keep = at.map((a, j) => isFinite(r.x[j]) && r.x[j] !== 0 && r.imp[j] > 3e-4);
      if (keep.some((v) => !v) && keep.some((v) => v)) { at = at.filter((a, j) => keep[j]); r = solveBranch(at, ws, fr[k], fi[k], wt[k], dcRow[k], positive); }
      for (let i = 0; i < M; i++) { const d = hyp(r.res[2 * i], r.res[2 * i + 1]) / wt[k][i], x = Math.max(0, d - dz[k][i]) / (hyp(fr[k][i], fi[k][i]) + dz[k][i] + 3e-3 * fl[i]); acc.sse += x * x; }
      at.forEach((a, j) => { const x = r.x[j]; if (isFinite(x) && x !== 0 && (!positive || x > 0) && r.imp[j] > 1e-7) secs.push(mkSec(a, x, br[0], br[1])); });
    };
    const synthG = function* (pol, positive) {   // 가지 하나를 풀 때마다 틈을 내준다
      const secs = [], acc = { sse: 0 };
      for (let k = 0; k < K; k++) { synthBr(pol, positive, k, secs, acc); yield* pause(); }
      return { model: { n, sections: secs }, e: Math.sqrt(acc.sse / (M * K)) };
    };
    // 차수(극점 수)를 올려 가며 극점을 찾는다 (필요한 차수만 계산)
    const cap = Math.floor(2 * M / 3) - 2;
    const ladder = o.order > 0 ? [Math.max(1, Math.min(o.order, cap))] : [2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 28, 32, 36, 40, 48].filter((N) => N <= cap);
    const tries = new Array(ladder.length);
    const tryAtG = function* (i) {
      const N = ladder[i], ph = tick.phase, wh = tick.what, st = tick.step; let t = null, msg;
      tick.phase = 'poles'; tick.what = '극점 ' + N + '개'; tick.step = '';
      try { const pol = limitQ(denorm(yield* vfG(wn, Vr, Vi, Vw, N, N <= 2 ? 6 : 10, ctl))); t = { N, pol, e: (yield* synthG(pol, false)).e }; msg = '극점 ' + N + '개: 가지 맞춤 오차 ' + (t.e * 100).toPrecision(3) + ' %'; }
      catch (e) { msg = '극점 ' + N + '개: ' + e.message; }
      tries[i] = t; tick.phase = ph; tick.what = wh; tick.step = st;
      yield* emit(Object.assign({ stage: 'poles' }, say(msg)));
    };
    const done = () => tries.filter(Boolean);
    for (let i = 0; i < ladder.length; i++) {
      yield* tryAtG(i);
      if (over() && done().length) break;   // 그만하라는 신호: 지금까지 찾은 극점으로 모델을 하나 만들고 끝낸다
      const t = tries[i]; if (!t) continue;
      if (t.e <= o.tol / 4) break;
      const ok = done();
      if (ok.length >= 8 && t.N >= 24) { const prev = Math.min.apply(null, ok.slice(0, ok.length - 4).map((u) => u.e)), now = Math.min.apply(null, ok.slice(ok.length - 4).map((u) => u.e)); if (now > 0.85 * prev) break; }
    }
    if (!done().length) throw new Error('극점을 찾지 못했습니다. 대역이나 데이터를 확인하세요.');
    const best = Math.min.apply(null, done().map((u) => u.e));
    let pick = tries.findIndex((u) => u && u.e <= Math.max(o.tol / 4, 1.3 * best)); if (pick < 0) pick = tries.findIndex(Boolean);
    // 다듬기와 평가에 쓸 표
    const dcT = []; brs.forEach((br, k) => { if (!dc[k].open) dcT.push({ a: br[0], b: br[1], g0: dc[k].g0, wt: 1 }); });
    const pp = pts.length > 150 ? pts.filter((v, i) => i % Math.ceil(pts.length / 150) === 0 || i === pts.length - 1) : pts;
    const Tp = mkTargets(net, Z, pp, dcT), Tall = mkTargets(net, Z, band, null), E = { ws, brs, fr, fi, wt, dcRow };
    { const nres = pp.length * n * (n + 1) * (n > 1 ? 2 : 1), w = (dc.some((d) => d.src === 'user') ? 1 : 0.4) * Math.sqrt(nres); Tp.dc.forEach((d) => { d.wt = w; }); }
    /* 모델 하나 만들기. 부호를 허용한 모델은 Re Y 가 음수가 되는 곳이 생길 수 있어, 선형 보정(enforce)으로 없애고
     * 그래도 남으면 포트에 작은 양(+)의 가지를 더해 메운다(compensate). 오차는 보정이 끝난 모델로 잰다. */
    const clone = (m) => ({ n: m.n, sections: m.sections.map((q) => Object.assign({}, q)) });
    /* (생성기) 긴 계산 사이사이에 틈을 내준다. 그만하라는 신호(over)가 오면 다듬기 · 선형 보정은 그 자리에서 멈추고,
     * 그때까지의 값으로 바로 마무리한다(부호 허용 모델이 아직 수동이 아니면 메움 가지로 메운다). 그렇게 끝낸 모델도 오차는 제대로 재므로 후보로 쓸 수 있다. */
    const makeG = function* (N, pol, positive) {
      tick.step = '소자값 구하기';
      const m = (yield* synthG(pol, positive)).model; if (!m.sections.length) return null;
      tick.step = '다듬기';
      yield* polishG(m, Tp, 30, null, alMin, ctl);
      if (prune(m, ws, 1e-4)) yield* polishG(m, Tp, 12, null, alMin, ctl);
      capQ(m); tidy(m, wlo, whi);
      const c = { N, kind: positive ? 'pos' : 'signed', model: m, errRaw: null, enforced: 0, comp: 0 };
      yield* pause();
      if (!positive && !o.noComp && modelStats(m).neg && !(yield* passivityG(m, wlo, whi, ctl)).ok) {
        tick.step = '수동성 맞추기';
        yield* pause();
        c.errRaw = yield* compareG(m, Tall, ctl);
        const raw = clone(m);
        const e1 = yield* enforceG(m, E, wlo, whi, 12, ctl);   // 12번 안에 안 끝나는 보정은 맞춤을 망가뜨린 경우뿐이었다
        c.enforced = e1.rounds;
        // 선형 보정은 가지의 Y 만 보고 움직이므로, 포트 Z 까지 보는 다듬기를 수동성 벌점을 건 채로 한 번 더 하고 다시 확인한다
        if (e1.ok && !over()) {
          const grid = []; { const la = Math.log(wlo / 100), lb = Math.log(whi * 100), cnt = Math.ceil((lb - la) / Math.LN10 * 12); for (let i = 0; i <= cnt; i++) grid.push(Math.exp(la + (lb - la) * i / cnt)); }
          for (const q of m.sections) { const cc = canon(q); if (cc.w2 > 0) grid.push(Math.sqrt(cc.w2)); }
          const keep = clone(m), e0 = (yield* compareG(m, Tall, ctl)).rms;
          yield* polishG(m, Tp, 12, { w: Float64Array.from(grid), mu: 300 }, alMin, ctl); capQ(m);
          yield* pause();
          let ok = (yield* passivityG(m, wlo, whi, ctl)).ok;
          if (!ok) { const e2 = yield* enforceG(m, E, wlo, whi, 10, ctl); c.enforced += e2.rounds; ok = e2.ok; }
          yield* pause();
          if (!ok || (yield* compareG(m, Tall, ctl)).rms > e0) m.sections = keep.sections;
        }
        prune(m, ws, 1e-6); tidy(m, wlo, whi);
        yield* pause();
        let ok = (yield* passivityG(m, wlo, whi, ctl)).ok;
        if (!ok) { const e3 = yield* enforceG(m, E, wlo, whi, 8, ctl); c.enforced += e3.rounds; ok = e3.ok; }
        if (!ok) {   // 선형 보정으로 안 되면 메움 가지: 보정하던 모델과 처음 모델 가운데 오차가 작은 쪽
          const n1 = yield* compensateG(m, wlo, whi, ctl), n0 = over() ? -1 : yield* compensateG(raw, wlo, whi, ctl);   // 그만하라는 신호가 온 뒤에는 한쪽만 본다(빨리 끝내기)
          if (n0 >= 0 && (yield* compareG(raw, Tall, ctl)).rms < (yield* compareG(m, Tall, ctl)).rms) { m.sections = raw.sections; c.comp = n0; c.enforced = 0; } else c.comp = n1;
        } else if (!over()) {
          /* 선형 보정이 수동성은 맞췄지만 맞춤을 망가뜨린 경우(보정 전보다 10배 넘게 나빠지고 목표의 4배 밖):
           * 보정 전 모델에 메움 가지를 단 쪽도 만들어 보고, 그쪽이 수동이면서 오차가 더 작으면 그것을 쓴다.
           * 포트가 많은 데이터에서 자주 이렇다 — 선형 보정은 가지의 Y 를 조금씩 고치는데, 포트 Z 는 그 작은 변화에도 크게 움직인다. */
          const eNow = (yield* compareG(m, Tall, ctl)).rms;
          if (eNow > 4 * o.tol && eNow > 10 * c.errRaw.rms) {
            const n0 = yield* compensateG(raw, wlo, whi, ctl);
            if ((yield* passivityG(raw, wlo, whi, ctl)).ok && (yield* compareG(raw, Tall, ctl)).rms < eNow) { m.sections = raw.sections; c.comp = n0; c.enforced = 0; }
          }
        }
      }
      tick.step = '오차 재기';
      yield* pause();
      c.err = yield* compareG(m, Tall, ctl); c.stat = modelStats(m); if (!c.errRaw) c.errRaw = c.err;
      return c;
    };
    // 양수 소자 모델은 지금까지 찾은 모든 차수의 극점을 한데 모은 사전에서 고른다(NNLS 가 필요한 것만 남긴다)
    const unionPoles = (upto) => {
      const reals = [], pairs = [];
      for (let i = 0; i <= upto; i++) {
        const t = tries[i]; if (!t) continue;
        for (const sg of t.pol.reals) if (!reals.some((r) => Math.abs(r - sg) < 0.03 * sg)) reals.push(sg);
        for (const q of t.pol.pairs) { const w0 = hyp(q[0], q[1]); if (!pairs.some((r) => Math.abs(hyp(r[0], r[1]) - w0) < 0.02 * w0 && Math.abs(r[0] - q[0]) < 0.3 * q[0])) pairs.push(q); }
      }
      return { reals, pairs };
    };
    /* 후보 고르기.
     *   good  = 목표 안(rms ≤ 목표, 최대 ≤ 8×목표)      great = 더 볼 필요 없음(rms ≤ 목표/10, 최대 ≤ 목표)
     * 1) 양수 소자 모델: 극점 사전(지금까지 찾은 극점 모음)을 작은 것부터 차수 하나씩 넓혀 가며 great 가 나올 때까지 최대 6번.
     *    (사전이 너무 크면 서로 닮은 극점이 많아져 NNLS 가 오히려 나쁜 답을 낸다. 그래서 작은 사전부터 본다.)
     *    세 번을 해도 목표에 못 들고 나아지지도 않으면 그만둔다 — 사다리형 PDN 처럼 π형 양수 소자로는 안 되는 경우.
     * 2) 부호 허용 모델: 양수 모델이 목표에 못 들었을 때만, 가지 맞춤이 충분해진 차수부터 올려 가며 만든다.
     *    수동성 보정이 맞춤을 망가뜨린 경우(보정 전보다 10배 넘게 나빠지고 목표의 4배 밖)가 두 번 이어지면 차수를 더 올리지 않는다:
     *    대역 가장자리에 공진이 걸린 데이터에서 그렇게 되고, 차수를 올려도 나아지지 않으면서 시간만 든다.
     *    묶음이 400개를 넘는 큰 모델(포트가 많은 데이터)은 목표 안에 들어오면 거기서 멈춘다 — 한 번 더 만드는 데 수십 초가 든다. */
    const good = (c) => c.err.rms <= o.tol && c.err.max <= 8 * o.tol, great = (c) => c.err.rms <= o.tol / 10 && c.err.max <= o.tol, pc = (v) => (v * 100).toPrecision(3) + ' %';
    const cands = [], posHist = [];
    let posGreat = false, sgnGreat = false, posGood = false, sgnGood = false, posQuit = false, stopped = false;
    const halt = () => { if (!stopped && cands.length && over()) stopped = true; return stopped; };   // 후보가 하나는 있어야 끝낼 수 있다
    const sayPos = (m, N) => say('양수 소자만(극점 ' + N + '개까지 모은 사전): 오차 ' + pc(m.err.rms) + ' (최대 ' + pc(m.err.max) + '), 묶음 ' + m.stat.sections + '개');
    const saySgn = (m) => say('부호 허용(극점 ' + m.N + '개): 오차 ' + pc(m.err.rms) + ' (최대 ' + pc(m.err.max) + '), 묶음 ' + m.stat.sections + '개' + (m.enforced || m.comp ? ' · 수동성 보정 ' + m.enforced + '회' + (m.comp ? ' + 메움 가지 ' + m.comp + '개' : '') + ' (보정 전 ' + pc(m.errRaw.rms) + ')' : ''));
    if (o.mode !== 'signed') {
      let c0 = tries.findIndex((u) => u && u.e <= Math.max(4 * o.tol, 3 * best)); if (c0 < 0 || c0 > pick) c0 = pick;
      for (let c = c0, k = 0; c < ladder.length && k < 6 && !posGreat && !posQuit && !halt(); c++) {
        if (tries[c] === undefined) yield* tryAtG(c);
        const t = tries[c]; if (!t) continue;
        tick.phase = 'model'; tick.what = '양수 소자만 · 극점 ' + t.N + '개까지';
        const m = yield* makeG(t.N, unionPoles(c), true); k++;
        if (m) {
          cands.push(m); posHist.push(m.err.rms); if (good(m)) posGood = true; if (great(m)) posGreat = true;
          yield* emit(Object.assign({ stage: 'model' }, sayPos(m, t.N)));
        } else posHist.push(Infinity);
        if (!posGood && k >= 3) { const now = Math.min.apply(null, posHist), before = Math.min.apply(null, posHist.slice(0, posHist.length - 2)); if (now > 0.8 * before) posQuit = true; }
      }
    }
    if (o.mode !== 'pos' && !posGood) {
      for (let c = pick, k = 0, bad = 0; c < ladder.length && !sgnGreat && k < (sgnGood ? 4 : 6) && !halt(); c++) {
        if (tries[c] === undefined) yield* tryAtG(c);
        const t = tries[c]; if (!t) continue;
        tick.phase = 'model'; tick.what = '부호 허용 · 극점 ' + t.N + '개';
        const m = yield* makeG(t.N, t.pol, false); k++;
        if (!m) continue;
        cands.push(m); if (good(m)) sgnGood = true; if (great(m)) sgnGreat = true;
        yield* emit(Object.assign({ stage: 'model' }, saySgn(m)));
        // 큰 모델은 한 번 더 만드는 데 수십 초가 든다: 목표 안에 들어왔으면 거기서 멈춘다(더 낮추려면 목표 오차를 낮춰 다시 돌리면 된다)
        if (good(m) && !great(m) && m.stat.sections > 400) { yield* emit(Object.assign({ stage: 'note' }, say('목표 안에 들어왔고 모델이 커서(묶음 ' + m.stat.sections + '개) 차수를 더 올리지 않습니다.'))); break; }
        if (!sgnGood && !over() && m.err.rms > 4 * o.tol && m.err.rms > 10 * m.errRaw.rms) { if (++bad >= 2) { yield* emit(Object.assign({ stage: 'note' }, say('부호 허용 모델은 수동성 보정 뒤에 오차가 커져서 차수를 더 올리지 않습니다.'))); break; } } else bad = 0;
      }
    }
    if (!cands.length) throw new Error('모델을 만들지 못했습니다.');
    if (over()) stopped = true;
    const bestOf = (kind) => { const L = cands.filter((c) => c.kind === kind), g = L.filter(good); return (g.length ? g : L).reduce((b, c) => (!b || c.err.rms < b.err.rms ? c : b), null); };
    const bp = bestOf('pos'), bs = bestOf('signed');
    let cur;
    if (bp && good(bp)) cur = bp; else if (bs && good(bs)) cur = bs;
    else cur = bp && bs ? (bp.err.rms <= 1.5 * bs.err.rms ? bp : bs) : (bp || bs);
    /* 고른 모델 정리: 몫이 작은 묶음부터 하나씩 빼 보고, 빼도 (잡음 한계를 뺀) 오차가 5 % 넘게 늘지 않으면 뺀 채로 둔다.
     * 데이터의 반올림 잡음에 맞춰져 생긴 fF 급 캐패시터 같은 것들이 여기서 사라진다. 직류 저항에 0.1 % 넘게 관여하는 묶음은 그대로 둔다. */
    const slimG = function* (c) {   // 그만하라는 신호가 오면 그때까지 뺀 데서 멈춘다
      const m = c.model, e0 = yield* compareG(m, Tall, ctl), limR = 1.05 * e0.rms + 1e-7, limM = 1.05 * e0.max + 1e-6, keep = clone(m), sh = secShare(m, ws), gdc = new Map();
      for (const q of m.sections) { const k = q.a + ':' + q.b; gdc.set(k, (gdc.get(k) || 0) + secG0(q)); }
      const ord = m.sections.map((q, i) => i).filter((i) => !m.sections[i].comp && sh[i] < 0.2).sort((x, y) => sh[x] - sh[y]).map((i) => m.sections[i]);
      let cut = 0;
      for (const q of ord) {
        if (over()) break;
        const G = gdc.get(q.a + ':' + q.b); if (G !== 0 && Math.abs(secG0(q)) > 1e-3 * Math.abs(G)) continue;
        const i = m.sections.indexOf(q); m.sections.splice(i, 1);
        const e = yield* compareG(m, Tall, ctl);
        if (e.rms <= limR && e.max <= limM) cut++; else m.sections.splice(i, 0, q);
        yield* pause();
      }
      if (cut && (c.kind === 'signed' || c.comp) && !(yield* passivityG(m, wlo, whi, ctl)).ok) { m.sections = keep.sections; cut = 0; }
      if (cut) { c.err = yield* compareG(m, Tall, ctl); c.stat = modelStats(m); }
      return cut;
    };
    tick.phase = 'slim'; tick.what = '빼도 되는 묶음 찾기'; tick.step = '';
    const cut = over() ? 0 : yield* slimG(cur);
    if (over()) stopped = true;
    if (cut) say('정리: 빼도 오차가 늘지 않는 묶음 ' + cut + '개를 뺌 → 묶음 ' + cur.stat.sections + '개, 오차 ' + pc(cur.err.rms));
    const brief = (c) => (c ? { rms: c.err.rms, max: c.err.max, rawRms: c.errRaw.rms, stat: c.stat, order: c.N, enforced: c.enforced, comp: c.comp } : null);
    tick.what = '마지막 수동성 확인';
    const passive = yield* passivityG(cur.model, wlo, whi, ctl);
    return {
      model: cur.model, err: cur.err, errRaw: cur.errRaw, order: cur.N, band: [fa, fb], used: cur.kind, comp: cur.comp, enforced: cur.enforced, met: good(cur), passive,
      nfit: M, npts: band.length, tries: done().map((u) => ({ N: u.N, e: u.e })), dc: brs.map((br, k) => Object.assign({ a: br[0], b: br[1] }, dc[k])), stat: cur.stat,
      alt: { pos: brief(bp), signed: brief(bs) }, stopped, cut, fAll: band.map((j) => F[j]), idx: band,
    };
  }
  function fit(net, opt) { return drain(fitGen(net, opt)); }

  /* =====================================================================
   * 7. SPICE 넷리스트 쓰기 · 읽기 · 포트 어드미턴스 계산(검산)
   * ===================================================================== */
  const num = (v) => { const s = v.toExponential(9), i = s.indexOf('e'); let m = s.slice(0, i); if (m.indexOf('.') >= 0) m = m.replace(/0+$/, '').replace(/\.$/, ''); return m + 'e' + s.slice(i + 1).replace('+', ''); };
  /* o: { name, flavor: 'lt'(LTspice, 기생 파라미터로 줄여 쓰기) | 'ltx'(LTspice, 소자를 풀어 쓰기) | 'generic'(일반 SPICE), ports: ['P1', …], ref: 'REF', head: [주석 줄] }
   * 양(+)의 묶음은 R · L · C 로, 음(−)의 묶음은 양수 R · C 와 전압 제어 전류원(G)으로 쓴다(음수 값 소자를 쓰지 않는다). */
  function netlist(model, o) {
    o = Object.assign({ name: 'PDN_RLC', flavor: 'lt', ports: null, ref: 'REF', head: [] }, o || {});
    const n = model.n, P = o.ports || Array.from({ length: n }, (_, i) => 'P' + (i + 1)), ref = o.ref, lt = o.flavor !== 'generic', compact = o.flavor === 'lt', out = [];
    let cR = 0, cL = 0, cC = 0, cG = 0, cN = 0;
    const node = () => 'N' + (++cN);
    const R = (a, b, v) => out.push('R' + (++cR) + ' ' + a + ' ' + b + ' ' + num(v));
    const Ld = (a, b, v, rs) => out.push('L' + (++cL) + ' ' + a + ' ' + b + ' ' + num(v) + (lt ? ' Rser=' + (rs ? num(rs) : '0') + ' Rpar=1e12' : ''));
    const Cd = (a, b, v, ex) => out.push('C' + (++cC) + ' ' + a + ' ' + b + ' ' + num(v) + (ex || ''));
    const G = (a, b, c, d, g) => out.push('G' + (++cG) + ' ' + a + ' ' + b + ' ' + c + ' ' + d + ' ' + num(g));
    const pos = (s, a, b) => {
      let x, y;
      switch (s.type) {
        case 'R': R(a, b, s.R); break;
        case 'C': Cd(a, b, s.C); break;
        case 'RL': if (compact) Ld(a, b, s.L, s.R); else { x = node(); R(a, x, s.R); Ld(x, b, s.L); } break;
        case 'RC': if (compact) Cd(a, b, s.C, ' Rser=' + num(s.R)); else { x = node(); R(a, x, s.R); Cd(x, b, s.C); } break;
        case 'RLC': if (compact) Cd(a, b, s.C, ' Rser=' + num(s.R) + ' Lser=' + num(s.L)); else { x = node(); y = node(); R(a, x, s.R); Ld(x, y, s.L); Cd(y, b, s.C); } break;
        case 'LCR': x = node(); Ld(a, x, s.L); Cd(x, b, s.C); R(x, b, s.R); break;
        default: x = node(); Cd(a, x, s.C); R(x, b, s.R); Ld(x, b, s.L);
      }
    };
    const neg = (s, a, b) => { // 상태 변수 꼴: 내부 노드의 전압이 σ·u/(s+σ) 또는 ω0·s·u/D, ω0²·u/D 가 되게 하고 출력 전류원으로 더한다 (u = V(a) − V(b))
      const c = canon(s), g0 = 1e-3;
      if (s.type === 'R') { G(a, b, a, b, c.k); return; }
      if (s.type === 'C') throw new Error('음(−)의 캐패시터 묶음은 쓸 수 없습니다.');
      if (c.sig) {
        const x = node(); Cd(x, ref, g0 / c.sig); R(x, ref, 1 / g0); G(ref, x, a, b, g0);
        if (s.type === 'RL') G(a, b, x, ref, c.k / c.sig); else { G(a, b, a, b, c.k); G(a, b, x, ref, -c.k); }
        return;
      }
      // 극점 쌍: 두 노드가 모두 저항을 가진 적분기 고리 (직류 경로가 없는 노드를 만들지 않는다).
      //   V(x2) = bw²·u/D,  V(x1) = bw·(s + e2)·u/D   (bw = g0/C0, D = s² + 2αs + ω0²)
      const e2 = Math.min(c.al, c.w2 / (4 * c.al)), bw = Math.sqrt(c.w2 - (2 * c.al - e2) * e2), c0 = g0 / bw, x1 = node(), x2 = node();
      Cd(x1, ref, c0); R(x1, ref, 1 / ((2 * c.al - e2) * c0)); Cd(x2, ref, c0); R(x2, ref, 1 / (e2 * c0));
      G(ref, x1, a, b, g0); G(x1, ref, x2, ref, g0); G(ref, x2, x1, ref, g0);
      // 분자 a1·s + b1 = c1·bw·(s + e2) + c2·bw²
      let a1, b1;
      if (s.type === 'RLC') { a1 = c.k; b1 = 0; } else if (s.type === 'LCR') { a1 = c.k; b1 = 2 * c.al * c.k; } else { G(a, b, a, b, c.k); a1 = c.k * (c.w2 / (2 * c.al) - 2 * c.al); b1 = -c.k * c.w2; }
      const c1 = a1 / bw, c2 = (b1 - a1 * e2) / (bw * bw);
      if (c1 !== 0) G(a, b, x1, ref, c1);
      if (c2 !== 0) G(a, b, x2, ref, c2);
    };
    const head = ['* ' + o.name + ' - RLC equivalent circuit fitted to network parameters (ADS Study Lab)'].concat((o.head || []).map((t) => '* ' + t));
    if (lt) head.push('* LTspice: inductors carry Rser explicitly (LTspice adds 1 mOhm when Rser is omitted) and Rpar=1e12 (no default damping).');
    head.push('.subckt ' + o.name + ' ' + P.join(' ') + ' ' + ref);
    for (const br of branchList(n)) {
      const list = model.sections.filter((s) => s.a === br[0] && s.b === br[1]); if (!list.length) continue;
      const a = P[br[0]], b = br[1] < 0 ? ref : P[br[1]];
      out.push('* --- ' + a + ' to ' + b + ' ---');
      for (const s of list) { if (secNeg(s)) neg(s, a, b); else pos(s, a, b); }
    }
    return head.concat(out, ['.ends ' + o.name]).join('\n') + '\n';
  }
  /* 넷리스트 글 → 회로. R · L · C · G 와 .subckt/.ends 만 읽는다(이 도구가 쓴 넷리스트를 다시 읽어 검산하는 용도). */
  function parseNetlist(text) {
    const SUF = { t: 1e12, g: 1e9, meg: 1e6, k: 1e3, m: 1e-3, u: 1e-6, n: 1e-9, p: 1e-12, f: 1e-15 };
    const val = (s) => { const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(meg|[tgkmunpf])?[a-z]*$/i.exec(String(s).replace('µ', 'u')); if (!m) throw new Error('값을 읽지 못했습니다: ' + s); return parseFloat(m[1]) * (m[2] ? SUF[m[2].toLowerCase()] : 1); };
    const lines = [];
    for (let raw of String(text).split(/\r\n|\n|\r/)) { const c = raw.indexOf(';'); if (c >= 0) raw = raw.slice(0, c); const t = raw.trim(); if (!t || t[0] === '*') continue; if (t[0] === '+' && lines.length) lines[lines.length - 1] += ' ' + t.slice(1); else lines.push(t); }
    const ckt = { name: '', pins: [], els: [] };
    for (const line of lines) {
      const tk = line.split(/\s+/), k = tk[0][0].toUpperCase();
      if (/^\.subckt$/i.test(tk[0])) { ckt.name = tk[1]; ckt.pins = tk.slice(2).filter((t) => t.indexOf('=') < 0); continue; }
      if (tk[0][0] === '.') continue;
      const par = {}; const plain = [];
      for (const t of tk.slice(1)) { const q = t.indexOf('='); if (q > 0) par[t.slice(0, q).toLowerCase()] = val(t.slice(q + 1)); else plain.push(t); }
      if (k === 'R' || k === 'L' || k === 'C') ckt.els.push({ k, n1: plain[0], n2: plain[1], v: val(plain[2]), par });
      else if (k === 'G') ckt.els.push({ k, n1: plain[0], n2: plain[1], c1: plain[2], c2: plain[3], v: val(plain[4]), par });
      else throw new Error('이 검산기는 R · L · C · G 소자만 읽습니다: ' + tk[0]);
    }
    // 노드 번호: 포트(기준 핀 제외)가 앞, 나머지 내부 노드가 뒤. 기준 핀과 '0' 은 접지.
    const ref = ckt.pins.length ? ckt.pins[ckt.pins.length - 1] : '0', idx = new Map();
    ckt.ports = ckt.pins.slice(0, Math.max(0, ckt.pins.length - 1)); ckt.ports.forEach((p, i) => idx.set(p.toUpperCase(), i));
    const id = (nm) => { const u = String(nm).toUpperCase(); if (u === '0' || u === ref.toUpperCase()) return -1; if (!idx.has(u)) idx.set(u, idx.size); return idx.get(u); };
    for (const e of ckt.els) { e.a = id(e.n1); e.b = id(e.n2); if (e.k === 'G') { e.c = id(e.c1); e.d = id(e.c2); } }
    ckt.np = ckt.ports.length; ckt.nt = idx.size; ckt.ref = ref;
    return ckt;
  }
  // 회로의 포트 어드미턴스 행렬 Y(jw). 내부 노드를 하나씩 소거한다(대각이 큰 노드부터).
  function portY(ckt, w, Yr, Yi) {
    const nt = ckt.nt, np = ckt.np;
    if (!ckt._r || ckt._r.length !== nt * nt) { ckt._r = new Float64Array(nt * nt); ckt._i = new Float64Array(nt * nt); }
    const ar = ckt._r, ai = ckt._i; ar.fill(0); ai.fill(0);
    const st = (a, b, re, im) => { if (a >= 0) { ar[a * nt + a] += re; ai[a * nt + a] += im; } if (b >= 0) { ar[b * nt + b] += re; ai[b * nt + b] += im; } if (a >= 0 && b >= 0) { ar[a * nt + b] -= re; ai[a * nt + b] -= im; ar[b * nt + a] -= re; ai[b * nt + a] -= im; } };
    for (const e of ckt.els) {
      const p = e.par;
      if (e.k === 'R') st(e.a, e.b, 1 / e.v, 0);
      else if (e.k === 'C') {
        if (p.rpar != null || p.cpar != null || p.rlshunt != null) throw new Error('캐패시터의 Rpar · Cpar · RLshunt 는 이 검산기가 다루지 않습니다.');
        const zr = p.rser || 0, zi = w * (p.lser || 0) - 1 / (w * e.v), d = zr * zr + zi * zi; st(e.a, e.b, zr / d, -zi / d);
      } else if (e.k === 'L') {
        const zr = p.rser || 0, zi = w * e.v, d = zr * zr + zi * zi; st(e.a, e.b, zr / d + (p.rpar ? 1 / p.rpar : 0), -zi / d);
      } else { // G: 전류 g·(V(c) − V(d)) 가 n1 에서 나와 소자를 지나 n2 로 들어간다
        if (e.a >= 0 && e.c >= 0) ar[e.a * nt + e.c] += e.v; if (e.a >= 0 && e.d >= 0) ar[e.a * nt + e.d] -= e.v;
        if (e.b >= 0 && e.c >= 0) ar[e.b * nt + e.c] -= e.v; if (e.b >= 0 && e.d >= 0) ar[e.b * nt + e.d] += e.v;
      }
    }
    const gone = new Uint8Array(nt), rows = [], cols = [];
    for (let step = np; step < nt; step++) {
      let k = -1, bm = -1;
      for (let i = np; i < nt; i++) if (!gone[i]) { const v = ar[i * nt + i] * ar[i * nt + i] + ai[i * nt + i] * ai[i * nt + i]; if (v > bm) { bm = v; k = i; } }
      if (!(bm > 0)) throw new Error('넷리스트의 내부 노드를 풀 수 없습니다(끊긴 노드).');
      gone[k] = 1; rows.length = 0; cols.length = 0;
      for (let i = 0; i < nt; i++) if (!gone[i]) { if (ar[i * nt + k] !== 0 || ai[i * nt + k] !== 0) rows.push(i); if (ar[k * nt + i] !== 0 || ai[k * nt + i] !== 0) cols.push(i); }
      const pr = ar[k * nt + k] / bm, pi = -ai[k * nt + k] / bm;
      for (const i of rows) {
        const xr = ar[i * nt + k], xi = ai[i * nt + k], fr = xr * pr - xi * pi, fi = xr * pi + xi * pr;
        for (const j of cols) { const yr = ar[k * nt + j], yi = ai[k * nt + j]; ar[i * nt + j] -= fr * yr - fi * yi; ai[i * nt + j] -= fr * yi + fi * yr; }
      }
    }
    for (let i = 0; i < np; i++) for (let j = 0; j < np; j++) { Yr[i * np + j] = ar[i * nt + j]; Yi[i * np + j] = ai[i * nt + j]; }
  }
  /* 쓴 넷리스트를 다시 읽어, 모델 식과 얼마나 같은지 본다(내보내기 실수 잡기). 반환: 최대 상대 차이
   * (생성기) 노드가 수백 개인 넷리스트는 주파수 한 점에 몇 ms 씩 들어 160점이면 1초 가까이 걸린다 — opt.slice(ms, 기본 40)마다 차례를 넘긴다(0 이면 점마다). */
  function* verifyNetlistGen(text, model, freqs, opt) {
    const slice = opt && opt.slice != null ? opt.slice : 40; let last = Date.now();
    const ckt = parseNetlist(text), n = model.n, nn = n * n, a = new Float64Array(nn), b = new Float64Array(nn), c = new Float64Array(nn), d = new Float64Array(nn);
    if (ckt.np !== n) throw new Error('넷리스트의 포트 수가 모델과 다릅니다.');
    let worst = 0, fw = 0;
    for (const f of freqs) {
      if (Date.now() - last >= slice) { yield { stage: 'work', part: 'verify' }; last = Date.now(); }
      const w = TWO_PI * f; portY(ckt, w, a, b); modelY(model, w, c, d);
      let sc = 0, df = 0; for (let e = 0; e < nn; e++) { sc = Math.max(sc, hyp(c[e], d[e])); df = Math.max(df, hyp(a[e] - c[e], b[e] - d[e])); }
      if (sc > 0 && df / sc > worst) { worst = df / sc; fw = f; }
    }
    return { worst, f: fw, nodes: ckt.nt, elements: ckt.els.length };
  }
  function verifyNetlist(text, model, freqs) { return drain(verifyNetlistGen(text, model, freqs, null)); }
  /* LTspice 용 Vdroop 시험 회로.
   * o: { name, sub(넷리스트 글), n, vrmPort, loadPort, mode('ideal' | 'rl' | 'none'), v0, rv, lv, i0, di, tr, td(계단 시작 시각), tstop, dtmax, flavor, notes: [주석 줄] } */
  function testbench(o) {
    const n = o.n, lt = o.flavor !== 'generic', nodes = Array.from({ length: n }, (_, i) => (i === o.loadPort ? 'LOAD' : i === o.vrmPort ? 'VRM' : 'P' + (i + 1))), L = [];
    const ind = (name, a, b, v) => L.push(name + ' ' + a + ' ' + b + ' ' + num(v) + (lt ? ' Rser=0 Rpar=1e12' : ''));
    L.push('* Vdroop test bench for ' + o.name + ' (ADS Study Lab)');
    L.push('* plot V(' + nodes[o.loadPort].toLowerCase() + ')   load step: ' + num(o.i0) + ' A -> ' + num(o.i0 + o.di) + ' A in ' + num(o.tr) + ' s, starting at ' + num(o.td) + ' s');
    if (o.mode !== 'none' && o.vrmPort >= 0) {
      const vn = nodes[o.vrmPort], hasR = o.mode === 'rl' && o.rv > 0, hasL = o.mode === 'rl' && o.lv > 0;
      if (!hasR && !hasL) L.push('V1 ' + vn + ' 0 ' + num(o.v0));
      else {
        L.push('V1 VSRC 0 ' + num(o.v0));
        if (hasR && hasL) { L.push('R_VRM VSRC NVRM ' + num(o.rv)); ind('L_VRM', 'NVRM', vn, o.lv); }
        else if (hasR) L.push('R_VRM VSRC ' + vn + ' ' + num(o.rv));
        else ind('L_VRM', 'VSRC', vn, o.lv);
      }
    } else L.push('* no source: only the change of V(load) is meaningful');
    L.push('X1 ' + nodes.join(' ') + ' 0 ' + o.name);
    L.push('I1 ' + nodes[o.loadPort] + ' 0 PULSE(' + [o.i0, o.i0 + o.di, o.td, o.tr, o.tr, o.tstop * 10, o.tstop * 20].map(num).join(' ') + ')');
    L.push('.tran 0 ' + num(o.tstop) + ' 0 ' + num(o.dtmax));
    (o.notes || []).forEach((s) => L.push('* ' + s));
    if (lt) L.push('* for sub-mV comparison, uncomment:  .options reltol=1e-6 vntol=1e-9 abstol=1e-12');
    return L.join('\n') + '\n' + o.sub + (/\n$/.test(o.sub) ? '' : '\n') + '.end\n';
  }

  /* =====================================================================
   * 8. 부하 전류 응답(Vdroop): 모델은 시간 영역에서 직접 풀고(SPICE 와 같은 사다리꼴 적분), 데이터는 모델과의 차이만 주파수 영역에서 더한다
   *  c: { v0, vrm: { port, mode: 'rl' | 'ideal' | 'none', r, l }, load: { port, i0, di, tr }, tobs, band: [fa, fb] }
   * ===================================================================== */
  // 묶음 → 직렬 사슬. 블록: [0, R] 저항, [1, L] 인덕터, [2, C] 캐패시터, [3, C, R] C∥R, [4, R, L] R∥L
  function chainOf(s) {
    switch (s.type) {
      case 'R': return [[0, s.R]];
      case 'C': return [[2, s.C]];
      case 'RL': return [[0, s.R], [1, s.L]];
      case 'RC': return [[0, s.R], [2, s.C]];
      case 'RLC': return [[0, s.R], [1, s.L], [2, s.C]];
      case 'LCR': return [[1, s.L], [3, s.C, s.R]];
      default: return [[2, s.C], [4, s.R, s.L]];
    }
  }
  /* 모델 + 전원 종단 + 부하 전류를 시간 영역에서 적분한다(사다리꼴 공식 — SPICE 의 trap 과 같은 식).
   * 전압은 v0 에서 벗어난 양(전원 = 0 V 로 놓음). 상태는 모두 소자의 전압 · 전류라서 구간마다 시간 간격을 바꿔도 된다.
   * sched: [[h, 횟수, be], …] 차례로 이어 붙인 구간들. be 가 참이면 그 구간은 후진 오일러(부하 전류의 기울기가 꺾인 직후 한 걸음에 써서
   * 사다리꼴 공식의 수치 떨림을 막는다). load(t): 시각 t 의 부하 전류. 반환: { t, v: 부하 포트 전압 편차, rdc, dcOk } */
  function* tranModelG(model, c, sched, load, ctl) {
    const n = model.n, lp = c.load.port, vp = c.vrm.port, list = model.sections.map((s) => ({ a: s.a, b: s.b, ch: chainOf(s), g0: secG0(s) }));
    let ideal = false;
    if (c.vrm.mode === 'rl' && (c.vrm.r > 0 || c.vrm.l > 0)) { const ch = []; if (c.vrm.r > 0) ch.push([0, c.vrm.r]); if (c.vrm.l > 0) ch.push([1, c.vrm.l]); list.push({ a: vp, b: -1, ch, g0: c.vrm.r > 0 ? 1 / c.vrm.r : Infinity, vrm: true }); }
    else if (c.vrm.mode !== 'none') ideal = true;
    const S = list.length; let nb = 0; for (const s of list) nb += s.ch.length;
    const bt = new Uint8Array(nb), bz = new Float64Array(nb), bq = new Float64Array(nb), s1 = new Float64Array(nb), s2 = new Float64Array(nb), be = new Float64Array(nb), bv = new Float64Array(nb), bw = new Float64Array(nb);
    const st = new Int32Array(S + 1), sa = new Int32Array(S), sb = new Int32Array(S), sg = new Float64Array(S), si = new Float64Array(S), sj = new Float64Array(S);
    const G = new Float64Array(n * n), Gd = new Float64Array(n * n), zero = new Float64Array(n * n), Gi = new Float64Array(n * n), Gdi = new Float64Array(n * n), tmp = new Float64Array(n * n);
    const stamp = (M, a, b, g) => { M[a * n + a] += g; if (b >= 0) { M[b * n + b] += g; M[a * n + b] -= g; M[b * n + a] -= g; } };
    let p = 0;
    list.forEach((s, q) => {
      st[q] = p; sa[q] = s.a; sb[q] = s.b;
      for (const b of s.ch) { bt[p] = b[0]; bv[p] = b[1]; bw[p] = b.length > 2 ? b[2] : 0; p++; }
      if (isFinite(s.g0) && s.g0 !== 0) stamp(Gd, s.a, s.b, s.g0);
    });
    st[S] = p;
    const pureL = list.some((s) => s.vrm && !isFinite(s.g0));
    // 시간 간격 h 에 맞춘 등가 저항 · 전도와 포트 행렬
    let isBE = false;
    const setH = (h, useBe) => {
      isBE = !!useBe; const kk = isBE ? 1 : 2;
      G.fill(0);
      for (let q = 0; q < S; q++) {
        let Z = 0;
        for (let b = st[q]; b < st[q + 1]; b++) {
          switch (bt[b]) {
            case 0: bz[b] = bv[b]; break;
            case 1: bz[b] = kk * bv[b] / h; break;
            case 2: bz[b] = h / (kk * bv[b]); break;
            case 3: bq[b] = kk * bv[b] / h; bz[b] = 1 / (bq[b] + 1 / bw[b]); break;
            default: bq[b] = h / (kk * bw[b]); bz[b] = 1 / (1 / bv[b] + bq[b]);
          }
          Z += bz[b];
        }
        sg[q] = 1 / Z; stamp(G, sa[q], sb[q], sg[q]);
      }
      let sc = 0; for (let i = 0; i < n; i++) sc = Math.max(sc, Math.abs(G[i * n + i]));
      if (ideal) G[vp * n + vp] += 1e9 * Math.max(sc, 1);
      if (!(cinv(n, Float64Array.from(G), zero, Gi, tmp) > 0)) throw new Error('모델의 포트 행렬을 풀 수 없습니다.');
    };
    let total = 0; for (const z of sched) total += z[1];
    setH(sched[0][0], sched[0][2]);
    // 직류 동작점(부하 i0 이 흐르는 상태)에서 시작한다. 직류 경로가 없으면 0 에서 시작하고 전류의 변화분만 본다.
    let scd = 0; for (let i = 0; i < n; i++) scd = Math.max(scd, Math.abs(Gd[i * n + i]));
    const bigD = 1e9 * Math.max(scd, 1); if (ideal || pureL) Gd[vp * n + vp] += bigD;
    const rc = cinv(n, Float64Array.from(Gd), zero, Gdi, tmp), dcOk = rc > 1e-13 && isFinite(Gdi[lp * n + lp]), rdc = dcOk ? Gdi[lp * n + lp] : Infinity;
    const V = new Float64Array(n), rhs = new Float64Array(n), v = new Float64Array(total + 1), tt = new Float64Array(total + 1), iBase = load(0), i0 = dcOk ? iBase : 0;
    if (dcOk) {
      for (let i = 0; i < n; i++) V[i] = -Gdi[i * n + lp] * i0;
      list.forEach((s, q) => {
        const u = V[s.a] - (s.b >= 0 ? V[s.b] : 0), iq = isFinite(s.g0) ? s.g0 * u : bigD * u; si[q] = iq;
        for (let k = st[q]; k < st[q + 1]; k++) { if (bt[k] === 2) s1[k] = u; else if (bt[k] === 3) s1[k] = iq * bw[k]; else if (bt[k] === 4) s2[k] = iq; }
      });
    }
    v[0] = V[lp];
    let k = 0, t = 0;
    const run = (h, cnt) => {   // 시간 걸음 cnt 개를 나아간다
      for (let c2 = 0; c2 < cnt; c2++) {
        k++; t += h;
        rhs.fill(0);
        for (let q = 0; q < S; q++) {
          let E = 0; const iq = si[q];
          for (let b = st[q], e2 = st[q + 1]; b < e2; b++) {
            let e;
            if (isBE) switch (bt[b]) { case 0: e = 0; break; case 1: e = -bz[b] * iq; break; case 2: e = s1[b]; break; case 3: e = bz[b] * bq[b] * s1[b]; break; default: e = -bz[b] * s2[b]; }
            else switch (bt[b]) { case 0: e = 0; break; case 1: e = -(bz[b] * iq + s1[b]); break; case 2: e = s1[b] + bz[b] * iq; break; case 3: e = bz[b] * (bq[b] * s1[b] + s2[b]); break; default: e = -bz[b] * (s2[b] + bq[b] * s1[b]); }
            be[b] = e; E += e;
          }
          const j = -E * sg[q]; sj[q] = j; rhs[sa[q]] -= j; if (sb[q] >= 0) rhs[sb[q]] += j;
        }
        rhs[lp] -= load(t) - (dcOk ? 0 : iBase);
        for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < n; j++) s += Gi[i * n + j] * rhs[j]; V[i] = s; }
        for (let q = 0; q < S; q++) {
          const u = V[sa[q]] - (sb[q] >= 0 ? V[sb[q]] : 0), inew = sg[q] * u + sj[q];
          for (let b = st[q], e2 = st[q + 1]; b < e2; b++) {
            const ty = bt[b]; if (ty === 0) continue;
            const vn = bz[b] * inew + be[b];
            if (ty === 3) s2[b] = isBE ? bq[b] * (vn - s1[b]) : bq[b] * (vn - s1[b]) - s2[b]; else if (ty === 4) s2[b] += isBE ? bq[b] * vn : bq[b] * (vn + s1[b]);
            s1[b] = vn;
          }
          si[q] = inew;
        }
        v[k] = V[lp]; tt[k] = t;
      }
    };
    const CH = Math.max(16, Math.round(3e5 / (nb + n * n + 8)));   // 한 묶음이 1 ms 쯤 되게
    for (let z = 0; z < sched.length; z++) {
      const h = sched[z][0], cnt = sched[z][1];
      if (z) setH(h, sched[z][2]);
      for (let did = 0; did < cnt;) { const m = Math.min(CH, cnt - did); run(h, m); did += m; if (ctl && ctl.due()) { yield ctl.tick; ctl.mark(); } }
    }
    return { t: tt, v, rdc, dcOk, work: total * nb };
  }
  function tranModel(model, c, sched, load) { return drain(tranModelG(model, c, sched, load, null)); }
  /* 시간 구간 짜기: [0, t0] 는 정상 상태(몇 걸음), 램프 [t0, t0 + tr] 는 m 등분, 그 뒤로는 간격을 두 배씩 키우되
   * 관찰 시간의 1/1000 을 넘기지 않는다. lev 를 1 올리면 모든 간격이 반이 되고 시각 점은 앞 단계의 점을 모두 포함한다. */
  function tranSched(T, t0, tr, lev) {
    const f = 1 << lev, m = 50 * f, h1 = tr / m, hmax = T / 1000 / f, B = 200 * f, sched = [[t0 / (4 * f), 4 * f], [h1, 1, true], [h1, m - 1]];
    let t = t0 + tr, h = h1, first = true;
    while (h * 2 <= hmax * 1.0000001 && t + B * h < T) { if (first) { sched.push([h, 1, true]); sched.push([h, B - 1]); first = false; } else sched.push([h, B]); t += B * h; h *= 2; }
    const rest = T - t; if (rest > 0) { const cnt = Math.max(1, Math.ceil(rest / (h * f) - 1e-9)) * f; sched.push([rest / cnt, cnt]); }
    return sched;
  }
  /* Vdroop: 모델은 시간 영역에서 풀고(간격을 반씩 줄여 가며 답이 더 변하지 않을 때까지), 데이터는 모델과의 차이 ΔZ 가 만드는 전압만 주파수 영역에서 더한다.
   * droopGen 은 단계마다 { stage: 'tran', lev } 를, 계산 도중에는 opt.slice(ms, 기본 40)마다 { stage: 'work', part: 'freq' | 'tran' | 'delta', lev } 를 내놓는 생성기. 결과: { t, vm, vd, il, …, conv, waveOk, errEst, rmsEst, hRamp, hNeed, ring, fTop }
   *  c: { v0, vrm: { port, mode: 'ideal' | 'rl' | 'none', r, l }, load: { port, i0, di, tr }, tobs, band: [맞춤 대역], dband: [데이터 대역] } */
  function* droopGen(net, model, c, opt) {
    const n = model.n, nn = n * n, lp = c.load.port, vp = c.vrm.port, F = net.f, Mall = F.length;
    const slice = (opt && opt.slice) || 40, tick = { stage: 'work', part: 'freq', lev: 0 };
    const ctl = { tick, last: Date.now(), due() { return Date.now() - this.last >= slice; }, mark() { this.last = Date.now(); } };
    const yr = new Float64Array(nn), yi = new Float64Array(nn), zr = new Float64Array(nn), zi = new Float64Array(nn), out = new Float64Array(2);
    const term = (w) => { // 전원 쪽 종단을 붙인 뒤 부하 포트에서 본 임피던스 → out
      if (c.vrm.mode !== 'none') {
        let sc = 1; for (let e = 0; e < nn; e++) sc = Math.max(sc, Math.abs(yr[e]), Math.abs(yi[e]));
        const r = c.vrm.mode === 'rl' ? c.vrm.r : 0, x = c.vrm.mode === 'rl' ? w * c.vrm.l : 0, d = r * r + x * x;
        if (d > 1e-30 && 1 / Math.sqrt(d) < 1e9 * sc) { yr[vp * n + vp] += r / d; yi[vp * n + vp] -= x / d; } else yr[vp * n + vp] += 1e9 * sc;
      }
      if (!(cinv(n, yr, yi, zr, zi) > 1e-15)) { out[0] = NaN; out[1] = NaN; return false; }
      out[0] = zr[lp * n + lp]; out[1] = zi[lp * n + lp]; return true;
    };
    // 주파수 영역: 데이터 점마다 (전원 종단까지 붙인) 부하 포트 임피던스
    const zdR = new Float64Array(Mall), zdI = new Float64Array(Mall), zmR = new Float64Array(Mall), zmI = new Float64Array(Mall);
    for (let k = 0; k < Mall; k++) {
      if ((k & 31) === 31 && ctl.due()) { yield tick; ctl.mark(); }
      const w = TWO_PI * F[k];
      for (let e = 0; e < nn; e++) { yr[e] = net.Yr[k * nn + e]; yi[e] = net.Yi[k * nn + e]; }
      term(w); zdR[k] = out[0]; zdI[k] = out[1];
      modelY(model, w, yr, yi); term(w); zmR[k] = out[0]; zmI[k] = out[1];
    }
    // 시간 영역(모델)
    const tr = c.load.tr, T = c.tobs, i0 = c.load.i0, di = c.load.di, t0 = 0.05 * T, BUDGET = c.budget || 1.5e8;
    const iAt = (t) => i0 + di * (t <= t0 ? 0 : Math.min(1, (t - t0) / tr));
    tick.part = 'tran';
    let lev = 0, sim = yield* tranModelG(model, c, tranSched(T, t0, tr, 0), iAt, ctl), conv = false, errEst = NaN, swing = 0;
    for (let k = 0; k < sim.v.length; k++) swing = Math.max(swing, Math.abs(sim.v[k] - sim.v[0]));
    const tolV = Math.max(1e-7, 2e-4 * swing);
    let rmsEst = NaN; const mins = [sim.v.reduce((a, b) => Math.min(a, b), Infinity)];
    while (lev < 7 && sim.work * 2 <= BUDGET) {
      yield { stage: 'tran', lev: lev + 1 }; ctl.mark(); tick.lev = lev + 1;
      const s2 = yield* tranModelG(model, c, tranSched(T, t0, tr, lev + 1), iAt, ctl);
      let d2 = 0, m1 = Infinity, m2 = Infinity, x1 = -Infinity, x2 = -Infinity;
      for (let k = 0; k < sim.v.length; k++) { const a = sim.v[k], e = s2.v[2 * k] - a; d2 += e * e; if (a < m1) m1 = a; if (a > x1) x1 = a; }
      for (let k = 0; k < s2.v.length; k++) { const a = s2.v[k]; if (a < m2) m2 = a; if (a > x2) x2 = a; }
      // 2차 정확도: 간격을 반으로 줄이면 오차는 1/4 → 남은 오차는 차이의 1/3 쯤.
      //  errEst: 화면에 내는 값(최저 · 최고 전압)의 남은 오차.  rmsEst: 파형 전체(같은 시각 점끼리)의 rms 차이.
      // 둘 다 허용값(전압 변화 폭의 0.02 %) 아래로 내려가면 멈춘다. 빠르고 오래가는 울림이 있으면 위상이 조금만 밀려도 rms 가 남으므로,
      // 그때는 끝 단계까지 가 본 뒤 값이 수렴했으면 수렴으로 보고(conv), 파형은 따로 표시한다(waveOk: rms 가 허용값의 5배 안).
      rmsEst = Math.sqrt(d2 / sim.v.length) / 3; errEst = Math.max(Math.abs(m2 - m1), Math.abs(x2 - x1)) / 3; sim = s2; lev++; mins.push(m2);
      if (errEst <= tolV && rmsEst <= tolV) { conv = true; break; }
    }
    const waveOk = rmsEst <= 5 * tolV; if (!conv && errEst <= tolV) conv = true;
    tick.part = 'delta'; tick.lev = lev;
    const steps = sim.v.length - 1, tt = sim.t;
    /* 데이터와 모델의 차이 ΔZ 가 만드는 전압을 더한다. 데이터가 있는 주파수(c.dband, 없으면 c.band)를 모두 쓴다.
     *  · 맞춤 대역(c.band) 안: 데이터 점에서의 차이(Zd − Zm)를 점 사이에서 이어 쓴다. 점 사이의 모양은 모델이 채운다.
     *  · 맞춤 대역 밖: 모델이 데이터와 무관하므로, 데이터를 점 사이에서 이어 쓰고 그 주파수에서 계산한 모델 값을 뺀다.
     *  · 낮은 대역은 주기 4T 의 푸리에 급수(오르는 모서리와 내리는 모서리), 그 위는 오르는 모서리 하나의 과도 응답으로
     *    대역을 나눠(log f 에서 코사인으로 겹침) 따로 계산해 더한다. 관찰 시간이 길어도 데이터의 꼭대기 주파수까지 반영된다. */
    const W = 4 * T, fitA = c.band[0], fitB = c.band[1], dA = c.dband ? c.dband[0] : fitA, dB = c.dband ? c.dband[1] : fitB, NB = 262144, dz = new Float64Array(2), bi = [];
    for (let k = 0; k < Mall; k++) if (F[k] > 0 && F[k] >= dA && F[k] <= dB && isFinite(zdR[k]) && isFinite(zmR[k])) bi.push(k);
    let dvAt = () => 0, dv0 = 0, fTop = 0, fBot = 0, hfTail = 0;
    if (bi.length > 1) {
      const lf = bi.map((k) => Math.log(F[k])), fLoD = F[bi[0]], fHiD = F[bi[bi.length - 1]]; let q = 0;
      const dzAt = (f) => {                                                   // dz ← ΔZ(f)
        const x = Math.log(f); if (lf[q] > x) q = 0; while (q < bi.length - 2 && lf[q + 1] < x) q++;
        const u = Math.min(1, Math.max(0, (x - lf[q]) / (lf[q + 1] - lf[q]))), k1 = bi[q], k2 = bi[q + 1];
        if (f >= fitA && f <= fitB) { dz[0] = (zdR[k1] - zmR[k1]) * (1 - u) + (zdR[k2] - zmR[k2]) * u; dz[1] = (zdI[k1] - zmI[k1]) * (1 - u) + (zdI[k2] - zmI[k2]) * u; return; }
        const w = TWO_PI * f; modelY(model, w, yr, yi);
        if (!term(w)) { dz[0] = 0; dz[1] = 0; return; }
        dz[0] = zdR[k1] * (1 - u) + zdR[k2] * u - out[0]; dz[1] = zdI[k1] * (1 - u) + zdI[k2] * u - out[1];
      };
      const fall = (f, a, b) => (f <= a ? 1 : f >= b ? 0 : 0.5 * (1 + Math.cos(Math.PI * Math.log(f / a) / Math.log(b / a))));
      // 낮은 대역: 주기 W 의 사다리꼴 펄스열(t0 에서 오르고 t0 + 2T 에서 내림)
      let N1 = 4096; while (N1 < 8 * W * fHiD && N1 < NB) N1 *= 2;
      const f2 = N1 / (8 * W), multi = fHiD > f2 * 1.0001, f1 = multi ? f2 / 2 : Infinity;
      const dR = new Float64Array(N1), dI = new Float64Array(N1);
      for (let k = 1; k < N1 / 2; k++) {
        if ((k & 255) === 255 && ctl.due()) { yield tick; ctl.mark(); }
        const f = k / W; if (f < fLoD) continue; if (f > fHiD) break;
        const wt = multi ? fall(f, f1, f2) : 1; if (wt <= 0) break;
        dzAt(f);
        const w = TWO_PI * f, a = w * tr / 2, sinc = a < 1e-8 ? 1 : Math.sin(a) / a, p0 = -w * (t0 + tr / 2), p1 = -w * (t0 + 2 * T + tr / 2);
        const er = Math.cos(p0) - Math.cos(p1), ei = Math.sin(p0) - Math.sin(p1), g = sinc / (w * W) * di * N1 * wt, cr = ei * g, ci = -er * g;
        const xr = dz[0] * cr - dz[1] * ci, xi = dz[0] * ci + dz[1] * cr;
        dR[k] = xr; dI[k] = xi; dR[N1 - k] = xr; dI[N1 - k] = -xi; if (!fBot) fBot = f; fTop = f;
      }
      fft(dR, dI, true);
      if (ctl.due()) { yield tick; ctl.mark(); }
      // 높은 대역들: 오르는 모서리 하나(τ = 0 에서 tr 동안 0 → ΔI)의 응답. 주기는 그 대역 맨 아래 주파수의 256 주기
      const bands = [];
      for (let a1 = f1, a2 = f2; multi && a1 < fHiD;) {
        const Wj = 256 / a1, top = NB / (8 * Wj), last = fHiD <= top, b1 = last ? Infinity : top / 2, b2 = last ? Infinity : top, hR = new Float64Array(NB), hI = new Float64Array(NB);
        for (let m = 1; m < NB / 2; m++) {
          if ((m & 255) === 255 && ctl.due()) { yield tick; ctl.mark(); }
          const f = m / Wj; if (f <= a1) continue; if (f > fHiD || f >= b2) break;
          const wt = (1 - fall(f, a1, a2)) * fall(f, b1, b2); if (wt <= 0) continue;
          dzAt(f);
          const w = TWO_PI * f, a = w * tr / 2, sinc = a < 1e-8 ? 1 : Math.sin(a) / a, g = sinc / (w * Wj) * di * NB * wt, cr = -Math.sin(a) * g, ci = -Math.cos(a) * g;
          const xr = dz[0] * cr - dz[1] * ci, xi = dz[0] * ci + dz[1] * cr;
          hR[m] = xr; hI[m] = xi; hR[NB - m] = xr; hI[NB - m] = -xi; fTop = f;
        }
        if (ctl.due()) { yield tick; ctl.mark(); }
        fft(hR, hI, true);
        if (ctl.due()) { yield tick; ctl.mark(); }
        let tl = 0; for (let j = Math.floor(0.625 * NB); j < Math.floor(0.75 * NB); j++) tl = Math.max(tl, Math.abs(hR[j]));
        hfTail = Math.max(hfTail, tl); bands.push({ W: Wj, v: hR });
        if (last) break; a1 = b1; a2 = b2;
      }
      // 점 사이는 3차(Catmull–Rom) 보간
      const cub = (v, N, y) => { const j = Math.floor(y), u = y - j, v0 = v[(j - 1 + N) % N], v1 = v[j % N], v2 = v[(j + 1) % N], v3 = v[(j + 2) % N]; return v1 + 0.5 * u * (v2 - v0 + u * (2 * v0 - 5 * v1 + 4 * v2 - v3 + u * (3 * (v1 - v2) + v3 - v0))); };
      dvAt = (t) => {
        let s = cub(dR, N1, t / W * N1);
        for (const b of bands) { const tau = t - t0; if (tau < -0.25 * b.W || tau >= 0.75 * b.W) continue; s += cub(b.v, NB, (tau < 0 ? tau + b.W : tau) / b.W * NB); }
        return s;
      };
      dv0 = dR[0];
    }
    // 결과 정리: 전체 해상도에서 최저 전압을 찾고, 그림용으로는 구간마다 최소 · 최대만 남긴다
    const vmF = sim.v, vdF = new Float64Array(steps + 1);
    let vminM = Infinity, vminD = Infinity, tM = 0, tD = 0, dmax = 0;
    for (let k = 0; k <= steps; k++) {
      if ((k & 4095) === 4095 && ctl.due()) { yield tick; ctl.mark(); }
      const dv = dvAt(tt[k]), a = c.v0 + vmF[k], b = a - dv; vmF[k] = a; vdF[k] = b;
      if (a < vminM) { vminM = a; tM = tt[k]; } if (b < vminD) { vminD = b; tD = tt[k]; }
      if (Math.abs(dv) > dmax) dmax = Math.abs(dv);
    }
    const idx = [];
    if (steps + 1 <= 5000) for (let k = 0; k <= steps; k++) idx.push(k);
    else { const nbk = 2400, B = (steps + 1) / nbk; for (let b = 0; b < nbk; b++) { const a = Math.floor(b * B), e = Math.min(steps + 1, Math.floor((b + 1) * B)); let lo = a, hi = a; for (let k = a; k < e; k++) { if (vmF[k] < vmF[lo]) lo = k; if (vmF[k] > vmF[hi]) hi = k; } if (lo === hi) idx.push(lo); else { idx.push(Math.min(lo, hi)); idx.push(Math.max(lo, hi)); } } }
    const P = idx.length, t = new Float64Array(P), vm = new Float64Array(P), vd = new Float64Array(P), il = new Float64Array(P);
    for (let q = 0; q < P; q++) { const k = idx[q]; t[q] = tt[k]; vm[q] = vmF[k]; vd[q] = vdF[k]; il[q] = iAt(tt[k]); }
    const vStart = vmF[0], vEnd = sim.dcOk ? c.v0 - (i0 + di) * sim.rdc : NaN;
    // 빠른 울림 찾기(모델 파형): 계단 시작부터 6·tr 동안 되돌림이 swing 의 0.3 % 를 넘는 꺾임점을 세어, 골이 3개 이상이면 골 사이 간격으로 주파수를 잰다
    let ring = null;
    {
      const thr = 3e-3 * swing, tEnd = Math.min(T, t0 + 6 * tr), ext = [];
      let dir = 0, hiK = -1, loK = -1, hiV = 0, loV = 0;
      for (let k = 0; k <= steps && tt[k] <= tEnd; k++) {
        if (tt[k] < t0) continue; const v = vmF[k];
        if (hiK < 0) { hiK = loK = k; hiV = loV = v; continue; }
        if (dir === 0) { if (v > hiV) { hiV = v; hiK = k; } if (v < loV) { loV = v; loK = k; } if (v - loV > thr) { ext.push([loK, -1]); dir = 1; hiV = v; hiK = k; } else if (hiV - v > thr) { ext.push([hiK, 1]); dir = -1; loV = v; loK = k; } }
        else if (dir > 0) { if (v > hiV) { hiV = v; hiK = k; } else if (v < hiV - thr) { ext.push([hiK, 1]); dir = -1; loV = v; loK = k; } }
        else if (v < loV) { loV = v; loK = k; } else if (v > loV + thr) { ext.push([loK, -1]); dir = 1; hiV = v; hiK = k; }
      }
      const mins = ext.filter((e) => e[1] < 0).map((e) => tt[e[0]]);
      if (mins.length >= 3 && thr > 0) {
        const gap = []; for (let i = 1; i < mins.length; i++) gap.push(mins[i] - mins[i - 1]); gap.sort((a, b) => a - b);
        const amp = []; for (let i = 1; i < ext.length; i++) amp.push(Math.abs(vmF[ext[i][0]] - vmF[ext[i - 1][0]]) / 2); amp.sort((a, b) => a - b);
        const P = gap[gap.length >> 1]; if (P > 0) ring = { f: 1 / P, amp: amp[amp.length >> 1], cycles: mins.length, ppp: P / (tr / (50 << lev)) };   // ppp: 울림 한 주기에 든 시간 점 수
      }
    }
    let levNeed = lev; { const mF = mins[lev], tolM = Math.max(2e-3 * Math.abs(mF - (vStart - c.v0)), 1e-7); while (levNeed > 0 && Math.abs(mins[levNeed - 1] - mF) <= tolM) levNeed--; }
    return {
      t, vm, vd, il, steps, lev, hRamp: tr / (50 << lev), hNeed: tr / (50 << levNeed), levNeed, conv, waveOk, errEst, rmsEst, tolV, t0, rdc: sim.rdc, dcOk: sim.dcOk, vminM, vminD, tM, tD, dmax, vStart, vEnd,
      wrap: Math.abs(dv0) > Math.max(2e-5, 0.02 * Math.abs(c.v0 - vminM)), dv0, fBot, fTop, hfTail, ring, swing, full: { t: tt, vm: vmF, vd: vdF },
      f: F, zd: [zdR, zdI], zm: [zmR, zmI],
    };
  }
  function droop(net, model, c) { return drain(droopGen(net, model, c)); }
  // 모델의 Y · Z 곡선 (그림용). freqs: Hz 배열
  function modelCurves(model, freqs) {
    const n = model.n, nn = n * n, M = freqs.length, Yr = new Float64Array(M * nn), Yi = new Float64Array(M * nn), Zr = new Float64Array(M * nn), Zi = new Float64Array(M * nn), ok = new Uint8Array(M);
    const a = new Float64Array(nn), b = new Float64Array(nn), c2 = new Float64Array(nn), d = new Float64Array(nn);
    for (let k = 0; k < M; k++) {
      modelY(model, TWO_PI * freqs[k], a, b);
      for (let e = 0; e < nn; e++) { Yr[k * nn + e] = a[e]; Yi[k * nn + e] = b[e]; }
      if (cinv(n, a, b, c2, d) > 1e-14) { ok[k] = 1; for (let e = 0; e < nn; e++) { Zr[k * nn + e] = c2[e]; Zi[k * nn + e] = d[e]; } }
    }
    return { Yr, Yi, Zr, Zi, ok };
  }

  const RLCFIT = {
    parseTouchstone, writeTouchstone, toNet, netZ, qa, secShare, branchList, branchData, fit, fitGen, compare, mkTargets, polish, passivity, compensate, modelStats, modelY, secY, secNeg, canon, chainOf,
    netlist, parseNetlist, portY, verifyNetlist, verifyNetlistGen, testbench, droop, droopGen, tranModel, tranSched, modelCurves, prune, tidy, cinv, num,
    _: { qr, lstsq, nnls, lsi, lsiB, eigReal, symMinEig, symMinVec, cinv, fft, vf, cholSolve, enforce },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = RLCFIT;
  else root.RLCFIT = RLCFIT;
})(typeof window !== 'undefined' ? window : globalThis);

/* ADS Study Lab — 실습실 7의 회로 그림 (SVG 글을 만든다. DOM 을 쓰지 않아 Node 에서도 돈다)
 *   icon(key)                 예제 단추에 넣는 작은 그림
 *   ladder(text, o)           예제의 정답 회로(.subckt 글)를 사다리 꼴로 그린다.   o: { num, fmt, tags: { 소자 이름: 이름표 } }
 *   model(groups, o)          변환한 등가회로 전체(포트 1 ~ 2개).                 o: { fmt, all }
 *   map(groups, names, sel)   포트가 3개 이상일 때의 가지 지도(가지마다 상자 하나)
 *   branch(group, o)          가지 하나에 병렬로 달린 묶음들
 *   shapes()                  설명용 그림 둘: π형(가지가 포트에만 달림)과 사다리형(안쪽 노드가 있음)
 * groups: [{ a, b(기준이면 -1), an, bn, secs: [{ idx, cls('' | 'neg' | 'comp'), blocks }] }] — blocks 는 RLCFIT.chainOf 의 꼴.
 * 그림 속 값은 크기(절댓값)만 적고, 음(−)의 묶음은 줄기 전체를 다른 선으로 그린다. */
(function () {
  'use strict';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const q = (v) => Math.round(v * 10) / 10;
  // 치수: 세로 줄기의 소자 하나 46, 가로 줄기의 소자 하나 58, 세로 줄기 한 칸 78(값 글자 자리 포함), 병렬 쌍이 든 칸은 22 더
  const VB = 46, HB = 58, COLW = 78, PAIRW = 22;
  // 소자 기호(가로 방향, 가운데가 원점, 길이 36). 회로도 연습장의 기호와 같은 꼴
  const D = {
    R: 'M-18 0H-10.8L-9 -4.5 -5.4 4.5 -1.8 -4.5 1.8 4.5 5.4 -4.5 9 4.5 10.8 0H18',
    L: 'M-18 0H-10.8a2.7 2.7 0 0 1 5.4 0a2.7 2.7 0 0 1 5.4 0a2.7 2.7 0 0 1 5.4 0a2.7 2.7 0 0 1 5.4 0H18',
    C: 'M-18 0H-2.5M2.5 0H18M-2.5 -7.2V7.2M2.5 -7.2V7.2',
  };
  const UNIT = { R: 'Ω', L: 'H', C: 'F' };
  const sym = (k, x, y, vert) => `<path class="w" d="${D[k]}" transform="translate(${q(x)} ${q(y)})${vert ? ' rotate(90)' : ''}"/>`;
  const wire = (d) => `<path class="w" d="${d}"/>`;
  const dot = (x, y) => `<circle class="dot" cx="${q(x)}" cy="${q(y)}" r="2.6"/>`;
  const txt = (x, y, s, cls) => `<text${cls ? ` class="${cls}"` : ''} x="${q(x)}" y="${q(y)}">${esc(s)}</text>`;
  const at = (inner, x, y) => `<g transform="translate(${q(x)} ${q(y)})">${inner}</g>`;
  // 단자: 포트는 동그라미, 기준(REF)은 알약 꼴
  const term = (x, y, name) => (name === 'REF'
    ? `<rect class="pt" x="${q(x - 17)}" y="${q(y - 9)}" width="34" height="18" rx="9"/>`
    : `<circle class="pt" cx="${q(x)}" cy="${q(y)}" r="11"/>`) + txt(x, y, name, 'pn m');
  const svg = (W, H, body, label, minW) => `<svg class="sfig" viewBox="0 0 ${Math.ceil(W)} ${Math.ceil(H)}" style="min-width:${minW || Math.ceil(W)}px;max-width:${Math.round(W * 1.15)}px" role="img" aria-label="${esc(label)}">${body}</svg>`;

  /* ---------- 묶음 하나 = 소자 줄기 ---------- */
  // chainOf 의 블록 → [{ k, v }] (둘이면 병렬 쌍)
  const norm = (b) => (b[0] === 0 ? [{ k: 'R', v: b[1] }] : b[0] === 1 ? [{ k: 'L', v: b[1] }] : b[0] === 2 ? [{ k: 'C', v: b[1] }] : b[0] === 3 ? [{ k: 'C', v: b[1] }, { k: 'R', v: b[2] }] : [{ k: 'R', v: b[1] }, { k: 'L', v: b[2] }]);
  // 직렬로만 이어진 줄기는 캡을 맨 앞에 그린다(예제 그림의 C ─ ESR ─ ESL 과 같은 차례. 직렬이라 차례는 동작과 무관하다)
  const prep = (sec) => {
    let bl = sec.blocks.map(norm); const pair = bl.some((b) => b.length > 1);
    if (!pair) bl = bl.filter((b) => b[0].k === 'C').concat(bl.filter((b) => b[0].k !== 'C'));
    return { idx: sec.idx, cls: sec.cls || '', bl, pair };
  };
  // 많으면 앞의 (cap − 1)개만 그리고 나머지는 "외 N묶음" 상자 하나로
  const cut = (secs, cap) => (secs.length > cap ? { list: secs.slice(0, cap - 1).map(prep), more: secs.length - (cap - 1) } : { list: secs.map(prep), more: 0 });
  const maxBl = (lists) => Math.max(1, ...lists.map((l) => Math.max(0, ...l.list.map((s) => s.bl.length))));
  const ixText = (sec) => '#' + sec.idx + (sec.cls === 'neg' ? ' (−)' : '');
  const grp = (sec, inner) => `<g class="sec${sec.cls ? ' ' + sec.cls : ''}">${inner}</g>`;

  // 세로 줄기: (cx, y0) 에서 (cx, y1) 까지. 값은 오른쪽에 적는다
  function vchain(sec, cx, y0, y1, fmt) {
    const lab = (e) => fmt(Math.abs(e.v), UNIT[e.k]);
    let s = '', y = y0;
    for (const b of sec.bl) {
      const yc = y + VB / 2;
      if (b.length === 1) s += wire(`M${q(cx)} ${q(y)}V${q(yc - 18)}M${q(cx)} ${q(yc + 18)}V${q(y + VB)}`) + sym(b[0].k, cx, yc, 1) + txt(cx + 12, yc, lab(b[0]));
      else {
        const xa = cx - 11, xb = cx + 11;
        s += wire(`M${q(cx)} ${q(y)}V${q(yc - 18)}M${q(xa)} ${q(yc - 18)}H${q(xb)}M${q(xa)} ${q(yc + 18)}H${q(xb)}M${q(cx)} ${q(yc + 18)}V${q(y + VB)}`)
          + sym(b[0].k, xa, yc, 1) + sym(b[1].k, xb, yc, 1) + txt(cx + 23, yc - 7, lab(b[0])) + txt(cx + 23, yc + 7, lab(b[1]));
      }
      y += VB;
    }
    if (y < y1) s += wire(`M${q(cx)} ${q(y)}V${q(y1)}`);
    if (sec.idx) s += txt(cx + 5, y1 - 8, ixText(sec), 'ix');
    return grp(sec, s);
  }
  // 가로 줄기: (x0, y) 에서 (x1, y) 까지. 값은 위에(병렬 쌍의 아래 소자는 아래에) 적는다
  function hchain(sec, x0, x1, y, fmt) {
    const lab = (e) => fmt(Math.abs(e.v), UNIT[e.k]);
    let s = wire(`M${q(x0)} ${q(y)}H${q(x0 + 8)}`), x = x0 + 8;
    for (const b of sec.bl) {
      const xc = x + HB / 2;
      if (b.length === 1) s += wire(`M${q(x)} ${q(y)}H${q(xc - 18)}M${q(xc + 18)} ${q(y)}H${q(x + HB)}`) + sym(b[0].k, xc, y, 0) + txt(xc, y - 15, lab(b[0]), 'm');
      else {
        const ya = y - 11, yb = y + 11;
        s += wire(`M${q(x)} ${q(y)}H${q(xc - 18)}M${q(xc - 18)} ${q(ya)}V${q(yb)}M${q(xc + 18)} ${q(ya)}V${q(yb)}M${q(xc + 18)} ${q(y)}H${q(x + HB)}`)
          + sym(b[0].k, xc, ya, 0) + sym(b[1].k, xc, yb, 0) + txt(xc, ya - 15, lab(b[0]), 'm') + txt(xc, yb + 15, lab(b[1]), 'm');
      }
      x += HB;
    }
    if (x < x1) s += wire(`M${q(x)} ${q(y)}H${q(x1)}`);
    if (sec.idx) s += txt(x1 - 5, y - 9, ixText(sec), 'ix e');
    return grp(sec, s);
  }
  // 세로 줄기 여럿(기준으로 내려가는 가지). 왼쪽 위가 원점, 높이 h. 반환 xs = 줄기의 x 자리
  function vbank(list, more, h, fmt) {
    let s = '', x = 0; const xs = [];
    for (const sec of list) { const cx = x + (sec.pair ? 21 : 10); s += vchain(sec, cx, 0, h, fmt); xs.push(cx); x += sec.pair ? COLW + PAIRW : COLW; }
    if (more) {
      const cx = x + 26;
      s += wire(`M${cx} 0V12M${cx} ${q(h - 12)}V${q(h)}`) + `<rect class="more" x="${cx - 24}" y="12" width="48" height="${q(h - 24)}" rx="4"/>` + txt(cx, h / 2 - 8, '외', 'm mo') + txt(cx, h / 2 + 8, more + '묶음', 'm mo');
      xs.push(cx); x += 60;
    }
    return { svg: s, w: x, xs };
  }
  // 가로 줄기 여럿(두 단자를 잇는 가지). 왼쪽 버스의 맨 아래가 원점이고 위로 쌓는다. top = 맨 위 y(음수), low = 원점 아래로 차지하는 높이
  function hbank(list, more, fmt) {
    const nb = Math.max(1, ...list.map((s) => s.bl.length)), w = 8 + nb * HB + 44, ys = [];
    let s = '', y = 0, up = 0;
    list.forEach((sec, r) => { if (r) y -= up + (sec.pair ? 35 : 9); s += hchain(sec, 0, w, y, fmt); up = sec.pair ? 35 : 24; ys.push(y); });
    if (more) {
      if (list.length) y -= up + 16;
      s += wire(`M0 ${y}H14M${w - 14} ${y}H${w}`) + `<rect class="more" x="14" y="${y - 11}" width="${w - 28}" height="22" rx="4"/>` + txt(w / 2, y, '외 ' + more + '묶음', 'm mo');
      up = 16; ys.push(y);
    }
    const yEnd = ys.length ? ys[ys.length - 1] : 0;
    if (yEnd < 0) { s += wire(`M0 0V${yEnd}M${w} 0V${yEnd}`); ys.slice(0, -1).forEach((yy) => { s += dot(0, yy) + dot(w, yy); }); }
    return { svg: s, w, top: y - up, low: list.length && list[0].pair ? 37 : 14, empty: !ys.length };
  }

  /* ---------- 변환한 등가회로: 포트 1 ~ 2개 ---------- */
  function model(groups, o) {
    const fmt = o.fmt, capV = o.all ? 24 : 6, capH = o.all ? 16 : 5;
    const sh = groups.filter((g) => g.b < 0), se = groups.find((g) => g.b >= 0) || null;
    const c1 = cut(sh[0].secs, capV), c2 = se && sh[1] ? cut(sh[1].secs, capV) : null, cs = se ? cut(se.secs, capH) : null;
    const hV = maxBl(c2 ? [c1, c2] : [c1]) * VB + 22, hb = cs ? hbank(cs.list, cs.more, fmt) : null;
    const yRail = Math.max(30, hb ? 26 - hb.top : 0), yRef = yRail + hV, P1 = 26;
    const tag = (g, x) => txt(x, yRef + 18, `${g.an} ─ ${g.bn} · ${g.secs.length}묶음`, 'tag m');
    const mid = (x0, b) => (b.xs.length ? x0 + (b.xs[0] + b.xs[b.xs.length - 1]) / 2 : x0);
    let s = '', x = 43, refEnd = 43, W;
    const b1 = vbank(c1.list, c1.more, hV, fmt), x1 = x;
    s += at(b1.svg, x1, yRail);
    if (b1.xs.length) { s += tag(sh[0], mid(x1, b1)); refEnd = x1 + b1.xs[b1.xs.length - 1]; }
    const end1 = b1.xs.length ? x1 + b1.xs[b1.xs.length - 1] : P1 + 11;
    x += b1.w;
    if (se) {
      const xL = x + 6, xR = xL + hb.w;
      s += wire(`M${P1 + 11} ${yRail}H${xL}`) + b1.xs.map((cx) => dot(x1 + cx, yRail)).join('');
      s += hb.empty ? txt((xL + xR) / 2, yRail, '가지 없음', 'm mo') : at(hb.svg, xL, yRail) + txt((xL + xR) / 2, yRail + hb.top - 9, `${se.an} ─ ${se.bn} · ${se.secs.length}묶음`, 'tag m');
      const b2 = vbank(c2.list, c2.more, hV, fmt), x2 = xR + 16, last2 = b2.xs.length ? x2 + b2.xs[b2.xs.length - 1] : xR, P2 = last2 + 34;
      s += at(b2.svg, x2, yRail) + wire(`M${xR} ${yRail}H${P2 - 11}`) + b2.xs.map((cx) => dot(x2 + cx, yRail)).join('') + term(P2, yRail, se.bn);
      if (b2.xs.length) { s += tag(sh[1], mid(x2, b2)); s += b1.xs.map((cx) => dot(x1 + cx, yRef)).join('') + b2.xs.slice(0, -1).map((cx) => dot(x2 + cx, yRef)).join(''); refEnd = last2; }
      else s += b1.xs.slice(0, -1).map((cx) => dot(x1 + cx, yRef)).join('');
      W = Math.max(x2 + b2.w, P2 + 14) + 8;
    } else {
      s += wire(`M${P1 + 11} ${yRail}H${end1}`) + b1.xs.slice(0, -1).map((cx) => dot(x1 + cx, yRail) + dot(x1 + cx, yRef)).join('');
      W = x + 8;
    }
    s += wire(`M43 ${yRef}H${refEnd}`) + term(P1, yRail, sh[0].an) + term(P1, yRef, 'REF');
    const moreN = c1.more + (c2 ? c2.more : 0) + (cs ? cs.more : 0);
    return { svg: svg(W, yRef + 32, s, '변환한 등가회로: ' + groups.map((g) => `${g.an} 과 ${g.bn} 사이에 묶음 ${g.secs.length}개`).join(', ')), more: moreN };
  }

  /* ---------- 포트가 3개 이상일 때: 가지 지도 + 가지 하나 ---------- */
  function map(groups, names, sel) {
    const PW = 92, RH = 30, BW = 60, BH = 18, xs = names.map((_, i) => 70 + i * PW), pairs = [], rows = [];
    groups.forEach((g, k) => { if (g.b >= 0 && g.secs.length) pairs.push({ g, k }); });
    pairs.sort((p, r) => (p.g.b - p.g.a) - (r.g.b - r.g.a) || p.g.a - r.g.a);
    // 짧은 가지부터 포트에 가까운 줄에 놓는다. 같은 줄에서는 구간이 겹치지 않게
    pairs.forEach((p) => { let r = 0; while (rows[r] && rows[r].some((iv) => p.g.a < iv[1] && iv[0] < p.g.b)) r++; (rows[r] = rows[r] || []).push([p.g.a, p.g.b]); p.row = r; });
    const yPort = 22 + rows.length * RH, yBox = yPort + 40, yRef = yBox + 38, topOf = xs.map(() => yPort);
    const box = (x, y, g, k) => `<g class="bx${k === sel ? ' sel' : ''}" data-br="${k}"><title>${esc(g.an + ' ─ ' + g.bn)} · 누르면 아래에 이 가지를 그립니다</title><rect x="${q(x - BW / 2)}" y="${q(y - BH / 2)}" width="${BW}" height="${BH}" rx="4"/>${txt(x, y, g.secs.length + '묶음', 'm')}</g>`;
    let s = '', boxes = '', refEnd = 43;
    pairs.forEach((p) => {
      const y = yPort - 24 - p.row * RH, xa = xs[p.g.a], xb = xs[p.g.b];
      s += wire(`M${xa} ${y}H${xb}`) + dot(xa, y) + dot(xb, y); boxes += box((xa + xb) / 2, y, p.g, p.k);
      topOf[p.g.a] = Math.min(topOf[p.g.a], y); topOf[p.g.b] = Math.min(topOf[p.g.b], y);
    });
    xs.forEach((x, i) => { if (topOf[i] < yPort) s += wire(`M${x} ${yPort - 11}V${topOf[i]}`); });
    groups.forEach((g, k) => { if (g.b < 0 && g.secs.length) { const x = xs[g.a]; s += wire(`M${x} ${yPort + 11}V${yRef}`); boxes += box(x, yBox, g, k); if (x > refEnd) refEnd = x; } });
    groups.forEach((g) => { if (g.b < 0 && g.secs.length && xs[g.a] < refEnd) s += dot(xs[g.a], yRef); });
    s += wire(`M43 ${yRef}H${refEnd}`) + boxes + names.map((nm, i) => term(xs[i], yPort, nm)).join('') + term(26, yRef, 'REF');
    return { svg: svg(xs[xs.length - 1] + 50, yRef + 20, s, '가지 지도: 포트 ' + names.length + '개, 가지마다 병렬 묶음의 수') };
  }
  function branch(g, o) {
    const c = cut(g.secs, o.all ? 24 : 8), hb = hbank(c.list, c.more, o.fmt), y0 = 14 - hb.top, xL = 51, xR = xL + hb.w, rw = g.b < 0 ? 17 : 11, bx = xR + 14 + rw;
    const s = wire(`M37 ${y0}H${xL}M${xR} ${y0}H${bx - rw}`) + at(hb.svg, xL, y0) + term(26, y0, g.an) + term(bx, y0, g.bn);
    return { svg: svg(bx + rw + 12, y0 + hb.low + 6, s, `${g.an} 과 ${g.bn} 사이 가지: 묶음 ${g.secs.length}개`), more: c.more };
  }

  /* ---------- 예제의 정답 회로: 레일 위에 직렬 소자, 레일에서 기준으로 내려가는 캡 ---------- */
  function ladder(text, o) {
    const fmt = o.fmt, num = o.num, tags = o.tags || {}, els = [];
    let pins = [];
    for (const ln of String(text).split('\n')) {
      const t = ln.trim().split(/\s+/); if (!t[0]) continue;
      if (/^\.subckt$/i.test(t[0])) { pins = t.slice(2); continue; }
      const k = t[0].charAt(0).toUpperCase(); if (!D[k] || t.length < 4) continue;
      const e = { name: t[0], k, a: t[1], b: t[2], v: num(t[3]) };
      t.slice(4).forEach((p) => { const m = /^(Rser|Lser)=(.+)$/i.exec(p); if (m) e[m[1].toLowerCase()] = num(m[2]); });
      els.push(e);
    }
    const ref = pins[pins.length - 1], ports = pins.slice(0, -1);
    const ser = els.filter((e) => e.a !== ref && e.b !== ref), shu = els.filter((e) => (e.a === ref) !== (e.b === ref));
    // 소자 하나 → 줄기: 캡은 C ─ ESR ─ ESL, 인덕터는 L ─ R
    const one = (k, v) => [{ k, v }];
    const bl = (e) => (e.k === 'C' ? [one('C', e.v)].concat(e.rser ? [one('R', e.rser)] : [], e.lser ? [one('L', e.lser)] : []) : e.k === 'L' ? [one('L', e.v)].concat(e.rser ? [one('R', e.rser)] : []) : [one('R', e.v)]);
    // 레일 위 노드의 차례: 첫 포트에서 직렬 소자를 따라간다
    const order = [ports[0]], link = [];
    for (;;) {
      const cur = order[order.length - 1], e = ser.find((d) => link.indexOf(d) < 0 && (d.a === cur || d.b === cur) && order.indexOf(d.a === cur ? d.b : d.a) < 0);
      if (!e) break; link.push(e); order.push(e.a === cur ? e.b : e.a);
    }
    const hV = Math.max(1, ...shu.map((e) => bl(e).length)) * VB + 22, sTag = link.some((e) => tags[e.name]), cTag = shu.some((e) => tags[e.name]);
    const yRail = sTag ? 56 : 40, yRef = yRail + hV;
    let s = '', x = 53, from = 37, refEnd = 43, xa = 37;
    order.forEach((nd, i) => {
      const list = shu.filter((e) => e.a === nd || e.b === nd), last = i === order.length - 1, isPort = ports.indexOf(nd) >= 0, first = x;
      xa = list.length ? x + (list.length - 1) * COLW : x;
      s += wire(`M${from} ${yRail}H${xa}`);
      list.forEach((e, j) => {
        const cx = first + j * COLW, end = last && j === list.length - 1 && !(isPort && i > 0);
        s += vchain({ bl: bl(e), cls: '' }, cx, yRail, yRef, fmt);
        if (!(j === 0 && !isPort) && !end) s += dot(cx, yRail);
        if (!(last && j === list.length - 1)) s += dot(cx, yRef);
        refEnd = cx;
      });
      if (!isPort) s += `<path class="inode" d="M${first} ${yRail - 5.5}l5.5 5.5 -5.5 5.5 -5.5 -5.5z"/>` + txt(first, yRail - 17, nd, 'nn m');
      // 같은 이름표가 이어진 칸은 하나로 묶어 가운데에 적는다
      for (let j = 0; j < list.length;) { let k = j; while (k + 1 < list.length && tags[list[k + 1].name] === tags[list[j].name]) k++; if (tags[list[j].name]) s += txt(first + (j + k) / 2 * COLW, yRef + 18, tags[list[j].name], 'tag m'); j = k + 1; }
      if (!last) {
        const e = link[i], b = bl(e), xs0 = xa + 6, xe = xs0 + 8 + b.length * HB;
        s += wire(`M${xa} ${yRail}H${xs0}`) + hchain({ bl: b, cls: '' }, xs0, xe, yRail, fmt);
        if (tags[e.name]) s += txt((xs0 + 8 + xe) / 2, yRail - 34, tags[e.name], 'tag m');
        from = xe; x = xe + 6;
      }
    });
    const lastNd = order[order.length - 1], twoPort = order.length > 1 && ports.indexOf(lastNd) >= 0;
    if (twoPort) s += wire(`M${xa} ${yRail}H${xa + 23}`) + term(xa + 34, yRail, lastNd);
    s += wire(`M43 ${yRef}H${refEnd}`) + term(26, yRail, ports[0]) + term(26, yRef, 'REF');
    return svg(xa + 76, yRef + (cTag ? 32 : 14), s, o.label || '예제 회로');
  }

  /* ---------- 설명용: π형과 사다리형을 나란히 ---------- */
  function shapes() {
    const yR = 44, yG = 140;
    const box = (x, y, w) => `<rect class="bk" x="${x - w / 2}" y="${y - 11}" width="${w}" height="22" rx="4"/>` + txt(x, y, '가지', 'm bt');
    const a = wire(`M37 ${yR}H118M182 ${yR}H263M72 ${yR}V81M72 103V${yG}M228 ${yR}V81M228 103V${yG}M43 ${yG}H228`)
      + box(150, yR, 64) + box(72, 92, 54) + box(228, 92, 54) + dot(72, yR) + dot(228, yR) + dot(72, yG)
      + term(26, yR, 'P1') + term(274, yR, 'P2') + term(26, yG, 'REF')
      + txt(150, 166, 'π형 — 가지가 전부 포트에 달린다', 'tag m') + txt(150, 183, '가지 하나 = R · L · C 묶음 여러 개(병렬)', 'sub m');
    const xs = [46, 112, 198, 274];
    let b = wire(`M37 ${yR}H61M97 ${yR}H137M173 ${yR}H218M254 ${yR}H283M43 ${yG}H274`) + [79, 155, 236].map((x) => sym('L', x, yR, 0)).join('');
    xs.forEach((x, i) => { b += wire(`M${x} ${yR}V74M${x} 110V${yG}`) + sym('C', x, 92, 1) + (i < 3 ? dot(x, yG) : '') + (i === 0 || i === 3 ? dot(x, yR) : `<path class="inode" d="M${x} ${yR - 5.5}l5.5 5.5 -5.5 5.5 -5.5 -5.5z"/>` + txt(x, yR - 17, 'N' + i, 'nn m')); });
    b += term(26, yR, 'P1') + term(294, yR, 'P2') + term(26, yG, 'REF')
      + txt(160, 166, '사다리형 — 캡이 안쪽 노드(N1 · N2)에도 달린다', 'tag m') + txt(160, 183, '안쪽 노드는 포트가 아니라서 밖에서 잴 수 없다', 'sub m');
    return svg(300, 194, a, 'π형: 포트와 기준 사이의 가지 둘과 두 포트를 잇는 가지 하나', 250) + svg(320, 194, b, '사다리형: 포트 사이에 안쪽 노드 N1, N2 가 있고 노드마다 캡이 달린다', 266);
  }

  /* ---------- 예제 단추의 작은 그림 ---------- */
  const cap = (x) => `M${x} 5V10.5M${x - 3.5} 10.5H${x + 3.5}M${x - 3.5} 13.5H${x + 3.5}M${x} 13.5V19`;
  const ICON = {
    pi: { d: 'M3 5H45M3 19H45' + cap(10) + cap(38), f: [[19, 10]], p: [3, 45] },
    ladder: { d: 'M3 5H45M3 19H45' + cap(8) + cap(19) + cap(29) + cap(40), f: [[11.5, 4], [22, 4], [32.5, 4]], p: [3, 45] },
    one: { d: 'M3 5H40V8M40 16V19M3 19H40' + cap(12) + cap(24) + 'M36 12a4 4 0 1 0 8 0a4 4 0 1 0 -8 0', f: [[15, 6], [27, 6]], p: [3] },
  };
  function icon(key) {
    const c = ICON[key]; if (!c) return '';
    return `<svg class="exico" viewBox="0 0 48 22" aria-hidden="true"><path d="${c.d}"/>${c.f.map((r) => `<rect class="f" x="${r[0]}" y="2.5" width="${r[1]}" height="5" rx="1"/>`).join('')}${c.p.map((x) => `<circle class="f" cx="${x}" cy="5" r="2.4"/>`).join('')}</svg>`;
  }

  const S2FIG = { icon, ladder, model, map, branch, shapes };
  if (typeof window !== 'undefined') window.S2FIG = S2FIG;
  if (typeof module !== 'undefined' && module.exports) module.exports = S2FIG;
})();

/* ADS Study Lab — 실습실 7: S-파라미터 → RLC 등가회로 변환 (LTspice 용)
 * 계산은 전부 rlcfit.js(RLCFIT)가 한다. 여기는 화면만 다룬다: 불러오기 → 점검 → 변환 → 결과 → Vdroop 비교 → 내보내기. */
(function () {
  'use strict';
  const R = window.RLCFIT, P = window.PLOT, F = window.S2FIG;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const TWO_PI = 2 * Math.PI;

  /* ---------- 숫자 읽기 · 쓰기 ---------- */
  const SUF = { f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12 };
  // '100', '1k', '2.5M', '1G', '3e6' → 숫자. 빈칸이나 읽지 못한 글은 NaN.
  function parseEng(s) {
    const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*([fpnuµmkKMGT])?/.exec(String(s == null ? '' : s));
    return m ? parseFloat(m[1]) * (m[2] ? SUF[m[2]] : 1) : NaN;
  }
  function engU(v, unit, d) {
    if (!isFinite(v)) return '–';
    if (v === 0) return '0 ' + unit;
    const a = Math.abs(v), U = [[1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']];
    for (const [m, s] of U) if (a >= m * 0.9995) return P.trim(v / m, d || 4) + ' ' + s + unit;
    return v.toExponential(2) + ' ' + unit;
  }
  const pct = (v, d) => (isFinite(v) ? (v * 100 < 1e-4 ? '< 0.0001' : P.trim(v * 100, d || 3)) : '–');
  const figFmt = (v, u) => engU(v, u, 3);   // 회로 그림 속 소자 값
  const wideCheck = (w) => { if (w) w.classList.toggle('wide', w.scrollWidth > w.clientWidth + 1); };   // 그림이 상자보다 넓으면 "옆으로 밀어 보세요" 안내를 켠다
  const logspace = (a, b, n) => Array.from({ length: n }, (_, i) => a * Math.pow(b / a, i / (n - 1)));

  /* ---------- 내장 예제: 정답을 아는 PDN 회로에서 S-파라미터를 만들어 쓴다 ---------- */
  const EX = {
    pi: {
      name: 'A · π형 2포트', file: 'example_A_pi.s2p', vrm: 0, load: 1, mode: 'rl',
      note: '포트 1 = 전원(VRM) 쪽의 벌크 캡, 포트 2 = 칩 쪽의 디커플링 캡, 그 사이는 플레인 · 비아의 인덕턴스 250 pH. 캡이 전부 포트에 바로 달려 있어 양수 R · L · C 만으로 정확히 맞는 구조입니다.',
      txt: '.subckt PDN_PI P1 P2 REF\nC1 P1 REF 940u Rser=2m Lser=1.25n\nC2 P1 REF 100u Rser=2m Lser=1.2n\nL1 P1 P2 250p Rser=0.6m\nC3 P2 REF 88u Rser=0.75m Lser=0.11n\nC4 P2 REF 10u Rser=1.2m Lser=30p\nC5 P2 REF 3n Rser=20m\n.ends\n',
      tags: { C1: '전원 쪽 벌크 캡', C2: '전원 쪽 벌크 캡', L1: '플레인 · 비아', C3: '칩 쪽 디커플링 캡', C4: '칩 쪽 디커플링 캡', C5: '칩 쪽 디커플링 캡' },
      see: '양쪽 포트에서 내려가는 캡 다리와 그 위를 잇는 가로 막대(인덕턴스)가 π 글자를 닮아 π형이라고 부릅니다. 캡이 전부 <b>포트에 바로</b> 달려 있습니다.',
    },
    ladder: {
      name: 'B · 사다리형 2포트', file: 'example_B_ladder.s2p', vrm: 0, load: 1, mode: 'rl',
      note: '캡이 포트가 아니라 포트 사이의 중간 지점들에 달린 구조(플레인 위에 캡이 흩어진 보드와 비슷). 포트끼리만 잇는 π형 가지에 양수 소자만 써서는 6 % 안팎에서 멈춥니다. 자동 모드가 부호 허용 묶음으로 넘어가는 예입니다.',
      txt: '.subckt PDN_LADDER P1 P2 REF\nC1 P1 REF 940u Rser=2.5m Lser=1.5n\nL1 P1 N1 120p Rser=0.4m\nC2 N1 REF 220u Rser=0.6m Lser=0.15n\nL2 N1 N2 60p Rser=0.25m\nC3 N2 REF 20u Rser=0.8m Lser=40p\nL3 N2 P2 25p Rser=0.15m\nC4 P2 REF 2.2n Rser=30m\nC5 P2 REF 4.7u Rser=2m Lser=60p\n.ends\n',
      tags: { C1: '벌크 캡', L1: '플레인', C2: '중간 지점 캡', L2: '플레인', C3: '중간 지점 캡', L3: '플레인', C4: '칩 쪽 캡', C5: '칩 쪽 캡' },
      see: '캡 두 개가 포트가 아닌 <b>안쪽 노드(마름모 N1 · N2)</b>에 달려 있습니다. 가로 막대(인덕턴스)와 세로 다리(캡)가 번갈아 이어져 사다리 꼴입니다. 안쪽 노드는 밖에서 직접 잴 수 없어서, 변환한 회로는 이 그림과 다른 꼴로 나옵니다 — 4단계의 회로도와 견줘 보세요.',
    },
    one: {
      name: 'C · 1포트 (칩에서 본 PDN)', file: 'example_C_1port.s1p', vrm: 0, load: 0, mode: 'none',
      note: '전원 공급기의 출력 임피던스까지 들어 있는 1포트 데이터(칩 자리에서 본 전체 PDN). 전원을 따로 달지 않고 전압의 변화분만 봅니다.',
      txt: '.subckt PDN_1P P1 REF\nC1 P1 REF 30n Rser=15m\nL1 P1 N1 35p Rser=0.5m\nC2 N1 REF 4.7u Rser=3m Lser=90p\nL2 N1 N2 80p Rser=0.4m\nC3 N2 REF 100u Rser=1.2m Lser=0.25n\nL3 N2 N3 0.6n Rser=0.5m\nC4 N3 REF 1000u Rser=6m Lser=2n\nL4 N3 REF 60n Rser=1.5m\n.ends\n',
      tags: { C1: '칩 쪽 캡', C2: '디커플링 캡', C3: '디커플링 캡', C4: '벌크 캡', L4: '전원 출력' },
      see: '포트가 칩 자리 하나뿐입니다. 캡들이 안쪽 노드(마름모)에 달린 사다리 꼴이고, 맨 끝의 L ─ R 이 전원 공급기의 출력 임피던스입니다.',
    },
  };
  function exampleText(key, digits) {
    const ex = EX[key], ck = R.parseNetlist(ex.txt);
    return R.writeTouchstone(logspace(100, 1e9, 241), ck.np, (w, yr, yi) => R.portY(ck, w, yr, yi), { digits, comment: 'ADS Study Lab example ' + key + ' (' + digits + ' significant digits)' });
  }

  /* ---------- 상태 ---------- */
  const S = { ts: null, ex: '', keep: [], net: null, q: null, fit: null, fitMs: 0, fitOpt: null, droop: null, dcfg: null, busy: false, stop: false, dirty: false, built: false, paste: false, netText: '' };
  const TYPE_KO = { R: '저항', C: '캐패시터', RL: 'R ─ L 직렬', RC: 'R ─ C 직렬', RLC: 'R ─ L ─ C 직렬', LCR: 'L ─ (C ∥ R)', CRL: 'C ─ (R ∥ L)' };
  const COLS = ['--s1', '--s2', '--s3', '--s4', '--s5'];

  /* ---------- 입력 칸 ---------- */
  const fldT = (id, label, val, unit, ph) => `<label class="fld"><span class="fl">${label}</span><span class="inp"><input type="text" id="${id}" value="${val}" inputmode="decimal" autocomplete="off"${ph ? ` placeholder="${ph}"` : ''}>${unit ? `<i>${unit}</i>` : ''}</span></label>`;
  const selF = (id, label, opts, val) => `<label class="fld"><span class="fl">${label}</span><span class="inp"><select id="${id}">${opts.map(([v, t]) => `<option value="${v}"${String(v) === String(val) ? ' selected' : ''}>${t}</option>`).join('')}</select></span></label>`;
  const gv = (id) => { const el = document.getElementById(id); return el ? (el.type === 'checkbox' ? el.checked : el.value) : ''; };
  const gn = (id) => parseEng(gv(id));
  const tiles = (el, rows) => { el.innerHTML = rows.filter(Boolean).map((r) => `<div class="metric${r[4] ? ' ' + r[4] : ''}"><span class="ml">${r[0]}</span><span class="mv">${r[1]}<i>${r[2] || ''}</i></span>${r[3] ? `<span class="mn">${r[3]}</span>` : ''}</div>`).join(''); };
  const warnList = (el, items) => { el.innerHTML = items.map((w) => `<li class="${w[0]}">${w[1]}</li>`).join(''); el.hidden = !items.length; };
  const status = (id, msg, cls) => { const el = $('#' + id), cn = 'status' + (cls ? ' ' + cls : ''); if (el) { if (el.textContent !== msg) el.textContent = msg; if (el.className !== cn) el.className = cn; } };   // 같은 글이면 건드리지 않는다(다시 그리지 않게)
  const portName = (i) => 'P' + (S.net ? S.net.ports[i] : i + 1);
  /* 오래 걸리는 계산은 엔진이 조금씩 끊어 주고(생성기), 여기서는 한 토막을 돌릴 때마다 브라우저에 차례를 넘긴다 — 그 사이에 화면이 그려지고 중지 단추가 눌린다.
   * setTimeout(0) 은 한 번에 4 ms 넘게 밀리고 탭이 가려지면 1초에 한 번으로 느려지므로, 그런 제한이 없는 메시지 채널로 다음 차례를 잡는다. */
  const soon = (() => {
    if (typeof MessageChannel === 'undefined') return (fn) => { setTimeout(fn, 0); };
    const ch = new MessageChannel(), q = [];
    ch.port1.onmessage = () => { const fn = q.shift(); if (fn) fn(); };
    return (fn) => { q.push(fn); ch.port2.postMessage(0); };
  })();
  const FIT_MAX_MS = 90000;
  let verSeq = 0;   // 넷리스트 검산의 차례 번호: 바뀌면 돌고 있던 검산은 버린다(verifyLater)

  /* ---------- 화면 뼈대 ---------- */
  function build() {
    const root = $('#view-s2rlc');
    root.innerHTML = `<header class="vhead"><p class="eyebrow">실습실 7 · ADS 대응 기능: Broadband SPICE Model Generator</p><h1>S-파라미터 → RLC 등가회로 변환</h1>
      <p class="lead">보드 · 패키지의 S-파라미터 파일(.s1p ~ .s8p)을 LTspice 에서 바로 쓸 수 있는 R · L · C 회로로 바꿉니다. 바꾼 회로가 원래 데이터와 얼마나 같은지 임피던스 곡선과 Vdroop 두 가지로 확인한 뒤 넷리스트로 내보냅니다.</p></header>
    <div class="rsteps">
      <section class="panel rstep" id="rs-data"><h2><b class="stepno">1</b>데이터 불러오기</h2>
        <div class="rrow"><label class="ghost filebtn">파일 선택<input type="file" class="sr" id="rd-file" accept=".s1p,.s2p,.s3p,.s4p,.s5p,.s6p,.s7p,.s8p,.y1p,.y2p,.z1p,.z2p,.snp,.ts,.txt,text/plain"></label>
          <button type="button" class="ghost" id="rd-pastebtn">붙여넣기</button>
          <span class="rsep">예제</span>${Object.keys(EX).map((k) => `<button type="button" class="exchip" data-ex="${k}"><b>${EX[k].name.charAt(0)}</b>${F.icon(k)}${esc(EX[k].name.slice(4))}</button>`).join('')}
          <label class="rinl">예제 자릿수 <select id="rd-digits"><option value="12">12자리 (깨끗함)</option><option value="8">8자리</option><option value="6" selected>6자리 (흔한 내보내기)</option></select></label></div>
        <div id="rd-paste" hidden><textarea class="snptext" id="rd-text" rows="6" spellcheck="false" aria-label="Touchstone 내용" placeholder="# Hz S RI R 50&#10;100  -0.9999 1.2e-5  …"></textarea>
          <div class="rrow"><label class="rinl">포트 수 <select id="rd-pn"><option value="0">자동</option>${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `<option value="${n}">${n}</option>`).join('')}</select></label><button type="button" class="ghost" id="rd-apply">붙여넣은 내용 적용</button></div></div>
        <p class="cap" id="rd-info">파일은 이 브라우저 안에서만 읽고 어디에도 올리지 않습니다. Touchstone 1.x · 2.0 의 S · Y · Z 파라미터(RI · MA · DB), 8포트까지 읽습니다.</p>
        <div class="card exfig" id="rd-exfig" hidden><h3 id="rd-exh"></h3><div class="sfigwrap" id="rd-exsvg"></div><p class="cap" id="rd-excap"></p></div>
        <div id="rd-ports" hidden></div>
        <p class="status err" id="rd-err" role="status"></p>
      </section>

      <section class="panel rstep" id="rs-qa"><h2><b class="stepno">2</b>데이터 점검</h2>
        <p class="cap">변환이 잘 안 맞는 원인의 절반은 모델이 아니라 데이터 쪽에 있습니다. 대역 · 점 간격 · 자릿수 · 수동성을 먼저 봅니다.</p>
        <div class="metrics ddsnum" id="rq-tiles"></div>
        <ul class="rwarn" id="rq-warn" hidden></ul>
      </section>

      <section class="panel rstep" id="rs-fit"><h2><b class="stepno">3</b>맞춤 설정 · 실행</h2>
        <form id="f-s2rlc" autocomplete="off"><div class="rform">
          ${selF('rf-mode', '소자 종류', [['auto', '자동 (양수 R · L · C 우선)'], ['pos', '양수 R · L · C 만'], ['signed', '부호 허용 (G 소스 포함)']], 'auto')}
          ${fldT('rf-tol', '목표 오차', '1', '%')}
          ${fldT('rf-fmin', '맞춤 대역 하한', '', 'Hz', '전체')}
          ${fldT('rf-fmax', '맞춤 대역 상한', '', 'Hz', '전체')}
          <span id="rf-rdcwrap">${fldT('rf-rdc', '직류 저항 지정', '', 'mΩ', '자동')}</span>
        </div>
        <p class="cap" id="rf-hint"></p>
        <div class="runrow rrun"><button type="submit" class="run" id="rf-run">변환 실행 <kbd>F7</kbd></button><button type="button" class="ghost" id="rf-stop" hidden>지금까지 중 가장 좋은 모델로 끝내기</button><span class="status" id="rf-st" role="status"></span></div></form>
        <pre class="rlog" id="rf-log" hidden aria-label="진행 기록"></pre>
      </section>

      <section class="panel rstep" id="rs-res"><h2><b class="stepno">4</b>결과 — 데이터와 얼마나 같은가</h2>
        <div class="metrics ddsnum" id="rr-tiles"></div>
        <ul class="rwarn" id="rr-warn" hidden></ul>
        <div class="rtwo">
          <div class="card"><h3>임피던스 |Z| — 굵고 옅은 선이 데이터, 가는 선이 모델</h3>
            <div class="rrow"><label class="rinl">보기 <select id="rr-ent"></select></label></div>
            <canvas class="plot tall" id="rr-z" role="img" aria-label="데이터와 모델의 임피던스 크기 곡선"></canvas>
            <p class="cap">세로 점선 사이가 맞춤 대역입니다. 그 바깥은 데이터가 아니라 모델이 이어 그린 부분입니다.</p></div>
          <div class="card"><h3>주파수별 오차</h3>
            <canvas class="plot tall" id="rr-e" role="img" aria-label="주파수별 맞춤 오차"></canvas>
            <p class="cap">각 주파수에서 Y · Z 모든 성분 가운데 가장 큰 상대 오차입니다. 데이터의 자릿수 한계(반올림 오차)보다 작은 차이는 오차로 세지 않습니다.</p></div>
        </div>
        <div class="card"><h3>변환한 등가회로 — 회로도</h3>
          <div class="rrow" id="rr-schctl" hidden><label class="rinl" id="rr-schbrw">그릴 가지 <select id="rr-schbr"></select></label><label class="rinl schk" id="rr-schallw"><input type="checkbox" id="rr-schall">묶음 더 많이 그리기</label></div>
          <div class="sfigwrap" id="rr-sch"></div>
          <p class="cap" id="rr-schcap">변환을 실행하면 회로도가 여기에 나옵니다.</p></div>
        <div class="card"><h3>소자 목록</h3><p class="cap" id="rr-sum"></p><div class="tablewrap"><table class="data" id="rr-tab"></table></div></div>
      </section>

      <section class="panel rstep" id="rs-droop"><h2><b class="stepno">5</b>Vdroop 비교 — 시간 영역에서도 같은가</h2>
        <p class="cap">같은 부하 전류 계단을 “변환한 모델”과 “원래 데이터”에 각각 걸어 봅니다. 모델 쪽은 SPICE 와 같은 방식(사다리꼴 적분)으로 직접 풀므로 LTspice 에서 나와야 할 값입니다. 데이터 쪽은 모델과의 임피던스 차이가 만드는 전압을 주파수 영역에서 더해 구하며, 맞춤 대역이 아니라 데이터 전체 대역을 씁니다. 쓰지 않는 포트는 열어 둔 것으로 봅니다. 전류가 꺾이는 순간(램프의 시작과 끝) 바로 뒤, 1 ÷ (데이터의 최고 주파수) 쯤의 짧은 시간은 데이터에 없는 대역이 정하므로 그 구간의 차이는 어느 쪽이 맞는지 이 데이터로는 알 수 없습니다.</p>
        <form id="f-s2rlc-d" autocomplete="off"><div class="rform">
          ${fldT('rv-v0', '전원 전압', '1.0', 'V')}
          ${selF('rv-mode', '전원 쪽', [['rl', 'R + L 인 전원(VRM)'], ['ideal', '이상 전원'], ['none', '달지 않음 (데이터에 포함)']], 'rl')}
          ${fldT('rv-r', '전원 출력 저항', '1.5', 'mΩ')}
          ${fldT('rv-l', '전원 출력 인덕턴스', '30', 'nH')}
          ${selF('rv-vp', '전원을 다는 포트', [], '')}
          ${selF('rv-lp', '부하(칩) 포트', [], '')}
          ${fldT('rv-i0', '처음 전류', '1', 'A')}
          ${fldT('rv-di', '전류 계단 ΔI', '10', 'A')}
          ${fldT('rv-tr', '상승 시간 tr', '100', 'ns')}
          ${fldT('rv-t', '관찰 시간', '100', 'µs')}
        </div>
        <div class="runrow rrun"><button type="submit" class="ghost" id="rv-run">Vdroop 다시 계산</button><span class="status" id="rv-st" role="status"></span></div></form>
        <div class="metrics ddsnum" id="rv-tiles"></div>
        <ul class="rwarn" id="rv-warn" hidden></ul>
        <div class="rtwo">
          <div class="card"><h3>부하 포트 전압 — 전체</h3><canvas class="plot" id="rv-p" role="img" aria-label="부하 포트 전압, 관찰 시간 전체"></canvas></div>
          <div class="card"><h3>계단 직후 확대</h3><canvas class="plot" id="rv-z" role="img" aria-label="부하 포트 전압, 전류 계단 직후"></canvas></div>
        </div>
      </section>

      <section class="panel rstep" id="rs-exp"><h2><b class="stepno">6</b>LTspice 로 내보내기</h2>
        <div class="rform">
          ${selF('rx-flavor', '넷리스트 형식', [['lt', 'LTspice (Rser · Lser 로 줄여 쓰기)'], ['ltx', 'LTspice (소자를 풀어 쓰기)'], ['generic', '일반 SPICE']], 'lt')}
          ${fldT('rx-name', '서브서킷 이름', 'PDN_RLC', '')}
          <label class="fld chk"><input type="checkbox" id="rx-tb"><span>5단계의 Vdroop 시험 회로로 감싸기 (.tran 포함)</span></label>
        </div>
        <textarea class="rnet" id="rx-text" rows="14" readonly wrap="off" spellcheck="false" aria-label="넷리스트"></textarea>
        <div class="rrow"><button type="button" class="run" id="rx-copy">복사</button><button type="button" class="ghost" id="rx-save">파일로 저장</button><span class="status" id="rx-st" role="status"></span></div>
        <p class="cap" id="rx-ver"></p>
        <ol class="recipe">
          <li><b>가장 빠른 확인</b> — “시험 회로로 감싸기”를 켜고 <code>.cir</code> 로 저장합니다. LTspice 의 파일 열기 창에서 파일 형식을 <code>*.cir</code> 로 바꿔 열면 글 편집 창에 뜨고, <b>Simulate ▸ Run</b> 으로 돌린 뒤 <code>V(load)</code> 를 봅니다. 최저 전압이 5단계의 “모델” 값과 같아야 합니다.</li>
          <li><b>내 회로도에 넣기</b> — 감싸기를 끄고 <code>PDN_RLC.lib</code> 로 저장한 뒤 회로도에 SPICE 지시문 <code>.include PDN_RLC.lib</code> 를 넣습니다. 확장자까지 쓴 전체 파일 이름이어야 합니다. 탐색기가 확장자를 숨겨 실제 이름이 <code>PDN_RLC.lib.txt</code> 이면 찾지 못합니다.</li>
          <li><b>부르는 소자</b> — 핀 수가 맞는 심볼을 놓고 <kbd>Ctrl</kbd> + 오른쪽 클릭으로 Prefix 를 <code>X</code>, Value 를 서브서킷 이름으로 바꿉니다. 심볼의 핀 순서가 <code>.subckt</code> 줄의 순서(P1 P2 … REF)와 같아야 하고, REF 는 보드의 기준(접지)에 잇습니다. 전용 심볼을 자동으로 만드는 방법은 LTspice 도움말의 Schematic Capture ▸ Creating New Symbols 에 있습니다.</li>
          <li>시험 회로의 <code>.tran</code> 에는 최대 시간 간격(dTmax)이 들어 있습니다. 5단계의 시간 해석에서 최저 전압이 0.2 % 안으로 들어온 간격으로, 보통 상승 시간의 1/50 이고 간격에 민감한 모델이면 더 작습니다. 관찰 시간이 상승 시간에 견줘 아주 길면(걸음 수 200만 초과) 관찰 시간의 1/200만으로 막아 두고 그 사실을 주석에 적습니다 — 그때는 관찰 시간을 줄여서 첫 드룹을 따로 확인하세요. 값이 5단계와 다르면 넷리스트보다 해석 설정(간격 · 허용 오차) 쪽을 먼저 의심하고, 그래도 다르면 넷리스트 형식을 “소자를 풀어 쓰기”로 바꿔 견줘 보세요.</li>
        </ol>
        <p class="cap"><b>확인한 것과 못 한 것.</b> 문법(인덕터의 기본 직렬 저항 1 mΩ 과 기본 감쇠, 캐패시터의 <code>Rser</code> · <code>Lser</code>, <code>PULSE</code>, <code>.tran</code>, <code>.subckt</code>, <code>.include</code>, Prefix 를 X 로 바꾸는 법)은 LTspice 도움말의 온라인 사본에서, <code>.cir</code> 를 열어 돌리는 순서는 eCircuit Center 의 안내에서 읽은 것입니다(<a href="#refs">참고 자료</a>). 이 넷리스트는 LTspice 가 인덕터에 몰래 넣는 값이 끼어들지 않도록 인덕터마다 <code>Rser</code> 를 직접 적고 <code>Rpar=1e12</code> 를 답니다. 이 PC 에는 LTspice 가 없어 <b>넷리스트를 LTspice 에서 직접 돌려 보지는 못했습니다.</b> 대신 내보낸 넷리스트를 이 도구가 다시 읽어 포트 어드미턴스를 계산하고 모델 식과 비교합니다(위의 검산 숫자). 음(−)의 값 R · L · C 는 쓰지 않습니다.</p>
      </section>
    </div>

    <div class="labfoot">
      <section class="panel"><h2>손으로 바꾸면 왜 잘 안 맞나</h2><ol class="plain">
        <li><b>구조를 먼저 정해 놓고 값만 찾기 때문입니다.</b> 캡 하나를 R ─ L ─ C 직렬 하나로 놓고 골짜기의 주파수와 깊이를 읽어 넣으면 골짜기는 맞습니다. 그러나 골짜기 사이의 봉우리(반공진)는 이웃한 가지의 L 과 C 가 함께 정하고, 높이가 대략 L ÷ (C · R) 꼴이라 R 을 20 % 틀리면 봉우리도 20 % 틀립니다.</li>
        <li><b>포트에만 소자를 다는 π형으로는 표현하지 못하는 PDN 이 있습니다.</b> 캡이 포트 사이의 중간 지점에 달려 있으면 회로 안쪽에 노드가 필요합니다. 예제 B 를 “양수 R · L · C 만”으로 돌려 보면 6 % 안팎에서 더 내려가지 않습니다.</li>
        <li><b>자릿수 한계.</b> 50 Ω 기준 S-파라미터를 유효숫자 6자리로 내보내면 단락에 가까운 곳(S ≈ −1)에서 임피던스 분해능이 50 Ω × 0.5×10⁻⁶ ÷ 2 = 12.5 µΩ 입니다. 1 mΩ 짜리 PDN 이면 그것만으로 1 % 남짓입니다.</li>
        <li><b>직류 저항을 따로 챙기지 않습니다.</b> 최종 정착 전압은 직류 저항 × ΔI 인데(2.6 mΩ × 10 A = 26 mV), 데이터의 최저 주파수 아래는 정보가 없고 반올림만으로도 직류 저항이 0.5 % 쯤 흔들립니다. 그래서 3단계에 직류 저항을 직접 넣는 칸을 두었습니다.</li>
        <li><b>수동성.</b> 맞춘 회로가 어느 주파수에서 음(−)의 저항처럼 보이면 과도 해석에서 울림이 커지거나 발산합니다. 이 도구는 모든 주파수에서 Re Y 의 고유값이 0 이상인지 확인하고, 아니면 고칩니다.</li></ol></section>
      <section class="panel"><h2>이 도구가 하는 일</h2>
        <div class="sfigwrap pair">${F.shapes()}</div>
        <p class="cap">π형이 이 도구가 만드는 꼴이고, 사다리형이 실제 보드에 가까운 꼴입니다. 포트에서 잰 숫자만으로는 안쪽 노드를 알 수 없어서, 이 도구는 포트에서 볼 때 같은 동작을 하는 π형 회로를 찾습니다.</p><ol class="plain">
        <li>S → Y 로 바꾸고, 포트와 기준 사이 · 포트와 포트 사이의 가지(π형)로 나눕니다.</li>
        <li>모든 가지가 같은 극점을 쓰도록 벡터 피팅으로 극점을 찾습니다. 극점 수는 오차를 보면서 자동으로 올립니다. 점 간격보다 뾰족한 공진은 만들지 않습니다.</li>
        <li>극점 하나하나를 R · L · C 묶음(직렬 R ─ L ─ C 등 7가지 꼴)으로 바꿉니다. 먼저 양수 값만 허용해서 풀고, 그것으로 목표에 못 미칠 때만 부호를 허용합니다.</li>
        <li>포트에서 본 Y 와 Z 를 함께 보면서 소자 값을 다듬고, 빼도 오차가 늘지 않는 묶음은 뺍니다.</li>
        <li>수동성을 확인 · 보정하고, 쓴 넷리스트를 다시 읽어 검산합니다. 음(−)의 묶음은 음수 값 소자가 아니라 양수 R · C 와 전압 제어 전류원(G)으로 씁니다.</li></ol>
        <p class="cap"><b>한계.</b> 맞춤 대역 밖은 데이터가 아니라 모델의 가정입니다(아래쪽은 최저 주파수의 저항이 직류까지 이어진다고 봅니다). 상호(대칭) 회로만 다루며 8포트까지 읽습니다. 사다리형 구조를 그대로 찾아 주지는 않습니다. 대역 안에 플레인 공진(수백 MHz)이 있는데 데이터가 6자리이면 오차가 5 ~ 10 % 남는 경우가 있습니다 — 그때는 대역 상한을 낮추거나 자릿수를 늘려 다시 내보내세요.</p></section>
      <section class="panel wide"><h2>ADS에서는</h2><ol class="recipe">
        <li>ADS 안에서만 Vdroop 을 본다면 변환이 꼭 필요하지는 않습니다. <b>SnP</b> 소자(Data Items 팔레트)를 Transient 해석에 그대로 넣으면 ADS 가 내부에서 시간 영역 모델로 바꿔 풉니다. 이 방법은 <a href="#flow">실무 흐름</a>의 PI 쪽 절차에 있습니다.</li>
        <li>S-파라미터를 SPICE 등가회로 파일로 내보내는 기능은 <b>Broadband SPICE Model Generator</b> 입니다. Keysight 사이트에 이 이름의 기술 문서가 있는 것까지는 검색으로 확인했지만, 본문은 사이트의 접속 확인에 막혀 읽지 못했고 ADS 안의 메뉴 위치 · 옵션 이름도 확인하지 못했습니다. ADS 의 Help 에서 이름으로 찾으세요.</li>
        <li>어느 쪽을 쓰든 확인 순서는 이 화면과 같습니다: ① 데이터의 수동성 · 대역 · 점 간격 → ② 주파수 영역에서 데이터와 모델을 겹쳐 보기 → ③ 같은 부하 전류로 시간 영역 비교.</li></ol></section>
    </div>`;
    wire();
    loadForm();
    S.built = true;
  }

  /* ---------- 저장 · 복원 (입력 칸) ---------- */
  const FORM_IDS = ['rd-digits', 'rf-mode', 'rf-tol', 'rv-v0', 'rv-r', 'rv-l', 'rv-i0', 'rv-di', 'rv-tr', 'rv-t', 'rx-flavor', 'rx-name', 'rx-tb'];
  function saveForm() { const o = {}; FORM_IDS.forEach((id) => { o[id] = gv(id); }); window.STORE.set('form.s2rlc', o); }
  function loadForm() {
    const o = window.STORE.get('form.s2rlc', null); if (!o) return;
    FORM_IDS.forEach((id) => { const el = document.getElementById(id); if (!el || o[id] == null) return; if (el.type === 'checkbox') el.checked = !!o[id]; else el.value = o[id]; });
  }

  /* ---------- 1. 데이터 ---------- */
  function loadText(text, name, exKey) {
    const err = $('#rd-err'); err.textContent = '';
    let ts;
    try { ts = R.parseTouchstone(text, name); } catch (e) { err.textContent = '읽지 못했습니다: ' + e.message + (name === 'pasted' && /포트 수/.test(e.message) ? ' 붙여넣은 글이면 위의 “포트 수”를 직접 고르고 다시 적용하세요.' : ''); return false; }
    S.ts = ts; S.ex = exKey || ''; S.keep = Array.from({ length: ts.n }, () => true); S.fit = null; S.droop = null; S.dirty = false;
    $$('#rs-data .exchip').forEach((b) => b.classList.toggle('on', b.dataset.ex === S.ex));
    $('#rf-fmin').value = ''; $('#rf-fmax').value = ''; $('#rf-rdc').value = '';
    if (!rebuildNet()) return false;
    const ex = EX[S.ex];
    if (ex) { $('#rv-mode').value = ex.mode; $('#rv-vp').value = String(ex.vrm); $('#rv-lp').value = String(ex.load); }
    else { $('#rv-vp').value = '0'; $('#rv-lp').value = String(S.net.n - 1); }
    syncDroopForm(); clearResults();
    return true;
  }
  function rebuildNet() {
    const ts = S.ts, keep = []; S.keep.forEach((k, i) => { if (k) keep.push(i); });
    const err = $('#rd-err'); err.textContent = '';
    if (!keep.length) { err.textContent = '포트를 하나 이상 남겨야 합니다.'; return false; }
    try {
      const zy = $('#rd-zy'); S.net = R.toNet(ts, { keep, drop: gv('rd-drop') || 'open', zyNorm: zy ? zy.value === '1' : undefined });
      S.q = R.qa(ts, S.net);
    } catch (e) { err.textContent = '포트 행렬로 바꾸지 못했습니다: ' + e.message; return false; }
    renderData(); renderQa(); fillPortSelects(); updateHint();
    return true;
  }
  function renderData() {
    const ts = S.ts, f = ts.f, ex = EX[S.ex];
    $('#rd-info').innerHTML = `<b>${esc(ts.name || '붙여넣은 데이터')}</b> · ${ts.n}포트 · ${f.length}점 · ${engU(f[0], 'Hz')} ~ ${engU(f[f.length - 1], 'Hz')} · ${ts.type}-파라미터 (${esc(ts.fmt)}) · 기준 ${P.trim(ts.z0[0], 4)} Ω · Touchstone ${ts.version >= 2 ? '2.0' : '1.x'}` + (ex ? `<br>${ex.note}` : '');
    const fig = $('#rd-exfig');
    if (ex) {
      $('#rd-exh').textContent = `예제 ${ex.name} — 이 예제의 실제 회로`;
      $('#rd-exsvg').innerHTML = F.ladder(ex.txt, { num: parseEng, fmt: figFmt, tags: ex.tags, label: '예제 ' + ex.name + ' 의 회로' });
      $('#rd-excap').innerHTML = `${ex.see} 동그라미는 포트, REF 는 기준(접지)입니다. 이 회로로 S-파라미터를 만들었고, 아래 단계는 그 숫자만 보고 회로를 되찾습니다.`;
    } else $('#rd-exsvg').innerHTML = '';
    fig.hidden = !ex; wideCheck($('#rd-exsvg'));
    const box = $('#rd-ports'), prevDrop = gv('rd-drop') || 'open', prevZy = $('#rd-zy') ? $('#rd-zy').value : (ts.zyNorm ? '1' : '0');
    let h = '';
    if (ts.n > 1) {
      h += `<div class="rrow"><span class="rsep">쓸 포트</span>${S.keep.map((k, i) => `<label class="pchk"><input type="checkbox" data-port="${i}"${k ? ' checked' : ''}>P${i + 1}</label>`).join('')}
        <label class="rinl">뺀 포트는 <select id="rd-drop"><option value="open"${prevDrop === 'open' ? ' selected' : ''}>열어 둔 것으로 (개방)</option><option value="short"${prevDrop === 'short' ? ' selected' : ''}>기준에 묶은 것으로 (단락)</option></select></label></div>
        <p class="cap">전원 포트와 부하 포트처럼 실제로 무언가를 달 포트만 남기면 회로가 작아집니다. 뺀 포트에 아무것도 달지 않을 거면 “개방”, 그 자리를 기준에 묶을 거면 “단락”입니다.</p>`;
    }
    if (ts.type !== 'S' && ts.version < 2) {
      h += `<div class="rrow"><label class="rinl">${ts.type} 값의 단위 <select id="rd-zy"><option value="1"${prevZy === '1' ? ' selected' : ''}>기준 임피던스로 정규화된 값 (Touchstone 1.x 규칙)</option><option value="0"${prevZy === '0' ? ' selected' : ''}>실제 값 (Ω · S)</option></select></label></div>
        <p class="cap">Touchstone 1.x 의 Y · Z 파일은 기준 임피던스로 나눈 값을 적는 것이 규칙이지만, 실제 값을 그대로 적는 도구도 있습니다. 2단계의 “최소 |Z|”가 터무니없으면 바꿔 보세요. (규칙은 기억에 따른 것입니다.)</p>`;
    }
    box.innerHTML = h; box.hidden = !h;
  }
  function fillPortSelects() {
    const n = S.net.n, opts = Array.from({ length: n }, (_, i) => `<option value="${i}">${portName(i)}</option>`).join('');
    ['rv-vp', 'rv-lp'].forEach((id, k) => { const el = $('#' + id), old = el.value; el.innerHTML = opts; el.value = old !== '' && +old < n ? old : String(k ? n - 1 : 0); });
    $('#rf-rdcwrap').hidden = n > 2;
    const lab = $('#rf-rdcwrap .fl'); if (lab) lab.textContent = n === 2 ? `${portName(0)} ↔ ${portName(1)} 직류 저항 지정` : '직류 저항 지정';
    const ent = $('#rr-ent'), list = [];
    if (n > 1) list.push(['all', n > 2 ? '대각 성분 전부 (Zii)' : '전부']);
    for (let a = 0; a < n; a++) for (let b = 0; b <= a; b++) list.push([a + ',' + b, 'Z' + S.net.ports[a] + S.net.ports[b]]);
    ent.innerHTML = list.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  }

  /* ---------- 2. 점검 ---------- */
  function renderQa() {
    const q = S.q, net = S.net, ts = S.ts, f = ts.f, W = [];
    const lin = f.length > 3 && Math.abs((f[f.length - 1] - f[f.length - 2]) - (f[2] - f[1])) < 1e-6 * f[f.length - 1];
    const svTol = Math.max(1e-6, 4 * q.digitsAbs), passOk = q.svMax <= 1 + svTol, asymTol = Math.max(1e-4, 20 * q.digitsAbs), recOk = q.asymMax <= asymTol;
    const res = q.zMin > 0 ? q.epsZ / q.zMin : 0;
    tiles($('#rq-tiles'), [
      ['포트', String(net.n), '개', net.n < ts.n ? `파일의 ${ts.n}개 가운데 ${net.ports.map((p) => 'P' + p).join(' · ')}` : '', 'big'],
      ['대역', engU(q.fLo, 'Hz', 3) + ' ~ ' + engU(q.fHi, 'Hz', 3), '', q.hasDc ? '0 Hz(직류) 점 있음' : '직류 점 없음', 'txt'],
      ['주파수 점', String(q.pts), '점', lin ? '선형 간격 ' + engU(f[2] - f[1], 'Hz', 3) : '디케이드마다 ' + P.trim(q.ppd, 3) + '점', q.pts < 30 ? 'bad' : ''],
      ['최소 |Z|', engU(q.zMin, 'Ω', 3), '', engU(q.zMinF, 'Hz', 3) + ' 에서'],
      ['자릿수로 본 Z 분해능', engU(q.epsZ, 'Ω', 3), '', '최소 |Z| 의 ' + pct(res, 2) + ' %', res > 0.02 ? 'bad' : res < 0.002 ? 'good' : ''],
      ['수동성 (S 의 최대 특이값)', q.svMax.toFixed(6), '', passOk ? '1 이하 — 통과' : engU(q.svF, 'Hz', 3) + ' 에서 1 초과', passOk ? 'good' : 'bad'],
      net.n > 1 ? ['상호성 (Sij − Sji)', q.asymMax < 1e-12 ? '0' : q.asymMax.toExponential(1), '', recOk ? '대칭 — 통과' : engU(q.asymF, 'Hz', 3) + ' 에서 가장 큼', recOk ? 'good' : 'bad'] : null,
      ['이웃 점 사이 위상 변화', P.trim(q.phJump, 3), '°', engU(q.phJumpF, 'Hz', 3) + ' 근처에서 가장 큼', q.phJump > 90 ? 'bad' : ''],
    ]);
    if (q.pts < 30) W.push(['', `<b>점이 적습니다(${q.pts}점).</b> 공진 하나를 잡는 데 극점 2개, 값 3개가 듭니다. 디케이드마다 20점 이상, 공진 근처는 더 촘촘하게 다시 내보내는 편이 좋습니다.`]);
    if (q.phJump > 90) W.push(['', `<b>${engU(q.phJumpF, 'Hz', 3)} 근처의 공진이 점 간격보다 뾰족합니다.</b> 이웃한 두 점 사이에 위상이 ${P.trim(q.phJump, 3)}° 바뀝니다. 그 공진의 실제 높이(깊이)는 데이터에 들어 있지 않아 어떤 변환으로도 되살릴 수 없습니다. 이 도구는 점 간격보다 뾰족한 공진을 만들지 않으므로 그 근처에서 오차가 남습니다. 그 대역의 점을 늘려 다시 추출하세요.`]);
    if (res > 0.02) W.push(['', `<b>자릿수 한계가 가깝습니다.</b> 임피던스 분해능 ${engU(q.epsZ, 'Ω', 3)} 이 최소 임피던스 ${engU(q.zMin, 'Ω', 3)} 의 ${pct(res, 2)} % 입니다. 이보다 잘 맞출 수는 없습니다. 유효숫자를 늘리거나, 낮은 임피던스에서는 Z-파라미터(또는 기준 임피던스 0.1 Ω 의 S-파라미터)로 내보내면 좋아집니다.`]);
    if (!passOk) W.push(['', `<b>데이터가 수동적이지 않습니다.</b> ${engU(q.svF, 'Hz', 3)} 에서 S 의 최대 특이값이 ${q.svMax.toFixed(5)} 입니다(1 을 넘으면 에너지를 만들어 내는 회로). 측정 잡음이나 추출 오차일 가능성이 큽니다. 변환한 모델은 수동성을 지키게 만들기 때문에 그 대역에서는 데이터와 어긋납니다.`]);
    if (net.n > 1 && !recOk) W.push(['', `<b>S12 와 S21 이 다릅니다</b>(최대 차이 ${q.asymMax.toExponential(1)}). R · L · C 회로는 항상 대칭이므로 두 값의 평균으로 맞춥니다.`]);
    if (net.singular) W.push(['info', `어드미턴스로 바꿀 수 없는 점 ${net.singular}개는 건너뜁니다.`]);
    if (!W.length) W.push(['ok', '<b>눈에 띄는 문제가 없습니다.</b> 대역 · 점 간격 · 자릿수 · 수동성 모두 변환에 충분합니다.']);
    W.push(['info', `최저 주파수 ${engU(q.fLo, 'Hz', 3)} 아래는 데이터가 없습니다. Vdroop 을 1 ÷ (2π × 최저 주파수) = ${engU(1 / (TWO_PI * q.fLo), 's', 3)} 보다 오래 보면, 그 뒤 구간은 “최저 주파수에서의 저항이 직류까지 그대로 이어진다”는 가정으로 계산됩니다.`]);
    warnList($('#rq-warn'), W);
  }

  /* ---------- 3. 맞춤 ---------- */
  function updateHint() {
    const tr = gn('rv-tr') * 1e-9, el = $('#rf-hint'); if (!el) return;
    el.innerHTML = (tr > 0 ? `상승 시간 ${engU(tr, 's', 3)} 인 전류 계단의 스펙트럼은 0.35 ÷ tr = <b>${engU(0.35 / tr, 'Hz', 3)}</b> 부근부터 빠르게 줄어듭니다. 높은 주파수의 공진 때문에 맞춤이 어려우면 대역 상한을 그 10배인 ${engU(3.5 / tr, 'Hz', 3)} 쯤으로 낮춰 볼 수 있습니다. 다만 낮춘 대역의 위쪽은 모델이 이어 그린 값이 되므로, 낮춘 뒤에는 5단계에서 두 곡선이 계속 겹치는지 확인하세요(데이터 기준 곡선은 데이터 전체 대역을 씁니다). ` : '') +
      '대역 칸은 <code>100k</code> · <code>35M</code> · <code>1G</code> 처럼 써도 됩니다. 비워 두면 데이터 전체를 씁니다.';
  }
  function fitOptions() {
    const tolP = gn('rf-tol'), fmin = gn('rf-fmin'), fmax = gn('rf-fmax'), rdc = gn('rf-rdc');
    if (!(tolP > 0)) throw new Error('목표 오차는 0보다 커야 합니다.');
    if (isFinite(fmin) && isFinite(fmax) && fmax <= fmin) throw new Error('대역 상한이 하한보다 커야 합니다.');
    return { mode: gv('rf-mode'), tol: Math.min(0.5, Math.max(1e-5, tolP / 100)), fmin: isFinite(fmin) && fmin > 0 ? fmin : 0, fmax: isFinite(fmax) && fmax > 0 ? fmax : Infinity, rdc: S.net.n <= 2 && rdc > 0 ? rdc * 1e-3 : 0 };
  }
  function setBusy(on) {
    S.busy = on; $('#rf-run').disabled = on; $('#rf-stop').hidden = !on; $('#rv-run').disabled = on;
    $$('#rs-data button, #rs-data input, #rs-data select').forEach((el) => { el.disabled = on; });
  }
  function runFit() {
    if (S.busy) return;
    if (!S.net) { status('rf-st', '먼저 1단계에서 데이터를 불러오세요.', 'err'); return; }
    let opt; try { opt = fitOptions(); } catch (e) { status('rf-st', '오류: ' + e.message, 'err'); return; }
    const log = $('#rf-log'); log.textContent = ''; log.hidden = false;
    const t0 = performance.now(); S.stop = false; setBusy(true); status('rf-st', '극점을 찾는 중…', 'busy');
    opt.log = (m) => { log.textContent += (log.textContent ? '\n' : '') + m; log.scrollTop = log.scrollHeight; };
    opt.stop = () => S.stop; opt.maxMs = FIT_MAX_MS;
    const gen = R.fitGen(S.net, opt);
    const fail = (e) => { setBusy(false); status('rf-st', '오류: ' + e.message, 'err'); if (window.console) console.error(e); };
    const HEAD = { poles: '극점을 찾는 중… ', model: '모델을 만드는 중… ', slim: '모델을 정리하는 중… ' };
    let shown = 0;
    const tick = () => {
      let r; try { r = gen.next(); } catch (e) { fail(e); return; }
      if (!r.done) {
        // 엔진이 내놓는 값: 한 단계가 끝났다는 알림({ stage, msg }) 또는 계산 도중이라는 신호({ stage: 'work', phase, what, step })
        const v = r.value || {}, work = v.stage === 'work', now = performance.now();
        if (!S.stop && (!work || now - shown >= 150)) {   // 진행 글은 1초에 예닐곱 번만 바꾼다 — 매번 바꾸면 그리는 데 드는 시간이 계산을 잡아먹는다
          const sec = (now - t0) / 1000, what = work ? [v.what, v.step].filter(Boolean).join(' · ') : '';
          shown = now;
          status('rf-st', (HEAD[work ? v.phase : v.stage] || HEAD.model) + sec.toFixed(1) + ' s' + (what ? ' · ' + what : '') + (sec > 30 ? ` · 최대 ${FIT_MAX_MS / 1000} s` : ''), 'busy');
        }
        soon(tick); return;
      }
      S.fit = r.value; S.fit.byUser = !!S.stop; S.fitOpt = opt; S.fitMs = performance.now() - t0; S.dirty = false; setBusy(false);
      status('rf-st', `완료 · ${S.fitMs < 1000 ? Math.round(S.fitMs) + ' ms' : (S.fitMs / 1000).toFixed(1) + ' s'}`);
      saveForm();
      try { renderFit(); } catch (e) { fail(e); return; }
      runDroop(); renderExport();
    };
    setTimeout(tick, 30);
  }
  function markDirty() {
    if (!S.fit || S.dirty) return;
    S.dirty = true; status('rf-st', '설정이 바뀌었습니다 · 변환 실행(F7)을 다시 누르면 아래 결과가 새 값으로 바뀝니다.', 'busy');
  }
  function clearResults() {
    ['rr-tiles', 'rv-tiles', 'rr-tab'].forEach((id) => { $('#' + id).innerHTML = ''; });
    ['rr-warn', 'rv-warn'].forEach((id) => { $('#' + id).hidden = true; });
    $('#rr-sum').textContent = '변환을 실행하면 결과가 여기에 나옵니다.'; $('#rr-sch').innerHTML = ''; $('#rr-schcap').textContent = '변환을 실행하면 회로도가 여기에 나옵니다.'; $('#rr-schctl').hidden = true; $('#rx-text').value = ''; $('#rx-ver').textContent = ''; S.netText = ''; verSeq++;
    ['rr-z', 'rr-e', 'rv-p', 'rv-z'].forEach((id) => { const cv = $('#' + id); cv._cfg = null; const c = cv.getContext('2d'); c.clearRect(0, 0, cv.width, cv.height); });
    $('#rf-log').hidden = true; status('rf-st', ''); status('rv-st', ''); status('rx-st', '');
  }

  /* ---------- 4. 결과 ---------- */
  function renderFit() {
    const ft = S.fit, net = S.net, st = ft.stat, tol = S.fitOpt.tol, W = [];
    const kind = ft.used === 'pos' ? '양수 R · L · C' : '부호 허용 묶음';
    const alt = (a, name) => (a ? `${name} ${pct(a.rms)} %` : '');
    tiles($('#rr-tiles'), [
      ['오차 (전체 평균, rms)', pct(ft.err.rms), '%', `목표 ${pct(tol)} % ${ft.err.rms <= tol ? '이내' : '초과'}`, 'big ' + (ft.err.rms <= tol ? 'good' : 'bad')],
      ['가장 큰 오차', pct(ft.err.max), '%', ft.err.max > 0 ? `${engU(ft.err.fMax, 'Hz', 3)} 의 ${ft.err.what}` : '', ft.err.max <= 8 * tol ? '' : 'bad'],
      ['쓴 소자', kind, '', ft.used === 'pos' ? '음(−)의 묶음 없음' : `음(−)의 묶음 ${st.neg}개 → G 소스로 구현`, 'txt' + (ft.used === 'pos' ? ' good' : '')],
      ['소자 수', `R ${st.R} · L ${st.L} · C ${st.C}`, '', `묶음 ${st.sections}개` + (ft.cut ? ` (정리로 ${ft.cut}개 뺌)` : ''), 'txt'],
      ['수동성', ft.passive.ok ? '통과' : '위반', '', ft.passive.ok ? (ft.enforced || ft.comp ? `보정 ${ft.enforced}회` + (ft.comp ? ` + 메움 가지 ${ft.comp}개` : '') : '보정 없이 통과') : engU(ft.passive.fMin, 'Hz', 3) + ' 근처', ft.passive.ok ? 'good' : 'bad'],
      ['맞춤 대역', engU(ft.band[0], 'Hz', 3) + ' ~ ' + engU(ft.band[1], 'Hz', 3), '', `${ft.npts}점 가운데 ${ft.nfit}점으로 맞춤`, 'txt'],
    ]);
    if (ft.stopped) W.push(['info', ft.byUser ? '도중에 끝냈습니다. 그때까지 만든 모델 가운데 가장 좋은 것을 보여 줍니다.'
      : `<b>시간 제한(${FIT_MAX_MS / 1000}초)에 걸려 도중에 끝냈습니다.</b> 그때까지 만든 모델 가운데 가장 좋은 것을 보여 줍니다. 포트가 많고 공진이 많은 데이터일수록 오래 걸립니다 — 1단계의 “쓸 포트”에서 전원 · 부하 포트만 남기거나, “맞춤 대역 상한”을 낮추면 훨씬 빨리 끝나고 더 잘 맞습니다.`]);
    if (ft.used === 'signed') W.push(['info', `<b>양수 소자만으로는 ${ft.alt.pos ? pct(ft.alt.pos.rms) + ' % 까지만 맞아' : '목표에 닿지 않아'} 부호 허용 묶음을 썼습니다.</b> 포트끼리만 잇는 π형 구조로는 표현하지 못하는 부분(회로 안쪽 노드)이 있다는 뜻입니다. 넷리스트에는 음수 값 소자 대신 양수 R · C 와 전압 제어 전류원(G)이 들어가고, 전체 회로는 수동성 검사를 통과했습니다.`]);
    if (ft.used === 'pos' && ft.alt.signed && ft.alt.signed.rms < 0.5 * ft.err.rms) W.push(['info', `부호 허용 묶음을 쓰면 ${pct(ft.alt.signed.rms)} % 까지 내려갑니다. 필요하면 “소자 종류”를 바꿔 다시 실행하세요.`]);
    if (!ft.met) {
      const tr = gn('rv-tr') * 1e-9, tips = [];
      if (tr > 0 && 3.5 / tr < 0.7 * ft.band[1]) tips.push(`대역 상한을 ${engU(3.5 / tr, 'Hz', 2)} 쯤으로 낮추고 5단계에서 다시 확인하기(가장 큰 오차가 ${engU(ft.err.fMax, 'Hz', 3)} 에 있습니다)`);
      else if (ft.err.fMax > 0.9 * ft.band[1] && ft.band[1] < 0.9 * S.q.fHi) tips.push(`가장 큰 오차가 대역 끝(${engU(ft.err.fMax, 'Hz', 3)})에 걸려 있으니 대역 상한을 조금 올리거나 내려 공진이 끝에 걸리지 않게 하기`);
      if (ft.used === 'pos' && gv('rf-mode') === 'pos') tips.push('“소자 종류”를 자동이나 부호 허용으로 바꾸기');
      if (S.q.phJump > 90 || (S.q.zMin > 0 && S.q.epsZ / S.q.zMin > 0.02)) tips.push('2단계의 경고대로 점 수 · 자릿수를 늘려 다시 추출하기');
      tips.push('목표 오차를 실제로 필요한 만큼으로 잡기(Vdroop 차이는 5단계에서 따로 확인)');
      W.unshift(['', `<b>목표 오차 ${pct(tol)} % 에 닿지 못했습니다</b> (평균 ${pct(ft.err.rms)} %, 최대 ${pct(ft.err.max)} %). 해 볼 것: ${tips.join(' · ')}.`]);
    }
    if (!ft.passive.ok) W.unshift(['', '<b>수동성 검사를 통과하지 못했습니다.</b> 이 모델은 과도 해석에서 불안정할 수 있습니다. 대역을 좁히거나 “양수 R · L · C 만”으로 다시 실행하세요.']);
    if (!W.length) W.push(['ok', `<b>목표 안에 들어왔습니다.</b> 평균 오차 ${pct(ft.err.rms)} %, 수동성 통과.` + (ft.alt.pos && ft.alt.signed ? ` (${alt(ft.alt.pos, '양수만')} · ${alt(ft.alt.signed, '부호 허용')})` : '')]);
    warnList($('#rr-warn'), W);
    drawZ(); drawErr(); renderSch(true); renderTable();
  }
  function drawZ() {
    const ft = S.fit, net = S.net; if (!ft) return;
    const n = net.n, nn = n * n, Zd = R.netZ(net), F = net.f, sel = gv('rr-ent') || (n > 1 ? 'all' : '0,0'), pairs = [];
    if (sel === 'all') { for (let a = 0; a < n; a++) pairs.push([a, a]); if (n === 2) pairs.splice(1, 0, [1, 0]); } else pairs.push(sel.split(',').map(Number));
    const fa = ft.band[0], fb = ft.band[1], fm = logspace(fa / 3, fb * 3, 420), mc = R.modelCurves(ft.model, fm), series = [];
    pairs.forEach(([a, b], k) => {
      const e = a * n + b, col = COLS[k % COLS.length], lab = 'Z' + net.ports[a] + net.ports[b], dx = [], dy = [], mx = [], my = [];
      for (let i = 0; i < F.length; i++) if (F[i] > 0 && Zd.ok[i]) { dx.push(F[i]); dy.push(Math.hypot(Zd.re[i * nn + e], Zd.im[i * nn + e])); }
      for (let i = 0; i < fm.length; i++) if (mc.ok[i]) { mx.push(fm[i]); my.push(Math.hypot(mc.Zr[i * nn + e], mc.Zi[i * nn + e])); }
      series.push({ x: dx, y: dy, color: col, width: 5, alpha: 0.28, label: lab + ' 데이터' });
      series.push({ x: mx, y: my, color: col, width: 1.5, label: lab + ' 모델' });
    });
    P.draw($('#rr-z'), {
      series, xLog: true, yLog: true, xLabel: '주파수 (Hz)', yLabel: '|Z| (Ω)', xUnit: 'Hz', yUnit: 'Ω', fmtX: (v) => P.eng(v), fmtY: (v) => P.eng(v),
      overlay(ctx, sx, sy) { ctx.strokeStyle = P.css('--muted'); ctx.setLineDash([2, 4]); [fa, fb].forEach((f) => { ctx.beginPath(); ctx.moveTo(sx(f), sy(1e12)); ctx.lineTo(sx(f), sy(1e-12)); ctx.stroke(); }); ctx.setLineDash([]); },
    });
  }
  function drawErr() {
    const ft = S.fit; if (!ft) return;
    const x = Array.from(ft.fAll), y = Array.from(ft.err.ef, (v) => Math.max(v * 100, 1e-6)), tolP = S.fitOpt.tol * 100;
    P.draw($('#rr-e'), { series: [{ x, y, color: '--s2', width: 1.4, label: '오차' }], xLog: true, yLog: true, yMin: Math.min(1e-4, tolP / 100), yMax: Math.max(10, tolP * 10, Math.max.apply(null, y) * 2), xLabel: '주파수 (Hz)', yLabel: '오차 (%)', xUnit: 'Hz', yUnit: ' %', fmtX: (v) => P.eng(v), fmtY: (v) => P.trim(v, 2), hLines: [{ y: tolP, color: '--warn', label: '목표 ' + P.trim(tolP, 3) + ' %' }] });
  }
  /* 변환한 회로의 회로도. 가지(포트 ─ 기준, 포트 ─ 포트)마다 묶음이 병렬로 달린다. 번호는 소자 목록의 줄 번호와 같다(같은 차례로 센다). */
  function schGroups() {
    const secs = S.fit.model.sections; let idx = 0;
    return R.branchList(S.net.n).map((br) => ({
      a: br[0], b: br[1], an: portName(br[0]), bn: br[1] < 0 ? 'REF' : portName(br[1]),
      secs: secs.filter((s) => s.a === br[0] && s.b === br[1]).map((s) => ({ idx: ++idx, cls: R.secNeg(s) ? 'neg' : s.comp ? 'comp' : '', blocks: R.chainOf(s) })),
    }));
  }
  function renderSch(fresh) {
    const ft = S.fit, box = $('#rr-sch'); if (!ft) return;
    const n = S.net.n, groups = schGroups(), all = !!gv('rr-schall'), sel = $('#rr-schbr'), secs = ft.model.sections;
    let h, more;
    if (n <= 2) { const r = F.model(groups, { fmt: figFmt, all }); h = r.svg; more = r.more; }
    else {
      if (fresh) {
        sel.innerHTML = groups.map((g, k) => (g.secs.length ? `<option value="${k}">${g.an} ─ ${g.bn} · ${g.secs.length}묶음</option>` : '')).join('');
        const lp = +gv('rv-lp') || 0, want = groups.findIndex((g) => g.a === lp && g.b < 0 && g.secs.length);
        if (want >= 0) sel.value = String(want);
      }
      const k = groups[+sel.value] && sel.value !== '' ? +sel.value : groups.findIndex((g) => g.secs.length), r = F.branch(groups[k], { fmt: figFmt, all });
      h = F.map(groups, Array.from({ length: n }, (_, i) => portName(i)), k).svg + r.svg; more = r.more;
      S.schBr = k; if (!fresh) renderTable();
    }
    if (n <= 2) S.schBr = -1;
    box.innerHTML = h; wideCheck(box);
    $('#rr-schbrw').hidden = n <= 2; $('#rr-schallw').hidden = !(more || all); $('#rr-schctl').hidden = n <= 2 && !(more || all);
    const leg = (cls) => `<svg class="sleg ${cls}" viewBox="0 0 26 8" aria-hidden="true"><path d="M1 4H25"/></svg>`;
    $('#rr-schcap').innerHTML = (n <= 2
      ? '포트(동그라미)에서 기준(REF)으로 내려가는 가지' + (n === 2 ? '와 두 포트를 잇는 가지가 있습니다' : '가 하나 있습니다') + '. '
      : '위 그림은 가지 지도입니다 — 포트마다 기준(REF)으로 내려가는 가지와 포트끼리 잇는 가지가 있고, 상자 안의 숫자가 그 가지에 달린 묶음 수입니다. 상자를 누르거나 “그릴 가지”를 고르면 그 가지를 아래에 그립니다. ')
      + '가지 하나에는 묶음 여러 개가 병렬로 달리고, 묶음 하나는 R · L · C 가 이어진 줄기 하나입니다. <b>#번호는 아래 소자 목록의 줄 번호</b>입니다.'
      + (more ? ` 묶음이 많아 가지마다 앞쪽 몇 개만 그렸습니다(“외 N묶음”). “묶음 더 많이 그리기”를 켜면 가지마다 20개 안팎까지 그립니다.` : '')
      + (secs.some((s) => R.secNeg(s)) ? ` ${leg('neg')} 점선은 음(−)의 묶음으로, 넷리스트에는 같은 동작을 하는 양수 R · C 와 전압 제어 전류원(G)으로 들어갑니다(그림의 값은 크기만 적었습니다).` : '')
      + (secs.some((s) => s.comp) ? ` ${leg('comp')} 색이 다른 실선은 수동성을 맞추려고 덧붙인 메움 가지입니다.` : '')
      + ' LTspice 줄여 쓰기 형식의 넷리스트에서는 R ─ L ─ C 직렬 줄기 하나가 캐패시터 한 줄(<code>Rser</code> · <code>Lser</code>)이 됩니다.';
  }
  function renderTable() {
    const ft = S.fit, net = S.net, secs = ft.model.sections, MAXROW = 48;
    const brs = R.branchList(net.n), cnt = brs.map((br) => secs.filter((s) => s.a === br[0] && s.b === br[1]).length);
    const only = net.n > 2 && S.schBr >= 0 ? S.schBr : -1;   // 포트가 3개 이상이면 회로도에서 고른 가지만 보여 준다(번호는 전체에서 센 그대로)
    const bname = (br) => portName(br[0]) + ' ─ ' + (br[1] < 0 ? 'REF' : portName(br[1]));
    $('#rr-sum').innerHTML = brs.map((br, k) => (cnt[k] ? `<b>${bname(br)}</b> ${cnt[k]}묶음` : '')).filter(Boolean).join(' · ') + '. 한 줄이 가지 하나에 병렬로 달리는 묶음 하나입니다. 공진 주파수는 R ─ L ─ C 직렬 묶음의 1 ÷ (2π√(LC)) 입니다.' + (only >= 0 ? ` 포트가 3개 이상이라 목록에는 위 회로도에서 고른 가지(<b>${bname(brs[only])}</b>)만 보여 줍니다.` : '');
    let h = '<tr><th>#</th><th>가지</th><th>꼴</th><th>R</th><th>L</th><th>C</th><th>공진</th><th>비고</th></tr>', rows = 0, shown = 0;
    brs.forEach((br, k) => secs.filter((s) => s.a === br[0] && s.b === br[1]).forEach((s) => {
      rows++; if (only >= 0 && k !== only) return;
      if (++shown > MAXROW) return;
      const neg = R.secNeg(s), a = (v, u) => (v == null ? '–' : engU(Math.abs(v), u, 4));
      const f0 = s.type === 'RLC' || s.type === 'LCR' || s.type === 'CRL' ? engU(1 / (TWO_PI * Math.sqrt(Math.abs(s.L * s.C))), 'Hz', 3) : '–';
      h += `<tr><td>${rows}</td><td>${bname(br)}</td><td>${TYPE_KO[s.type]}</td><td>${a(s.R, 'Ω')}</td><td>${a(s.L, 'H')}</td><td>${a(s.C, 'F')}</td><td>${f0}</td><td>${neg ? '음(−) 묶음 · G 소스로 구현' : ''}${s.comp ? '수동성 메움 가지' : ''}</td></tr>`;
    }));
    if (shown > MAXROW) h += `<tr><td colspan="8">… 외 ${shown - MAXROW}묶음. 전체는 6단계의 넷리스트에 있습니다.</td></tr>`;
    $('#rr-tab').innerHTML = h;
  }

  /* ---------- 5. Vdroop ---------- */
  function syncDroopForm() {
    const none = gv('rv-mode') === 'none', rl = gv('rv-mode') === 'rl';
    ['rv-r', 'rv-l'].forEach((id) => { const el = $('#' + id); if (el) el.closest('.fld').hidden = !rl; });
    $('#rv-vp').closest('.fld').hidden = none || (S.net && S.net.n < 2);
    $('#rv-lp').closest('.fld').hidden = !!(S.net && S.net.n < 2);
  }
  function droopConfig() {
    const v0 = gn('rv-v0'), mode = gv('rv-mode'), r = gn('rv-r') * 1e-3, l = gn('rv-l') * 1e-9, i0 = gn('rv-i0'), di = gn('rv-di'), tr = gn('rv-tr') * 1e-9, T = gn('rv-t') * 1e-6;
    if (!isFinite(v0)) throw new Error('전원 전압을 넣으세요.');
    if (!isFinite(i0) || !isFinite(di) || di === 0) throw new Error('처음 전류와 0이 아닌 전류 계단을 넣으세요.');
    if (!(tr > 0) || !(T > 0)) throw new Error('상승 시간과 관찰 시간은 0보다 커야 합니다.');
    if (T < 4 * tr) throw new Error('관찰 시간을 상승 시간의 4배 이상으로 잡으세요.');
    if (mode === 'rl' && !(r >= 0 && l >= 0 && r + l > 0)) throw new Error('전원 출력 저항 · 인덕턴스 가운데 하나는 0보다 커야 합니다(둘 다 0이면 “이상 전원”을 고르세요).');
    const vp = S.net.n > 1 ? +gv('rv-vp') || 0 : 0, lp = S.net.n > 1 ? +gv('rv-lp') || 0 : 0;
    if (mode === 'ideal' && vp === lp) throw new Error('이상 전원을 부하와 같은 포트에 달면 그 포트 전압이 전원 전압에 묶여 드룹이 0 이 됩니다. 전원 쪽을 “R + L 인 전원”으로 바꾸' + (S.net.n > 1 ? '거나 다른 포트에 다세요.' : '세요.'));
    return { v0, vrm: { port: vp, mode, r: mode === 'rl' ? r : 0, l: mode === 'rl' ? l : 0 }, load: { port: lp, i0, di, tr }, tobs: T, band: S.fit.band, dband: [S.q.fLo, S.q.fHi] };
  }
  function runDroop() {
    if (!S.fit) { status('rv-st', '먼저 3단계의 변환을 실행하세요.', 'err'); return; }
    if (S.busy) return;
    let c; try { c = droopConfig(); } catch (e) { status('rv-st', '오류: ' + e.message, 'err'); return; }
    const t0 = performance.now(); setBusy(true); status('rv-st', '시간 영역 해석 중…', 'busy');
    const gen = R.droopGen(S.net, S.fit.model, c);
    const fail = (e) => { setBusy(false); status('rv-st', '오류: ' + e.message, 'err'); if (window.console) console.error(e); };
    const tick = () => {
      let r; try { r = gen.next(); } catch (e) { fail(e); return; }
      if (!r.done) {
        const v = r.value || {};   // { stage: 'tran', lev } 또는 계산 도중의 { stage: 'work', part, lev }
        status('rv-st', v.part === 'freq' ? '데이터와 모델의 임피던스를 계산하는 중…' : v.part === 'delta' ? '데이터와 모델의 차이를 더하는 중…' : v.lev > 0 ? `시간 간격을 줄여 가며 확인 중… (${v.lev}단계)` : '시간 영역 해석 중…', 'busy');
        soon(tick); return;
      }
      S.droop = r.value; S.dcfg = c; setBusy(false);
      status('rv-st', `완료 · ${Math.round(performance.now() - t0)} ms · ${S.droop.steps.toLocaleString()}걸음`);
      saveForm();
      try { renderDroop(); renderExport(); } catch (e) { fail(e); }
    };
    setTimeout(tick, 20);
  }
  function renderDroop() {
    const d = S.droop, c = S.dcfg, q = S.q, W = [];
    const dM = (d.vStart - d.vminM) * 1e3, dD = (d.full.vd[0] - d.vminD) * 1e3, diff = dM - dD, rel = dD !== 0 ? Math.abs(diff / dD) : 0, ok = rel <= 0.01 || Math.abs(diff) < 0.05;
    const up = c.load.di < 0, eTxt = (v) => (v * 1e3 < 1e-3 ? '0.001 mV 미만' : '±' + P.trim(v * 1e3, 2) + ' mV');
    tiles($('#rv-tiles'), [
      ['모델(RLC)의 드룹', P.trim(dM, 5), 'mV', `최저 ${P.trim(d.vminM, 6)} V · ${engU(d.tM - d.t0, 's', 3)} 뒤`, 'big'],
      ['데이터 기준 드룹', P.trim(dD, 5), 'mV', `최저 ${P.trim(d.vminD, 6)} V · ${engU(d.tD - d.t0, 's', 3)} 뒤`, 'big'],
      ['차이 (모델 − 데이터)', (diff >= 0 ? '+' : '') + P.trim(diff, 3), 'mV', `드룹의 ${pct(rel, 2)} %`, ok ? 'good' : 'bad'],
      ['처음 → 정착 전압', P.trim(d.vStart, 5) + ' → ' + (isFinite(d.vEnd) ? P.trim(d.vEnd, 5) : '–'), 'V', d.dcOk ? `직류 저항 ${engU(d.rdc, 'Ω', 4)} × ΔI` : '직류 경로 없음', 'txt'],
      ['시간 해석', d.conv ? '수렴' : '미수렴', '', `값의 남은 오차 ${eTxt(d.errEst)} · 램프 구간 ${engU(d.hRamp, 's', 3)} 간격`, d.conv ? 'good' : 'bad'],
    ]);
    W.push(ok ? ['ok', `<b>시간 영역에서도 같습니다.</b> 드룹 차이 ${P.trim(Math.abs(diff), 3)} mV (${pct(rel, 2)} %).`]
      : ['', `<b>드룹이 ${pct(rel, 2)} % 다릅니다</b> (${P.trim(Math.abs(diff), 3)} mV). 4단계의 오차 그래프에서 어긋난 대역을 확인하고 대역이나 목표 오차를 조정하세요.`]);
    if (up) W.push(['info', '전류 계단이 음수(부하가 줄어듦)라 전압이 오릅니다. 위 “드룹”은 최저 전압 기준이므로, 이 경우에는 그래프의 최고점(오버슈트)을 보세요.']);
    if (!d.conv) W.push(['', `<b>시간 간격을 더 줄여도 최저 · 최고 전압이 ${eTxt(d.errEst)} 만큼 변합니다</b>(계산량 한도). 상승 시간에 견줘 관찰 시간이 너무 길거나, 모델에 시간 간격보다 빠른 울림이 있으면 이렇게 됩니다. 관찰 시간을 줄여 보세요.`]);
    if (d.wrap) W.push(['', '<b>관찰 시간 안에 전압이 다 가라앉지 않았습니다.</b> 데이터 기준 곡선은 주기 신호로 계산하기 때문에 꼬리가 다음 주기로 넘어가 오차가 생길 수 있습니다. 관찰 시간을 늘리세요.']);
    // 계단 직후의 울림: 한 주기에 시간 점이 8개 이상 들어 주파수를 믿을 수 있고, 크기가 전압 변화 폭의 0.5 % 이상일 때만 알린다
    const ring = d.ring && d.ring.ppp >= 8 && d.ring.amp >= 5e-3 * d.swing ? d.ring : null, fb = S.fit.band[1];
    if (ring) {
      const fr = engU(ring.f, 'Hz', 2), amp = `±${P.trim(ring.amp * 1e3, 2)} mV`;
      if (ring.f <= 1.05 * fb) W.push(['info', `모델 파형에 약 ${fr} 의 울림(${amp})이 있습니다. 맞춤 대역 안의 공진이라 데이터가 뒷받침합니다. LTspice 에서 이 울림까지 그대로 보려면 최대 시간 간격을 1 ÷ (40 × 울림 주파수) = ${engU(1 / (40 * ring.f), 's', 2)} 이하로 두세요.`]);
      else if (ring.f <= 1.05 * q.fHi) W.push([ok ? 'info' : '', `<b>모델 파형의 약 ${fr} 울림(${amp})은 맞춤 대역(상한 ${engU(fb, 'Hz', 3)}) 밖에서 생깁니다.</b> 그 주파수의 모델은 데이터에 맞춘 것이 아니라 대역 안의 모양에서 이어 그린 값입니다. 데이터 기준 곡선은 데이터 전체 대역을 쓰므로, 확대 그래프에서 두 곡선의 울림이 다르면 3단계의 대역 상한을 ${fr} 위로 올려 다시 변환하세요.`]);
      else W.push(['info', `모델 파형의 약 ${fr} 울림(${amp})은 데이터의 최고 주파수 ${engU(q.fHi, 'Hz', 3)} 보다 높습니다. 데이터로 확인할 수 없는 대역이라 두 곡선 모두 모델이 이어 그린 값을 담고 있습니다. 실제 보드에 이 울림이 있는지는 더 높은 주파수까지 추출한 데이터가 있어야 알 수 있습니다.`]);
    }
    if (d.conv && d.waveOk === false) W.push(['info', '울림이 오래 이어져서, 그래프의 울림 부분(위상)은 시간 간격을 더 줄이면 조금 달라질 수 있습니다. 최저 · 최고 전압 값은 수렴했습니다.']);
    if (d.levNeed > 0) W.push(['info', `이 모델의 최저 전압은 시간 간격에 민감합니다. 램프 구간을 ${engU(d.hNeed, 's', 2)} 이하 간격(상승 시간의 1/${50 << d.levNeed})으로 풀어야 값이 0.2 % 안으로 들어옵니다. 6단계의 시험 회로에는 이 값을 최대 시간 간격(dTmax)으로 넣습니다.`]);
    const tLo = 1 / (TWO_PI * q.fLo), fk = 0.35 / c.load.tr;
    if (c.tobs > tLo) W.push(['info', `관찰 시간 ${engU(c.tobs, 's', 3)} 가 1 ÷ (2π × 최저 주파수) = ${engU(tLo, 's', 3)} 보다 깁니다. 그 뒤 구간은 데이터가 아니라 “최저 주파수의 저항이 직류까지 이어진다”는 가정에서 나온 값입니다. 직류 저항을 알고 있으면 3단계에 넣으세요.`]);
    if (fk > q.fHi / 3) W.push(['info', `상승 시간이 데이터 대역에 견줘 빠릅니다(0.35 ÷ tr = ${engU(fk, 'Hz', 3)}, 데이터의 최고 주파수 ${engU(q.fHi, 'Hz', 3)}). 계단 직후의 뾰족한 부분은 데이터에 없는 대역이 정하므로, 두 곡선 모두 그 부분은 모델이 이어 그린 값입니다.`]);
    else if (fk > fb / 3) W.push(['info', `상승 시간이 맞춤 대역에 견줘 빠릅니다(0.35 ÷ tr = ${engU(fk, 'Hz', 3)}, 맞춤 대역 상한 ${engU(fb, 'Hz', 3)}). 모델 곡선의 계단 직후 부분은 맞춤 대역 밖을 이어 그린 값입니다. 데이터 기준 곡선은 데이터의 최고 주파수 ${engU(q.fHi, 'Hz', 3)} 까지 반영하므로, 두 곡선이 계단 직후에 다르면 대역 상한을 올려 다시 변환하세요.`]);
    if (!d.dcOk) W.push(['info', '직류 전류가 흐를 길이 없어(캐패시터뿐) 전압의 절대값은 뜻이 없고 변화분만 봅니다.']);
    warnList($('#rv-warn'), W);
    drawDroop();
  }
  function drawDroop() {
    const d = S.droop, c = S.dcfg; if (!d) return;
    const T = c.tobs, U = T < 2e-6 ? [1e9, 'ns'] : T < 2e-3 ? [1e6, 'µs'] : [1e3, 'ms'];
    const mk = (t, vm, vd, a, b, cap) => {
      let i0 = 0, i1 = t.length - 1; while (i0 < i1 && t[i0] < a) i0++; while (i1 > i0 && t[i1] > b) i1--;
      const st = Math.max(1, Math.ceil((i1 - i0 + 1) / cap)), x = [], y1 = [], y2 = [];
      for (let i = i0; i <= i1; i += st) { x.push(t[i] * U[0]); y1.push(vm[i]); y2.push(vd[i]); }
      return [{ x, y: y2, color: '--ink', width: 4.5, alpha: 0.26, label: '데이터 기준' }, { x, y: y1, color: '--s1', width: 1.5, label: '모델 (RLC)' }];
    };
    const cfg = (series, a, b) => ({ series, xMin: a * U[0], xMax: b * U[0], xLabel: '시간 (' + U[1] + ')', yLabel: '전압 (V)', xUnit: ' ' + U[1], yUnit: ' V', fmtX: (v) => P.trim(v, 4), fmtY: (v) => P.trim(v, 5) });
    P.draw($('#rv-p'), cfg(mk(d.t, d.vm, d.vd, 0, T, 1e9), 0, T));
    const tr = c.load.tr, tEx = Math.max(d.tM, d.tD), a = Math.max(0, d.t0 - 3 * tr), b = Math.min(T, d.t0 + Math.max(25 * tr, 3 * (tEx - d.t0) + 8 * tr));
    P.draw($('#rv-z'), cfg(mk(d.full.t, d.full.vm, d.full.vd, a, b, 3500), a, b));
  }

  /* ---------- 6. 내보내기 ---------- */
  const ascii = (s) => String(s || '').replace(/[^\x20-\x7e]/g, '?');
  /* 넷리스트 검산을 조금씩 돌린다(묶음이 수백 개인 모델은 1초 가까이 걸려 화면이 멈춘다).
   * 작은 모델은 첫 걸음에 끝나므로 done 이 바로 불린다. 그사이 넷리스트가 다시 만들어지거나 결과를 지우면(verSeq 가 바뀌면) 하던 검산은 버린다. */
  function verifyLater(sub, model, freqs, done) {
    const my = ++verSeq, gen = R.verifyNetlistGen(sub, model, freqs);
    const step = () => {
      if (my !== verSeq) return;
      let r; try { r = gen.next(); } catch (e) { done(null, e); return; }
      if (r.done) done(r.value, null); else soon(step);
    };
    step();
  }
  function renderExport() {
    const ft = S.fit, ta = $('#rx-text'), ver = $('#rx-ver'); if (!ft) return;
    let name = String(gv('rx-name') || '').trim().replace(/[^A-Za-z0-9_]/g, '_'); if (!/^[A-Za-z_]/.test(name)) name = 'PDN_' + name; if (name === 'PDN_') name = 'PDN_RLC';
    const fl = gv('rx-flavor') || 'lt', net = S.net, ports = net.ports.map((p) => 'P' + p), tb = gv('rx-tb') && S.droop && S.dcfg;
    try {
      const head = ['source: ' + ascii(S.ts.name || 'pasted data') + '  (' + net.n + ' port' + (net.n > 1 ? 's' : '') + (net.n < S.ts.n ? ' of ' + S.ts.n : '') + ')',
        'fit band: ' + R.num(ft.band[0]) + ' .. ' + R.num(ft.band[1]) + ' Hz,  error rms ' + pct(ft.err.rms) + ' %  max ' + pct(ft.err.max) + ' %',
        'elements: R ' + ft.stat.R + ', L ' + ft.stat.L + ', C ' + ft.stat.C + (ft.stat.neg ? '  (' + ft.stat.neg + ' sections realised with G sources; no negative R/L/C)' : '') + ',  passivity check: ' + (ft.passive.ok ? 'passed' : 'FAILED'),
        'pins: ' + ports.join(' ') + ' REF   (REF = board reference / ground)'];
      const sub = R.netlist(ft.model, { name, flavor: fl, ports, ref: 'REF', head });
      let text = sub;
      if (tb) {
        // 최대 시간 간격: 5단계의 시간 해석에서 최저 전압이 0.2 % 안으로 들어온 램프 구간 간격(보통 tr/50, 간격에 민감한 모델이면 더 작다)
        // 다만 관찰 시간 ÷ 간격이 200만 걸음을 넘으면 LTspice 가 너무 오래 걸리므로 거기서 막고 그 사실을 주석으로 남긴다
        const c = S.dcfg, d = S.droop, need = Math.min(d.hNeed, c.tobs / 2000), dtmax = Math.max(need, c.tobs / 2e6);
        const notes = dtmax > need
          ? ['dTmax = ' + R.num(dtmax) + ' s is limited to (stop time)/2e6 to keep the run short. ADS Study Lab needed ' + R.num(need) + ' s near the load step:', 'if the minimum of V(load) differs, shorten the stop time or lower dTmax.']
          : ['dTmax = ' + R.num(dtmax) + ' s: step at which min V(load) settled within 0.2 % in ADS Study Lab' + (d.levNeed > 0 ? ' (time-step sensitive model)' : '')];
        text = R.testbench({ name, sub, n: net.n, vrmPort: c.vrm.port, loadPort: c.load.port, mode: c.vrm.mode, v0: c.v0, rv: c.vrm.r, lv: c.vrm.l, i0: c.load.i0, di: c.load.di, tr: c.load.tr, tstop: c.tobs, dtmax, notes, td: d.t0, flavor: fl });
      }
      ta.value = text; S.netText = text; S.netName = name + (tb ? '_tb.cir' : '.lib');
      const g = (sub.match(/^G\d+ /gm) || []).length, tail = (g ? ` · G 소스 ${g}개` : '') + (gv('rx-tb') && !tb ? ' · 시험 회로는 5단계 계산이 끝나야 붙습니다.' : '');
      ver.textContent = '검산 중… 이 넷리스트를 다시 읽어 모델 식과 견주고 있습니다.';
      verifyLater(sub, ft.model, logspace(ft.band[0], ft.band[1], 160), (v, err) => {
        if (err) { ver.textContent = '넷리스트는 만들었지만 검산하지 못했습니다: ' + err.message; return; }
        ver.innerHTML = `검산: 이 넷리스트를 다시 읽어 계산한 포트 어드미턴스와 모델 식의 최대 차이 <b>${v.worst < 1e-12 ? '0' : v.worst.toExponential(1)}</b> (상대값) · 노드 ${v.nodes}개 · 소자 ${v.elements}개` + tail;
      });
    } catch (e) { verSeq++; ta.value = ''; S.netText = ''; ver.textContent = '넷리스트를 만들지 못했습니다: ' + e.message; }
  }
  async function copyNet() {
    const ta = $('#rx-text'); if (!S.netText) { status('rx-st', '먼저 변환을 실행하세요.', 'err'); return; }
    let ok = false;
    try { await navigator.clipboard.writeText(S.netText); ok = true; } catch (e) { ta.focus(); ta.select(); try { ok = document.execCommand('copy'); } catch (e2) { ok = false; } }
    status('rx-st', ok ? '복사했습니다.' : '복사 권한이 없습니다. 글상자를 눌러 전체 선택(Ctrl+A)한 뒤 복사하세요.', ok ? '' : 'err');
  }
  async function saveNet() {
    if (!S.netText) { status('rx-st', '먼저 변환을 실행하세요.', 'err'); return; }
    try { const w = await window.LAB.saveText(S.netName, S.netText); status('rx-st', w ? w + ' 로 저장했습니다.' : '저장을 취소했습니다.'); } catch (e) { status('rx-st', e.message, 'err'); }
  }

  /* ---------- 이벤트 ---------- */
  function wire() {
    const root = $('#view-s2rlc');
    $('#rd-file').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0]; if (!f) return;
      const rd = new FileReader();
      rd.onload = () => { loadText(String(rd.result), f.name, ''); e.target.value = ''; };
      rd.onerror = () => { $('#rd-err').textContent = '파일을 읽지 못했습니다.'; };
      rd.readAsText(f);
    });
    $('#rd-pastebtn').addEventListener('click', () => { S.paste = !S.paste; $('#rd-paste').hidden = !S.paste; if (S.paste) $('#rd-text').focus(); });
    $('#rd-apply').addEventListener('click', () => { const n = +gv('rd-pn'); if (loadText($('#rd-text').value, n ? 'pasted.s' + n + 'p' : 'pasted', '')) { S.paste = false; $('#rd-paste').hidden = true; } });
    root.addEventListener('click', (e) => { const b = e.target.closest ? e.target.closest('[data-ex]') : null; if (b && !S.busy) loadExample(b.dataset.ex); });
    $('#rd-digits').addEventListener('change', () => { if (S.ex && !S.busy) loadExample(S.ex); });
    $('#rd-ports').addEventListener('change', (e) => {
      const cb = e.target.closest('[data-port]'); if (cb) S.keep[+cb.dataset.port] = cb.checked;
      if (rebuildNet()) { syncDroopForm(); S.fit = null; S.droop = null; clearResults(); status('rf-st', '포트 설정이 바뀌었습니다 · 변환 실행(F7)을 누르세요.', 'busy'); }
    });
    $('#f-s2rlc').addEventListener('submit', (e) => { e.preventDefault(); runFit(); });
    $('#f-s2rlc').addEventListener('input', markDirty);
    $('#rf-stop').addEventListener('click', () => { S.stop = true; status('rf-st', '만들던 모델을 마무리하고 끝냅니다…', 'busy'); });
    $('#f-s2rlc-d').addEventListener('submit', (e) => { e.preventDefault(); runDroop(); });
    $('#f-s2rlc-d').addEventListener('change', () => { syncDroopForm(); updateHint(); });
    $('#rr-ent').addEventListener('change', drawZ);
    if (window.ResizeObserver) { const ro = new ResizeObserver((es) => es.forEach((e) => requestAnimationFrame(() => wideCheck(e.target)))); ['#rd-exsvg', '#rr-sch'].forEach((q) => ro.observe($(q))); }
    ['rr-schbr', 'rr-schall'].forEach((id) => $('#' + id).addEventListener('change', () => renderSch(false)));
    $('#rr-sch').addEventListener('click', (e) => { const b = e.target.closest ? e.target.closest('[data-br]') : null; if (b) { $('#rr-schbr').value = b.dataset.br; renderSch(false); } });
    ['rx-flavor', 'rx-name', 'rx-tb'].forEach((id) => $('#' + id).addEventListener('change', () => { renderExport(); saveForm(); }));
    $('#rx-copy').addEventListener('click', copyNet);
    $('#rx-save').addEventListener('click', saveNet);
  }
  function loadExample(key) {
    const d = +gv('rd-digits') || 6;
    if (loadText(exampleText(key, d), EX[key].file, key)) runFit();
  }

  function show() {
    if (!R) return;
    if (!S.built) { build(); syncDroopForm(); updateHint(); loadExample('pi'); } else P.redrawAll();
  }
  window.S2RLC = { show, run: runFit, state: S };
})();

/* ADS Study Lab — 화면 전환, 홈, 단축키(F7) */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const STORE = window.STORE, LAB = window.LAB;
  const VIEWS = $$('.view').map((v) => v.id.replace('view-', ''));
  let current = 'home';

  /* 메뉴 묶음(로드맵 · 이론 · 실습실 · ADS · 점검 · 자료): 화면 이름 → 묶음. 묶음마다 색이 하나씩 있고(style.css의 --g),
     본문 머리와 바로가기 칩이 같은 색을 쓴다. 좁은 화면에서는 묶음 이름이 탭이 되고 고른 묶음의 화면들만 아래 줄에 나온다. */
  const GROUP = {};
  $$('#nav .ngroup').forEach((g) => $$('a', g).forEach((a) => { GROUP[a.getAttribute('href').slice(1)] = g.dataset.g; }));
  function openGroup(g) {
    $$('#nav .ngroup').forEach((el) => el.classList.toggle('open', el.dataset.g === g));
    $$('#gtabs .gtab').forEach((b) => {
      const on = b.dataset.g === g; b.classList.toggle('open', on);
      if (b.hasAttribute('aria-expanded')) b.setAttribute('aria-expanded', on ? 'true' : 'false');
    });
  }
  $$('#gtabs .gtab').forEach((b) => {
    const grp = $('#nav .ngroup[data-g="' + b.dataset.g + '"]');
    if (grp && !grp.classList.contains('solo')) b.setAttribute('aria-expanded', 'false');
  });
  $('#gtabs').addEventListener('click', (e) => {
    const b = e.target.closest('.gtab'); if (!b) return;
    const grp = $('#nav .ngroup[data-g="' + b.dataset.g + '"]'); if (!grp) return;
    openGroup(b.dataset.g);
    if (!grp.classList.contains('solo')) return;                 // 여러 화면이 든 묶음: 아래 줄만 바꾼다
    const href = $('a', grp).getAttribute('href');               // 화면이 하나뿐인 묶음(홈 · 자료): 바로 이동
    if (location.hash !== href) location.hash = href; else window.scrollTo(0, 0);
  });

  function route() {
    let name = (location.hash || '').replace('#', '');
    if (!VIEWS.includes(name)) name = 'home';
    current = name;
    $$('.view').forEach((v) => { v.hidden = v.id !== 'view-' + name; });
    const g = GROUP[name] || 'start';
    $('#main').dataset.g = g;
    $$('#gtabs .gtab').forEach((b) => {
      const cur = b.dataset.g === g; b.classList.toggle('cur', cur);
      if (cur && !b.hasAttribute('aria-expanded')) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    openGroup(g);
    $$('#nav a').forEach((a) => {
      const on = a.getAttribute('href') === '#' + name;
      a.classList.toggle('on', on);
      if (on) { a.setAttribute('aria-current', 'page'); if (a.scrollIntoView && window.innerWidth <= 900) a.scrollIntoView({ block: 'nearest', inline: 'center' }); }
      else a.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
    if (name.startsWith('lab-')) LAB.show(name.slice(4));
    if (name === 'home') renderHome();
    if (name === 'sch' && window.SCH) window.SCH.show();
    if (name === 's2rlc' && window.S2RLC) window.S2RLC.show();
  }

  function renderHome() {
    const done = LAB.missionState(), total = LAB.MISSIONS.length;
    const nDone = LAB.MISSIONS.filter((m) => done[m.id]).length;
    const road = STORE.get('road', {}), nRoad = Object.keys(road).filter((k) => road[k]).length;
    const quiz = STORE.get('quizBest', 0);
    // 진행 타일: 숫자 + 막대. 색은 그 진행이 속한 메뉴 묶음의 색이다.
    const tc = window.SCH ? window.SCH.taskCount() : [0, 0];
    const tile = (g, label, n, tot, unit) => `<div class="tile" data-g="${g}"><span>${label}</span><b>${n}<small> / ${tot}${unit ? ' ' + unit : ''}</small></b><progress max="${tot || 1}" value="${Math.min(n, tot || 1)}" aria-label="${label} 진행"></progress></div>`;
    $('#home-tiles').innerHTML = tile('start', '학습 순서', nRoad, $$('#road li').length, '단계') + tile('lab', '실습 미션', nDone, total, '달성') +
      tile('ads', '회로도 과제', tc[0], tc[1], '완료') + tile('check', '퀴즈 최고 점수', quiz, 10, '');
    const labName = (k) => LAB.LABS[k].no + ' ' + LAB.LABS[k].title;
    $('#home-missions').innerHTML = LAB.MISSIONS.map((m) =>
      `<li class="${done[m.id] ? 'done' : ''}"><span class="badge">${done[m.id] ? '달성' : '도전'}</span><a href="#lab-${m.lab}"><b>${m.title}</b> — 실습실 ${labName(m.lab)}</a></li>`).join('');
    $$('#road li').forEach((li) => { li.classList.toggle('done', !!road[li.dataset.id]); const cb = $('input', li); if (cb) cb.checked = !!road[li.dataset.id]; });
  }

  function initRoad() {
    $$('#road li').forEach((li) => {
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.id = 'road-' + li.dataset.id;
      cb.setAttribute('aria-label', '단계 완료 표시');
      cb.addEventListener('change', () => { const road = STORE.get('road', {}); road[li.dataset.id] = cb.checked; STORE.set('road', road); renderHome(); });
      li.appendChild(cb);
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'F7' && current.startsWith('lab-')) { e.preventDefault(); LAB.run(current.slice(4)); }
    if (e.key === 'F7' && current === 's2rlc' && window.S2RLC) { e.preventDefault(); window.S2RLC.run(); }
  });
  document.addEventListener('adslab:progress', () => { if (current === 'home') renderHome(); });
  // 부록의 확인 문제: 고르면 맞음 · 틀림을 칠하고 해설을 편다
  document.addEventListener('click', (e) => {
    const b = e.target.closest ? e.target.closest('.apquiz .opts button') : null; if (!b) return;
    const q = b.closest('.q'); $$('.opts button', q).forEach((x) => { x.classList.remove('ok', 'no'); x.removeAttribute('aria-pressed'); });
    b.classList.add(b.dataset.ok === '1' ? 'ok' : 'no'); b.setAttribute('aria-pressed', 'true');
    if (b.dataset.ok !== '1') $('.opts button[data-ok="1"]', q).classList.add('ok');
    $('.exp', q).hidden = false;
  });
  window.addEventListener('hashchange', route);

  initRoad();
  window.CONTENT.init();
  if (window.SCH) window.SCH.init();
  route();
})();

/* Frame Launcher 판: 외부 링크 자리(.xref)를 누르면 주소를 복사한다. 사내 IP 주소(보안 연결 아님)로 열면 navigator.clipboard 가 없어서 execCommand 로 대신한다. */
(function () {
  'use strict';
  const say = (m) => (window.LAB && window.LAB.toast ? window.LAB.toast(m, 2600) : window.alert(m));
  function fallback(t) {
    const ta = document.createElement('textarea');
    ta.value = t; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove(); return ok;
  }
  function copy(t) {
    const done = () => say('주소를 복사했습니다: ' + t);
    const fail = () => { if (fallback(t)) done(); else window.prompt('주소를 복사하세요', t); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(done, fail); else fail();
  }
  document.addEventListener('click', (e) => { const x = e.target.closest && e.target.closest('.xref'); if (x) copy(x.dataset.addr); });
  document.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('xref')) { e.preventDefault(); copy(e.target.dataset.addr); } });
})();
