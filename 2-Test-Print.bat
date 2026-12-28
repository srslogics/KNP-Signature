@echo off
setlocal
cd /d "%~dp0"
call start_knp_signature_windows.bat bridge-only
if errorlevel 1 goto fail
".print-venv\Scripts\python.exe" test_print.py
if errorlevel 1 goto fail
pause
exit /b 0
:fail
echo Test incomplete. Check setup, printer driver, default printer and bridge.
pause
exit /b 1
