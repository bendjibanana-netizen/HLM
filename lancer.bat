@echo off
setlocal
cd /d "%~dp0"
title HLM - Bot Vinted

echo.
echo   ==============================
echo         HLM - Bot Vinted
echo   ==============================
echo.

where node >nul 2>nul
if errorlevel 1 goto no_node

set "NODE_MAJOR="
for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set "NODE_MAJOR=%%v"
if not defined NODE_MAJOR set "NODE_MAJOR=0"
if %NODE_MAJOR% LSS 18 goto old_node

if not exist "node_modules\discord.js\package.json" goto install
if not exist "node_modules\express\package.json" goto install
goto run

:install
echo Installation des dependances, patientez...
call npm install --no-audit --no-fund
if errorlevel 1 goto npm_failed
echo.

:run
echo Le dashboard va s'ouvrir dans votre navigateur : http://localhost:3000
echo Laissez cette fenetre ouverte. Fermez-la pour arreter le bot.
echo.
node main.js
echo.
pause
exit /b 0

:no_node
echo [ERREUR] Node.js n'est pas installe.
echo Installez la version LTS depuis https://nodejs.org puis relancez ce fichier.
pause
exit /b 1

:old_node
echo [ERREUR] Votre version de Node.js est trop ancienne : version %NODE_MAJOR%.
echo Installez la version LTS depuis https://nodejs.org puis relancez ce fichier.
pause
exit /b 1

:npm_failed
echo [ERREUR] L'installation des dependances a echoue. Verifiez votre connexion internet.
pause
exit /b 1
