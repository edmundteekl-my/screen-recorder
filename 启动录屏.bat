@echo off
setlocal
set "APP_DIR=%~dp0"
set "EXE=%APP_DIR%node_modules\electron\dist\electron.exe"

if not exist "%EXE%" (
  echo [ERROR] Electron not found.
  echo Run "npm install" in this folder first.
  pause
  exit /b 1
)

start "" "%EXE%" "%APP_DIR%."
exit /b 0
