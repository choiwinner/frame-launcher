/**
 * Frame Launcher - 메인 앱 로직
 * - 초기화, 카테고리 필터, 실시간 검색, 모달 관리, 이벤트 바인딩
 */
import { fetchApps, fetchCategories } from './api.js?v=4';
import { renderCards, renderLoading } from './card-renderer.js?v=4';
import { renderPagination, getPageFromHash, setPageHash } from './pagination.js?v=4';

const THEME_STORAGE_KEY = 'frame_launcher_theme';

class FrameLauncher {
    constructor() {
        // DOM 요소
        this.cardGrid = document.getElementById('card-grid');
        this.paginationContainer = document.getElementById('pagination');
        this.categoryFilter = document.getElementById('category-filter');
        this.appStats = document.getElementById('app-stats');
        this.searchInput = document.getElementById('search-input');
        this.searchClear = document.getElementById('search-clear');
        this.themeToggleBtn = document.getElementById('theme-toggle');

        // 모달 DOM 요소
        this.modalOverlay = document.getElementById('modal-overlay');
        this.modalIframe = document.getElementById('modal-iframe');
        this.modalLoading = document.getElementById('modal-loading');
        this.modalTitle = document.getElementById('modal-title-text');
        this.modalIcon = document.getElementById('modal-title-icon');
        this.modalPath = document.getElementById('modal-path');
        this.modalBtnTheme = document.getElementById('modal-btn-theme');
        this.modalBtnReload = document.getElementById('modal-btn-reload');
        this.modalBtnClose = document.getElementById('modal-btn-close');
        this.modalBtnNewTab = document.getElementById('modal-btn-newtab');

        // 상태
        this.theme = this.readSavedTheme();
        this.currentPage = getPageFromHash();
        this.currentCategory = 'all';
        this.searchQuery = '';
        this.searchDebounceTimer = null;
        this.currentAppData = null;

        this.init();
    }

    async init() {
        // 저장된 다크/라이트 테마 적용
        this.applyTheme(this.theme, false);

        // 이벤트 바인딩
        this.bindEvents();

        // 카테고리 필터 렌더링
        await this.loadCategories();

        // 앱 목록 렌더링
        await this.loadApps();
    }

    /**
     * 저장된 테마 읽기 ('dark' | 'light')
     */
    readSavedTheme() {
        try {
            return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
        } catch {
            return 'dark';
        }
    }

    /**
     * 테마 적용 및 iframe / 타 탭 동기화
     * @param {'dark'|'light'} theme
     * @param {boolean} persist
     */
    applyTheme(theme, persist = true) {
        this.theme = theme === 'light' ? 'light' : 'dark';
        document.documentElement.dataset.theme = this.theme;
        const label = this.theme === 'light' ? '🌙 다크' : '☀️ 라이트';
        if (this.themeToggleBtn) this.themeToggleBtn.textContent = label;
        if (this.modalBtnTheme) this.modalBtnTheme.textContent = label;

        if (persist) {
            try {
                localStorage.setItem(THEME_STORAGE_KEY, this.theme);
            } catch { /* 무시 */ }
        }
        this.syncThemeToIframe();
    }

    /**
     * 현재 열린 iframe 앱에 테마 상태 전달
     */
    syncThemeToIframe() {
        try {
            if (this.modalIframe && this.modalIframe.contentWindow && this.modalIframe.src !== 'about:blank') {
                this.modalIframe.contentWindow.postMessage(
                    { type: 'frame-launcher-theme', theme: this.theme },
                    '*'
                );
            }
        } catch { /* 무시 */ }
    }

    bindEvents() {
        // 검색 입력 (디바운스 적용)
        this.searchInput.addEventListener('input', (e) => {
            const value = e.target.value;
            this.searchClear.hidden = value.length === 0;

            clearTimeout(this.searchDebounceTimer);
            this.searchDebounceTimer = setTimeout(() => {
                this.searchQuery = value.trim();
                this.currentPage = 1;
                setPageHash(1);
                this.loadApps();
            }, 180);
        });

        // 검색 초기화 버튼
        this.searchClear.addEventListener('click', () => {
            this.clearSearch();
            this.searchInput.focus();
        });

        // 모달 닫기 버튼
        this.modalBtnClose.addEventListener('click', () => this.closeModal());

        // 모달 새로고침 버튼
        this.modalBtnReload.addEventListener('click', () => {
            if (this.currentAppData && this.currentAppData.path) {
                this.showModalLoading();
                this.modalIframe.src = this.buildIframeUrl(this.currentAppData.path);
            }
        });

        // 새 탭 열기 버튼
        this.modalBtnNewTab.addEventListener('click', () => {
            if (this.currentAppData && this.currentAppData.path) {
                window.open(this.currentAppData.path, '_blank', 'noopener,noreferrer');
            }
        });

        // 다크/라이트 테마 전환 버튼 (헤더 & 모달)
        const toggleTheme = () => {
            this.applyTheme(this.theme === 'light' ? 'dark' : 'light', true);
        };
        if (this.themeToggleBtn) this.themeToggleBtn.addEventListener('click', toggleTheme);
        if (this.modalBtnTheme) this.modalBtnTheme.addEventListener('click', toggleTheme);

        // 다른 탭 및 iframe 내부 앱에서 테마 변경 시 실시간 동기화
        window.addEventListener('storage', (e) => {
            if (e.key === THEME_STORAGE_KEY && (e.newValue === 'light' || e.newValue === 'dark')) {
                this.applyTheme(e.newValue, false);
            }
        });
        window.addEventListener('message', (e) => {
            const msg = e && e.data;
            if (msg && msg.type === 'frame-launcher-theme' && (msg.theme === 'light' || msg.theme === 'dark')) {
                if (msg.theme !== this.theme) {
                    this.applyTheme(msg.theme, true);
                }
            }
        });

        // iframe 로드 완료 시 로딩 오버레이 해제 및 현재 테마 전달
        this.modalIframe.addEventListener('load', () => {
            this.hideModalLoading();
            this.syncThemeToIframe();
        });

        // 전역 단축키 (ESC: 모달 닫기/검색 초기화, /: 검색 포커스)
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (this.modalOverlay.classList.contains('open')) {
                    this.closeModal();
                } else if (document.activeElement === this.searchInput && this.searchInput.value) {
                    this.clearSearch();
                }
                return;
            }

            if (
                e.key === '/' &&
                !this.modalOverlay.classList.contains('open') &&
                document.activeElement !== this.searchInput &&
                !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)
            ) {
                e.preventDefault();
                this.searchInput.focus();
            }
        });

        // 모달 오버레이 배경 클릭으로 닫기
        this.modalOverlay.addEventListener('click', (e) => {
            if (e.target === this.modalOverlay) {
                this.closeModal();
            }
        });

        // URL 해시 변경 감지
        window.addEventListener('hashchange', () => {
            const newPage = getPageFromHash();
            if (newPage !== this.currentPage) {
                this.currentPage = newPage;
                this.loadApps();
            }
        });
    }

    /**
     * 검색어 초기화
     */
    clearSearch() {
        this.searchInput.value = '';
        this.searchClear.hidden = true;
        if (this.searchQuery !== '') {
            this.searchQuery = '';
            this.currentPage = 1;
            setPageHash(1);
            this.loadApps();
        }
    }

    /**
     * 카테고리 필터 로드 및 렌더링
     */
    async loadCategories() {
        try {
            const categories = await fetchCategories();
            this.categoryFilter.innerHTML = '';

            // "전체" 버튼
            const allBtn = document.createElement('button');
            allBtn.type = 'button';
            allBtn.className = 'category-btn active';
            allBtn.textContent = '전체';
            allBtn.dataset.category = 'all';
            allBtn.addEventListener('click', () => this.onCategoryChange('all'));
            this.categoryFilter.appendChild(allBtn);

            // 각 카테고리 버튼
            categories.forEach((cat) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'category-btn';
                btn.textContent = cat;
                btn.dataset.category = cat;
                btn.addEventListener('click', () => this.onCategoryChange(cat));
                this.categoryFilter.appendChild(btn);
            });
        } catch (err) {
            console.error('카테고리 로드 실패:', err);
        }
    }

    /**
     * 카테고리 변경 핸들러
     * @param {string} category
     */
    onCategoryChange(category) {
        this.currentCategory = category;
        this.currentPage = 1;
        setPageHash(1);

        // 활성 버튼 업데이트
        this.categoryFilter.querySelectorAll('.category-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.category === category);
        });

        this.loadApps();
    }

    /**
     * 앱 목록 로드 및 렌더링
     */
    async loadApps() {
        renderLoading(this.cardGrid);

        try {
            const data = await fetchApps(
                this.currentPage,
                0,
                this.currentCategory,
                this.searchQuery
            );

            // 상단 현황 요약 업데이트
            this.renderStats(data);

            // 카드 렌더링
            renderCards(
                this.cardGrid,
                data.apps,
                (appData) => this.onCardClick(appData),
                this.searchQuery
            );

            // 페이지네이션 렌더링
            renderPagination(
                this.paginationContainer,
                data.page,
                data.total_pages,
                (page) => this.onPageChange(page)
            );
        } catch (err) {
            console.error('앱 목록 로드 실패:', err);
            this.appStats.textContent = '';
            this.cardGrid.innerHTML = `
                <div class="empty-state" style="grid-column: 1/-1;">
                    <div class="empty-state-icon">⚠️</div>
                    <div class="empty-state-text">앱 목록을 불러오지 못했습니다</div>
                    <p class="empty-state-sub">백엔드 서버가 정상적으로 실행 중인지 확인해 주세요.</p>
                </div>
            `;
        }
    }

    /**
     * 앱 개수 및 상태 요약 렌더링
     * @param {Object} data - PageResponse
     */
    renderStats(data) {
        const readyCount = data.apps.filter((app) => app.status === 'ready').length;
        const pageInfo = data.total_pages > 1
            ? ` · ${data.page}/${data.total_pages}페이지`
            : '';

        this.appStats.innerHTML = `
            <span class="stat-pill">총 <strong>${data.total}</strong>개</span>
            <span class="stat-pill stat-pill-ready">
                <span class="status-dot"></span>실행 가능 <strong>${readyCount}</strong>개${pageInfo}
            </span>
        `;
    }

    /**
     * 페이지 변경 핸들러
     * @param {number} page
     */
    onPageChange(page) {
        this.currentPage = page;
        setPageHash(page);
        this.loadApps();

        // 상단으로 스크롤
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    /**
     * 카드 클릭 핸들러
     * @param {Object} appData - AppItem 데이터
     */
    onCardClick(appData) {
        // Placeholder 앱은 알림만 표시
        if (appData.status === 'placeholder') {
            this.showPlaceholderToast(appData);
            return;
        }

        // 앱 경로가 없으면 무시
        if (!appData.path) return;

        // 새 탭 모드
        if (appData.open_mode === 'newtab') {
            window.open(appData.path, '_blank', 'noopener,noreferrer');
            return;
        }

        // iframe 모달 열기
        this.currentAppData = appData;
        this.openModal(appData);
    }

    /**
     * 모달 로딩 표시/숨김 헬퍼
     */
    showModalLoading() {
        clearTimeout(this.modalLoadingTimer);
        this.modalLoading.hidden = false;
        requestAnimationFrame(() => {
            this.modalLoading.classList.add('visible');
        });
        // 안전장치: 외부/캐시 페이지에서 load 이벤트가 지연될 경우 자동 해제
        this.modalLoadingTimer = setTimeout(() => {
            this.hideModalLoading();
        }, 3500);
    }

    hideModalLoading() {
        clearTimeout(this.modalLoadingTimer);
        this.modalLoading.classList.remove('visible');
        this.modalLoading.hidden = true;
    }

    /**
     * 로컬 /apps/ 경로에 대해 iframe 캐시 무효화 쿼리 부여
     * @param {string} path
     * @returns {string}
     */
    buildIframeUrl(path) {
        if (!path || !path.startsWith('/apps/')) return path;
        const sep = path.includes('?') ? '&' : '?';
        return `${path}${sep}_t=${Date.now()}`;
    }

    /**
     * iframe 모달 열기
     * @param {Object} appData
     */
    openModal(appData) {
        this.modalIcon.textContent = appData.icon;
        this.modalTitle.textContent = appData.title;
        this.modalPath.textContent = appData.path;
        this.showModalLoading();
        this.modalIframe.src = this.buildIframeUrl(appData.path);
        this.modalOverlay.classList.add('open');
        document.body.style.overflow = 'hidden';
    }

    /**
     * iframe 모달 닫기
     */
    closeModal() {
        this.modalOverlay.classList.remove('open');
        this.hideModalLoading();
        document.body.style.overflow = '';

        // iframe 정리 (메모리 릭 방지)
        setTimeout(() => {
            this.modalIframe.src = 'about:blank';
            this.currentAppData = null;
        }, 300);
    }

    /**
     * Placeholder 앱 토스트 메시지
     * @param {Object} appData
     */
    showPlaceholderToast(appData) {
        const existing = document.querySelector('.toast');
        if (existing) existing.remove();

        const toast = document.createElement('div');
        toast.className = 'toast';
        toast.setAttribute('role', 'status');

        const iconSpan = document.createElement('span');
        iconSpan.className = 'toast-icon';
        iconSpan.textContent = appData.icon;

        const textSpan = document.createElement('span');
        const strong = document.createElement('strong');
        strong.textContent = appData.title;
        textSpan.appendChild(strong);
        textSpan.appendChild(document.createTextNode(' — 아직 준비 중인 앱입니다.'));

        toast.appendChild(iconSpan);
        toast.appendChild(textSpan);
        document.body.appendChild(toast);

        requestAnimationFrame(() => {
            toast.classList.add('show');
        });

        setTimeout(() => {
            toast.classList.remove('show');
            setTimeout(() => toast.remove(), 300);
        }, 2500);
    }
}

// 앱 초기화
document.addEventListener('DOMContentLoaded', () => {
    new FrameLauncher();
});
