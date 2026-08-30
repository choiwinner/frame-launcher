"""
앱 관리 API 라우터
- GET /api/apps - 전체 앱 목록
- GET /api/apps/categories - 카테고리 목록
- GET /api/apps/{app_id} - 특정 앱 상세
"""
from fastapi import APIRouter, HTTPException

from models.schemas import AppItem
from services.app_manager import get_all_apps, get_app_by_id, get_categories

router = APIRouter(prefix="/api/apps", tags=["apps"])


@router.get("/categories", response_model=list[str])
async def list_categories():
    """고유 카테고리 목록 조회"""
    return get_categories()


@router.get("/", response_model=list[AppItem])
async def list_apps():
    """전체 앱 목록 조회 (order 기준 정렬)"""
    return get_all_apps()


@router.get("/{app_id}", response_model=AppItem)
async def get_app(app_id: str):
    """특정 앱 상세 조회"""
    app = get_app_by_id(app_id)
    if app is None:
        raise HTTPException(status_code=404, detail=f"앱 '{app_id}'을(를) 찾을 수 없습니다.")
    return app
