/**
 * Canvas 시각화 렌더러
 * - Latch 모드 / HeatSink 모드 단면도 그리기
 * - 기존 Tkinter Canvas 코드를 HTML5 Canvas API로 변환
 */

export class CanvasRenderer {
    /**
     * @param {HTMLCanvasElement} canvas
     */
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.SCALE = 25;
        this.onResizeCallback = null; // 리사이즈 시 렌더링 콜백

        // ResizeObserver로 캔버스 크기 자동 조정
        this.resizeObserver = new ResizeObserver(() => {
            this.resizeCanvas();
            if (this.onResizeCallback) this.onResizeCallback();
        });
        this.resizeObserver.observe(canvas.parentElement);
        this._initResize();
    }

    /** 초기 리사이즈 (iframe 내에서 부모 크기가 아직 0일 수 있어 지연 재시도) */
    _initResize() {
        this.resizeCanvas();
        if (this.displayWidth < 10 || this.displayHeight < 10) {
            setTimeout(() => this._initResize(), 100);
        }
    }

    /** 리사이즈 시 호출할 콜백 등록 */
    setOnResize(callback) {
        this.onResizeCallback = callback;
    }

    /** 캔버스 해상도를 부모 크기에 맞추기 (HiDPI 대응) */
    resizeCanvas() {
        const parent = this.canvas.parentElement;
        const dpr = window.devicePixelRatio || 1;
        const w = parent.clientWidth;
        const h = parent.clientHeight;
        if (w < 1 || h < 1) return; // 크기 0이면 건너뜀
        this.canvas.width = w * dpr;
        this.canvas.height = h * dpr;
        this.canvas.style.width = w + 'px';
        this.canvas.style.height = h + 'px';
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.displayWidth = w;
        this.displayHeight = h;
    }

    /** 캔버스 전체 클리어 */
    clear() {
        this.ctx.clearRect(0, 0, this.displayWidth, this.displayHeight);
        // 배경 (다크 테마)
        this.ctx.fillStyle = '#141c2b';
        this.ctx.fillRect(0, 0, this.displayWidth, this.displayHeight);
    }

    // =====================================================
    //  유틸 (Tkinter Canvas API → HTML5 Canvas API 헬퍼)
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
        if (dash) this.ctx.setLineDash(dash);
        else this.ctx.setLineDash([]);
        this.ctx.strokeStyle = color;
        this.ctx.lineWidth = lineWidth;
        this.ctx.moveTo(x1, y1);
        this.ctx.lineTo(x2, y2);
        this.ctx.stroke();
        this.ctx.setLineDash([]);
    }

    drawOval(x1, y1, x2, y2, fill = null, outline = null, lineWidth = 1) {
        const cx = (x1 + x2) / 2;
        const cy = (y1 + y2) / 2;
        const rx = (x2 - x1) / 2;
        const ry = (y2 - y1) / 2;
        this.ctx.beginPath();
        this.ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        if (fill) {
            this.ctx.fillStyle = fill;
            this.ctx.fill();
        }
        if (outline) {
            this.ctx.strokeStyle = outline;
            this.ctx.lineWidth = lineWidth;
            this.ctx.stroke();
        }
    }

    drawText(x, y, text, fill, font = '10px Inter', align = 'center', baseline = 'middle') {
        this.ctx.fillStyle = fill;
        this.ctx.font = font;
        this.ctx.textAlign = align;
        this.ctx.textBaseline = baseline;
        this.ctx.fillText(text, x, y);
    }

    drawArrowLine(x1, y1, x2, y2, color, lineWidth = 2) {
        const headLen = 8;
        const angle = Math.atan2(y2 - y1, x2 - x1);
        // 선
        this.drawLine(x1, y1, x2, y2, color, lineWidth);
        // 화살촉 (끝)
        this.ctx.beginPath();
        this.ctx.moveTo(x2, y2);
        this.ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
        this.ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
        this.ctx.closePath();
        this.ctx.fillStyle = color;
        this.ctx.fill();
        // 화살촉 (시작)
        this.ctx.beginPath();
        this.ctx.moveTo(x1, y1);
        this.ctx.lineTo(x1 + headLen * Math.cos(angle - Math.PI / 6), y1 + headLen * Math.sin(angle - Math.PI / 6));
        this.ctx.lineTo(x1 + headLen * Math.cos(angle + Math.PI / 6), y1 + headLen * Math.sin(angle + Math.PI / 6));
        this.ctx.closePath();
        this.ctx.fillStyle = color;
        this.ctx.fill();
    }

    // =====================================================
    //  Latch 모드 렌더링
    // =====================================================

    /**
     * @param {Object} params - {s_max, s_hard, d_h, dial_val, dial_offset, space, val1, socket_val, heatsink_val, device_crushed, status, short_len, comp_len}
     */
    renderLatch(params) {
        this.clear();
        const { s_max, s_hard, d_h, dial_val, dial_offset, space, val1, socket_val, heatsink_val, device_crushed, status, short_len, comp_len } = params;
        const SCALE = this.SCALE;
        const cx = this.displayWidth / 2;
        const base_y = this.displayHeight - 70;
        const s_initial_stack = s_max + d_h;

        // --- PCB ---
        this.drawRect(cx - 360, base_y, cx + 360, base_y + 35, '#1B5E20', '#0D3F12', 2);
        this.drawText(cx, base_y + 17, 'PCB', 'white', 'bold 11px Inter');

        // --- Socket ---
        const soc_w = 200;
        const p_soc_top = base_y - socket_val * SCALE;
        this.drawRect(cx - soc_w / 2, p_soc_top, cx + soc_w / 2, base_y, '#FFCA28', '#FF8F00', 2);
        this.drawText(cx, (p_soc_top + base_y) / 2, 'Socket', '#5D4037', 'bold 10px Inter');

        // --- MPGA Socket ---
        const dev_w = 220;
        const p_dev_bottom = p_soc_top;
        let p_dev_top;
        if (device_crushed) {
            p_dev_top = base_y - heatsink_val * SCALE;
            this.drawRect(cx - dev_w / 2, p_dev_top, cx + dev_w / 2, p_dev_bottom, '#E53935', '#B71C1C', 2);
            this.drawText(cx, (p_dev_top + p_dev_bottom) / 2, 'MPGA Socket CRUSHED', 'white', 'bold 10px Inter');
        } else {
            p_dev_top = p_dev_bottom - d_h * SCALE;
            this.drawRect(cx - dev_w / 2, p_dev_top, cx + dev_w / 2, p_dev_bottom, '#2196F3', '#0D47A1', 2);
            this.drawText(cx, (p_dev_top + p_dev_bottom) / 2, 'MPGA Socket', 'white', 'bold 10px Inter');
        }

        // --- ㄷ자 Metal Lid ---
        const lid_top_y = base_y - 13.5 * SCALE;
        const lid_leg_bot = base_y;
        const lid_points = [
            cx - 155, lid_leg_bot, cx - 155, lid_top_y, cx + 155, lid_top_y, cx + 155, lid_leg_bot,
            cx + 130, lid_leg_bot, cx + 130, lid_top_y + 30, cx - 130, lid_top_y + 30, cx - 130, lid_leg_bot
        ];
        this.drawPolygon(lid_points, '#CFD8DC', '#78909C', 2);

        // --- Pusher ---
        const hs_w = 215;
        const p_hs_bottom = base_y - heatsink_val * SCALE;
        const p_hs_top = p_hs_bottom - 1.8 * SCALE;
        this.drawRect(cx - hs_w / 2, p_hs_top, cx + hs_w / 2, p_hs_bottom, '#CFD8DC', '#78909C', 2);
        for (let step = -7; step <= 7; step++) {
            const lx = cx + step * 14;
            this.drawLine(lx, p_hs_top + 5, lx, p_hs_bottom - 5, '#B0BEC5', 1);
        }
        this.drawText(cx, (p_hs_top + p_hs_bottom) / 2, 'Pusher', '#37474F', 'bold 9px Inter');

        // --- 다이얼 나사축 ---
        const shaft_top_y = lid_top_y - 15;
        this.drawRect(cx - 12, shaft_top_y, cx + 12, p_hs_top, '#B0BEC5', '#455A64', 1.5);
        for (let sy = Math.floor(shaft_top_y) + 5; sy < Math.floor(p_hs_top) - 5; sy += 6) {
            this.drawLine(cx - 12, sy, cx + 12, sy + 3, '#455A64', 1);
        }

        // --- 다이얼 노브 ---
        const dial_knob_h = 35;
        const dial_knob_w = 80;
        const dk_top = lid_top_y - dial_knob_h;
        this.drawRect(cx - dial_knob_w / 2, dk_top, cx + dial_knob_w / 2, lid_top_y, '#ECEFF1', '#607D8B', 2);
        for (let i = -5; i <= 5; i++) {
            const lx = cx + i * 7;
            this.drawLine(lx, dk_top + 2, lx, lid_top_y - 2, '#B0BEC5', 2);
        }
        this.drawRect(cx - 25, dk_top - 12, cx + 25, dk_top, '#F57C00', '#E65100', 1.5);
        this.drawText(cx, dk_top - 6, 'DIAL', 'white', 'bold 8px Inter');

        // --- 다이얼 게이지 ---
        const gx = cx - 310;
        const gy = 120;
        this.drawOval(gx - 49, gy - 49, gx + 49, gy + 49, null, '#90A4AE', 4);
        this.drawOval(gx - 45, gy - 45, gx + 45, gy + 45, '#F5F5F7', '#78909C', 2);
        for (let angle_deg = 0; angle_deg < 360; angle_deg += 30) {
            const rad = angle_deg * Math.PI / 180;
            this.drawLine(gx + 37 * Math.cos(rad), gy + 37 * Math.sin(rad), gx + 43 * Math.cos(rad), gy + 43 * Math.sin(rad), '#546E7A', 1);
        }
        const gauge_angle = -90 + ((dial_val - 8.0) / (11.0 - 8.0)) * 360;
        const grad_angle = gauge_angle * Math.PI / 180;
        const bx = gx + 33 * Math.cos(grad_angle);
        const by = gy + 33 * Math.sin(grad_angle);
        this.drawLine(gx, gy, bx, by, '#D32F2F', 2);
        // 바늘 끝 화살촉
        const ah = 6;
        this.ctx.beginPath();
        this.ctx.moveTo(bx, by);
        this.ctx.lineTo(bx - ah * Math.cos(grad_angle - 0.3), by - ah * Math.sin(grad_angle - 0.3));
        this.ctx.lineTo(bx - ah * Math.cos(grad_angle + 0.3), by - ah * Math.sin(grad_angle + 0.3));
        this.ctx.closePath();
        this.ctx.fillStyle = '#D32F2F';
        this.ctx.fill();
        this.drawOval(gx - 4, gy - 4, gx + 4, gy + 4, '#37474F', '#212121', 1);
        this.drawText(gx, gy - 24, 'DIAL GAUGE', '#78909C', 'bold 8px Inter');
        this.drawText(gx, gy + 24, `${dial_val.toFixed(2)} mm`, '#263238', 'bold 10px Inter');

        // --- 참조 지시선 ---
        if (device_crushed) {
            const intended_top = p_dev_bottom - d_h * SCALE;
            this.drawArrowLine(cx + 175, intended_top, cx + 175, p_dev_top, 'red', 2);
            this.drawText(cx + 182, (intended_top + p_dev_top) / 2, `Crushed ${short_len.toFixed(2)}mm`, 'red', 'bold 9px Inter', 'left');
        } else if (space >= s_initial_stack - 1e-5) {
            this.drawArrowLine(cx, p_dev_top, cx, p_hs_bottom, '#F57C00', 2);
            this.drawText(cx + 10, (p_dev_top + p_hs_bottom) / 2, `Gap ${short_len.toFixed(2)}mm`, '#F57C00', 'bold 9px Inter', 'left');
        }

        // Limit 라인
        const limit_y = base_y - val1 * SCALE;
        this.drawLine(cx - 350, limit_y, cx + 350, limit_y, '#D32F2F', 1, [4, 2]);
        this.drawText(cx - 350, limit_y - 10, `Limit (Hard Stop+MPGA): ${val1.toFixed(2)} mm`, '#D32F2F', 'bold 9px Inter', 'left');

        // Space 라인
        const space_y = base_y - space * SCALE;
        this.drawLine(cx - 350, space_y, cx + 350, space_y, '#0D47A1', 1, [4, 2]);
        this.drawText(cx + 350, space_y - 10, `Space (Dial+Offset): ${space.toFixed(2)} mm`, '#0D47A1', 'bold 9px Inter', 'right');

        // --- 범례 ---
        this.renderLatchLegend(dial_val);
    }

    renderLatchLegend() {
        const cw = this.displayWidth;
        const lx = cw - 290;
        const ly = 20;
        const lw = 270;
        const lh = 170;
        this.drawRect(lx, ly, lx + lw, ly + lh, 'rgba(255,255,255,0.9)', '#CFD8DC', 1.5);
        this.drawText(lx + 15, ly + 15, '💡 다이얼식 소켓 범례', '#333', 'bold 10px Inter', 'left');

        const items = [
            ['#1B5E20', 'PCB (바닥 인쇄회로기판)'],
            ['#FFCA28', 'Rubber Socket (러버 소켓 핀)'],
            ['#2196F3', 'MPGA Socket (MPGA Socket)'],
            ['#CFD8DC', 'Metal Lid (ㄷ자 프레임 덮개)'],
            ['#CFD8DC', 'Pusher (디바이스 가압 블록)']
        ];
        let cy = ly + 40;
        items.forEach(([color, desc]) => {
            this.drawRect(lx + 15, cy - 6, lx + 27, cy + 6, color, '#666', 1);
            this.drawText(lx + 35, cy, desc, '#555', '9px Inter', 'left');
            cy += 20;
        });
        this.drawLine(lx + 10, cy + 5, lx + lw - 10, cy + 5, '#ECEFF1', 1);
        this.drawText(lx + 15, cy + 20, '내부 공간(Space) = Dial + Dial Offset', '#E65100', 'bold 8px Inter', 'left');
    }

    // =====================================================
    //  HeatSink 모드 렌더링
    // =====================================================

    /**
     * @param {Object} params - {s_max, s_hard, d_h, g_h, i_h, h_g, val1, val2, socket_val, heatsink_val, device_crushed, status, short_len, comp_len}
     */
    renderHeatSink(params) {
        this.clear();
        const { s_max, s_hard, d_h, g_h, i_h, h_g, val1, val2, socket_val, heatsink_val, device_crushed, status, short_len, comp_len } = params;
        const SCALE = this.SCALE;
        const cx = this.displayWidth / 2;
        const base_y = this.displayHeight - 70;
        const s_initial_stack = s_max + d_h;

        // --- PCB ---
        this.drawRect(cx - 380, base_y, cx + 380, base_y + 40, '#2E7D32', '#1B5E20', 2);
        this.drawText(cx, base_y + 20, 'PCB', 'white', 'bold 11px Inter');

        // --- Rubber Socket ---
        const soc_w = 180;
        const p_soc_top = base_y - socket_val * SCALE;
        this.drawRect(cx - soc_w / 2, p_soc_top, cx + soc_w / 2, base_y, '#FFCA28', '#FF8F00', 2);
        this.drawText(cx, (p_soc_top + base_y) / 2, 'Rubber Socket', '#5D4037', 'bold 10px Inter');

        // --- MPGA Socket ---
        const dev_w = 210;
        const p_dev_bottom = p_soc_top;
        let p_dev_top;
        if (device_crushed) {
            p_dev_top = base_y - heatsink_val * SCALE;
            this.drawRect(cx - dev_w / 2, p_dev_top, cx + dev_w / 2, p_dev_bottom, '#E53935', '#B71C1C', 2);
            this.drawText(cx, (p_dev_top + p_dev_bottom) / 2, 'MPGA Socket CRUSHED', 'white', 'bold 10px Inter');
        } else {
            p_dev_top = p_dev_bottom - d_h * SCALE;
            this.drawRect(cx - dev_w / 2, p_dev_top, cx + dev_w / 2, p_dev_bottom, '#42A5F5', '#1565C0', 2);
            this.drawText(cx, (p_dev_top + p_dev_bottom) / 2, 'MPGA Socket', 'white', 'bold 10px Inter');
        }

        // --- Socket Guide ---
        const guide_inner = 105;
        const guide_outer = 290;
        const p_guide_top = base_y - g_h * SCALE;
        this.drawRect(cx - guide_outer, p_guide_top, cx - guide_inner, base_y, '#424242', '#212121', 2);
        this.drawRect(cx + guide_inner, p_guide_top, cx + guide_outer, base_y, '#424242', '#212121', 2);
        this.drawText(cx - (guide_inner + 230) / 2, (p_guide_top + base_y) / 2, 'Socket Guide', 'white', '9px Inter');
        this.drawText(cx + (guide_inner + 230) / 2, (p_guide_top + base_y) / 2, 'Socket Guide', 'white', '9px Inter');

        // --- Insert ---
        const insert_inner = 110;
        const insert_outer = 230;
        const p_insert_bottom = p_guide_top;
        const p_insert_top = p_insert_bottom - i_h * SCALE;
        this.drawRect(cx - insert_outer, p_insert_top, cx - insert_inner, p_insert_bottom, '#26A69A', '#00796B', 2);
        this.drawRect(cx + insert_inner, p_insert_top, cx + insert_outer, p_insert_bottom, '#26A69A', '#00796B', 2);
        this.drawText(cx - (insert_inner + insert_outer) / 2, (p_insert_top + p_insert_bottom) / 2, 'Insert', 'white', '9px Inter');
        this.drawText(cx + (insert_inner + insert_outer) / 2, (p_insert_top + p_insert_bottom) / 2, 'Insert', 'white', '9px Inter');

        // --- Heat Sink ---
        const hs_outer = 290;
        const p_hs_groove_top = base_y - heatsink_val * SCALE;
        const p_hs_rest_bottom = p_hs_groove_top + h_g * SCALE;
        const base_h = 45;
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
        this.drawPolygon(base_points, '#90A4AE', '#455A64', 2);

        // 세로 핀
        const fin_top_y = p_hs_groove_top - 95;
        for (let i = 0; i < 23; i++) {
            const fx = cx - 210 + i * 19.09;
            let fin_bot_y;
            if (cx - insert_inner + 5 <= fx && fx <= cx + insert_inner - 5) {
                fin_bot_y = p_hs_base_top_center;
            } else {
                fin_bot_y = p_hs_base_top_side;
            }
            this.drawRect(fx - 2.5, fin_top_y, fx + 2.5, fin_bot_y, '#CFD8DC', '#78909C', 1);
        }

        // 가로 핀
        const side_fin_y_start = p_hs_base_top_side;
        const side_fin_y_end = p_guide_top;
        const num_side_fins = 4;
        const side_fin_len = 60;
        const side_fin_thick = 8;
        for (let i = 0; i < num_side_fins; i++) {
            const fy = side_fin_y_start + (side_fin_y_end - side_fin_y_start) * (i + 0.5) / num_side_fins;
            // 좌측 가로 핀
            this.drawRect(cx - hs_outer, fy - side_fin_thick / 2, cx - hs_outer + side_fin_len, fy + side_fin_thick / 2, '#B0BEC5', '#78909C', 1);
            // 우측 가로 핀
            this.drawRect(cx + hs_outer - side_fin_len, fy - side_fin_thick / 2, cx + hs_outer, fy + side_fin_thick / 2, '#B0BEC5', '#78909C', 1);
        }

        this.drawText(cx, fin_top_y - 15, 'Heat Sink', '#455A64', 'bold 12px Inter');

        // --- 참조 지시선 ---
        if (device_crushed) {
            const intended_top = p_dev_bottom - d_h * SCALE;
            this.drawArrowLine(cx + 175, intended_top, cx + 175, p_dev_top, 'red', 2);
            this.drawText(cx + 182, (intended_top + p_dev_top) / 2, `Crushed ${short_len.toFixed(2)}mm`, '#E53935', 'bold 9px Inter', 'left');
        } else if (val2 >= s_initial_stack - 1e-5) {
            this.drawArrowLine(cx, p_dev_top, cx, p_hs_groove_top, '#F57C00', 2);
            this.drawText(cx + 10, (p_dev_top + p_hs_groove_top) / 2, `Gap ${short_len.toFixed(2)}mm`, '#F57C00', 'bold 9px Inter', 'left');
        }

        // Limit 라인
        const limit_y = base_y - val1 * SCALE;
        this.drawLine(cx - 370, limit_y, cx + 370, limit_y, '#D32F2F', 1, [4, 2]);
        this.drawText(cx - 370, limit_y - 10, `Limit (Hard Stop+MPGA): ${val1.toFixed(2)} mm`, '#D32F2F', 'bold 9px Inter', 'left');

        // Target 라인
        const target_y = base_y - val2 * SCALE;
        this.drawLine(cx - 370, target_y, cx + 370, target_y, '#0D47A1', 1, [4, 2]);
        this.drawText(cx + 370, target_y - 10, `Target (G+I+Groove): ${val2.toFixed(2)} mm`, '#0D47A1', 'bold 9px Inter', 'right');

        // --- 범례 ---
        this.renderHeatSinkLegend();
    }

    renderHeatSinkLegend() {
        const cw = this.displayWidth;
        const lx = cw - 300;
        const ly = 20;
        const lw = 280;
        const lh = 190;
        this.drawRect(lx, ly, lx + lw, ly + lh, 'rgba(255,255,255,0.9)', '#CFD8DC', 1.5);
        this.drawText(lx + 15, ly + 15, '💡 HeatSink 소켓 범례', '#333', 'bold 10px Inter', 'left');

        const items = [
            ['#2E7D32', 'PCB (인쇄회로기판)'],
            ['#FFCA28', 'Rubber Socket (러버 소켓 핀)'],
            ['#42A5F5', 'MPGA Socket'],
            ['#424242', 'Socket Guide'],
            ['#26A69A', 'Insert'],
            ['#90A4AE', 'Heat Sink']
        ];
        let cy = ly + 40;
        items.forEach(([color, desc]) => {
            this.drawRect(lx + 15, cy - 6, lx + 27, cy + 6, color, '#666', 1);
            this.drawText(lx + 35, cy, desc, '#555', '9px Inter', 'left');
            cy += 20;
        });
        this.drawLine(lx + 10, cy + 5, lx + lw - 10, cy + 5, '#ECEFF1', 1);
        this.drawText(lx + 15, cy + 20, '목표치 = Guide + Insert + Groove', '#E65100', 'bold 8px Inter', 'left');
    }
}
