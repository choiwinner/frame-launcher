/**
 * 카드 렌더링 모듈
 * - 앱 데이터를 카드 DOM 요소로 변환
 * - 마우스 추적 글로우 효과
 */

/**
 * 앱 데이터로부터 카드 DOM 요소 생성
 * @param {Object} appData - AppItem 데이터
 * @param {Function} onCardClick - 카드 클릭 핸들러
 * @returns {HTMLElement} 카드 요소
 */
export function createCard(appData, onCardClick) {
    const card = document.createElement('div');
    card.className = `card size-${appData.size}`;
    card.dataset.appId = appData.id;

    // 액센트 색상 CSS 변수 적용
    const accentColor = appData.color_accent || '#6366f1';
    card.style.setProperty('--card-accent-color', accentColor);
    card.style.setProperty('--card-accent-glow', hexToRgba(accentColor, 0.08));

    // Placeholder 처리
    if (appData.status === 'placeholder') {
        card.classList.add('placeholder');
    }

    // 카드 내부 HTML 구성
    card.innerHTML = buildCardHTML(appData);

    // 마우스 추적 글로우 효과
    card.addEventListener('mousemove', (e) => {
        const rect = card.getBoundingClientRect();
        const x = ((e.clientX - rect.left) / rect.width) * 100;
        const y = ((e.clientY - rect.top) / rect.height) * 100;
        card.style.setProperty('--mouse-x', `${x}%`);
        card.style.setProperty('--mouse-y', `${y}%`);
    });

    // 클릭 이벤트
    card.addEventListener('click', () => {
        if (onCardClick) {
            onCardClick(appData);
        }
    });

    return card;
}

/**
 * 카드 내부 HTML 빌드
 * @param {Object} app - AppItem 데이터
 * @returns {string} HTML 문자열
 */
function buildCardHTML(app) {
    // Placeholder 배지
    const placeholderBadge = app.status === 'placeholder'
        ? '<span class="card-badge-placeholder">준비 중</span>'
        : '';

    // 미니 프리뷰 (large 카드 + ready 상태)
    let previewHTML = '';
    if (app.size === 'large') {
        if (app.preview_image) {
            previewHTML = `
                <div class="card-preview">
                    <img src="${app.preview_image}" alt="${app.title} 미리보기" style="max-width:100%;border-radius:6px;">
                </div>`;
        } else if (app.status === 'ready') {
            previewHTML = `
                <div class="card-preview">
                    <div class="card-preview-placeholder">
                        <span style="font-size:2rem;display:block;margin-bottom:8px;">${app.icon}</span>
                        클릭하여 앱 실행
                    </div>
                </div>`;
        } else {
            previewHTML = `
                <div class="card-preview">
                    <div class="card-preview-placeholder">
                        <span style="font-size:1.5rem;display:block;margin-bottom:6px;">🚧</span>
                        개발 예정
                    </div>
                </div>`;
        }
    }

    return `
        ${placeholderBadge}
        <div class="card-icon">${app.icon}</div>
        <h3 class="card-title">${app.title}</h3>
        <p class="card-description">${app.description}</p>
        ${previewHTML}
        <div class="card-footer">
            <span class="card-category">${app.category}</span>
            <span class="card-arrow">→</span>
        </div>
    `;
}

/**
 * 카드 그리드에 앱 목록 렌더링
 * @param {HTMLElement} container - 카드 그리드 컨테이너
 * @param {Object[]} apps - 앱 데이터 배열
 * @param {Function} onCardClick - 카드 클릭 핸들러
 */
export function renderCards(container, apps, onCardClick) {
    container.innerHTML = '';

    if (apps.length === 0) {
        container.innerHTML = `
            <div class="empty-state" style="grid-column: 1/-1;">
                <div class="empty-state-icon">📭</div>
                <div class="empty-state-text">등록된 앱이 없습니다</div>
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
 * HEX → RGBA 변환 유틸
 * @param {string} hex - HEX 색상 코드
 * @param {number} alpha - 투명도
 * @returns {string} rgba() 문자열
 */
function hexToRgba(hex, alpha) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
