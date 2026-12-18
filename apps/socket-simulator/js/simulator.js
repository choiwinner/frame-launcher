/**
 * Socket Simulator - 메인 시뮬레이션 로직
 * - Latch(Dial) / HeatSink 모드 전환 및 실시간 물리 연산
 * - Three.js 3D 뷰 & 2D 단면도 전환 지원 (3D 로드 실패 시 2D 자동 폴백)
 * - 슬라이더/수치 입력, 레시피, HUD 범례, 다이얼 게이지 동기화
 */
import { CanvasRenderer } from './canvas-renderer.js?v=7';
import { RUBBER_RECIPES, OFFSET_RECIPES, MPGA_RECIPES } from './recipes.js?v=3';

const THEME_STORAGE_KEY = 'frame_launcher_theme';

const LEGEND_DATA = {
    Latch: {
        title: '다이얼식 소켓 범례',
        formula: '내부 공간(Space) = Dial + Dial Offset',
        items: [
            { color: '#1b5e20', name: 'PCB', desc: '바닥 인쇄회로기판' },
            { color: '#f59e0b', name: 'Rubber Socket', desc: '탄성 러버 소켓 핀' },
            { color: '#2563eb', name: 'MPGA Socket', desc: '테스트 대상 소켓 패키지' },
            { color: '#cbd5e1', name: 'Metal Lid', desc: 'ㄷ자 메탈 프레임 덮개' },
            { color: '#94a3b8', name: 'Pusher', desc: '디바이스 가압 블록' },
            { color: '#f97316', name: 'Dial Knob', desc: '가압 깊이 조절 다이얼' }
        ]
    },
    HeatSink: {
        title: 'HeatSink 소켓 범례',
        formula: '목표치 = Guide + Insert + Groove',
        items: [
            { color: '#1b5e20', name: 'PCB', desc: '바닥 인쇄회로기판' },
            { color: '#f59e0b', name: 'Rubber Socket', desc: '탄성 러버 소켓 핀' },
            { color: '#2563eb', name: 'MPGA Socket', desc: '테스트 대상 소켓 패키지' },
            { color: '#334155', name: 'Socket Guide', desc: '외곽 정렬 가이드 프레임' },
            { color: '#14b8a6', name: 'Insert', desc: '높이 조절 인서트 블록' },
            { color: '#94a3b8', name: 'Heat Sink', desc: '방열핀 및 가압 홈 구조' }
        ]
    }
};

class SocketSimulator {
    constructor() {
        this.currentMode = 'Latch';
        this.viewMode = '2d'; // 초기 기본 뷰: '2d' ('2d' | '3d')
        this.theme = this._readSavedTheme();
        this.threeRenderer = null;

        // Latch 모드 변수
        this.latchVars = {
            s_max: 0.55, s_hard: 0.40,
            d_h: 10.0, dial_val: 10.0, dial_offset: 0.40
        };

        // HeatSink 모드 변수
        this.heatsinkVars = {
            s_max: 0.55, s_hard: 0.40,
            d_h: 10.0, g_h: 4.5, i_h: 5.0, h_g: 0.9
        };

        // 슬라이더 범위 정의
        this.latchRanges = {
            s_max: [0.1, 1.5], s_hard: [0.2, 1.3],
            d_h: [8.0, 12.0], dial_val: [8.0, 11.4], dial_offset: [0.0, 2.0]
        };

        this.heatsinkRanges = {
            s_max: [0.1, 1.5], s_hard: [0.2, 1.3],
            d_h: [8.0, 12.0], g_h: [3.0, 6.0], i_h: [3.0, 6.0], h_g: [0.0, 3.0]
        };

        // DOM 참조
        this.latchPanel = document.getElementById('latch-panel');
        this.heatsinkPanel = document.getElementById('heatsink-panel');
        this.btnLatch = document.getElementById('btn-latch');
        this.btnHeatSink = document.getElementById('btn-heatsink');

        this.threeContainer = document.getElementById('three-container');
        this.canvas2d = document.getElementById('sim-canvas');
        this.btnView3d = document.getElementById('btn-view-3d');
        this.btnView2d = document.getElementById('btn-view-2d');
        this.btnThemeToggle = document.getElementById('btn-theme-toggle');
        this.threeControls = document.getElementById('three-controls');
        this.viewportHint = document.getElementById('viewport-hint');

        this.dialGaugeHud = document.getElementById('dial-gauge-hud');
        this.dialNeedle = document.getElementById('dial-needle');
        this.hudDialVal = document.getElementById('hud-dial-val');
        this.hudSpaceVal = document.getElementById('hud-space-val');
        this.dimensionHud = document.getElementById('dimension-hud');

        // Rubber Socket 압축량 고정 HUD 요소
        this.compHud = document.getElementById('compression-hud');
        this.hudCompStatus = document.getElementById('hud-comp-status');
        this.hudCompVal = document.getElementById('hud-comp-val');
        this.hudCompMax = document.getElementById('hud-comp-max');
        this.hudCompFill = document.getElementById('hud-comp-fill');
        this.hudCompHeight = document.getElementById('hud-comp-height');
        this.hudCompPct = document.getElementById('hud-comp-pct');
        this.hudCompAlert = document.getElementById('hud-comp-alert');

        // 2D Canvas 렌더러 (항상 준비)
        this.canvasRenderer = new CanvasRenderer(this.canvas2d);

        this.init();
    }

    async init() {
        this._buildDialTicks();
        this.applyTheme(this.theme, false);

        // 모드 전환 버튼
        this.btnLatch.addEventListener('click', () => this.switchMode('Latch'));
        this.btnHeatSink.addEventListener('click', () => this.switchMode('HeatSink'));

        // 뷰포트 3D / 2D 전환 및 컨트롤
        this._bindViewportControls();

        // 범례 접기/펼치기
        this._bindLegendToggle();

        // 슬라이더/입력 바인딩
        this.bindInputs('latch', this.latchVars, this.latchRanges);
        this.bindInputs('heatsink', this.heatsinkVars, this.heatsinkRanges);

        // 레시피 바인딩
        this.bindRecipes();

        // 2D 캔버스 리사이즈 콜백
        this.canvasRenderer.setOnResize(() => {
            if (this.viewMode === '2d') this.updateSimulation();
        });

        // 초기 2D 렌더링을 즉시 표시 (초기 설정: 2D)
        this.switchMode('Latch');
        this.setViewMode('2d');

        // Three.js 3D 렌더러는 백그라운드로 미리 준비 (3D 버튼 클릭 시 즉시 전환)
        this._initThreeRenderer();
    }

    async _initThreeRenderer() {
        try {
            const { ThreeRenderer } = await import('./three-renderer.js?v=6');
            this.threeRenderer = new ThreeRenderer(this.threeContainer);
            if (typeof this.threeRenderer.setTheme === 'function') {
                this.threeRenderer.setTheme(this.theme);
            }
            // 사용자가 로딩 도중 이미 3D 모드를 선택했다면 즉시 반영
            if (this.viewMode === '3d') {
                this.setViewMode('3d');
            }
        } catch (err) {
            console.warn('Three.js 3D 초기화 실패, 2D 단면도 모드로 유지합니다:', err);
            this.btnView3d.disabled = true;
            this.btnView3d.textContent = '🧊 3D 불가 (WebGL 확인)';
            this.btnView3d.title = `3D 초기화 실패: ${err?.message || err}`;
            this.setViewMode('2d');
        }
    }

    _buildDialTicks() {
        const ticksGroup = document.getElementById('dial-ticks');
        if (!ticksGroup) return;
        const svgNS = 'http://www.w3.org/2000/svg';
        for (let deg = 0; deg < 360; deg += 30) {
            const rad = ((deg - 90) * Math.PI) / 180;
            const isMajor = deg % 90 === 0;
            const r1 = isMajor ? 36 : 39;
            const r2 = 44;
            const line = document.createElementNS(svgNS, 'line');
            line.setAttribute('x1', String(60 + r1 * Math.cos(rad)));
            line.setAttribute('y1', String(60 + r1 * Math.sin(rad)));
            line.setAttribute('x2', String(60 + r2 * Math.cos(rad)));
            line.setAttribute('y2', String(60 + r2 * Math.sin(rad)));
            line.setAttribute('class', isMajor ? 'dial-tick dial-tick-major' : 'dial-tick');
            ticksGroup.appendChild(line);
        }
    }

    _readSavedTheme() {
        try {
            return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
        } catch {
            return 'dark';
        }
    }

    applyTheme(theme, persist = true) {
        this.theme = theme === 'light' ? 'light' : 'dark';
        document.documentElement.dataset.theme = this.theme;
        if (this.btnThemeToggle) {
            this.btnThemeToggle.textContent = this.theme === 'light' ? '🌙 다크' : '☀️ 라이트';
        }
        if (this.canvasRenderer && typeof this.canvasRenderer.setTheme === 'function') {
            this.canvasRenderer.setTheme(this.theme);
        }
        if (this.threeRenderer && typeof this.threeRenderer.setTheme === 'function') {
            this.threeRenderer.setTheme(this.theme);
        }
        if (persist) {
            try { localStorage.setItem(THEME_STORAGE_KEY, this.theme); } catch { /* 무시 */ }
            try { window.parent?.postMessage({ type: 'frame-launcher-theme', theme: this.theme }, '*'); } catch { /* 무시 */ }
        }
        // 2D 단면도 색상 즉시 반영
        if (this.canvas2d) {
            this.updateSimulation();
        }
    }

    _bindViewportControls() {
        if (this.btnThemeToggle) {
            this.btnThemeToggle.addEventListener('click', () => {
                this.applyTheme(this.theme === 'light' ? 'dark' : 'light', true);
            });
        }
        window.addEventListener('storage', (e) => {
            if (e.key === THEME_STORAGE_KEY && (e.newValue === 'light' || e.newValue === 'dark')) {
                this.applyTheme(e.newValue, false);
            }
        });
        window.addEventListener('message', (e) => {
            const msg = e && e.data;
            if (msg && msg.type === 'frame-launcher-theme' && (msg.theme === 'light' || msg.theme === 'dark')) {
                this.applyTheme(msg.theme, false);
            }
        });

        this.btnView3d.addEventListener('click', () => {
            if (this.threeRenderer) {
                this.setViewMode('3d');
            } else {
                this.viewMode = '3d';
            }
        });
        this.btnView2d.addEventListener('click', () => this.setViewMode('2d'));

        // 3D 표시 방식 버튼 (단면 / 투시 / 전체)
        document.querySelectorAll('[data-style]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (!this.threeRenderer) return;
                document.querySelectorAll('[data-style]').forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                this.threeRenderer.setViewStyle(btn.dataset.style);
            });
        });

        // 3D 카메라 프리셋 버튼 (입체 / 정면 / 측면 / 상단)
        document.querySelectorAll('[data-camera]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (!this.threeRenderer) return;
                document.querySelectorAll('[data-camera]').forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                this.threeRenderer.setCameraPreset(btn.dataset.camera);
            });
        });
    }

    _bindLegendToggle() {
        const toggleBtn = document.getElementById('legend-toggle');
        const body = document.getElementById('legend-body');
        if (!toggleBtn || !body) return;

        toggleBtn.addEventListener('click', () => {
            const isHidden = body.hidden;
            body.hidden = !isHidden;
            toggleBtn.textContent = isHidden ? '−' : '+';
            toggleBtn.setAttribute('aria-expanded', String(isHidden));
        });
    }

    setViewMode(mode) {
        this.viewMode = mode;
        const is3D = mode === '3d' && Boolean(this.threeRenderer);

        this.threeContainer.hidden = !is3D;
        this.canvas2d.hidden = is3D;
        this.threeControls.hidden = !is3D;
        this.viewportHint.hidden = !is3D;

        this.btnView3d.classList.toggle('active', is3D);
        this.btnView2d.classList.toggle('active', !is3D);

        if (is3D) {
            // hidden 해제 직후 실제 컨테이너 크기에 맞춰 리사이즈
            this.threeRenderer.resize();
            requestAnimationFrame(() => this.threeRenderer.resize());
        } else {
            this.canvasRenderer.resizeCanvas();
        }
        this.updateSimulation();
    }

    /**
     * 슬라이더 진행률 스타일 업데이트
     */
    _updateSliderTrack(slider) {
        const min = parseFloat(slider.min);
        const max = parseFloat(slider.max);
        const val = parseFloat(slider.value);
        const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
        slider.style.setProperty('--progress', `${Math.max(0, Math.min(100, pct))}%`);
    }

    bindInputs(prefix, vars, ranges) {
        Object.keys(vars).forEach((key) => {
            const slider = document.getElementById(`${prefix}-slider-${key}`);
            const input = document.getElementById(`${prefix}-input-${key}`);
            if (!slider || !input) return;

            const [min, max] = ranges[key];
            const step = key === 'dial_val' ? 0.05 : 0.01;

            slider.min = min;
            slider.max = max;
            slider.step = step;
            slider.value = vars[key];
            this._updateSliderTrack(slider);

            input.min = min;
            input.max = max;
            input.step = step;
            input.value = vars[key].toFixed(2);

            slider.addEventListener('input', () => {
                let val = parseFloat(slider.value);
                val = this.snapValue(val, key);
                val = Math.max(min, Math.min(max, val));
                vars[key] = val;
                input.value = val.toFixed(2);
                this._updateSliderTrack(slider);
                this.updateSimulation();
            });

            const syncFromInput = () => {
                let val = parseFloat(input.value);
                if (isNaN(val)) val = vars[key];
                val = this.snapValue(val, key);
                val = Math.max(min, Math.min(max, val));
                vars[key] = val;
                slider.value = val;
                input.value = val.toFixed(2);
                this._updateSliderTrack(slider);
                this.updateSimulation();
            };

            input.addEventListener('change', syncFromInput);
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    syncFromInput();
                }
            });
        });
    }

    bindRecipes() {
        const rubberL = document.getElementById('recipe-rubber-latch');
        if (rubberL) {
            rubberL.addEventListener('change', () => {
                this.applyRubberRecipe('latch', rubberL.value, this.latchVars);
            });
        }

        const offsetL = document.getElementById('recipe-offset-latch');
        if (offsetL) {
            offsetL.addEventListener('change', () => {
                this.applyOffsetRecipe(offsetL.value, this.latchVars);
            });
        }

        const mpgaL = document.getElementById('recipe-mpga-latch');
        if (mpgaL) {
            mpgaL.addEventListener('change', () => {
                this.applyMpgaRecipe('latch', mpgaL.value, this.latchVars);
            });
        }

        const rubberH = document.getElementById('recipe-rubber-heatsink');
        if (rubberH) {
            rubberH.addEventListener('change', () => {
                this.applyRubberRecipe('heatsink', rubberH.value, this.heatsinkVars);
            });
        }

        const mpgaH = document.getElementById('recipe-mpga-heatsink');
        if (mpgaH) {
            mpgaH.addEventListener('change', () => {
                this.applyMpgaRecipe('heatsink', mpgaH.value, this.heatsinkVars);
            });
        }
    }

    applyRubberRecipe(prefix, recipeName, vars) {
        const recipe = RUBBER_RECIPES[recipeName];
        const sMaxSlider = document.getElementById(`${prefix}-slider-s_max`);
        const sMaxInput = document.getElementById(`${prefix}-input-s_max`);
        const sHardSlider = document.getElementById(`${prefix}-slider-s_hard`);
        const sHardInput = document.getElementById(`${prefix}-input-s_hard`);

        if (recipe) {
            vars.s_max = recipe.s_max;
            vars.s_hard = recipe.s_hard;
            this.setInputState(sMaxSlider, sMaxInput, true, vars.s_max);
            this.setInputState(sHardSlider, sHardInput, true, vars.s_hard);
        } else {
            this.setInputState(sMaxSlider, sMaxInput, false, vars.s_max);
            this.setInputState(sHardSlider, sHardInput, false, vars.s_hard);
        }
        this.updateSimulation();
    }

    applyOffsetRecipe(recipeName, vars) {
        const recipe = OFFSET_RECIPES[recipeName];
        const slider = document.getElementById('latch-slider-dial_offset');
        const input = document.getElementById('latch-input-dial_offset');

        if (recipe) {
            vars.dial_offset = recipe.dial_offset;
            this.setInputState(slider, input, true, vars.dial_offset);
        } else {
            this.setInputState(slider, input, false, vars.dial_offset);
        }
        this.updateSimulation();
    }

    applyMpgaRecipe(prefix, recipeName, vars) {
        const recipe = MPGA_RECIPES[recipeName];
        const slider = document.getElementById(`${prefix}-slider-d_h`);
        const input = document.getElementById(`${prefix}-input-d_h`);

        if (recipe) {
            vars.d_h = recipe.d_h;
            this.setInputState(slider, input, true, vars.d_h);
        } else {
            this.setInputState(slider, input, false, vars.d_h);
        }
        this.updateSimulation();
    }

    setInputState(slider, input, disabled, value) {
        if (slider) {
            slider.disabled = disabled;
            slider.value = value;
            this._updateSliderTrack(slider);
        }
        if (input) {
            input.disabled = disabled;
            input.value = value.toFixed(2);
        }
    }

    snapValue(val, key) {
        if (key === 'dial_val') {
            return Math.round(val * 20) / 20;
        }
        return Math.round(val * 100) / 100;
    }

    /**
     * 우측 상단 범례 HUD 업데이트
     */
    renderLegend(mode) {
        const data = LEGEND_DATA[mode];
        if (!data) return;

        document.getElementById('legend-title').textContent = data.title;
        document.getElementById('legend-formula').textContent = data.formula;

        const list = document.getElementById('legend-list');
        list.innerHTML = data.items
            .map(
                (item) => `
                <li class="legend-item">
                    <span class="legend-swatch" style="background:${item.color};"></span>
                    <div class="legend-text">
                        <span class="legend-name">${item.name}</span>
                        <span class="legend-desc">${item.desc}</span>
                    </div>
                </li>`
            )
            .join('');
    }

    switchMode(mode) {
        this.currentMode = mode;
        const isLatch = mode === 'Latch';

        document.body.classList.toggle('mode-heatsink', !isLatch);
        this.latchPanel.style.display = isLatch ? 'flex' : 'none';
        this.heatsinkPanel.style.display = isLatch ? 'none' : 'flex';
        this.btnLatch.classList.toggle('active', isLatch);
        this.btnHeatSink.classList.toggle('active', !isLatch);
        this.btnLatch.setAttribute('aria-selected', String(isLatch));
        this.btnHeatSink.setAttribute('aria-selected', String(!isLatch));

        this.dialGaugeHud.hidden = !isLatch;
        this.renderLegend(mode);
        this.updateSimulation();
    }

    updateSimulation() {
        if (this.currentMode === 'Latch') {
            this.updateLatch();
        } else {
            this.updateHeatSink();
        }
    }

    /**
     * 상태 평가 공통 계산
     */
    _evaluateContact(targetVal, s_max, s_hard, d_h) {
        const val1 = s_hard + d_h;
        const s_initial_stack = s_max + d_h;

        let status, bannerClass, comp_len, short_len, device_crushed, socket_val;

        if (targetVal < val1 - 1e-5) {
            status = 'Fail (Over-compressed)';
            bannerClass = 'status-fail';
            comp_len = Math.max(0, s_max - s_hard);
            short_len = val1 - targetVal;
            device_crushed = true;
            socket_val = s_hard;
        } else if (targetVal >= s_initial_stack - 1e-5) {
            status = 'Fail (No Contact)';
            bannerClass = 'status-nocontact';
            comp_len = 0;
            short_len = targetVal - s_initial_stack;
            device_crushed = false;
            socket_val = s_max;
        } else if (Math.abs(val1 - targetVal) < 1e-5) {
            status = 'Pass';
            bannerClass = 'status-pass';
            comp_len = s_initial_stack - targetVal;
            short_len = 0;
            device_crushed = false;
            socket_val = targetVal - d_h;
        } else {
            const remaining = targetVal - val1;
            status = `조건부 Pass (${remaining.toFixed(2)}mm 부족)`;
            bannerClass = 'status-cond';
            comp_len = s_initial_stack - targetVal;
            short_len = 0;
            device_crushed = false;
            socket_val = targetVal - d_h;
        }

        const maxComp = Math.max(0.01, s_max - s_hard);
        const compPct = Math.max(0, Math.min(100, (comp_len / maxComp) * 100));

        return {
            val1,
            s_max,
            s_hard,
            maxComp,
            s_initial_stack,
            status,
            bannerClass,
            comp_len,
            compPct,
            short_len,
            device_crushed,
            socket_val,
            heatsink_val: targetVal
        };
    }

    /**
     * 뷰포트 좌측 하단 Rubber Socket 압축량 고정 HUD 업데이트 (Latch / HeatSink 공통)
     */
    _updateCompressionHud(evalRes) {
        if (!this.compHud) return;

        this.compHud.className = `compression-hud ${evalRes.bannerClass}`;

        // 짧은 상태 배지 라벨
        let shortStatus = 'Pass';
        if (evalRes.bannerClass === 'status-fail') shortStatus = 'Over-compressed';
        else if (evalRes.bannerClass === 'status-nocontact') shortStatus = 'No Contact';
        else if (evalRes.bannerClass === 'status-cond') shortStatus = '조건부 Pass';
        this.hudCompStatus.textContent = shortStatus;

        this.hudCompVal.innerHTML = `${evalRes.comp_len.toFixed(2)} <small>mm</small>`;
        const maxCompDisplay = Math.max(0, evalRes.s_max - evalRes.s_hard);
        this.hudCompMax.textContent = `최대 ${maxCompDisplay.toFixed(2)} mm`;
        this.hudCompFill.style.width = `${evalRes.compPct}%`;
        this.hudCompHeight.textContent = `현재 높이 ${evalRes.socket_val.toFixed(2)} mm`;
        this.hudCompPct.textContent = `${Math.round(evalRes.compPct)}%`;

        if (evalRes.device_crushed) {
            this.hudCompFill.style.background = 'linear-gradient(90deg, #f97316, #ef4444)';
            this.hudCompAlert.hidden = false;
            this.hudCompAlert.className = 'comp-hud-alert alert-crushed';
            this.hudCompAlert.textContent = `⚠ Crushed 간섭: ${evalRes.short_len.toFixed(2)} mm`;
        } else if (evalRes.heatsink_val >= evalRes.s_initial_stack - 1e-5) {
            this.hudCompFill.style.background = '#64748b';
            this.hudCompAlert.hidden = false;
            this.hudCompAlert.className = 'comp-hud-alert alert-gap';
            this.hudCompAlert.textContent = `⚠ 비접촉 간격(Gap): ${evalRes.short_len.toFixed(2)} mm`;
        } else {
            this.hudCompFill.style.background = 'linear-gradient(90deg, #f59e0b, #22c55e)';
            this.hudCompAlert.hidden = true;
            this.hudCompAlert.textContent = '';
        }
    }

    _updateResultUI(prefix, evalRes) {
        const banner = document.getElementById(`${prefix}-status-banner`);
        const statusEl = document.getElementById(`${prefix}-res-status`);
        const compFill = document.getElementById(`${prefix}-comp-fill`);
        const gapEl = document.getElementById(`${prefix}-res-gap`);

        banner.className = `status-banner ${evalRes.bannerClass}`;
        statusEl.textContent = evalRes.status;
        document.getElementById(`${prefix}-res-compression`).textContent = `${evalRes.comp_len.toFixed(2)} mm`;
        compFill.style.width = `${evalRes.compPct}%`;

        if (evalRes.device_crushed) {
            compFill.style.background = 'linear-gradient(90deg, #f97316, #ef4444)';
            gapEl.hidden = false;
            gapEl.className = 'alert-box alert-crushed';
            gapEl.textContent = `⚠ MPGA Socket 간섭량 (Crushed): ${evalRes.short_len.toFixed(2)} mm`;
        } else if (evalRes.heatsink_val >= evalRes.s_initial_stack - 1e-5) {
            compFill.style.background = '#64748b';
            gapEl.hidden = false;
            gapEl.className = 'alert-box alert-gap';
            gapEl.textContent = `⚠ 접촉 미달 간격 (Gap): ${evalRes.short_len.toFixed(2)} mm`;
        } else {
            compFill.style.background = 'linear-gradient(90deg, #f59e0b, #22c55e)';
            gapEl.hidden = true;
            gapEl.textContent = '';
        }

        // 좌측 하단 핵심 압축량 HUD 동기화 (Latch / HeatSink 공통)
        this._updateCompressionHud(evalRes);
    }

    _updateDimensionHud(limitLabel, limitVal, targetLabel, targetVal, evalRes) {
        const chips = [
            `<span class="dim-chip dim-chip-limit"><span class="dim-dot"></span>${limitLabel} <strong>${limitVal.toFixed(2)} mm</strong></span>`,
            `<span class="dim-chip dim-chip-space"><span class="dim-dot"></span>${targetLabel} <strong>${targetVal.toFixed(2)} mm</strong></span>`
        ];

        if (evalRes.device_crushed) {
            chips.push(`<span class="dim-chip dim-chip-warn"><span class="dim-dot"></span>Crushed <strong>${evalRes.short_len.toFixed(2)} mm</strong></span>`);
        } else if (evalRes.heatsink_val >= evalRes.s_initial_stack - 1e-5) {
            chips.push(`<span class="dim-chip dim-chip-gap"><span class="dim-dot"></span>Gap <strong>${evalRes.short_len.toFixed(2)} mm</strong></span>`);
        }

        this.dimensionHud.innerHTML = chips.join('');
    }

    updateLatch() {
        const { s_max, s_hard, d_h, dial_val, dial_offset } = this.latchVars;
        const space = dial_val + dial_offset;
        const evalRes = this._evaluateContact(space, s_max, s_hard, d_h);

        // 좌측 결과 카드 업데이트
        document.getElementById('latch-res-space').textContent = `${space.toFixed(2)} mm`;
        document.getElementById('latch-res-val1').textContent = `${evalRes.val1.toFixed(2)} mm`;
        this._updateResultUI('latch', evalRes);

        // 좌측 하단 다이얼 게이지 HUD 업데이트
        const deg = ((dial_val - 8.0) / (11.0 - 8.0)) * 360;
        this.dialNeedle.setAttribute('transform', `rotate(${deg} 60 60)`);
        this.hudDialVal.textContent = `${dial_val.toFixed(2)} mm`;
        this.hudSpaceVal.textContent = `Space ${space.toFixed(2)} mm`;

        // 하단 치수 HUD 업데이트
        this._updateDimensionHud('Limit', evalRes.val1, 'Space', space, evalRes);

        const renderParams = {
            s_max, s_hard, d_h, dial_val, dial_offset,
            space,
            val1: evalRes.val1,
            socket_val: evalRes.socket_val,
            heatsink_val: evalRes.heatsink_val,
            device_crushed: evalRes.device_crushed,
            status: evalRes.status,
            short_len: evalRes.short_len,
            comp_len: evalRes.comp_len
        };

        if (this.viewMode === '3d' && this.threeRenderer) {
            this.threeRenderer.renderLatch(renderParams);
        } else {
            this.canvasRenderer.renderLatch(renderParams);
        }
    }

    updateHeatSink() {
        const { s_max, s_hard, d_h, g_h, i_h, h_g } = this.heatsinkVars;
        const val2 = g_h + i_h + h_g;
        const evalRes = this._evaluateContact(val2, s_max, s_hard, d_h);

        // 좌측 결과 카드 업데이트
        document.getElementById('heatsink-res-val1').textContent = `${evalRes.val1.toFixed(2)} mm`;
        document.getElementById('heatsink-res-val2').textContent = `${val2.toFixed(2)} mm`;
        this._updateResultUI('heatsink', evalRes);

        // 하단 치수 HUD 업데이트
        this._updateDimensionHud('Limit', evalRes.val1, 'Target', val2, evalRes);

        const renderParams = {
            s_max, s_hard, d_h, g_h, i_h, h_g,
            val1: evalRes.val1,
            val2,
            socket_val: evalRes.socket_val,
            heatsink_val: evalRes.heatsink_val,
            device_crushed: evalRes.device_crushed,
            status: evalRes.status,
            short_len: evalRes.short_len,
            comp_len: evalRes.comp_len
        };

        if (this.viewMode === '3d' && this.threeRenderer) {
            this.threeRenderer.renderHeatSink(renderParams);
        } else {
            this.canvasRenderer.renderHeatSink(renderParams);
        }
    }
}

document.addEventListener('DOMContentLoaded', () => {
    new SocketSimulator();
});
