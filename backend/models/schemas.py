"""
Pydantic 모델 정의
- 앱 항목, 페이지 설정, API 응답 스키마
"""
import re
from pydantic import BaseModel, field_validator
from typing import Optional

AUTHOR_PATTERN = re.compile(r"^[A-Za-z0-9.]{1,20}$")


class AppItem(BaseModel):
    """앱 카드 하나의 데이터 모델"""
    id: str
    title: str
    description: str
    author: Optional[str] = None  # 개발자 아이디 (영문/숫자/점, 최대 20자)
    icon: str = "📦"
    category: str = "기타"
    status: str = "placeholder"  # "ready" | "placeholder"
    type: str = "web"            # "web" (향후 확장 가능)
    path: Optional[str] = None
    open_mode: str = "iframe"    # "iframe" | "newtab"
    size: str = "medium"         # "large" | "medium" | "small"
    color_accent: str = "#6366f1"
    preview_image: Optional[str] = None
    order: int = 0

    @field_validator("author")
    @classmethod
    def validate_author(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        if not AUTHOR_PATTERN.match(cleaned):
            raise ValueError(
                "개발자 아이디(author)는 영문, 숫자, 마침표(.)만 사용할 수 있으며 최대 20자 이내여야 합니다."
            )
        return cleaned


class PagesConfig(BaseModel):
    """페이지네이션 설정"""
    cards_per_page: int = 9
    grid_columns: int = 3


class AppsConfig(BaseModel):
    """apps.json 전체 구조"""
    apps: list[AppItem] = []
    pages_config: PagesConfig = PagesConfig()


class PageResponse(BaseModel):
    """페이지네이션 API 응답"""
    apps: list[AppItem]
    total: int
    page: int
    per_page: int
    total_pages: int
    category: str
