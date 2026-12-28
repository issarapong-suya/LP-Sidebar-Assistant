@echo off
chcp 65001 >nul
setlocal
title Sidebar Doctor Assistant - Update from GitHub

echo ==================================================================
echo    Sidebar Doctor Assistant - อัปเดตระบบจาก GitHub
echo ==================================================================
echo.

cd /d "%~dp0"

set "BRANCH="
for /f "delims=" %%b in ('git rev-parse --abbrev-ref HEAD 2^>nul') do set "BRANCH=%%b"
if "%BRANCH%"=="" set "BRANCH=main"
if /i "%BRANCH%"=="HEAD" set "BRANCH=main"

echo Branch เป้าหมาย: %BRANCH%
echo.
echo [1/2] ดึงข้อมูลเวอร์ชันล่าสุดจาก GitHub (origin/%BRANCH%)...
git fetch origin %BRANCH%
if %errorlevel% neq 0 (
    echo [ERROR] ไม่สามารถเชื่อมต่อ GitHub เพื่อ fetch ข้อมูลได้ กรุณาตรวจสอบเครือข่าย
    pause
    exit /b 1
)
git pull origin %BRANCH%
if %errorlevel% neq 0 (
    echo [ERROR] ไม่สามารถ pull ข้อมูล branch %BRANCH% จาก GitHub ได้ กรุณาตรวจสอบการเชื่อมต่อหรือสถานะไฟล์
    pause
    exit /b 1
)

echo.
echo [2/2] ตรวจสอบ dependencies...
cd /d "%~dp0server"
call npm install --production --no-audit --no-fund

echo.
echo ==================================================================
echo    ✓ อัปเดตโค้ด branch %BRANCH% เวอร์ชันล่าสุดเสร็จสมบูรณ์!
echo ==================================================================
echo * หากรันผ่านหน้าจอ cmd เดิม ให้ปิดแล้วเปิด start-server.bat ใหม่
echo * หากรันเป็น Windows Service ผ่าน NSSM ให้พิมพ์คำสั่ง:
echo   nssm restart DoctorAssistantService
echo ==================================================================
echo.
pause
