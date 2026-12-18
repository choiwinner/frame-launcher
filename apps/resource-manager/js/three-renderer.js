/**
 * 자원 관리 3D 디지털 트윈 렌더러 (Three.js 100% 오프라인)
 * - 통합 조감(all): Lab실(C56F)과 Shop(C-Line 2F) 2개 거점 덩어리를 화면에 꽉 차게 배치
 * - Lab실(lab) / Shop(shop): 선택한 거점만 단독으로 크게 확대 표시
 * - T5833 명칭: SITE #1 ~ #8 (R4-R=#1, R4-L=#2, R3-R=#3, R3-L=#4, R2-R=#5, R2-L=#6, R1-R=#7, R1-L=#8)
 * - 보드 Top면:
 *   · 32Para: PCB 1장 맨 왼쪽에 노란색 금도금 Pad 1개 (부속도 맨 왼쪽 1세트 장착)
 *   · 128Para: PCB 1장에 노란색 금도금 Pad 4개 (2×2 구성)
 * - 동적 종횡비 & 폰트 자동 맞춤 라벨로 텍스트 잘림 원천 방지
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const CATEGORY_COLORS = {
    'Board': 0x10b981,
    'MPGA Socket': 0x3b82f6,
    'Rubber Socket': 0xf59e0b,
    'Heat Sink Debug Tool': 0xcbd5e1,
    'Latch Debug Tool': 0x8b5cf6,
    '기타 부품': 0xec4899
};

export function getSiteLabel(sector) {
    if (!sector) return '';
    const num = (4 - sector.row) * 2 + (sector.side === 'L' ? 2 : 1);
    return `SITE #${num}`;
}

export class DigitalTwinRenderer {
    /**
     * @param {HTMLElement} container
     * @param {Object} callbacks - { onSelectLabZone, onSelectSector, onSelectBuilding }
     */
    constructor(container, callbacks = {}) {
        this.container = container;
        this.callbacks = callbacks;
        this.currentView = 'all'; // 'all' | 'lab' | 'shop'
        this.highlightedZone = null;
        this.highlightedSector = null;
        this.highlightedItemId = null;
        this.showUnused = false;
        this.theme = 'dark';
        this.state = null;

        this.clickableMeshes = [];
        this.labelTextures = new Map();
        this.cameraTransition = null;
        this.pointerDownPos = { x: 0, y: 0 };
        this.robotsEnabled = true;
        this.animClock = new THREE.Clock();
        this.animTime = 0;
        this.labBot = null;
        this.shopBot = null;
        this.probeRig = null;

        // 씬
        this.scene = new THREE.Scene();

        // 카메라 초기 위치도 통합 조감 프리셋과 일치
        const w = Math.max(container.clientWidth, 400);
        const h = Math.max(container.clientHeight, 260);
        this.camera = new THREE.PerspectiveCamera(36, w / h, 0.2, 260);
        this.camera.position.set(0, 18.0, 24.5);

        // 렌더러
        this.renderer = new THREE.WebGLRenderer({
            antialias: true,
            alpha: true,
            powerPreference: 'high-performance'
        });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        this.renderer.setSize(w, h);
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.15;
        container.appendChild(this.renderer.domElement);

        // OrbitControls
        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.08;
        this.controls.target.set(0, 2.7, 0);
        this.controls.minDistance = 6;
        this.controls.maxDistance = 65;
        this.controls.maxPolarAngle = Math.PI * 0.485;
        this.controls.addEventListener('start', () => {
            this.cameraTransition = null;
        });

        // Raycaster
        this.raycaster = new THREE.Raycaster();
        this.mouse = new THREE.Vector2();

        this._setupLights();
        this._setupFloor();
        this._setupMaterials();

        this.worldGroup = new THREE.Group();
        this.scene.add(this.worldGroup);

        // 클릭 이벤트 (드래그와 구분)
        this.renderer.domElement.addEventListener('pointerdown', (e) => {
            this.pointerDownPos = { x: e.clientX, y: e.clientY };
        });
        this.renderer.domElement.addEventListener('pointerup', (e) => {
            const dx = Math.abs(e.clientX - this.pointerDownPos.x);
            const dy = Math.abs(e.clientY - this.pointerDownPos.y);
            if (dx < 5 && dy < 5) {
                this._handlePick(e);
            }
        });

        this.resizeObserver = new ResizeObserver(() => this.resize());
        this.resizeObserver.observe(container);

        this._animate();
    }

    _setupLights() {
        const hemi = new THREE.HemisphereLight(0xe0f2fe, 0x0f172a, 0.92);
        hemi.position.set(0, 40, 0);
        this.scene.add(hemi);

        const dir = new THREE.DirectionalLight(0xffffff, 1.42);
        dir.position.set(18, 34, 20);
        dir.castShadow = true;
        dir.shadow.mapSize.width = 1024;
        dir.shadow.mapSize.height = 1024;
        dir.shadow.camera.near = 2;
        dir.shadow.camera.far = 95;
        const d = 26;
        dir.shadow.camera.left = -d;
        dir.shadow.camera.right = d;
        dir.shadow.camera.top = d;
        dir.shadow.camera.bottom = -d;
        dir.shadow.bias = -0.0006;
        this.scene.add(dir);

        const fill = new THREE.DirectionalLight(0x7dd3fc, 0.48);
        fill.position.set(-22, 16, -18);
        this.scene.add(fill);
    }

    _setupFloor() {
        this.floorGrid = new THREE.GridHelper(68, 48, 0x334155, 0x1e293b);
        this.floorGrid.position.y = -0.02;
        this.floorGrid.material.opacity = 0.36;
        this.floorGrid.material.transparent = true;
        this.scene.add(this.floorGrid);

        this.shadowPlane = new THREE.Mesh(
            new THREE.PlaneGeometry(80, 80),
            new THREE.ShadowMaterial({ opacity: 0.28 })
        );
        this.shadowPlane.rotation.x = -Math.PI / 2;
        this.shadowPlane.position.y = -0.01;
        this.shadowPlane.receiveShadow = true;
        this.scene.add(this.shadowPlane);
    }

    setTheme(theme) {
        this.theme = theme === 'light' ? 'light' : 'dark';
        const isLight = this.theme === 'light';
        if (this.floorGrid) {
            this.scene.remove(this.floorGrid);
            this.floorGrid.geometry.dispose();
            this.floorGrid = new THREE.GridHelper(
                68, 48,
                isLight ? 0x94a3b8 : 0x334155,
                isLight ? 0xcbd5e1 : 0x1e293b
            );
            this.floorGrid.position.y = -0.02;
            this.floorGrid.material.opacity = isLight ? 0.55 : 0.36;
            this.floorGrid.material.transparent = true;
            this.scene.add(this.floorGrid);
        }
        if (this.shadowPlane) {
            this.shadowPlane.material.opacity = isLight ? 0.16 : 0.28;
        }
        if (this.mats) {
            this.mats.labFloor.color.setHex(isLight ? 0xdbeafe : 0x132238);
            this.mats.shopFloor.color.setHex(isLight ? 0xede9fe : 0x1a1c33);
        }
    }

    _setupMaterials() {
        this.mats = {
            labFloor: new THREE.MeshStandardMaterial({ color: 0x132238, roughness: 0.7, metalness: 0.12 }),
            shopFloor: new THREE.MeshStandardMaterial({ color: 0x1a1c33, roughness: 0.7, metalness: 0.14 }),
            rackMetal: new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.32, metalness: 0.68 }),
            rackShelf: new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.4, metalness: 0.45 }),
            cabinetBody: new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.45, metalness: 0.35 }),
            cabinetDoor: new THREE.MeshStandardMaterial({
                color: 0x94a3b8, roughness: 0.25, metalness: 0.25, transparent: true, opacity: 0.3
            }),
            glassDoor: new THREE.MeshStandardMaterial({
                color: 0x60a5fa, roughness: 0.12, metalness: 0.1, transparent: true, opacity: 0.36
            }),
            doorFrame: new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.3, metalness: 0.75 }),
            wallGlass: new THREE.MeshStandardMaterial({
                color: 0x38bdf8, roughness: 0.25, metalness: 0.15, transparent: true, opacity: 0.1
            }),
            wallGlassShop: new THREE.MeshStandardMaterial({
                color: 0xa855f7, roughness: 0.25, metalness: 0.15, transparent: true, opacity: 0.1
            }),
            highlightRing: new THREE.MeshBasicMaterial({
                color: 0x38bdf8, transparent: true, opacity: 0.78
            }),
            t5833Body: new THREE.MeshStandardMaterial({ color: 0xd6d3cb, roughness: 0.45, metalness: 0.22 }),
            t5833Dark: new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5, metalness: 0.4 }),
            t5833Head: new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.38, metalness: 0.45 }),
            t5833Deck: new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5, metalness: 0.35 }),
            slotEmpty: new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.7, metalness: 0.2 }),
            boardEdge: new THREE.MeshStandardMaterial({ color: 0x14532d, roughness: 0.48, metalness: 0.18 }),
            boardTop32: new THREE.MeshStandardMaterial({
                map: this._createBoardTopTexture('32Para'),
                roughness: 0.34,
                metalness: 0.22
            }),
            boardTop128: new THREE.MeshStandardMaterial({
                map: this._createBoardTopTexture('128Para'),
                roughness: 0.34,
                metalness: 0.22
            }),
            border32: new THREE.MeshBasicMaterial({ color: 0xf87171 }),
            border128: new THREE.MeshBasicMaterial({ color: 0xfacc15 }),
            rubber: new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.6, metalness: 0.08 }),
            mpga: new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.3, metalness: 0.3 }),
            heatsinkTool: new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.22, metalness: 0.8 }),
            latchTool: new THREE.MeshStandardMaterial({ color: 0x8b5cf6, roughness: 0.35, metalness: 0.35 }),
            ledGreen: new THREE.MeshBasicMaterial({ color: 0x22c55e }),
            ledYellow: new THREE.MeshBasicMaterial({ color: 0xfacc15 }),
            ledGray: new THREE.MeshBasicMaterial({ color: 0x475569 }),
            // 로봇 전용 재질
            botWhite: new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.25, metalness: 0.45 }),
            botDark: new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.55 }),
            botCyan: new THREE.MeshStandardMaterial({
                color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.7, roughness: 0.2, metalness: 0.3
            }),
            botPurple: new THREE.MeshStandardMaterial({
                color: 0xa855f7, emissive: 0x7e22ce, emissiveIntensity: 0.55, roughness: 0.25, metalness: 0.35
            }),
            botOrange: new THREE.MeshStandardMaterial({
                color: 0xf97316, emissive: 0xc2410c, emissiveIntensity: 0.45, roughness: 0.3, metalness: 0.4
            }),
            scanBeam: new THREE.MeshBasicMaterial({
                color: 0x38bdf8, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false
            }),
            testRing: new THREE.MeshBasicMaterial({
                color: 0x4ade80, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false
            }),
            sparkMat: new THREE.MeshBasicMaterial({
                color: 0xfef08a, transparent: true, opacity: 0.9
            })
        };

        // BoxGeometry 6면 재질 배열 ([+X, -X, +Y(Top), -Y, +Z, -Z])
        this.boardMat32 = [
            this.mats.boardEdge, this.mats.boardEdge,
            this.mats.boardTop32, this.mats.boardEdge,
            this.mats.boardEdge, this.mats.boardEdge
        ];
        this.boardMat128 = [
            this.mats.boardEdge, this.mats.boardEdge,
            this.mats.boardTop128, this.mats.boardEdge,
            this.mats.boardEdge, this.mats.boardEdge
        ];
    }

    /**
     * PCB 보드 Top면 고해상도 텍스처 생성
     * - 32Para: PCB 1장의 맨 왼쪽에 노란색 금도금 Pad 1개만 구성 (나머지 우측은 PCB 패턴)
     * - 128Para: PCB 1장에 노란색 금도금 Pad 4개 (2행 × 2열) 구성
     * @param {'32Para'|'128Para'} paraType
     */
    _createBoardTopTexture(paraType) {
        const is128 = paraType === '128Para';
        const W = is128 ? 512 : 1024;
        const H = 512;
        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d');

        // 딥 그린 PCB 솔더마스크
        const bgGrad = ctx.createLinearGradient(0, 0, W, H);
        bgGrad.addColorStop(0, '#14532d');
        bgGrad.addColorStop(0.5, '#166534');
        bgGrad.addColorStop(1, '#114424');
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, W, H);

        // 미세 구리 트레이스
        ctx.strokeStyle = 'rgba(74, 222, 128, 0.08)';
        ctx.lineWidth = 2;
        for (let y = 26; y < H; y += 24) {
            ctx.beginPath();
            ctx.moveTo(14, y);
            ctx.lineTo(W - 14, y);
            ctx.stroke();
        }

        // 외곽 실크스크린 테두리
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.55)';
        ctx.lineWidth = 3;
        ctx.strokeRect(8, 8, W - 16, H - 16);

        const drawGoldHole = (cx, cy, rOuter, rInner) => {
            ctx.beginPath();
            ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
            ctx.fillStyle = '#eab308';
            ctx.fill();
            ctx.strokeStyle = '#fef08a';
            ctx.lineWidth = 2;
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
            ctx.fillStyle = '#0f172a';
            ctx.fill();
        };

        const drawPadBox = (x, y, w, h, label, pinCols = 10) => {
            ctx.strokeStyle = 'rgba(241, 245, 249, 0.78)';
            ctx.lineWidth = 2.5;
            ctx.strokeRect(x, y, w, h);

            // 4코너 소형 가이드 홀
            const m = Math.min(12, w * 0.08);
            [[x + m, y + m], [x + w - m, y + m], [x + m, y + h - m], [x + w - m, y + h - m]].forEach(([hx, hy]) => {
                ctx.beginPath();
                ctx.arc(hx, hy, 4, 0, Math.PI * 2);
                ctx.fillStyle = '#0b1120';
                ctx.fill();
                ctx.strokeStyle = 'rgba(250, 204, 21, 0.7)';
                ctx.lineWidth = 1.2;
                ctx.stroke();
            });

            // 2줄 노란색 금도금 핀 패드 어레이
            const padX = x + w * 0.14;
            const padW = w * 0.72;
            const rowH = h * 0.21;
            const rowYs = [y + h * 0.24, y + h * 0.55];
            const pitch = padW / pinCols;
            const pinW = Math.max(3, pitch * 0.64);

            rowYs.forEach((ry) => {
                ctx.fillStyle = 'rgba(250, 204, 21, 0.24)';
                ctx.fillRect(padX - 3, ry - 2, padW + 6, rowH + 4);

                for (let c = 0; c < pinCols; c++) {
                    const px = padX + c * pitch + (pitch - pinW) / 2;
                    ctx.fillStyle = '#facc15';
                    ctx.fillRect(px, ry, pinW, rowH);
                    ctx.fillStyle = '#fef08a';
                    ctx.fillRect(px, ry, pinW, rowH * 0.34);
                    ctx.strokeStyle = '#a16207';
                    ctx.lineWidth = 0.8;
                    ctx.strokeRect(px, ry, pinW, rowH);
                }
            });

            if (label) {
                ctx.fillStyle = 'rgba(241, 245, 249, 0.85)';
                ctx.font = 'bold 14px Consolas, monospace';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'top';
                ctx.fillText(label, x + 8, y + 6);
            }
        };

        if (!is128) {
            // === 32Para 보드: PCB 1장의 맨 왼쪽에 노란색 Pad 딱 1개만 구성 ===
            drawGoldHole(34, 34, 15, 8);
            drawGoldHole(W / 2, 34, 15, 8);
            drawGoldHole(W - 34, 34, 15, 8);
            drawGoldHole(34, H - 34, 15, 8);
            drawGoldHole(W / 2, H - 34, 15, 8);
            drawGoldHole(W - 34, H - 34, 15, 8);

            ctx.fillStyle = '#f8fafc';
            ctx.font = 'bold 20px Consolas, monospace';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText('▶ T5833 32Para BOARD', 66, 34);
            ctx.textAlign = 'right';
            ctx.fillText('1-PAD (LEFT)', W - 66, 34);

            // 맨 왼쪽 1/4 영역에 Pad 1개만 배치
            const padBoxX = 36;
            const padBoxY = 82;
            const padBoxW = 248;
            const padBoxH = H - 156;
            drawPadBox(padBoxX, padBoxY, padBoxW, padBoxH, 'PAD #1', 11);

            // 나머지 우측 PCB 영역: 배선 패턴 + 보드 실크스크린
            const rightX = padBoxX + padBoxW + 28;
            const rightW = W - rightX - 36;
            ctx.strokeStyle = 'rgba(241, 245, 249, 0.22)';
            ctx.lineWidth = 2;
            ctx.strokeRect(rightX, padBoxY, rightW, padBoxH);

            ctx.strokeStyle = 'rgba(250, 204, 21, 0.2)';
            ctx.lineWidth = 2;
            for (let i = 0; i < 10; i++) {
                const ty = padBoxY + 26 + i * 32;
                ctx.beginPath();
                ctx.moveTo(padBoxX + padBoxW, ty);
                ctx.lineTo(rightX + rightW * 0.38, ty);
                ctx.lineTo(rightX + rightW * 0.52, ty + 8);
                ctx.lineTo(rightX + rightW - 24, ty + 8);
                ctx.stroke();
            }

            ctx.fillStyle = 'rgba(241, 245, 249, 0.45)';
            ctx.font = 'bold 34px Consolas, monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('T5833 32Para', rightX + rightW / 2, H / 2 - 14);
            ctx.font = '600 18px Consolas, monospace';
            ctx.fillText('PCB MAIN AREA', rightX + rightW / 2, H / 2 + 24);
        } else {
            // === 128Para 보드: PCB 1장에 노란색 Pad 4개 (2행 × 2열) ===
            drawGoldHole(28, 28, 12, 6);
            drawGoldHole(W - 28, 28, 12, 6);
            drawGoldHole(28, H - 28, 12, 6);
            drawGoldHole(W - 28, H - 28, 12, 6);

            ctx.fillStyle = '#f8fafc';
            ctx.font = 'bold 18px Consolas, monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('T5833 128Para (4-PAD)', W / 2, 28);

            const startX = 28;
            const startY = 66;
            const gapX = 18;
            const gapY = 20;
            const cellW = (W - startX * 2 - gapX) / 2;
            const cellH = (H - startY - 58 - gapY) / 2;
            const padLabels = ['PAD 1', 'PAD 2', 'PAD 3', 'PAD 4'];

            let idx = 0;
            for (let r = 0; r < 2; r++) {
                for (let c = 0; c < 2; c++) {
                    drawPadBox(
                        startX + c * (cellW + gapX),
                        startY + r * (cellH + gapY),
                        cellW,
                        cellH,
                        padLabels[idx++],
                        8
                    );
                }
            }
        }

        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = 4;
        return texture;
    }

    /**
     * 동적 종횡비 & 폰트 자동 맞춤 라벨 플레이트 생성 (텍스트 잘림 원천 방지)
     */
    _createLabelMesh(text, width, height, bgColor = 'rgba(15, 23, 42, 0.94)', textColor = '#f8fafc', borderColor = '#38bdf8') {
        const aspect = Math.max(1, width / height);
        const canvasH = 128;
        const canvasW = Math.min(2048, Math.max(256, Math.round(canvasH * aspect)));
        const key = `${text}|${canvasW}x${canvasH}|${bgColor}|${textColor}|${borderColor}`;

        let texture = this.labelTextures.get(key);
        if (!texture) {
            const canvas = document.createElement('canvas');
            canvas.width = canvasW;
            canvas.height = canvasH;
            const ctx = canvas.getContext('2d');

            ctx.fillStyle = bgColor;
            ctx.fillRect(0, 0, canvasW, canvasH);
            ctx.strokeStyle = borderColor;
            ctx.lineWidth = 6;
            ctx.strokeRect(4, 4, canvasW - 8, canvasH - 8);

            // 텍스트 길이에 맞춰 폰트 크기 자동 조절 (절대 잘리지 않음)
            const maxTextW = canvasW - 36;
            let fontSize = 54;
            ctx.font = `bold ${fontSize}px "Malgun Gothic", "Segoe UI", sans-serif`;
            while (ctx.measureText(text).width > maxTextW && fontSize > 20) {
                fontSize -= 2;
                ctx.font = `bold ${fontSize}px "Malgun Gothic", "Segoe UI", sans-serif`;
            }

            ctx.fillStyle = textColor;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(text, canvasW / 2, canvasH / 2 + 2);

            texture = new THREE.CanvasTexture(canvas);
            texture.colorSpace = THREE.SRGBColorSpace;
            texture.anisotropy = 4;
            this.labelTextures.set(key, texture);
        }
        const mat = new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide });
        return new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
    }

    updateData(state, options = {}) {
        this.state = state;
        if (options.highlightedZone !== undefined) this.highlightedZone = options.highlightedZone;
        if (options.highlightedSector !== undefined) this.highlightedSector = options.highlightedSector;
        if (options.highlightedItemId !== undefined) this.highlightedItemId = options.highlightedItemId;
        if (options.showUnused !== undefined) this.showUnused = Boolean(options.showUnused);
        this._rebuildScene();
    }

    setHighlights({ zone = null, sector = null, itemId = null } = {}) {
        this.highlightedZone = zone;
        this.highlightedSector = sector;
        this.highlightedItemId = itemId;
        if (this.state) this._rebuildScene();
    }

    /**
     * 로봇 애니메이션 ON/OFF 전환
     */
    setRobotsEnabled(enabled) {
        this.robotsEnabled = Boolean(enabled);
        if (this.labBot?.root) this.labBot.root.visible = this.robotsEnabled;
        if (this.shopBot?.root) this.shopBot.root.visible = this.robotsEnabled;
        if (this.probeRig?.root) this.probeRig.root.visible = this.robotsEnabled;
    }

    /**
     * 거점 뷰 전환 ('all' | 'lab' | 'shop' | 'top')
     * - all: 2개의 깔끔한 덩어리(Lab / Shop)를 화면에 꽉 차게 배치
     * - lab: C56F Lab실만 화면 중앙에 크게 단독 표시
     * - shop: C-Line 2F T5833 Shop만 화면 중앙에 크게 단독 표시
     */
    setCameraView(view) {
        const viewChanged = (view === 'all' || view === 'lab' || view === 'shop') && this.currentView !== view;
        if (view === 'all' || view === 'lab' || view === 'shop') {
            this.currentView = view;
        }
        if (viewChanged && this.state) {
            this._rebuildScene();
        }

        const presets = {
            all:  { pos: new THREE.Vector3(0, 18.0, 24.5), target: new THREE.Vector3(0, 2.7, 0) },
            lab:  { pos: new THREE.Vector3(0, 14.8, 21.2), target: new THREE.Vector3(0, 3.0, -0.5) },
            shop: { pos: new THREE.Vector3(-0.8, 14.2, 18.2), target: new THREE.Vector3(-0.8, 2.9, 0.1) },
            top:  { pos: new THREE.Vector3(0, 34, 3.5), target: new THREE.Vector3(0, 0, 0) }
        };
        const p = presets[view] || presets.all;
        this.cameraTransition = {
            targetPos: p.pos.clone(),
            targetLook: p.target.clone()
        };
    }

    focusOnLabZone(zoneName) {
        if (this.currentView !== 'lab') {
            this.currentView = 'lab';
            if (this.state) this._rebuildScene();
        }
        const zoneMap = {
            '선반 #4': [-7.2, 2.5, -4.8],
            '선반 #3': [-2.4, 2.5, -4.8],
            '선반 #2': [2.4, 2.5, -4.8],
            '선반 #1': [7.2, 2.5, -4.8],
            '캐비닛 #4': [-7.2, 2.2, 5.0],
            '캐비닛 #3': [-2.4, 2.2, 5.0],
            '캐비닛 #2': [2.4, 2.2, 5.0],
            '캐비닛 #1': [7.2, 2.2, 5.0]
        };
        const offset = zoneMap[zoneName];
        if (!offset) {
            this.setCameraView('lab');
            return;
        }
        this.cameraTransition = {
            targetPos: new THREE.Vector3(offset[0] + 2.2, offset[1] + 6.5, offset[2] + 10.5),
            targetLook: new THREE.Vector3(offset[0], offset[1], offset[2])
        };
    }

    focusOnShop() {
        this.setCameraView('shop');
    }

    _clearWorld() {
        this.clickableMeshes = [];
        this.labBot = null;
        this.shopBot = null;
        this.probeRig = null;
        while (this.worldGroup.children.length > 0) {
            const obj = this.worldGroup.children[0];
            this.worldGroup.remove(obj);
            obj.traverse((child) => {
                if (child.geometry) child.geometry.dispose();
                if (
                    child.material &&
                    child.material !== this.boardMat32 &&
                    child.material !== this.boardMat128 &&
                    !Object.values(this.mats).includes(child.material) &&
                    !(child.material.map && Array.from(this.labelTextures.values()).includes(child.material.map))
                ) {
                    if (Array.isArray(child.material)) {
                        child.material.forEach((m) => {
                            if (!Object.values(this.mats).includes(m)) m.dispose();
                        });
                    } else {
                        child.material.dispose();
                    }
                }
            });
        }
    }

    _addBox(parent, w, h, d, x, y, z, mat, castShadow = true) {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
        mesh.position.set(x, y, z);
        mesh.castShadow = castShadow;
        mesh.receiveShadow = true;
        parent.add(mesh);
        return mesh;
    }

    _rebuildScene() {
        this._clearWorld();
        if (!this.state) return;

        if (this.currentView === 'all') {
            // 통합 조감: 깔끔하고 굵직한 2개의 거점 덩어리(Lab실 + Shop)만 화면 가득 표시
            this._buildOverviewTwoBlocks();
            return;
        }

        if (this.currentView === 'lab') {
            const labGroup = new THREE.Group();
            this._buildLabC56F(labGroup, false);
            this.worldGroup.add(labGroup);
            return;
        }

        if (this.currentView === 'shop') {
            const shopGroup = new THREE.Group();
            this._buildShopCLine2F(shopGroup, false);
            this.worldGroup.add(shopGroup);
        }
    }

    // =====================================================
    //  0. 통합 조감 — 2개의 깔끔한 거점 덩어리 (Lab / Shop)
    // =====================================================
    _buildOverviewTwoBlocks() {
        const summary = this.state.summary || { lab_qty: 0, shop_qty: 0 };
        const shopStats = this.state.shop_stats || { used_slots: 0, total_slots: 32 };

        // 좌측 덩어리: S.PKG Test기술팀 Lab실 (C56F)
        const labBlock = new THREE.Group();
        labBlock.position.set(-8.6, 0, 0);
        const labInner = new THREE.Group();
        labInner.scale.set(0.62, 0.72, 0.68);
        this._buildLabC56F(labInner, true);
        labBlock.add(labInner);

        // 반투명 글래스 덩어리 외곽 프레임 (Lab)
        const blockW = 15.2;
        const blockH = 5.4;
        const blockD = 11.2;
        this._addBox(labBlock, blockW, blockH, blockD, 0, blockH / 2 + 0.12, 0, this.mats.wallGlass, false);
        const labOutline = new THREE.LineSegments(
            new THREE.EdgesGeometry(new THREE.BoxGeometry(blockW, blockH, blockD)),
            new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.72 })
        );
        labOutline.position.y = blockH / 2 + 0.12;
        labBlock.add(labOutline);

        const labSign = this._createLabelMesh(
            `🏢 Lab실 (C56F) · 보관 ${summary.lab_qty}ea`,
            11.5, 1.25, 'rgba(15, 23, 42, 0.95)', '#7dd3fc', '#38bdf8'
        );
        labSign.position.set(0, blockH + 0.9, 0);
        labBlock.add(labSign);

        // 덩어리 클릭 시 Lab실 상세 뷰로 진입
        const labHit = new THREE.Mesh(
            new THREE.BoxGeometry(blockW, blockH + 2, blockD),
            new THREE.MeshBasicMaterial({ visible: false })
        );
        labHit.position.y = blockH / 2;
        labHit.userData = { clickType: 'building', targetView: 'lab' };
        labBlock.add(labHit);
        this.clickableMeshes.push(labHit);

        this.worldGroup.add(labBlock);

        // 우측 덩어리: Test기술팀 Shop (C-Line 2F · T5833)
        const shopBlock = new THREE.Group();
        shopBlock.position.set(8.6, 0, 0);
        const shopInner = new THREE.Group();
        shopInner.scale.set(0.62, 0.72, 0.68);
        this._buildShopCLine2F(shopInner, true);
        shopBlock.add(shopInner);

        this._addBox(shopBlock, blockW, blockH, blockD, 0, blockH / 2 + 0.12, 0, this.mats.wallGlassShop, false);
        const shopOutline = new THREE.LineSegments(
            new THREE.EdgesGeometry(new THREE.BoxGeometry(blockW, blockH, blockD)),
            new THREE.LineBasicMaterial({ color: 0xa855f7, transparent: true, opacity: 0.75 })
        );
        shopOutline.position.y = blockH / 2 + 0.12;
        shopBlock.add(shopOutline);

        const shopSign = this._createLabelMesh(
            `🏭 Shop (C-Line 2F) · T5833 ${shopStats.used_slots}/${shopStats.total_slots}슬롯`,
            13.2, 1.25, 'rgba(15, 23, 42, 0.95)', '#e9d5ff', '#a855f7'
        );
        shopSign.position.set(0, blockH + 0.9, 0);
        shopBlock.add(shopSign);

        // 덩어리 클릭 시 Shop 상세 뷰로 진입
        const shopHit = new THREE.Mesh(
            new THREE.BoxGeometry(blockW, blockH + 2, blockD),
            new THREE.MeshBasicMaterial({ visible: false })
        );
        shopHit.position.y = blockH / 2;
        shopHit.userData = { clickType: 'building', targetView: 'shop' };
        shopBlock.add(shopHit);
        this.clickableMeshes.push(shopHit);

        this.worldGroup.add(shopBlock);
    }

    // =====================================================
    //  1. S.PKG Test기술팀 Lab실 (C56F)
    // =====================================================
    _buildLabC56F(group, isOverview = false) {
        const allItems = this.state.items || [];
        const items = this.showUnused ? allItems : allItems.filter((it) => !it.is_unused);
        const roomW = 23.6;
        const roomD = 15.2;

        // 바닥 플랫폼
        this._addBox(group, roomW, 0.24, roomD, 0, 0.12, 0, this.mats.labFloor, false);

        if (!isOverview) {
            const edges = new THREE.LineSegments(
                new THREE.EdgesGeometry(new THREE.BoxGeometry(roomW, 0.26, roomD)),
                new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.5 })
            );
            edges.position.y = 0.13;
            group.add(edges);

            const titleSign = this._createLabelMesh(
                'S.PKG Test기술팀 Lab실 (C56F)',
                11.8, 1.25, 'rgba(15, 23, 42, 0.94)', '#7dd3fc', '#0ea5e9'
            );
            titleSign.position.set(0, 6.25, -7.2);
            group.add(titleSign);
        }

        // 동쪽(우측) 출입구 (유리문)
        const doorX = roomW / 2 - 0.12;
        const doorZ = -2.0;
        this._addBox(group, 0.24, 5.0, 4.4, doorX, 2.65, doorZ, this.mats.glassDoor, false);
        this._addBox(group, 0.3, 5.2, 0.22, doorX, 2.7, doorZ - 2.25, this.mats.doorFrame);
        this._addBox(group, 0.3, 5.2, 0.22, doorX, 2.7, doorZ + 2.25, this.mats.doorFrame);
        this._addBox(group, 0.3, 0.22, 4.7, doorX, 5.3, doorZ, this.mats.doorFrame);
        this._addBox(group, 0.36, 0.9, 0.1, doorX - 0.12, 2.35, doorZ + 1.45, this.mats.rackMetal);

        if (!isOverview) {
            const doorLabel = this._createLabelMesh(
                '출입구 (유리문)', 4.6, 0.95, 'rgba(30, 58, 138, 0.92)', '#dbeafe', '#60a5fa'
            );
            doorLabel.rotation.y = -Math.PI / 2;
            doorLabel.position.set(doorX - 0.25, 6.0, doorZ);
            group.add(doorLabel);
        }

        // 북쪽: 선반 #4, #3, #2, #1 (왼쪽 → 오른쪽)
        [
            { name: '선반 #4', x: -7.2 },
            { name: '선반 #3', x: -2.4 },
            { name: '선반 #2', x: 2.4 },
            { name: '선반 #1', x: 7.2 }
        ].forEach(({ name, x }) => {
            const zoneItems = items.filter((it) => it.lab_zone === name);
            this._buildShelfRack(group, name, x, -4.8, zoneItems, isOverview);
        });

        // 남쪽: 캐비닛 #4, #3, #2, #1 (왼쪽 → 오른쪽)
        [
            { name: '캐비닛 #4', x: -7.2 },
            { name: '캐비닛 #3', x: -2.4 },
            { name: '캐비닛 #2', x: 2.4 },
            { name: '캐비닛 #1', x: 7.2 }
        ].forEach(({ name, x }) => {
            const zoneItems = items.filter((it) => it.lab_zone === name);
            this._buildCabinet(group, name, x, 5.0, zoneItems, isOverview);
        });

        // Lab실 자율주행 정리 로봇 (Lab-Bot) 추가
        this.labBot = this._createLabBot(group);
        this.labBot.root.visible = this.robotsEnabled;
    }

    _buildShelfRack(parent, zoneName, x, z, zoneItems, isOverview) {
        const rack = new THREE.Group();
        rack.position.set(x, 0.24, z);
        const w = 3.8;
        const d = 1.9;
        const h = 4.6;

        [[-w / 2 + 0.08, -d / 2 + 0.08], [w / 2 - 0.08, -d / 2 + 0.08],
         [-w / 2 + 0.08, d / 2 - 0.08], [w / 2 - 0.08, d / 2 - 0.08]].forEach(([px, pz]) => {
            this._addBox(rack, 0.14, h, 0.14, px, h / 2, pz, this.mats.rackMetal);
        });

        const levelYs = [0.45, 1.6, 2.75, 3.9];
        levelYs.forEach((ly) => {
            this._addBox(rack, w, 0.1, d, 0, ly, 0, this.mats.rackShelf);
        });

        this._populateZoneItems(rack, zoneItems, levelYs, w - 0.5, d - 0.45);

        const totalInZone = zoneItems.reduce((acc, it) => acc + (it.lab_qty || 0), 0);
        const isHighlighted =
            this.highlightedZone === zoneName ||
            (this.highlightedItemId && zoneItems.some((it) => it.id === this.highlightedItemId));

        if (!isOverview) {
            const label = this._createLabelMesh(
                `${zoneName} (${totalInZone}ea)`,
                3.9, 0.85,
                isHighlighted ? 'rgba(14, 116, 144, 0.96)' : 'rgba(15, 23, 42, 0.92)',
                '#f8fafc',
                isHighlighted ? '#38bdf8' : '#64748b'
            );
            label.position.set(0, h + 0.6, 0);
            rack.add(label);

            const hitMesh = new THREE.Mesh(
                new THREE.BoxGeometry(w + 0.2, h + 0.9, d + 0.2),
                new THREE.MeshBasicMaterial({ visible: false })
            );
            hitMesh.position.set(0, h / 2, 0);
            hitMesh.userData = { clickType: 'labZone', zoneName };
            rack.add(hitMesh);
            this.clickableMeshes.push(hitMesh);
        }

        const ledMat = totalInZone >= 3 ? this.mats.ledGreen : (totalInZone > 0 ? this.mats.ledYellow : this.mats.ledGray);
        this._addBox(rack, 0.35, 0.16, 0.16, w / 2 - 0.3, h + 0.05, d / 2, ledMat, false);

        if (isHighlighted) {
            this._addBox(rack, w + 0.3, 0.08, d + 0.3, 0, 0.04, 0, this.mats.highlightRing, false);
        }

        parent.add(rack);
    }

    /**
     * 오픈(뚫린) 형태 6단 캐비닛 (상단 B1: 상/중/하 + 하단 B2: 상/중/하)
     * - 앞면(+Z)과 뒷면(-Z)이 모두 뚫린 개방형 프레임으로 내부 내용물이 선명하게 보임
     */
    _buildCabinet(parent, zoneName, x, z, zoneItems, isOverview) {
        const cab = new THREE.Group();
        cab.position.set(x, 0.24, z);
        const w = 3.9;
        const d = 1.9;
        const h = 4.8;

        // 4개 모서리 수직 스틸 프레임 (앞·뒤가 완전히 뚫린 구조!)
        const postT = 0.14;
        [
            [-w / 2 + postT / 2, -d / 2 + postT / 2],
            [w / 2 - postT / 2, -d / 2 + postT / 2],
            [-w / 2 + postT / 2, d / 2 - postT / 2],
            [w / 2 - postT / 2, d / 2 - postT / 2]
        ].forEach(([px, pz]) => {
            this._addBox(cab, postT, h, postT, px, h / 2, pz, this.mats.cabinetBody);
        });

        // 좌·우 측면 얇은 가드 바 (상단 B1 / 하단 B2 구분 유지 + 시야 개방)
        this._addBox(cab, 0.06, 0.14, d - 0.18, -w / 2 + 0.05, h - 0.07, 0, this.mats.cabinetBody);
        this._addBox(cab, 0.06, 0.14, d - 0.18, w / 2 - 0.05, h - 0.07, 0, this.mats.cabinetBody);
        this._addBox(cab, 0.06, 0.14, d - 0.18, -w / 2 + 0.05, 0.07, 0, this.mats.cabinetBody);
        this._addBox(cab, 0.06, 0.14, d - 0.18, w / 2 - 0.05, 0.07, 0, this.mats.cabinetBody);

        // 천장판 & 바닥판
        this._addBox(cab, w, 0.12, d, 0, h - 0.06, 0, this.mats.cabinetBody);
        this._addBox(cab, w, 0.12, d, 0, 0.06, 0, this.mats.cabinetBody);

        // 중앙 B1(상단) / B2(하단) 굵은 수평 구분 칸막이 (y = 2.42)
        const dividerY = 2.42;
        this._addBox(cab, w, 0.16, d + 0.04, 0, dividerY, 0, this.mats.cabinetBody);
        // 앞·뒤 구분 라인 포인트 (시안)
        this._addBox(cab, w - 0.12, 0.05, 0.05, 0, dividerY, d / 2 + 0.03, this.mats.botCyan, false);
        this._addBox(cab, w - 0.12, 0.05, 0.05, 0, dividerY, -d / 2 - 0.03, this.mats.botCyan, false);

        // 총 6개 수납 단 (아래 → 위 순서: 0=B2-하단, 1=B2-중단, 2=B2-상단, 3=B1-하단, 4=B1-중단, 5=B1-상단)
        const levelYs = [
            0.14,  // 0: B2 - 하단
            0.88,  // 1: B2 - 중단
            1.62,  // 2: B2 - 상단
            2.54,  // 3: B1 - 하단
            3.28,  // 4: B1 - 중단
            4.02   // 5: B1 - 상단
        ];
        // 내부 선반판 (바닥 0.14와 칸막이 위 2.54 제외한 4개 중간 선반판)
        [0.88, 1.62, 3.28, 4.02].forEach((ly) => {
            this._addBox(cab, w - 0.24, 0.07, d - 0.16, 0, ly, 0, this.mats.rackShelf);
        });

        // 6단 부품 3D 스택 배치 (오픈형이라 앞/뒤 모두 선명히 보임!)
        this._populateZoneItems(cab, zoneItems, levelYs, w - 0.56, d - 0.42, true);

        const totalInZone = zoneItems.reduce((acc, it) => acc + (it.lab_qty || 0), 0);
        const isHighlighted =
            this.highlightedZone === zoneName ||
            (this.highlightedItemId && zoneItems.some((it) => it.id === this.highlightedItemId));

        if (!isOverview) {
            // 상단 캐비닛 이름 라벨
            const label = this._createLabelMesh(
                `${zoneName} (${totalInZone}ea)`,
                3.9, 0.82,
                isHighlighted ? 'rgba(14, 116, 144, 0.96)' : 'rgba(15, 23, 42, 0.92)',
                '#f8fafc',
                isHighlighted ? '#38bdf8' : '#64748b'
            );
            label.position.set(0, h + 0.56, 0);
            cab.add(label);

            // B1(상단) / B2(하단) 구역 미니 배지 (전면 우측 기둥에 부착)
            const b1Tag = this._createLabelMesh('B1', 0.72, 0.4, 'rgba(14, 116, 144, 0.95)', '#e0f2fe', '#38bdf8');
            b1Tag.position.set(w / 2 - 0.1, 3.62, d / 2 + 0.06);
            cab.add(b1Tag);

            const b2Tag = this._createLabelMesh('B2', 0.72, 0.4, 'rgba(67, 56, 202, 0.95)', '#e0e7ff', '#818cf8');
            b2Tag.position.set(w / 2 - 0.1, 1.26, d / 2 + 0.06);
            cab.add(b2Tag);

            const hitMesh = new THREE.Mesh(
                new THREE.BoxGeometry(w + 0.2, h + 0.9, d + 0.2),
                new THREE.MeshBasicMaterial({ visible: false })
            );
            hitMesh.position.set(0, h / 2, 0);
            hitMesh.userData = { clickType: 'labZone', zoneName };
            cab.add(hitMesh);
            this.clickableMeshes.push(hitMesh);
        }

        const ledMat = totalInZone >= 3 ? this.mats.ledGreen : (totalInZone > 0 ? this.mats.ledYellow : this.mats.ledGray);
        this._addBox(cab, 0.35, 0.16, 0.16, w / 2 - 0.3, h + 0.05, d / 2, ledMat, false);

        if (isHighlighted) {
            this._addBox(cab, w + 0.3, 0.08, d + 0.3, 0, 0.04, 0, this.mats.highlightRing, false);
        }

        parent.add(cab);
    }

    /**
     * 단(Level) 문자열을 배열 인덱스로 해석
     * - 선반(4단): 1단(0) ~ 4단(3)
     * - 캐비닛(6단): B2-하단(0), B2-중단(1), B2-상단(2), B1-하단(3), B1-중단(4), B1-상단(5)
     */
    _resolveLevelIndex(levelText, isCabinet) {
        const s = String(levelText || '').replace(/\s+/g, '').toUpperCase();
        if (isCabinet) {
            if (s.includes('B1')) {
                if (s.includes('상단')) return 5;
                if (s.includes('중단')) return 4;
                if (s.includes('하단')) return 3;
                return 5;
            }
            if (s.includes('B2')) {
                if (s.includes('상단')) return 2;
                if (s.includes('중단')) return 1;
                if (s.includes('하단')) return 0;
                return 2;
            }
            // 레거시 숫자 단(1단~4단) 호환 매핑
            const legacyMap = { '1단': 5, '2단': 4, '3단': 3, '4단': 2 };
            if (legacyMap[s] !== undefined) return legacyMap[s];
            return 5;
        }
        const lvlNum = parseInt(s.replace(/[^0-9]/g, ''), 10);
        return Math.max(0, Math.min(3, (isNaN(lvlNum) ? 1 : lvlNum) - 1));
    }

    _populateZoneItems(parent, zoneItems, levelYs, innerW, innerD, isCabinet = false) {
        const byLevel = {};
        for (let k = 0; k < levelYs.length; k++) byLevel[k] = [];

        zoneItems.forEach((it) => {
            const idx = this._resolveLevelIndex(it.lab_level, isCabinet);
            byLevel[idx].push(it);
        });

        const unitH = isCabinet ? 0.11 : 0.14;
        const maxStacks = isCabinet ? 4 : 5;

        Object.entries(byLevel).forEach(([idxStr, list]) => {
            if (!list.length) return;
            const yBase = levelYs[Number(idxStr)] + 0.05;
            const slotW = innerW / Math.max(1, list.length);

            list.forEach((item, i) => {
                const qty = item.lab_qty || 0;
                const cx = -innerW / 2 + slotW * (i + 0.5);
                const boxW = Math.min(0.96, slotW * 0.8);
                const boxD = Math.min(1.05, innerD * 0.82);
                const color = CATEGORY_COLORS[item.category] || 0x38bdf8;
                const isSelected = this.highlightedItemId === item.id;

                if (qty <= 0) {
                    const wire = new THREE.LineSegments(
                        new THREE.EdgesGeometry(new THREE.BoxGeometry(boxW, 0.14, boxD)),
                        new THREE.LineBasicMaterial({
                            color: isSelected ? 0x38bdf8 : color,
                            transparent: true,
                            opacity: isSelected ? 0.95 : 0.42
                        })
                    );
                    wire.position.set(cx, yBase + 0.07, 0);
                    parent.add(wire);
                    return;
                }

                const stacks = Math.min(maxStacks, Math.max(1, Math.ceil(qty / 2)));
                const isBoard = item.category === 'Board';
                const is128Board = isBoard && (item.para_type === '128Para' || String(item.name || '').includes('128Para'));

                const mat = isBoard
                    ? (is128Board ? this.boardMat128 : this.boardMat32)
                    : new THREE.MeshStandardMaterial({
                        color,
                        emissive: isSelected ? color : 0x000000,
                        emissiveIntensity: isSelected ? 0.5 : 0,
                        roughness: 0.35,
                        metalness: 0.25
                    });

                for (let s = 0; s < stacks; s++) {
                    this._addBox(parent, boxW, unitH - 0.018, boxD, cx, yBase + s * unitH + unitH / 2, 0, mat);
                }
            });
        });
    }

    // =====================================================
    //  2. Test기술팀 Shop (C-Line 2F · Advantest T5833)
    // =====================================================
    _buildShopCLine2F(group, isOverview = false) {
        const roomW = 24.4;
        const roomD = 15.2;
        const sectors = this.state.shop_sectors || [];
        const itemsById = new Map((this.state.items || []).map((it) => [it.id, it]));
        const stats = this.state.shop_stats || { used_slots: 0, total_slots: 32, count_32para: 0, count_128para: 0 };

        // 바닥 플랫폼
        this._addBox(group, roomW, 0.24, roomD, 0, 0.12, 0, this.mats.shopFloor, false);

        if (!isOverview) {
            const edges = new THREE.LineSegments(
                new THREE.EdgesGeometry(new THREE.BoxGeometry(roomW, 0.26, roomD)),
                new THREE.LineBasicMaterial({ color: 0xa855f7, transparent: true, opacity: 0.55 })
            );
            edges.position.y = 0.13;
            group.add(edges);
        }

        // --- 우측 뒤: Advantest T5833 듀얼 메인프레임 타워 ---
        const mfX = 7.6;
        const mfZ = -4.2;
        this._addBox(group, 3.0, 6.0, 2.6, mfX - 1.6, 3.24, mfZ, this.mats.t5833Body);
        this._addBox(group, 3.0, 6.0, 2.6, mfX + 1.6, 3.24, mfZ, this.mats.t5833Body);
        this._addBox(group, 6.4, 0.25, 2.8, mfX, 6.35, mfZ, this.mats.t5833Dark);
        this._addBox(group, 2.2, 1.2, 0.12, mfX + 1.6, 4.5, mfZ + 1.32, this.mats.t5833Dark, false);
        this._addBox(group, 1.1, 0.45, 0.12, mfX - 1.6, 4.7, mfZ + 1.32, this.mats.t5833Dark, false);

        if (!isOverview) {
            const mfLabel = this._createLabelMesh('ADVANTEST T5833', 5.8, 1.0, 'rgba(30, 41, 59, 0.95)', '#f8fafc', '#94a3b8');
            mfLabel.position.set(mfX, 7.1, mfZ + 1.35);
            group.add(mfLabel);
        }

        // 조작 모니터 (우측 타워 앞쪽 — 매트릭스 라벨과 겹치지 않는 위치로 조정)
        this._addBox(group, 1.3, 0.14, 0.14, mfX - 3.6, 4.6, mfZ + 0.6, this.mats.t5833Dark);
        this._addBox(group, 2.3, 1.45, 0.16, mfX - 4.3, 4.95, mfZ + 0.85, this.mats.t5833Dark);
        const monScreen = this._createLabelMesh(
            `32P:${stats.count_32para}  128P:${stats.count_128para}`,
            2.1, 1.2, '#064e3b', '#86efac', '#22c55e'
        );
        monScreen.position.set(mfX - 4.3, 4.95, mfZ + 0.96);
        group.add(monScreen);

        // --- 우측 앞: T5833 테스트 헤드 (고정밀 사각형 HiFix 도킹 스테이지) ---
        const thX = 7.4;
        const thZ = 2.6;
        const thW = 5.4;
        const thD = 6.2;

        // 1) 하부 다크 섀시 베이스 & 4코너 레벨링 풋
        this._addBox(group, thW + 0.45, 0.48, thD + 0.45, thX, 0.5, thZ, this.mats.t5833Dark);
        [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz]) => {
            const foot = new THREE.Mesh(
                new THREE.CylinderGeometry(0.24, 0.28, 0.26, 12),
                this.mats.t5833Dark
            );
            foot.position.set(thX + sx * (thW / 2 - 0.15), 0.14, thZ + sz * (thD / 2 - 0.15));
            group.add(foot);
        });

        // 2) 테스트 헤드 본체 하우징 (2단 산업용 섀시)
        this._addBox(group, thW, 2.35, thD, thX, 1.92, thZ, this.mats.t5833Head);
        this._addBox(group, thW - 0.35, 0.38, thD - 0.35, thX, 3.28, thZ, this.mats.t5833Body);

        // 전면 듀얼 냉각 메쉬 그릴 (실제 T5833 전면 그릴 디테일)
        this._addBox(group, 1.95, 1.15, 0.12, thX - 1.25, 1.75, thZ + thD / 2 + 0.02, this.mats.t5833Dark, false);
        this._addBox(group, 1.95, 1.15, 0.12, thX + 1.25, 1.75, thZ + thD / 2 + 0.02, this.mats.t5833Dark, false);
        // 측면 냉각 그릴 & 운반 핸들 바
        this._addBox(group, 0.12, 1.1, 2.4, thX + thW / 2 + 0.02, 1.85, thZ, this.mats.t5833Dark, false);
        this._addBox(group, 0.12, 1.1, 2.4, thX - thW / 2 - 0.02, 1.85, thZ, this.mats.t5833Dark, false);
        this._addBox(group, 0.16, 0.12, 1.8, thX + thW / 2 + 0.16, 2.7, thZ, this.mats.rackMetal, false);
        // 전면 상태 표시 LED 바
        const headLedMat = stats.used_slots > 0 ? this.mats.ledGreen : this.mats.ledYellow;
        this._addBox(group, 1.4, 0.1, 0.08, thX, 2.82, thZ + thD / 2 + 0.04, headLedMat, false);

        // 3) 상단 사각형 HiFix 도킹 프레임 (원형 대신 정밀 사각형 도킹 베이)
        const dockW = 4.35;
        const dockD = 4.75;
        const dockY = 3.56;
        // 외곽 알루미늄 베젤
        this._addBox(group, dockW, 0.22, dockD, thX, dockY, thZ, this.mats.rackMetal);
        // 내부 다크 리세스 베이
        this._addBox(group, dockW - 0.5, 0.12, dockD - 0.5, thX, dockY + 0.09, thZ, this.mats.t5833Deck, false);

        // 4코너 스테인리스 정렬 가이드 핀 & 클램프 래치
        [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz]) => {
            const pin = new THREE.Mesh(
                new THREE.CylinderGeometry(0.1, 0.1, 0.38, 12),
                this.mats.heatsinkTool
            );
            pin.position.set(thX + sx * (dockW / 2 - 0.14), dockY + 0.2, thZ + sz * (dockD / 2 - 0.14));
            group.add(pin);
        });
        // 좌/우 사각 도킹 클램프
        this._addBox(group, 0.22, 0.24, 1.4, thX - dockW / 2 - 0.06, dockY + 0.08, thZ, this.mats.t5833Dark);
        this._addBox(group, 0.22, 0.24, 1.4, thX + dockW / 2 + 0.06, dockY + 0.08, thZ, this.mats.t5833Dark);

        // 사각형 HiFix 베이 내부: 실제 장착 상태(SITE #1~#8) 실시간 축소 미러 표현
        const miniSecW = (dockW - 0.9) / 2;
        const miniSecD = (dockD - 1.0) / 4;
        sectors.forEach((sec) => {
            const mx = thX + (sec.side === 'L' ? -(miniSecW / 2 + 0.08) : (miniSecW / 2 + 0.08));
            const mz = thZ + (-1.5 + (sec.row - 1)) * (miniSecD + 0.09);
            if (sec.mode === '32Para' && sec.mount_32 && sec.mount_32.board_id) {
                this._addBox(group, miniSecW - 0.06, 0.1, miniSecD - 0.06, mx, dockY + 0.2, mz, this.boardMat32, false);
            } else if (sec.mode === '128Para') {
                const subW = (miniSecW - 0.08) / 4;
                (sec.mounts_128 || []).slice(0, 4).forEach((m, k) => {
                    if (m && m.board_id) {
                        const smx = mx - (miniSecW - 0.08) / 2 + subW * (k + 0.5);
                        this._addBox(group, subW - 0.03, 0.1, miniSecD - 0.08, smx, dockY + 0.2, mz, this.boardMat128, false);
                    }
                });
            } else {
                this._addBox(group, miniSecW - 0.08, 0.04, miniSecD - 0.08, mx, dockY + 0.16, mz, this.mats.slotEmpty, false);
            }
        });

        // 사각형 도킹 영역 시안 네온 하이라이트 프레임
        const dockOutline = new THREE.LineSegments(
            new THREE.EdgesGeometry(new THREE.BoxGeometry(dockW + 0.14, 0.32, dockD + 0.14)),
            new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.92 })
        );
        dockOutline.position.set(thX, dockY + 0.1, thZ);
        group.add(dockOutline);

        if (!isOverview) {
            const headLabel = this._createLabelMesh('TEST HEAD (HiFix)', 4.2, 0.72, 'rgba(15, 23, 42, 0.92)', '#cbd5e1', '#64748b');
            headLabel.position.set(thX, 0.9, thZ + thD / 2 + 0.32);
            group.add(headLabel);
        }

        // --- 좌측/중앙: T5833 32슬롯 (SITE #1 ~ #8) HiFix 보드 매트릭스 ---
        const matrixGroup = new THREE.Group();
        matrixGroup.position.set(-4.3, 2.25, 0.65);
        matrixGroup.rotation.x = 0.2;

        const deckW = 13.6;
        const deckD = 10.6;
        this._addBox(group, 0.48, 2.05, 0.48, -10.4, 1.12, -3.5, this.mats.t5833Dark);
        this._addBox(group, 0.48, 2.05, 0.48, 1.7, 1.12, -3.5, this.mats.t5833Dark);
        this._addBox(group, 0.48, 1.55, 0.48, -10.4, 0.88, 4.6, this.mats.t5833Dark);
        this._addBox(group, 0.48, 1.55, 0.48, 1.7, 0.88, 4.6, this.mats.t5833Dark);

        this._addBox(matrixGroup, deckW, 0.44, deckD, 0, 0, 0, this.mats.t5833Deck);

        if (!isOverview) {
            // 잘리지 않는 깔끔한 매트릭스 타이틀 (모니터와 겹치지 않도록 좌측 정렬 배치)
            const deckLabel = this._createLabelMesh(
                `T5833 HiFix 32-Slot (SITE #1~#8 · ${stats.used_slots}/32)`,
                12.4, 1.05, 'rgba(15, 23, 42, 0.94)', '#e2e8f0', '#38bdf8'
            );
            deckLabel.position.set(-0.4, 0.45, -deckD / 2 - 0.95);
            deckLabel.rotation.x = -0.2;
            matrixGroup.add(deckLabel);
        }

        // 테스트 헤드 사각형 도킹 베이 → 좌측 확대 매트릭스 연결 가이드라인 (상/하 2줄)
        const zoomMat = new THREE.LineDashedMaterial({
            color: 0x38bdf8, dashSize: 0.4, gapSize: 0.25, transparent: true, opacity: 0.72
        });
        [
            [new THREE.Vector3(thX - dockW / 2, dockY + 0.18, thZ - dockD / 2), new THREE.Vector3(2.5, 3.3, -4.4)],
            [new THREE.Vector3(thX - dockW / 2, dockY + 0.18, thZ + dockD / 2), new THREE.Vector3(2.5, 1.4, 5.6)]
        ].forEach((pts) => {
            const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), zoomMat);
            line.computeLineDistances();
            group.add(line);
        });

        // 8개 SITE 배치 (Row 1: #8/#7 ~ Row 4: #2/#1)
        const secW = 6.1;
        const secD = 2.15;
        const rowGap = 2.42;
        const colOffset = 3.25;

        sectors.forEach((sec) => {
            const sx = sec.side === 'L' ? -colOffset : colOffset;
            const sz = -1.5 * rowGap + (sec.row - 1) * rowGap;
            this._buildT5833Sector(matrixGroup, sec, sx, sz, secW, secD, itemsById, isOverview);
        });

        group.add(matrixGroup);

        // Shop T5833 점검·수리 로봇 (Tech-Bot) & 자동 테스트 프로브 스캐너 추가
        this.shopBot = this._createShopBot(group);
        this.shopBot.root.visible = this.robotsEnabled;

        this.probeRig = this._createTestProbeRig(matrixGroup, sectors);
        this.probeRig.root.visible = this.robotsEnabled;
    }

    _buildT5833Sector(parent, sector, x, z, secW, secD, itemsById, isOverview) {
        const secGroup = new THREE.Group();
        secGroup.position.set(x, 0.25, z);

        const isSelectedSector = this.highlightedSector === sector.sector_id;
        const containsHighlightedItem = this.highlightedItemId && this._sectorHasItem(sector, this.highlightedItemId);

        this._addBox(secGroup, secW, 0.14, secD, 0, 0.07, 0, this.mats.slotEmpty, false);

        if (sector.mode === '32Para' && sector.mount_32 && sector.mount_32.board_id) {
            // 32Para 보드 1장: 맨 왼쪽에만 노란색 Pad 1개 + 부속도 맨 왼쪽 Pad 1곳에만 장착
            this._addBox(secGroup, secW - 0.18, 0.22, secD - 0.18, 0, 0.24, 0, this.boardMat32);
            const frame = new THREE.LineSegments(
                new THREE.EdgesGeometry(new THREE.BoxGeometry(secW - 0.06, 0.28, secD - 0.06)),
                this.mats.border32
            );
            frame.position.y = 0.26;
            secGroup.add(frame);

            // 맨 왼쪽 Pad #1 위치에 부속 1세트만 장착
            const leftPadX = -secW / 2 + secW * 0.16;
            this._buildMountStack(secGroup, sector.mount_32, leftPadX, 0.36, 0, secW * 0.24, 1.38, itemsById);
        } else if (sector.mode === '128Para') {
            // 128Para 보드: 각 슬롯의 보드 1장에 노란색 Pad 4개 (2×2)
            const slotW = (secW - 0.3) / 4;
            const mounts = sector.mounts_128 || [];
            for (let k = 0; k < 4; k++) {
                const subX = -secW / 2 + 0.15 + slotW * (k + 0.5);
                const m = mounts[k];
                if (m && m.board_id) {
                    this._addBox(secGroup, slotW - 0.1, 0.22, secD - 0.22, subX, 0.24, 0, this.boardMat128);
                    const frame = new THREE.LineSegments(
                        new THREE.EdgesGeometry(new THREE.BoxGeometry(slotW - 0.04, 0.28, secD - 0.12)),
                        this.mats.border128
                    );
                    frame.position.set(subX, 0.26, 0);
                    secGroup.add(frame);
                    this._buildMountStack(secGroup, m, subX, 0.36, 0, slotW * 0.72, 1.3, itemsById);
                } else {
                    const emptySlot = new THREE.LineSegments(
                        new THREE.EdgesGeometry(new THREE.BoxGeometry(slotW - 0.12, 0.1, secD - 0.28)),
                        new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.55 })
                    );
                    emptySlot.position.set(subX, 0.16, 0);
                    secGroup.add(emptySlot);
                }
            }
        } else {
            const slotW = (secW - 0.3) / 4;
            for (let k = 0; k < 4; k++) {
                const subX = -secW / 2 + 0.15 + slotW * (k + 0.5);
                const emptySlot = new THREE.LineSegments(
                    new THREE.EdgesGeometry(new THREE.BoxGeometry(slotW - 0.12, 0.08, secD - 0.28)),
                    new THREE.LineBasicMaterial({ color: 0x334155, transparent: true, opacity: 0.65 })
                );
                emptySlot.position.set(subX, 0.15, 0);
                secGroup.add(emptySlot);
            }
        }

        if (isSelectedSector || containsHighlightedItem) {
            const hl = new THREE.LineSegments(
                new THREE.EdgesGeometry(new THREE.BoxGeometry(secW + 0.18, 0.85, secD + 0.18)),
                new THREE.LineBasicMaterial({ color: 0x38bdf8 })
            );
            hl.position.y = 0.45;
            secGroup.add(hl);
        }

        if (!isOverview) {
            // 크고 잘리지 않는 SITE #1 ~ #8 라벨
            const siteName = getSiteLabel(sector);
            const tag = this._createLabelMesh(
                siteName,
                1.75, 0.56,
                isSelectedSector ? 'rgba(14, 116, 144, 0.96)' : 'rgba(15, 23, 42, 0.92)',
                '#f8fafc',
                isSelectedSector ? '#38bdf8' : '#64748b'
            );
            tag.rotation.x = -Math.PI / 2;
            tag.position.set(sector.side === 'L' ? -secW / 2 - 1.05 : secW / 2 + 1.05, 0.14, 0);
            secGroup.add(tag);

            const hitMesh = new THREE.Mesh(
                new THREE.BoxGeometry(secW, 1.3, secD),
                new THREE.MeshBasicMaterial({ visible: false })
            );
            hitMesh.position.y = 0.6;
            hitMesh.userData = { clickType: 'shopSector', sectorId: sector.sector_id };
            secGroup.add(hitMesh);
            this.clickableMeshes.push(hitMesh);
        }

        parent.add(secGroup);
    }

    _buildMountStack(parent, mount, x, yStart, z, w, d, itemsById) {
        let curY = yStart;

        if (mount.rubber_id) {
            const h = 0.11;
            this._addBox(parent, w * 0.82, h, d * 0.78, x, curY + h / 2, z, this.mats.rubber);
            curY += h;
        }

        if (mount.mpga_id) {
            const h = 0.24;
            this._addBox(parent, w * 0.88, h, d * 0.82, x, curY + h / 2, z, this.mats.mpga);
            curY += h;
        }

        if (mount.debug_tool_id) {
            const toolItem = itemsById.get(mount.debug_tool_id);
            const isHeatSink = toolItem && toolItem.category === 'Heat Sink Debug Tool';
            if (isHeatSink) {
                this._addBox(parent, w * 0.92, 0.14, d * 0.86, x, curY + 0.07, z, this.mats.heatsinkTool);
                for (let f = -1; f <= 1; f++) {
                    this._addBox(parent, w * 0.12, 0.22, d * 0.82, x + f * (w * 0.28), curY + 0.25, z, this.mats.heatsinkTool, false);
                }
            } else {
                this._addBox(parent, w * 0.9, 0.24, d * 0.84, x, curY + 0.12, z, this.mats.latchTool);
                const knob = new THREE.Mesh(
                    new THREE.CylinderGeometry(w * 0.2, w * 0.2, 0.14, 12),
                    this.mats.rubber
                );
                knob.position.set(x, curY + 0.3, z);
                parent.add(knob);
            }
        }
    }

    _sectorHasItem(sector, itemId) {
        const check = (m) => m && (m.board_id === itemId || m.rubber_id === itemId || m.mpga_id === itemId || m.debug_tool_id === itemId);
        if (sector.mode === '32Para') return Boolean(check(sector.mount_32));
        if (sector.mode === '128Para') return (sector.mounts_128 || []).some(check);
        return false;
    }

    _handlePick(event) {
        const rect = this.renderer.domElement.getBoundingClientRect();
        this.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        this.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

        this.raycaster.setFromCamera(this.mouse, this.camera);
        const hits = this.raycaster.intersectObjects(this.clickableMeshes, false);
        if (!hits.length) return;

        const data = hits[0].object.userData;
        if (data.clickType === 'building' && this.callbacks.onSelectBuilding) {
            this.callbacks.onSelectBuilding(data.targetView);
        } else if (data.clickType === 'labZone' && this.callbacks.onSelectLabZone) {
            this.callbacks.onSelectLabZone(data.zoneName);
        } else if (data.clickType === 'shopSector' && this.callbacks.onSelectSector) {
            this.callbacks.onSelectSector(data.sectorId);
        }
    }

    resize() {
        const w = this.container.clientWidth;
        const h = this.container.clientHeight;
        if (w < 2 || h < 2) return;
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(w, h);
    }

    // =====================================================
    //  3. 디지털 트윈 로봇 생성 & 60fps 애니메이션
    // =====================================================

    /**
     * Lab실 자율주행 정리 로봇 (Lab-Bot)
     * - 선반 #1~#4, 캐비닛 #1~#4 사이 중앙 통로를 순회하며 부품 박스를 들어 올리고 스캔·정리
     */
    _createLabBot(parent) {
        const root = new THREE.Group();
        root.position.set(6.5, 0.24, 0.2);

        // 바퀴 + 하부 AGV 베이스
        const base = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.82, 0.42, 20), this.mats.botDark);
        base.position.y = 0.28;
        base.castShadow = true;
        root.add(base);

        const baseRing = new THREE.Mesh(new THREE.TorusGeometry(0.76, 0.055, 8, 24), this.mats.botCyan);
        baseRing.rotation.x = Math.PI / 2;
        baseRing.position.y = 0.42;
        root.add(baseRing);

        // 몸통
        const torso = this._addBox(root, 0.92, 1.05, 0.72, 0, 1.02, 0, this.mats.botWhite);
        torso.castShadow = true;
        // 가슴 상태 LED 바
        this._addBox(root, 0.52, 0.14, 0.08, 0, 1.2, 0.36, this.mats.botCyan, false);

        // 머리 + 회전형 LiDAR 돔
        const head = new THREE.Group();
        head.position.set(0, 1.82, 0);
        this._addBox(head, 0.72, 0.52, 0.62, 0, 0, 0, this.mats.botWhite);
        // 발광 바이저 (앞쪽 +Z)
        this._addBox(head, 0.58, 0.2, 0.08, 0, 0.02, 0.31, this.mats.botCyan, false);
        const lidar = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.2, 0.16, 16), this.mats.botDark);
        lidar.position.y = 0.34;
        const lidarDot = this._addBox(lidar, 0.08, 0.08, 0.22, 0, 0, 0.1, this.mats.botCyan, false);
        head.add(lidar);
        root.add(head);

        // 양팔 피벗 (앞쪽으로 부품 상자를 들고 위아래로 정리)
        const armPivot = new THREE.Group();
        armPivot.position.set(0, 1.32, 0.15);
        this._addBox(armPivot, 0.18, 0.18, 0.85, -0.58, 0, 0.38, this.mats.rackMetal);
        this._addBox(armPivot, 0.18, 0.18, 0.85, 0.58, 0, 0.38, this.mats.rackMetal);
        // 들고 있는 부품 트레이 (미니 보드/소켓 박스)
        const carryBox = this._addBox(armPivot, 0.96, 0.24, 0.62, 0, 0.06, 0.82, this.boardMat128);
        root.add(armPivot);

        // 재고 스캔 빔 (선반 앞에서만 점등)
        const scanBeam = new THREE.Mesh(new THREE.ConeGeometry(0.95, 2.2, 16, 1, true), this.mats.scanBeam);
        scanBeam.rotation.x = -Math.PI / 2;
        scanBeam.position.set(0, 1.82, 1.45);
        scanBeam.visible = false;
        root.add(scanBeam);

        parent.add(root);

        // 순회 경로: 선반 #1 -> 선반 #3 -> 캐비닛 #4 -> 캐비닛 #2 -> 선반 #2 -> 캐비닛 #1
        const stops = [
            { x: 7.2, z: -2.4, faceY: Math.PI, action: 'shelf' },
            { x: -2.4, z: -2.4, faceY: Math.PI, action: 'shelf' },
            { x: -7.2, z: 2.6, faceY: 0, action: 'cabinet' },
            { x: 2.4, z: 2.6, faceY: 0, action: 'cabinet' },
            { x: 2.4, z: -2.4, faceY: Math.PI, action: 'shelf' },
            { x: 7.2, z: 2.6, faceY: 0, action: 'cabinet' }
        ];

        return { root, head, lidar, lidarDot, armPivot, carryBox, scanBeam, stops };
    }

    /**
     * Shop T5833 점검·수리 엔지니어 로봇 (Tech-Bot)
     * - 테스트 헤드 앞에서 수리(스패너/스파크 효과), 모니터 앞에서 테스트 상태 점검 순회
     */
    _createShopBot(parent) {
        const root = new THREE.Group();
        root.position.set(3.8, 0.24, 4.2);

        // 산업용 캐터필러/바퀴 베이스
        this._addBox(root, 1.25, 0.38, 1.35, 0, 0.24, 0, this.mats.botDark);
        const neonBase = new THREE.Mesh(new THREE.TorusGeometry(0.68, 0.05, 8, 24), this.mats.botPurple);
        neonBase.rotation.x = Math.PI / 2;
        neonBase.position.y = 0.44;
        root.add(neonBase);

        // 몸통 (엔지니어링 퍼플/화이트 아머)
        this._addBox(root, 0.96, 1.12, 0.72, 0, 1.06, 0, this.mats.botWhite);
        this._addBox(root, 0.64, 0.34, 0.08, 0, 1.15, 0.37, this.mats.botPurple, false);

        // 머리 + 고글 바이저 + 안테나
        const head = new THREE.Group();
        head.position.set(0, 1.9, 0);
        this._addBox(head, 0.72, 0.54, 0.64, 0, 0, 0, this.mats.botWhite);
        this._addBox(head, 0.6, 0.22, 0.09, 0, 0.02, 0.32, this.mats.botOrange, false);
        this._addBox(head, 0.06, 0.42, 0.06, 0.28, 0.42, 0, this.mats.rackMetal, false);
        const antTip = new THREE.Mesh(new THREE.SphereGeometry(0.08, 10, 10), this.mats.botPurple);
        antTip.position.set(0.28, 0.65, 0);
        head.add(antTip);
        root.add(head);

        // 왼팔 (진단 태블릿/패드 보유)
        const leftArm = new THREE.Group();
        leftArm.position.set(-0.62, 1.38, 0.1);
        this._addBox(leftArm, 0.2, 0.2, 0.72, 0, 0, 0.32, this.mats.rackMetal);
        this._addBox(leftArm, 0.46, 0.34, 0.06, 0.08, 0.08, 0.72, this.mats.botCyan, false);
        root.add(leftArm);

        // 오른팔 (수리용 렌치/프로브 툴 + 스파크 효과)
        const rightArm = new THREE.Group();
        rightArm.position.set(0.62, 1.38, 0.1);
        this._addBox(rightArm, 0.2, 0.2, 0.78, 0, 0, 0.35, this.mats.rackMetal);
        this._addBox(rightArm, 0.12, 0.12, 0.48, 0, 0.05, 0.9, this.mats.botOrange);
        // 작업 스파크 파티클 3개
        const sparks = [];
        for (let i = 0; i < 3; i++) {
            const sp = new THREE.Mesh(new THREE.OctahedronGeometry(0.11, 0), this.mats.sparkMat);
            sp.position.set(0, 0.08, 1.2);
            sp.visible = false;
            rightArm.add(sp);
            sparks.push(sp);
        }
        root.add(rightArm);

        parent.add(root);

        // Shop 작업 순회 지점:
        // 0: 테스트 헤드 좌측 수리 -> 1: 테스트 헤드 전면 점검 -> 2: 모니터 앞 테스트 확인 -> 3: HiFix 우측 체결 점검
        const stops = [
            { x: 3.4, z: 2.6, faceY: Math.PI / 2, mode: 'repair' },
            { x: 7.4, z: 6.5, faceY: Math.PI, mode: 'repair' },
            { x: 3.3, z: -1.4, faceY: Math.PI, mode: 'monitor' },
            { x: 3.4, z: 0.4, faceY: -Math.PI / 2, mode: 'inspect' }
        ];

        return { root, head, leftArm, rightArm, sparks, stops };
    }

    /**
     * T5833 HiFix 32-Slot 상단 자동 테스트 프로브 스캐너 암
     * - 장착된 SITE 위를 순회하며 하강 -> 접촉 테스트(초록 PASS 링 점등) -> 이동
     */
    _createTestProbeRig(matrixGroup, sectors) {
        const root = new THREE.Group();

        // 장착된 SITE 타겟 목록 생성 (모두 비어있으면 기본 4개 지점 순회)
        const rowGap = 2.42;
        const colOffset = 3.25;
        const targets = [];
        sectors.forEach((sec) => {
            if (sec.mode === 'empty') return;
            const sx = sec.side === 'L' ? -colOffset : colOffset;
            const sz = -1.5 * rowGap + (sec.row - 1) * rowGap;
            if (sec.mode === '32Para' && sec.mount_32 && sec.mount_32.board_id) {
                // 32Para는 맨 왼쪽 Pad #1 위치를 테스트!
                targets.push({ x: sx - 2.08, z: sz });
            } else if (sec.mode === '128Para') {
                const slotW = (6.1 - 0.3) / 4;
                (sec.mounts_128 || []).slice(0, 4).forEach((m, k) => {
                    if (m && m.board_id) {
                        targets.push({ x: sx - 3.05 + 0.15 + slotW * (k + 0.5), z: sz });
                    }
                });
            }
        });
        if (!targets.length) {
            targets.push(
                { x: -3.25, z: -3.63 },
                { x: 3.25, z: -1.21 },
                { x: -3.25, z: 1.21 },
                { x: 3.25, z: 3.63 }
            );
        }

        // 이동식 가로 갠트리 브리지 (Z축 이동)
        const bridge = new THREE.Group();
        bridge.position.set(0, 2.05, targets[0].z);
        this._addBox(bridge, 13.8, 0.16, 0.24, 0, 0, 0, this.mats.rackMetal, false);
        this._addBox(bridge, 0.26, 2.0, 0.35, -6.9, -0.95, 0, this.mats.t5833Dark, false);
        this._addBox(bridge, 0.26, 2.0, 0.35, 6.9, -0.95, 0, this.mats.t5833Dark, false);

        // X축 이동 프로브 캐리지
        const carriage = new THREE.Group();
        carriage.position.set(targets[0].x, -0.1, 0);
        this._addBox(carriage, 0.72, 0.38, 0.56, 0, 0, 0, this.mats.botPurple);
        // 상하 승강 테스트 프로브 헤드
        const probeHead = new THREE.Group();
        const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1.05, 12), this.mats.heatsinkTool);
        rod.position.y = -0.55;
        probeHead.add(rod);
        const tip = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.26, 12), this.mats.botCyan);
        tip.rotation.x = Math.PI;
        tip.position.y = -1.16;
        probeHead.add(tip);
        carriage.add(probeHead);

        // 접촉 테스트 시 바닥에 번지는 초록 PASS 테스트 링
        const testRing = new THREE.Mesh(new THREE.RingGeometry(0.28, 0.52, 24), this.mats.testRing);
        testRing.rotation.x = -Math.PI / 2;
        testRing.position.set(0, -1.22, 0);
        testRing.visible = false;
        carriage.add(testRing);

        bridge.add(carriage);
        root.add(bridge);
        matrixGroup.add(root);

        return { root, bridge, carriage, probeHead, testRing, targets };
    }

    /**
     * 최단 각도 보간 유틸
     */
    _lerpAngle(current, target, alpha) {
        let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
        if (diff < -Math.PI) diff += Math.PI * 2;
        return current + diff * alpha;
    }

    _updateRobots(dt) {
        if (!this.robotsEnabled) return;
        this.animTime += dt;
        const t = this.animTime;

        // 1. Lab-Bot 순회 & 선반 정리/스캔 애니메이션
        if (this.labBot) {
            const { root, head, lidar, armPivot, carryBox, scanBeam, stops } = this.labBot;
            const segDur = 5.2; // 이동 2.4초 + 정리/스캔 2.8초
            const totalCycle = stops.length * segDur;
            const cycleT = t % totalCycle;
            const idx = Math.floor(cycleT / segDur);
            const localT = cycleT - idx * segDur;
            const cur = stops[idx];
            const prev = stops[(idx - 1 + stops.length) % stops.length];

            lidar.rotation.y += dt * 6.5;

            if (localT < 2.4) {
                // 부드러운 이동 구간 (easeInOut)
                const u = localT / 2.4;
                const ease = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
                const nx = prev.x + (cur.x - prev.x) * ease;
                const nz = prev.z + (cur.z - prev.z) * ease;
                root.position.set(nx, 0.24 + Math.abs(Math.sin(t * 10)) * 0.03, nz);

                const moveAngle = Math.atan2(cur.x - prev.x, cur.z - prev.z);
                root.rotation.y = this._lerpAngle(root.rotation.y, moveAngle, 0.14);
                armPivot.rotation.x = THREE.MathUtils.lerp(armPivot.rotation.x, 0, 0.12);
                head.rotation.y = THREE.MathUtils.lerp(head.rotation.y, 0, 0.12);
                scanBeam.visible = false;
                carryBox.visible = true;
            } else {
                // 선반/캐비닛 앞 정지 -> 팔 들어 정리 + 재고 스캔
                const workT = localT - 2.4;
                root.position.set(cur.x, 0.24, cur.z);
                root.rotation.y = this._lerpAngle(root.rotation.y, cur.faceY, 0.14);
                // 팔을 선반 높이로 올렸다 내리며 물건 정리 동작
                armPivot.rotation.x = -0.35 - Math.sin(workT * 3.4) * 0.28;
                head.rotation.y = Math.sin(workT * 2.8) * 0.26;
                scanBeam.visible = workT > 0.5 && workT < 2.3;
                carryBox.visible = true;
            }
        }

        // 2. Shop Tech-Bot 순회 & T5833 수리/점검 애니메이션
        if (this.shopBot) {
            const { root, head, leftArm, rightArm, sparks, stops } = this.shopBot;
            const segDur = 5.4;
            const totalCycle = stops.length * segDur;
            const cycleT = (t + 1.5) % totalCycle;
            const idx = Math.floor(cycleT / segDur);
            const localT = cycleT - idx * segDur;
            const cur = stops[idx];
            const prev = stops[(idx - 1 + stops.length) % stops.length];

            if (localT < 2.2) {
                const u = localT / 2.2;
                const ease = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
                root.position.set(
                    prev.x + (cur.x - prev.x) * ease,
                    0.24 + Math.abs(Math.sin(t * 11)) * 0.03,
                    prev.z + (cur.z - prev.z) * ease
                );
                const moveAngle = Math.atan2(cur.x - prev.x, cur.z - prev.z);
                root.rotation.y = this._lerpAngle(root.rotation.y, moveAngle, 0.14);
                rightArm.rotation.x = THREE.MathUtils.lerp(rightArm.rotation.x, 0, 0.14);
                leftArm.rotation.x = THREE.MathUtils.lerp(leftArm.rotation.x, 0, 0.14);
                sparks.forEach((sp) => { sp.visible = false; });
            } else {
                const workT = localT - 2.2;
                root.position.set(cur.x, 0.24, cur.z);
                root.rotation.y = this._lerpAngle(root.rotation.y, cur.faceY, 0.14);

                if (cur.mode === 'repair') {
                    // 오른손 수리 툴로 체결·수리 + 간헐적 스파크 반짝임
                    rightArm.rotation.x = -0.35 + Math.sin(workT * 12) * 0.26;
                    leftArm.rotation.x = -0.25;
                    head.rotation.x = 0.12;
                    const flash = Math.sin(workT * 18) > 0.45;
                    sparks.forEach((sp, si) => {
                        sp.visible = flash;
                        if (flash) {
                            const a = workT * 10 + si * 2.1;
                            sp.position.set(Math.cos(a) * 0.28, 0.08 + Math.sin(a * 1.4) * 0.22, 1.18 + Math.sin(a) * 0.15);
                            sp.rotation.set(a, a * 1.3, 0);
                        }
                    });
                } else {
                    // 모니터 / HiFix 진단 점검 (태블릿 확인 + 머리 끄덕임)
                    rightArm.rotation.x = -0.15;
                    leftArm.rotation.x = -0.42 + Math.sin(workT * 3) * 0.08;
                    head.rotation.x = -0.15 + Math.sin(workT * 4) * 0.1;
                    head.rotation.y = Math.sin(workT * 2.2) * 0.22;
                    sparks.forEach((sp) => { sp.visible = false; });
                }
            }
        }

        // 3. T5833 HiFix 자동 테스트 프로브 스캐너 암
        if (this.probeRig && this.probeRig.targets.length) {
            const { bridge, carriage, probeHead, testRing, targets } = this.probeRig;
            const stepDur = 2.6; // 이동 1.1초 + 하강/테스트 1.5초
            const cycleT = t % (targets.length * stepDur);
            const idx = Math.floor(cycleT / stepDur);
            const localT = cycleT - idx * stepDur;
            const cur = targets[idx];
            const prev = targets[(idx - 1 + targets.length) % targets.length];

            if (localT < 1.1) {
                const u = localT / 1.1;
                const ease = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
                bridge.position.z = prev.z + (cur.z - prev.z) * ease;
                carriage.position.x = prev.x + (cur.x - prev.x) * ease;
                probeHead.position.y = THREE.MathUtils.lerp(probeHead.position.y, 0.15, 0.2);
                testRing.visible = false;
            } else {
                const testT = localT - 1.1;
                bridge.position.z = cur.z;
                carriage.position.x = cur.x;
                // 프로브 하강 -> 보드 접촉 테스트 -> 상승
                const down = testT < 1.1 ? -0.45 : 0.1;
                probeHead.position.y = THREE.MathUtils.lerp(probeHead.position.y, down, 0.22);
                const pulseActive = testT > 0.25 && testT < 1.15;
                testRing.visible = pulseActive;
                if (pulseActive) {
                    const s = 0.75 + Math.sin((testT - 0.25) * 9) * 0.35;
                    testRing.scale.set(s, s, 1);
                }
            }
        }
    }

    _animate() {
        requestAnimationFrame(() => this._animate());
        const dt = Math.min(0.05, this.animClock.getDelta());

        if (this.cameraTransition) {
            this.camera.position.lerp(this.cameraTransition.targetPos, 0.11);
            this.controls.target.lerp(this.cameraTransition.targetLook, 0.11);
            if (
                this.camera.position.distanceTo(this.cameraTransition.targetPos) < 0.08 &&
                this.controls.target.distanceTo(this.cameraTransition.targetLook) < 0.08
            ) {
                this.cameraTransition = null;
            }
        }

        this._updateRobots(dt);
        this.controls.update();
        this.renderer.render(this.scene, this.camera);
    }
}
