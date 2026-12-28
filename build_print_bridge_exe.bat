@echo off
setlocal
cd /d "%~dp0"
if not exist ".print-venv\Scripts\python.exe" goto fail
".print-venv\Scripts\python.exe" -m pip install pyinstaller
if errorlevel 1 goto fail
".print-venv\Scripts\python.exe" -m PyInstaller --clean --noconfirm print_bridge.spec
if errorlevel 1 goto fail
if not exist "dist\KNP Signature Print Service.exe" goto fail
echo Build complete. Restart the bridge to use the EXE.
pause
exit /b 0
:fail
echo Build failed. Run 1-Setup.bat and check Internet access.
pause
exit /b 1
