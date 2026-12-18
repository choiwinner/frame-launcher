# HTML 페이지 추가 가이드

**Frame Launcher**에 새로운 HTML 페이지를 추가하는 가장 쉬운 방법을 안내합니다.  
이 프로젝트는 `apps/` 폴더 전체를 `/apps` 경로로 실시간 서빙하고, `backend/config/apps.json` 변경 사항을 자동으로 감지하므로 **HTML 파일 추가 후 서버를 재시작하지 않아도 브라우저 새로고침만으로 즉시 반영**됩니다.

---

## 한눈에 보는 3단계 절차

1. **HTML 파일 배치**: `apps/` 폴더 안에 HTML 파일(또는 폴더)을 넣습니다.
2. **카드 등록**: `backend/config/apps.json`의 `apps` 배열에 카드 정보를 추가합니다.
3. **확인**: 브라우저에서 `http://localhost:8000`을 새로고침(`F5`)합니다.

---

## 방법 A: 단일 HTML 파일 추가하기 (가장 빠름)

CSS와 JavaScript가 한 파일 안에 들어있는 단일 `.html` 페이지라면 폴더를 만들지 않고 `apps/` 바로 아래에 파일만 넣어도 됩니다.

### 1단계: HTML 파일 생성

`apps/hello-page.html` 파일을 만듭니다.

```text
frame-launcher/
└── apps/
    └── hello-page.html   ← 여기에 단일 HTML 파일 배치
```

### 2단계: `backend/config/apps.json`에 등록

`backend/config/apps.json` 파일을 열고 `apps` 배열에 아래 항목을 추가합니다. (이전 항목 끝에 쉼표 `,`를 빠뜨리지 마세요!)

```json
{
    "id": "hello-page",
    "title": "내 첫 HTML 페이지",
    "description": "단일 HTML 파일로 빠르게 추가한 페이지입니다.",
    "author": "ji0816.choi",
    "icon": "🌐",
    "category": "도구",
    "status": "ready",
    "type": "web",
    "path": "/apps/hello-page.html",
    "open_mode": "iframe",
    "size": "medium",
    "color_accent": "#38bdf8",
    "preview_image": null,
    "order": 9
}
```

> **핵심 포인트**: 단일 파일일 때는 `"path"`에 파일명까지 포함해 `"/apps/파일명.html"`로 입력합니다.

---

## 방법 B: 폴더형 HTML 페이지 추가하기 (CSS · JS · 이미지 포함)

외부 CSS, JS 파일이나 이미지를 함께 사용하는 페이지라면 `apps/` 안에 전용 폴더를 만들고 메인 파일을 `index.html`로 저장하는 것을 권장합니다.

### 1단계: 폴더 및 파일 구성

```text
frame-launcher/
└── apps/
    └── my-report/           ← 영문/숫자/하이픈(-) 사용 권장
        ├── index.html       ← 메인 진입점 (필수)
        ├── style.css        ← 스타일시트 (선택)
        ├── script.js        ← 자바스크립트 (선택)
        └── preview.png      ← 카드 썸네일 이미지 (선택)
```

### 2단계: `backend/config/apps.json`에 등록

```json
{
    "id": "my-report",
    "title": "월간 리포트",
    "description": "차트와 요약 지표를 확인할 수 있는 HTML 리포트 페이지입니다.",
    "author": "ji0816.choi",
    "icon": "📄",
    "category": "분석",
    "status": "ready",
    "type": "web",
    "path": "/apps/my-report/",
    "open_mode": "iframe",
    "size": "medium",
    "color_accent": "#6366f1",
    "preview_image": "/apps/my-report/preview.png",
    "order": 10
}
```

> **핵심 포인트**: 폴더형일 때는 `"path"`를 `"/apps/폴더명/"` 형태로 작성하면 해당 폴더 안의 `index.html`이 자동으로 열립니다.

> **`order` 번호**: 지금은 1~8번을 쓰고 있습니다(실행 가능 앱 1~4, 템플릿 슬롯 5~8). 새 카드는 `apps.json`의 마지막 번호 다음부터 붙이세요.

---

## 방법 C: 다른 곳에서 빌드한 페이지 넣기 (예: `ads-study-lab`)

원본 소스와 빌드 스크립트를 별도 저장소에서 관리하고, 런처에는 **빌드 결과물 폴더만** 넣는 방식입니다. (`apps/ads-study-lab/`이 이 방식입니다. 원본에서 `node build.js` → `dist-launcher/ads-study-lab/` 생성)

1. 처음 한 번: 결과물 폴더를 `apps/<앱 id>/`로 복사하고, `apps.json`에 카드 항목을 추가합니다.
2. 업데이트할 때: `apps/<앱 id>/` 폴더를 **지운 뒤** 새 결과물로 통째로 다시 복사합니다. (이전 빌드 파일이 남지 않게) `apps.json`은 설명을 바꿀 때만 고칩니다.
3. [폐쇄망 점검 명령어](OFFLINE_DEPLOYMENT_GUIDE.md#5-외부-cdn-잔여-여부-자동-점검-방법)로 외부 URL 0건을 확인합니다.

> 빌드 결과물의 CSS · JS · 이미지 경로는 반드시 `./style.css`, `./img/...`처럼 상대 경로로 나오게 만드세요. 캐시 무효화용 쿼리(`./app.js?v=...`)는 붙어 있어도 괜찮습니다.

---

## 복사해서 바로 쓰는 HTML 스타터 템플릿

Frame Launcher의 **다크 / 라이트 모드 전역 전환**과 자동 연동되는 기본 HTML 템플릿입니다.  
아래 코드를 `apps/my-page.html`로 저장한 뒤 내용만 수정해서 바로 사용할 수 있습니다.

```html
<!DOCTYPE html>
<html lang="ko">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>새 HTML 페이지</title>
    <style>
        :root {
            color-scheme: dark;
            --bg: #0f172a;
            --card: rgba(30, 41, 59, 0.78);
            --border: rgba(148, 163, 184, 0.18);
            --text: #f1f5f9;
            --muted: #94a3b8;
            --accent: #6366f1;
        }
        :root[data-theme="light"] {
            color-scheme: light;
            --bg: #f4f7fb;
            --card: #ffffff;
            --border: rgba(15, 23, 42, 0.14);
            --text: #0f172a;
            --muted: #475569;
            --accent: #4f46e5;
        }
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
            font-family: 'Segoe UI', 'Malgun Gothic', 'Apple SD Gothic Neo', system-ui, -apple-system, sans-serif;
            background: var(--bg);
            color: var(--text);
            min-height: 100vh;
            padding: 36px 24px;
            line-height: 1.6;
        }
        .container { max-width: 960px; margin: 0 auto; }
        .card {
            background: var(--card);
            border: 1px solid var(--border);
            border-radius: 16px;
            padding: 28px;
        }
        .card-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 12px; }
        h1 { font-size: 1.7rem; }
        p { color: var(--muted); margin-bottom: 20px; }
        .btn {
            padding: 9px 16px;
            border: none;
            border-radius: 10px;
            background: var(--accent);
            color: #ffffff;
            font-weight: 600;
            cursor: pointer;
        }
        .btn-ghost {
            padding: 7px 12px;
            border: 1px solid var(--border);
            border-radius: 9px;
            background: transparent;
            color: var(--text);
            font-weight: 600;
            cursor: pointer;
        }
    </style>
    <script>
        try {
            if (localStorage.getItem('frame_launcher_theme') === 'light') {
                document.documentElement.dataset.theme = 'light';
            }
        } catch (_e) {}
    </script>
</head>
<body>
    <div class="container">
        <div class="card">
            <div class="card-head">
                <h1>새 HTML 페이지</h1>
                <button type="button" class="btn-ghost" id="theme-btn">☀️ 라이트</button>
            </div>
            <p>이 영역에 원하는 콘텐츠, 표, 차트, 인터랙티브 UI를 자유롭게 작성하세요.</p>
            <button type="button" class="btn" id="hello-btn">동작 테스트</button>
        </div>
    </div>

    <script>
        const THEME_KEY = 'frame_launcher_theme';
        const themeBtn = document.getElementById('theme-btn');

        function applyTheme(theme, persist) {
            const resolved = theme === 'light' ? 'light' : 'dark';
            document.documentElement.dataset.theme = resolved;
            themeBtn.textContent = resolved === 'light' ? '🌙 다크' : '☀️ 라이트';
            if (persist) {
                try { localStorage.setItem(THEME_KEY, resolved); } catch (_e) {}
                try { window.parent?.postMessage({ type: 'frame-launcher-theme', theme: resolved }, '*'); } catch (_e) {}
            }
        }

        applyTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark', false);
        themeBtn.addEventListener('click', () => {
            applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light', true);
        });
        window.addEventListener('storage', (e) => {
            if (e.key === THEME_KEY && (e.newValue === 'light' || e.newValue === 'dark')) {
                applyTheme(e.newValue, false);
            }
        });
        window.addEventListener('message', (e) => {
            if (e.data && e.data.type === 'frame-launcher-theme') {
                applyTheme(e.data.theme, false);
            }
        });

        document.getElementById('hello-btn').addEventListener('click', () => {
            alert('HTML 페이지가 정상적으로 동작합니다!');
        });
    </script>
</body>
</html>
```

---

## `apps.json` 설정 항목 안내

모든 액자 카드는 **가로 3칸 균일 크기**로 자동 정렬되며, 한 페이지에 기본 9개(`3 × 3`)씩 표시됩니다.

| 필드 | 필수 여부 | 기본값 | 설명 |
|---|---|---|---|
| `id` | 필수 | - | 앱의 고유 식별자 (영문 소문자, 숫자, 하이픈 `-` 권장) |
| `title` | 필수 | - | 카드 제목 (1줄 표시, 길면 말줄임 처리) |
| `description` | 필수 | - | 카드 설명 (최대 2줄 표시) |
| `author` | 선택 | `null` | **개발자 아이디** — 영문·숫자·마침표(`.`) 조합, **최대 20자 이내** (예: `"ji0816.choi"`). 카드 우측 상단(상태 배지 위)에 표시되며, 검색창에서 개발자 ID로 검색 가능 |
| `path` | 필수(실행 시) | `null` | 단일 파일: `"/apps/파일명.html"` / 폴더형: `"/apps/폴더명/"` / 외부 URL: `"https://..."` |
| `status` | 권장 | `"placeholder"` | 실제 실행하려면 반드시 `"ready"`로 설정 (`"placeholder"`는 준비 중 상태) |
| `icon` | 선택 | `"📦"` | 카드 상단과 프리뷰에 표시되는 이모지 |
| `category` | 선택 | `"기타"` | 상단 카테고리 필터에 자동 추가되는 분류명 |
| `open_mode` | 선택 | `"iframe"` | `"iframe"`(런처 내 모달로 열기) 또는 `"newtab"`(브라우저 새 탭으로 열기) |
| `color_accent` | 선택 | `"#6366f1"` | 카드 테두리·글로우에 적용되는 HEX 포인트 색상 |
| `preview_image` | 선택 | `null` | 카드 액자 영역에 표시할 썸네일 이미지 경로 (`null`이면 기본 미니 윈도우 프리뷰 표시) |
| `order` | 선택 | `0` | 정렬 순서 (숫자가 작을수록 앞쪽에 배치) |

### 추천 포인트 색상 (`color_accent`)

| 느낌 | HEX 코드 |
|---|---|
| 인디고 (기본) | `#6366f1` |
| 스카이 블루 | `#38bdf8` |
| 에메랄드 그린 | `#10b981` |
| 앰버 오렌지 | `#f59e0b` |
| 로즈 핑크 | `#ec4899` |
| 바이올렛 퍼플 | `#8b5cf6` |

---

## 카드 미리보기 이미지(`preview_image`) 추가하기

카드 중앙의 액자 영역(높이 `84px`)에 원하는 스크린샷이나 이미지를 표시할 수 있습니다.

1. 이미지를 해당 앱 폴더에 저장합니다. (예: `apps/my-report/preview.png`)
   - 권장 비율: **와이드 가로형 (`16:6` ~ `16:8`, 예: `800×320` 또는 `1200×480`)** — 세로가 지나치게 긴 이미지는 `object-fit: cover`로 상하가 잘릴 수 있습니다.
2. `backend/config/apps.json`에 경로를 지정합니다.

```json
"preview_image": "/apps/my-report/preview.png"
```

이미지를 지정하지 않고 `null`로 두면, 앱 아이콘과 경로가 담긴 **기본 미니 윈도우 프리뷰**가 자동으로 표시됩니다.

---

## HTML 작성 시 주의사항 & 팁

### 1. CSS · JS · 이미지 경로는 반드시 **상대 경로**로 작성하세요

폴더형 HTML 페이지(`/apps/my-report/`) 안에서 `/style.css`처럼 맨 앞에 `/`를 붙이면 `apps/my-report/`가 아니라 런처 루트(`frontend/`)에서 파일을 찾게 되어 404 오류가 발생합니다.

```html
<!-- 올바른 예 (상대 경로) -->
<link rel="stylesheet" href="./style.css">
<script src="./script.js"></script>
<img src="./banner.png" alt="배너">

<!-- 잘못된 예 (절대 경로 - 런처 루트에서 찾음) -->
<link rel="stylesheet" href="/style.css">
```

### 2. `iframe` 모드 vs `newtab` 모드 선택 기준

- **`"open_mode": "iframe"` (기본 권장)**: 런처 안에서 전체 화면 모달로 자연스럽게 열립니다. 내부에서 만든 HTML 페이지 대부분에 적합합니다.
- **`"open_mode": "newtab"`**: 외부 웹사이트 링크(`X-Frame-Options`로 iframe이 차단되는 사이트)나, 브라우저 전체 창을 독립적으로 써야 하는 페이지에 적합합니다.

### 3. 폐쇄망(오프라인) 및 파일 첨부 차단 환경 주의사항

사내 방화벽 등 외부 인터넷이 차단된 환경에서는 Google Fonts, `cdn.jsdelivr.net`, `unpkg.com` 등 외부 CDN을 참조하면 페이지 로딩이 지연되거나 라이브러리가 동작하지 않습니다.

- **폰트**: 별도 외부 웹폰트 링크 없이 OS 기본 시스템 폰트(`Segoe UI`, `Malgun Gothic`, `sans-serif`)를 사용하세요.
- **외부 JS/CSS 라이브러리**(예: Three.js, Chart.js 등): 앱 폴더 내부에 `vendor/` 폴더를 만들어 `.js`/`.css` 파일과 `LICENSE`를 직접 저장하고 상대 경로(`./vendor/...`)로 불러오세요. (실제 예시: `apps/socket-simulator/vendor/three/`)
- **브라우저 파일 첨부가 차단된 사내 PC 대응**: 데이터 입력이 필요한 앱이라면 `<input type="file">` 외에 **메모장 텍스트 복사·붙여넣기**(`apps/pdn-pi-ladder-modeler/` 참고) 또는 **서버 로컬 폴더 스캔**(`apps/resource-manager/images/` 참고) 방식을 함께 제공하면 편리합니다.
- **참고용 외부 사이트 링크**: `<a href="https://...">` 링크도 폐쇄망 점검에 잡히고 사내망에서는 열리지 않습니다. `https://`를 뺀 주소를 글로 남기거나, 누르면 주소가 복사되게 만드세요. (`apps/ads-study-lab/`의 참고 자료 화면 참고, 자세한 내용은 [폐쇄망 가이드 규칙 4](OFFLINE_DEPLOYMENT_GUIDE.md#규칙-4-참고용-외부-사이트-링크도-https로-걸지-않기))
- 폐쇄망 환경 전체 설치·반입 및 오프라인 라이브러리 추가 절차는 [폐쇄망 배포 및 추가 가이드](OFFLINE_DEPLOYMENT_GUIDE.md)를 참고하세요.

### 4. 다크 / 라이트 모드 연동 규약 (`frame_launcher_theme`)

Frame Launcher와 모든 내장 앱은 동일한 오리진(`http://localhost:8000`)에서 동작하며, 다음 규칙으로 다크/라이트 테마를 실시간 동기화합니다.

- **저장 키**: `localStorage.getItem('frame_launcher_theme')` (`'dark'` 또는 `'light'`, 기본 `'dark'`)
- **HTML 속성**: `document.documentElement.dataset.theme = 'light' | 'dark'`
- **실시간 메시지**: 런처 ↔ iframe 간 `postMessage({ type: 'frame-launcher-theme', theme }, '*')` 및 `window.addEventListener('storage', ...)`
- **라이트 모드 가독성 체크포인트**:
  - 밝은 글자색(`#ffffff`, `#f8fafc`, `#cbd5e1`, `#86efac`, `#fcd34d`, `#fca5a5`)을 인라인 스타일이나 CSS에 고정하지 말고 CSS 변수(`var(--text)`, `var(--muted)`) 또는 `:root[data-theme="light"]` 오버라이드를 사용하세요.
  - Canvas / SVG 차트 내부 텍스트와 선 색상도 `document.documentElement.dataset.theme === 'light'` 여부에 따라 어두운 톤으로 분기해야 라이트 모드에서 글자가 사라지지 않습니다.

### 5. 한 페이지 카드 개수 변경하기

`backend/config/apps.json` 하단의 `pages_config.cards_per_page` 값을 바꾸면 페이지당 카드 개수를 조절할 수 있습니다. 가로 3칸 구성이므로 **3의 배수(`6`, `9`, `12` 등)**를 권장합니다.

```json
"pages_config": {
    "cards_per_page": 9,
    "grid_columns": 3
}
```

---

## 체크리스트 & 문제 해결 (FAQ)

### Q1. `apps.json`을 수정했는데 새 카드가 안 보여요
- `apps.json`에 **JSON 문법 오류**가 있는지 확인하세요.
  - 이전 항목 뒤에 쉼표 `,`를 빠뜨렸거나, 마지막 항목 뒤에 불필요한 쉼표 `,`가 붙어 있을 수 있습니다.
  - JSON에서는 큰따옴표(`"`)만 사용해야 합니다. (작은따옴표 `'` 불가)
- `author`(개발자 아이디) 필드에 공백, 한글, 특수문자(`@`, `_`, `-` 등)가 들어가거나 **20자를 초과**하지 않았는지 확인하세요. (`영문, 숫자, .`만 허용, 예: `"ji0816.choi"`)
- 브라우저를 새로고침(`Ctrl + Shift + R`)해 캐시를 비워보세요.

### Q2. 카드를 클릭했는데 "준비 중" 알림만 떠요
- `apps.json`에서 해당 항목의 `"status"`가 `"placeholder"`로 되어 있는지 확인하세요. `"ready"`로 변경해야 실행됩니다.

### Q3. 모달은 열리는데 `404 Not Found`가 표시돼요
- `apps.json`의 `"path"`와 실제 `apps/` 내부 파일/폴더 이름이 정확히 일치하는지 확인하세요.
  - 단일 파일: `apps/test.html` → `"path": "/apps/test.html"`
  - 폴더형: `apps/test/index.html` → `"path": "/apps/test/"` (폴더 안에 `index.html` 파일이 있어야 합니다.)

### Q4. HTML은 열리는데 스타일(CSS)이나 이미지가 깨져요
- HTML 파일 내부의 `href`, `src`가 `/css/...`가 아닌 `./css/...` 상대 경로로 작성되어 있는지 확인하세요.
