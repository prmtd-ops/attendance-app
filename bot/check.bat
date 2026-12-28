@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist .env (
  copy .env.example .env >nul
  notepad .env
)
if not exist node_modules\undici call npm install --omit=dev
call npm run check
pause
