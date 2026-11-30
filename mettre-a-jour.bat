@echo off
setlocal
cd /d "%~dp0"
title HLM - Mise a jour

echo.
echo   ==============================
echo       HLM - Mise a jour
echo   ==============================
echo.
echo Vos recherches et votre configuration ne seront pas modifiees.
echo Fermez d'abord la fenetre du bot si elle est ouverte.
echo.
pause

where git >nul 2>nul
if errorlevel 1 goto no_git

if not exist ".git" (
  git init -q
  if errorlevel 1 goto failed
)

git remote get-url origin >nul 2>nul
if errorlevel 1 git remote add origin https://github.com/bendjibanana-netizen/HLM.git

echo Telechargement de la derniere version...
git fetch -q origin claude/eager-franklin-dfcnjs
if errorlevel 1 goto failed

git checkout FETCH_HEAD -- src public main.js package.json package-lock.json lancer.bat .gitignore .gitattributes
if errorlevel 1 goto failed

if exist "src\bot.js" del /q "src\bot.js"
if exist "src\dashboard.js" del /q "src\dashboard.js"

echo Installation des dependances...
call npm install --no-audit --no-fund
if errorlevel 1 goto failed

echo.
echo Mise a jour terminee. Lancez lancer.bat pour demarrer.
pause
exit /b 0

:no_git
echo [ERREUR] Git n'est pas installe : https://git-scm.com/download/win
pause
exit /b 1

:failed
echo.
echo [ERREUR] La mise a jour a echoue. Vos fichiers n'ont pas ete supprimes.
pause
exit /b 1
