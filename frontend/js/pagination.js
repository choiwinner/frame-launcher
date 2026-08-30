/**
 * 페이지네이션 모듈
 * - 페이지 버튼 렌더링 및 상태 관리
 */

/**
 * 페이지네이션 UI 렌더링
 * @param {HTMLElement} container - 페이지네이션 컨테이너
 * @param {number} currentPage - 현재 페이지
 * @param {number} totalPages - 전체 페이지 수
 * @param {Function} onPageChange - 페이지 변경 콜백
 */
export function renderPagination(container, currentPage, totalPages, onPageChange) {
    container.innerHTML = '';

    // 페이지가 1개 이하면 페이지네이션 숨김
    if (totalPages <= 1) {
        container.style.display = 'none';
        return;
    }
    container.style.display = 'flex';

    // 이전 버튼
    const prevBtn = createPaginationButton('← 이전', () => {
        onPageChange(currentPage - 1);
    }, currentPage <= 1);
    prevBtn.classList.add('pagination-nav');
    container.appendChild(prevBtn);

    // 페이지 번호 버튼들
    const pageNumbers = getPageNumbers(currentPage, totalPages);
    pageNumbers.forEach((num) => {
        if (num === '...') {
            const ellipsis = document.createElement('span');
            ellipsis.className = 'pagination-btn';
            ellipsis.style.cursor = 'default';
            ellipsis.style.border = 'none';
            ellipsis.textContent = '···';
            container.appendChild(ellipsis);
        } else {
            const btn = createPaginationButton(String(num), () => {
                onPageChange(num);
            });
            if (num === currentPage) {
                btn.classList.add('active');
            }
            container.appendChild(btn);
        }
    });

    // 다음 버튼
    const nextBtn = createPaginationButton('다음 →', () => {
        onPageChange(currentPage + 1);
    }, currentPage >= totalPages);
    nextBtn.classList.add('pagination-nav');
    container.appendChild(nextBtn);
}

/**
 * 페이지 번호 배열 생성 (양쪽 1개 + 중간 표시)
 * @param {number} current - 현재 페이지
 * @param {number} total - 전체 페이지 수
 * @returns {(number|string)[]}
 */
function getPageNumbers(current, total) {
    if (total <= 7) {
        return Array.from({ length: total }, (_, i) => i + 1);
    }

    const pages = [];

    // 항상 첫 페이지
    pages.push(1);

    if (current > 3) {
        pages.push('...');
    }

    // 현재 페이지 주변
    for (let i = Math.max(2, current - 1); i <= Math.min(total - 1, current + 1); i++) {
        pages.push(i);
    }

    if (current < total - 2) {
        pages.push('...');
    }

    // 항상 마지막 페이지
    pages.push(total);

    return pages;
}

/**
 * 페이지네이션 버튼 생성 유틸
 * @param {string} text - 버튼 텍스트
 * @param {Function} onClick - 클릭 핸들러
 * @param {boolean} disabled - 비활성 여부
 * @returns {HTMLButtonElement}
 */
function createPaginationButton(text, onClick, disabled = false) {
    const btn = document.createElement('button');
    btn.className = 'pagination-btn';
    btn.textContent = text;
    btn.disabled = disabled;
    btn.addEventListener('click', onClick);
    return btn;
}

/**
 * URL 해시에서 페이지 번호 읽기
 * @returns {number}
 */
export function getPageFromHash() {
    const hash = window.location.hash;
    const match = hash.match(/page=(\d+)/);
    return match ? parseInt(match[1], 10) : 1;
}

/**
 * URL 해시에 페이지 번호 저장
 * @param {number} page
 */
export function setPageHash(page) {
    window.location.hash = `page=${page}`;
}
