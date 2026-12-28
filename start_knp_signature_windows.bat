@echo off
setlocal
cd /d "%~dp0"
call :health
if not errorlevel 1 goto ready
curl.exe --noproxy "*" -fsS --max-time 2 http://127.0.0.1:9876/health >nul 2>nul
if not errorlevel 1 goto fail
if exist "dist\KNP Signature Print Service.exe" (
 start "" "%~dp0dist\KNP Signature Print Service.exe"
) else (
 if not exist ".print-venv\Scripts\pythonw.exe" goto fail
 start "" "%~dp0.print-venv\Scripts\pythonw.exe" "%~dp0print_bridge.py"
)
for /l %%i in (1,1,12) do (
 timeout /t 1 /nobreak >nul
 call :health
 if not errorlevel 1 goto ready
)
:fail
echo Bridge unavailable. Run 1-Setup.bat and close any old bridge using port 9876.
if /i not "%~1"=="bridge-only" pause
exit /b 1
:ready
if /i not "%~1"=="bridge-only" start "" "https://frontend-stockpilot.onrender.com/"
exit /b 0
:health
curl.exe --noproxy "*" -fsS --max-time 2 http://127.0.0.1:9876/health 2>nul | findstr /C:"KNP-thermal-1" >nul
exit /b %errorlevel%
