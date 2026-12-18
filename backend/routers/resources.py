"""
자원 관리 앱 API 라우터
- 조회(GET)는 누구나 가능
- 추가/수정/삭제 및 T5833 장착 변경은 관리자 토큰(X-Admin-Token) 검증 필수
"""
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException

from models.resource_schemas import (
    AdminChangePasswordRequest,
    AdminLoginRequest,
    ResourceItemCreate,
    ResourceItemUpdate,
    ResourceReorderRequest,
    T5833SectorUpdate,
)
from services import resource_manager as rm

router = APIRouter(prefix="/api/resources", tags=["resources"])


def require_admin(x_admin_token: Optional[str] = Header(default=None)) -> str:
    """관리자 인증 토큰 검증 의존성"""
    if not rm.is_valid_admin_token(x_admin_token):
        raise HTTPException(
            status_code=401,
            detail="관리자 인증이 필요합니다. 관리자 모드 비밀번호를 입력해 주세요.",
        )
    return x_admin_token


@router.get("/")
async def get_resources_state():
    """전체 자원 현황, T5833 설비 섹터 구성, 이미지 목록, 요약 통계 조회"""
    return rm.get_full_state()


@router.get("/images")
async def get_resource_images():
    """apps/resource-manager/images/ 폴더 내 이미지 파일 목록 조회"""
    return {"images": rm.list_available_images()}


@router.post("/auth/login")
async def admin_login(payload: AdminLoginRequest):
    """관리자 비밀번호 확인 및 세션 토큰 발급"""
    token = rm.login_admin(payload.password)
    if not token:
        raise HTTPException(status_code=401, detail="비밀번호가 올바르지 않습니다.")
    return {"token": token, "message": "관리자 모드가 활성화되었습니다."}


@router.get("/auth/verify")
async def admin_verify(x_admin_token: Optional[str] = Header(default=None)):
    """현재 관리자 토큰 유효성 확인"""
    return {"authenticated": rm.is_valid_admin_token(x_admin_token)}


@router.post("/auth/logout")
async def admin_logout(x_admin_token: Optional[str] = Header(default=None)):
    """관리자 세션 잠금"""
    rm.logout_admin(x_admin_token)
    return {"ok": True}


@router.post("/auth/change-password")
async def admin_change_password(
    payload: AdminChangePasswordRequest,
    _token: str = Depends(require_admin),
):
    """관리자 비밀번호 변경"""
    ok, msg = rm.change_admin_password(payload.current_password, payload.new_password)
    if not ok:
        raise HTTPException(status_code=400, detail=msg)
    return {"ok": True, "message": msg}


@router.post("/items")
async def create_resource_item(
    payload: ResourceItemCreate,
    _token: str = Depends(require_admin),
):
    """새 자원 항목 추가 (관리자 전용)"""
    try:
        item = rm.create_item(payload)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"item": item.model_dump(), "state": rm.get_full_state()}


@router.put("/items/reorder")
async def reorder_resource_items(
    payload: ResourceReorderRequest,
    _token: str = Depends(require_admin),
):
    """자원 목록 표시 순서 변경 (단일/다중 이동 지원, 관리자 전용)"""
    rm.reorder_items(payload.ordered_ids)
    return {"ok": True, "state": rm.get_full_state()}


@router.put("/items/{item_id}")
async def update_resource_item(
    item_id: str,
    payload: ResourceItemUpdate,
    _token: str = Depends(require_admin),
):
    """자원 항목 수량·위치·이미지·대여 이력 수정 (관리자 전용)"""
    try:
        item = rm.update_item(item_id, payload)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if item is None:
        raise HTTPException(status_code=404, detail=f"품목 '{item_id}'을(를) 찾을 수 없습니다.")
    return {"item": item.model_dump(), "state": rm.get_full_state()}


@router.delete("/items/{item_id}")
async def delete_resource_item(
    item_id: str,
    _token: str = Depends(require_admin),
):
    """자원 항목 삭제 (관리자 전용)"""
    if not rm.delete_item(item_id):
        raise HTTPException(status_code=404, detail=f"품목 '{item_id}'을(를) 찾을 수 없습니다.")
    return {"ok": True, "state": rm.get_full_state()}


@router.put("/shop/sectors/{sector_id}")
async def update_t5833_sector(
    sector_id: str,
    payload: T5833SectorUpdate,
    _token: str = Depends(require_admin),
):
    """C-Line 2F T5833 설비 섹터(32Para/128Para/빈 슬롯) 장착 수정 (관리자 전용)"""
    sector = rm.update_shop_sector(sector_id, payload)
    if sector is None:
        raise HTTPException(status_code=404, detail=f"섹터 '{sector_id}'을(를) 찾을 수 없습니다.")
    return {"sector": sector.model_dump(), "state": rm.get_full_state()}


@router.post("/shop/sync-quantities")
async def sync_shop_quantities(_token: str = Depends(require_admin)):
    """T5833 장착 수량을 각 품목의 Shop 수량에 일괄 반영"""
    return rm.sync_shop_quantities_from_t5833()
