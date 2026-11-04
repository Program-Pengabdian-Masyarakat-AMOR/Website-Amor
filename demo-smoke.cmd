@echo off
setlocal
cd /d "%~dp0"
call npm.cmd run test:smoke:demo
set "AMOR_DEMO_EXIT=%ERRORLEVEL%"
echo.
if not "%AMOR_DEMO_EXIT%"=="0" echo Demo belum lulus. Periksa pesan error dan laporan pengujian.
pause
exit /b %AMOR_DEMO_EXIT%
