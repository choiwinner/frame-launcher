# Frame Launcher 🚀

다크 테마 기반의 카드(액자) 그리드 UI를 통해 여러 웹 앱을 선택·실행할 수 있는 런처 플랫폼입니다.

## 기술 스택

- **프론트엔드**: HTML5 / CSS3 (글래스모피즘) / Vanilla JavaScript (ES Modules)
- **백엔드**: FastAPI + Uvicorn
- **앱 등록**: JSON 설정 파일 (`backend/config/apps.json`)

## 빠른 시작

### 1. 가상환경 생성 및 의존성 설치

```bash
cd backend
uv venv .venv
.venv\Scripts\activate     # Windows
# source .venv/bin/activate  # macOS/Linux
uv pip install -r requirements.txt
```

### 2. 서버 실행

```bash
python main.py
```

### 3. 브라우저 접속

```
http://localhost:8000
```

## 새 앱 추가 방법

1. `apps/` 디렉토리에 새 폴더 생성 (예: `apps/my-app/`)
2. `index.html`을 메인 진입점으로 배치
3. `backend/config/apps.json`에 새 항목 추가
4. 서버 재시작

자세한 내용은 [앱 통합 가이드](docs/APP_INTEGRATION_GUIDE.md)를 참고하세요.

## 포함된 샘플 앱

| 앱 | 설명 | 상태 |
|---|---|---|
| 🔧 소켓 접촉 시뮬레이터 | Latch/HeatSink 소켓 시뮬레이션 | ✅ Ready |
| 📝 메모장 | 마크다운 메모 앱 | ✅ Ready |
| 📊 대시보드 | 데이터 모니터링 | 🚧 Placeholder |
| ✏️ 코드 에디터 | 웹 코드 편집기 | 🚧 Placeholder |
| 🖼️ 이미지 갤러리 | 이미지 관리 | 🚧 Placeholder |
| 🔗 API 테스터 | REST API 테스트 | 🚧 Placeholder |

## 프로젝트 구조

```
frame-launcher/
├── backend/          # FastAPI 백엔드
│   ├── main.py       # 서버 진입점
│   ├── config/       # 앱 설정 (apps.json)
│   ├── routers/      # API 라우터
│   ├── models/       # Pydantic 모델
│   └── services/     # 비즈니스 로직
├── frontend/         # 런처 프론트엔드
│   ├── index.html    # 메인 페이지
│   ├── css/          # 스타일시트
│   └── js/           # JavaScript 모듈
├── apps/             # 등록된 앱 디렉토리
│   ├── socket-simulator/
│   ├── sample-notes/
│   └── ...
└── docs/             # 문서
    └── APP_INTEGRATION_GUIDE.md
```
