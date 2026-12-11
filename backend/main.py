"""
Frame Launcher - FastAPI 서버 진입점
- 프론트엔드 정적 파일 서빙
- 앱 디렉토리 자동 마운트
- API 라우터 등록
"""
import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from routers import apps, pages, resources

# 프로젝트 루트 경로 (backend/ 의 부모)
PROJECT_ROOT = Path(__file__).parent.parent

app = FastAPI(
    title="Frame Launcher",
    description="다크형 액자식 앱 런처 백엔드 API",
    version="1.0.0"
)

# CORS 설정 (개발 환경용)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_no_cache_header(request, call_next):
    """개발 및 로컬 런처 환경에서 HTML/CSS/JS 캐시 불일치 방지"""
    response = await call_next(request)
    content_type = response.headers.get("content-type", "")
    if any(t in content_type for t in ("text/html", "text/css", "javascript")):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response

# API 라우터 등록
app.include_router(apps.router)
app.include_router(pages.router)
app.include_router(resources.router)

# apps/ 디렉토리 전체를 /apps 경로에 마운트
# - 폴더형 앱(/apps/앱폴더/)과 단일 HTML 파일(/apps/파일명.html) 모두 지원
# - 새 파일/폴더 추가 시 서버 재시작 없이 즉시 반영
apps_dir = PROJECT_ROOT / "apps"
apps_dir.mkdir(parents=True, exist_ok=True)
app.mount(
    "/apps",
    StaticFiles(directory=str(apps_dir), html=True),
    name="apps"
)

# 프론트엔드 정적 파일 마운트 (최후순위로 배치)
frontend_dir = PROJECT_ROOT / "frontend"
if frontend_dir.exists():
    app.mount(
        "/",
        StaticFiles(directory=str(frontend_dir), html=True),
        name="frontend"
    )


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        port=8000,
        reload=True,
        reload_dirs=[str(Path(__file__).parent)]
    )
