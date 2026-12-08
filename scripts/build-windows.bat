@echo off
chcp 65001 >nul
title MRX - сборка Windows x64
cd /d "%~dp0\.."
call npm ci --no-audit --no-fund
if errorlevel 1 exit /b 1
set CSC_IDENTITY_AUTO_DISCOVERY=false
call npm run dist:win
exit /b %errorlevel%
