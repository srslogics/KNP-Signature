@echo off
setlocal
cd /d "%~dp0"
py -3.13 -m venv .print-venv
if errorlevel 1 (
 echo Install 64-bit Python 3.13 from python.org with the py launcher, then retry.
 pause
 exit /b 1
)
set "SOURCE="
if exist "wheels\pywin32-*.whl" if exist "wheels\pillow-*.whl" set "SOURCE=--no-index --find-links=wheels"
".print-venv\Scripts\python.exe" -m pip install %SOURCE% -r print_bridge_requirements.txt
if errorlevel 1 goto fail
".print-venv\Scripts\python.exe" -c "import win32print, print_bridge; assert print_bridge.payment_qr_block(); print('Default printer:', win32print.GetDefaultPrinter())"
if errorlevel 1 goto fail
echo Setup complete. Next run 2-Test-Print.bat.
pause
exit /b 0
:fail
echo Check the default printer, installation path and Python version.
pause
exit /b 1
