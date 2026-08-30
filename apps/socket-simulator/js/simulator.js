/**
 * Socket Simulator - 메인 시뮬레이션 로직
 * - Tkinter SocketSimulationTotalApp 클래스를 JS로 변환
 * - 슬라이더/수치 입력 바인딩
 * - 연산 로직 및 상태 업데이트
 */
import { CanvasRenderer } from './canvas-renderer.js';
import { RUBBER_RECIPES, OFFSET_RECIPES, MPGA_RECIPES } from './recipes.js';

class SocketSimulator {
    constructor() {
        this.currentMode = 'Latch';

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

        // Canvas 렌더러
        const canvas = document.getElementById('sim-canvas');
        this.renderer = new CanvasRenderer(canvas);

        this.init();
    }

    init() {
        // 모드 전환 버튼
        this.btnLatch.addEventListener('click', () => this.switchMode('Latch'));
        this.btnHeatSink.addEventListener('click', () => this.switchMode('HeatSink'));

        // 슬라이더/입력 바인딩 (Latch 모드)
        this.bindInputs('latch', this.latchVars, this.latchRanges);

        // 슬라이더/입력 바인딩 (HeatSink 모드)
        this.bindInputs('heatsink', this.heatsinkVars, this.heatsinkRanges);

        // 레시피 바인딩
        this.bindRecipes();

        // Canvas 리사이즈 시 자동 재렌더링 (iframe 로드 후 크기 변경 대응)
        this.renderer.setOnResize(() => this.updateSimulation());

        // 초기 렌더링
        this.switchMode('Latch');
    }

    /**
     * 슬라이더와 수치 입력 이벤트 바인딩
     * @param {string} prefix - 'latch' 또는 'heatsink'
     * @param {Object} vars - 상태 변수 객체
     * @param {Object} ranges - 범위 객체 {key: [min, max]}
     */
    bindInputs(prefix, vars, ranges) {
        Object.keys(vars).forEach((key) => {
            const slider = document.getElementById(`${prefix}-slider-${key}`);
            const input = document.getElementById(`${prefix}-input-${key}`);
            if (!slider || !input) return;

            const [min, max] = ranges[key];

            // 초기값 설정
            slider.min = min;
            slider.max = max;
            slider.step = key === 'dial_val' ? 0.05 : 0.01;
            slider.value = vars[key];
            input.min = min;
            input.max = max;
            input.step = key === 'dial_val' ? 0.05 : 0.01;
            input.value = vars[key].toFixed(2);

            // 슬라이더 → 변수 + 입력 동기화
            slider.addEventListener('input', () => {
                let val = parseFloat(slider.value);
                val = this.snapValue(val, key);
                val = Math.max(min, Math.min(max, val));
                vars[key] = val;
                input.value = val.toFixed(2);
                this.updateSimulation();
            });

            // 수치 입력 → 변수 + 슬라이더 동기화
            const syncFromInput = () => {
                let val = parseFloat(input.value);
                if (isNaN(val)) val = vars[key];
                val = this.snapValue(val, key);
                val = Math.max(min, Math.min(max, val));
                vars[key] = val;
                slider.value = val;
                input.value = val.toFixed(2);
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

    /**
     * 레시피 콤보박스 이벤트 바인딩
     */
    bindRecipes() {
        // Latch - Rubber Socket 레시피
        const rubberL = document.getElementById('recipe-rubber-latch');
        if (rubberL) {
            rubberL.addEventListener('change', () => {
                this.applyRubberRecipe('latch', rubberL.value, this.latchVars);
            });
        }

        // Latch - Dial Offset 레시피
        const offsetL = document.getElementById('recipe-offset-latch');
        if (offsetL) {
            offsetL.addEventListener('change', () => {
                this.applyOffsetRecipe(offsetL.value, this.latchVars);
            });
        }

        // Latch - MPGA Socket 레시피
        const mpgaL = document.getElementById('recipe-mpga-latch');
        if (mpgaL) {
            mpgaL.addEventListener('change', () => {
                this.applyMpgaRecipe('latch', mpgaL.value, this.latchVars);
            });
        }

        // HeatSink - Rubber Socket 레시피
        const rubberH = document.getElementById('recipe-rubber-heatsink');
        if (rubberH) {
            rubberH.addEventListener('change', () => {
                this.applyRubberRecipe('heatsink', rubberH.value, this.heatsinkVars);
            });
        }

        // HeatSink - MPGA Socket 레시피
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

    /**
     * 슬라이더/입력 활성/비활성 + 값 설정
     */
    setInputState(slider, input, disabled, value) {
        if (slider) {
            slider.disabled = disabled;
            slider.value = value;
        }
        if (input) {
            input.disabled = disabled;
            input.value = value.toFixed(2);
        }
    }

    /**
     * 값 스냅 처리 (0.01 또는 0.05 단위)
     */
    snapValue(val, key) {
        if (key === 'dial_val') {
            return Math.round(val * 20) / 20;
        }
        return Math.round(val * 100) / 100;
    }

    /**
     * 모드 전환
     * @param {string} mode - 'Latch' 또는 'HeatSink'
     */
    switchMode(mode) {
        this.currentMode = mode;

        if (mode === 'Latch') {
            this.latchPanel.style.display = 'block';
            this.heatsinkPanel.style.display = 'none';
            this.btnLatch.classList.add('active');
            this.btnHeatSink.classList.remove('active');
        } else {
            this.latchPanel.style.display = 'none';
            this.heatsinkPanel.style.display = 'block';
            this.btnLatch.classList.remove('active');
            this.btnHeatSink.classList.add('active');
        }

        this.updateSimulation();
    }

    /**
     * 시뮬레이션 업데이트 (연산 + 렌더링)
     */
    updateSimulation() {
        if (this.currentMode === 'Latch') {
            this.updateLatch();
        } else {
            this.updateHeatSink();
        }
    }

    updateLatch() {
        const { s_max, s_hard, d_h, dial_val, dial_offset } = this.latchVars;
        const space = dial_val + dial_offset;
        const val1 = s_hard + d_h;
        const s_initial_stack = s_max + d_h;

        let status, color, comp_len, short_len, device_crushed, socket_val, heatsink_val;

        if (space < val1 - 1e-5) {
            status = 'Fail (Over-compressed)';
            color = '#D32F2F';
            comp_len = s_max - s_hard;
            short_len = val1 - space;
            device_crushed = true;
            socket_val = s_hard;
            heatsink_val = space;
        } else if (space >= s_initial_stack - 1e-5) {
            status = 'Fail (No Contact)';
            color = '#F57C00';
            comp_len = 0;
            short_len = space - s_initial_stack;
            device_crushed = false;
            socket_val = s_max;
            heatsink_val = space;
        } else if (Math.abs(val1 - space) < 1e-5) {
            status = 'Pass';
            color = '#388E3C';
            comp_len = s_initial_stack - space;
            short_len = 0;
            device_crushed = false;
            socket_val = space - d_h;
            heatsink_val = space;
        } else {
            const remaining = space - val1;
            status = `조건부 Pass (${remaining.toFixed(2)}mm 부족)`;
            color = '#F9A825';
            comp_len = s_initial_stack - space;
            short_len = 0;
            device_crushed = false;
            socket_val = space - d_h;
            heatsink_val = space;
        }

        // 결과 표시
        document.getElementById('latch-res-space').textContent = `실제 내부 공간 (Space): ${space.toFixed(2)} mm`;
        document.getElementById('latch-res-val1').textContent = `1) Hard Stop + MPGA Socket (최소 허용치): ${val1.toFixed(2)} mm`;
        const statusEl = document.getElementById('latch-res-status');
        statusEl.textContent = `결과: ${status}`;
        statusEl.style.color = color;
        document.getElementById('latch-res-compression').textContent = `Rubber Socket 압축량: ${comp_len.toFixed(2)} mm`;

        const gapEl = document.getElementById('latch-res-gap');
        if (device_crushed) {
            gapEl.textContent = `MPGA Socket 간섭량 (Crushed): ${short_len.toFixed(2)} mm`;
            gapEl.style.color = '#D32F2F';
        } else if (space >= s_initial_stack - 1e-5) {
            gapEl.textContent = `모자른 길이 (Gap): ${short_len.toFixed(2)} mm`;
            gapEl.style.color = '#F57C00';
        } else {
            gapEl.textContent = '';
        }

        // Canvas 렌더링
        this.renderer.renderLatch({
            s_max, s_hard, d_h, dial_val, dial_offset,
            space, val1, socket_val, heatsink_val,
            device_crushed, status, short_len, comp_len
        });
    }

    updateHeatSink() {
        const { s_max, s_hard, d_h, g_h, i_h, h_g } = this.heatsinkVars;
        const val1 = s_hard + d_h;
        const val2 = g_h + i_h + h_g;
        const s_initial_stack = s_max + d_h;

        let status, color, comp_len, short_len, device_crushed, socket_val, heatsink_val;

        if (val2 < val1 - 1e-5) {
            status = 'Fail (Over-compressed)';
            color = '#D32F2F';
            comp_len = s_max - s_hard;
            short_len = val1 - val2;
            device_crushed = true;
            socket_val = s_hard;
            heatsink_val = val2;
        } else if (val2 >= s_initial_stack - 1e-5) {
            status = 'Fail (No Contact)';
            color = '#F57C00';
            comp_len = 0;
            short_len = val2 - s_initial_stack;
            device_crushed = false;
            socket_val = s_max;
            heatsink_val = val2;
        } else if (Math.abs(val1 - val2) < 1e-5) {
            status = 'Pass';
            color = '#388E3C';
            comp_len = s_initial_stack - val2;
            short_len = 0;
            device_crushed = false;
            socket_val = val2 - d_h;
            heatsink_val = val2;
        } else {
            const remaining = val2 - val1;
            status = `조건부 Pass (${remaining.toFixed(2)}mm 부족)`;
            color = '#F9A825';
            comp_len = s_initial_stack - val2;
            short_len = 0;
            device_crushed = false;
            socket_val = val2 - d_h;
            heatsink_val = val2;
        }

        // 결과 표시
        document.getElementById('heatsink-res-val1').textContent = `1) Hard Stop + MPGA Socket (최소 허용치): ${val1.toFixed(2)} mm`;
        document.getElementById('heatsink-res-val2').textContent = `2) Guide + Insert + Groove (목표치): ${val2.toFixed(2)} mm`;
        const statusEl = document.getElementById('heatsink-res-status');
        statusEl.textContent = `결과: ${status}`;
        statusEl.style.color = color;
        document.getElementById('heatsink-res-compression').textContent = `Rubber Socket 압축 길이: ${comp_len.toFixed(2)} mm`;

        const gapEl = document.getElementById('heatsink-res-gap');
        if (device_crushed) {
            gapEl.textContent = `MPGA Socket 간섭량 (Crushed): ${short_len.toFixed(2)} mm`;
            gapEl.style.color = '#D32F2F';
        } else if (val2 >= s_initial_stack - 1e-5) {
            gapEl.textContent = `모자른 길이 (Gap): ${short_len.toFixed(2)} mm`;
            gapEl.style.color = '#F57C00';
        } else {
            gapEl.textContent = '';
        }

        // Canvas 렌더링
        this.renderer.renderHeatSink({
            s_max, s_hard, d_h, g_h, i_h, h_g,
            val1, val2, socket_val, heatsink_val,
            device_crushed, status, short_len, comp_len
        });
    }
}

// 앱 초기화
document.addEventListener('DOMContentLoaded', () => {
    new SocketSimulator();
});
