@echo off
cd /d "%~dp0"
echo Starting Khusela (build 6) on http://localhost:8090 ...
start "" http://localhost:8090/
python server.py
if errorlevel 1 py server.py
pause
