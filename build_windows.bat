@echo off
setlocal EnableDelayedExpansion
title Build SmartTV.exe Portable Bundle (Windows 10)
cd /d "%~dp0"

echo ============================================================
echo   Building SmartTV.exe + Portable Package (Windows 10 x64)
echo ============================================================
echo.

where python >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python 3 tidak ditemukan di PATH.
    pause
    exit /b 1
)

echo [1/4] Memasang dependensi aplikasi dan PyInstaller...
python -m pip install --disable-pip-version-check -r requirements.txt pyinstaller
if errorlevel 1 (
    echo [ERROR] Gagal memasang dependensi.
    pause
    exit /b 1
)

echo [2/4] Membangun SmartTV.exe dengan PyInstaller...
python -m PyInstaller --clean --noconfirm SmartTV.spec
if errorlevel 1 (
    echo [ERROR] Build PyInstaller gagal.
    pause
    exit /b 1
)

echo [3/4] Menyusun paket portable (config/ dan dashboard/ tetap bisa diedit)...
set "BUNDLE_DIR=dist\SmartTV-Win10-Portable"
if exist "%BUNDLE_DIR%" rmdir /s /q "%BUNDLE_DIR%"
mkdir "%BUNDLE_DIR%"
copy /y "dist\SmartTV.exe" "%BUNDLE_DIR%\SmartTV.exe" >nul
xcopy /e /i /y "config" "%BUNDLE_DIR%\config" >nul
xcopy /e /i /y "dashboard" "%BUNDLE_DIR%\dashboard" >nul
copy /y "README.md" "%BUNDLE_DIR%\README.md" >nul

echo [4/4] Mengarsipkan menjadi dist\SmartTV-Win10-Portable.zip...
if exist "dist\SmartTV-Win10-Portable.zip" del /f /q "dist\SmartTV-Win10-Portable.zip"
powershell -NoProfile -Command "Compress-Archive -Path '%BUNDLE_DIR%\*' -DestinationPath 'dist\SmartTV-Win10-Portable.zip' -Force"

echo.
echo [SELESAI] Paket siap pakai:
echo   - Folder : %~dp0dist\SmartTV-Win10-Portable\
echo   - ZIP    : %~dp0dist\SmartTV-Win10-Portable.zip
echo.
echo Klik ganda SmartTV.exe di dalam folder tersebut untuk menjalankan!
pause
