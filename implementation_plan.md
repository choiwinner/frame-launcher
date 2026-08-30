# Frame Launcher - 다크형 액자식 앱 런처 (v2)

다크 테마 기반의 카드(액자) 그리드 UI를 통해 여러 웹 앱을 선택·실행할 수 있는 런처 플랫폼입니다.
각 카드를 클릭하면 해당 앱이 iframe 또는 새 탭으로 열리며, JSON 설정 파일 하나만 수정하면 새 앱을 추가할 수 있는 확장 구조입니다.

![참고 디자인](file:///c:/python/frame-launcher/예제.jpg)

---

## User Review Required

> [!IMPORTANT]
> **앱 실행 방식**: 카드 클릭 시 **iframe 모달 방식** (런처 페이지 안에서 앱을 열고 닫기) + **새 탭 열기 옵션** 두 가지를 모두 지원합니다.

> [!IMPORTANT]
> **페이지네이션**: 앱이 많아질 경우 페이지네이션 방식으로 구현합니다. 한 페이지당 **9개 카드 (3×3 그리드)** 기본값입니다.

> [!IMPORTANT]
> **Socket Simulator 웹 변환**: 기존 Tkinter 앱을 HTML5 Canvas + JS로 완전 변환하여 첫 번째 "ready" 샘플 앱으로 포함합니다.

## Open Questions

> [!NOTE]
> 1. FastAPI 백엔드 포트 기본값은 `8000`으로 설정할 예정인데 변경이 필요한지?
> 2. 앱 등록/관리를 위한 어드민 페이지도 필요한지? (현재 계획은 JSON 설정 파일로 관리)

---

## 전체 아키텍처

```mermaid
graph TB
    subgraph Frontend["프론트엔드 (HTML/CSS/JS)"]
        A["index.html - 런처 메인 페이지"]
        B["app-viewer - iframe 앱 뷰어 모달"]
        C["CSS - 다크 테마 + 글래스모피즘"]
        D["JS - 카드 렌더링 + 페이지네이션"]
    end
    
    subgraph Backend["백엔드 (FastAPI)"]
        E["main.py - FastAPI 서버"]
        F["routers/apps.py - 앱 관리 API"]
        G["routers/pages.py - 페이지 관리 API"]
        H["config/apps.json - 앱 설정 파일"]
    end
    
    subgraph Apps["등록된 앱들"]
        I["apps/socket-simulator/ (웹 변환된 tkinter 앱)"]
        J["apps/sample-notes/ (순수 웹 앱)"]
        K["apps/... (확장)"]
    end
    
    A --> E
    D --> F
    D --> G
    F --> H
    E --> I
    E --> J
    E --> K
```

---

## 프로젝트 디렉토리 구조

```
frame-launcher/
├── backend/
│   ├── main.py                       # FastAPI 앱 진입점 + 정적파일 서빙
│   ├── config/
│   │   └── apps.json                 # 앱 등록 설정 파일
│   ├── routers/
│   │   ├── apps.py                   # 앱 CRUD API
│   │   └── pages.py                  # 페이지네이션 API
│   ├── models/
│   │   └── schemas.py                # Pydantic 모델
│   ├── services/
│   │   └── app_manager.py            # 앱 관리 비즈니스 로직
│   └── requirements.txt              # Python 의존성
├── frontend/
│   ├── index.html                    # 메인 런처 페이지
│   ├── css/
│   │   └── style.css                 # 다크 테마 스타일시트
│   ├── js/
│   │   ├── app.js                    # 메인 앱 로직
│   │   ├── card-renderer.js          # 카드 렌더링 모듈
│   │   ├── pagination.js             # 페이지네이션 모듈
│   │   └── api.js                    # API 통신 모듈
│   └── assets/
│       └── icons/                    # 앱 아이콘 에셋
├── apps/                             # 등록된 앱 디렉토리
│   ├── socket-simulator/             # ★ 웹 변환된 소켓 시뮬레이터
│   │   ├── index.html
│   │   ├── css/
│   │   │   └── simulator.css
│   │   └── js/
│   │       ├── simulator.js          # 메인 시뮬레이션 로직
│   │       ├── canvas-renderer.js    # Canvas 시각화 렌더러
│   │       └── recipes.js            # 레시피 데이터
│   ├── sample-dashboard/             # 샘플 대시보드 (placeholder)
│   │   └── index.html
│   ├── sample-notes/                 # 샘플 메모장 (ready)
│   │   └── index.html
│   ├── sample-editor/                # 샘플 코드 에디터 (placeholder)
│   │   └── index.html
│   ├── sample-gallery/               # 샘플 갤러리 (placeholder)
│   │   └── index.html
│   └── sample-api-tester/            # 샘플 API 테스터 (placeholder)
│       └── index.html
├── docs/
│   └── APP_INTEGRATION_GUIDE.md      # ★ 앱 통합 가이드 문서
└── README.md
```

---

## Proposed Changes

### 1. 백엔드 (FastAPI)

---

#### [NEW] [requirements.txt](file:///c:/python/frame-launcher/backend/requirements.txt)
```
fastapi>=0.104.0
uvicorn[standard]>=0.24.0
pydantic>=2.0.0
```

#### [NEW] [main.py](file:///c:/python/frame-launcher/backend/main.py)
- FastAPI 앱 생성 및 CORS 미들웨어 설정
- 프론트엔드 정적 파일 마운트 (`/` → `frontend/`)
- `apps/` 디렉토리 내 모든 앱 폴더를 자동 마운트 (`/apps/{app_id}/`)
- 라우터 등록 (`/api/apps`, `/api/pages`)
- uvicorn 서버 실행 (`0.0.0.0:8000`)

#### [NEW] [apps.json](file:///c:/python/frame-launcher/backend/config/apps.json)

앱 등록 설정 파일 구조:

```json
{
  "apps": [
    {
      "id": "socket-simulator",
      "title": "소켓 접촉 시뮬레이터",
      "description": "Latch/HeatSink 통합 소켓 접촉 시뮬레이션 도구",
      "icon": "🔧",
      "category": "시뮬레이션",
      "status": "ready",
      "type": "web",
      "path": "/apps/socket-simulator/",
      "open_mode": "iframe",
      "size": "large",
      "color_accent": "#1565C0",
      "preview_image": null,
      "order": 1
    },
    {
      "id": "sample-notes",
      "title": "메모장",
      "description": "마크다운 메모 앱",
      "icon": "📝",
      "category": "도구",
      "status": "ready",
      "type": "web",
      "path": "/apps/sample-notes/",
      "open_mode": "iframe",
      "size": "medium",
      "color_accent": "#4CAF50",
      "preview_image": null,
      "order": 2
    }
  ],
  "pages_config": {
    "cards_per_page": 9,
    "grid_columns": 3
  }
}
```

**핵심 필드 설명:**

| 필드 | 값 | 설명 |
|------|-----|------|
| `status` | `"ready"` / `"placeholder"` | 앱 사용 가능 여부. placeholder는 "준비 중" 표시 |
| `type` | `"web"` | 웹 앱 타입 (향후 확장 가능) |
| `size` | `"large"` / `"medium"` / `"small"` | large=2열, medium=1열, small=1열(낮은 높이) |
| `open_mode` | `"iframe"` / `"newtab"` | 런처 내 모달 or 새 탭 |
| `preview_image` | 경로 or `null` | 카드에 표시할 미리보기 이미지 |

#### [NEW] [schemas.py](file:///c:/python/frame-launcher/backend/models/schemas.py)
- `AppItem` Pydantic 모델
- `PagesConfig` 모델
- `AppsConfig` 모델 (apps 리스트 + pages_config)
- `PageResponse` 모델 (현재 페이지 앱 목록 + 총 페이지 수 + 현재 페이지)

#### [NEW] [app_manager.py](file:///c:/python/frame-launcher/backend/services/app_manager.py)
- `load_apps()`: apps.json 로드 (파일 감시하여 핫 리로드)
- `get_apps_page(page, per_page, category)`: 페이지네이션 + 카테고리 필터
- `get_app_by_id(app_id)`: 특정 앱 정보 조회
- `get_categories()`: 고유 카테고리 목록 추출

#### [NEW] [apps.py](file:///c:/python/frame-launcher/backend/routers/apps.py)
- `GET /api/apps` — 전체 앱 목록
- `GET /api/apps/categories` — 카테고리 목록
- `GET /api/apps/{app_id}` — 특정 앱 상세

#### [NEW] [pages.py](file:///c:/python/frame-launcher/backend/routers/pages.py)
- `GET /api/pages?page=1&per_page=9&category=all` — 페이지네이션된 앱 목록

---

### 2. 프론트엔드 (HTML/CSS/JS)

Nuxt 공식 사이트 스타일의 다크 테마 카드 그리드 UI

---

#### [NEW] [index.html](file:///c:/python/frame-launcher/frontend/index.html)
- 메인 런처 페이지 HTML 구조
- 상단 헤더 (로고 + 제목 + 카테고리 필터 탭)
- 카드 그리드 컨테이너 (CSS Grid)
- 페이지네이션 컨트롤
- iframe 모달 오버레이 (앱 실행 시 슬라이드업으로 표시)
- Google Fonts (Inter) 로드

#### [NEW] [style.css](file:///c:/python/frame-launcher/frontend/css/style.css)

디자인 핵심 요소:

```css
/* 배경: 딥 네이비 그라디언트 */
background: linear-gradient(135deg, #0f172a 0%, #1e293b 50%, #0f172a 100%);

/* 카드: 글래스모피즘 */
background: rgba(30, 41, 59, 0.7);
backdrop-filter: blur(12px);
border: 1px solid rgba(148, 163, 184, 0.1);
border-radius: 16px;

/* 호버: 글로우 + 스케일 */
transform: scale(1.02);
border-color: rgba(99, 102, 241, 0.4);
box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);
```

- **카드 크기**: large → `grid-column: span 2`, medium/small → `span 1`
- **반응형**: 3열 → 2열 → 1열 (1024px, 640px 브레이크포인트)
- **placeholder 카드**: 점선 테두리 + 반투명 + "준비 중" 배지
- **페이지 전환**: fade-in 애니메이션 (stagger 효과)
- **모달**: fullscreen 오버레이 + 슬라이드업 + 닫기 버튼

#### [NEW] [app.js](file:///c:/python/frame-launcher/frontend/js/app.js)
- 메인 앱 초기화, 이벤트 바인딩, 카테고리 필터 상태 관리
- iframe 모달 열기/닫기, ESC 키 단축키

#### [NEW] [card-renderer.js](file:///c:/python/frame-launcher/frontend/js/card-renderer.js)
- 앱 데이터 → 카드 DOM 동적 생성
- 카드 크기별 레이아웃 (large/medium/small)
- placeholder 카드 특별 렌더링 (점선 + "준비 중" 배지 + 어둡게)
- `color_accent` 활용한 카드별 글로우 색상
- 카드 진입 stagger fade-in 애니메이션

#### [NEW] [pagination.js](file:///c:/python/frame-launcher/frontend/js/pagination.js)
- 페이지 번호 렌더링 및 전환
- URL 해시(`#page=2`)로 페이지 상태 유지

#### [NEW] [api.js](file:///c:/python/frame-launcher/frontend/js/api.js)
- `fetchApps(page, perPage, category)` / `fetchCategories()` 등
- API 에러 핸들링 및 로딩 상태

---

### 3. ★ Socket Simulator 웹 변환 (핵심 앱)

기존 Tkinter 앱을 HTML5 Canvas + JavaScript로 **완전 변환**합니다.

---

#### [NEW] [index.html](file:///c:/python/frame-launcher/apps/socket-simulator/index.html)
기존 Tkinter 레이아웃을 웹으로 재구성:
- **좌측 패널** (380px 고정폭): 모드 전환 버튼 + 레시피 선택 + 슬라이더/수치 입력 + 연산 결과
- **우측 패널** (나머지 공간): HTML5 Canvas 시각화
- 다크 테마 (기존 Tkinter 밝은 테마 → 런처와 통일된 다크 테마)

#### [NEW] [simulator.css](file:///c:/python/frame-launcher/apps/socket-simulator/css/simulator.css)
```
좌측 패널: #1e293b 배경, 구역별 LabelFrame → 카드형 섹션
슬라이더: CSS 커스텀 range input (다크 테마)
Spinbox: number input (다크 테마)
Combobox: select 드롭다운 (다크 테마)
모드 버튼: Latch=파란색, HeatSink=보라색 (기존과 동일)
```

#### [NEW] [simulator.js](file:///c:/python/frame-launcher/apps/socket-simulator/js/simulator.js)

Tkinter → JS 매핑 구조:

```javascript
// 기존 Tkinter 클래스 → JS 모듈
class SocketSimulator {
    constructor() {
        this.currentMode = "Latch";  // ← self.current_mode
        this.SCALE = 25;             // ← self.SCALE
        
        // tk.DoubleVar → JS 상태 객체
        this.latchVars = {
            s_max: 0.55, s_hard: 0.40,
            d_h: 10.0, dial_val: 10.0, dial_offset: 0.40
        };
        this.heatsinkVars = {
            s_max: 0.55, s_hard: 0.40,
            d_h: 10.0, g_h: 4.5, i_h: 5.0, h_g: 0.9
        };
    }
    
    // ttk.Scale command → input event listener
    onScaleChanged(varName, fromVal, toVal) { ... }
    
    // ttk.Spinbox bind → input/change event listener
    onEntryChanged(varName, fromVal, toVal) { ... }
    
    // self.update_simulation() → 동일 로직
    updateSimulation() { ... }
    
    // self.switch_mode() → 동일 로직 (DOM show/hide)
    switchMode(mode) { ... }
}
```

**변환 핵심 매핑표:**

| Tkinter | HTML5/JS | 비고 |
|---------|----------|------|
| `tk.DoubleVar` | `this.vars = {}` 상태 객체 | 양방향 바인딩 직접 구현 |
| `ttk.Scale` | `<input type="range" step="0.01">` | `input` 이벤트 |
| `ttk.Spinbox` | `<input type="number" step="0.01">` | `change` 이벤트 |
| `ttk.Combobox` | `<select>` | `change` 이벤트 |
| `tk.Canvas.create_rectangle()` | `ctx.fillRect()` | 직접 매핑 |
| `tk.Canvas.create_polygon()` | `ctx.beginPath(); ctx.moveTo(); ctx.lineTo(); ctx.fill()` | 직접 매핑 |
| `tk.Canvas.create_line()` | `ctx.beginPath(); ctx.moveTo(); ctx.lineTo(); ctx.stroke()` | 직접 매핑 |
| `tk.Canvas.create_oval()` | `ctx.arc()` | 직접 매핑 |
| `tk.Canvas.create_text()` | `ctx.fillText()` | 직접 매핑 |
| `pack_forget()` / `pack()` | `element.style.display = 'none' / 'block'` | 모드 전환 |

#### [NEW] [canvas-renderer.js](file:///c:/python/frame-launcher/apps/socket-simulator/js/canvas-renderer.js)

Tkinter Canvas 시각화 코드를 HTML5 Canvas API로 1:1 변환:

- **Latch 모드**: PCB → Socket → MPGA Socket → Metal Lid(ㄷ자) → Pusher → 다이얼 나사축 → 다이얼 노브 → 다이얼 게이지 → 지시선/범례
- **HeatSink 모드**: PCB → Rubber Socket → MPGA Socket → Socket Guide → Insert → Heat Sink(핀 포함) → 가로핀 → 지시선/범례
- `requestAnimationFrame` 기반 효율적 렌더링
- `ResizeObserver`로 캔버스 리사이즈 대응

#### [NEW] [recipes.js](file:///c:/python/frame-launcher/apps/socket-simulator/js/recipes.js)

레시피 프리셋 데이터 분리:
```javascript
export const RUBBER_RECIPES = {
    "HBM3E": { s_max: 0.55, s_hard: 0.40 },
    "HBM4":  { s_max: 0.75, s_hard: 0.50 },
    "HBM4E": { s_max: 0.55, s_hard: 0.38 }
};

export const OFFSET_RECIPES = {
    "HBM3E Latch": { dial_offset: 0.40 },
    "HBM4 Latch":  { dial_offset: 0.50 }
};

export const MPGA_RECIPES = {
    "HBM3E": { d_h: 9.95 },
    "HBM4":  { d_h: 9.75 },
    "HBM4E": { d_h: 9.95 }
};
```

---

### 4. 샘플 앱 (플레이스홀더)

---

#### [NEW] 샘플 앱 구성 (총 6개)

| 앱 ID | 제목 | 크기 | 상태 | 설명 |
|-------|------|------|------|------|
| `socket-simulator` | 🔧 소켓 접촉 시뮬레이터 | large | **ready** | Tkinter에서 웹 변환된 풀 앱 |
| `sample-notes` | 📝 메모장 | medium | **ready** | 간단한 마크다운 메모 앱 |
| `sample-dashboard` | 📊 대시보드 | large | placeholder | 데이터 모니터링 (개발 예정) |
| `sample-editor` | ✏️ 코드 에디터 | medium | placeholder | 웹 코드 편집기 (개발 예정) |
| `sample-gallery` | 🖼️ 이미지 갤러리 | medium | placeholder | 이미지 관리 (개발 예정) |
| `sample-api-tester` | 🔗 API 테스터 | medium | placeholder | REST API 테스트 (개발 예정) |

- **ready 앱**: 동작하는 완전한 HTML/CSS/JS 제공
- **placeholder 앱**: 다크 테마 "개발 예정" 메시지 + 앱 아이콘 표시

---

### 5. ★ 앱 통합 가이드 문서

---

#### [NEW] [APP_INTEGRATION_GUIDE.md](file:///c:/python/frame-launcher/docs/APP_INTEGRATION_GUIDE.md)

앱 종류별 통합 방법을 상세히 안내하는 가이드 문서:

```markdown
# 앱 통합 가이드

## 1. 순수 웹 앱 (HTML/CSS/JS) 추가
  - apps/ 폴더에 디렉토리 생성 → index.html 배치
  - apps.json에 항목 추가
  - 서버 재시작

## 2. Tkinter/PyQt 등 데스크톱 앱 → 웹 변환 가이드
  ### 변환 절차
  1) UI 요소 매핑표 (위젯 → HTML 대응)
  2) 상태 관리 변환 (tk.Variable → JS 상태 객체)
  3) 이벤트 바인딩 변환 (bind → addEventListener)
  4) Canvas 시각화 변환 (tk.Canvas → HTML5 Canvas)
  5) 레이아웃 변환 (pack/grid → CSS Flexbox/Grid)
  
  ### Tkinter → HTML5 위젯 매핑 참조표
  (전체 매핑 테이블)
  
  ### 실전 예제: Socket Simulator 변환 사례
  (코드 비교 예제)

## 3. Node.js 앱 추가
  - 별도 포트에서 실행
  - apps.json의 path에 http://localhost:포트 지정
  - open_mode: "newtab" 권장
  - 또는 빌드 결과물(dist/)을 apps/ 폴더에 배치하여 iframe 사용

## 4. Streamlit 앱 추가
  - 별도 포트에서 streamlit run
  - apps.json path에 URL 지정
  - open_mode: "newtab" 또는 "iframe"

## 5. FastAPI 마이크로서비스 앱 추가
  - 별도 FastAPI 앱을 다른 포트에서 실행
  - 프론트 HTML을 apps/ 폴더에 배치
  - API 호출은 해당 포트로 직접 통신

## 6. Placeholder → Ready 전환 절차
  - status를 "ready"로 변경
  - 실제 앱 파일 배치
  - path 업데이트
```

---

### 6. 프로젝트 설정

---

#### [NEW] [README.md](file:///c:/python/frame-launcher/README.md)
- 프로젝트 개요 및 스크린샷
- 빠른 시작 (설치 → 실행 → 브라우저 접속)
- 새 앱 추가 방법 간략 안내 → 상세는 APP_INTEGRATION_GUIDE.md 참조
- 기술 스택 설명

---

## Verification Plan

### Automated Tests
```bash
# 1. 백엔드 서버 시작
cd backend
uv venv .venv
.venv\Scripts\activate
uv pip install -r requirements.txt
python main.py

# 2. API 테스트
curl http://localhost:8000/api/apps
curl http://localhost:8000/api/pages?page=1&per_page=9
curl http://localhost:8000/api/apps/socket-simulator
curl http://localhost:8000/api/apps/categories
```

### Manual Verification
- `http://localhost:8000` 접속 → 런처 UI가 참고 이미지와 유사한 다크 카드 그리드인지 확인
- 카드 호버 시 글로우 + 스케일 애니메이션 동작 확인
- **Socket Simulator 카드 클릭** → iframe 모달로 시뮬레이터 로드 → Latch/HeatSink 모드 전환, 슬라이더 조작, Canvas 시각화 정상 동작 확인
- 메모장 카드 클릭 → iframe 모달로 메모 앱 로드 확인
- placeholder 카드 클릭 → "준비 중" 안내 표시 확인
- 카테고리 필터 전환 시 카드 필터링 확인
- 반응형 레이아웃 (모바일/태블릿) 확인
- ESC 키로 모달 닫기 확인
- 페이지네이션 (앱이 9개 이상일 경우) 동작 확인
