/**
 * Frame Launcher - 메인 앱 로직
 * - 초기화, 카테고리 필터, 모달 관리, 이벤트 바인딩
 */
import { fetchApps, fetchCategories } from './api.js';
import { renderCards, renderLoading } from './card-renderer.js';
import { renderPagination, getPageFromHash, setPageHash } from './pagination.js';

class FrameLauncher {
    constructor() {
        // DOM 요소
        this.cardGrid = document.getElementById('card-grid');
        this.paginationContainer = document.getElementById('pagination');
        this.categoryFilter = document.getElementById('category-filter');
        this.modalOverlay = document.getElementById('modal-overlay');
        this.modalIframe = document.getElementById('modal-iframe');
        this.modalTitle = document.getElementById('modal-title-text');
        this.modalIcon = document.getElementById('modal-title-icon');
        this.modalBtnClose = document.getElementById('modal-btn-close');
        this.modalBtnNewTab = document.getElementById('modal-btn-newtab');

        // 상태
        this.currentPage = getPageFromHash();
        this.currentCategory = 'all';
        this.currentAppData = null;

        this.init();
    }

    async init() {
        // 이벤트 바인딩
        this.bindEvents();

        // 카테고리 필터 렌더링
        await this.loadCategories();

        // 앱 목록 렌더링
        await this.loadApps();
    }

    bindEvents() {
        // 모달 닫기 버튼
        this.modalBtnClose.addEventListener('click', () => this.closeModal());

        // 새 탭 열기 버튼
        this.modalBtnNewTab.addEventListener('click', () => {
            if (this.currentAppData && this.currentAppData.path) {
                window.open(this.currentAppData.path, '_blank');
            }
        });

        // ESC 키로 모달 닫기
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.modalOverlay.classList.contains('open')) {
                this.closeModal();
            }
        });

        // 모달 오버레이 클릭으로 닫기 (헤더 영역 제외)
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
     * 카테고리 필터 로드 및 렌더링
     */
    async loadCategories() {
        try {
            const categories = await fetchCategories();

            // "전체" 버튼
            const allBtn = document.createElement('button');
            allBtn.className = 'category-btn active';
            allBtn.textContent = '전체';
            allBtn.dataset.category = 'all';
            allBtn.addEventListener('click', () => this.onCategoryChange('all'));
            this.categoryFilter.appendChild(allBtn);

            // 각 카테고리 버튼
            categories.forEach((cat) => {
                const btn = document.createElement('button');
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
            const data = await fetchApps(this.currentPage, 0, this.currentCategory);

            // 카드 렌더링
            renderCards(this.cardGrid, data.apps, (appData) => this.onCardClick(appData));

            // 페이지네이션 렌더링
            renderPagination(
                this.paginationContainer,
                data.page,
                data.total_pages,
                (page) => this.onPageChange(page)
            );
        } catch (err) {
            console.error('앱 목록 로드 실패:', err);
            this.cardGrid.innerHTML = `
                <div class="empty-state" style="grid-column: 1/-1;">
                    <div class="empty-state-icon">⚠️</div>
                    <div class="empty-state-text">앱 목록을 불러오지 못했습니다</div>
                </div>
            `;
        }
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
            window.open(appData.path, '_blank');
            return;
        }

        // iframe 모달 열기
        this.currentAppData = appData;
        this.openModal(appData);
    }

    /**
     * iframe 모달 열기
     * @param {Object} appData
     */
    openModal(appData) {
        this.modalIcon.textContent = appData.icon;
        this.modalTitle.textContent = appData.title;
        this.modalIframe.src = appData.path;
        this.modalOverlay.classList.add('open');
        document.body.style.overflow = 'hidden';
    }

    /**
     * iframe 모달 닫기
     */
    closeModal() {
        this.modalOverlay.classList.remove('open');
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
        // 기존 토스트 제거
        const existing = document.querySelector('.toast');
        if (existing) existing.remove();

        const toast = document.createElement('div');
        toast.className = 'toast';
        toast.style.cssText = `
            position: fixed;
            bottom: 32px;
            left: 50%;
            transform: translateX(-50%) translateY(20px);
            padding: 14px 28px;
            background: rgba(30, 41, 59, 0.95);
            backdrop-filter: blur(12px);
            border: 1px solid rgba(148, 163, 184, 0.2);
            border-radius: 12px;
            color: #e2e8f0;
            font-size: 0.9rem;
            font-family: 'Inter', sans-serif;
            z-index: 2000;
            opacity: 0;
            transition: all 0.3s ease;
            box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);
        `;
        toast.innerHTML = `
            <span style="margin-right:8px;">${appData.icon}</span>
            <strong>${appData.title}</strong> — 아직 개발 중인 앱입니다
        `;
        document.body.appendChild(toast);

        // 애니메이션
        requestAnimationFrame(() => {
            toast.style.opacity = '1';
            toast.style.transform = 'translateX(-50%) translateY(0)';
        });

        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateX(-50%) translateY(20px)';
            setTimeout(() => toast.remove(), 300);
        }, 2500);
    }
}

// 앱 초기화
document.addEventListener('DOMContentLoaded', () => {
    new FrameLauncher();
});
