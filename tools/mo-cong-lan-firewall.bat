@echo off
chcp 65001 >nul
title Mo cong LAN Firewall cho Econova Show (39281 / 39282)
echo =================================================================
echo   MO CONG MANG LAN WINDOWS FIREWALL - ECONOVA SHOW DESKTOP APP
echo =================================================================
echo.
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo [!] Vui long CLICK CHUOT PHAI vao file nay va chon "Run as administrator"!
    echo.
    pause
    exit /b 1
)

echo [1/2] Mo cong TCP 39281 (May chu Web/Socket LAN Econova)...
netsh advfirewall firewall delete rule name="Econova Show LAN (TCP 39281)" >nul 2>&1
netsh advfirewall firewall add rule name="Econova Show LAN (TCP 39281)" dir=in action=allow protocol=TCP localport=39281 profile=any

echo [2/2] Mo cong UDP 39282 (Tu dong quet tim may chu LAN)...
netsh advfirewall firewall delete rule name="Econova Show Discovery (UDP 39282)" >nul 2>&1
netsh advfirewall firewall add rule name="Econova Show Discovery (UDP 39282)" dir=in action=allow protocol=UDP localport=39282 profile=any

echo.
echo [OK] DA MO CONG THANH CONG! Cac may MC, LED, OBS, Thi sinh trong cung Router/Wi-Fi da co the ket noi!
echo.
pause
