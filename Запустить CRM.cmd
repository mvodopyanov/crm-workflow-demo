@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Не найден Node.js. Для запуска потребуется установить Node.js.
  pause
  exit /b 1
)
echo CRM будет доступна только на этом ноутбуке.
echo После запуска браузер откроется автоматически.
echo Для остановки закройте это окно или нажмите Ctrl+C.
set "CRM_OPEN_BROWSER=1"
node server.mjs
pause
