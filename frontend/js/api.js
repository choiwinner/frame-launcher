/**
 * API 통신 모듈
 * - FastAPI 백엔드와의 HTTP 통신을 담당
 */

const API_BASE = '/api';

/**
 * 페이지네이션된 앱 목록 조회
 * @param {number} page - 페이지 번호
 * @param {number} perPage - 페이지당 카드 수 (0이면 서버 기본값)
 * @param {string} category - 카테고리 필터 ("all"이면 전체)
 * @param {string} query - 검색어
 * @returns {Promise<Object>} PageResponse
 */
export async function fetchApps(page = 1, perPage = 0, category = 'all', query = '') {
    const params = new URLSearchParams({
        page: String(page),
        per_page: String(perPage),
        category
    });

    if (query && query.trim()) {
        params.set('q', query.trim());
    }

    const response = await fetch(`${API_BASE}/pages/?${params}`);
    if (!response.ok) {
        throw new Error(`앱 목록 조회 실패: ${response.status}`);
    }
    return response.json();
}

/**
 * 카테고리 목록 조회
 * @returns {Promise<string[]>}
 */
export async function fetchCategories() {
    const response = await fetch(`${API_BASE}/apps/categories`);
    if (!response.ok) {
        throw new Error(`카테고리 조회 실패: ${response.status}`);
    }
    return response.json();
}

/**
 * 특정 앱 상세 조회
 * @param {string} appId - 앱 ID
 * @returns {Promise<Object>} AppItem
 */
export async function fetchAppDetail(appId) {
    const response = await fetch(`${API_BASE}/apps/${appId}`);
    if (!response.ok) {
        throw new Error(`앱 조회 실패: ${response.status}`);
    }
    return response.json();
}
