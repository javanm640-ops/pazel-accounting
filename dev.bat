@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"
title Pazel Accounting - Dev Mode

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [خطا] Node.js روی این کامپیوتر نصب نیست.
  echo لطفا نسخه LTS 24 را از سایت nodejs.org نصب کنید و دوباره روی این فایل دوبار کلیک کنید.
  echo.
  pause
  exit /b 1
)
where npm >nul 2>nul
if errorlevel 1 (
  echo.
  echo [خطا] npm پیدا نشد. Node.js را دوباره نصب کنید: nodejs.org
  echo.
  pause
  exit /b 1
)

rem اگر فایل قفل وابستگی‌ها از آخرین نصب عوض شده باشد، نصب خودکار انجام می‌شود.
set "NEED_INSTALL=0"
if not exist node_modules set "NEED_INSTALL=1"
if not exist "node_modules\.lock-hash" set "NEED_INSTALL=1"

set "LOCK_HASH="
for /f "delims=" %%H in ('powershell -NoProfile -Command "(Get-FileHash package-lock.json -Algorithm SHA256).Hash" 2^>nul') do set "LOCK_HASH=%%H"
if "%LOCK_HASH%"=="" set "NEED_INSTALL=1"

set "SAVED_HASH="
if exist "node_modules\.lock-hash" set /p SAVED_HASH=<"node_modules\.lock-hash"
if not "%LOCK_HASH%"=="%SAVED_HASH%" set "NEED_INSTALL=1"

if "%NEED_INSTALL%"=="1" (
  echo وابستگی‌های تازه پیدا شد؛ در حال نصب خودکار، کمی صبر کنید...
  call npm install
  if errorlevel 1 (
    echo [خطا] نصب وابستگی‌ها ناموفق بود. اینترنت را بررسی کنید و دوباره تلاش کنید.
    pause
    exit /b 1
  )
  set "LOCK_HASH="
  for /f "delims=" %%H in ('powershell -NoProfile -Command "(Get-FileHash package-lock.json -Algorithm SHA256).Hash" 2^>nul') do set "LOCK_HASH=%%H"
  if not "!LOCK_HASH!"=="" >"node_modules\.lock-hash" echo !LOCK_HASH!
  echo نصب وابستگی‌ها تمام شد.
)

echo در حال اجرای برنامه در حالت توسعه...
echo تغییرات رابط کاربری خودکار و ظرف چند ثانیه دیده می‌شوند.
call npm run dev
if errorlevel 1 (
  echo.
  echo [خطا] برنامه با خطا بسته شد. متن بالا را برای مهدی/کریپتو بفرستید.
  pause
)
