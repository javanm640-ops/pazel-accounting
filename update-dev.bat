@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Pazel Accounting - Update and Dev

where git >nul 2>nul
if errorlevel 1 (
  echo.
  echo [خطا] Git روی این کامپیوتر نصب نیست.
  echo لطفا از سایت git-scm.com نصب کنید و دوباره روی این فایل دوبار کلیک کنید.
  echo.
  pause
  exit /b 1
)

echo در حال گرفتن آخرین تغییرات از گیت‌هاب...
git pull
if errorlevel 1 (
  echo.
  echo [خطا] گرفتن تغییرات ناموفق بود. اینترنت را بررسی کنید.
  pause
  exit /b 1
)

call dev.bat
