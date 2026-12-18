"""
자원 관리 앱 Pydantic 모델 정의
- 6개 분류(Board, MPGA Socket, Rubber Socket, Heat Sink Debug Tool, Latch Debug Tool, 기타 부품)
- 보관 장소(S.PKG Test기술팀 Lab실 C56F / Test기술팀 Shop C-Line 2F)
- T5833 설비 8개 섹터(총 32슬롯: 32Para=4슬롯, 128Para=1슬롯) 장착 모델
"""
from typing import Literal, Optional
from pydantic import BaseModel, Field

RESOURCE_CATEGORIES = (
    "Board",
    "MPGA Socket",
    "Rubber Socket",
    "Heat Sink Debug Tool",
    "Latch Debug Tool",
    "기타 부품",
)

LAB_ZONES = (
    "",
    "선반 #1",
    "선반 #2",
    "선반 #3",
    "선반 #4",
    "캐비닛 #1",
    "캐비닛 #2",
    "캐비닛 #3",
    "캐비닛 #4",
)

LAB_LEVELS = (
    "",
    "1단",
    "2단",
    "3단",
    "4단",
    "B1 - 상단",
    "B1 - 중단",
    "B1 - 하단",
    "B2 - 상단",
    "B2 - 중단",
    "B2 - 하단",
)


class LoanRecord(BaseModel):
    """대여(차용) / 빌려준(반출) 상세 기록"""
    id: str
    type: Literal["lent_out", "borrowed_in"] = "lent_out"
    qty: int = Field(1, ge=1)
    person: str = ""
    department: str = ""
    date: str = ""
    due_date: str = ""
    note: str = ""


class ResourceItem(BaseModel):
    """자원 품목 1개 모델"""
    id: str
    category: str
    name: str
    manufacturer: str = ""
    spec: str = ""
    para_type: str = ""                      # 예: "32Para", "128Para", "256Para" 등 자유 입력
    total_qty: int = Field(0, ge=0)          # 전체 보유 수량 (우리 팀 자산)
    lab_qty: int = Field(0, ge=0)            # S.PKG Test기술팀 Lab실 (C56F) 보관 수량
    lab_zone: str = ""                       # 선반 #1~#4 / 캐비닛 #1~#4
    lab_level: str = ""                      # 1단~4단
    shop_qty: int = Field(0, ge=0)           # Test기술팀 Shop (C-Line 2F) 수량
    lent_out_qty: int = Field(0, ge=0)       # 빌려준 수량 (타팀 반출)
    borrowed_in_qty: int = Field(0, ge=0)    # 대여 수량 (타팀에서 빌려온 수량)
    image: str = ""                          # apps/resource-manager/images/ 내 파일명
    note: str = ""
    is_unused: bool = False                  # 미사용 자원 여부 (기본 목록에서 숨김)
    order: int = 0                           # 표시 정렬 순서
    loans: list[LoanRecord] = Field(default_factory=list)


class ResourceItemCreate(BaseModel):
    """새 자원 항목 생성 요청"""
    category: str = Field(..., min_length=1, max_length=40)
    name: str = Field(..., min_length=1, max_length=120)
    manufacturer: str = ""
    spec: str = ""
    para_type: str = ""
    total_qty: int = Field(0, ge=0)
    lab_qty: int = Field(0, ge=0)
    lab_zone: str = ""
    lab_level: str = ""
    shop_qty: int = Field(0, ge=0)
    lent_out_qty: int = Field(0, ge=0)
    borrowed_in_qty: int = Field(0, ge=0)
    image: str = ""
    note: str = ""
    is_unused: bool = False


class ResourceItemUpdate(BaseModel):
    """기존 자원 항목 수정 요청"""
    category: Optional[str] = Field(None, min_length=1, max_length=40)
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    manufacturer: Optional[str] = None
    spec: Optional[str] = None
    para_type: Optional[str] = None
    total_qty: Optional[int] = Field(None, ge=0)
    lab_qty: Optional[int] = Field(None, ge=0)
    lab_zone: Optional[str] = None
    lab_level: Optional[str] = None
    shop_qty: Optional[int] = Field(None, ge=0)
    lent_out_qty: Optional[int] = Field(None, ge=0)
    borrowed_in_qty: Optional[int] = Field(None, ge=0)
    image: Optional[str] = None
    note: Optional[str] = None
    is_unused: Optional[bool] = None
    order: Optional[int] = None
    loans: Optional[list[LoanRecord]] = None


class ResourceReorderRequest(BaseModel):
    """자원 표시 순서 일괄 변경 요청 (관리자 전용)"""
    ordered_ids: list[str] = Field(..., min_length=1)


class T5833SlotMount(BaseModel):
    """T5833 슬롯에 장착된 보드 및 부속(소켓/디버그툴) 정보"""
    board_id: Optional[str] = None
    rubber_id: Optional[str] = None
    mpga_id: Optional[str] = None
    debug_tool_id: Optional[str] = None
    note: str = ""


class T5833Sector(BaseModel):
    """
    T5833 테스트 헤드 1개 섹터 (총 8개 섹터 = 4행 × 좌/우 2열, 섹터당 4슬롯 = 전체 32슬롯)
    - mode == 'empty': 빈 섹터
    - mode == '32Para': 32Para 보드 1개가 4슬롯 전체 점유 (mount_32 사용)
    - mode == '128Para': 128Para 보드 최대 4개가 개별 슬롯 점유 (mounts_128[0..3] 사용)
    """
    sector_id: str
    row: int = Field(..., ge=1, le=4)
    side: Literal["L", "R"]
    mode: Literal["empty", "32Para", "128Para"] = "empty"
    mount_32: Optional[T5833SlotMount] = None
    mounts_128: list[Optional[T5833SlotMount]] = Field(default_factory=lambda: [None, None, None, None])


class T5833SectorUpdate(BaseModel):
    """T5833 섹터 구성 수정 요청"""
    mode: Literal["empty", "32Para", "128Para"] = "empty"
    mount_32: Optional[T5833SlotMount] = None
    mounts_128: list[Optional[T5833SlotMount]] = Field(default_factory=lambda: [None, None, None, None])
    sync_shop_qty: bool = True


class ResourceStoreData(BaseModel):
    """backend/data/resources.json 전체 구조"""
    items: list[ResourceItem] = Field(default_factory=list)
    shop_sectors: list[T5833Sector] = Field(default_factory=list)
    updated_at: str = ""


class AdminLoginRequest(BaseModel):
    password: str = Field(..., min_length=1)


class AdminChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1)
    new_password: str = Field(..., min_length=4, max_length=64)
