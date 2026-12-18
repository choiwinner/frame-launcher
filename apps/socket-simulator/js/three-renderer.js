/**
 * Three.js 3D 소켓 시각화 렌더러
 * - Latch(Dial) 모드 및 HeatSink 모드의 실시간 3D CAD 뷰
 * - 단면(Cutaway) / 투시(X-Ray) / 전체(Solid) 표시 모드 지원
 * - 카메라 프리셋(입체/정면/측면/상단) 및 OrbitControls 인터랙션
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export class ThreeRenderer {
    /**
     * @param {HTMLElement} container - 3D 캔버스를 마운트할 컨테이너
     */
    constructor(container) {
        this.container = container;
        this.viewStyle = 'cutaway'; // 'cutaway' | 'xray' | 'solid'
        this.cameraTransition = null;
        this.isDisposed = false;
        this.lastMode = null;
        this.lastParams = null;

        // 씬 구성
        this.scene = new THREE.Scene();

        // 카메라
        const w = Math.max(container.clientWidth, 300);
        const h = Math.max(container.clientHeight, 300);
        this.camera = new THREE.PerspectiveCamera(36, w / h, 0.1, 200);
        this.camera.position.set(17, 14, 24);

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
        this.controls.dampingFactor = 0.07;
        this.controls.target.set(0, 6.2, 0);
        this.controls.minDistance = 10;
        this.controls.maxDistance = 65;
        this.controls.maxPolarAngle = Math.PI * 0.52;
        this.controls.addEventListener('start', () => {
            this.cameraTransition = null;
        });

        // 조명 & 바닥 그리드
        this._setupLights();
        this._setupFloor();

        // 공통 재질 캐시
        this._setupMaterials();

        // 조립체 루트 그룹
        this.assemblyGroup = new THREE.Group();
        this.scene.add(this.assemblyGroup);

        // 리사이즈 감시
        this.resizeObserver = new ResizeObserver(() => this.resize());
        this.resizeObserver.observe(container);

        // 렌더 루프 시작
        this._animate();
    }

    _setupLights() {
        this.hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x0f172a, 0.85);
        this.hemiLight.position.set(0, 30, 0);
        this.scene.add(this.hemiLight);

        const keyLight = new THREE.DirectionalLight(0xffffff, 1.55);
        keyLight.position.set(16, 28, 20);
        keyLight.castShadow = true;
        keyLight.shadow.mapSize.width = 1024;
        keyLight.shadow.mapSize.height = 1024;
        keyLight.shadow.camera.near = 2;
        keyLight.shadow.camera.far = 75;
        const d = 18;
        keyLight.shadow.camera.left = -d;
        keyLight.shadow.camera.right = d;
        keyLight.shadow.camera.top = d;
        keyLight.shadow.camera.bottom = -d;
        keyLight.shadow.bias = -0.0005;
        this.scene.add(keyLight);

        const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.55);
        fillLight.position.set(-18, 12, -14);
        this.scene.add(fillLight);

        const rimLight = new THREE.DirectionalLight(0xc084fc, 0.35);
        rimLight.position.set(0, 10, -24);
        this.scene.add(rimLight);
    }

    _setupFloor() {
        this.floorY = -1.65;
        this.floorGrid = new THREE.GridHelper(44, 44, 0x334155, 0x1e293b);
        this.floorGrid.position.y = this.floorY;
        this.floorGrid.material.opacity = 0.48;
        this.floorGrid.material.transparent = true;
        this.scene.add(this.floorGrid);

        this.shadowPlane = new THREE.Mesh(
            new THREE.PlaneGeometry(50, 50),
            new THREE.ShadowMaterial({ opacity: 0.32 })
        );
        this.shadowPlane.rotation.x = -Math.PI / 2;
        this.shadowPlane.position.y = this.floorY + 0.01;
        this.shadowPlane.receiveShadow = true;
        this.scene.add(this.shadowPlane);
    }

    /**
     * 다크 / 라이트 테마 전환 시 3D 바닥 그리드 및 환경 조명 조정
     * @param {'dark'|'light'} theme
     */
    setTheme(theme) {
        const isLight = theme === 'light';
        if (this.floorGrid) {
            this.scene.remove(this.floorGrid);
            this.floorGrid.geometry.dispose();
            if (Array.isArray(this.floorGrid.material)) {
                this.floorGrid.material.forEach((m) => m.dispose());
            } else if (this.floorGrid.material) {
                this.floorGrid.material.dispose();
            }
            this.floorGrid = new THREE.GridHelper(
                44,
                44,
                isLight ? 0x94a3b8 : 0x334155,
                isLight ? 0xcbd5e1 : 0x1e293b
            );
            this.floorGrid.position.y = this.floorY;
            this.floorGrid.material.opacity = isLight ? 0.65 : 0.48;
            this.floorGrid.material.transparent = true;
            this.scene.add(this.floorGrid);
        }
        if (this.shadowPlane && this.shadowPlane.material) {
            this.shadowPlane.material.opacity = isLight ? 0.16 : 0.32;
        }
        if (this.hemiLight) {
            this.hemiLight.groundColor.setHex(isLight ? 0xe2e8f0 : 0x0f172a);
            this.hemiLight.intensity = isLight ? 1.05 : 0.85;
        }
    }

    _setupMaterials() {
        this.mats = {
            pcb: new THREE.MeshStandardMaterial({
                color: 0x1b5e20, roughness: 0.42, metalness: 0.12
            }),
            pcbTrace: new THREE.MeshStandardMaterial({
                color: 0x2e7d32, roughness: 0.35, metalness: 0.25
            }),
            goldPad: new THREE.MeshStandardMaterial({
                color: 0xfbbf24, roughness: 0.25, metalness: 0.85
            }),
            rubber: new THREE.MeshStandardMaterial({
                color: 0xf59e0b, roughness: 0.65, metalness: 0.05
            }),
            mpga: new THREE.MeshStandardMaterial({
                color: 0x2563eb, roughness: 0.3, metalness: 0.25
            }),
            mpgaTop: new THREE.MeshStandardMaterial({
                color: 0x1d4ed8, roughness: 0.22, metalness: 0.4
            }),
            mpgaCrushed: new THREE.MeshStandardMaterial({
                color: 0xef4444, emissive: 0x991b1b, emissiveIntensity: 0.55,
                roughness: 0.35, metalness: 0.2
            }),
            metalLid: new THREE.MeshStandardMaterial({
                color: 0xcbd5e1, roughness: 0.28, metalness: 0.72
            }),
            pusher: new THREE.MeshStandardMaterial({
                color: 0x94a3b8, roughness: 0.32, metalness: 0.68
            }),
            screw: new THREE.MeshStandardMaterial({
                color: 0x64748b, roughness: 0.28, metalness: 0.82
            }),
            dialKnob: new THREE.MeshStandardMaterial({
                color: 0xe2e8f0, roughness: 0.22, metalness: 0.75
            }),
            dialCap: new THREE.MeshStandardMaterial({
                color: 0xf97316, roughness: 0.35, metalness: 0.15
            }),
            guide: new THREE.MeshStandardMaterial({
                color: 0x334155, roughness: 0.55, metalness: 0.2
            }),
            insert: new THREE.MeshStandardMaterial({
                color: 0x14b8a6, roughness: 0.35, metalness: 0.45
            }),
            heatsink: new THREE.MeshStandardMaterial({
                color: 0x94a3b8, roughness: 0.26, metalness: 0.76
            }),
            heatsinkFin: new THREE.MeshStandardMaterial({
                color: 0xcbd5e1, roughness: 0.22, metalness: 0.8
            }),
            gapHighlight: new THREE.MeshBasicMaterial({
                color: 0xfb923c, transparent: true, opacity: 0.26, depthWrite: false
            }),
            crushWire: new THREE.LineBasicMaterial({
                color: 0xf87171, transparent: true, opacity: 0.9
            })
        };
    }

    /**
     * 하우징 재질 생성 (투시 모드 대응)
     */
    _housingMat(baseMat) {
        if (this.viewStyle === 'xray') {
            const mat = baseMat.clone();
            mat.transparent = true;
            mat.opacity = 0.28;
            mat.depthWrite = false;
            return mat;
        }
        return baseMat;
    }

    /**
     * 표시 방식 변경 ('cutaway' | 'xray' | 'solid')
     */
    setViewStyle(style) {
        this.viewStyle = style;
        if (this.lastMode === 'Latch' && this.lastParams) {
            this.renderLatch(this.lastParams);
        } else if (this.lastMode === 'HeatSink' && this.lastParams) {
            this.renderHeatSink(this.lastParams);
        }
    }

    /**
     * 카메라 프리셋 이동
     * @param {'iso'|'front'|'side'|'top'} preset
     */
    setCameraPreset(preset) {
        const target = new THREE.Vector3(0, 6.2, 0);
        const positions = {
            iso: new THREE.Vector3(17, 14, 24),
            front: new THREE.Vector3(0, 6.8, 30),
            side: new THREE.Vector3(30, 6.8, 0.01),
            top: new THREE.Vector3(0, 32, 6)
        };
        const pos = positions[preset] || positions.iso;
        this.cameraTransition = {
            targetPos: pos,
            targetLook: target
        };
    }

    /**
     * 기존 조립체 메쉬 정리
     */
    _clearAssembly() {
        while (this.assemblyGroup.children.length > 0) {
            const obj = this.assemblyGroup.children[0];
            this.assemblyGroup.remove(obj);
            obj.traverse((child) => {
                if (child.geometry) child.geometry.dispose();
                if (child.material && !Object.values(this.mats).includes(child.material)) {
                    if (Array.isArray(child.material)) {
                        child.material.forEach((m) => m.dispose());
                    } else {
                        child.material.dispose();
                    }
                }
            });
        }
    }

    /**
     * 박스 메쉬 헬퍼 (중심 좌표 기준)
     */
    _addBox(parent, w, h, d, x, y, z, material, castShadow = true) {
        if (h <= 0.001 || w <= 0.001 || d <= 0.001) return null;
        const geo = new THREE.BoxGeometry(w, h, d);
        const mesh = new THREE.Mesh(geo, material);
        mesh.position.set(x, y, z);
        mesh.castShadow = castShadow;
        mesh.receiveShadow = true;
        parent.add(mesh);
        return mesh;
    }

    /**
     * 공통 PCB + Rubber Socket + MPGA Socket 빌드
     */
    _buildCoreStack(params, pcbWidth, pcbDepth, rubberW, mpgaW) {
        const { s_max, d_h, socket_val, heatsink_val, device_crushed, comp_len } = params;

        // 1. PCB (y: -1.6 ~ 0)
        const pcbH = 1.6;
        this._addBox(this.assemblyGroup, pcbWidth, pcbH, pcbDepth, 0, -pcbH / 2, 0, this.mats.pcb);
        // PCB 상단 패드 프레임 디테일
        this._addBox(this.assemblyGroup, pcbWidth - 1.2, 0.05, pcbDepth - 1.2, 0, 0.025, 0, this.mats.pcbTrace, false);

        // PCB 코너 마운팅 골드 링
        const cornerOffsets = [
            [-pcbWidth / 2 + 1.4, -pcbDepth / 2 + 1.4],
            [pcbWidth / 2 - 1.4, -pcbDepth / 2 + 1.4],
            [-pcbWidth / 2 + 1.4, pcbDepth / 2 - 1.4],
            [pcbWidth / 2 - 1.4, pcbDepth / 2 - 1.4]
        ];
        cornerOffsets.forEach(([cx, cz]) => {
            const ring = new THREE.Mesh(
                new THREE.CylinderGeometry(0.55, 0.55, 0.08, 16),
                this.mats.goldPad
            );
            ring.position.set(cx, 0.04, cz);
            this.assemblyGroup.add(ring);
        });

        // 2. Rubber Socket (실시간 압축 + 미세 횡팽창 표현)
        const bulge = 1 + Math.max(0, comp_len || 0) * 0.14;
        const effRubberW = rubberW * bulge;
        const socH = Math.max(0.08, socket_val);
        this._addBox(this.assemblyGroup, effRubberW, socH, effRubberW, 0, socH / 2, 0, this.mats.rubber);

        // Rubber 상단 미세 컨택트 핀 어레이 (5x5)
        const pinStep = (effRubberW * 0.72) / 4;
        const pinStart = -(effRubberW * 0.36);
        for (let ix = 0; ix < 5; ix++) {
            for (let iz = 0; iz < 5; iz++) {
                this._addBox(
                    this.assemblyGroup,
                    0.35,
                    0.06,
                    0.35,
                    pinStart + ix * pinStep,
                    socH + 0.02,
                    pinStart + iz * pinStep,
                    this.mats.goldPad,
                    false
                );
            }
        }

        // 3. MPGA Socket
        const mpgaBottom = socH;
        const mpgaHeight = device_crushed
            ? Math.max(0.5, heatsink_val - mpgaBottom)
            : d_h;
        const mpgaMat = device_crushed ? this.mats.mpgaCrushed : this.mats.mpga;
        this._addBox(
            this.assemblyGroup,
            mpgaW,
            mpgaHeight,
            mpgaW,
            0,
            mpgaBottom + mpgaHeight / 2,
            0,
            mpgaMat
        );

        // MPGA 상단 패키지 베벨 디테일
        if (!device_crushed) {
            this._addBox(
                this.assemblyGroup,
                mpgaW * 0.78,
                0.18,
                mpgaW * 0.78,
                0,
                mpgaBottom + mpgaHeight + 0.09,
                0,
                this.mats.mpgaTop,
                false
            );
        }

        // 과압축(Crushed) 시 원래 높이 와이어프레임 표시
        if (device_crushed) {
            const intendedTop = mpgaBottom + d_h;
            const crushH = Math.max(0.05, intendedTop - heatsink_val);
            const wireGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(mpgaW + 0.16, crushH, mpgaW + 0.16));
            const wire = new THREE.LineSegments(wireGeo, this.mats.crushWire);
            wire.position.set(0, heatsink_val + crushH / 2, 0);
            this.assemblyGroup.add(wire);
        }

        // 비접촉(Gap) 시 틈 영역 주황 반투명 하이라이트 표시
        const s_initial_stack = s_max + d_h;
        if (!device_crushed && heatsink_val >= s_initial_stack - 1e-5) {
            const gapH = Math.max(0.04, heatsink_val - (mpgaBottom + d_h));
            if (gapH > 0.02) {
                this._addBox(
                    this.assemblyGroup,
                    mpgaW * 0.96,
                    gapH,
                    mpgaW * 0.96,
                    0,
                    mpgaBottom + d_h + gapH / 2,
                    0,
                    this.mats.gapHighlight,
                    false
                );
            }
        }
    }

    /**
     * 3D 기준선 (Limit / Space / Target) 그리기
     */
    _addReferenceLine(y, width, depth, colorHex) {
        const hw = width / 2;
        const hd = depth / 2;
        const pts = [
            new THREE.Vector3(-hw, y, hd),
            new THREE.Vector3(hw, y, hd),
            new THREE.Vector3(hw, y, -hd),
            new THREE.Vector3(-hw, y, -hd),
            new THREE.Vector3(-hw, y, hd)
        ];
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        const mat = new THREE.LineDashedMaterial({
            color: colorHex,
            dashSize: 0.65,
            gapSize: 0.35,
            transparent: true,
            opacity: 0.9
        });
        const line = new THREE.Line(geo, mat);
        line.computeLineDistances();
        this.assemblyGroup.add(line);
    }

    // =====================================================
    //  Latch (Dial) 모드 3D 렌더링
    // =====================================================
    renderLatch(params) {
        this.lastMode = 'Latch';
        this.lastParams = params;
        this._clearAssembly();

        const { dial_val, space, val1, heatsink_val } = params;
        const pcbW = 24;
        const pcbD = 18;
        const lidOuterW = 13.6;
        const lidInnerW = 11.2;
        const lidDepth = 12.0;
        const lidTopY = 13.5;
        const lidRoofThick = 1.25;
        const legW = (lidOuterW - lidInnerW) / 2;

        // 1. PCB + Rubber + MPGA
        this._buildCoreStack(params, pcbW, pcbD, 7.6, 8.6);

        // 2. ㄷ자 Metal Lid
        const lidMat = this._housingMat(this.mats.metalLid);
        const isCutaway = this.viewStyle === 'cutaway';
        const effectiveDepth = isCutaway ? lidDepth * 0.62 : lidDepth;
        const zShift = isCutaway ? -(lidDepth - effectiveDepth) / 2 : 0;

        // 좌측 기둥
        this._addBox(
            this.assemblyGroup,
            legW, lidTopY, effectiveDepth,
            -(lidInnerW / 2 + legW / 2), lidTopY / 2, zShift,
            lidMat
        );
        // 우측 기둥
        this._addBox(
            this.assemblyGroup,
            legW, lidTopY, effectiveDepth,
            (lidInnerW / 2 + legW / 2), lidTopY / 2, zShift,
            lidMat
        );
        // 상판
        this._addBox(
            this.assemblyGroup,
            lidOuterW, lidRoofThick, effectiveDepth,
            0, lidTopY + lidRoofThick / 2, zShift,
            lidMat
        );
        // 뒷벽 (입체감 강화)
        this._addBox(
            this.assemblyGroup,
            lidInnerW, lidTopY, 0.9,
            0, lidTopY / 2, -lidDepth / 2 + 0.45,
            lidMat
        );

        // 3. Pusher (가압 블록)
        const pusherH = 1.8;
        const pusherW = 8.4;
        const pusherD = isCutaway ? 7.2 : 8.4;
        const pusherZ = isCutaway ? -0.4 : 0;
        const pusherMat = this._housingMat(this.mats.pusher);
        this._addBox(
            this.assemblyGroup,
            pusherW, pusherH, pusherD,
            0, heatsink_val + pusherH / 2, pusherZ,
            pusherMat
        );
        // Pusher 상단 리브
        for (let i = -3; i <= 3; i++) {
            this._addBox(
                this.assemblyGroup,
                0.22, 0.25, pusherD - 0.6,
                i * 1.1, heatsink_val + pusherH + 0.12, pusherZ,
                this.mats.heatsinkFin,
                false
            );
        }

        // 4. 다이얼 나사축 (Lead Screw) & 회전 노브
        const screwBottom = heatsink_val + pusherH;
        const screwTop = lidTopY + lidRoofThick + 0.8;
        const screwH = Math.max(0.6, screwTop - screwBottom);
        const dialAngle = ((dial_val - 8.0) / 3.0) * Math.PI * 2;

        const dialGroup = new THREE.Group();
        dialGroup.position.set(0, 0, 0);
        dialGroup.rotation.y = -dialAngle;

        const screwMesh = new THREE.Mesh(
            new THREE.CylinderGeometry(0.68, 0.68, screwH, 20),
            this.mats.screw
        );
        screwMesh.position.y = screwBottom + screwH / 2;
        screwMesh.castShadow = true;
        dialGroup.add(screwMesh);

        // 나사산 링 디테일
        for (let ty = screwBottom + 0.3; ty < screwTop - 0.2; ty += 0.38) {
            const thread = new THREE.Mesh(
                new THREE.TorusGeometry(0.68, 0.07, 8, 20),
                this.mats.metalLid
            );
            thread.rotation.x = Math.PI / 2;
            thread.position.y = ty;
            dialGroup.add(thread);
        }

        // 다이얼 노브 본체
        const knobY = lidTopY + lidRoofThick;
        const knobH = 1.65;
        const knob = new THREE.Mesh(
            new THREE.CylinderGeometry(2.35, 2.35, knobH, 32),
            this.mats.dialKnob
        );
        knob.position.y = knobY + knobH / 2;
        knob.castShadow = true;
        dialGroup.add(knob);

        // 노브 외곽 널링 홈 (16개)
        for (let k = 0; k < 16; k++) {
            const a = (k / 16) * Math.PI * 2;
            const rib = new THREE.Mesh(
                new THREE.BoxGeometry(0.16, knobH - 0.18, 0.22),
                this.mats.screw
            );
            rib.position.set(Math.cos(a) * 2.36, knobY + knobH / 2, Math.sin(a) * 2.36);
            rib.rotation.y = -a;
            dialGroup.add(rib);
        }

        // 상단 오렌지 DIAL 캡 & 회전 방향 지시 마커
        const capH = 0.45;
        const cap = new THREE.Mesh(
            new THREE.CylinderGeometry(1.45, 1.55, capH, 24),
            this.mats.dialCap
        );
        cap.position.y = knobY + knobH + capH / 2;
        dialGroup.add(cap);

        const pointer = new THREE.Mesh(
            new THREE.BoxGeometry(0.24, 0.12, 1.1),
            this.mats.dialKnob
        );
        pointer.position.set(0, knobY + knobH + capH + 0.05, 0.6);
        dialGroup.add(pointer);

        this.assemblyGroup.add(dialGroup);

        // 5. 기준 가이드선 (Limit: 빨강, Space: 하늘)
        this._addReferenceLine(val1, lidOuterW + 4.5, lidDepth + 3, 0xef4444);
        this._addReferenceLine(space, lidOuterW + 5.5, lidDepth + 4, 0x38bdf8);
    }

    // =====================================================
    //  HeatSink 모드 3D 렌더링
    // =====================================================
    renderHeatSink(params) {
        this.lastMode = 'HeatSink';
        this.lastParams = params;
        this._clearAssembly();

        const { g_h, i_h, h_g, val1, val2, heatsink_val } = params;
        const pcbW = 28;
        const pcbD = 20;

        // 1. PCB + Rubber + MPGA
        this._buildCoreStack(params, pcbW, pcbD, 7.2, 8.2);

        const isCutaway = this.viewStyle === 'cutaway';
        const depth = isCutaway ? 10.5 : 15.0;
        const zShift = isCutaway ? -2.2 : 0;

        // 2. Socket Guide (좌/우 + 뒷프레임)
        const guideInner = 4.4;
        const guideOuter = 11.4;
        const guideW = guideOuter - guideInner;
        const guideMat = this._housingMat(this.mats.guide);

        this._addBox(
            this.assemblyGroup,
            guideW, g_h, depth,
            -(guideInner + guideW / 2), g_h / 2, zShift,
            guideMat
        );
        this._addBox(
            this.assemblyGroup,
            guideW, g_h, depth,
            (guideInner + guideW / 2), g_h / 2, zShift,
            guideMat
        );
        // 뒷면 연결 가이드
        this._addBox(
            this.assemblyGroup,
            guideInner * 2, g_h, 2.0,
            0, g_h / 2, zShift - depth / 2 + 1.0,
            guideMat
        );

        // 3. Insert (좌/우 청록 메탈 인서트)
        const insertInner = 4.6;
        const insertOuter = 9.0;
        const insertW = insertOuter - insertInner;
        const insertMat = this._housingMat(this.mats.insert);

        this._addBox(
            this.assemblyGroup,
            insertW, i_h, depth * 0.86,
            -(insertInner + insertW / 2), g_h + i_h / 2, zShift,
            insertMat
        );
        this._addBox(
            this.assemblyGroup,
            insertW, i_h, depth * 0.86,
            (insertInner + insertW / 2), g_h + i_h / 2, zShift,
            insertMat
        );

        // 4. Heat Sink (홈 깊이 h_g 실시간 반영 + 상단/측면 방열핀)
        const hsMat = this._housingMat(this.mats.heatsink);
        const finMat = this._housingMat(this.mats.heatsinkFin);

        const grooveTopY = heatsink_val;           // 중앙 MPGA 접촉면
        const restBottomY = grooveTopY - h_g;      // Insert 상단 안착면
        const baseThick = 1.7;
        const centerTopY = grooveTopY + baseThick;
        const sideTopY = restBottomY + baseThick;

        // 중앙 메인 블록
        this._addBox(
            this.assemblyGroup,
            insertInner * 2, baseThick, depth,
            0, grooveTopY + baseThick / 2, zShift,
            hsMat
        );

        // 좌/우 상단 어깨 블록 (홈 단차 반영)
        const shoulderW = guideOuter - insertInner;
        this._addBox(
            this.assemblyGroup,
            shoulderW, baseThick, depth,
            -(insertInner + shoulderW / 2), restBottomY + baseThick / 2, zShift,
            hsMat
        );
        this._addBox(
            this.assemblyGroup,
            shoulderW, baseThick, depth,
            (insertInner + shoulderW / 2), restBottomY + baseThick / 2, zShift,
            hsMat
        );

        // 좌/우 외곽 스커트 (Insert 외측 ~ Guide 상단)
        const skirtW = guideOuter - insertOuter;
        const skirtH = Math.max(0.2, restBottomY - g_h);
        this._addBox(
            this.assemblyGroup,
            skirtW, skirtH, depth,
            -(insertOuter + skirtW / 2), g_h + skirtH / 2, zShift,
            hsMat
        );
        this._addBox(
            this.assemblyGroup,
            skirtW, skirtH, depth,
            (insertOuter + skirtW / 2), g_h + skirtH / 2, zShift,
            hsMat
        );

        // 측면 가로 방열핀 (좌/우 4단)
        const numSideFins = 4;
        const sideFinLen = skirtW + 0.55;
        for (let i = 0; i < numSideFins; i++) {
            const fy = g_h + (sideTopY - g_h) * ((i + 0.5) / numSideFins);
            this._addBox(
                this.assemblyGroup,
                sideFinLen, 0.28, depth + 0.15,
                -(guideOuter - sideFinLen / 2 + 0.25), fy, zShift,
                finMat,
                false
            );
            this._addBox(
                this.assemblyGroup,
                sideFinLen, 0.28, depth + 0.15,
                (guideOuter - sideFinLen / 2 + 0.25), fy, zShift,
                finMat,
                false
            );
        }

        // 상단 수직 방열핀 어레이 (15개)
        const finCount = 15;
        const finTopY = grooveTopY + 4.0;
        const finSpan = 16.4;
        for (let i = 0; i < finCount; i++) {
            const fx = -finSpan / 2 + (i / (finCount - 1)) * finSpan;
            const inCenter = Math.abs(fx) <= insertInner - 0.15;
            const finBotY = inCenter ? centerTopY : sideTopY;
            const finH = Math.max(0.4, finTopY - finBotY);
            this._addBox(
                this.assemblyGroup,
                0.26, finH, depth - 0.4,
                fx, finBotY + finH / 2, zShift,
                finMat
            );
        }

        // 5. 기준 가이드선 (Limit: 빨강, Target: 하늘)
        this._addReferenceLine(val1, guideOuter * 2 + 3.0, depth + 3.0, 0xef4444);
        this._addReferenceLine(val2, guideOuter * 2 + 4.0, depth + 4.0, 0x38bdf8);
    }

    resize() {
        if (this.isDisposed) return;
        const w = this.container.clientWidth;
        const h = this.container.clientHeight;
        if (w < 2 || h < 2) return;
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(w, h);
    }

    _animate() {
        if (this.isDisposed) return;
        requestAnimationFrame(() => this._animate());

        if (this.cameraTransition) {
            this.camera.position.lerp(this.cameraTransition.targetPos, 0.1);
            this.controls.target.lerp(this.cameraTransition.targetLook, 0.1);
            if (
                this.camera.position.distanceTo(this.cameraTransition.targetPos) < 0.08 &&
                this.controls.target.distanceTo(this.cameraTransition.targetLook) < 0.08
            ) {
                this.cameraTransition = null;
            }
        }

        this.controls.update();
        this.renderer.render(this.scene, this.camera);
    }
}
