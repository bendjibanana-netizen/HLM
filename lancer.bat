@echo off
title HLM - Bot Vinted
color 0A

echo.
echo  ============================
echo       HLM - Bot Vinted
echo  ============================
echo.

where node >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
    echo [ERREUR] Node.js n'est pas installe !
    echo Telechargez-le sur https://nodejs.org
    pause
    exit /b 1
)

if not exist node_modules (
    echo Installation des dependances...
    npm install
    echo.
)

echo Demarrage du dashboard...
echo Le navigateur va s'ouvrir automatiquement.
echo.
node main.js
pause
