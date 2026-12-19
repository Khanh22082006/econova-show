@echo off
chcp 65001 >nul
title Econova Show — Khoi chay chinh hang (Khong bi SmartScreen chan)
echo =====================================================================
echo   ECONOVA SHOW — CHE DO DESKTOP LAN (CHAY BANG NODE + EDGE/CHROME)
echo   (Su dung runtime da co chu ky so chinh hang, khong can .exe rieng)
echo =====================================================================
echo.

cd /d "%~dp0..\src"

where node >nul 2>&1
if %errorlevel% neq 0 (
    echo [!] Chua tim thay Node.js! Vui long cai Node.js LTS tai https://nodejs.org
    pause
    exit /b 1
)

set IS_DESKTOP_APP=true
set PORT=39281
echo [1/2] Dang khoi chay may chu Econova Desktop LAN tren cong 39281...
start "Econova Show Server" /min cmd /c "set IS_DESKTOP_APP=true && node server.js"

timeout /t 2 /nobreak >nul

echo [2/2] Dang mo giao dien Quan tri vien (App Mode toan cua so)...
if exist "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" (
    start "" "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --app=http://localhost:39281/index.html
) else if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" (
    start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" --app=http://localhost:39281/index.html
) else (
    start "" "http://localhost:39281/index.html"
)
echo [OK] Da mo Econova Show! (Giu cua so Server thu nho duoi thanh Taskbar trong suot buoi thi)
