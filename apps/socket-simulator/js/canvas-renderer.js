/**
 * 2D Canvas 단면 시각화 렌더러
 * - Latch 모드 / HeatSink 모드 정밀 단면도 그리기
 * - 다크 테마 가독성 강화 (범례와 다이얼 게이지는 공통 HUD로 통합)
 */

export class CanvasRenderer {
    /**
     * @param {HTMLCanvasElement} canvas
     */
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.SCALE = 25;
        this.displayWidth = 0;
        this.displayHeight = 0;
        this.theme = 'dark';
        this.onResizeCallback = null;

        // ResizeObserver로 캔버스 크기 자동 조정
        this.resizeObserver = new ResizeObserver(() => {
            this.resizeCanvas();
            if (this.onResizeCallback) this.onResizeCallback();
        });
        this.resizeObserver.observe(canvas.parentElement);
        this._initResize();
    }

    _initResize() {
        this.resizeCanvas();
        if (this.displayWidth < 10 || this.displayHeight < 10) {
            setTimeout(() => this._initResize(), 100);
        }
    }

    setTheme(theme) {
        this.theme = theme === 'light' ? 'light' : 'dark';
    }

    setOnResize(callback) {
        this.onResizeCallback = callback;
    }

    resizeCanvas() {
        const parent = this.canvas.parentElement;
        const dpr = window.devicePixelRatio || 1;
        const w = parent.clientWidth;
        const h = parent.clientHeight;
        if (w < 1 || h < 1) return;
        this.canvas.width = w * dpr;
        this.canvas.height = h * dpr;
        this.canvas.style.width = `${w}px`;
        this.canvas.style.height = `${h}px`;
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.displayWidth = w;
        this.displayHeight = h;
    }

    clear() {
        const w = this.displayWidth;
        const h = this.displayHeight;
        this.ctx.clearRect(0, 0, w, h);

        const isLight = this.theme === 'light';
        // 테마별 그라디언트 배경
        const grad = this.ctx.createRadialGradient(w * 0.5, h * 0.45, 40, w * 0.5, h * 0.5, Math.max(w, h) * 0.75);
        if (isLight) {
            grad.addColorStop(0, '#f8fafc');
            grad.addColorStop(0.75, '#eef2f7');
            grad.addColorStop(1, '#e2e8f0');
        } else {
            grad.addColorStop(0, '#162238');
            grad.addColorStop(0.75, '#0b1120');
            grad.addColorStop(1, '#070b14');
        }
        this.ctx.fillStyle = grad;
        this.ctx.fillRect(0, 0, w, h);

        // 미세 엔지니어링 그리드
        this.ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.065)' : 'rgba(148, 163, 184, 0.05)';
        this.ctx.lineWidth = 1;
        const step = 28;
        this.ctx.beginPath();
        for (let x = 0; x <= w; x += step) {
            this.ctx.moveTo(x, 0);
            this.ctx.lineTo(x, h);
        }
        for (let y = 0; y <= h; y += step) {
            this.ctx.moveTo(0, y);
            this.ctx.lineTo(w, y);
        }
        this.ctx.stroke();
    }

    // =====================================================
    //  드로잉 유틸
    // =====================================================

    drawRect(x1, y1, x2, y2, fill, outline = null, lineWidth = 1) {
        this.ctx.fillStyle = fill;
        this.ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
        if (outline) {
            this.ctx.strokeStyle = outline;
            this.ctx.lineWidth = lineWidth;
            this.ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
        }
    }

    drawPolygon(points, fill, outline = null, lineWidth = 1) {
        this.ctx.beginPath();
        this.ctx.moveTo(points[0], points[1]);
        for (let i = 2; i < points.length; i += 2) {
            this.ctx.lineTo(points[i], points[i + 1]);
        }
        this.ctx.closePath();
        this.ctx.fillStyle = fill;
        this.ctx.fill();
        if (outline) {
            this.ctx.strokeStyle = outline;
            this.ctx.lineWidth = lineWidth;
            this.ctx.stroke();
        }
    }

    drawLine(x1, y1, x2, y2, color, lineWidth = 1, dash = null) {
        this.ctx.beginPath();
        this.ctx.setLineDash(dash || []);
        this.ctx.strokeStyle = color;
        this.ctx.lineWidth = lineWidth;
        this.ctx.moveTo(x1, y1);
        this.ctx.lineTo(x2, y2);
        this.ctx.stroke();
        this.ctx.setLineDash([]);
    }

    drawText(x, y, text, fill, font = '11px Inter', align = 'center', baseline = 'middle') {
        this.ctx.fillStyle = fill;
        this.ctx.font = font;
        this.ctx.textAlign = align;
        this.ctx.textBaseline = baseline;
        this.ctx.fillText(text, x, y);
    }

    drawArrowLine(x1, y1, x2, y2, color, lineWidth = 2) {
        const headLen = 8;
        const angle = Math.atan2(y2 - y1, x2 - x1);
        this.drawLine(x1, y1, x2, y2, color, lineWidth);

        this.ctx.fillStyle = color;
        this.ctx.beginPath();
        this.ctx.moveTo(x2, y2);
        this.ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
        this.ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
        this.ctx.closePath();
        this.ctx.fill();

        this.ctx.beginPath();
        this.ctx.moveTo(x1, y1);
        this.ctx.lineTo(x1 + headLen * Math.cos(angle - Math.PI / 6), y1 + headLen * Math.sin(angle - Math.PI / 6));
        this.ctx.lineTo(x1 + headLen * Math.cos(angle + Math.PI / 6), y1 + headLen * Math.sin(angle + Math.PI / 6));
        this.ctx.closePath();
        this.ctx.fill();
    }

    // =====================================================
    //  Latch 모드 2D 단면 렌더링
    // =====================================================

    renderLatch(params) {
        if (this.displayWidth < 10) this.resizeCanvas();
        this.clear();

        const { s_max, d_h, space, val1, socket_val, heatsink_val, device_crushed, short_len } = params;
        const SCALE = Math.min(26, Math.max(18, (this.displayHeight - 210) / 15));
        const cx = this.displayWidth / 2;
        const base_y = this.displayHeight - 105;
        const s_initial_stack = s_max + d_h;

        // --- PCB ---
        this.drawRect(cx - 340, base_y, cx + 340, base_y + 34, '#1b5e20', '#2e7d32', 2);
        this.drawText(cx, base_y + 17, 'PCB', '#e2e8f0', '600 12px Inter');

        // --- Rubber Socket ---
        const soc_w = 196;
        const p_soc_top = base_y - socket_val * SCALE;
        this.drawRect(cx - soc_w / 2, p_soc_top, cx + soc_w / 2, base_y, '#f59e0b', '#fbbf24', 1.8);
        this.drawText(cx, (p_soc_top + base_y) / 2, 'Rubber Socket', '#451a03', '700 10px Inter');

        // --- MPGA Socket ---
        const dev_w = 216;
        const p_dev_bottom = p_soc_top;
        let p_dev_top;
        if (device_crushed) {
            p_dev_top = base_y - heatsink_val * SCALE;
            this.drawRect(cx - dev_w / 2, p_dev_top, cx + dev_w / 2, p_dev_bottom, '#ef4444', '#fca5a5', 2);
            this.drawText(cx, (p_dev_top + p_dev_bottom) / 2, 'MPGA Socket CRUSHED', '#ffffff', '700 12px Inter');
        } else {
            p_dev_top = p_dev_bottom - d_h * SCALE;
            this.drawRect(cx - dev_w / 2, p_dev_top, cx + dev_w / 2, p_dev_bottom, '#2563eb', '#60a5fa', 2);
            this.drawText(cx, (p_dev_top + p_dev_bottom) / 2, 'MPGA Socket', '#ffffff', '700 12px Inter');
        }

        // --- ㄷ자 Metal Lid ---
        const lid_top_y = base_y - 13.5 * SCALE;
        const lid_leg_bot = base_y;
        const lid_points = [
            cx - 155, lid_leg_bot, cx - 155, lid_top_y, cx + 155, lid_top_y, cx + 155, lid_leg_bot,
            cx + 128, lid_leg_bot, cx + 128, lid_top_y + 28, cx - 128, lid_top_y + 28, cx - 128, lid_leg_bot
        ];
        this.drawPolygon(lid_points, '#cbd5e1', '#64748b', 2);

        // --- Pusher ---
        const hs_w = 212;
        const p_hs_bottom = base_y - heatsink_val * SCALE;
        const p_hs_top = p_hs_bottom - 1.8 * SCALE;
        this.drawRect(cx - hs_w / 2, p_hs_top, cx + hs_w / 2, p_hs_bottom, '#94a3b8', '#cbd5e1', 1.8);
        for (let step = -7; step <= 7; step++) {
            const lx = cx + step * 14;
            this.drawLine(lx, p_hs_top + 5, lx, p_hs_bottom - 5, 'rgba(30, 41, 59, 0.35)', 1);
        }
        this.drawText(cx, (p_hs_top + p_hs_bottom) / 2, 'Pusher', '#0f172a', '700 11px Inter');

        // --- 다이얼 나사축 ---
        const shaft_top_y = lid_top_y - 14;
        this.drawRect(cx - 12, shaft_top_y, cx + 12, p_hs_top, '#94a3b8', '#475569', 1.5);
        for (let sy = Math.floor(shaft_top_y) + 5; sy < Math.floor(p_hs_top) - 5; sy += 6) {
            this.drawLine(cx - 12, sy, cx + 12, sy + 3, '#334155', 1.2);
        }

        // --- 다이얼 노브 ---
        const dial_knob_h = 34;
        const dial_knob_w = 82;
        const dk_top = lid_top_y - dial_knob_h;
        this.drawRect(cx - dial_knob_w / 2, dk_top, cx + dial_knob_w / 2, lid_top_y, '#e2e8f0', '#64748b', 2);
        for (let i = -5; i <= 5; i++) {
            const lx = cx + i * 7;
            this.drawLine(lx, dk_top + 2, lx, lid_top_y - 2, '#94a3b8', 2);
        }
        this.drawRect(cx - 26, dk_top - 14, cx + 26, dk_top, '#f97316', '#ea580c', 1.5);
        this.drawText(cx, dk_top - 7, 'DIAL', '#ffffff', '700 9px Inter');

        // --- 참조 지시선 (우측 범례와 겹치지 않도록 선 길이 자동 보정) ---
        const isLight = this.theme === 'light';
        const lineHalfW = Math.min(280, Math.max(190, this.displayWidth / 2 - 48));
        const colErrLine = isLight ? '#dc2626' : '#f87171';
        const colErrText = isLight ? '#b91c1c' : '#fca5a5';
        const colGapLine = isLight ? '#ea580c' : '#fb923c';
        const colGapText = isLight ? '#c2410c' : '#fdba74';
        const colSpaceLine = isLight ? '#0284c7' : '#38bdf8';
        const colSpaceText = isLight ? '#0369a1' : '#7dd3fc';

        if (device_crushed) {
            const intended_top = p_dev_bottom - d_h * SCALE;
            this.drawArrowLine(cx + 166, intended_top, cx + 166, p_dev_top, colErrLine, 2);
            this.drawText(cx + 174, (intended_top + p_dev_top) / 2, `Crushed ${short_len.toFixed(2)} mm`, colErrText, '700 11px Inter', 'left');
        } else if (space >= s_initial_stack - 1e-5) {
            this.drawArrowLine(cx, p_dev_top, cx, p_hs_bottom, colGapLine, 2);
            this.drawText(cx + 12, (p_dev_top + p_hs_bottom) / 2, `Gap ${short_len.toFixed(2)} mm`, colGapText, '700 11px Inter', 'left');
        }

        // Limit 라인
        const limit_y = base_y - val1 * SCALE;
        this.drawLine(cx - lineHalfW, limit_y, cx + lineHalfW, limit_y, colErrLine, 1.4, [6, 4]);
        this.drawText(cx - lineHalfW, limit_y - 12, `Limit: ${val1.toFixed(2)} mm`, colErrText, '600 11px Inter', 'left');

        // Space 라인
        const space_y = base_y - space * SCALE;
        const spaceLabelOffset = Math.abs(space_y - limit_y) < 16 ? 14 : -12;
        this.drawLine(cx - lineHalfW, space_y, cx + lineHalfW, space_y, colSpaceLine, 1.4, [6, 4]);
        this.drawText(cx + lineHalfW, space_y + spaceLabelOffset, `Space: ${space.toFixed(2)} mm`, colSpaceText, '600 11px Inter', 'right');
    }

    // =====================================================
    //  HeatSink 모드 2D 단면 렌더링
    // =====================================================

    renderHeatSink(params) {
        if (this.displayWidth < 10) this.resizeCanvas();
        this.clear();

        const { s_max, d_h, g_h, i_h, h_g, val1, val2, socket_val, heatsink_val, device_crushed, short_len } = params;
        const SCALE = Math.min(25, Math.max(17, (this.displayHeight - 230) / 14.5));
        const cx = this.displayWidth / 2;
        const base_y = this.displayHeight - 105;
        const s_initial_stack = s_max + d_h;

        // --- PCB ---
        this.drawRect(cx - 355, base_y, cx + 355, base_y + 36, '#1b5e20', '#2e7d32', 2);
        this.drawText(cx, base_y + 18, 'PCB', '#e2e8f0', '600 12px Inter');

        // --- Rubber Socket ---
        const soc_w = 180;
        const p_soc_top = base_y - socket_val * SCALE;
        this.drawRect(cx - soc_w / 2, p_soc_top, cx + soc_w / 2, base_y, '#f59e0b', '#fbbf24', 1.8);
        this.drawText(cx, (p_soc_top + base_y) / 2, 'Rubber Socket', '#451a03', '700 10px Inter');

        // --- MPGA Socket ---
        const dev_w = 208;
        const p_dev_bottom = p_soc_top;
        let p_dev_top;
        if (device_crushed) {
            p_dev_top = base_y - heatsink_val * SCALE;
            this.drawRect(cx - dev_w / 2, p_dev_top, cx + dev_w / 2, p_dev_bottom, '#ef4444', '#fca5a5', 2);
            this.drawText(cx, (p_dev_top + p_dev_bottom) / 2, 'MPGA Socket CRUSHED', '#ffffff', '700 12px Inter');
        } else {
            p_dev_top = p_dev_bottom - d_h * SCALE;
            this.drawRect(cx - dev_w / 2, p_dev_top, cx + dev_w / 2, p_dev_bottom, '#2563eb', '#60a5fa', 2);
            this.drawText(cx, (p_dev_top + p_dev_bottom) / 2, 'MPGA Socket', '#ffffff', '700 12px Inter');
        }

        // --- Socket Guide ---
        const guide_inner = 104;
        const guide_outer = 282;
        const p_guide_top = base_y - g_h * SCALE;
        this.drawRect(cx - guide_outer, p_guide_top, cx - guide_inner, base_y, '#334155', '#64748b', 1.8);
        this.drawRect(cx + guide_inner, p_guide_top, cx + guide_outer, base_y, '#334155', '#64748b', 1.8);
        this.drawText(cx - (guide_inner + 225) / 2, (p_guide_top + base_y) / 2, 'Socket Guide', '#e2e8f0', '600 11px Inter');
        this.drawText(cx + (guide_inner + 225) / 2, (p_guide_top + base_y) / 2, 'Socket Guide', '#e2e8f0', '600 11px Inter');

        // --- Insert ---
        const insert_inner = 108;
        const insert_outer = 224;
        const p_insert_bottom = p_guide_top;
        const p_insert_top = p_insert_bottom - i_h * SCALE;
        this.drawRect(cx - insert_outer, p_insert_top, cx - insert_inner, p_insert_bottom, '#14b8a6', '#5eead4', 1.8);
        this.drawRect(cx + insert_inner, p_insert_top, cx + insert_outer, p_insert_bottom, '#14b8a6', '#5eead4', 1.8);
        this.drawText(cx - (insert_inner + insert_outer) / 2, (p_insert_top + p_insert_bottom) / 2, 'Insert', '#042f2e', '700 11px Inter');
        this.drawText(cx + (insert_inner + insert_outer) / 2, (p_insert_top + p_insert_bottom) / 2, 'Insert', '#042f2e', '700 11px Inter');

        // --- Heat Sink ---
        const hs_outer = 282;
        const p_hs_groove_top = base_y - heatsink_val * SCALE;
        const p_hs_rest_bottom = p_hs_groove_top + h_g * SCALE;
        const base_h = 42;
        const p_hs_base_top_center = p_hs_groove_top - base_h;
        const p_hs_base_top_side = p_hs_rest_bottom - base_h;

        const base_points = [
            cx - hs_outer, p_hs_base_top_side, cx - insert_inner, p_hs_base_top_side,
            cx - insert_inner, p_hs_base_top_center, cx + insert_inner, p_hs_base_top_center,
            cx + insert_inner, p_hs_base_top_side, cx + hs_outer, p_hs_base_top_side,
            cx + hs_outer, p_guide_top, cx + insert_outer, p_guide_top,
            cx + insert_outer, p_hs_rest_bottom, cx + insert_inner, p_hs_rest_bottom,
            cx + insert_inner, p_hs_groove_top, cx - insert_inner, p_hs_groove_top,
            cx - insert_inner, p_hs_rest_bottom, cx - insert_outer, p_hs_rest_bottom,
            cx - insert_outer, p_guide_top, cx - hs_outer, p_guide_top
        ];
        this.drawPolygon(base_points, '#94a3b8', '#475569', 2);

        // 세로 핀
        const fin_top_y = p_hs_groove_top - 88;
        for (let i = 0; i < 21; i++) {
            const fx = cx - 200 + i * 20;
            const fin_bot_y = (cx - insert_inner + 5 <= fx && fx <= cx + insert_inner - 5)
                ? p_hs_base_top_center
                : p_hs_base_top_side;
            this.drawRect(fx - 2.5, fin_top_y, fx + 2.5, fin_bot_y, '#cbd5e1', '#64748b', 1);
        }

        // 가로 핀
        const side_fin_y_start = p_hs_base_top_side;
        const side_fin_y_end = p_guide_top;
        const num_side_fins = 4;
        const side_fin_len = 56;
        const side_fin_thick = 8;
        for (let i = 0; i < num_side_fins; i++) {
            const fy = side_fin_y_start + (side_fin_y_end - side_fin_y_start) * (i + 0.5) / num_side_fins;
            this.drawRect(cx - hs_outer, fy - side_fin_thick / 2, cx - hs_outer + side_fin_len, fy + side_fin_thick / 2, '#cbd5e1', '#64748b', 1);
            this.drawRect(cx + hs_outer - side_fin_len, fy - side_fin_thick / 2, cx + hs_outer, fy + side_fin_thick / 2, '#cbd5e1', '#64748b', 1);
        }

        const isLight = this.theme === 'light';
        this.drawText(cx, fin_top_y - 16, 'Heat Sink', isLight ? '#1e293b' : '#cbd5e1', '700 13px Inter');

        // --- 참조 지시선 (우측 범례와 겹치지 않도록 선 길이 자동 보정) ---
        const lineHalfW = Math.min(295, Math.max(200, this.displayWidth / 2 - 48));
        const colErrLine = isLight ? '#dc2626' : '#f87171';
        const colErrText = isLight ? '#b91c1c' : '#fca5a5';
        const colGapLine = isLight ? '#ea580c' : '#fb923c';
        const colGapText = isLight ? '#c2410c' : '#fdba74';
        const colTargetLine = isLight ? '#0284c7' : '#38bdf8';
        const colTargetText = isLight ? '#0369a1' : '#7dd3fc';

        if (device_crushed) {
            const intended_top = p_dev_bottom - d_h * SCALE;
            this.drawArrowLine(cx + 166, intended_top, cx + 166, p_dev_top, colErrLine, 2);
            this.drawText(cx + 174, (intended_top + p_dev_top) / 2, `Crushed ${short_len.toFixed(2)} mm`, colErrText, '700 11px Inter', 'left');
        } else if (val2 >= s_initial_stack - 1e-5) {
            this.drawArrowLine(cx, p_dev_top, cx, p_hs_groove_top, colGapLine, 2);
            this.drawText(cx + 12, (p_dev_top + p_hs_groove_top) / 2, `Gap ${short_len.toFixed(2)} mm`, colGapText, '700 11px Inter', 'left');
        }

        // Limit 라인
        const limit_y = base_y - val1 * SCALE;
        this.drawLine(cx - lineHalfW, limit_y, cx + lineHalfW, limit_y, colErrLine, 1.4, [6, 4]);
        this.drawText(cx - lineHalfW, limit_y - 12, `Limit: ${val1.toFixed(2)} mm`, colErrText, '600 11px Inter', 'left');

        // Target 라인
        const target_y = base_y - val2 * SCALE;
        const targetLabelOffset = Math.abs(target_y - limit_y) < 16 ? 14 : -12;
        this.drawLine(cx - lineHalfW, target_y, cx + lineHalfW, target_y, colTargetLine, 1.4, [6, 4]);
        this.drawText(cx + lineHalfW, target_y + targetLabelOffset, `Target: ${val2.toFixed(2)} mm`, colTargetText, '600 11px Inter', 'right');
    }
}
