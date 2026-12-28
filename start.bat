@echo off
setlocal EnableDelayedExpansion
title Smart TV Dashboard — Windows 10 Launcher
cd /d "%~dp0"

set "TV_HOST=127.0.0.1"
set "TV_PORT=8000"
set "TV_URL=http://127.0.0.1:%TV_PORT%"

:: 1. Cari Python (.venv -> python -> py)
set "PY_CMD="
if exist "%~dp0.venv\Scripts\python.exe" (
    set "PY_CMD=%~dp0.venv\Scripts\python.exe"
) else (
    where python >nul 2>&1
    if !errorlevel! equ 0 (
        set "PY_CMD=python"
    ) else (
        where py >nul 2>&1
        if !errorlevel! equ 0 (
            set "PY_CMD=py -3"
        )
    )
)

if "%PY_CMD%"=="" (
    echo [ERROR] Python 3 tidak ditemukan di sistem ini.
    echo Silakan instal Python 3 dari https://www.python.org/downloads/ dan centang "Add Python to PATH".
    pause
    exit /b 1
)

:: 2. Pastikan dependensi terpasang (hanya berjalan sekali pada run pertama)
%PY_CMD% -c "import fastapi, uvicorn, requests" >nul 2>&1
if errorlevel 1 (
    echo [INFO] Memasang dependensi ringan (fastapi, uvicorn, requests)...
    %PY_CMD% -m pip install --disable-pip-version-check -r requirements.txt
    if errorlevel 1 (
        echo [ERROR] Gagal memasang dependensi dari requirements.txt.
        pause
        exit /b 1
    )
)

:: 3. Jalankan backend FastAPI jika port 8000 belum aktif
curl -fsS "http://%TV_HOST%:%TV_PORT%/api/health" >nul 2>&1
if errorlevel 1 (
    echo [INFO] Menyalakan Smart TV Local Bridge di %TV_URL% ...
    start "Smart TV Local Bridge" /min %PY_CMD% -m uvicorn launcher:app --host %TV_HOST% --port %TV_PORT% --log-level warning

    :: Tunggu server siap (maks ~8 detik, biasanya < 1.5 detik)
    set /a TRIES=0
    :wait_loop
    set /a TRIES+=1
    curl -fsS "http://%TV_HOST%:%TV_PORT%/api/health" >nul 2>&1
    if not errorlevel 1 goto server_ready
    if !TRIES! GEQ 25 (
        echo [WARN] Server membutuhkan waktu lebih lama dari biasanya, mencoba membuka Dashboard...
        goto server_ready
    )
    powershell -NoProfile -Command "Start-Sleep -Milliseconds 300" >nul 2>&1
    goto wait_loop
)

:server_ready
:: 4. Buka Dashboard via Madify (jika tersedia) atau Microsoft Edge App Mode Fullscreen
if defined MADIFY_EXE if exist "%MADIFY_EXE%" (
    start "" "%MADIFY_EXE%" "%TV_URL%"
    exit /b 0
)

if exist "%~dp0madify.exe" (
    start "" "%~dp0madify.exe" "%TV_URL%"
    exit /b 0
)

set "EDGE_EXE="
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
    set "EDGE_EXE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
) else if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" (
    set "EDGE_EXE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
) else if exist "%LocalAppData%\Microsoft\Edge\Application\msedge.exe" (
    set "EDGE_EXE=%LocalAppData%\Microsoft\Edge\Application\msedge.exe"
)

if not "%EDGE_EXE%"=="" (
    set "EDGE_PROFILE=%LocalAppData%\SmartTVDashboard\edge-profile"
    if not exist "%EDGE_PROFILE%" mkdir "%EDGE_PROFILE%" >nul 2>&1
    start "" "%EDGE_EXE%" --app=%TV_URL% --user-data-dir="%EDGE_PROFILE%" --start-maximized --no-first-run --no-default-browser-check --disable-features=msEdgeSidebarV2
) else (
    echo [WARN] Microsoft Edge tidak ditemukan di lokasi standar. Membuka di browser default...
    start "" "%TV_URL%"
)

exit /b 0
