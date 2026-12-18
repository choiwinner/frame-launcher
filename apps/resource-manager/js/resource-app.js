/**
 * 자원 관리 현황판 · 3D Digital Twin 프론트엔드 로직
 * - 조회: 누구나 가능 / 추가·수정·삭제·T5833 슬롯 편집: 관리자 모드 인증 필수
 * - 로컬 폴더 이미지(images/) 선택 및 자동 매칭 (파일 첨부 미사용)
 * - Three.js 3D 디지털 트윈(C56F Lab실 + C-Line 2F T5833) 양방향 연동
 */

const API_BASE = '/api/resources';
const TOKEN_STORAGE_KEY = 'resource_manager_admin_token';
const THEME_STORAGE_KEY = 'frame_launcher_theme';

const SHELF_LEVEL_OPTIONS = [
    { value: '', label: '미지정' },
    { value: '1단', label: '1단 (하단)' },
    { value: '2단', label: '2단' },
    { value: '3단', label: '3단' },
    { value: '4단', label: '4단 (상단)' }
];

const CABINET_LEVEL_OPTIONS = [
    { value: '', label: '미지정' },
    { value: 'B1 - 상단', label: 'B1 (상단) - 상단' },
    { value: 'B1 - 중단', label: 'B1 (상단) - 중단' },
    { value: 'B1 - 하단', label: 'B1 (상단) - 하단' },
    { value: 'B2 - 상단', label: 'B2 (하단) - 상단' },
    { value: 'B2 - 중단', label: 'B2 (하단) - 중단' },
    { value: 'B2 - 하단', label: 'B2 (하단) - 하단' }
];

const CABINET_LEVEL_ORDER = {
    'B1 - 상단': 1, 'B1 - 중단': 2, 'B1 - 하단': 3,
    'B2 - 상단': 4, 'B2 - 중단': 5, 'B2 - 하단': 6
};

const CATEGORY_ICONS = {
    'Board': '🟩',
    'MPGA Socket': '🔷',
    'Rubber Socket': '🟨',
    'Heat Sink Debug Tool': '🧊',
    'Latch Debug Tool': '🔧',
    '기타 부품': '📦'
};

class ResourceManagerApp {
    constructor() {
        this.state = null;
        this.isAdmin = false;
        // 보안을 위해 토큰은 브라우저 저장소에 남기지 않고 현재 앱 메모리에만 유지
        this.adminToken = '';
        try { sessionStorage.removeItem(TOKEN_STORAGE_KEY); } catch { /* 무시 */ }

        // 필터 상태
        this.activeCategory = 'all';
        this.locationFilter = 'all';
        this.labZoneFilter = 'all';
        this.searchQuery = '';
        this.showUnused = false;
        this.selectedItemId = null;
        this.selectedSectorId = 'R1-L';

        // 관리자 전용: 다중 선택 및 드래그 앤 드롭 순서 변경 상태
        this.checkedIds = new Set();
        this.draggingIds = [];
        this.isReordering = false;

        // 테마 상태
        this.theme = this._readSavedTheme();

        // 현재 편집 중인 모달의 대여 이력 임시 배열
        this.editingLoans = [];
        this.editingMode = 'view'; // 'view' | 'edit' | 'create'
        this.pendingActionAfterLogin = null;

        this.twin = null;
        this.init();
    }

    async init() {
        this.applyTheme(this.theme, false);
        this.bindEvents();
        this.setAdminState(false, '');
        await this.loadState();
        await this.initDigitalTwin();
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
        const btn = document.getElementById('btn-theme-toggle');
        if (btn) {
            btn.textContent = this.theme === 'light' ? '🌙 다크' : '☀️ 라이트';
        }
        if (this.twin && typeof this.twin.setTheme === 'function') {
            this.twin.setTheme(this.theme);
        }
        if (persist) {
            try { localStorage.setItem(THEME_STORAGE_KEY, this.theme); } catch { /* 무시 */ }
            try { window.parent?.postMessage({ type: 'frame-launcher-theme', theme: this.theme }, '*'); } catch { /* 무시 */ }
        }
    }

    async initDigitalTwin() {
        const container = document.getElementById('twin-container');
        try {
            const { DigitalTwinRenderer } = await import('./three-renderer.js?v=7');
            this.twin = new DigitalTwinRenderer(container, {
                onSelectBuilding: (targetView) => this.switchTwinView(targetView),
                onSelectLabZone: (zoneName) => this.handleSelectLabZoneFrom3D(zoneName),
                onSelectSector: (sectorId) => this.handleSelectSectorFrom3D(sectorId)
            });
            this.twin.setTheme(this.theme);
            if (this.state) {
                this.twin.updateData(this.state, { showUnused: this.showUnused });
            }
        } catch (err) {
            console.warn('3D 디지털 트윈 초기화 실패:', err);
            const fallback = document.createElement('div');
            fallback.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:var(--text-secondary);font-size:0.9rem;';
            fallback.textContent = 'WebGL 3D 뷰를 초기화할 수 없어 현황판 테이블 모드로 동작합니다.';
            container.appendChild(fallback);
        }
    }

    // =====================================================
    //  API 통신 헬퍼
    // =====================================================
    async apiRequest(path, options = {}) {
        const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
        if (this.adminToken) {
            headers['X-Admin-Token'] = this.adminToken;
        }
        const res = await fetch(`${API_BASE}${path}`, Object.assign({}, options, { headers }));
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            if (res.status === 401 && this.isAdmin) {
                this.setAdminState(false, '');
            }
            throw new Error(data.detail || `요청 실패 (${res.status})`);
        }
        return data;
    }

    async verifySavedToken() {
        if (!this.adminToken) {
            this.setAdminState(false, '');
            return;
        }
        try {
            const res = await this.apiRequest('/auth/verify');
            this.setAdminState(Boolean(res.authenticated), res.authenticated ? this.adminToken : '');
        } catch {
            this.setAdminState(false, '');
        }
    }

    setAdminState(isAdmin, token) {
        this.isAdmin = isAdmin;
        this.adminToken = token || '';
        try { sessionStorage.removeItem(TOKEN_STORAGE_KEY); } catch { /* 무시 */ }

        document.getElementById('btn-admin-login').hidden = isAdmin;
        document.getElementById('admin-toolbar').hidden = !isAdmin;
        const inlineAddBtn = document.getElementById('btn-add-item-inline');
        if (inlineAddBtn) inlineAddBtn.hidden = !isAdmin;
        const syncBar = document.getElementById('shop-sync-bar');
        if (syncBar) syncBar.hidden = !isAdmin;

        // 관리자 전용 순서/선택 열 제어
        const thSelect = document.getElementById('th-select');
        const thOrder = document.getElementById('th-order');
        if (thSelect) thSelect.hidden = !isAdmin;
        if (thOrder) thOrder.hidden = !isAdmin;

        // 관리자 잠금 시 열려 있던 편집 전용 모달 및 선택 초기화
        if (!isAdmin) {
            this.checkedIds.clear();
            const shopModal = document.getElementById('shop-modal');
            if (shopModal) shopModal.hidden = true;
        }
        this.updateBulkOrderBar();

        if (this.state) {
            this.renderTable();
        }
    }

    async loadState(showToastMsg = false) {
        try {
            this.state = await this.apiRequest('/');
            this.renderAll();
            if (showToastMsg) this.showToast('현황 및 이미지 폴더를 새로고침했습니다.', 'ok');
        } catch (err) {
            this.showToast(`데이터 로드 실패: ${err.message}`, 'err');
        }
    }

    // =====================================================
    //  이벤트 바인딩
    // =====================================================
    bindEvents() {
        // 상단 액션
        document.getElementById('btn-theme-toggle').addEventListener('click', () => {
            this.applyTheme(this.theme === 'light' ? 'dark' : 'light', true);
        });
        window.addEventListener('storage', (e) => {
            if (e.key === THEME_STORAGE_KEY && (e.newValue === 'light' || e.newValue === 'dark')) {
                this.applyTheme(e.newValue, false);
            }
        });
        window.addEventListener('message', (e) => {
            if (e.data && e.data.type === 'frame-launcher-theme') {
                this.applyTheme(e.data.theme, false);
            }
        });

        document.getElementById('btn-open-manual').addEventListener('click', () => {
            document.getElementById('manual-modal').hidden = false;
        });
        document.getElementById('btn-refresh').addEventListener('click', () => this.loadState(true));
        document.getElementById('btn-open-shop').addEventListener('click', () => this.openShopModal());
        document.getElementById('btn-admin-login').addEventListener('click', () => this.openAuthModal());
        document.getElementById('btn-admin-logout').addEventListener('click', () => this.handleLogout());
        document.getElementById('btn-change-pw').addEventListener('click', () => this.openPasswordModal());
        document.getElementById('btn-add-item').addEventListener('click', () => this.openCreateItemModal());
        document.getElementById('btn-add-item-inline').addEventListener('click', () => {
            if (this.isAdmin) this.openCreateItemModal();
        });

        // 앱(모달/탭) 종료 또는 새로고침 시 관리자 세션 자동 잠금(서버 토큰 폐기)
        const autoLockOnExit = () => {
            if (!this.adminToken) return;
            const tok = this.adminToken;
            this.isAdmin = false;
            this.adminToken = '';
            try {
                fetch(`${API_BASE}/auth/logout`, {
                    method: 'POST',
                    headers: { 'X-Admin-Token': tok },
                    keepalive: true
                });
            } catch {
                // 종료 중 예외 무시
            }
        };
        window.addEventListener('pagehide', autoLockOnExit);
        window.addEventListener('beforeunload', autoLockOnExit);

        // 분류 선택 시 "+ 새 분류 직접 입력..." 토글
        document.getElementById('item-category').addEventListener('change', (e) => {
            const customInput = document.getElementById('item-category-custom');
            const isCustom = e.target.value === '__custom__';
            customInput.hidden = !isCustom;
            customInput.required = isCustom;
            if (isCustom) customInput.focus();
        });

        // 3D 카메라 전환 버튼
        document.querySelectorAll('[data-twin-view]').forEach((btn) => {
            btn.addEventListener('click', () => {
                this.switchTwinView(btn.dataset.twinView);
            });
        });

        // 로봇 애니메이션 ON/OFF 토글
        const robotsBtn = document.getElementById('btn-toggle-robots');
        let robotsOn = true;
        robotsBtn.addEventListener('click', () => {
            robotsOn = !robotsOn;
            robotsBtn.classList.toggle('active-hud', robotsOn);
            robotsBtn.textContent = robotsOn ? '🤖 로봇 ON' : '🤖 로봇 OFF';
            if (this.twin) this.twin.setRobotsEnabled(robotsOn);
        });

        // 3D 뷰포트 높이 전환
        const toggleBtn = document.getElementById('btn-toggle-twin-height');
        toggleBtn.addEventListener('click', () => {
            const sec = document.getElementById('twin-section');
            const expanded = sec.classList.toggle('expanded');
            toggleBtn.textContent = expanded ? '⤡ 기본 크기' : '⤢ 크게 보기';
            setTimeout(() => { if (this.twin) this.twin.resize(); }, 280);
        });

        // 3D 선택 HUD 닫기
        document.getElementById('btn-clear-twin-sel').addEventListener('click', () => {
            document.getElementById('twin-selection-hud').hidden = true;
            this.labZoneFilter = 'all';
            document.getElementById('filter-lab-zone').value = 'all';
            if (this.twin) this.twin.setHighlights({ zone: null, sector: null, itemId: this.selectedItemId });
            this.renderTable();
        });

        // 필터 & 검색
        document.getElementById('filter-location').addEventListener('change', (e) => {
            this.locationFilter = e.target.value;
            this.renderTable();
        });
        document.getElementById('filter-lab-zone').addEventListener('change', (e) => {
            this.labZoneFilter = e.target.value;
            if (this.twin) {
                const z = this.labZoneFilter === 'all' ? null : this.labZoneFilter;
                this.twin.setHighlights({ zone: z, itemId: this.selectedItemId });
                if (z) {
                    this._syncTwinViewButtons('lab');
                    this.twin.focusOnLabZone(z);
                }
            }
            this.renderTable();
        });
        document.getElementById('search-input').addEventListener('input', (e) => {
            this.searchQuery = e.target.value.trim().toLowerCase();
            this.renderTable();
        });

        // 미사용 자원 보기 토글
        document.getElementById('btn-toggle-unused').addEventListener('click', () => {
            this.showUnused = !this.showUnused;
            this.renderAll();
        });

        // Lab실 구역 변경 시 단/칸 옵션 자동 전환 (선반: 1~4단 / 캐비닛: B1·B2 상·중·하)
        document.getElementById('item-lab-zone').addEventListener('change', (e) => {
            this.populateLabLevelOptions(e.target.value, '');
        });

        // 관리자 전용: 전체 선택 & 다중 순서 일괄 이동 버튼
        document.getElementById('check-all-items').addEventListener('change', (e) => {
            if (!this.isAdmin) return;
            const visible = this.getFilteredItems();
            if (e.target.checked) {
                visible.forEach((it) => this.checkedIds.add(it.id));
            } else {
                visible.forEach((it) => this.checkedIds.delete(it.id));
            }
            this.renderTable();
            this.updateBulkOrderBar();
        });
        document.getElementById('btn-bulk-top').addEventListener('click', () => this.moveSelectedItems('top'));
        document.getElementById('btn-bulk-up').addEventListener('click', () => this.moveSelectedItems('up'));
        document.getElementById('btn-bulk-down').addEventListener('click', () => this.moveSelectedItems('down'));
        document.getElementById('btn-bulk-bottom').addEventListener('click', () => this.moveSelectedItems('bottom'));
        document.getElementById('btn-bulk-clear').addEventListener('click', () => {
            this.checkedIds.clear();
            this.renderTable();
            this.updateBulkOrderBar();
        });

        // 모달 닫기 공통
        document.querySelectorAll('[data-close-modal]').forEach((btn) => {
            btn.addEventListener('click', () => {
                document.getElementById(btn.dataset.closeModal).hidden = true;
            });
        });
        document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
            backdrop.addEventListener('click', (e) => {
                if (e.target === backdrop) backdrop.hidden = true;
            });
        });

        // 관리자 로그인 폼
        document.getElementById('auth-form').addEventListener('submit', (e) => this.handleLoginSubmit(e));

        // 비밀번호 변경 폼
        document.getElementById('password-form').addEventListener('submit', (e) => this.handlePasswordChange(e));

        // 품목 추가/수정 폼
        document.getElementById('item-form').addEventListener('submit', (e) => this.handleItemSave(e));
        document.getElementById('btn-delete-item').addEventListener('click', () => this.handleItemDelete());
        document.getElementById('item-image-select').addEventListener('change', () => this.updateItemImagePreview());
        document.getElementById('btn-rescan-images').addEventListener('click', () => this.rescanImages());
        document.getElementById('btn-add-loan').addEventListener('click', () => this.handleAddLoanRow());

        // 수량 정합성 실시간 체크
        ['item-total-qty', 'item-lab-qty', 'item-shop-qty', 'item-lent-qty', 'item-borrowed-qty'].forEach((id) => {
            document.getElementById(id).addEventListener('input', () => this.updateModalQtyBalance());
        });

        // T5833 수량 일괄 동기화
        document.getElementById('btn-sync-shop-qty').addEventListener('click', () => this.handleSyncShopQty());
    }

    // =====================================================
    //  전체 렌더링
    // =====================================================
    renderAll() {
        if (!this.state) return;
        this.renderKpis();
        this.renderUnusedToggleButton();
        this.renderCategoryTabs();
        this.renderTable();
        this.updateBulkOrderBar();
        if (this.twin) {
            this.twin.updateData(this.state, { showUnused: this.showUnused });
        }
    }

    renderUnusedToggleButton() {
        const btn = document.getElementById('btn-toggle-unused');
        if (!btn || !this.state) return;
        const unusedCount = this.state.summary?.unused_item_count ??
            (this.state.items || []).filter((i) => i.is_unused).length;
        btn.classList.toggle('btn-toggle-active', this.showUnused);
        btn.textContent = this.showUnused
            ? `👁️ 미사용 자원 숨기기 (${unusedCount})`
            : `👁️ 미사용 자원 보기 (${unusedCount})`;
    }

    renderKpis() {
        const s = this.state.summary;
        const shop = this.state.shop_stats;
        const activeCount = s.active_item_count ?? s.item_count;
        const unusedCount = s.unused_item_count ?? 0;
        document.getElementById('kpi-total').textContent = `${s.total_qty}`;
        document.getElementById('kpi-item-count').textContent = unusedCount > 0
            ? `사용 중 ${activeCount}종 · 미사용 ${unusedCount}종`
            : `등록 ${activeCount}종`;
        document.getElementById('kpi-lab').textContent = `${s.lab_qty}`;
        document.getElementById('kpi-shop').textContent = `${s.shop_qty}`;
        document.getElementById('kpi-t5833-slots').textContent =
            `T5833 ${shop.used_slots}/${shop.total_slots} 슬롯 (32P ${shop.count_32para} · 128P ${shop.count_128para})`;
        document.getElementById('kpi-lent').textContent = `${s.lent_out_qty}`;
        document.getElementById('kpi-borrowed').textContent = `${s.borrowed_in_qty}`;
    }

    renderCategoryTabs() {
        const container = document.getElementById('category-tabs');
        const allItems = this.state.items || [];
        const items = this.showUnused ? allItems : allItems.filter((i) => !i.is_unused);
        const cats = ['all', ...(this.state.categories || [])];

        container.innerHTML = cats.map((cat) => {
            const label = cat === 'all' ? '전체' : cat;
            const count = cat === 'all' ? items.length : items.filter((i) => i.category === cat).length;
            const active = this.activeCategory === cat ? 'active' : '';
            return `<button type="button" class="cat-tab ${active}" data-cat="${escapeHtml(cat)}">${escapeHtml(label)} <span class="cat-count">${count}</span></button>`;
        }).join('');

        container.querySelectorAll('.cat-tab').forEach((btn) => {
            btn.addEventListener('click', () => {
                this.activeCategory = btn.dataset.cat;
                this.renderCategoryTabs();
                this.renderTable();
            });
        });
    }

    getFilteredItems() {
        const items = this.state?.items || [];
        return items.filter((it) => {
            if (!this.showUnused && it.is_unused) return false;
            if (this.activeCategory !== 'all' && it.category !== this.activeCategory) return false;
            if (this.locationFilter === 'lab' && it.lab_qty <= 0) return false;
            if (this.locationFilter === 'shop' && it.shop_qty <= 0 && it.mounted_in_t5833 <= 0) return false;
            if (this.locationFilter === 'lent' && it.lent_out_qty <= 0) return false;
            if (this.locationFilter === 'borrowed' && it.borrowed_in_qty <= 0) return false;
            if (this.labZoneFilter !== 'all' && it.lab_zone !== this.labZoneFilter) return false;

            if (this.searchQuery) {
                const hay = [
                    it.name, it.category, it.manufacturer, it.spec, it.lab_zone, it.lab_level, it.note,
                    ...(it.loans || []).map((l) => `${l.person} ${l.department}`)
                ].join(' ').toLowerCase();
                if (!hay.includes(this.searchQuery)) return false;
            }
            return true;
        });
    }

    renderTable() {
        const tbody = document.getElementById('resource-tbody');
        const list = this.getFilteredItems();
        const colSpan = this.isAdmin ? 12 : 10;

        // 전체 선택 체크박스 상태 동기화
        const checkAll = document.getElementById('check-all-items');
        if (checkAll) {
            checkAll.checked = this.isAdmin && list.length > 0 && list.every((it) => this.checkedIds.has(it.id));
            checkAll.indeterminate = this.isAdmin && !checkAll.checked && list.some((it) => this.checkedIds.has(it.id));
        }

        if (!list.length) {
            tbody.innerHTML = `<tr><td colspan="${colSpan}" class="empty-cell">조건에 해당하는 자원 항목이 없습니다.</td></tr>`;
            return;
        }

        tbody.innerHTML = list.map((it, idx) => {
            const icon = CATEGORY_ICONS[it.category] || '📦';
            const thumb = it.resolved_image
                ? `<img src="${escapeHtml(it.resolved_image)}" alt="${escapeHtml(it.name)}" loading="lazy">`
                : `<span>${icon}</span>`;

            const paraChip = it.para_type === '32Para'
                ? '<span class="pill pill-32">32Para</span>'
                : (it.para_type === '128Para'
                    ? '<span class="pill pill-128">128Para</span>'
                    : (it.para_type ? `<span class="pill pill-para-other">${escapeHtml(it.para_type)}</span>` : ''));

            const unusedChip = it.is_unused ? '<span class="pill pill-unused">미사용</span>' : '';

            const zoneText = it.lab_zone
                ? `<span class="pill pill-zone">${escapeHtml(it.lab_zone)}${it.lab_level ? ' · ' + escapeHtml(it.lab_level) : ''}</span>`
                : '<span class="text-muted-sm">미지정</span>';

            const mountedBadge = it.mounted_in_t5833 > 0
                ? `<span class="pill pill-mounted" title="T5833 설비 장착 수량">T5833 ${it.mounted_in_t5833}</span>`
                : '';

            const balanceBadge = it.qty_diff === 0
                ? '<span class="pill pill-ok">일치</span>'
                : `<span class="pill pill-warn" title="(Lab+Shop+반출) - (보유+대여)">차이 ${it.qty_diff > 0 ? '+' : ''}${it.qty_diff}</span>`;

            const metaParts = [it.manufacturer, it.spec].filter(Boolean).join(' · ');
            const isChecked = this.isAdmin && this.checkedIds.has(it.id);
            const rowClasses = [
                this.selectedItemId === it.id ? 'row-selected' : '',
                isChecked ? 'row-checked' : '',
                it.is_unused ? 'row-unused' : ''
            ].filter(Boolean).join(' ');
            const actionLabel = this.isAdmin ? '✏️ 수정' : '🔍 상세';

            const adminCells = this.isAdmin ? `
                <td class="admin-col center">
                    <input type="checkbox" class="row-checkbox" data-id="${escapeHtml(it.id)}" ${isChecked ? 'checked' : ''} aria-label="${escapeHtml(it.name)} 선택">
                </td>
                <td class="admin-col center">
                    <div class="order-controls">
                        <span class="drag-handle" title="드래그하여 순서 변경 (체크 시 묶음 이동)">⋮⋮</span>
                        <button type="button" class="order-btn btn-move-up" data-id="${escapeHtml(it.id)}" ${idx === 0 ? 'disabled' : ''} title="위로 이동">▲</button>
                        <button type="button" class="order-btn btn-move-down" data-id="${escapeHtml(it.id)}" ${idx === list.length - 1 ? 'disabled' : ''} title="아래로 이동">▼</button>
                    </div>
                </td>
            ` : '';

            return `
                <tr data-item-id="${escapeHtml(it.id)}" class="${rowClasses}" ${this.isAdmin ? 'draggable="true"' : ''}>
                    ${adminCells}
                    <td><div class="thumb-box">${thumb}</div></td>
                    <td>
                        <div class="item-name-cell">
                            <div class="item-name-row">
                                <span class="pill pill-cat">${escapeHtml(it.category)}</span>
                                <span class="item-title">${escapeHtml(it.name)}</span>
                                ${paraChip}
                                ${unusedChip}
                            </div>
                            ${metaParts ? `<span class="item-meta">${escapeHtml(metaParts)}</span>` : ''}
                        </div>
                    </td>
                    <td>${zoneText}</td>
                    <td class="num">${it.total_qty}</td>
                    <td class="num qty-lab">${it.lab_qty}</td>
                    <td class="num qty-shop">${it.shop_qty}${mountedBadge}</td>
                    <td class="num qty-lent">${it.lent_out_qty}</td>
                    <td class="num qty-borrowed">${it.borrowed_in_qty}</td>
                    <td class="center">${balanceBadge}</td>
                    <td class="center">
                        <button type="button" class="btn btn-sm btn-ghost btn-open-item" data-id="${escapeHtml(it.id)}">${actionLabel}</button>
                    </td>
                </tr>
            `;
        }).join('');

        // 행 클릭 → 3D 포커스, 버튼 클릭 → 상세/수정 모달
        tbody.querySelectorAll('tr[data-item-id]').forEach((tr) => {
            const itemId = tr.dataset.itemId;
            tr.addEventListener('click', (e) => {
                if (e.target.closest('.btn-open-item, .row-checkbox, .order-controls')) return;
                this.focusItemIn3D(itemId);
            });

            // 관리자 전용: 드래그 앤 드롭 (단일 + 다중 묶음 이동)
            if (this.isAdmin) {
                tr.addEventListener('dragstart', (e) => {
                    // 선택된 항목 중 하나를 드래그하면 선택된 모든 항목을 묶음으로 이동
                    if (this.checkedIds.has(itemId) && this.checkedIds.size > 1) {
                        const visibleIds = list.map((x) => x.id);
                        this.draggingIds = visibleIds.filter((id) => this.checkedIds.has(id));
                    } else {
                        this.draggingIds = [itemId];
                    }
                    tr.classList.add('row-dragging');
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', this.draggingIds.join(','));
                });

                tr.addEventListener('dragend', () => {
                    this.draggingIds = [];
                    tbody.querySelectorAll('tr').forEach((r) => {
                        r.classList.remove('row-dragging', 'drop-before', 'drop-after');
                    });
                });

                tr.addEventListener('dragover', (e) => {
                    if (!this.draggingIds.length || this.draggingIds.includes(itemId)) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    const rect = tr.getBoundingClientRect();
                    const isAfter = (e.clientY - rect.top) > rect.height / 2;
                    tr.classList.toggle('drop-before', !isAfter);
                    tr.classList.toggle('drop-after', isAfter);
                });

                tr.addEventListener('dragleave', () => {
                    tr.classList.remove('drop-before', 'drop-after');
                });

                tr.addEventListener('drop', (e) => {
                    e.preventDefault();
                    const rect = tr.getBoundingClientRect();
                    const placeAfter = (e.clientY - rect.top) > rect.height / 2;
                    tr.classList.remove('drop-before', 'drop-after');
                    if (this.draggingIds.length && !this.draggingIds.includes(itemId)) {
                        this.dropItemsRelativeTo(this.draggingIds, itemId, placeAfter);
                    }
                });
            }
        });

        // 체크박스 & 상/하 이동 버튼 이벤트
        tbody.querySelectorAll('.row-checkbox').forEach((cb) => {
            cb.addEventListener('click', (e) => e.stopPropagation());
            cb.addEventListener('change', () => {
                const id = cb.dataset.id;
                if (cb.checked) this.checkedIds.add(id);
                else this.checkedIds.delete(id);
                this.renderTable();
                this.updateBulkOrderBar();
            });
        });

        tbody.querySelectorAll('.btn-move-up').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.moveItems([btn.dataset.id], 'up');
            });
        });

        tbody.querySelectorAll('.btn-move-down').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.moveItems([btn.dataset.id], 'down');
            });
        });

        tbody.querySelectorAll('.btn-open-item').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.openItemModal(btn.dataset.id);
            });
        });
    }

    // =====================================================
    //  관리자 전용: 단일 / 다중 선택 순서 변경 로직
    // =====================================================
    updateBulkOrderBar() {
        const bar = document.getElementById('bulk-order-bar');
        const countEl = document.getElementById('bulk-selected-count');
        if (!bar || !countEl) return;

        // 존재하지 않는 ID 정리
        const validIds = new Set((this.state?.items || []).map((i) => i.id));
        for (const id of Array.from(this.checkedIds)) {
            if (!validIds.has(id)) this.checkedIds.delete(id);
        }

        const count = this.checkedIds.size;
        bar.hidden = !this.isAdmin || count === 0;
        countEl.textContent = `${count}개 선택됨`;
    }

    moveSelectedItems(direction) {
        if (!this.isAdmin || this.checkedIds.size === 0) return;
        const visibleIds = this.getFilteredItems().map((i) => i.id);
        const targetIds = visibleIds.filter((id) => this.checkedIds.has(id));
        if (!targetIds.length) return;
        this.moveItems(targetIds, direction);
    }

    async moveItems(movingIds, direction) {
        if (!this.isAdmin || this.isReordering || !movingIds.length) return;
        const visibleIds = this.getFilteredItems().map((i) => i.id);
        const movingSet = new Set(movingIds);
        let nextVisible = [...visibleIds];

        if (direction === 'top') {
            const picked = nextVisible.filter((id) => movingSet.has(id));
            const rest = nextVisible.filter((id) => !movingSet.has(id));
            nextVisible = [...picked, ...rest];
        } else if (direction === 'bottom') {
            const picked = nextVisible.filter((id) => movingSet.has(id));
            const rest = nextVisible.filter((id) => !movingSet.has(id));
            nextVisible = [...rest, ...picked];
        } else if (direction === 'up') {
            for (let i = 1; i < nextVisible.length; i++) {
                if (movingSet.has(nextVisible[i]) && !movingSet.has(nextVisible[i - 1])) {
                    [nextVisible[i - 1], nextVisible[i]] = [nextVisible[i], nextVisible[i - 1]];
                }
            }
        } else if (direction === 'down') {
            for (let i = nextVisible.length - 2; i >= 0; i--) {
                if (movingSet.has(nextVisible[i]) && !movingSet.has(nextVisible[i + 1])) {
                    [nextVisible[i + 1], nextVisible[i]] = [nextVisible[i], nextVisible[i + 1]];
                }
            }
        }

        await this.commitVisibleReorder(visibleIds, nextVisible);
    }

    async dropItemsRelativeTo(movingIds, targetId, placeAfter) {
        if (!this.isAdmin || this.isReordering || !movingIds.length) return;
        const visibleIds = this.getFilteredItems().map((i) => i.id);
        const movingSet = new Set(movingIds);
        const picked = visibleIds.filter((id) => movingSet.has(id));
        const rest = visibleIds.filter((id) => !movingSet.has(id));
        const targetIdx = rest.indexOf(targetId);
        if (targetIdx === -1) return;

        const insertIdx = placeAfter ? targetIdx + 1 : targetIdx;
        const nextVisible = [
            ...rest.slice(0, insertIdx),
            ...picked,
            ...rest.slice(insertIdx)
        ];
        await this.commitVisibleReorder(visibleIds, nextVisible);
    }

    /**
     * 현재 필터링된 목록의 새 순서를 전체 items 순서에 안전하게 반영하고 서버 저장
     */
    async commitVisibleReorder(prevVisibleIds, nextVisibleIds) {
        if (prevVisibleIds.join(',') === nextVisibleIds.join(',')) return;
        const fullIds = (this.state?.items || []).map((i) => i.id);
        const visibleSet = new Set(prevVisibleIds);
        let ptr = 0;
        const mergedFullIds = fullIds.map((id) => (visibleSet.has(id) ? nextVisibleIds[ptr++] : id));

        this.isReordering = true;
        try {
            const res = await this.apiRequest('/items/reorder', {
                method: 'PUT',
                body: JSON.stringify({ ordered_ids: mergedFullIds })
            });
            this.state = res.state;
            this.renderAll();
            this.showToast('자원 순서가 저장되었습니다.', 'ok');
        } catch (err) {
            this.showToast(`순서 저장 실패: ${err.message}`, 'err');
        } finally {
            this.isReordering = false;
        }
    }

    // =====================================================
    //  3D 디지털 트윈 양방향 연동
    // =====================================================
    _syncTwinViewButtons(view) {
        document.querySelectorAll('[data-twin-view]').forEach((b) => {
            b.classList.toggle('active', b.dataset.twinView === view);
        });
    }

    switchTwinView(view) {
        this._syncTwinViewButtons(view);
        if (this.twin) this.twin.setCameraView(view);
    }

    getSiteName(sector) {
        if (!sector) return '';
        const num = (4 - sector.row) * 2 + (sector.side === 'L' ? 2 : 1);
        return `SITE #${num}`;
    }

    getSiteNameById(sectorId) {
        const sec = (this.state?.shop_sectors || []).find((s) => s.sector_id === sectorId);
        return sec ? this.getSiteName(sec) : sectorId;
    }

    focusItemIn3D(itemId) {
        const item = (this.state?.items || []).find((i) => i.id === itemId);
        if (!item) return;

        this.selectedItemId = itemId;
        this.renderTable();

        if (!this.twin) return;
        this.twin.setHighlights({ zone: item.lab_zone || null, sector: null, itemId });

        if (item.mounted_in_t5833 > 0 && item.lab_qty === 0) {
            this._syncTwinViewButtons('shop');
            this.twin.focusOnShop();
        } else if (item.lab_zone) {
            this._syncTwinViewButtons('lab');
            this.twin.focusOnLabZone(item.lab_zone);
        }

        // 선택 HUD 표시
        const hud = document.getElementById('twin-selection-hud');
        document.getElementById('sel-hud-title').textContent = `${item.name}`;
        document.getElementById('sel-hud-body').innerHTML = `
            <div class="sel-hud-item"><span>Lab실 (C56F)</span><strong>${item.lab_zone || '미지정'} ${item.lab_level || ''} · ${item.lab_qty}ea</strong></div>
            <div class="sel-hud-item"><span>Shop (C-Line 2F)</span><strong>${item.shop_qty}ea (T5833 장착 ${item.mounted_in_t5833}ea)</strong></div>
            <div class="sel-hud-item"><span>보유 / 반출 / 대여</span><strong>${item.total_qty} / ${item.lent_out_qty} / ${item.borrowed_in_qty}</strong></div>
        `;
        hud.hidden = false;
    }

    handleSelectLabZoneFrom3D(zoneName) {
        this.labZoneFilter = zoneName;
        document.getElementById('filter-lab-zone').value = zoneName;
        this.renderTable();

        const allInZone = (this.state?.items || []).filter((i) => i.lab_zone === zoneName && (this.showUnused || !i.is_unused));
        // 캐비닛은 B1 상단 -> B2 하단 순서로 정렬
        const itemsInZone = zoneName.startsWith('캐비닛')
            ? [...allInZone].sort((a, b) => (CABINET_LEVEL_ORDER[a.lab_level] || 99) - (CABINET_LEVEL_ORDER[b.lab_level] || 99))
            : allInZone;

        if (this.twin) {
            this.twin.setHighlights({ zone: zoneName, sector: null, itemId: null });
            this.twin.focusOnLabZone(zoneName);
        }

        const hud = document.getElementById('twin-selection-hud');
        document.getElementById('sel-hud-title').textContent = `🏢 Lab실 (C56F) · ${zoneName}`;
        if (!itemsInZone.length) {
            document.getElementById('sel-hud-body').innerHTML = '<div class="text-muted-sm">배정된 품목이 없습니다.</div>';
        } else {
            document.getElementById('sel-hud-body').innerHTML = itemsInZone
                .map((it) => `<div class="sel-hud-item"><span>${escapeHtml(it.lab_level || '-')} · ${escapeHtml(it.name)}</span><strong>${it.lab_qty}ea</strong></div>`)
                .join('');
        }
        hud.hidden = false;
    }

    handleSelectSectorFrom3D(sectorId) {
        this.selectedSectorId = sectorId;
        if (this.twin) {
            this.twin.setHighlights({ zone: null, sector: sectorId, itemId: null });
        }

        // 관리자 모드에서는 바로 T5833 편집 모달 오픈
        if (this.isAdmin) {
            this.openShopModal(sectorId);
            return;
        }

        // 일반(읽기 전용) 모드에서는 좌측 하단 HUD에 현재 장착 내역만 표시
        const sec = (this.state?.shop_sectors || []).find((s) => s.sector_id === sectorId);
        if (!sec) return;
        const itemsById = new Map((this.state?.items || []).map((i) => [i.id, i]));
        const nameOf = (id) => (id ? (itemsById.get(id)?.name || id) : '미장착');
        const siteName = this.getSiteName(sec);

        const hud = document.getElementById('twin-selection-hud');
        document.getElementById('sel-hud-title').textContent = `🏭 T5833 · ${siteName} (${sec.mode === 'empty' ? '비어 있음' : sec.mode})`;

        const rows = [];
        if (sec.mode === '32Para' && sec.mount_32 && sec.mount_32.board_id) {
            const m = sec.mount_32;
            rows.push(`<div class="sel-hud-item"><span>Board</span><strong>${escapeHtml(nameOf(m.board_id))}</strong></div>`);
            if (m.rubber_id) rows.push(`<div class="sel-hud-item"><span>Rubber</span><strong>${escapeHtml(nameOf(m.rubber_id))}</strong></div>`);
            if (m.mpga_id) rows.push(`<div class="sel-hud-item"><span>MPGA</span><strong>${escapeHtml(nameOf(m.mpga_id))}</strong></div>`);
            if (m.debug_tool_id) rows.push(`<div class="sel-hud-item"><span>Debug Tool</span><strong>${escapeHtml(nameOf(m.debug_tool_id))}</strong></div>`);
        } else if (sec.mode === '128Para') {
            (sec.mounts_128 || []).slice(0, 4).forEach((m, idx) => {
                if (m && m.board_id) {
                    const extras = [m.rubber_id, m.mpga_id, m.debug_tool_id].filter(Boolean).length;
                    rows.push(`<div class="sel-hud-item"><span>슬롯 #${idx + 1}</span><strong>${escapeHtml(nameOf(m.board_id))}${extras ? ` (+${extras})` : ''}</strong></div>`);
                }
            });
        }
        if (!rows.length) {
            rows.push('<div class="text-muted-sm">장착된 보드가 없습니다.</div>');
        }
        rows.push('<div class="text-muted-xs" style="margin-top:2px;">※ 구성 변경은 관리자 모드에서 가능합니다.</div>');
        document.getElementById('sel-hud-body').innerHTML = rows.join('');
        hud.hidden = false;
    }

    // =====================================================
    //  관리자 인증 & 비밀번호 변경
    // =====================================================
    openAuthModal() {
        document.getElementById('admin-pw-input').value = '';
        document.getElementById('auth-error').hidden = true;
        document.getElementById('auth-modal').hidden = false;
        setTimeout(() => document.getElementById('admin-pw-input').focus(), 50);
    }

    async handleLoginSubmit(e) {
        e.preventDefault();
        const pw = document.getElementById('admin-pw-input').value;
        const errEl = document.getElementById('auth-error');
        errEl.hidden = true;
        try {
            const res = await this.apiRequest('/auth/login', {
                method: 'POST',
                body: JSON.stringify({ password: pw })
            });
            this.setAdminState(true, res.token);
            document.getElementById('auth-modal').hidden = true;
            this.showToast('관리자 모드가 활성화되었습니다.', 'ok');
            if (typeof this.pendingActionAfterLogin === 'function') {
                const fn = this.pendingActionAfterLogin;
                this.pendingActionAfterLogin = null;
                fn();
            }
        } catch (err) {
            errEl.textContent = err.message;
            errEl.hidden = false;
        }
    }

    async handleLogout() {
        try {
            await this.apiRequest('/auth/logout', { method: 'POST' });
        } catch {
            // 무시
        }
        this.setAdminState(false, '');
        this.showToast('관리자 모드가 잠금되었습니다.', 'ok');
    }

    openPasswordModal() {
        document.getElementById('pw-current').value = '';
        document.getElementById('pw-new').value = '';
        document.getElementById('pw-confirm').value = '';
        document.getElementById('pw-error').hidden = true;
        document.getElementById('password-modal').hidden = false;
    }

    async handlePasswordChange(e) {
        e.preventDefault();
        const cur = document.getElementById('pw-current').value;
        const next = document.getElementById('pw-new').value;
        const conf = document.getElementById('pw-confirm').value;
        const errEl = document.getElementById('pw-error');
        errEl.hidden = true;

        if (next !== conf) {
            errEl.textContent = '새 비밀번호와 확인 비밀번호가 일치하지 않습니다.';
            errEl.hidden = false;
            return;
        }
        try {
            await this.apiRequest('/auth/change-password', {
                method: 'POST',
                body: JSON.stringify({ current_password: cur, new_password: next })
            });
            document.getElementById('password-modal').hidden = true;
            this.showToast('관리자 비밀번호가 변경되었습니다.', 'ok');
        } catch (err) {
            errEl.textContent = err.message;
            errEl.hidden = false;
        }
    }

    // =====================================================
    //  품목 추가 / 상세 / 수정 모달
    // =====================================================
    populateImageOptions(selectedImage = '') {
        const sel = document.getElementById('item-image-select');
        const images = this.state?.images || [];
        sel.innerHTML = `<option value="">(자동 매칭 / 미선택)</option>` +
            images.map((fname) => `<option value="${escapeHtml(fname)}">${escapeHtml(fname)}</option>`).join('');
        sel.value = selectedImage || '';
        this.updateItemImagePreview();
    }

    updateItemImagePreview() {
        const sel = document.getElementById('item-image-select');
        const box = document.getElementById('item-image-preview');
        const itemId = document.getElementById('item-id').value;
        const item = (this.state?.items || []).find((i) => i.id === itemId);

        let url = '';
        if (sel.value) {
            url = `/apps/resource-manager/images/${encodeURIComponent(sel.value)}`;
        } else if (item && item.resolved_image) {
            url = item.resolved_image;
        }

        if (url) {
            box.innerHTML = `<img src="${url}" alt="부품 이미지 미리보기">`;
        } else {
            box.innerHTML = `<span class="image-placeholder">images/ 폴더에 이미지를 넣으면 표시됩니다</span>`;
        }
    }

    async rescanImages() {
        try {
            const res = await this.apiRequest('/images');
            if (this.state) this.state.images = res.images || [];
            const cur = document.getElementById('item-image-select').value;
            this.populateImageOptions(cur);
            this.showToast(`이미지 폴더에서 ${res.images.length}개 파일을 찾았습니다.`, 'ok');
        } catch (err) {
            this.showToast(`이미지 스캔 실패: ${err.message}`, 'err');
        }
    }

    populateCategoryOptions(selectedCategory = 'Board') {
        const sel = document.getElementById('item-category');
        const customInput = document.getElementById('item-category-custom');
        const cats = this.state?.categories || [
            'Board', 'MPGA Socket', 'Rubber Socket', 'Heat Sink Debug Tool', 'Latch Debug Tool', '기타 부품'
        ];
        sel.innerHTML = cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('') +
            `<option value="__custom__">+ 새 분류 직접 입력...</option>`;

        if (cats.includes(selectedCategory)) {
            sel.value = selectedCategory;
            customInput.hidden = true;
            customInput.required = false;
            customInput.value = '';
        } else if (selectedCategory) {
            sel.value = '__custom__';
            customInput.hidden = false;
            customInput.required = true;
            customInput.value = selectedCategory;
        }
    }

    /**
     * Lab실 구역에 따라 단/칸 드롭다운 옵션 동적 구성
     * - 선반 #1~#4: 1단 ~ 4단
     * - 캐비닛 #1~#4: B1(상단/중단/하단), B2(상단/중단/하단)
     */
    populateLabLevelOptions(zone, selectedLevel = '') {
        const sel = document.getElementById('item-lab-level');
        const isCabinet = String(zone || '').startsWith('캐비닛');
        const opts = isCabinet ? CABINET_LEVEL_OPTIONS : SHELF_LEVEL_OPTIONS;

        sel.innerHTML = opts.map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('');
        // 혹시 기존에 없는 레거시 값이 들어오면 임시 옵션 보존
        if (selectedLevel && !opts.some((o) => o.value === selectedLevel)) {
            const extra = document.createElement('option');
            extra.value = selectedLevel;
            extra.textContent = selectedLevel;
            sel.appendChild(extra);
        }
        sel.value = selectedLevel || '';
    }

    openCreateItemModal() {
        if (!this.isAdmin) return this.openAuthModal();
        this.editingMode = 'create';
        this.editingLoans = [];

        document.getElementById('item-modal-title').textContent = '➕ 새 자원 항목 추가';
        document.getElementById('item-id').value = '';
        this.populateCategoryOptions(this.activeCategory !== 'all' ? this.activeCategory : 'Board');
        document.getElementById('item-para-type').value = '';
        document.getElementById('item-name').value = '';
        document.getElementById('item-manufacturer').value = '';
        document.getElementById('item-spec').value = '';
        document.getElementById('item-lab-zone').value = '';
        this.populateLabLevelOptions('', '');
        document.getElementById('item-is-unused').checked = false;
        document.getElementById('item-total-qty').value = 0;
        document.getElementById('item-lab-qty').value = 0;
        document.getElementById('item-shop-qty').value = 0;
        document.getElementById('item-lent-qty').value = 0;
        document.getElementById('item-borrowed-qty').value = 0;
        document.getElementById('item-note').value = '';
        document.getElementById('item-error').hidden = true;

        this.populateImageOptions('');
        this.applyFormEditable(true);
        document.getElementById('btn-delete-item').hidden = true;
        this.renderLoansList();
        this.updateModalQtyBalance();
        document.getElementById('item-modal').hidden = false;
    }

    openItemModal(itemId) {
        const item = (this.state?.items || []).find((i) => i.id === itemId);
        if (!item) return;

        this.editingMode = this.isAdmin ? 'edit' : 'view';
        this.editingLoans = JSON.parse(JSON.stringify(item.loans || []));

        document.getElementById('item-modal-title').textContent =
            this.isAdmin ? `✏️ 품목 수정 — ${item.name}` : `🔍 품목 상세 (읽기 전용) — ${item.name}`;
        document.getElementById('item-id').value = item.id;
        this.populateCategoryOptions(item.category);
        document.getElementById('item-para-type').value = item.para_type || '';
        document.getElementById('item-name').value = item.name;
        document.getElementById('item-manufacturer').value = item.manufacturer || '';
        document.getElementById('item-spec').value = item.spec || '';
        document.getElementById('item-lab-zone').value = item.lab_zone || '';
        this.populateLabLevelOptions(item.lab_zone || '', item.lab_level || '');
        document.getElementById('item-is-unused').checked = Boolean(item.is_unused);
        document.getElementById('item-total-qty').value = item.total_qty;
        document.getElementById('item-lab-qty').value = item.lab_qty;
        document.getElementById('item-shop-qty').value = item.shop_qty;
        document.getElementById('item-lent-qty').value = item.lent_out_qty;
        document.getElementById('item-borrowed-qty').value = item.borrowed_in_qty;
        document.getElementById('item-note').value = item.note || '';
        document.getElementById('item-error').hidden = true;

        this.populateImageOptions(item.image || '');
        this.applyFormEditable(this.isAdmin);
        document.getElementById('btn-delete-item').hidden = !this.isAdmin;
        this.renderLoansList();
        this.updateModalQtyBalance();
        document.getElementById('item-modal').hidden = false;
    }

    applyFormEditable(editable) {
        const form = document.getElementById('item-form');
        form.querySelectorAll('input, select').forEach((el) => {
            if (el.type !== 'hidden') el.disabled = !editable;
        });
        document.getElementById('btn-save-item').hidden = !editable;
        document.getElementById('loan-add-row').hidden = !editable;
    }

    updateModalQtyBalance() {
        const total = parseInt(document.getElementById('item-total-qty').value, 10) || 0;
        const lab = parseInt(document.getElementById('item-lab-qty').value, 10) || 0;
        const shop = parseInt(document.getElementById('item-shop-qty').value, 10) || 0;
        const lent = parseInt(document.getElementById('item-lent-qty').value, 10) || 0;
        const borrowed = parseInt(document.getElementById('item-borrowed-qty').value, 10) || 0;

        const diff = (lab + shop + lent) - (total + borrowed);
        const badge = document.getElementById('item-qty-balance');
        if (diff === 0) {
            badge.textContent = '정합성 일치 (Lab+Shop+반출 = 보유+대여)';
            badge.classList.remove('warn');
        } else {
            badge.textContent = `수량 차이 ${diff > 0 ? '+' : ''}${diff} (Lab+Shop+반출 vs 보유+대여)`;
            badge.classList.add('warn');
        }
    }

    renderLoansList() {
        const wrap = document.getElementById('loans-list');
        if (!this.editingLoans.length) {
            wrap.innerHTML = '<div class="text-muted-sm">등록된 대여·반출 이력이 없습니다.</div>';
            return;
        }
        wrap.innerHTML = this.editingLoans.map((l, idx) => {
            const typeTag = l.type === 'lent_out'
                ? '<span class="pill pill-loan-out">빌려줌</span>'
                : '<span class="pill pill-loan-in">빌려옴</span>';
            const delBtn = this.isAdmin
                ? `<button type="button" class="btn btn-sm btn-ghost btn-del-loan" data-idx="${idx}">반납/삭제</button>`
                : '';
            return `
                <div class="loan-row">
                    <div>
                        ${typeTag}
                        <strong>${l.qty}ea</strong> · ${escapeHtml(l.person || '미상')}
                        ${l.department ? `(${escapeHtml(l.department)})` : ''}
                        ${l.due_date ? `· 반납예정 ${escapeHtml(l.due_date)}` : ''}
                    </div>
                    ${delBtn}
                </div>
            `;
        }).join('');

        wrap.querySelectorAll('.btn-del-loan').forEach((btn) => {
            btn.addEventListener('click', () => {
                const idx = Number(btn.dataset.idx);
                const removed = this.editingLoans.splice(idx, 1)[0];
                if (removed) {
                    const fieldId = removed.type === 'lent_out' ? 'item-lent-qty' : 'item-borrowed-qty';
                    const el = document.getElementById(fieldId);
                    el.value = Math.max(0, (parseInt(el.value, 10) || 0) - removed.qty);
                    this.updateModalQtyBalance();
                }
                this.renderLoansList();
            });
        });
    }

    handleAddLoanRow() {
        const type = document.getElementById('loan-type').value;
        const qty = Math.max(1, parseInt(document.getElementById('loan-qty').value, 10) || 1);
        const person = document.getElementById('loan-person').value.trim();
        const dept = document.getElementById('loan-dept').value.trim();
        const due = document.getElementById('loan-due').value.trim();
        if (!person) {
            this.showToast('담당자명을 입력해 주세요.', 'err');
            return;
        }
        this.editingLoans.push({
            id: `loan-${Date.now()}`,
            type,
            qty,
            person,
            department: dept,
            date: new Date().toISOString().slice(0, 10),
            due_date: due,
            note: ''
        });
        // 수량 필드에도 즉시 반영
        const fieldId = type === 'lent_out' ? 'item-lent-qty' : 'item-borrowed-qty';
        const el = document.getElementById(fieldId);
        el.value = (parseInt(el.value, 10) || 0) + qty;
        document.getElementById('loan-person').value = '';
        document.getElementById('loan-dept').value = '';
        document.getElementById('loan-due').value = '';
        this.renderLoansList();
        this.updateModalQtyBalance();
    }

    async handleItemSave(e) {
        e.preventDefault();
        if (!this.isAdmin) return;
        const errEl = document.getElementById('item-error');
        errEl.hidden = true;

        const catSelectVal = document.getElementById('item-category').value;
        const resolvedCategory = catSelectVal === '__custom__'
            ? document.getElementById('item-category-custom').value.trim()
            : catSelectVal;

        if (!resolvedCategory) {
            errEl.textContent = '새 분류명을 입력해 주세요.';
            errEl.hidden = false;
            return;
        }

        const payload = {
            category: resolvedCategory,
            name: document.getElementById('item-name').value.trim(),
            manufacturer: document.getElementById('item-manufacturer').value.trim(),
            spec: document.getElementById('item-spec').value.trim(),
            para_type: document.getElementById('item-para-type').value.trim(),
            total_qty: parseInt(document.getElementById('item-total-qty').value, 10) || 0,
            lab_qty: parseInt(document.getElementById('item-lab-qty').value, 10) || 0,
            lab_zone: document.getElementById('item-lab-zone').value,
            lab_level: document.getElementById('item-lab-level').value,
            shop_qty: parseInt(document.getElementById('item-shop-qty').value, 10) || 0,
            lent_out_qty: parseInt(document.getElementById('item-lent-qty').value, 10) || 0,
            borrowed_in_qty: parseInt(document.getElementById('item-borrowed-qty').value, 10) || 0,
            image: document.getElementById('item-image-select').value,
            note: document.getElementById('item-note').value.trim(),
            is_unused: document.getElementById('item-is-unused').checked
        };

        try {
            let res;
            if (this.editingMode === 'create') {
                res = await this.apiRequest('/items', {
                    method: 'POST',
                    body: JSON.stringify(payload)
                });
                // 생성 직후 이력이 있으면 이어서 저장
                if (this.editingLoans.length && res.item?.id) {
                    res = await this.apiRequest(`/items/${res.item.id}`, {
                        method: 'PUT',
                        body: JSON.stringify({ loans: this.editingLoans })
                    });
                }
                this.showToast(`'${payload.name}' 항목이 추가되었습니다.`, 'ok');
            } else {
                const itemId = document.getElementById('item-id').value;
                payload.loans = this.editingLoans;
                res = await this.apiRequest(`/items/${itemId}`, {
                    method: 'PUT',
                    body: JSON.stringify(payload)
                });
                this.showToast(`'${payload.name}' 정보가 저장되었습니다.`, 'ok');
            }
            this.state = res.state;
            this.renderAll();
            document.getElementById('item-modal').hidden = true;
        } catch (err) {
            errEl.textContent = err.message;
            errEl.hidden = false;
        }
    }

    async handleItemDelete() {
        if (!this.isAdmin) return;
        const itemId = document.getElementById('item-id').value;
        const name = document.getElementById('item-name').value;
        if (!confirm(`'${name}' 항목을 정말 삭제하시겠습니까?`)) return;

        try {
            const res = await this.apiRequest(`/items/${itemId}`, { method: 'DELETE' });
            this.state = res.state;
            this.renderAll();
            document.getElementById('item-modal').hidden = true;
            this.showToast(`'${name}' 항목이 삭제되었습니다.`, 'ok');
        } catch (err) {
            this.showToast(`삭제 실패: ${err.message}`, 'err');
        }
    }

    // =====================================================
    //  C-Line 2F Shop T5833 32슬롯 설비 구성 모달 (관리자 전용)
    // =====================================================
    openShopModal(sectorId = null) {
        if (!this.isAdmin) {
            this.showToast('T5833 설비 구성 변경은 관리자 모드에서만 가능합니다.', 'err');
            return;
        }
        if (sectorId) this.selectedSectorId = sectorId;
        document.getElementById('shop-sync-bar').hidden = false;
        this.renderShopModal();
        document.getElementById('shop-modal').hidden = false;
    }

    renderShopModal() {
        if (!this.state) return;
        const stats = this.state.shop_stats;
        document.getElementById('shop-modal-stats').textContent =
            `점유 ${stats.used_slots} / ${stats.total_slots} 슬롯 · 32Para ${stats.count_32para}ea (최대 8ea) · 128Para ${stats.count_128para}ea (최대 32ea)`;

        const itemsById = new Map((this.state.items || []).map((i) => [i.id, i]));
        const grid = document.getElementById('shop-sector-grid');

        grid.innerHTML = (this.state.shop_sectors || []).map((sec) => {
            const selected = sec.sector_id === this.selectedSectorId ? 'selected' : '';
            const modeClass = sec.mode === '32Para' ? 'mode-32' : (sec.mode === '128Para' ? 'mode-128' : '');

            let slotsHtml = '';
            let subText = '빈 SITE (4슬롯 여유)';

            if (sec.mode === '32Para' && sec.mount_32 && sec.mount_32.board_id) {
                const b = itemsById.get(sec.mount_32.board_id);
                const extras = [sec.mount_32.rubber_id, sec.mount_32.mpga_id, sec.mount_32.debug_tool_id].filter(Boolean).length;
                slotsHtml = `<div class="slot-mini filled-32">32Para · ${escapeHtml(b ? b.name : sec.mount_32.board_id)}</div>`;
                subText = `부속 장착 ${extras}종 (Rubber/MPGA/Tool)`;
            } else if (sec.mode === '128Para') {
                const mounts = sec.mounts_128 || [null, null, null, null];
                const filledCount = mounts.filter((m) => m && m.board_id).length;
                slotsHtml = [0, 1, 2, 3].map((i) => {
                    const m = mounts[i];
                    return m && m.board_id
                        ? `<div class="slot-mini filled-128">#${i + 1}</div>`
                        : `<div class="slot-mini">-</div>`;
                }).join('');
                subText = `128Para 보드 ${filledCount} / 4 슬롯 장착`;
            } else {
                slotsHtml = '<div class="slot-mini">-</div><div class="slot-mini">-</div><div class="slot-mini">-</div><div class="slot-mini">-</div>';
            }

            return `
                <div class="sector-card ${selected} ${modeClass}" data-sector="${sec.sector_id}">
                    <div class="sector-card-head">
                        <span>${this.getSiteName(sec)}</span>
                        <span>${sec.mode === 'empty' ? '비어 있음' : sec.mode}</span>
                    </div>
                    <div class="sector-slots-mini">${slotsHtml}</div>
                    <div class="sector-card-sub">${subText}</div>
                </div>
            `;
        }).join('');

        grid.querySelectorAll('.sector-card').forEach((card) => {
            card.addEventListener('click', () => {
                this.selectedSectorId = card.dataset.sector;
                this.renderShopModal();
            });
        });

        this.renderSectorEditor();
    }

    renderSectorEditor() {
        const sec = (this.state.shop_sectors || []).find((s) => s.sector_id === this.selectedSectorId);
        if (!sec) return;

        const siteName = this.getSiteName(sec);
        document.getElementById('sector-editor-title').textContent = `${siteName} 구성`;
        document.getElementById('sector-editor-badge').textContent = sec.mode === 'empty' ? '빈 SITE' : sec.mode;

        const items = this.state.items || [];
        const boards32 = items.filter((i) => i.category === 'Board' && (i.para_type === '32Para' || i.name.includes('32Para')));
        const boards128 = items.filter((i) => i.category === 'Board' && (i.para_type === '128Para' || i.name.includes('128Para')));
        const rubbers = items.filter((i) => i.category === 'Rubber Socket');
        const mpgas = items.filter((i) => i.category === 'MPGA Socket');
        const tools = items.filter((i) => i.category === 'Heat Sink Debug Tool' || i.category === 'Latch Debug Tool');

        const makeOpts = (list, selectedId, emptyLabel = '장착 안 함') => {
            return `<option value="">${emptyLabel}</option>` +
                list.map((i) => `<option value="${escapeHtml(i.id)}" ${i.id === selectedId ? 'selected' : ''}>${escapeHtml(i.name)}</option>`).join('');
        };

        const disabledAttr = this.isAdmin ? '' : 'disabled';
        const wrap = document.getElementById('sector-editor-content');

        const renderMountFields = (prefix, mount, boardList) => {
            const m = mount || {};
            return `
                <div class="mount-grid-2">
                    <div class="form-field">
                        <label>Board</label>
                        <select class="select-input" id="${prefix}-board" ${disabledAttr}>${makeOpts(boardList, m.board_id, '보드 미장착')}</select>
                    </div>
                    <div class="form-field">
                        <label>Rubber Socket</label>
                        <select class="select-input" id="${prefix}-rubber" ${disabledAttr}>${makeOpts(rubbers, m.rubber_id)}</select>
                    </div>
                    <div class="form-field">
                        <label>MPGA Socket</label>
                        <select class="select-input" id="${prefix}-mpga" ${disabledAttr}>${makeOpts(mpgas, m.mpga_id)}</select>
                    </div>
                    <div class="form-field">
                        <label>Debug Tool (Heat Sink / Latch)</label>
                        <select class="select-input" id="${prefix}-tool" ${disabledAttr}>${makeOpts(tools, m.debug_tool_id)}</select>
                    </div>
                </div>
            `;
        };

        let modeBodyHtml = '';
        if (sec.mode === '32Para') {
            modeBodyHtml = `
                <div class="subslot-box">
                    <div class="subslot-title"><span>32Para 보드 1개 (4슬롯 점유)</span></div>
                    ${renderMountFields('m32', sec.mount_32, boards32)}
                </div>
            `;
        } else if (sec.mode === '128Para') {
            const mounts = sec.mounts_128 || [null, null, null, null];
            modeBodyHtml = `
                ${this.isAdmin ? `<div style="display:flex;justify-content:flex-end;"><button type="button" class="btn btn-sm btn-ghost" id="btn-copy-slot1">📋 슬롯 #1 구성을 #2~#4에 일괄 복사</button></div>` : ''}
                ${[0, 1, 2, 3].map((i) => `
                    <div class="subslot-box">
                        <div class="subslot-title"><span>128Para 개별 슬롯 #${i + 1}</span></div>
                        ${renderMountFields(`m128-${i}`, mounts[i], boards128)}
                    </div>
                `).join('')}
            `;
        } else {
            modeBodyHtml = `<p class="form-help">현재 이 SITE의 4개 슬롯은 비어 있습니다. 위 모드에서 <strong>32Para</strong> 또는 <strong>128Para</strong>를 선택해 보드와 소켓/디버그툴을 장착할 수 있습니다.</p>`;
        }

        wrap.innerHTML = `
            <div class="form-field">
                <label for="sector-mode-select">SITE 장착 모드</label>
                <select id="sector-mode-select" class="select-input" ${disabledAttr}>
                    <option value="empty" ${sec.mode === 'empty' ? 'selected' : ''}>비우기 (Empty)</option>
                    <option value="32Para" ${sec.mode === '32Para' ? 'selected' : ''}>32Para 구성 (보드 1장 · 맨 왼쪽 1 Pad)</option>
                    <option value="128Para" ${sec.mode === '128Para' ? 'selected' : ''}>128Para 구성 (개별 보드 최대 4장 · 각 4 Pad)</option>
                </select>
            </div>
            <div id="sector-mode-body" style="display:flex;flex-direction:column;gap:10px;max-height:420px;overflow-y:auto;">
                ${modeBodyHtml}
            </div>
            ${this.isAdmin ? `
                <label class="sync-checkbox-label">
                    <input type="checkbox" id="sector-sync-qty" checked>
                    저장 시 T5833 장착 수량을 현황표 Shop(C-Line 2F) 수량에 자동 반영
                </label>
                <div class="modal-foot">
                    <button type="button" class="btn btn-primary" id="btn-save-sector">💾 ${siteName} 저장</button>
                </div>
            ` : `<p class="form-help readonly-notice">※ 읽기 전용입니다. 구성을 변경하려면 상단에서 관리자 모드로 로그인하세요.</p>`}
        `;

        // 모드 변경 시 편집 폼 즉시 전환
        const modeSel = document.getElementById('sector-mode-select');
        modeSel.addEventListener('change', () => {
            sec.mode = modeSel.value;
            this.renderSectorEditor();
        });

        const copyBtn = document.getElementById('btn-copy-slot1');
        if (copyBtn) {
            copyBtn.addEventListener('click', () => {
                const b = document.getElementById('m128-0-board').value;
                const r = document.getElementById('m128-0-rubber').value;
                const m = document.getElementById('m128-0-mpga').value;
                const t = document.getElementById('m128-0-tool').value;
                [1, 2, 3].forEach((i) => {
                    document.getElementById(`m128-${i}-board`).value = b;
                    document.getElementById(`m128-${i}-rubber`).value = r;
                    document.getElementById(`m128-${i}-mpga`).value = m;
                    document.getElementById(`m128-${i}-tool`).value = t;
                });
                this.showToast('슬롯 #1 구성을 #2~#4에 복사했습니다.', 'ok');
            });
        }

        const saveBtn = document.getElementById('btn-save-sector');
        if (saveBtn) {
            saveBtn.addEventListener('click', () => this.handleSaveSector(sec.sector_id));
        }
    }

    async handleSaveSector(sectorId) {
        if (!this.isAdmin) return;
        const mode = document.getElementById('sector-mode-select').value;
        const syncQty = document.getElementById('sector-sync-qty').checked;

        const readMount = (prefix) => {
            const board_id = document.getElementById(`${prefix}-board`)?.value || null;
            if (!board_id) return null;
            return {
                board_id,
                rubber_id: document.getElementById(`${prefix}-rubber`)?.value || null,
                mpga_id: document.getElementById(`${prefix}-mpga`)?.value || null,
                debug_tool_id: document.getElementById(`${prefix}-tool`)?.value || null,
                note: ''
            };
        };

        const payload = {
            mode,
            mount_32: mode === '32Para' ? readMount('m32') : null,
            mounts_128: mode === '128Para' ? [0, 1, 2, 3].map((i) => readMount(`m128-${i}`)) : [null, null, null, null],
            sync_shop_qty: syncQty
        };

        try {
            const res = await this.apiRequest(`/shop/sectors/${sectorId}`, {
                method: 'PUT',
                body: JSON.stringify(payload)
            });
            this.state = res.state;
            this.renderAll();
            this.renderShopModal();
            this.showToast(`T5833 ${this.getSiteNameById(sectorId)} 구성이 저장되었습니다.`, 'ok');
        } catch (err) {
            this.showToast(`섹터 저장 실패: ${err.message}`, 'err');
        }
    }

    async handleSyncShopQty() {
        if (!this.isAdmin) return;
        try {
            this.state = await this.apiRequest('/shop/sync-quantities', { method: 'POST' });
            this.renderAll();
            this.renderShopModal();
            this.showToast('T5833 장착 수량을 Shop(C-Line 2F) 수량에 반영했습니다.', 'ok');
        } catch (err) {
            this.showToast(`동기화 실패: ${err.message}`, 'err');
        }
    }

    showToast(msg, type = 'ok') {
        const container = document.getElementById('toast-container');
        const el = document.createElement('div');
        el.className = `toast ${type === 'err' ? 'toast-err' : 'toast-ok'}`;
        el.textContent = msg;
        container.appendChild(el);
        setTimeout(() => el.remove(), 2800);
    }
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

document.addEventListener('DOMContentLoaded', () => {
    new ResourceManagerApp();
});
