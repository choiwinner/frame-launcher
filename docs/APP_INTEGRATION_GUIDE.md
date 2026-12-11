# 앱 통합 가이드

Frame Launcher에 새로운 앱을 추가하는 방법을 안내합니다.  
앱 유형별로 통합 방법이 다르므로, 해당 섹션을 참고하세요.

---

## 목차

1. [순수 웹 앱 (HTML/CSS/JS) 추가](#1-순수-웹-앱-htmlcssjs-추가)
2. [Tkinter/PyQt 데스크톱 앱 → 웹 변환](#2-tkinterpyqt-데스크톱-앱--웹-변환)
3. [Node.js 앱 추가](#3-nodejs-앱-추가)
4. [Streamlit 앱 추가](#4-streamlit-앱-추가)
5. [FastAPI 마이크로서비스 추가](#5-fastapi-마이크로서비스-추가)
6. [Placeholder → Ready 전환](#6-placeholder--ready-전환)

---

## 공통 절차

모든 앱 추가는 다음 2단계로 이루어집니다:

### Step 1: 앱 파일 배치

```
apps/
└── my-new-app/        ← 새 폴더 생성
    ├── index.html     ← 진입점
    ├── css/
    ├── js/
    └── ...
```

### Step 2: apps.json에 등록

`backend/config/apps.json`의 `apps` 배열에 새 항목을 추가합니다:

```json
{
    "id": "my-new-app",
    "title": "내 새 앱",
    "description": "앱 설명을 입력합니다",
    "author": "ji0816.choi",
    "icon": "🆕",
    "category": "도구",
    "status": "ready",
    "type": "web",
    "path": "/apps/my-new-app/",
    "open_mode": "iframe",
    "size": "medium",
    "color_accent": "#6366f1",
    "preview_image": null,
    "order": 10
}
```

### 설정 필드 설명

| 필드 | 타입 | 설명 |
|------|------|------|
| `id` | string | 고유 식별자 (폴더명과 동일 권장) |
| `title` | string | 카드에 표시되는 제목 |
| `description` | string | 카드에 표시되는 설명 |
| `author` | string/null | 개발자 아이디 (영문·숫자·`.` 조합, 최대 20자 이내, 카드 우측 상단 표시) |
| `icon` | string | 이모지 아이콘 |
| `category` | string | 카테고리 (필터에 사용) |
| `status` | string | `"ready"` = 사용 가능 / `"placeholder"` = 개발 중 |
| `type` | string | `"web"` (현재 웹만 지원) |
| `path` | string | 앱 URL 경로. 정적 앱: `/apps/앱ID/`, 외부 앱: `http://localhost:포트` |
| `open_mode` | string | `"iframe"` = 런처 내 모달 / `"newtab"` = 새 탭 |
| `size` | string | 호환용 필드 (현재 모든 카드는 가로 3칸 균일 크기로 표시, 기본값 `"medium"`) |
| `color_accent` | string | 카드 글로우 색상 (HEX) |
| `preview_image` | string/null | 카드 미리보기 이미지 경로 |
| `order` | number | 정렬 순서 (작을수록 먼저) |

---

## 1. 순수 웹 앱 (HTML/CSS/JS) 추가

가장 간단한 방식입니다.

### 절차

1. `apps/` 디렉토리에 단일 `.html` 파일 또는 새 폴더(`index.html` 포함) 배치
2. CSS, JS, 이미지 등은 상대 경로(`./`)로 하위에 구성
3. `apps.json`에 등록
4. 브라우저 새로고침 (`apps/` 통합 마운트 및 `apps.json` 핫 리로드로 서버 재시작 불필요)

> HTML 페이지 추가에 대한 상세한 예제와 템플릿은 [HTML 페이지 추가 가이드](HTML_PAGE_GUIDE.md)를 참고하세요.

### 예시 구조

```
apps/
└── my-calculator/
    ├── index.html
    ├── css/
    │   └── style.css
    └── js/
        └── calc.js
```

### apps.json 등록

```json
{
    "id": "my-calculator",
    "title": "계산기",
    "description": "간단한 공학용 계산기",
    "icon": "🧮",
    "category": "도구",
    "status": "ready",
    "path": "/apps/my-calculator/",
    "open_mode": "iframe",
    "size": "medium",
    "color_accent": "#10b981",
    "order": 10
}
```

---

## 2. Tkinter/PyQt 데스크톱 앱 → 웹 변환

데스크톱 GUI 앱을 HTML5 + JavaScript로 변환하여 브라우저에서 실행합니다.

### 변환 절차

#### Step 1: UI 요소 매핑

| Tkinter 위젯 | HTML5 대응 | 비고 |
|---|---|---|
| `tk.Label` | `<span>`, `<div>` | CSS로 스타일링 |
| `tk.Button` | `<button>` | `addEventListener('click')` |
| `ttk.Scale` | `<input type="range">` | `addEventListener('input')` |
| `ttk.Spinbox` | `<input type="number">` | `step`, `min`, `max` 속성 |
| `ttk.Combobox` | `<select>` | `addEventListener('change')` |
| `ttk.Entry` | `<input type="text">` | |
| `tk.Canvas` | `<canvas>` | Canvas API 사용 |
| `ttk.Checkbox` | `<input type="checkbox">` | |
| `ttk.Radiobutton` | `<input type="radio">` | |
| `tk.Text` | `<textarea>` | |
| `ttk.Notebook` | CSS 탭 또는 JS 탭 | |
| `ttk.LabelFrame` | `<fieldset>` 또는 `<div>` 섹션 | |
| `tk.Toplevel` | 모달 `<div>` | |
| `tk.Menu` | 커스텀 메뉴 `<div>` | |

#### Step 2: 상태 관리 변환

```python
# Tkinter: tk.Variable 기반
self.my_var = tk.DoubleVar(value=1.0)
self.my_var.set(2.0)
val = self.my_var.get()
```

```javascript
// JavaScript: 상태 객체 기반
this.vars = { my_var: 1.0 };
this.vars.my_var = 2.0;
const val = this.vars.my_var;
```

#### Step 3: 이벤트 바인딩 변환

```python
# Tkinter
self.scale.bind("<ButtonRelease>", self.on_change)
self.combo.bind("<<ComboboxSelected>>", self.on_select)
```

```javascript
// JavaScript
slider.addEventListener('input', () => this.onChange());
select.addEventListener('change', () => this.onSelect());
```

#### Step 4: Canvas 시각화 변환

```python
# Tkinter Canvas
self.canvas.create_rectangle(x1, y1, x2, y2, fill="blue", outline="black", width=2)
self.canvas.create_text(x, y, text="Hello", fill="white", font=("Helvetica", 12, "bold"))
self.canvas.create_line(x1, y1, x2, y2, fill="red", width=1, dash=(4, 2))
self.canvas.create_oval(x1, y1, x2, y2, fill="green")
self.canvas.create_polygon(points, fill="gray", outline="black")
```

```javascript
// HTML5 Canvas
// 사각형
ctx.fillStyle = 'blue';
ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
ctx.strokeStyle = 'black';
ctx.lineWidth = 2;
ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);

// 텍스트
ctx.fillStyle = 'white';
ctx.font = 'bold 12px Helvetica';
ctx.textAlign = 'center';
ctx.textBaseline = 'middle';
ctx.fillText('Hello', x, y);

// 점선
ctx.setLineDash([4, 2]);
ctx.strokeStyle = 'red';
ctx.lineWidth = 1;
ctx.beginPath();
ctx.moveTo(x1, y1);
ctx.lineTo(x2, y2);
ctx.stroke();
ctx.setLineDash([]);

// 원 (타원)
ctx.beginPath();
ctx.ellipse((x1+x2)/2, (y1+y2)/2, (x2-x1)/2, (y2-y1)/2, 0, 0, Math.PI*2);
ctx.fillStyle = 'green';
ctx.fill();

// 다각형
ctx.beginPath();
ctx.moveTo(points[0], points[1]);
for (let i = 2; i < points.length; i += 2) {
    ctx.lineTo(points[i], points[i+1]);
}
ctx.closePath();
ctx.fillStyle = 'gray';
ctx.fill();
ctx.strokeStyle = 'black';
ctx.stroke();
```

#### Step 5: 레이아웃 변환

```python
# Tkinter pack/grid
left_panel.pack(side="left", fill="y")
right_panel.pack(side="right", fill="both", expand=True)
widget.grid(row=0, column=0, sticky="ew", padx=5)
```

```css
/* CSS Flexbox/Grid */
.layout { display: flex; }
.left-panel { width: 400px; }
.right-panel { flex: 1; }
.grid-layout { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
```

### 실전 예제: Socket Simulator

기존 `SocketSimulationTotalApp` (Tkinter) → 웹 변환 구조:

```
apps/socket-simulator/
├── index.html              ← 레이아웃 (좌측 패널 + 우측 2D/3D 뷰포트)
├── css/
│   └── simulator.css       ← 다크 글래스모피즘 스타일
├── js/
│   ├── simulator.js        ← 메인 로직 (SocketSimulator 클래스)
│   ├── canvas-renderer.js  ← 2D 단면도 시각화 (기본 뷰)
│   ├── three-renderer.js   ← Three.js 3D 인터랙티브 시각화
│   └── recipes.js          ← 레시피 데이터 (상수)
└── vendor/three/           ← 오프라인 로컬 Three.js (MIT LICENSE 포함)
```

변환 핵심:
- `tk.DoubleVar` → JS 객체 `{ s_max: 0.55, s_hard: 0.40, ... }`
- `ttk.Scale` → `<input type="range">` + `input` 이벤트
- `ttk.Spinbox` → `<input type="number">` + `change` 이벤트
- `tk.Canvas` → HTML5 `<canvas>` + CanvasRenderer 클래스
- `pack_forget()/pack()` → `element.style.display = 'none'/'block'`

---

## 3. Node.js 앱 추가

Node.js 앱은 두 가지 방식으로 통합 가능합니다.

### 방법 A: 빌드 결과물 배치 (권장)

1. Node.js 앱을 빌드하여 정적 파일 생성
2. 빌드 결과물(dist/)을 `apps/` 폴더에 배치
3. iframe으로 로드

```bash
# 앱 빌드
cd my-node-app
npm run build

# 빌드 결과물 복사
cp -r dist/ ../frame-launcher/apps/my-node-app/
```

```json
{
    "id": "my-node-app",
    "path": "/apps/my-node-app/",
    "open_mode": "iframe"
}
```

### 방법 B: 별도 포트에서 실행

1. Node.js 앱을 별도 포트에서 실행
2. `path`에 URL 지정
3. `open_mode: "newtab"` 권장 (CORS 이슈 방지)

```bash
# 앱 실행
cd my-node-app
npm start  # → http://localhost:3000
```

```json
{
    "id": "my-node-app",
    "path": "http://localhost:3000",
    "open_mode": "newtab"
}
```

---

## 4. Streamlit 앱 추가

1. Streamlit 앱을 별도 포트에서 실행
2. `path`에 URL 지정

```bash
streamlit run my_app.py --server.port 8501
```

```json
{
    "id": "my-streamlit-app",
    "title": "데이터 분석",
    "path": "http://localhost:8501",
    "open_mode": "iframe",
    "size": "medium"
}
```

> **참고**: Streamlit은 iframe 내에서 정상 동작하지만, 일부 기능이 제한될 수 있습니다. 문제가 있으면 `"newtab"` 모드를 사용하세요.

---

## 5. FastAPI 마이크로서비스 추가

별도의 FastAPI 앱을 다른 포트에서 실행하고, 프론트엔드 HTML을 `apps/` 폴더에 배치하는 방식입니다.

> **참고 (내장 API 확장 방식)**: 별도 포트를 띄우지 않고 Frame Launcher 자체 백엔드에 라우터를 직접 추가할 수도 있습니다. 실제 구현 예시는 `backend/routers/resources.py`와 `backend/services/resource_manager.py`(자원 관리 현황판 API)를 참고하세요.

### 구조

```
apps/
└── my-api-service/
    ├── index.html          ← 프론트엔드 (API 호출 UI)
    ├── css/
    │   └── style.css
    └── js/
        └── app.js          ← fetch()로 별도 FastAPI 호출
```

### 별도 FastAPI 서버 (예: 포트 8001)

```python
# my_service/main.py
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=["*"], ...)

@app.get("/api/data")
async def get_data():
    return {"result": "Hello from microservice"}
```

### 프론트엔드에서 API 호출

```javascript
// apps/my-api-service/js/app.js
const API_URL = 'http://localhost:8001';

async function fetchData() {
    const res = await fetch(`${API_URL}/api/data`);
    const data = await res.json();
    // ...
}
```

### apps.json 등록

```json
{
    "id": "my-api-service",
    "path": "/apps/my-api-service/",
    "open_mode": "iframe"
}
```

---

## 6. Placeholder → Ready 전환

개발 중인 앱이 완성되면 다음 절차로 전환합니다:

### 절차

1. `apps/앱ID/` 폴더에 실제 앱 파일 배치
2. `apps.json`에서 해당 앱의 설정 변경:

```diff
 {
     "id": "sample-editor",
-    "status": "placeholder",
+    "status": "ready",
-    "path": null,
+    "path": "/apps/sample-editor/",
     ...
 }
```

3. 브라우저 새로고침으로 즉시 확인

> `apps.json`은 파일 변경 감지(핫 리로드)를 지원하며, `apps/` 디렉토리 전체가 `/apps` 경로에 통합 마운트되어 있어 새 HTML 파일이나 앱 폴더 추가 시 서버 재시작 없이 즉시 반영됩니다.
