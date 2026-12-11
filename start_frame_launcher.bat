@echo off
setlocal
chcp 65001 >nul
title Frame Launcher Server

set "ROOT_DIR=%~dp0"
set "BACKEND_DIR=%ROOT_DIR%backend"
set "VENV_PYTHON=%BACKEND_DIR%\.venv\Scripts\python.exe"
set "URL=http://localhost:8000"

echo ========================================================
echo   Frame Launcher 서버를 시작합니다.
echo   접속 주소: %URL%
echo   종료 방법: 이 창에서 Ctrl + C 또는 창 닫기
echo ========================================================
echo.

if not exist "%BACKEND_DIR%\main.py" (
    echo [오류] backend\main.py 파일을 찾을 수 없습니다.
    echo 경로를 확인해 주세요: %BACKEND_DIR%
    pause
    exit /b 1
)

set "PYTHON_EXE="
if exist "%VENV_PYTHON%" (
    set "PYTHON_EXE=%VENV_PYTHON%"
    echo [환경] 가상환경 Python 사용: backend\.venv
) else (
    where python >nul 2>&1
    if not errorlevel 1 (
        set "PYTHON_EXE=python"
        echo [안내] backend\.venv가 없어 시스템 Python으로 실행합니다.
    )
)

if "%PYTHON_EXE%"=="" (
    echo [오류] Python 실행 파일을 찾을 수 없습니다.
    echo backend 폴더에서 uv venv .venv 생성 후 의존성을 설치해 주세요.
    pause
    exit /b 1
)

cd /d "%BACKEND_DIR%"

REM 2초 후 기본 브라우저로 Frame Launcher 자동 오픈
start "" /b cmd /c "timeout /t 2 /nobreak >nul & start %URL%"

"%PYTHON_EXE%" main.py
set "EXIT_CODE=%errorlevel%"

echo.
if not "%EXIT_CODE%"=="0" (
    echo [오류] 서버가 비정상 종료되었습니다. (코드: %EXIT_CODE%)
) else (
    echo [안내] Frame Launcher 서버가 종료되었습니다.
)
pause
endlocal
