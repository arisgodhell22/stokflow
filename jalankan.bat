@echo off
chcp 65001 >nul
title StokFlow - Inventory Manager
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [!] Node.js tidak ditemukan di komputer ini.
  echo      StokFlow membutuhkan Node.js untuk menjalankan server lokal.
  echo      Unduh dan pasang di: https://nodejs.org
  echo.
  pause
  exit /b 1
)

echo.
echo  Menjalankan StokFlow... Browser akan terbuka otomatis.
echo.
node server.mjs --open
if errorlevel 1 (
  echo.
  echo  Server berhenti dengan kesalahan. Periksa pesan di atas.
  pause
)
