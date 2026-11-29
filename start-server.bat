@echo off
setlocal
chcp 65001 >nul
title Sidebar Doctor Assistant Server
cd /d "%~dp0server"
echo ==================================================================
echo    Sidebar Doctor Assistant Server (Port 3030)
echo ==================================================================
echo Sidebar : http://localhost:3030/assistant/
echo Setup   : http://localhost:3030/setup/
echo Install : http://localhost:3030/install/
echo.
where node >nul 2>&1
if errorlevel 1 (
    if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
)
node server.js
echo.
echo [INFO] Server stopped.
pause
