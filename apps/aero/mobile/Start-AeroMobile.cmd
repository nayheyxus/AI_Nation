@echo off
rem AI NATION - Aero Mobile R0 gateway (loopback 127.0.0.1:8870). Ctrl+C to stop.
cd /d "%~dp0"
node gateway\server.js %*
pause
