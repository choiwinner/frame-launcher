"""
페이지네이션 API 라우터
- GET /api/pages - 페이지네이션된 앱 목록
"""
from fastapi import APIRouter, Query

from models.schemas import PageResponse
from services.app_manager import get_apps_page, get_pages_config

router = APIRouter(prefix="/api/pages", tags=["pages"])


@router.get("/", response_model=PageResponse)
async def get_page(
    page: int = Query(1, ge=1, description="페이지 번호"),
    per_page: int = Query(0, ge=0, description="페이지당 카드 수 (0이면 설정값 사용)"),
    category: str = Query("all", description="카테고리 필터 ('all'이면 전체)"),
    q: str = Query("", description="검색어 (제목, 설명, 카테고리, ID)")
):
    """페이지네이션 처리된 앱 목록 조회"""
    # per_page가 0이면 설정 파일의 기본값 사용
    if per_page == 0:
        config = get_pages_config()
        per_page = config.cards_per_page

    return get_apps_page(page=page, per_page=per_page, category=category, query=q)
