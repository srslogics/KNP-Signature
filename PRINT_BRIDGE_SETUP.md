# KNP thermal printer setup

For the TVS RP-3200 Lite, 80 mm ESC/POS, Windows 10 or 11 x64.

## Install once on the billing PC

1. Extract the Windows kit or the main repository into a permanent local folder such as `C:\KNP-Print`. Close any old KNP bridge and remove duplicate startup shortcuts. An older EXE in `dist` takes priority over Python, so use a fresh folder for an upgrade.
2. Install 64-bit Python 3.13 with the Python launcher. Check `py -3.13 --version` in Command Prompt. Install the manufacturer's Windows driver separately.
3. Load paper and make the TVS the Windows default printer. Turn off “Let Windows manage my default printer”. Verify the driver, port and paper size with a Windows test page. The bridge sends RAW jobs to the default queue. Check that it is the thermal printer before every test.
4. Run `1-Setup.bat`. It creates a separate `.print-venv` and installs pywin32 and Pillow. The offline kit includes Windows wheels. A repository checkout downloads them with pip unless both wheels are in the wheels folder.
5. Run `2-Test-Print.bat`. Check the printer name and type PRINT to send one test slip. This test never calls the billing server. Expect regular 200.00, dressed 50.00, total 250.00, new balance 0.00, a QR and one cut. The payment QR is real. Verify the recipient with the owner without paying.
6. Run `start_knp_signature_windows.bat` to open [KNP](https://frontend-stockpilot.onrender.com/). Allow local network access for that site if prompted. Open a saved bill and reprint it without editing. Verify the details on paper. Historical reprints may use the current party balance.
7. After a successful test, run `install_knp_signature_startup.bat` once. Sign out and back in and check the bridge. To undo startup, remove “KNP Signature Print Bridge.lnk” from `shell:startup`.

## Optional EXE

Run `build_print_bridge_exe.bat` after setup with internet access. It packages the QR and dependencies into `dist\KNP Signature Print Service.exe`. Stop the running bridge before switching versions. The launcher prefers this EXE and otherwise uses the isolated Python installation. The VBS launcher is optional.

## Troubleshooting

- Open [health](http://127.0.0.1:9876/health) on the billing PC. Expect bridge KNP-thermal-2 and qr true. Check [printers](http://127.0.0.1:9876/printers) for the default queue. Service health alone cannot confirm paper output.
- If printing is unconfirmed, check the paper and queue before selecting browser print. A lost response can follow a successful job. The saved document stays available if you decline. Allow pop-ups for KNP if needed. Choose 80 mm paper and disable browser headers and footers.
- Check power, thermal paper orientation, paused jobs, printer driver, port and default printer. Use the hosted site on the same PC. Keep port 9876 local. The raw text path uses CP437 and may replace unsupported characters with question marks.
