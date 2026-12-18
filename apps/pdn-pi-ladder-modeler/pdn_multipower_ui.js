/*
 * PDN RLC 등가 모델러 - 멀티-파워(다포트 Touchstone) 공용 UI 컨트롤러
 * 모델 B(Π 다단 래더) 및 모델 A(병렬 3-Branch) 공용 (무의존성, 폐쇄망 대응)
 */
(function (root) {
  'use strict';

  const RAIL_COLORS = [
    '#38bdf8', '#4ade80', '#fbbf24', '#c084fc',
    '#fb923c', '#f472b6', '#2dd4bf', '#a3e635',
  ];
  const RAIL_COLORS_LIGHT = [
    '#0284c7', '#15803d', '#b45309', '#7e22ce',
    '#c2410c', '#be185d', '#0f766e', '#4d7c0f',
  ];
  function isLightTheme() {
    return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
  }
  function railColor(idx) {
    const palette = isLightTheme() ? RAIL_COLORS_LIGHT : RAIL_COLORS;
    return palette[idx % palette.length];
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // 공용 멀티-파워 스타일을 페이지 head에 1회 주입
  function injectStyles() {
    if (typeof document === 'undefined' || document.getElementById('pdn-mp-styles')) return;
    const style = document.createElement('style');
    style.id = 'pdn-mp-styles';
    style.textContent = `
      .mp-bar {
        background: linear-gradient(180deg, rgba(21, 31, 50, 0.98), rgba(15, 23, 42, 0.96));
        border: 1px solid rgba(56, 189, 248, 0.42);
        border-radius: 8px;
        padding: 10px 12px;
        display: none;
        flex-direction: column;
        gap: 8px;
      }
      .mp-bar.active { display: flex; }
      .mp-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 8px;
      }
      .mp-meta {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        font-size: 11.5px;
      }
      .mp-badge {
        background: rgba(56, 189, 248, 0.16);
        border: 1px solid rgba(56, 189, 248, 0.45);
        color: #7dd3fc;
        border-radius: 999px;
        padding: 2px 8px;
        font-size: 10.5px;
        font-weight: 700;
      }
      .mp-badge.warn {
        background: rgba(251, 191, 36, 0.14);
        border-color: rgba(251, 191, 36, 0.5);
        color: #fde68a;
      }
      .mp-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .mp-btn {
        background: #090e1a;
        color: #e2e8f0;
        border: 1px solid #334155;
        border-radius: 5px;
        padding: 4px 9px;
        font-size: 10.5px;
        font-weight: 600;
        cursor: pointer;
        transition: all 0.16s ease;
        white-space: nowrap;
      }
      .mp-btn:hover { border-color: #38bdf8; color: #38bdf8; }
      .mp-btn.primary {
        background: #38bdf8;
        color: #020617;
        border-color: #38bdf8;
        font-weight: 700;
      }
      .mp-btn.primary:hover { background: #0284c7; color: #fff; border-color: #0284c7; }
      .mp-btn.active {
        background: rgba(56, 189, 248, 0.18);
        border-color: #38bdf8;
        color: #7dd3fc;
      }
      .mp-btn:disabled { opacity: 0.55; cursor: not-allowed; }
      .mp-tabs {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        border-top: 1px solid rgba(148, 163, 184, 0.16);
        padding-top: 8px;
      }
      .mp-tab {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        background: #090e1a;
        border: 1px solid #26354a;
        border-radius: 6px;
        color: #94a3b8;
        padding: 5px 10px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .mp-tab:hover { border-color: #475569; color: #f8fafc; }
      .mp-tab.active {
        background: rgba(56, 189, 248, 0.16);
        border-color: #38bdf8;
        color: #f8fafc;
        box-shadow: 0 0 0 1px rgba(56, 189, 248, 0.25);
      }
      .mp-tab.summary-tab { margin-left: auto; border-style: dashed; }
      .mp-tab.summary-tab.active { border-style: solid; border-color: #4ade80; background: rgba(74, 222, 128, 0.14); }
      .mp-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
      .mp-pill {
        font-size: 9.5px;
        font-family: monospace;
        padding: 1px 5px;
        border-radius: 4px;
        background: rgba(148, 163, 184, 0.14);
        color: #cbd5e1;
      }
      .mp-pill.ok { background: rgba(74, 222, 128, 0.16); color: #4ade80; }
      .mp-pill.warn { background: rgba(251, 191, 36, 0.16); color: #fbbf24; }
      .mp-pill.err { background: rgba(248, 113, 113, 0.16); color: #fca5a5; }
      .mp-pill.sig { background: rgba(192, 132, 252, 0.16); color: #d8b4fe; }
      .mp-panel {
        background: rgba(9, 14, 26, 0.85);
        border: 1px solid #26354a;
        border-radius: 6px;
        padding: 8px 10px;
        overflow-x: auto;
      }
      .mp-panel-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        margin-bottom: 6px;
        font-size: 11px;
        color: #cbd5e1;
      }
      .mp-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 10.5px;
      }
      .mp-table th, .mp-table td {
        padding: 4px 6px;
        border-bottom: 1px solid rgba(38, 53, 74, 0.75);
        text-align: left;
        white-space: nowrap;
      }
      .mp-table th {
        color: #94a3b8;
        font-weight: 600;
        background: rgba(30, 41, 59, 0.55);
      }
      .mp-table tr.is-active td { background: rgba(56, 189, 248, 0.08); }
      .mp-table input[type="text"], .mp-table select {
        background: #0b1120;
        border: 1px solid #334155;
        border-radius: 4px;
        color: #f8fafc;
        padding: 2px 5px;
        font-size: 10.5px;
        font-family: monospace;
      }
      .mp-table input[type="text"]:focus, .mp-table select:focus {
        outline: none;
        border-color: #38bdf8;
      }
      .mp-table input.mp-num { width: 64px; text-align: right; }
      .mp-table input.mp-name { width: 104px; font-family: inherit; }
      .mp-mini-btn {
        background: #151f32;
        border: 1px solid #334155;
        color: #cbd5e1;
        border-radius: 4px;
        padding: 2px 6px;
        font-size: 9.5px;
        cursor: pointer;
      }
      .mp-mini-btn:hover { border-color: #38bdf8; color: #38bdf8; }
      .mp-mini-btn.danger:hover { border-color: #f87171; color: #f87171; }
      .mp-summary-view {
        display: none;
        flex-direction: column;
        gap: 12px;
      }
      .mp-summary-view.active { display: flex; }
      .mp-summary-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 12px;
      }
      @media (max-width: 1100px) { .mp-summary-grid { grid-template-columns: 1fr; } }
      .mp-rail-tag {
        display: none;
        align-items: center;
        gap: 4px;
        font-size: 10px;
        font-weight: 700;
        padding: 1px 7px;
        border-radius: 999px;
        background: rgba(56, 189, 248, 0.16);
        border: 1px solid rgba(56, 189, 248, 0.45);
        color: #7dd3fc;
      }
      .mp-rail-tag.show { display: inline-flex; }
      .mp-rdc-hint {
        display: none;
        margin-top: 5px;
        padding: 4px 8px;
        border-radius: 5px;
        background: rgba(251, 191, 36, 0.08);
        border: 1px solid rgba(251, 191, 36, 0.32);
        font-size: 10px;
        color: #fde68a;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        flex-wrap: wrap;
      }
      .mp-rdc-hint.show { display: flex; }
      .mp-xtalk-banner {
        display: none;
        margin-bottom: 6px;
        padding: 5px 8px;
        border-radius: 5px;
        background: rgba(192, 132, 252, 0.10);
        border: 1px solid rgba(192, 132, 252, 0.4);
        color: #e9d5ff;
        font-size: 10px;
        line-height: 1.4;
      }
      .mp-xtalk-banner.show { display: block; }
      details.marker-fold {
        margin-top: 8px;
        border: 1px solid rgba(38, 53, 74, 0.85);
        border-radius: 6px;
        padding: 6px 8px;
        background: rgba(9, 14, 26, 0.35);
      }
      details.marker-fold > summary {
        cursor: pointer;
        font-size: 11px;
        font-weight: 600;
        color: #94a3b8;
        list-style: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      details.marker-fold > summary::-webkit-details-marker { display: none; }
      details.marker-fold[open] > summary { margin-bottom: 6px; color: #e2e8f0; }
      .mp-progress {
        font-size: 10.5px;
        color: #38bdf8;
        font-family: monospace;
      }
      .mp-port-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        margin-bottom: 6px;
        font-size: 9.5px;
      }
      .mp-port-chip {
        background: #151f32;
        border: 1px solid #26354a;
        border-radius: 4px;
        padding: 1px 6px;
        color: #cbd5e1;
        font-family: monospace;
      }

      /* 라이트 모드 멀티-파워 UI 오버라이드 */
      :root[data-theme="light"] .mp-bar {
        background: linear-gradient(180deg, #ffffff, #f8fafc);
        border-color: #7dd3fc;
      }
      :root[data-theme="light"] .mp-badge {
        background: #e0f2fe;
        border-color: #7dd3fc;
        color: #0369a1;
      }
      :root[data-theme="light"] .mp-badge.warn {
        background: #fef3c7;
        border-color: #fcd34d;
        color: #b45309;
      }
      :root[data-theme="light"] .mp-btn {
        background: #ffffff;
        color: #1e293b;
        border-color: #cbd5e1;
      }
      :root[data-theme="light"] .mp-btn:hover {
        border-color: #0284c7;
        color: #0369a1;
      }
      :root[data-theme="light"] .mp-btn.primary {
        background: #0284c7;
        color: #ffffff;
        border-color: #0284c7;
      }
      :root[data-theme="light"] .mp-btn.primary:hover {
        background: #0369a1;
        border-color: #0369a1;
      }
      :root[data-theme="light"] .mp-btn.active {
        background: #e0f2fe;
        border-color: #0284c7;
        color: #0369a1;
      }
      :root[data-theme="light"] .mp-tabs {
        border-top-color: rgba(15, 23, 42, 0.1);
      }
      :root[data-theme="light"] .mp-tab {
        background: #f8fafc;
        border-color: #cbd5e1;
        color: #334155;
      }
      :root[data-theme="light"] .mp-tab:hover {
        border-color: #64748b;
        color: #0f172a;
      }
      :root[data-theme="light"] .mp-tab.active {
        background: #e0f2fe;
        border-color: #0284c7;
        color: #0f172a;
      }
      :root[data-theme="light"] .mp-tab.summary-tab.active {
        border-color: #16a34a;
        background: #dcfce7;
      }
      :root[data-theme="light"] .mp-pill {
        background: #e2e8f0;
        color: #334155;
      }
      :root[data-theme="light"] .mp-pill.ok { background: #dcfce7; color: #15803d; }
      :root[data-theme="light"] .mp-pill.warn { background: #fef3c7; color: #b45309; }
      :root[data-theme="light"] .mp-pill.err { background: #fee2e2; color: #b91c1c; }
      :root[data-theme="light"] .mp-pill.sig { background: #f3e8ff; color: #6b21a8; }
      :root[data-theme="light"] .mp-panel {
        background: #f8fafc;
        border-color: #cbd5e1;
      }
      :root[data-theme="light"] .mp-panel-head {
        color: #334155;
      }
      :root[data-theme="light"] .mp-table th {
        color: #334155;
        background: #e2e8f0;
      }
      :root[data-theme="light"] .mp-table th,
      :root[data-theme="light"] .mp-table td {
        border-bottom-color: #e2e8f0;
      }
      :root[data-theme="light"] .mp-table tr.is-active td {
        background: rgba(2, 132, 199, 0.08);
      }
      :root[data-theme="light"] .mp-table input[type="text"],
      :root[data-theme="light"] .mp-table select {
        background: #ffffff;
        border-color: #cbd5e1;
        color: #0f172a;
      }
      :root[data-theme="light"] .mp-mini-btn {
        background: #ffffff;
        border-color: #cbd5e1;
        color: #1e293b;
      }
      :root[data-theme="light"] .mp-mini-btn:hover {
        border-color: #0284c7;
        color: #0369a1;
      }
      :root[data-theme="light"] .mp-mini-btn.danger:hover {
        border-color: #dc2626;
        color: #dc2626;
      }
      :root[data-theme="light"] .mp-rail-tag {
        background: #e0f2fe;
        border-color: #7dd3fc;
        color: #0369a1;
      }
      :root[data-theme="light"] .mp-rdc-hint {
        background: #fef3c7;
        border-color: #fcd34d;
        color: #92400e;
      }
      :root[data-theme="light"] .mp-xtalk-banner {
        background: #f3e8ff;
        border-color: #d8b4fe;
        color: #581c87;
      }
      :root[data-theme="light"] details.marker-fold {
        border-color: #cbd5e1;
        background: #f8fafc;
      }
      :root[data-theme="light"] details.marker-fold > summary {
        color: #334155;
      }
      :root[data-theme="light"] details.marker-fold[open] > summary {
        color: #0f172a;
      }
      :root[data-theme="light"] .mp-progress {
        color: #0369a1;
      }
      :root[data-theme="light"] .mp-port-chip {
        background: #ffffff;
        border-color: #cbd5e1;
        color: #334155;
      }
    `;
    document.head.appendChild(style);
  }

  function createController(cfg) {
    injectStyles();
    const core = cfg.core;
    const isB = cfg.modelName === 'B' || cfg.modelName === 'b';
    const order = isB ? core.PARAM_ORDER_B : core.PARAM_ORDER_A;
    const otherTabKey = isB ? 'model-a' : 'model-b';
    const otherLabel = isB ? '모델 A' : '모델 B';

    const state = {
      active: false,
      filename: '',
      rawText: '',
      parsed: null,
      detection: null,
      rails: [],
      activeRailId: null,
      showBatchTable: true,
      showMapper: false,
      netlistExportMode: 'single',
      fitAllRunning: false,
      fitAllProgress: '',
      split2PortOffer: null, // 2포트 파일에서 독립 1포트 2개로 감지됐을 때 제안 데이터
    };

    const barEl = document.getElementById(cfg.barId || 'mpBar');
    const summaryEl = document.getElementById(cfg.summaryId || 'mpSummaryView');
    const mainGridEl = document.querySelector('.main-grid');
    let summaryHover = { x: -1, y: -1, inside: false };

    function defaultRailInputs(baseDefaults) {
      return {
        in_isink: (baseDefaults && baseDefaults.in_isink) || '10.0',
        in_vdrop: (baseDefaults && baseDefaults.in_vdrop) || '56.9',
        vrm_port_cond: 'open',
        in_lvrm: '0',
        lm_fit_lvrm: false,
        lm_fmin: '',
        lm_fmax: '',
        lm_use_phase: true,
        lm_wphase: '0.5',
        sim_vdc: (baseDefaults && baseDefaults.sim_vdc) || '1.2',
        sim_trise: (baseDefaults && baseDefaults.sim_trise) || '5',
        sim_cdie: (baseDefaults && baseDefaults.sim_cdie) || '100n',
        sim_isink: (baseDefaults && baseDefaults.in_isink) || '10.0',
        simIsinkManual: false,
        bounds: null,
        fixedMask: null,
      };
    }

    function getEnabledRails() {
      return state.rails.filter(r => r.enabled);
    }

    function getRailById(id) {
      return state.rails.find(r => r.id === id) || null;
    }

    function getActiveRail() {
      if (!state.active || state.activeRailId === '__summary__') return null;
      return getRailById(state.activeRailId) || getEnabledRails()[0] || state.rails[0] || null;
    }

    function formatPortPair(rail) {
      if (rail.mode === '2port' && rail.vrmPort !== null && rail.vrmPort !== undefined) {
        return `P${rail.vrmPort + 1}→P${rail.dutPort + 1}`;
      }
      return `P${(rail.dutPort || 0) + 1} (1P)`;
    }

    function computeRTotalOhm(rail) {
      const isink = core.parseSmartValue(rail.inputs.in_isink, 10.0, 'generic', false);
      const vdropMv = core.parseSmartValue(rail.inputs.in_vdrop, 56.9, 'generic', true);
      return (vdropMv * 1e-3) / Math.max(0.001, isink);
    }

    function buildRailRecord(rawRail, idx, defaults) {
      const rec = {
        id: rawRail.id || `rail_${Date.now()}_${idx}`,
        name: rawRail.name || `Power_${idx + 1}`,
        mode: rawRail.mode === '1port' ? '1port' : '2port',
        vrmPort: rawRail.mode === '1port' ? null : (rawRail.vrmPort !== undefined ? rawRail.vrmPort : 0),
        dutPort: rawRail.dutPort !== undefined ? rawRail.dutPort : 0,
        clusterPorts: (rawRail.clusterPorts || []).slice(),
        extraPorts: (rawRail.extraPorts || []).slice(),
        termination: rawRail.termination || 'open',
        portExtractMode: rawRail.portExtractMode || (rawRail.mode === '1port' ? 'z11' : 'two_port'),
        enabled: rawRail.enabled !== undefined ? Boolean(rawRail.enabled) : true,
        isSignalHint: Boolean(rawRail.isSignalHint),
        internalCoupling: rawRail.internalCoupling !== undefined ? rawRail.internalCoupling : 1,
        inputs: rawRail.inputs ? Object.assign(defaultRailInputs(defaults), rawRail.inputs) : defaultRailInputs(defaults),
        extracted: null,
        fitResult: null,
      };
      refreshRailExtraction(rec);
      return rec;
    }

    function refreshRailExtraction(rail) {
      if (!state.parsed || !rail) return;
      rail.extracted = core.extractRailCurve(state.parsed, rail);
    }

    // 현재 화면 폼 값을 활성 파워 레일 상태에 저장
    function saveActiveFormToRail() {
      const rail = getActiveRail();
      if (!rail) return;
      const snap = cfg.captureFormState();
      if (!snap) return;
      const prevIsink = rail.inputs.in_isink;
      Object.assign(rail.inputs, snap);
      if (snap.in_isink !== prevIsink && !rail.inputs.simIsinkManual) {
        rail.inputs.sim_isink = snap.in_isink;
      }
      if (snap.portExtractMode && rail.mode === '2port') {
        rail.portExtractMode = snap.portExtractMode;
      }
    }

    // 활성 파워 레일 상태를 화면 폼과 그래프에 적용
    function loadRailToView(rail, autoFitIfMissing) {
      if (!rail) return;
      if (!rail.extracted) refreshRailExtraction(rail);
      cfg.applyFormState(rail.inputs, rail);
      updateRailBadgesAndHints(rail);

      if (rail.fitResult) {
        cfg.restoreFittedRail(rail);
      } else if (autoFitIfMissing && rail.extracted && rail.extracted.points.length >= 3) {
        fitSingleRail(rail, false);
      } else {
        cfg.setRailCurveOnly(rail);
      }
    }

    // 카드 1 파워명 배지, DC 추정 힌트, 크로스토크 경고 업데이트
    function updateRailBadgesAndHints(rail) {
      const tag = document.getElementById('mpActiveRailTag');
      if (tag) {
        if (state.active && rail) {
          tag.textContent = `⚡ ${rail.name} (${formatPortPair(rail)})`;
          tag.classList.add('show');
        } else {
          tag.classList.remove('show');
        }
      }

      const hint = document.getElementById('mpRdcHint');
      if (hint) {
        const est = rail && rail.extracted ? rail.extracted.rTotalEst : null;
        if (state.active && rail && est !== null && isFinite(est)) {
          const isink = core.parseSmartValue(rail.inputs.in_isink, 10.0, 'generic', false);
          const estMv = est * isink * 1e3;
          hint.innerHTML = `
            <span>💡 S-파라미터 저주파 DC 저항 참고: <b>${(est * 1e3).toFixed(2)} mΩ</b> (${isink.toFixed(1)}A 기준 ΔV ≈ ${estMv.toFixed(1)} mV)</span>
            <button type="button" class="mp-mini-btn" id="btnApplyRdcEst">참고값 적용</button>
          `;
          hint.classList.add('show');
          const btn = document.getElementById('btnApplyRdcEst');
          if (btn) {
            btn.onclick = () => applyRdcEstimateToRail(rail);
          }
        } else {
          hint.classList.remove('show');
        }
      }

      const xtalk = document.getElementById('mpXtalkBanner');
      if (xtalk) {
        const mc = rail && rail.extracted ? rail.extracted.maxCrossCoupling : null;
        if (state.active && rail && mc && mc.ratio >= 0.1) {
          const pFrom = (state.parsed && state.parsed.portNames[mc.fromPort]) || `P${mc.fromPort + 1}`;
          const pTo = (state.parsed && state.parsed.portNames[mc.toPort]) || `P${mc.toPort + 1}`;
          xtalk.innerHTML = `ℹ️ <b>타 포트 상호 결합 참고</b>: 최대 |S| = <b>${(mc.ratio * 100).toFixed(1)}% (${mc.db.toFixed(1)} dB)</b> @ ${core.formatFreq(mc.freq)} (${escHtml(pFrom)} ↔ ${escHtml(pTo)}). 개별 RLC 모델에는 타 레일과의 상호 결합이 포함되지 않습니다.`;
          xtalk.classList.add('show');
        } else {
          xtalk.classList.remove('show');
        }
      }

      const expWrap = document.getElementById('mpNetlistModeWrap');
      if (expWrap) expWrap.style.display = state.active ? 'flex' : 'none';
      const expSel = document.getElementById('mpNetlistExportMode');
      if (expSel) expSel.value = state.netlistExportMode;
    }

    function applyRdcEstimateToRail(rail) {
      if (!rail || !rail.extracted || rail.extracted.rTotalEst === null) return;
      const isink = core.parseSmartValue(rail.inputs.in_isink, 10.0, 'generic', false);
      const estMv = rail.extracted.rTotalEst * isink * 1e3;
      rail.inputs.in_vdrop = estMv >= 100 ? estMv.toFixed(1) : estMv.toFixed(2);
      if (getActiveRail() === rail) {
        const vEl = document.getElementById('in_vdrop');
        if (vEl) vEl.value = rail.inputs.in_vdrop;
        fitSingleRail(rail, true);
      } else {
        fitSingleRail(rail, false);
      }
      renderBar();
    }

    // 단일 파워 레일 LM 피팅 실행
    function fitSingleRail(rail, showToast) {
      if (!rail) return null;
      if (!rail.extracted) refreshRailExtraction(rail);
      if (!rail.extracted || rail.extracted.points.length < 3) {
        rail.fitResult = null;
        if (getActiveRail() === rail) cfg.setRailCurveOnly(rail);
        renderBar();
        return null;
      }
      const res = cfg.runFitForRail(rail, showToast && getActiveRail() === rail);
      rail.fitResult = res;
      if (getActiveRail() === rail) {
        updateRailBadgesAndHints(rail);
      }
      renderBar();
      if (state.activeRailId === '__summary__') renderSummaryView();
      return res;
    }

    // 모든 활성 파워 비동기 순차 일괄 피팅
    function fitAllRails() {
      if (state.fitAllRunning || !state.active) return;
      saveActiveFormToRail();
      const targets = getEnabledRails();
      if (targets.length === 0) return;

      state.fitAllRunning = true;
      let idx = 0;
      const tStart = Date.now();
      const activeBefore = getActiveRail();

      function step() {
        if (idx >= targets.length) {
          state.fitAllRunning = false;
          state.fitAllProgress = `완료 (${targets.length}개 · ${Date.now() - tStart} ms)`;
          if (state.activeRailId === '__summary__') {
            renderBar();
            renderSummaryView();
          } else if (activeBefore && activeBefore.fitResult) {
            cfg.restoreFittedRail(activeBefore);
            updateRailBadgesAndHints(activeBefore);
            renderBar();
          } else {
            renderBar();
          }
          return;
        }
        const rail = targets[idx];
        state.fitAllProgress = `피팅 중 (${idx + 1}/${targets.length}): ${rail.name}...`;
        renderBar();
        setTimeout(() => {
          refreshRailExtraction(rail);
          fitSingleRail(rail, false);
          idx++;
          step();
        }, 16);
      }
      step();
    }

    // 다포트 Touchstone 로드 진입점
    function loadMultiPortText(filename, text, parsedPre, customPayload) {
      const m = /\.s(\d+)p$/i.exec(filename || '');
      const portsHint = m ? parseInt(m[1], 10) : 0;
      const parsed = parsedPre || core.parseTouchstoneMultiPort(text, { ports: portsHint });
      if (!parsed || parsed.ports < 1 || !parsed.points || parsed.points.length === 0) {
        return { ok: false, error: (parsed && parsed.error) || '유효한 다포트 Touchstone 데이터를 찾을 수 없습니다.' };
      }

      const detection = core.detectPowerRails(parsed);
      const defaults = cfg.getDefaultInputs ? cfg.getDefaultInputs() : {};

      state.active = true;
      state.filename = filename || 'multiport.snp';
      state.rawText = text;
      state.parsed = parsed;
      state.detection = detection;
      state.split2PortOffer = null;
      state.showBatchTable = true;
      state.showMapper = false;
      state.fitAllProgress = '';

      if (customPayload && Array.isArray(customPayload.rails) && customPayload.rails.length > 0) {
        state.rails = customPayload.rails.map((r, i) => buildRailRecord(r, i, defaults));
        state.netlistExportMode = customPayload.netlistExportMode || 'single';
      } else {
        state.rails = detection.rails.map((r, i) => buildRailRecord(r, i, defaults));
        state.netlistExportMode = 'single';
      }

      const firstEnabled = getEnabledRails()[0] || state.rails[0];
      state.activeRailId = (customPayload && customPayload.activeRailId && getRailById(customPayload.activeRailId))
        ? customPayload.activeRailId
        : (firstEnabled ? firstEnabled.id : null);

      setMarkerFold(false);
      showSummaryMode(false);
      renderBar();

      if (firstEnabled) {
        const cur = getActiveRail() || firstEnabled;
        loadRailToView(cur, true);
      }
      return { ok: true, parsed, rails: state.rails };
    }

    // 멀티-파워 모드 종료
    function clearMultiPort(silent) {
      state.active = false;
      state.filename = '';
      state.rawText = '';
      state.parsed = null;
      state.detection = null;
      state.rails = [];
      state.activeRailId = null;
      state.fitAllRunning = false;
      state.fitAllProgress = '';
      state.split2PortOffer = null;
      if (barEl) barEl.classList.remove('active');
      showSummaryMode(false);
      updateRailBadgesAndHints(null);
      setMarkerFold(true);
      if (!silent && cfg.onExitMultiPort) cfg.onExitMultiPort();
    }

    function setMarkerFold(open) {
      const fold = document.getElementById('marker_inputs_details');
      if (fold) fold.open = Boolean(open);
    }

    function showSummaryMode(isSummary) {
      if (summaryEl) summaryEl.classList.toggle('active', Boolean(isSummary));
      if (mainGridEl) mainGridEl.style.display = isSummary ? 'none' : '';
    }

    function selectRailTab(railId) {
      if (!state.active) return;
      if (state.activeRailId && state.activeRailId !== '__summary__') {
        saveActiveFormToRail();
      }
      state.activeRailId = railId;
      if (railId === '__summary__') {
        showSummaryMode(true);
        renderBar();
        renderSummaryView();
        return;
      }
      showSummaryMode(false);
      const rail = getRailById(railId);
      if (rail) loadRailToView(rail, true);
      renderBar();
    }

    // 같은 3포트 이상 클러스터의 여분 포트를 새 탭으로 분기
    function branchExtraPort(rail, extraPortIdx) {
      if (!rail || !state.parsed) return;
      saveActiveFormToRail();
      const extraName = state.parsed.portNames[extraPortIdx] || `P${extraPortIdx + 1}`;
      const shortTok = extraName.split(/[\s:]+/).pop() || `P${extraPortIdx + 1}`;
      const newName = `${rail.name}_${shortTok}`;
      const defaults = cfg.getDefaultInputs ? cfg.getDefaultInputs() : {};
      const cloned = buildRailRecord({
        id: `rail_${Date.now()}_${extraPortIdx}`,
        name: newName,
        mode: '2port',
        vrmPort: rail.vrmPort !== null ? rail.vrmPort : rail.dutPort,
        dutPort: extraPortIdx,
        clusterPorts: rail.clusterPorts,
        extraPorts: [],
        termination: rail.termination,
        portExtractMode: 'two_port',
        enabled: true,
        isSignalHint: false,
        inputs: Object.assign({}, rail.inputs),
      }, state.rails.length, defaults);
      rail.extraPorts = rail.extraPorts.filter(p => p !== extraPortIdx);
      state.rails.push(cloned);
      renderBar();
      selectRailTab(cloned.id);
    }

    // 현재 선택된 파워 또는 전체 합본 Netlist 문자열 반환
    function getNetlistText(modeOverride) {
      const mode = modeOverride || state.netlistExportMode || 'single';
      const activeRail = getActiveRail();
      if (mode === 'single') {
        if (!activeRail || !activeRail.fitResult) return '* 현재 파워의 피팅 결과가 없습니다.';
        return core.netlistMultiRail(cfg.modelName, [{
          name: activeRail.name,
          params: activeRail.fitResult.params,
          meta: {
            isinkDc: activeRail.fitResult.isinkDc,
            vdropMv: activeRail.fitResult.vdropMv,
            Lvrm: activeRail.fitResult.Lvrm,
            Cdie: core.parseSmartValue(activeRail.inputs.sim_cdie, 100e-9, 'generic', false),
          },
        }], { exportMode: 'single', sourceFile: state.filename });
      }
      const entries = getEnabledRails()
        .filter(r => r.fitResult && r.fitResult.params)
        .map(r => ({
          name: r.name,
          params: r.fitResult.params,
          meta: {
            isinkDc: r.fitResult.isinkDc,
            vdropMv: r.fitResult.vdropMv,
            Lvrm: r.fitResult.Lvrm,
            Cdie: core.parseSmartValue(r.inputs.sim_cdie, 100e-9, 'generic', false),
          },
        }));
      return core.netlistMultiRail(cfg.modelName, entries, {
        exportMode: mode,
        sourceFile: state.filename,
        wrapperName: isB ? 'PDN_PI_LADDER_ALL' : 'PDN_RLC_ALL',
      });
    }

    function getNetlistFilename(modeOverride) {
      const mode = modeOverride || state.netlistExportMode || 'single';
      const prefix = isB ? 'pdn_model_b' : 'pdn_model_a';
      if (mode === 'single') {
        const r = getActiveRail();
        const tag = r ? core.sanitizeSpiceName(r.name, 'rail').toLowerCase() : 'rail';
        return `${prefix}_${tag}.cir`;
      }
      return mode === 'bundle_wrapper' ? `${prefix}_all_wrapped.lib` : `${prefix}_all_rails.lib`;
    }

    // 허브(index.html)를 통해 모델 A <-> 모델 B 간 파일 및 매핑 상태 전달
    function transferToOtherModel() {
      if (!state.active || typeof window === 'undefined' || window.parent === window) return;
      saveActiveFormToRail();
      const payload = {
        filename: state.filename,
        rawText: state.rawText,
        activeRailId: state.activeRailId === '__summary__' ? null : state.activeRailId,
        netlistExportMode: state.netlistExportMode,
        rails: state.rails.map(r => ({
          id: r.id,
          name: r.name,
          mode: r.mode,
          vrmPort: r.vrmPort,
          dutPort: r.dutPort,
          clusterPorts: r.clusterPorts,
          extraPorts: r.extraPorts,
          termination: r.termination,
          portExtractMode: r.portExtractMode,
          enabled: r.enabled,
          isSignalHint: r.isSignalHint,
          internalCoupling: r.internalCoupling,
          // 모델 B(12파라미터) <-> 모델 A(10파라미터) 간 경계/고정 스키마가 다르므로 초기화
          inputs: Object.assign({}, r.inputs, { bounds: null, fixedMask: null }),
        })),
      };
      window.parent.postMessage({
        type: 'pdn-transfer-multipower',
        sourceTab: isB ? 'model-b' : 'model-a',
        targetTab: otherTabKey,
        payload,
      }, '*');
    }

    // 상단 멀티-파워 바 전체 렌더링
    function renderBar() {
      if (!barEl) return;
      if (!state.active || !state.parsed) {
        barEl.classList.remove('active');
        barEl.innerHTML = '';
        return;
      }
      barEl.classList.add('active');
      const p = state.parsed;
      const enabledRails = getEnabledRails();
      const fittedCount = enabledRails.filter(r => r.fitResult).length;
      const inIframe = typeof window !== 'undefined' && window.parent && window.parent !== window;

      let html = `
        <div class="mp-top">
          <div class="mp-meta">
            <span class="mp-badge">⚡ 멀티-파워 모드</span>
            <b style="color:var(--text);">${escHtml(state.filename)}</b>
            <span style="color:var(--text-muted);">${p.ports}-Port ${p.paramType} (${p.format}, v${p.version}, Z₀=${p.z0Nominal}Ω, ${p.points.length}pts)</span>
            <span class="mp-badge ${fittedCount === enabledRails.length && enabledRails.length > 0 ? '' : 'warn'}">파워 ${enabledRails.length}개 · 피팅 ${fittedCount}/${enabledRails.length}</span>
            ${state.fitAllProgress ? `<span class="mp-progress">${escHtml(state.fitAllProgress)}</span>` : ''}
          </div>
          <div class="mp-actions">
            <button type="button" class="mp-btn primary" id="mpBtnFitAll" ${state.fitAllRunning ? 'disabled' : ''}>🚀 전체 파워 일괄 피팅</button>
            <button type="button" class="mp-btn ${state.showBatchTable ? 'active' : ''}" id="mpBtnBatch">📝 IR Drop 일괄 입력</button>
            <button type="button" class="mp-btn ${state.showMapper ? 'active' : ''}" id="mpBtnMapper">⚙️ 포트 매핑 편집</button>
            ${inIframe ? `<button type="button" class="mp-btn" id="mpBtnTransfer" title="불러온 파일과 파워별 IR Drop/매핑 설정을 ${otherLabel} 탭으로 전달">↔ ${otherLabel}로 전달</button>` : ''}
            <button type="button" class="mp-btn" id="mpBtnClose">✕ 멀티-파워 해제</button>
          </div>
        </div>
        <div class="mp-tabs" role="tablist" aria-label="파워 레일 탭">
      `;

      enabledRails.forEach((rail, idx) => {
        const col = RAIL_COLORS[idx % RAIL_COLORS.length];
        const isAct = state.activeRailId === rail.id;
        let statusPill = '<span class="mp-pill">대기</span>';
        if (rail.fitResult) {
          const rms = rail.fitResult.rmsDb;
          const cls = rms < 0.5 ? 'ok' : (rms < 2.0 ? 'warn' : 'err');
          statusPill = `<span class="mp-pill ${cls}">${rms.toFixed(2)} dB</span>`;
        }
        const sigPill = rail.isSignalHint ? '<span class="mp-pill sig" title="신호선으로 추정되는 네트입니다. 매핑 편집에서 제외할 수 있습니다.">신호?</span>' : '';
        html += `
          <button type="button" class="mp-tab ${isAct ? 'active' : ''}" data-rail-tab="${escHtml(rail.id)}" role="tab" aria-selected="${isAct}">
            <span class="mp-dot" style="background:${col};"></span>
            <span>${escHtml(rail.name)}</span>
            <span class="mp-pill">${formatPortPair(rail)}</span>
            ${sigPill}
            ${statusPill}
          </button>
        `;
      });

      const isSum = state.activeRailId === '__summary__';
      html += `
          <button type="button" class="mp-tab summary-tab ${isSum ? 'active' : ''}" data-rail-tab="__summary__" role="tab" aria-selected="${isSum}">
            📊 전체 요약 &amp; 겹쳐보기
          </button>
        </div>
      `;

      // 접이식 패널 A: 파워별 IR Drop 일괄 입력표
      if (state.showBatchTable) {
        html += `
          <div class="mp-panel">
            <div class="mp-panel-head">
              <span><b>📝 파워별 IR Drop &amp; 전압 일괄 입력</b> — 각 파워의 부하 전류(I<sub>sink</sub>)와 DC 강하량(ΔV<sub>drop</sub>)을 한 표에서 연속 입력한 뒤 [전체 파워 일괄 피팅]을 실행하세요.</span>
              <button type="button" class="mp-mini-btn" id="mpBtnFoldBatch">▲ 접기</button>
            </div>
            <table class="mp-table">
              <thead>
                <tr>
                  <th>파워</th>
                  <th>포트</th>
                  <th>인가 전류 I<sub>sink</sub> (A)</th>
                  <th>전압 강하 ΔV<sub>drop</sub> (mV)</th>
                  <th>직산 R<sub>total</sub></th>
                  <th>S-param DC 참고</th>
                  <th>과도 V<sub>dc</sub> (V)</th>
                  <th>피팅 상태</th>
                </tr>
              </thead>
              <tbody>
        `;
        enabledRails.forEach((rail, idx) => {
          const col = railColor(idx);
          const isAct = state.activeRailId === rail.id;
          const rTot = computeRTotalOhm(rail);
          const est = rail.extracted ? rail.extracted.rTotalEst : null;
          const estCell = (est !== null && isFinite(est))
            ? `<span style="color:var(--yellow); font-family:monospace;">${(est * 1e3).toFixed(2)} mΩ</span> <button type="button" class="mp-mini-btn" data-apply-est="${escHtml(rail.id)}">적용</button>`
            : '<span style="color:var(--text-muted);">-</span>';
          const fitCell = rail.fitResult
            ? `<span style="color:${rail.fitResult.rmsDb < 0.5 ? 'var(--green)' : (rail.fitResult.rmsDb < 2 ? 'var(--yellow)' : 'var(--red)')}; font-weight:700; font-family:monospace;">${rail.fitResult.rmsDb.toFixed(3)} dB</span>`
            : '<span style="color:var(--text-muted);">대기</span>';
          html += `
            <tr class="${isAct ? 'is-active' : ''}">
              <td>
                <button type="button" class="mp-mini-btn" data-jump-rail="${escHtml(rail.id)}" style="border-color:${col}; color:var(--text);">
                  <span class="mp-dot" style="display:inline-block; background:${col}; margin-right:4px;"></span>${escHtml(rail.name)}
                </button>
              </td>
              <td style="font-family:monospace; color:var(--text-muted);">${formatPortPair(rail)}</td>
              <td><input type="text" class="mp-num" data-batch-field="in_isink" data-rail-id="${escHtml(rail.id)}" value="${escHtml(rail.inputs.in_isink)}"></td>
              <td><input type="text" class="mp-num" data-batch-field="in_vdrop" data-rail-id="${escHtml(rail.id)}" value="${escHtml(rail.inputs.in_vdrop)}"></td>
              <td style="font-family:monospace; color:var(--green); font-weight:700;" data-rtotal-cell="${escHtml(rail.id)}">${(rTot * 1e3).toFixed(2)} mΩ</td>
              <td>${estCell}</td>
              <td><input type="text" class="mp-num" data-batch-field="sim_vdc" data-rail-id="${escHtml(rail.id)}" value="${escHtml(rail.inputs.sim_vdc)}"></td>
              <td>${fitCell} <button type="button" class="mp-mini-btn" data-fit-one="${escHtml(rail.id)}">피팅</button></td>
            </tr>
          `;
        });
        html += '</tbody></table></div>';
      }

      // 접이식 패널 B: 포트 / 파워 매핑 편집기
      if (state.showMapper) {
        const portOpts = p.portNames.map((nm, i) => `<option value="${i}">P${i + 1}: ${escHtml(nm)}</option>`).join('');
        html += `
          <div class="mp-panel">
            <div class="mp-panel-head">
              <span><b>⚙️ 포트 / 파워 레일 매핑 편집기</b> — 자동 인식 결과를 확인하거나 포트 배정·VRM↔DUT 방향·타 포트 종단(Open/Short/50Ω)을 수정합니다.</span>
              <div style="display:flex; gap:5px;">
                <button type="button" class="mp-mini-btn" id="mpBtnAddRail">+ 파워 추가</button>
                <button type="button" class="mp-mini-btn" id="mpBtnRedetect">🔄 자동 재감지</button>
                <button type="button" class="mp-mini-btn" id="mpBtnFoldMapper">▲ 닫기</button>
              </div>
            </div>
            <div class="mp-port-chips">
              ${p.portNames.map((nm, i) => `<span class="mp-port-chip">P${i + 1}: ${escHtml(nm)}</span>`).join('')}
            </div>
            <table class="mp-table">
              <thead>
                <tr>
                  <th>사용</th>
                  <th>파워명</th>
                  <th>구성</th>
                  <th>Port 1 (VRM)</th>
                  <th>스왑</th>
                  <th>Port 2 (DUT)</th>
                  <th>추출 모드</th>
                  <th>타 포트 종단</th>
                  <th>관리</th>
                </tr>
              </thead>
              <tbody>
        `;
        state.rails.forEach((rail) => {
          const is2P = rail.mode === '2port';
          const vrmOpts = p.portNames.map((nm, i) => `<option value="${i}" ${rail.vrmPort === i ? 'selected' : ''}>P${i + 1}: ${escHtml(nm)}</option>`).join('');
          const dutOpts = p.portNames.map((nm, i) => `<option value="${i}" ${rail.dutPort === i ? 'selected' : ''}>P${i + 1}: ${escHtml(nm)}</option>`).join('');
          const extraBtns = (rail.extraPorts || []).map(ep =>
            `<button type="button" class="mp-mini-btn" data-branch-rail="${escHtml(rail.id)}" data-branch-port="${ep}" title="같은 레일의 추가 포트 P${ep + 1}를 별도 탭으로 분기">+ P${ep + 1} 분기</button>`
          ).join(' ');
          html += `
            <tr>
              <td style="text-align:center;"><input type="checkbox" data-map-field="enabled" data-rail-id="${escHtml(rail.id)}" ${rail.enabled ? 'checked' : ''}></td>
              <td><input type="text" class="mp-name" data-map-field="name" data-rail-id="${escHtml(rail.id)}" value="${escHtml(rail.name)}"></td>
              <td>
                <select data-map-field="mode" data-rail-id="${escHtml(rail.id)}">
                  <option value="2port" ${is2P ? 'selected' : ''}>2-Port</option>
                  <option value="1port" ${!is2P ? 'selected' : ''}>1-Port</option>
                </select>
              </td>
              <td>
                ${is2P
                  ? `<select data-map-field="vrmPort" data-rail-id="${escHtml(rail.id)}">${vrmOpts}</select>`
                  : '<span style="color:#64748b;">(없음)</span>'}
              </td>
              <td style="text-align:center;">
                ${is2P ? `<button type="button" class="mp-mini-btn" data-swap-rail="${escHtml(rail.id)}" title="VRM과 DUT 포트 교환">⇄</button>` : '-'}
              </td>
              <td><select data-map-field="dutPort" data-rail-id="${escHtml(rail.id)}">${dutOpts}</select></td>
              <td>
                ${is2P ? `
                  <select data-map-field="portExtractMode" data-rail-id="${escHtml(rail.id)}">
                    <option value="two_port" ${rail.portExtractMode === 'two_port' ? 'selected' : ''}>★ 2-Port 전체</option>
                    <option value="z22" ${rail.portExtractMode === 'z22' ? 'selected' : ''}>Z22 (DUT)</option>
                    <option value="z11" ${rail.portExtractMode === 'z11' ? 'selected' : ''}>Z11 (VRM)</option>
                    <option value="shunt_s21" ${rail.portExtractMode === 'shunt_s21' ? 'selected' : ''}>Shunt-Thru S21</option>
                    <option value="series_y21" ${rail.portExtractMode === 'series_y21' ? 'selected' : ''}>Series -1/Y21</option>
                  </select>
                ` : '<span style="color:#94a3b8; font-family:monospace;">Z11 (1P)</span>'}
              </td>
              <td>
                <select data-map-field="termination" data-rail-id="${escHtml(rail.id)}">
                  <option value="open" ${rail.termination === 'open' ? 'selected' : ''}>개방 (Open)</option>
                  <option value="short" ${rail.termination === 'short' ? 'selected' : ''}>단락 (Short)</option>
                  <option value="matched" ${rail.termination === 'matched' ? 'selected' : ''}>50Ω 종단</option>
                </select>
              </td>
              <td>
                ${extraBtns}
                ${state.rails.length > 1 ? `<button type="button" class="mp-mini-btn danger" data-del-rail="${escHtml(rail.id)}">✕</button>` : ''}
              </td>
            </tr>
          `;
        });
        html += `</tbody></table></div>`;
        void portOpts;
      }

      barEl.innerHTML = html;
      bindBarEvents();
    }

    function bindBarEvents() {
      if (!barEl) return;
      const on = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
      on('mpBtnFitAll', fitAllRails);
      on('mpBtnBatch', () => { state.showBatchTable = !state.showBatchTable; renderBar(); });
      on('mpBtnFoldBatch', () => { state.showBatchTable = false; renderBar(); });
      on('mpBtnMapper', () => { state.showMapper = !state.showMapper; renderBar(); });
      on('mpBtnFoldMapper', () => { state.showMapper = false; renderBar(); });
      on('mpBtnTransfer', transferToOtherModel);
      on('mpBtnClose', () => clearMultiPort(false));

      on('mpBtnAddRail', () => {
        if (!state.parsed) return;
        saveActiveFormToRail();
        const defaults = cfg.getDefaultInputs ? cfg.getDefaultInputs() : {};
        const n = state.parsed.ports;
        const rec = buildRailRecord({
          id: `rail_${Date.now()}`,
          name: `Power_${state.rails.length + 1}`,
          mode: n >= 2 ? '2port' : '1port',
          vrmPort: n >= 2 ? 0 : null,
          dutPort: n >= 2 ? Math.min(1, n - 1) : 0,
          clusterPorts: [],
          extraPorts: [],
          termination: 'open',
          portExtractMode: n >= 2 ? 'two_port' : 'z11',
          enabled: true,
        }, state.rails.length, defaults);
        state.rails.push(rec);
        renderBar();
      });

      on('mpBtnRedetect', () => {
        if (!state.parsed) return;
        const det = core.detectPowerRails(state.parsed);
        const defaults = cfg.getDefaultInputs ? cfg.getDefaultInputs() : {};
        state.detection = det;
        state.rails = det.rails.map((r, i) => buildRailRecord(r, i, defaults));
        const first = getEnabledRails()[0] || state.rails[0];
        state.activeRailId = first ? first.id : null;
        showSummaryMode(false);
        renderBar();
        if (first) loadRailToView(first, true);
      });

      barEl.querySelectorAll('[data-rail-tab]').forEach(btn => {
        btn.addEventListener('click', () => selectRailTab(btn.getAttribute('data-rail-tab')));
      });

      barEl.querySelectorAll('[data-jump-rail]').forEach(btn => {
        btn.addEventListener('click', () => selectRailTab(btn.getAttribute('data-jump-rail')));
      });

      barEl.querySelectorAll('[data-fit-one]').forEach(btn => {
        btn.addEventListener('click', () => {
          const rail = getRailById(btn.getAttribute('data-fit-one'));
          if (rail) {
            if (getActiveRail() === rail) saveActiveFormToRail();
            fitSingleRail(rail, true);
          }
        });
      });

      barEl.querySelectorAll('[data-apply-est]').forEach(btn => {
        btn.addEventListener('click', () => {
          const rail = getRailById(btn.getAttribute('data-apply-est'));
          if (rail) applyRdcEstimateToRail(rail);
        });
      });

      // 일괄 입력표 input 실시간 동기화
      barEl.querySelectorAll('[data-batch-field]').forEach(inp => {
        inp.addEventListener('input', () => {
          const rail = getRailById(inp.getAttribute('data-rail-id'));
          const field = inp.getAttribute('data-batch-field');
          if (!rail) return;
          rail.inputs[field] = inp.value;
          if (field === 'in_isink' && !rail.inputs.simIsinkManual) {
            rail.inputs.sim_isink = inp.value;
          }
          const rCell = barEl.querySelector(`[data-rtotal-cell="${CSS.escape(rail.id)}"]`);
          if (rCell) rCell.textContent = `${(computeRTotalOhm(rail) * 1e3).toFixed(2)} mΩ`;
          // 현재 보고 있는 탭이면 카드 1/과도 탭 폼에도 실시간 동기화
          if (getActiveRail() === rail) {
            const targetEl = document.getElementById(field);
            if (targetEl && targetEl.value !== inp.value) targetEl.value = inp.value;
            if (field === 'in_isink' && !rail.inputs.simIsinkManual) {
              cfg.syncTransientIsink(inp.value);
            }
            if (cfg.onBatchInputForActiveRail) cfg.onBatchInputForActiveRail(field);
          }
        });
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            const rail = getRailById(inp.getAttribute('data-rail-id'));
            if (rail) {
              if (getActiveRail() === rail) saveActiveFormToRail();
              fitSingleRail(rail, true);
            }
          }
        });
      });

      // 매핑 편집기 이벤트
      barEl.querySelectorAll('[data-map-field]').forEach(el => {
        const ev = el.tagName === 'INPUT' && el.type === 'text' ? 'change' : 'change';
        el.addEventListener(ev, () => {
          const rail = getRailById(el.getAttribute('data-rail-id'));
          const field = el.getAttribute('data-map-field');
          if (!rail) return;
          const prevActiveId = state.activeRailId;
          if (field === 'enabled') {
            rail.enabled = el.checked;
            if (!rail.enabled && state.activeRailId === rail.id) {
              const next = getEnabledRails()[0];
              state.activeRailId = next ? next.id : '__summary__';
            }
          } else if (field === 'name') {
            rail.name = el.value.trim() || rail.name;
          } else if (field === 'mode') {
            rail.mode = el.value;
            if (rail.mode === '1port') {
              rail.vrmPort = null;
              rail.portExtractMode = 'z11';
            } else {
              if (rail.vrmPort === null || rail.vrmPort === rail.dutPort) {
                rail.vrmPort = rail.dutPort === 0 ? Math.min(1, state.parsed.ports - 1) : 0;
              }
              rail.portExtractMode = 'two_port';
            }
            rail.fitResult = null;
            refreshRailExtraction(rail);
          } else if (field === 'vrmPort' || field === 'dutPort') {
            rail[field] = parseInt(el.value, 10);
            rail.fitResult = null;
            refreshRailExtraction(rail);
          } else if (field === 'portExtractMode' || field === 'termination') {
            rail[field] = el.value;
            rail.fitResult = null;
            refreshRailExtraction(rail);
          }
          renderBar();
          if (state.activeRailId === '__summary__') {
            showSummaryMode(true);
            renderSummaryView();
          } else if (state.activeRailId !== prevActiveId) {
            const act = getActiveRail();
            showSummaryMode(false);
            if (act) loadRailToView(act, true);
          } else if (getActiveRail() === rail) {
            loadRailToView(rail, true);
          }
        });
      });

      barEl.querySelectorAll('[data-swap-rail]').forEach(btn => {
        btn.addEventListener('click', () => {
          const rail = getRailById(btn.getAttribute('data-swap-rail'));
          if (!rail || rail.mode !== '2port') return;
          const tmp = rail.vrmPort;
          rail.vrmPort = rail.dutPort;
          rail.dutPort = tmp;
          rail.fitResult = null;
          refreshRailExtraction(rail);
          renderBar();
          if (getActiveRail() === rail) loadRailToView(rail, true);
        });
      });

      barEl.querySelectorAll('[data-branch-rail]').forEach(btn => {
        btn.addEventListener('click', () => {
          const rail = getRailById(btn.getAttribute('data-branch-rail'));
          const ep = parseInt(btn.getAttribute('data-branch-port'), 10);
          if (rail && !isNaN(ep)) branchExtraPort(rail, ep);
        });
      });

      barEl.querySelectorAll('[data-del-rail]').forEach(btn => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-del-rail');
          if (state.rails.length <= 1) return;
          state.rails = state.rails.filter(r => r.id !== id);
          if (state.activeRailId === id) {
            const next = getEnabledRails()[0] || state.rails[0];
            state.activeRailId = next ? next.id : '__summary__';
          }
          renderBar();
          if (state.activeRailId === '__summary__') {
            showSummaryMode(true);
            renderSummaryView();
          } else if (state.activeRailId) {
            showSummaryMode(false);
            loadRailToView(getRailById(state.activeRailId), true);
          }
        });
      });
    }

    // 전체 요약 & |Z(f)| 겹쳐보기 뷰 렌더링
    function renderSummaryView() {
      if (!summaryEl || !state.active) return;
      const enabledRails = getEnabledRails();
      const fittedRails = enabledRails.filter(r => r.fitResult && r.fitResult.params);
      const sumNetMode = state.netlistExportMode === 'single' ? 'bundle' : state.netlistExportMode;
      const sumNetText = getNetlistText(sumNetMode);

      let tableRows = '';
      enabledRails.forEach((rail, idx) => {
        const col = RAIL_COLORS[idx % RAIL_COLORS.length];
        const f = rail.fitResult;
        const p = f ? f.params : null;
        const rTot = f ? (isB ? f.R_total : f.Rdc) : computeRTotalOhm(rail);
        const rmsHtml = f
          ? `<span style="color:${f.rmsDb < 0.5 ? 'var(--green)' : (f.rmsDb < 2 ? 'var(--yellow)' : 'var(--red)')}; font-weight:700;">${f.rmsDb.toFixed(3)} dB</span>`
          : '<span style="color:var(--text-muted);">미피팅</span>';
        const idHtml = f && f.identifiability
          ? (f.identifiability.unidentifiableList.length === 0
            ? '<span style="color:var(--green);">식별 가능</span>'
            : `<span style="color:var(--yellow);">주의 (${f.identifiability.unidentifiableList.length})</span>`)
          : '-';
        tableRows += `
          <tr>
            <td><span class="mp-dot" style="display:inline-block; background:${railColor(idx)}; margin-right:5px;"></span><b>${escHtml(rail.name)}</b></td>
            <td style="font-family:monospace;">${formatPortPair(rail)}</td>
            <td style="font-family:monospace; color:var(--green);">${(rTot * 1e3).toFixed(2)}</td>
            <td style="font-family:monospace;">${p ? (p.C_bulk * 1e6).toFixed(0) : '-'}</td>
            ${isB ? `<td style="font-family:monospace; color:var(--yellow);">${p ? (p.R_plane * 1e3).toFixed(2) : '-'}</td>` : ''}
            ${isB ? `<td style="font-family:monospace; color:var(--yellow);">${p ? (p.L_plane * 1e12).toFixed(1) : '-'}</td>` : ''}
            <td style="font-family:monospace; color:var(--accent);">${p ? (p.C_m1 * 1e6).toFixed(1) : '-'}</td>
            <td style="font-family:monospace; color:var(--purple);">${p ? (p.C_m2 * 1e6).toFixed(1) : '-'}</td>
            ${isB ? `<td style="font-family:monospace; color:var(--orange);">${p ? (p.L_dut * 1e12).toFixed(1) : '-'}</td>` : ''}
            <td style="font-family:monospace;">${rmsHtml}</td>
            <td>${idHtml}</td>
            <td><button type="button" class="mp-mini-btn" data-sum-open="${escHtml(rail.id)}">상세</button></td>
          </tr>
        `;
      });

      summaryEl.innerHTML = `
        <div class="card">
          <h2>
            <span>📊 멀티-파워 전체 모델링 요약 비교표 (${fittedRails.length}/${enabledRails.length} 완료)</span>
            <div class="btn-row">
              <button type="button" class="btn-sm" id="mpBtnCopyTsv">📋 엑셀/TSV 표 복사</button>
              <button type="button" class="btn-sm" id="mpBtnSumFitAll" ${state.fitAllRunning ? 'disabled' : ''}>🚀 미피팅 포함 일괄 피팅</button>
            </div>
          </h2>
          <div style="overflow-x:auto;">
            <table class="mp-table">
              <thead>
                <tr>
                  <th>파워</th>
                  <th>포트</th>
                  <th>R<sub>total</sub> (mΩ)</th>
                  <th>저주파 C<sub>bulk</sub> (μF)</th>
                  ${isB ? '<th>R<sub>plane</sub> (mΩ)</th><th>L<sub>plane</sub> (pH)</th>' : ''}
                  <th>중주파 C<sub>m1</sub> (μF)</th>
                  <th>고주파 C<sub>m2</sub> (μF)</th>
                  ${isB ? '<th>L<sub>dut</sub> (pH)</th>' : ''}
                  <th>LM RMS</th>
                  <th>식별성</th>
                  <th>이동</th>
                </tr>
              </thead>
              <tbody>${tableRows}</tbody>
            </table>
          </div>
        </div>

        <div class="mp-summary-grid">
          <div class="card">
            <h2>📈 전체 파워 |Z(f)| 겹쳐보기 비교 (색상 실선: 추출 RLC 모델 · 밝은 점선: 원본 측정 데이터)</h2>
            <canvas id="mpOverlayCanvas" width="700" height="320" style="width:100%; height:320px;"></canvas>
            <div style="display:flex; flex-wrap:wrap; gap:10px; margin-top:6px; font-size:10.5px;">
              ${enabledRails.map((r, i) => `<span style="color:${railColor(i)}; font-weight:600;">― ${escHtml(r.name)} (${formatPortPair(r)})</span>`).join('')}
            </div>
          </div>

          <div class="card">
            <h2>
              <span>📦 통합 LTspice / SPICE Netlist 내보내기</span>
              <div class="btn-row">
                <select id="mpSumNetMode" class="unit-select" style="font-size:10.5px;">
                  <option value="bundle" ${sumNetMode === 'bundle' ? 'selected' : ''}>전체 파워 합본 (.subckt 모음)</option>
                  <option value="bundle_wrapper" ${sumNetMode === 'bundle_wrapper' ? 'selected' : ''}>전체 합본 + 최상위 통합 래퍼</option>
                </select>
                <button type="button" class="btn-sm" id="mpBtnSumCopyNet">📋 복사</button>
                <button type="button" class="btn-sm" id="mpBtnSumSaveNet">💾 .lib 저장</button>
              </div>
            </h2>
            <pre id="mpSumNetOut" style="max-height:315px;">${escHtml(sumNetText)}</pre>
          </div>
        </div>
      `;

      // 요약 뷰 이벤트 바인딩
      summaryEl.querySelectorAll('[data-sum-open]').forEach(btn => {
        btn.addEventListener('click', () => selectRailTab(btn.getAttribute('data-sum-open')));
      });
      const btnFitAll = document.getElementById('mpBtnSumFitAll');
      if (btnFitAll) btnFitAll.addEventListener('click', fitAllRails);
      const btnTsv = document.getElementById('mpBtnCopyTsv');
      if (btnTsv) {
        btnTsv.addEventListener('click', () => {
          const cols = isB
            ? ['Power', 'Ports', 'R_total_mOhm', 'R_dc_mOhm', 'C_bulk_uF', 'R_bulk_mOhm', 'L_bulk_nH', 'R_plane_mOhm', 'L_plane_pH', 'C_m1_uF', 'R_m1_mOhm', 'L_m1_pH', 'C_m2_uF', 'R_m2_mOhm', 'L_m2_pH', 'L_dut_pH', 'RMS_dB']
            : ['Power', 'Ports', 'R_dc_mOhm', 'C_bulk_uF', 'R_bulk_mOhm', 'L_bulk_nH', 'C_m1_uF', 'R_m1_mOhm', 'L_m1_pH', 'C_m2_uF', 'R_m2_mOhm', 'L_m2_pH', 'RMS_dB'];
          const lines = [cols.join('\t')];
          enabledRails.forEach(r => {
            const f = r.fitResult;
            if (!f || !f.params) return;
            const p = f.params;
            const vals = isB
              ? [r.name, formatPortPair(r), (f.R_total * 1e3).toFixed(3), (f.R_dc_series * 1e3).toFixed(3), (p.C_bulk * 1e6).toFixed(2), (p.R_bulk * 1e3).toFixed(3), (p.L_bulk * 1e9).toFixed(3), (p.R_plane * 1e3).toFixed(3), (p.L_plane * 1e12).toFixed(2), (p.C_m1 * 1e6).toFixed(2), (p.R_m1 * 1e3).toFixed(3), (p.L_m1 * 1e12).toFixed(2), (p.C_m2 * 1e6).toFixed(2), (p.R_m2 * 1e3).toFixed(3), (p.L_m2 * 1e12).toFixed(2), (p.L_dut * 1e12).toFixed(2), f.rmsDb.toFixed(4)]
              : [r.name, formatPortPair(r), (f.Rdc * 1e3).toFixed(3), (p.C_bulk * 1e6).toFixed(2), (p.R_bulk * 1e3).toFixed(3), (p.L_bulk * 1e9).toFixed(3), (p.C_m1 * 1e6).toFixed(2), (p.R_m1 * 1e3).toFixed(3), (p.L_m1 * 1e12).toFixed(2), (p.C_m2 * 1e6).toFixed(2), (p.R_m2 * 1e3).toFixed(3), (p.L_m2 * 1e12).toFixed(2), f.rmsDb.toFixed(4)];
            lines.push(vals.join('\t'));
          });
          copyTextWithFeedback(lines.join('\n'), btnTsv);
        });
      }
      const modeSel = document.getElementById('mpSumNetMode');
      if (modeSel) {
        modeSel.addEventListener('change', () => {
          state.netlistExportMode = modeSel.value;
          const out = document.getElementById('mpSumNetOut');
          if (out) out.textContent = getNetlistText(modeSel.value);
        });
      }
      const btnCopyNet = document.getElementById('mpBtnSumCopyNet');
      if (btnCopyNet) {
        btnCopyNet.addEventListener('click', () => {
          const out = document.getElementById('mpSumNetOut');
          if (out) copyTextWithFeedback(out.textContent, btnCopyNet);
        });
      }
      const btnSaveNet = document.getElementById('mpBtnSumSaveNet');
      if (btnSaveNet) {
        btnSaveNet.addEventListener('click', () => {
          const m = modeSel ? modeSel.value : 'bundle';
          downloadAsciiFile(getNetlistText(m), getNetlistFilename(m));
        });
      }

      drawOverlayCanvas(enabledRails);
    }

    function drawOverlayCanvas(rails) {
      const canvas = document.getElementById('mpOverlayCanvas');
      if (!canvas) return;
      const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) ? window.devicePixelRatio : 1;
      const rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : { width: 700, height: 320 };
      const W = Math.max(200, Math.round(rect.width || 700));
      const H = Math.max(200, Math.round(rect.height || 320));
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const render = () => {
        ctx.clearRect(0, 0, W, H);
        let fMin = 10, fMax = 1e9, minZ = Infinity, maxZ = 0;
        for (const r of rails) {
          if (r.extracted && r.extracted.points.length) {
            const pts = r.extracted.points;
            if (pts[0].f > 0) fMin = Math.min(fMin, pts[0].f);
            if (pts[pts.length - 1].f > fMax) fMax = pts[pts.length - 1].f;
            for (const pt of pts) {
              if (pt.mag > 0) {
                if (pt.mag < minZ) minZ = pt.mag;
                if (pt.mag > maxZ) maxZ = pt.mag;
              }
            }
          }
        }
        const logFmin = Math.floor(Math.log10(Math.max(1, fMin)));
        const logFmax = Math.ceil(Math.log10(Math.max(1e6, fMax)));
        const logZmin = isFinite(minZ) ? Math.min(-3.5, Math.floor(Math.log10(minZ) - 0.25)) : -3.5;
        const logZmax = maxZ > 0 ? Math.max(0.5, Math.ceil(Math.log10(maxZ) + 0.25)) : 1.0;

        const leftPad = 48, rightPad = 18, topPad = 18, bottomPad = 26;
        const plotW = W - leftPad - rightPad;
        const plotH = H - topPad - bottomPad;
        const getX = (f) => leftPad + (Math.log10(Math.max(1, f)) - logFmin) / Math.max(1, logFmax - logFmin) * plotW;
        const getY = (z) => {
          const lz = Math.max(logZmin, Math.min(logZmax, Math.log10(Math.max(1e-8, z))));
          return (topPad + plotH) - (lz - logZmin) / Math.max(0.5, logZmax - logZmin) * plotH;
        };
        const getF = (x) => Math.pow(10, logFmin + ((x - leftPad) / plotW) * (logFmax - logFmin));

        // 그리드
        const light = isLightTheme();
        ctx.strokeStyle = light ? '#cbd5e1' : '#26354a'; ctx.lineWidth = 1;
        ctx.fillStyle = light ? '#334155' : '#64748b'; ctx.font = '9px monospace';
        for (let e = logFmin; e <= logFmax; e++) {
          const x = getX(Math.pow(10, e));
          ctx.beginPath(); ctx.moveTo(x, topPad); ctx.lineTo(x, topPad + plotH); ctx.stroke();
          ctx.fillText('1E' + e, x - 9, topPad + plotH + 14);
        }
        for (let e = Math.floor(logZmin); e <= Math.ceil(logZmax); e++) {
          const zt = Math.pow(10, e);
          const y = getY(zt);
          ctx.beginPath(); ctx.moveTo(leftPad, y); ctx.lineTo(leftPad + plotW, y); ctx.stroke();
          const lbl = zt < 0.1 ? (zt * 1000).toFixed(zt < 0.001 ? 2 : 0) + 'm' : zt.toPrecision(1);
          ctx.fillText(lbl, 6, y + 3);
        }
        ctx.strokeStyle = light ? '#94a3b8' : '#475569'; ctx.strokeRect(leftPad, topPad, plotW, plotH);

        // 각 파워 곡선 그리기 (모델 실선을 먼저 그린 뒤 원본 측정 점선을 위에 겹쳐 정합 가시성 확보)
        rails.forEach((rail, idx) => {
          const col = railColor(idx);
          if (rail.fitResult && rail.fitResult.evaluateZ) {
            ctx.strokeStyle = col;
            ctx.lineWidth = 2.6;
            ctx.beginPath();
            let first = true;
            for (let px = leftPad; px <= leftPad + plotW; px += 2) {
              const zm = rail.fitResult.evaluateZ(getF(px));
              const py = getY(zm);
              if (first) { ctx.moveTo(px, py); first = false; } else ctx.lineTo(px, py);
            }
            ctx.stroke();
          }
          if (rail.extracted && rail.extracted.points.length > 1) {
            ctx.save();
            ctx.strokeStyle = light ? '#1e293b' : '#f8fafc';
            ctx.globalAlpha = 0.72;
            ctx.lineWidth = 1.5;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            rail.extracted.points.forEach((pt, i) => {
              const px = getX(pt.f), py = getY(pt.mag);
              if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
            });
            ctx.stroke();
            ctx.restore();
          }
        });

        // 호버 툴팁
        if (summaryHover.inside && summaryHover.x >= leftPad && summaryHover.x <= leftPad + plotW && summaryHover.y >= topPad && summaryHover.y <= topPad + plotH) {
          const curF = getF(summaryHover.x);
          ctx.strokeStyle = light ? 'rgba(51,65,85,0.45)' : 'rgba(148,163,184,0.45)';
          ctx.setLineDash([3, 3]);
          ctx.beginPath(); ctx.moveTo(summaryHover.x, topPad); ctx.lineTo(summaryHover.x, topPad + plotH); ctx.stroke();
          ctx.setLineDash([]);
          const tipItems = [{ text: `주파수: ${core.formatFreq(curF)}`, color: light ? '#0369a1' : '#38bdf8' }];
          rails.forEach((r, idx) => {
            if (r.fitResult && r.fitResult.evaluateZ) {
              tipItems.push({
                text: `${r.name}: ${core.formatOhm(r.fitResult.evaluateZ(curF))}`,
                color: railColor(idx),
              });
            }
          });
          ctx.font = '10px monospace';
          let mw = 0;
          for (const item of tipItems) mw = Math.max(mw, ctx.measureText(item.text).width);
          const tw = mw + 16, th = tipItems.length * 14 + 8;
          let tx = summaryHover.x + 10, ty = summaryHover.y - th - 6;
          if (tx + tw > leftPad + plotW) tx = summaryHover.x - tw - 10;
          if (ty < topPad) ty = summaryHover.y + 10;
          ctx.fillStyle = light ? 'rgba(255, 255, 255, 0.96)' : 'rgba(15, 23, 42, 0.95)';
          ctx.strokeStyle = light ? '#0284c7' : '#38bdf8';
          ctx.lineWidth = 1.2;
          ctx.fillRect(tx, ty, tw, th);
          ctx.strokeRect(tx, ty, tw, th);
          tipItems.forEach((item, i) => {
            ctx.fillStyle = item.color;
            ctx.fillText(item.text, tx + 8, ty + 13 + i * 14);
          });
        }
      };

      canvas.onmousemove = (e) => {
        const r = canvas.getBoundingClientRect();
        summaryHover.x = e.clientX - r.left;
        summaryHover.y = e.clientY - r.top;
        summaryHover.inside = true;
        render();
      };
      canvas.onmouseleave = () => {
        summaryHover.inside = false;
        render();
      };
      render();
    }

    function copyTextWithFeedback(text, btn) {
      const done = () => {
        if (!btn) return;
        const prev = btn.textContent;
        btn.textContent = '✅ 복사됨';
        setTimeout(() => { btn.textContent = prev; }, 1200);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
      } else {
        fallbackCopy(text, done);
      }
    }

    function fallbackCopy(text, onDone) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        onDone();
      } catch (_e) {}
    }

    function downloadAsciiFile(text, filename) {
      const blob = new Blob([text], { type: 'text/plain;charset=ascii' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }

    // 허브(index.html)로부터 전달된 멀티-파워 데이터 수신 리스너
    if (typeof window !== 'undefined') {
      window.addEventListener('message', (e) => {
        const msg = e && e.data;
        if (!msg || msg.type !== 'pdn-receive-multipower' || !msg.payload) return;
        const pl = msg.payload;
        if (pl.rawText) {
          loadMultiPortText(pl.filename || 'transferred.snp', pl.rawText, null, pl);
        }
      });
    }

    // 개별 카드에서 입력 변경 시 상단 일괄표와 동기화하기 위한 훅
    function onActiveFormChanged(fieldId, value) {
      if (!state.active) return;
      const rail = getActiveRail();
      if (!rail) return;
      if (fieldId === 'sim_isink_slider' || fieldId === 'sim_isink_input') {
        rail.inputs.sim_isink = String(value);
        rail.inputs.simIsinkManual = true;
        return;
      }
      if (fieldId in rail.inputs) {
        rail.inputs[fieldId] = value;
        if (fieldId === 'in_isink' && !rail.inputs.simIsinkManual) {
          rail.inputs.sim_isink = String(value);
          cfg.syncTransientIsink(value);
        }
      }
      if (state.showBatchTable && barEl) {
        const inp = barEl.querySelector(`[data-batch-field="${CSS.escape(fieldId)}"][data-rail-id="${CSS.escape(rail.id)}"]`);
        if (inp && inp.value !== String(value)) inp.value = String(value);
        const rCell = barEl.querySelector(`[data-rtotal-cell="${CSS.escape(rail.id)}"]`);
        if (rCell) rCell.textContent = `${(computeRTotalOhm(rail) * 1e3).toFixed(2)} mΩ`;
      }
      if (fieldId === 'in_isink') updateRailBadgesAndHints(rail);
    }

    function setNetlistExportMode(mode) {
      state.netlistExportMode = mode || 'single';
    }

    function refreshTheme() {
      if (!state.active) return;
      renderBar();
      if (state.activeRailId === '__summary__') {
        renderSummaryView();
      }
    }

    return {
      state,
      loadMultiPortText,
      clearMultiPort,
      getActiveRail,
      getEnabledRails,
      saveActiveFormToRail,
      fitSingleRail,
      fitAllRails,
      selectRailTab,
      branchExtraPort,
      applyRdcEstimateToRail,
      refreshRailExtraction,
      updateRailBadgesAndHints,
      onActiveFormChanged,
      getNetlistText,
      getNetlistFilename,
      setNetlistExportMode,
      setMarkerFold,
      renderBar,
      refreshTheme,
      formatPortPair,
    };
  }

  const PDNMultiPower = { createController, RAIL_COLORS };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PDNMultiPower;
  } else {
    root.PDNMultiPower = PDNMultiPower;
  }
})(typeof window !== 'undefined' ? window : globalThis);
