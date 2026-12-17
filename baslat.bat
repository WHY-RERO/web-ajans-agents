@echo off
cd /d "%~dp0"
if not exist node_modules (
  echo Paketler kuruluyor...
  call npm install --no-audit --no-fund
)
if not exist .env (
  echo.
  echo Bilgi: .env dosyasi yok; varsayilan ayarlarla calisiyor
  echo (yerel yapay zeka: Ollama qwen3.5:9b, isletme kaynagi: OpenStreetMap).
  echo.
)
start "" http://localhost:3000
call npm start
pause
