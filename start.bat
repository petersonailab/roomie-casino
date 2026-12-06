@echo off
chcp 65001 > nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 找不到 Node.js，請先到 https://nodejs.org 下載安裝 LTS 版本，再重新執行。
  pause
  exit /b 1
)
if not exist node_modules (
  echo 第一次執行，正在安裝套件...
  call npm install --omit=dev
)
node server/index.js
pause
