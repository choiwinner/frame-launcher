"""
앱 관리 비즈니스 로직
- apps.json 로드/캐싱
- 페이지네이션 처리
- 카테고리 필터링
"""
import json
import math
from pathlib import Path
from typing import Optional

from models.schemas import AppItem, AppsConfig, PagesConfig, PageResponse


# 설정 파일 경로
CONFIG_PATH = Path(__file__).parent.parent / "config" / "apps.json"

# 캐시 (파일 수정 시간 기반 핫 리로드)
_cache: Optional[AppsConfig] = None
_cache_mtime: float = 0.0


def _load_config() -> AppsConfig:
    """apps.json 로드 (파일 변경 시 자동 리로드)"""
    global _cache, _cache_mtime

    try:
        current_mtime = CONFIG_PATH.stat().st_mtime
    except OSError:
        # 파일이 없으면 빈 설정 반환
        return AppsConfig()

    if _cache is not None and current_mtime <= _cache_mtime:
        return _cache

    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        data = json.load(f)

    _cache = AppsConfig(**data)
    _cache_mtime = current_mtime
    return _cache


def get_all_apps() -> list[AppItem]:
    """전체 앱 목록 반환 (order 기준 정렬)"""
    config = _load_config()
    return sorted(config.apps, key=lambda a: a.order)


def get_app_by_id(app_id: str) -> Optional[AppItem]:
    """ID로 특정 앱 조회"""
    config = _load_config()
    for app in config.apps:
        if app.id == app_id:
            return app
    return None


def get_categories() -> list[str]:
    """고유 카테고리 목록 추출"""
    config = _load_config()
    categories = sorted(set(app.category for app in config.apps))
    return categories


def get_pages_config() -> PagesConfig:
    """페이지 설정 반환"""
    config = _load_config()
    return config.pages_config


def get_apps_page(
    page: int = 1,
    per_page: int = 9,
    category: str = "all",
    query: str = ""
) -> PageResponse:
    """페이지네이션 처리된 앱 목록 반환 (카테고리 및 검색어 필터링 지원)"""
    all_apps = get_all_apps()

    # 카테고리 필터링
    if category and category != "all":
        filtered = [a for a in all_apps if a.category == category]
    else:
        filtered = all_apps

    # 검색어 필터링 (제목, 설명, 카테고리, ID, 개발자 아이디 대상)
    keyword = query.strip().lower()
    if keyword:
        filtered = [
            a for a in filtered
            if keyword in a.title.lower()
            or keyword in a.description.lower()
            or keyword in a.category.lower()
            or keyword in a.id.lower()
            or (a.author and keyword in a.author.lower())
        ]

    total = len(filtered)
    total_pages = max(1, math.ceil(total / per_page))

    # 페이지 범위 보정
    page = max(1, min(page, total_pages))

    # 슬라이싱
    start = (page - 1) * per_page
    end = start + per_page
    page_apps = filtered[start:end]

    return PageResponse(
        apps=page_apps,
        total=total,
        page=page,
        per_page=per_page,
        total_pages=total_pages,
        category=category
    )
