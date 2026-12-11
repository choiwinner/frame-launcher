/**
 * 카드 렌더링 모듈
 * - 모든 카드를 균일한 3열 액자 스타일 DOM 요소로 변환
 * - 마우스 추적 글로우 효과 및 키보드 접근성 지원
 */

/**
 * 앱 데이터로부터 카드 DOM 요소 생성
 * @param {Object} appData - AppItem 데이터
 * @param {Function} onCardClick - 카드 클릭 핸들러
 * @returns {HTMLElement} 카드 요소
 */
export function createCard(appData, onCardClick) {
    const card = document.createElement('article');
    card.className = 'card';
    card.dataset.appId = appData.id;
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.setAttribute('aria-label', `${appData.title} — ${appData.description}`);

    // 액센트 색상 CSS 변수 적용
    const accentColor = normalizeHex(appData.color_accent || '#6366f1');
    card.style.setProperty('--card-accent-color', accentColor);
    card.style.setProperty('--card-accent-glow', hexToRgba(accentColor, 0.14));
    card.style.setProperty('--card-accent-soft', hexToRgba(accentColor, 0.08));
    card.style.setProperty('--card-accent-border', hexToRgba(accentColor, 0.35));

    // Placeholder 처리
    if (appData.status === 'placeholder') {
        card.classList.add('placeholder');
    }

    // 카드 내부 HTML 구성
    card.innerHTML = buildCardHTML(appData);

    // 마우스 추적 스포트라이트 효과
    card.addEventListener('mousemove', (e) => {
        const rect = card.getBoundingClientRect();
        const x = ((e.clientX - rect.left) / rect.width) * 100;
        const y = ((e.clientY - rect.top) / rect.height) * 100;
        card.style.setProperty('--mouse-x', `${x}%`);
        card.style.setProperty('--mouse-y', `${y}%`);
    });

    // 클릭 및 키보드 실행 이벤트
    const triggerClick = () => {
        if (onCardClick) {
            onCardClick(appData);
        }
    };

    card.addEventListener('click', triggerClick);
    card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            triggerClick();
        }
    });

    return card;
}

/**
 * 카드 내부 HTML 빌드 (균일한 3열 액자 구조)
 * @param {Object} app - AppItem 데이터
 * @returns {string} HTML 문자열
 */
function buildCardHTML(app) {
    const isPlaceholder = app.status === 'placeholder';
    const isNewTab = app.open_mode === 'newtab';

    const title = escapeHtml(app.title || '제목 없음');
    const description = escapeHtml(app.description || '');
    const category = escapeHtml(app.category || '기타');
    const icon = escapeHtml(app.icon || '📦');
    const pathLabel = escapeHtml(app.path || `/apps/${app.id}/`);
    const author = app.author ? escapeHtml(app.author) : '';

    // 개발자 아이디 배지 (카드 우측 상단, 상태 배지 위)
    const authorBadge = author
        ? `<span class="card-author" title="개발자 ID: ${author}">${author}</span>`
        : '';

    // 상태 배지
    const statusBadge = isPlaceholder
        ? '<span class="card-status status-placeholder"><span class="status-dot"></span>준비 중</span>'
        : '<span class="card-status status-ready"><span class="status-dot"></span>실행 가능</span>';

    // 액자 프리뷰 영역 (모든 카드 동일한 높이로 구성)
    let previewHTML = '';
    if (app.preview_image) {
        const imgSrc = escapeHtml(app.preview_image);
        previewHTML = `
            <div class="card-preview card-preview-image">
                <img src="${imgSrc}" alt="${title} 미리보기" loading="lazy">
            </div>`;
    } else {
        previewHTML = `
            <div class="card-preview">
                <div class="preview-window">
                    <div class="preview-topbar">
                        <div class="preview-dots" aria-hidden="true">
                            <span></span><span></span><span></span>
                        </div>
                        <span class="preview-url">${isPlaceholder ? 'coming-soon' : pathLabel}</span>
                    </div>
                    <div class="preview-canvas">
                        <div class="preview-badge-icon" aria-hidden="true">${icon}</div>
                        <div class="preview-skeleton" aria-hidden="true">
                            <span class="skeleton-bar bar-lg"></span>
                            <span class="skeleton-bar bar-md"></span>
                            <div class="skeleton-chips">
                                <span class="skeleton-chip"></span>
                                <span class="skeleton-chip"></span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>`;
    }

    // 하단 실행 액션 영역
    let actionHTML = '';
    if (isPlaceholder) {
        actionHTML = '<span class="card-action-muted">개발 예정</span>';
    } else if (isNewTab) {
        actionHTML = `
            <span class="card-action">
                <span class="card-action-label">새 탭</span>
                <span class="card-arrow" aria-hidden="true">↗</span>
            </span>`;
    } else {
        actionHTML = `
            <span class="card-action">
                <span class="card-action-label">열기</span>
                <span class="card-arrow" aria-hidden="true">→</span>
            </span>`;
    }

    return `
        <div class="card-header">
            <div class="card-icon-wrap" aria-hidden="true">
                <span class="card-icon">${icon}</span>
            </div>
            <div class="card-header-meta">
                ${authorBadge}
                ${statusBadge}
            </div>
        </div>
        <div class="card-body">
            <h3 class="card-title" title="${title}">${title}</h3>
            <p class="card-description" title="${description}">${description}</p>
        </div>
        ${previewHTML}
        <div class="card-footer">
            <span class="card-category">${category}</span>
            ${actionHTML}
        </div>
    `;
}

/**
 * 카드 그리드에 앱 목록 렌더링
 * @param {HTMLElement} container - 카드 그리드 컨테이너
 * @param {Object[]} apps - 앱 데이터 배열
 * @param {Function} onCardClick - 카드 클릭 핸들러
 * @param {string} searchQuery - 현재 검색어 (빈 상태 메시지용)
 */
export function renderCards(container, apps, onCardClick, searchQuery = '') {
    container.innerHTML = '';

    if (apps.length === 0) {
        const message = searchQuery
            ? `'${escapeHtml(searchQuery)}'에 일치하는 앱이 없습니다`
            : '등록된 앱이 없습니다';
        const subMessage = searchQuery
            ? '다른 검색어나 카테고리로 다시 찾아보세요.'
            : 'backend/config/apps.json에 HTML 페이지나 웹 앱을 등록해 보세요.';

        container.innerHTML = `
            <div class="empty-state" style="grid-column: 1/-1;">
                <div class="empty-state-icon">${searchQuery ? '🔎' : '📭'}</div>
                <div class="empty-state-text">${message}</div>
                <p class="empty-state-sub">${subMessage}</p>
            </div>
        `;
        return;
    }

    apps.forEach((app) => {
        const card = createCard(app, onCardClick);
        container.appendChild(card);
    });
}

/**
 * 로딩 상태 렌더링
 * @param {HTMLElement} container - 카드 그리드 컨테이너
 */
export function renderLoading(container) {
    container.innerHTML = `
        <div class="loading-spinner" style="grid-column: 1/-1;">
            <div class="spinner"></div>
            <span>앱 목록을 불러오는 중...</span>
        </div>
    `;
}

/**
 * HTML 특수문자 이스케이프 유틸
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * HEX 색상 코드 정규화 (3자리/6자리 지원, 유효하지 않으면 기본값)
 * @param {string} hex
 * @returns {string}
 */
function normalizeHex(hex) {
    if (typeof hex !== 'string') return '#6366f1';
    const trimmed = hex.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
    if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
        const r = trimmed[1];
        const g = trimmed[2];
        const b = trimmed[3];
        return `#${r}${r}${g}${g}${b}${b}`;
    }
    return '#6366f1';
}

/**
 * HEX → RGBA 변환 유틸
 * @param {string} hex - 정규화된 6자리 HEX 색상 코드
 * @param {number} alpha - 투명도
 * @returns {string} rgba() 문자열
 */
function hexToRgba(hex, alpha) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
