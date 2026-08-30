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

from routers import apps, pages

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

# API 라우터 등록
app.include_router(apps.router)
app.include_router(pages.router)

# apps/ 디렉토리 내 모든 앱 폴더를 자동 마운트
apps_dir = PROJECT_ROOT / "apps"
if apps_dir.exists():
    for app_folder in apps_dir.iterdir():
        if app_folder.is_dir():
            mount_path = f"/apps/{app_folder.name}"
            app.mount(
                mount_path,
                StaticFiles(directory=str(app_folder), html=True),
                name=f"app_{app_folder.name}"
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
