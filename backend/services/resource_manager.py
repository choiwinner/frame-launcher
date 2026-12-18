"""
자원 관리 비즈니스 로직 및 데이터 영속화
- backend/data/resources.json 저장/로드 (초기 20종 품목 + T5833 8개 섹터 자동 생성)
- 관리자 비밀번호 해시 검증/변경 및 세션 토큰 관리 (초기 비밀번호: test1!)
- apps/resource-manager/images/ 로컬 이미지 폴더 실시간 스캔
"""
import hashlib
import json
import re
import secrets
from datetime import datetime
from pathlib import Path
from threading import Lock
from typing import Optional

from models.resource_schemas import (
    RESOURCE_CATEGORIES,
    ResourceItem,
    ResourceItemCreate,
    ResourceItemUpdate,
    ResourceStoreData,
    T5833Sector,
    T5833SectorUpdate,
    T5833SlotMount,
)

BACKEND_DIR = Path(__file__).parent.parent
PROJECT_ROOT = BACKEND_DIR.parent
DATA_DIR = BACKEND_DIR / "data"
RESOURCES_FILE = DATA_DIR / "resources.json"
AUTH_FILE = DATA_DIR / "resource_auth.json"
IMAGES_DIR = PROJECT_ROOT / "apps" / "resource-manager" / "images"

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
DEFAULT_ADMIN_PASSWORD = "test1!"

_lock = Lock()
_admin_tokens: set[str] = set()


# =====================================================
#  관리자 인증 (SHA-256 솔트 해시)
# =====================================================

def _hash_password(password: str, salt: str) -> str:
    return hashlib.sha256(f"{salt}:{password}".encode("utf-8")).hexdigest()


def _ensure_auth_file() -> dict:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if AUTH_FILE.exists():
        with open(AUTH_FILE, "r", encoding="utf-8") as f:
            return json.load(f)

    salt = secrets.token_hex(16)
    data = {
        "salt": salt,
        "password_hash": _hash_password(DEFAULT_ADMIN_PASSWORD, salt),
        "updated_at": datetime.now().isoformat(timespec="seconds"),
    }
    with open(AUTH_FILE, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return data


def verify_admin_password(password: str) -> bool:
    auth = _ensure_auth_file()
    expected = auth.get("password_hash", "")
    salt = auth.get("salt", "")
    actual = _hash_password(password, salt)
    return secrets.compare_digest(actual, expected)


def login_admin(password: str) -> Optional[str]:
    if not verify_admin_password(password):
        return None
    token = secrets.token_urlsafe(32)
    with _lock:
        _admin_tokens.add(token)
    return token


def is_valid_admin_token(token: Optional[str]) -> bool:
    if not token:
        return False
    with _lock:
        return token in _admin_tokens


def logout_admin(token: Optional[str]) -> None:
    if not token:
        return
    with _lock:
        _admin_tokens.discard(token)


def change_admin_password(current_password: str, new_password: str) -> tuple[bool, str]:
    if not verify_admin_password(current_password):
        return False, "현재 비밀번호가 일치하지 않습니다."

    salt = secrets.token_hex(16)
    data = {
        "salt": salt,
        "password_hash": _hash_password(new_password, salt),
        "updated_at": datetime.now().isoformat(timespec="seconds"),
    }
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with open(AUTH_FILE, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return True, "비밀번호가 성공적으로 변경되었습니다."


# =====================================================
#  초기 데이터 생성 (요구사항 20종 + Lab실 배치 + T5833 섹터)
# =====================================================

def _create_default_sectors() -> list[T5833Sector]:
    sectors: list[T5833Sector] = []
    for row in range(1, 5):
        for side in ("L", "R"):
            sectors.append(
                T5833Sector(
                    sector_id=f"R{row}-{side}",
                    row=row,
                    side=side,
                    mode="empty",
                    mount_32=None,
                    mounts_128=[None, None, None, None],
                )
            )
    return sectors


def _create_default_data() -> ResourceStoreData:
    items = [
        # --- Board (8종) ---
        ResourceItem(
            id="board-t5833-hbm3e-32para",
            category="Board",
            name="T5833 HBM3E 32Para",
            manufacturer="Advantest",
            spec="HBM3E / 32Para",
            para_type="32Para",
            lab_zone="선반 #1",
            lab_level="1단",
        ),
        ResourceItem(
            id="board-t5833-hbm3e-128para",
            category="Board",
            name="T5833 HBM3E 128Para",
            manufacturer="Advantest",
            spec="HBM3E / 128Para",
            para_type="128Para",
            lab_zone="선반 #1",
            lab_level="2단",
        ),
        ResourceItem(
            id="board-t5833-hbm4-32para",
            category="Board",
            name="T5833 HBM4 32Para",
            manufacturer="Advantest",
            spec="HBM4 / 32Para",
            para_type="32Para",
            lab_zone="선반 #1",
            lab_level="3단",
        ),
        ResourceItem(
            id="board-t5833-m6242-hbm4-128para",
            category="Board",
            name="T5833 M6242 HBM4 128Para",
            manufacturer="Advantest",
            spec="M6242 / HBM4 / 128Para",
            para_type="128Para",
            lab_zone="선반 #2",
            lab_level="1단",
        ),
        ResourceItem(
            id="board-t5833-m5241-hbm4-128para",
            category="Board",
            name="T5833 M5241 HBM4 128Para",
            manufacturer="Advantest",
            spec="M5241 / HBM4 / 128Para",
            para_type="128Para",
            lab_zone="선반 #2",
            lab_level="2단",
        ),
        ResourceItem(
            id="board-t5833-hbm4e-32para",
            category="Board",
            name="T5833 HBM4E 32Para",
            manufacturer="Advantest",
            spec="HBM4E / 32Para",
            para_type="32Para",
            lab_zone="선반 #2",
            lab_level="3단",
        ),
        ResourceItem(
            id="board-t5833-m6242-hbm4e-128para",
            category="Board",
            name="T5833 M6242 HBM4E 128Para",
            manufacturer="Advantest",
            spec="M6242 / HBM4E / 128Para",
            para_type="128Para",
            lab_zone="선반 #3",
            lab_level="1단",
        ),
        ResourceItem(
            id="board-t5833-m5241-hbm4e-128para",
            category="Board",
            name="T5833 M5241 HBM4E 128Para",
            manufacturer="Advantest",
            spec="M5241 / HBM4E / 128Para",
            para_type="128Para",
            lab_zone="선반 #3",
            lab_level="2단",
        ),
        # --- MPGA Socket (5종) ---
        ResourceItem(
            id="mpga-okins-hbm3e",
            category="MPGA Socket",
            name="OKins HBM3E",
            manufacturer="OKins",
            spec="HBM3E",
            lab_zone="캐비닛 #1",
            lab_level="B1 - 상단",
        ),
        ResourceItem(
            id="mpga-okins-hbm4",
            category="MPGA Socket",
            name="OKins HBM4",
            manufacturer="OKins",
            spec="HBM4",
            lab_zone="캐비닛 #1",
            lab_level="B1 - 중단",
        ),
        ResourceItem(
            id="mpga-okins-hbm4e",
            category="MPGA Socket",
            name="OKins HBM4E",
            manufacturer="OKins",
            spec="HBM4E",
            lab_zone="캐비닛 #1",
            lab_level="B1 - 하단",
        ),
        ResourceItem(
            id="mpga-tfe-hbm4",
            category="MPGA Socket",
            name="TFE HBM4",
            manufacturer="TFE",
            spec="HBM4",
            lab_zone="캐비닛 #2",
            lab_level="B1 - 상단",
        ),
        ResourceItem(
            id="mpga-tfe-hbm4e",
            category="MPGA Socket",
            name="TFE HBM4E",
            manufacturer="TFE",
            spec="HBM4E",
            lab_zone="캐비닛 #2",
            lab_level="B1 - 중단",
        ),
        # --- Rubber Socket (3종) ---
        ResourceItem(
            id="rubber-hbm3e",
            category="Rubber Socket",
            name="Rubber Socket HBM3E",
            manufacturer="",
            spec="HBM3E",
            lab_zone="캐비닛 #3",
            lab_level="B1 - 상단",
        ),
        ResourceItem(
            id="rubber-hbm4",
            category="Rubber Socket",
            name="Rubber Socket HBM4",
            manufacturer="",
            spec="HBM4",
            lab_zone="캐비닛 #3",
            lab_level="B1 - 중단",
        ),
        ResourceItem(
            id="rubber-hbm4e",
            category="Rubber Socket",
            name="Rubber Socket HBM4E",
            manufacturer="",
            spec="HBM4E",
            lab_zone="캐비닛 #3",
            lab_level="B1 - 하단",
        ),
        # --- Heat Sink Debug Tool (2종) ---
        ResourceItem(
            id="heatsink-tool-m6242",
            category="Heat Sink Debug Tool",
            name="Heat Sink Debug Tool (M6242용)",
            manufacturer="",
            spec="M6242용",
            lab_zone="선반 #4",
            lab_level="1단",
        ),
        ResourceItem(
            id="heatsink-tool-m5241",
            category="Heat Sink Debug Tool",
            name="Heat Sink Debug Tool (M5241용)",
            manufacturer="",
            spec="M5241용",
            lab_zone="선반 #4",
            lab_level="2단",
        ),
        # --- Latch Debug Tool (2종) ---
        ResourceItem(
            id="latch-tool-hbm3e",
            category="Latch Debug Tool",
            name="Latch Debug Tool (HBM3E용)",
            manufacturer="",
            spec="HBM3E용",
            lab_zone="캐비닛 #4",
            lab_level="B1 - 상단",
        ),
        ResourceItem(
            id="latch-tool-hbm4",
            category="Latch Debug Tool",
            name="Latch Debug Tool (HBM4용)",
            manufacturer="",
            spec="HBM4용",
            lab_zone="캐비닛 #4",
            lab_level="B1 - 중단",
        ),
    ]

    for idx, item in enumerate(items, start=1):
        item.order = idx

    return ResourceStoreData(
        items=items,
        shop_sectors=_create_default_sectors(),
        updated_at=datetime.now().isoformat(timespec="seconds"),
    )


# =====================================================
#  저장소 로드 / 저장
# =====================================================

def _load_store() -> ResourceStoreData:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if not RESOURCES_FILE.exists():
        default_data = _create_default_data()
        _save_store(default_data)
        return default_data

    with open(RESOURCES_FILE, "r", encoding="utf-8") as f:
        raw = json.load(f)

    store = ResourceStoreData(**raw)
    dirty = False

    # 기존 캐비닛 레거시 단(1단~4단)을 B1/B2 구조로 자연스럽게 마이그레이션
    legacy_cab_map = {
        "1단": "B1 - 상단",
        "2단": "B1 - 중단",
        "3단": "B1 - 하단",
        "4단": "B2 - 상단",
    }
    for idx, item in enumerate(store.items, start=1):
        if item.order <= 0:
            item.order = idx
            dirty = True
        if item.lab_zone.startswith("캐비닛") and item.lab_level in legacy_cab_map:
            item.lab_level = legacy_cab_map[item.lab_level]
            dirty = True

    if len(store.shop_sectors) != 8:
        store.shop_sectors = _create_default_sectors()
        dirty = True

    if dirty:
        _save_store(store)
    return store


def _save_store(store: ResourceStoreData) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    store.updated_at = datetime.now().isoformat(timespec="seconds")
    tmp_file = RESOURCES_FILE.with_suffix(".json.tmp")
    with open(tmp_file, "w", encoding="utf-8") as f:
        json.dump(store.model_dump(), f, ensure_ascii=False, indent=2)
    tmp_file.replace(RESOURCES_FILE)


# =====================================================
#  이미지 폴더 스캔 및 자동 매칭
# =====================================================

def list_available_images() -> list[str]:
    """apps/resource-manager/images/ 내 이미지 파일 목록 반환"""
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    files = [
        p.name
        for p in sorted(IMAGES_DIR.iterdir(), key=lambda x: x.name.lower())
        if p.is_file() and p.suffix.lower() in IMAGE_EXTS
    ]
    return files


def _normalize_key(text: str) -> str:
    return re.sub(r"[^a-z0-9가-힣]+", "", text.lower())


def resolve_item_image(item: ResourceItem, available_images: list[str]) -> Optional[str]:
    """
    항목의 이미지 URL 해석
    1) item.image에 지정된 파일이 존재하면 우선 사용
    2) 미지정 시 images/ 폴더에서 id 또는 name과 일치하는 파일명 자동 매칭
    """
    if item.image and item.image in available_images:
        return f"/apps/resource-manager/images/{item.image}"

    id_key = _normalize_key(item.id)
    name_key = _normalize_key(item.name)
    for fname in available_images:
        stem_key = _normalize_key(Path(fname).stem)
        if stem_key and (stem_key == id_key or stem_key == name_key):
            return f"/apps/resource-manager/images/{fname}"
    return None


# =====================================================
#  T5833 장착 집계 유틸
# =====================================================

def compute_shop_mounted_counts(sectors: list[T5833Sector]) -> dict:
    """T5833 설비에 실제 장착된 품목별 수량 및 슬롯 점유 통계 계산"""
    counts: dict[str, int] = {}
    used_slots = 0
    count_32 = 0
    count_128 = 0

    def add_mount(mount: Optional[T5833SlotMount]) -> None:
        if not mount:
            return
        for field in (mount.board_id, mount.rubber_id, mount.mpga_id, mount.debug_tool_id):
            if field:
                counts[field] = counts.get(field, 0) + 1

    for sec in sectors:
        if sec.mode == "32Para" and sec.mount_32 and sec.mount_32.board_id:
            used_slots += 4
            count_32 += 1
            add_mount(sec.mount_32)
        elif sec.mode == "128Para":
            for m in (sec.mounts_128 or [])[:4]:
                if m and m.board_id:
                    used_slots += 1
                    count_128 += 1
                    add_mount(m)

    return {
        "counts_by_item": counts,
        "used_slots": used_slots,
        "total_slots": 32,
        "count_32para": count_32,
        "count_128para": count_128,
    }


def _apply_mounted_to_shop_qty(store: ResourceStoreData) -> None:
    """T5833 장착 수량이 현재 shop_qty보다 크면 자동 보정하거나 전체 장착 수량으로 동기화"""
    stats = compute_shop_mounted_counts(store.shop_sectors)
    mounted = stats["counts_by_item"]
    for item in store.items:
        item.shop_qty = mounted.get(item.id, 0)


# =====================================================
#  공개 서비스 함수
# =====================================================

def get_full_state() -> dict:
    """전체 현황 데이터(품목 + 이미지 해석 + T5833 섹터 + 요약 통계) 반환"""
    with _lock:
        store = _load_store()
        images = list_available_images()

    shop_stats = compute_shop_mounted_counts(store.shop_sectors)
    mounted_map = shop_stats["counts_by_item"]

    enriched_items = []
    totals = {
        "item_count": 0,
        "active_item_count": 0,
        "unused_item_count": 0,
        "total_qty": 0,
        "lab_qty": 0,
        "shop_qty": 0,
        "lent_out_qty": 0,
        "borrowed_in_qty": 0,
    }

    for item in store.items:
        d = item.model_dump()
        d["resolved_image"] = resolve_item_image(item, images)
        d["mounted_in_t5833"] = mounted_map.get(item.id, 0)
        # 정합성 체크: (Lab + Shop + 빌려준) vs (전체 보유 + 대여(빌려온))
        accounted = item.lab_qty + item.shop_qty + item.lent_out_qty
        expected = item.total_qty + item.borrowed_in_qty
        d["qty_diff"] = accounted - expected
        enriched_items.append(d)

        totals["item_count"] += 1
        if item.is_unused:
            totals["unused_item_count"] += 1
        else:
            totals["active_item_count"] += 1
            totals["total_qty"] += item.total_qty
            totals["lab_qty"] += item.lab_qty
            totals["shop_qty"] += item.shop_qty
            totals["lent_out_qty"] += item.lent_out_qty
            totals["borrowed_in_qty"] += item.borrowed_in_qty

    # 기본 6개 분류 + 사용자가 추가한 신규 분류를 순서대로 통합
    categories = list(RESOURCE_CATEGORIES)
    for item in store.items:
        if item.category and item.category not in categories:
            categories.append(item.category)

    return {
        "categories": categories,
        "items": enriched_items,
        "shop_sectors": [s.model_dump() for s in store.shop_sectors],
        "shop_stats": shop_stats,
        "images": images,
        "summary": totals,
        "updated_at": store.updated_at,
    }


def _slugify_id(category: str, name: str, existing_ids: set[str]) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", f"{category}-{name}".lower()).strip("-")
    if not base:
        base = "item"
    candidate = base[:48]
    if candidate not in existing_ids:
        return candidate
    idx = 2
    while f"{candidate}-{idx}" in existing_ids:
        idx += 1
    return f"{candidate}-{idx}"


def create_item(payload: ResourceItemCreate) -> ResourceItem:
    category = payload.category.strip()
    if not category:
        raise ValueError("분류명을 입력해 주세요.")

    with _lock:
        store = _load_store()
        existing_ids = {item.id for item in store.items}
        new_id = _slugify_id(category, payload.name, existing_ids)
        # Board인데 para_type이 비어 있으면 이름에서 '<숫자>Para' 패턴 자동 추론 (예: 32Para, 128Para, 256Para)
        para_type = payload.para_type.strip()
        if category == "Board" and not para_type:
            m = re.search(r"(\d+)\s*para", payload.name, re.IGNORECASE)
            if m:
                para_type = f"{m.group(1)}Para"

        next_order = max((i.order for i in store.items), default=0) + 1
        item = ResourceItem(
            id=new_id,
            category=category,
            name=payload.name.strip(),
            manufacturer=payload.manufacturer.strip(),
            spec=payload.spec.strip(),
            para_type=para_type,
            total_qty=payload.total_qty,
            lab_qty=payload.lab_qty,
            lab_zone=payload.lab_zone,
            lab_level=payload.lab_level,
            shop_qty=payload.shop_qty,
            lent_out_qty=payload.lent_out_qty,
            borrowed_in_qty=payload.borrowed_in_qty,
            image=payload.image.strip(),
            note=payload.note.strip(),
            is_unused=payload.is_unused,
            order=next_order,
        )
        store.items.append(item)
        _save_store(store)
        return item


def reorder_items(ordered_ids: list[str]) -> ResourceStoreData:
    """전달된 ID 순서대로 자원 목록 순서를 영구 재배치"""
    with _lock:
        store = _load_store()
        item_map = {item.id: item for item in store.items}
        reordered: list[ResourceItem] = []
        seen: set[str] = set()

        for item_id in ordered_ids:
            if item_id in item_map and item_id not in seen:
                reordered.append(item_map[item_id])
                seen.add(item_id)

        # 전달되지 않은 항목이 있더라도 손실 없이 뒤에 유지
        for item in store.items:
            if item.id not in seen:
                reordered.append(item)

        for idx, item in enumerate(reordered, start=1):
            item.order = idx

        store.items = reordered
        _save_store(store)
        return store


def update_item(item_id: str, payload: ResourceItemUpdate) -> Optional[ResourceItem]:
    with _lock:
        store = _load_store()
        target = next((i for i in store.items if i.id == item_id), None)
        if not target:
            return None

        updates = payload.model_dump(exclude_unset=True)
        if "category" in updates:
            cleaned_cat = (updates["category"] or "").strip()
            if not cleaned_cat:
                raise ValueError("분류명을 입력해 주세요.")
            updates["category"] = cleaned_cat

        for key, value in updates.items():
            if isinstance(value, str) and key in ("name", "manufacturer", "spec", "para_type", "image", "note"):
                value = value.strip()
            setattr(target, key, value)

        _save_store(store)
        return target


def delete_item(item_id: str) -> bool:
    with _lock:
        store = _load_store()
        before = len(store.items)
        store.items = [i for i in store.items if i.id != item_id]
        if len(store.items) == before:
            return False

        # T5833 섹터에서도 삭제된 품목 참조 정리
        def clean_mount(m: Optional[T5833SlotMount]) -> Optional[T5833SlotMount]:
            if not m:
                return None
            if m.board_id == item_id:
                return None
            if m.rubber_id == item_id:
                m.rubber_id = None
            if m.mpga_id == item_id:
                m.mpga_id = None
            if m.debug_tool_id == item_id:
                m.debug_tool_id = None
            return m

        for sec in store.shop_sectors:
            if sec.mode == "32Para":
                sec.mount_32 = clean_mount(sec.mount_32)
                if sec.mount_32 is None:
                    sec.mode = "empty"
            elif sec.mode == "128Para":
                sec.mounts_128 = [clean_mount(m) for m in (sec.mounts_128 or [])[:4]]
                while len(sec.mounts_128) < 4:
                    sec.mounts_128.append(None)
                if all(m is None for m in sec.mounts_128):
                    sec.mode = "empty"

        _save_store(store)
        return True


def update_shop_sector(sector_id: str, payload: T5833SectorUpdate) -> Optional[T5833Sector]:
    with _lock:
        store = _load_store()
        sector = next((s for s in store.shop_sectors if s.sector_id == sector_id), None)
        if not sector:
            return None

        sector.mode = payload.mode
        if payload.mode == "empty":
            sector.mount_32 = None
            sector.mounts_128 = [None, None, None, None]
        elif payload.mode == "32Para":
            sector.mount_32 = payload.mount_32 if (payload.mount_32 and payload.mount_32.board_id) else None
            sector.mounts_128 = [None, None, None, None]
            if sector.mount_32 is None:
                sector.mode = "empty"
        elif payload.mode == "128Para":
            mounts = list(payload.mounts_128[:4])
            while len(mounts) < 4:
                mounts.append(None)
            cleaned = [m if (m and m.board_id) else None for m in mounts]
            sector.mount_32 = None
            sector.mounts_128 = cleaned
            if all(m is None for m in cleaned):
                sector.mode = "empty"

        if payload.sync_shop_qty:
            _apply_mounted_to_shop_qty(store)

        _save_store(store)
        return sector


def sync_shop_quantities_from_t5833() -> dict:
    with _lock:
        store = _load_store()
        _apply_mounted_to_shop_qty(store)
        _save_store(store)
    return get_full_state()
