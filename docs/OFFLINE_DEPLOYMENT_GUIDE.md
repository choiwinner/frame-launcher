# 폐쇄망(오프라인) 배포 및 HTML 앱 추가 가이드

**Frame Launcher**는 외부 인터넷 및 외부 CDN(Google Fonts, jsDelivr, unpkg 등)에 의존하지 않도록 설계되어 **사내 방화벽이 있는 완전 폐쇄망 환경**에서도 문제없이 설치·운영할 수 있습니다.

이 문서에서는 다음 3가지를 단계별로 안내합니다.
1. 외부망에서 폐쇄망으로 반입할 파일 준비하기
2. 폐쇄망 PC/서버에 오프라인 설치 및 실행하기
3. 폐쇄망 환경에서 새 HTML 페이지와 외부 라이브러리(Three.js, Chart.js 등) 추가하기

---

## 목차

1. [사전 준비 — 외부망 PC에서 반입 패키지 만들기](#1-사전-준비--외부망-pc에서-반입-패키지-만들기)
2. [폐쇄망 PC/서버에 오프라인 설치 및 실행](#2-폐쇄망-pc서버에-오프라인-설치-및-실행)
3. [사내 팀원 공유 (로컬 네트워크 접속 설정)](#3-사내-팀원-공유-로컬-네트워크-접속-설정)
4. [폐쇄망에서 새 HTML 페이지 및 라이브러리 추가하기](#4-폐쇄망에서-새-html-페이지-및-라이브러리-추가하기)
5. [외부 CDN 잔여 여부 자동 점검 방법](#5-외부-cdn-잔여-여부-자동-점검-방법)
6. [오픈소스 라이선스 현황 (상업적 이용 참고)](#6-오픈소스-라이선스-현황-상업적-이용-참고)
7. [폐쇄망 트러블슈팅 (FAQ)](#7-폐쇄망-트러블슈팅-faq)

---

## 1. 사전 준비 — 외부망 PC에서 반입 패키지 만들기

외부 인터넷이 되는 PC에서 프로젝트 폴더와 Python 패키지 파일(`.whl`)을 함께 묶어 반입 자료를 준비합니다.

### 1-1. 폐쇄망 PC의 Python 버전 확인

먼저 폐쇄망 PC에서 사용할 Python 버전과 OS 아키텍처를 확인하세요. (예: Windows 64비트, Python 3.12)

```powershell
python --version
```

### 1-2. Python 패키지 오프라인 휠(`.whl`) 다운로드

외부망 PC에서 프로젝트 루트(`frame-launcher/`)로 이동한 뒤 `wheelhouse` 폴더에 필요한 패키지를 모두 내려받습니다.

#### 방법 A: 외부망 PC와 폐쇄망 PC의 Python 버전·OS가 같을 때

```powershell
pip download -r backend/requirements.txt -d backend/wheelhouse
```

#### 방법 B: 폐쇄망 PC의 Python 버전을 지정해 받을 때 (예: Windows 64비트 + Python 3.12)

```powershell
pip download -r backend/requirements.txt -d backend/wheelhouse --python-version 3.12 --only-binary=:all: --platform win_amd64
```

> **참고**: `backend/requirements.txt`는 `fastapi`, `uvicorn[standard]`, `pydantic` 3개만 사용하므로 전체 휠 용량이 작고 가볍습니다.

### 1-3. 반입할 폴더 구성 확인

아래 폴더 전체를 압축(ZIP 등)하여 사내 반입 절차에 따라 폐쇄망 PC로 옮깁니다. (기존 `.venv` 폴더는 옮기지 말고 제외하세요.)

```text
frame-launcher/
├── start_frame_launcher.bat ← Windows 원클릭 실행 배치 파일
├── backend/
│   ├── main.py
│   ├── requirements.txt
│   ├── wheelhouse/          ← 방금 다운로드한 .whl 파일 모음
│   ├── config/apps.json
│   ├── data/                ← (선택) 기존 자원 관리 데이터 유지 시 포함
│   ├── models/
│   ├── routers/
│   └── services/
├── frontend/                ← 외부 CDN 0건 (순수 HTML/CSS/JS)
├── apps/
│   ├── socket-simulator/
│   │   └── vendor/three/    ← Three.js 로컬 내장 완료 (MIT LICENSE 포함)
│   ├── pdn-pi-ladder-modeler/  ← 외부 의존성 0건 (사내 전용, 다포트 검증 예제 examples/ 포함)
│   ├── resource-manager/
│   │   ├── images/          ← 부품 이미지 로컬 폴더
│   │   └── vendor/three/    ← Three.js 로컬 내장 완료 (MIT LICENSE 포함)
│   ├── ads-study-lab/       ← 외부 의존성 0건 (웹폰트 없음, 외부 링크는 주소 복사로 대체)
│   └── ...
└── docs/
```

> 폐쇄망 PC에 Python이나 `uv`가 아직 설치되어 있지 않다면, Python 공식 설치 파일(`.exe`)과 `uv` 실행 파일(`uv.exe`)도 함께 반입해 두면 편리합니다.

---

## 2. 폐쇄망 PC/서버에 오프라인 설치 및 실행

반입한 `frame-launcher` 폴더를 폐쇄망 PC의 원하는 경로(예: `C:\python\frame-launcher`)에 압축 해제합니다.

### 2-1. 가상환경 생성 및 오프라인 패키지 설치

#### `uv` 사용 시 (권장)

```powershell
cd C:\python\frame-launcher\backend
uv venv .venv
.venv\Scripts\Activate.ps1
uv pip install --no-index --find-links wheelhouse -r requirements.txt
```

#### 기본 `python` / `pip` 사용 시

```powershell
cd C:\python\frame-launcher\backend
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install --no-index --find-links wheelhouse -r requirements.txt
```

> `--no-index` 옵션은 외부 PyPI 서버에 접속을 시도하지 않고, 오직 `wheelhouse` 폴더 안에서만 패키지를 설치하도록 강제합니다.

### 2-2. 서버 실행

프로젝트 루트의 **`start_frame_launcher.bat`**을 더블클릭하면 가상환경 자동 감지 후 서버 실행과 브라우저(`http://localhost:8000`) 접속이 한 번에 진행됩니다.

터미널에서 직접 실행할 경우:

```powershell
cd C:\python\frame-launcher\backend
.venv\Scripts\Activate.ps1
python main.py
```

브라우저에서 아래 주소로 접속해 런처와 앱이 정상 동작하는지 확인합니다.

- **로컬 접속**: `http://localhost:8000`
- **API 문서**: `http://localhost:8000/docs`

---

## 3. 사내 팀원 공유 (로컬 네트워크 접속 설정)

`backend/main.py`는 기본적으로 `host="0.0.0.0"`, `port=8000`으로 바인딩되어 있어 같은 사내망에 연결된 다른 PC에서도 접속할 수 있습니다.

1. 서버 PC의 사내 IP 주소를 확인합니다.
   ```powershell
   ipconfig
   ```
2. Windows Defender 방화벽에서 **TCP 8000 포트(인바운드)**를 허용합니다. (관리자 권한 PowerShell)
   ```powershell
   New-NetFirewallRule -DisplayName "Frame Launcher 8000" -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow
   ```
3. 같은 사내망 PC의 브라우저에서 아래 주소로 접속합니다.
   ```text
   http://<서버PC_IP>:8000
   ```

> **운영 팁**: 여러 사람이 함께 쓰는 공용 PC에 상시 띄워둘 때는 `backend/main.py`의 `reload=True`를 `reload=False`로 바꾸면 CPU/메모리 사용량이 더 줄어듭니다. (`apps/` 파일과 `apps.json`은 `reload=False` 상태에서도 서버 재시작 없이 즉시 반영됩니다.)

---

## 4. 폐쇄망에서 새 HTML 페이지 및 라이브러리 추가하기

기본적인 HTML 페이지 추가 절차는 [HTML 페이지 추가 가이드](HTML_PAGE_GUIDE.md)와 동일합니다. (`apps/` 배치 → `backend/config/apps.json` 등록 → 새로고침, **서버 재시작 불필요**)

폐쇄망에서 새 HTML 페이지를 만들 때는 아래 **4가지 규칙**만 지켜 주세요.

### 규칙 1: 외부 웹폰트 CDN 링크 넣지 않기

```html
<!-- ❌ 폐쇄망에서 로딩 지연·타임아웃 발생 (사용 금지) -->
<link href="https://fonts.googleapis.com/css2?family=Inter&display=swap" rel="stylesheet">
```

```css
/* ✅ OS 기본 시스템 폰트 사용 (외부 통신 0건) */
body {
    font-family: 'Segoe UI', 'Malgun Gothic', 'Apple SD Gothic Neo', system-ui, sans-serif;
}
```

### 규칙 2: JS/CSS 라이브러리는 `vendor/` 폴더에 로컬 저장하기

Chart.js, ECharts, Plotly.js, Three.js 등 외부 프론트엔드 라이브러리가 필요하면 **외부망에서 `.js`/`.css` 파일과 `LICENSE` 파일을 다운로드**해 해당 앱 폴더 안의 `vendor/`에 넣고 **상대 경로**로 불러옵니다.

#### 일반 스크립트 라이브러리 예시 (Chart.js, Plotly.js 등)

```text
apps/
└── my-chart-page/
    ├── index.html
    └── vendor/
        ├── chart.umd.min.js
        └── LICENSE
```

```html
<!-- index.html 내부 -->
<script src="./vendor/chart.umd.min.js"></script>
```

#### ES Module 라이브러리 예시 (Three.js — `apps/socket-simulator/` 실제 적용 방식)

```text
apps/
└── my-3d-page/
    ├── index.html
    └── vendor/
        └── three/
            ├── three.module.js
            ├── LICENSE
            └── addons/
                └── controls/
                    └── OrbitControls.js
```

```html
<!-- index.html 내부 -->
<script type="importmap">
{
    "imports": {
        "three": "./vendor/three/three.module.js",
        "three/addons/": "./vendor/three/addons/"
    }
}
</script>
```

### 규칙 3: `apps.json`에 개발자 아이디(`author`) 함께 등록하기

사내에서 여러 개발자가 페이지를 추가할 때는 `author` 필드(영문·숫자·`.` 조합, 최대 20자 이내)를 함께 적어두면 카드 우측 상단에 표시되고 검색창에서 개발자별로 필터링할 수 있습니다.

```json
{
    "id": "my-chart-page",
    "title": "공정 지표 차트",
    "description": "폐쇄망 로컬 Chart.js로 구현한 공정 분석 페이지",
    "author": "ji0816.choi",
    "icon": "📈",
    "category": "분석",
    "status": "ready",
    "type": "web",
    "path": "/apps/my-chart-page/",
    "open_mode": "iframe",
    "size": "medium",
    "color_accent": "#38bdf8",
    "preview_image": null,
    "order": 9
}
```

### 규칙 4: 참고용 외부 사이트 링크도 `https://`로 걸지 않기

`<a href="https://...">` 같은 일반 링크는 페이지를 열 때 요청을 보내지는 않지만, 폐쇄망에서는 눌러도 열리지 않고 [5장 점검 명령어](#5-외부-cdn-잔여-여부-자동-점검-방법)에도 그대로 잡힙니다. 참고 자료처럼 주소를 알려 주고 싶을 때는 `https://`를 뺀 주소를 글로 남기거나, 누르면 주소가 복사되게 만드세요.

```html
<!-- ❌ 점검에 걸리고, 폐쇄망에서는 열리지 않음 -->
<a href="https://github.com/scikit-rf/scikit-rf" target="_blank">scikit-rf</a>

<!-- ✅ 주소만 남기고 누르면 복사 (apps/ads-study-lab/ 의 참고 자료 화면 방식) -->
<span class="xref" data-addr="github.com/scikit-rf/scikit-rf" title="누르면 주소를 복사합니다">scikit-rf</span>
```

> **복사 기능 주의**: `navigator.clipboard`는 `localhost`나 `https` 같은 보안 연결에서만 동작합니다. 사내 다른 PC에서 `http://<서버PC_IP>:8000`으로 접속하면 쓸 수 없으므로 `document.execCommand('copy')` 방식을 함께 넣어 두세요. (예: `apps/ads-study-lab/app.js` 맨 끝)

---

## 5. 외부 CDN 잔여 여부 자동 점검 방법

새 HTML 페이지를 추가한 뒤, 외부 URL이 실수로 남아있지 않은지 프로젝트 루트에서 아래 PowerShell 명령어로 즉시 점검할 수 있습니다.

```powershell
Select-String -Path (Get-ChildItem -Path frontend, apps, backend -Recurse -File -Include *.html, *.css, *.js, *.py, *.json | Where-Object { $_.FullName -notmatch '\\\.venv\\' -and $_.FullName -notmatch '\\vendor\\' }) -Pattern 'https?://' | Where-Object { $_.Line -notmatch 'w3\.org/2000/svg' } | Select-Object Path, LineNumber, Line
```

- 출력 결과가 **아무것도 없으면** 외부 CDN 요청이 0건으로 완전히 오프라인 준비가 된 상태입니다.
- 만약 URL이 출력되면 해당 줄의 외부 링크를 제거하거나 로컬 `vendor/` 파일로 교체하세요.

---

## 6. 오픈소스 라이선스 현황 (상업적 이용 참고)

현재 프로젝트에 포함된 주요 오픈소스 구성 요소는 모두 기업 내부·상업적 이용이 자유로운 퍼미시브 라이선스입니다.

| 구성 요소 | 라이선스 | 비고 |
|---|---|---|
| FastAPI | MIT | 상업적 이용·수정·배포 가능 |
| Pydantic | MIT | 상업적 이용·수정·배포 가능 |
| Uvicorn / Starlette | BSD-3-Clause | 상업적 이용·수정·배포 가능 |
| Three.js (`vendor/three/`) | MIT | `apps/socket-simulator/vendor/three/LICENSE`, `apps/resource-manager/vendor/three/LICENSE` 포함 |
| PDN RLC 등가 모델러 (`apps/pdn-pi-ladder-modeler/`) | Proprietary (사내 전용) | 회사 내부 업무·연구·설계 목적 사용 가능 (외부 공개 배포 금지, 원본 `LICENSE` 포함) |
| PDN 다포트 검증 샘플 (`apps/pdn-pi-ladder-modeler/examples/real_*.s*p`) | BSD-3-Clause (`scikit-rf` 테스트 데이터셋) | 사내 검증·테스트 목적 포함, 외부 URL 의존성 0건 |
| ADS Study Lab (`apps/ads-study-lab/`) | 자체 작성 (`jw89.choi`) | 외부 라이브러리 · 웹폰트 미포함 (외부 의존성 0건) |

> 새 오픈소스 JS 라이브러리를 `vendor/`에 추가할 때도 해당 라이브러리의 라이선스(MIT, Apache-2.0, BSD 등)를 확인하고 `LICENSE` 파일을 함께 보관하는 것을 권장합니다.

---

## 7. 폐쇄망 트러블슈팅 (FAQ)

### Q1. `pip install --no-index` 시 `No matching distribution found` 오류가 나요
- 외부망 PC에서 `wheelhouse`를 받을 때의 **Python 버전(예: 3.11 vs 3.12)** 또는 **OS(Windows vs Linux)**가 폐쇄망 PC와 달라서 발생하는 오류입니다.
- `1-2. 방법 B`처럼 `--python-version`, `--platform win_amd64` 옵션을 폐쇄망 PC 환경에 정확히 맞춰 다시 다운로드하세요.

### Q2. 새로 추가한 HTML 페이지가 열리는데 화면이 아주 오래 걸리거나 하얗게 멈춰요
- HTML 내부에 `https://fonts.googleapis.com`이나 `https://cdn.jsdelivr.net` 같은 외부 링크가 남아 있어 방화벽 타임아웃을 기다리고 있을 가능성이 높습니다.
- 브라우저 개발자 도구(`F12`) → **Network** 탭에서 실패/대기 중인 외부 요청을 확인하고, `5장`의 점검 명령어로 모두 제거하세요.

### Q3. 사내 다른 자리 PC에서 `http://<IP>:8000`에 접속이 안 돼요
- 서버 PC의 Windows 방화벽에서 TCP 8000 인바운드 규칙이 허용되었는지 확인하세요.
- 또한 사내 네트워크 정책상 일반 PC 간 통신(P2P)이 차단되어 있다면, 사내 공용 개발 서버나 허가된 포트에 배포해야 합니다.
