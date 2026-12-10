@echo off
chcp 65001 >nul
title كافيه زوما - الشاشتين
cd /d "%~dp0"

if "%PORT%"=="" set PORT=3000

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   محتاج تنزّل Node.js مرة واحدة بس:
  echo   افتح https://nodejs.org واضغط على الزر الأخضر LTS
  echo   سطّبه Next Next، وبعدها شغّل الملف ده تاني.
  echo.
  pause
  exit /b 1
)

echo.
echo   بشغّل السيرفر... المتصفح هيفتح لوحده بعد ثانيتين.
echo.

start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:%PORT%/"
node server.js
pause
