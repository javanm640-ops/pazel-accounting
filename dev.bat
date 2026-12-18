@echo off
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

if not exist node_modules (
  echo در حال نصب وابستگی‌ها، فقط بار اول چند دقیقه طول می‌کشد...
  call npm install
  if errorlevel 1 (
    echo [خطا] نصب وابستگی‌ها ناموفق بود. اینترنت را بررسی کنید و دوباره تلاش کنید.
    pause
    exit /b 1
  )
)

echo در حال اجرای برنامه در حالت توسعه...
echo تغییرات رابط کاربری خودکار و ظرف چند ثانیه دیده می‌شوند.
call npm run dev
if errorlevel 1 (
  echo.
  echo [خطا] برنامه با خطا بسته شد. متن بالا را برای مهدی/کریپتو بفرستید.
  pause
)
