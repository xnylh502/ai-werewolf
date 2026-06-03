@echo off
REM AI Werewolf - Debug launcher (visible window, pauses on exit so you can see errors)
REM
REM Use this version when the silent VBS launcher does not work.
REM It will show every line of output and stay open after the app exits.

setlocal

REM Switch to the project root (the parent of this scripts/ folder)
cd /d "%~dp0\.."

echo ==================================================
echo  AI Werewolf - debug launcher
echo  Working directory: %CD%
echo ==================================================
echo.

REM Sanity checks
where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] node.exe is not on PATH.
  echo Install Node.js from https://nodejs.org and reopen.
  goto :end
)
where npm >nul 2>&1
if errorlevel 1 (
  echo [ERROR] npm is not on PATH.
  goto :end
)

echo node version:
call node --version
echo npm version:
call npm --version
echo.

if not exist "node_modules" (
  echo [WARN] node_modules not found in project root.
  echo Run "npm install" first.
  goto :end
)

echo Launching: npm run app
echo (Close the Electron window to exit. Backend and frontend will be killed automatically.)
echo --------------------------------------------------
call npm run app

:end
echo.
echo ==================================================
echo  App exited. Press any key to close this window.
echo ==================================================
pause >nul
endlocal
