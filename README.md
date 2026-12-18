# Frame Launcher 🚀

**다크 / 라이트 모드 지원 3열 균일 액자(Frame) 그리드 UI**를 통해 사내 엔지니어링 웹 앱과 HTML 페이지를 한곳에서 관리·실행하는 **폐쇄망(100% 오프라인) 지원 런처 플랫폼**입니다.

## 주요 특징

- **가로 3칸 균일 액자 그리드**: 모든 카드가 동일한 폭·높이로 정렬되며, 데스크톱 첫 화면에 스크롤 없이 **6개 앱(2줄 × 3열)**이 온전히 표시됩니다.
- **다크 / 라이트 모드 전역 동기화**: 런처 헤더·모달 헤더는 물론 등록된 **모든 앱 내부에서도** 다크/라이트 모드를 즉시 전환할 수 있으며, `localStorage`(`frame_launcher_theme`) 및 `postMessage`로 화면 간 테마가 실시간 동기화됩니다. 라이트 모드 시 텍스트·차트·SVG·3D 배경의 고대비 가독성이 자동 적용됩니다.
- **100% 폐쇄망(오프라인) 대응**: 외부 CDN·웹폰트 요청 **0건**. Three.js 등 3D 라이브러리도 프로젝트 내부(`vendor/three/`)에 로컬 내장되어 사내 방화벽 환경에서 즉시 동작합니다.
- **실시간 필터 & 검색**: 카테고리 필터, 실시간 검색(앱 이름·설명·카테고리·개발자 ID, 단축키 `/`), 카드 우측 상단 개발자 ID(`author`) 표시를 지원합니다.
- **서버 재시작 없는 HTML 추가**: `apps/` 전체 통합 정적 서빙과 `backend/config/apps.json` 핫 리로드로 새 HTML 파일/폴더 추가 후 브라우저 새로고침만으로 즉시 반영됩니다.
- **모달 뷰어 편의 기능**: 경로 표시, `☀️/🌙 테마 전환`, `↻ 새로고침`, `↗ 새 탭`, `ESC` 닫기, iframe 캐시 자동 무력화 지원.

---

## 기술 스택

- **프론트엔드**: HTML5 / CSS3 (다크·라이트 테마 전환 지원) / Vanilla JavaScript (ES Modules) / Three.js (로컬 오프라인 3D)
- **백엔드**: Python FastAPI + Uvicorn + Pydantic (`uv` `.venv` 가상환경)
- **설정 · 저장소**: `backend/config/apps.json` (앱 목록), `backend/data/resources.json` (자원 관리 데이터)

---

## 빠른 시작

### 1. 원클릭 실행 (Windows 권장)

이미 `backend\.venv` 환경이 구성되어 있다면 프로젝트 루트의 배치 파일을 더블클릭하세요.

- **[start_frame_launcher.bat](start_frame_launcher.bat)** 실행 → 백엔드 서버 자동 시작 + 2초 후 브라우저(`http://localhost:8000`) 자동 오픈

### 2. 처음 환경을 구성하는 경우

```powershell
cd backend
uv venv .venv
.venv\Scripts\Activate.ps1     # Windows PowerShell
# source .venv/bin/activate    # macOS / Linux
uv pip install -r requirements.txt
python main.py
```

> 외부 인터넷이 차단된 폐쇄망 환경 설치 방법은 [폐쇄망 배포 및 추가 가이드](docs/OFFLINE_DEPLOYMENT_GUIDE.md)를 참고하세요.

### 3. 접속 주소

- **런처 메인 화면**: `http://localhost:8000`
- **API 문서 (Swagger UI)**: `http://localhost:8000/docs`

---

## 등록된 주요 앱

| 순서 | 앱 | 카테고리 | 개발자 | 핵심 기능 | 상태 |
|---|---|---|---|---|---|
| 1 | 🔧 **소켓 접촉 시뮬레이터** | 시뮬레이션 | `ji0816.choi` | Latch(Dial)·HeatSink 모드, 초기 2D 단면도 ↔ Three.js 3D 전환, 좌측 하단 Rubber Socket 압축량 고정 HUD | ✅ Ready |
| 2 | ⚡ **PDN RLC 등가 모델러** | 시뮬레이션 | `ji0816.choi` | 모델 B(Π 다단 래더)·모델 A(병렬 3-Branch)·ADS Z(2,2) 데모 통합 탭, **다포트(`.s4p`~`.sNp`) 멀티-파워 자동 인식·파워별 탭/요약 모델링**, 범용 벌크·디캡 1/2 `SRF` 자동 정렬, 곡선 모드 측정 점선 오버레이·대표 지점 오차표, 파일 첨부 및 **메모장 텍스트 붙여넣기** 지원 | ✅ Ready |
| 3 | 📦 **자원 관리 현황판** | 도구 | `ji0816.choi` | C56F Lab실(선반 #1~4·**오픈형 6칸 캐비닛 B1·B2 상/중/하**)·C-Line 2F Shop(T5833 `SITE #1~#8` 32슬롯) 3D 디지털 트윈, **미사용 자원 숨김/보기 토글**, **관리자 전용 단일·다중 순서 변경(버튼·드래그)**, 자율 로봇 애니메이션, 관리자 인증(`test1!`)·자동 잠금, 로컬 이미지 폴더 연동 | ✅ Ready |
| 4 | 🎓 **ADS Study Lab · SI/PI 학습** | 학습 | `jw89.choi` | SI·PI·EMI 이론, **부록 6편(깊이 읽기)**, 실습실 7개(스택업·채널 EYE·크로스토크·반사·PDN Vdroop·EMI·S-파라미터→RLC 변환 및 **예제 회로 그림·변환 등가회로도·다포트 비동기 변환**), ADS식 회로도 연습장, 퀴즈. 다크/라이트 모드 연동, Touchstone 파일 첨부 및 **텍스트 붙여넣기** 지원, 외부 링크는 주소 복사로 대체(폐쇄망판) | ✅ Ready |
| 5~8 | 📊 대시보드 / ✏️ 코드 에디터 / 🖼️ 이미지 갤러리 / 🔗 API 테스터 | 분석·개발·도구 | - | 확장용 템플릿 슬롯 | 🚧 Placeholder |

---

## 새 HTML 페이지 / 앱 추가 방법

1. `apps/` 디렉토리에 단일 `.html` 파일 또는 새 폴더(`index.html` 포함) 배치
2. `backend/config/apps.json`에 새 항목 추가 (`author` 개발자 ID 포함 가능, `order`는 마지막 번호 다음부터)
3. 브라우저 새로고침 (**서버 재시작 불필요**)
4. [폐쇄망 점검 명령어](docs/OFFLINE_DEPLOYMENT_GUIDE.md#5-외부-cdn-잔여-여부-자동-점검-방법)로 외부 URL 0건 확인 (웹폰트 · CDN뿐 아니라 참고용 `https://` 링크도 잡힙니다)

> 다른 저장소에서 빌드한 결과물 폴더를 넣는 경우(예: `apps/ads-study-lab/`)는 [HTML 페이지 추가 가이드의 방법 C](docs/HTML_PAGE_GUIDE.md#방법-c-다른-곳에서-빌드한-페이지-넣기-예-ads-study-lab)를 참고하세요.

---

## 문서 안내

| 문서 | 대상 및 내용 |
|---|---|
| [HTML 페이지 추가 가이드](docs/HTML_PAGE_GUIDE.md) | 단일 HTML 파일 및 폴더형 페이지 빠른 추가, 다크/라이트 테마 연동 스타터 템플릿, `apps.json` 필드 및 `author` 규칙 |
| [자원 관리 현황판 관리자 매뉴얼](docs/RESOURCE_MANAGER_ADMIN_GUIDE.md) | 관리자 인증/자동 잠금/비밀번호 변경, 로컬 `images/` 폴더 이미지 등록, 새 품목·미사용 자원 토글, 관리자 전용 단일·다중 순서 변경, 오픈형 6칸 캐비닛(`B1·B2`), T5833 `SITE #1~#8` 구성, 데이터 백업 |
| [PDN RLC 등가 모델러 사용 가이드](apps/pdn-pi-ladder-modeler/README.md) | 모델 B/A 범용 3-뱅크 RLC 구조(`SRF` 자동 정렬), 곡선 모드 측정 점선·대표 지점 오차표 해석, 다포트(`.s4p`~`.sNp`) 멀티-파워 탭 모델링 및 [검증 예제 안내](apps/pdn-pi-ladder-modeler/examples/README.md) |
| [폐쇄망 배포 및 추가 가이드](docs/OFFLINE_DEPLOYMENT_GUIDE.md) | 외부망 `wheelhouse` 반입 준비, 폐쇄망 오프라인 설치, 사내망 포트 개방, 외부 CDN 0건 자동 점검, 라이선스 현황 |
| [앱 통합 가이드](docs/APP_INTEGRATION_GUIDE.md) | Tkinter/PyQt 웹 변환, Node.js, Streamlit, FastAPI 마이크로서비스 통합 방법 |

---

## 주요 백엔드 API

| 엔드포인트 | 설명 |
|---|---|
| `GET /api/apps/` · `GET /api/apps/categories` | 전체 앱 목록 및 카테고리 목록 조회 |
| `GET /api/pages/?page=1&category=all&q=` | 페이지네이션·카테고리·검색어(이름/설명/카테고리/ID/개발자 ID) 조회 |
| `GET /api/resources/` · `GET /api/resources/images` | 자원 관리 현황, T5833 `SITE #1~#8` 구성, `images/` 폴더 목록 조회 |
| `POST /api/resources/auth/login` · `change-password` | 자원 관리 관리자 인증 및 비밀번호 변경 |
| `POST/PUT/DELETE /api/resources/items` · `PUT /api/resources/items/reorder` · `PUT /api/resources/shop/sectors/{id}` | 자원 품목 CRUD, 단일·다중 순서 일괄 변경, T5833 설비 구성 저장 (관리자 인증 필수) |

---

## 프로젝트 구조

```text
frame-launcher/
├── start_frame_launcher.bat          # Windows 원클릭 실행 배치 파일
├── README.md                         # 프로젝트 개요 및 빠른 시작
├── backend/                          # FastAPI 백엔드
│   ├── main.py                       # 서버 진입점 (API + /apps 통합 마운트 + no-store 헤더)
│   ├── requirements.txt              # Python 의존성 (fastapi, uvicorn, pydantic)
│   ├── config/
│   │   └── apps.json                 # 런처 앱 카드 설정 (핫 리로드 지원)
│   ├── data/                         # 자원 관리 런타임 데이터 (자동 생성)
│   │   ├── resources.json            # 재고 · 대여 이력 · T5833 구성
│   │   └── resource_auth.json        # 관리자 비밀번호 SHA-256 해시
│   ├── models/
│   │   ├── schemas.py                # 런처 앱 스키마 (author 검증 포함)
│   │   └── resource_schemas.py       # 자원 관리 및 T5833 스키마
│   ├── routers/
│   │   ├── apps.py
│   │   ├── pages.py
│   │   └── resources.py              # 자원 관리 · 인증 · 이미지 스캔 API
│   └── services/
│       ├── app_manager.py
│       └── resource_manager.py
├── frontend/                         # 런처 프론트엔드 (외부 CDN 0건)
│   ├── index.html
│   ├── css/style.css
│   └── js/                           # api.js, app.js, card-renderer.js, pagination.js
├── apps/                             # 등록된 웹 앱 디렉토리 (/apps/* 서빙)
│   ├── socket-simulator/             # 소켓 접촉 시뮬레이터 (2D/3D, vendor/three/)
│   ├── pdn-pi-ladder-modeler/        # PDN RLC 등가 모델러 (모델 A·B·데모 탭, 멀티-파워 UI, examples/)
│   ├── resource-manager/             # 자원 관리 현황판 (3D 디지털 트윈, images/, vendor/three/)
│   ├── ads-study-lab/                # ADS Study Lab (SI/PI 학습 · 실습실 · 회로도 연습장, 빌드 결과물)
│   └── sample-*                      # 확장용 Placeholder 앱
└── docs/                             # 운영·개발 문서
    ├── HTML_PAGE_GUIDE.md
    ├── RESOURCE_MANAGER_ADMIN_GUIDE.md
    ├── OFFLINE_DEPLOYMENT_GUIDE.md
    └── APP_INTEGRATION_GUIDE.md
```
