@echo off
rem AI NATION - Aero Mobile R0 LOCAL PREVIEW: loopback requests accepted WITHOUT a tailnet identity.
rem For trying the app in a desktop browser on X1 only. Close this before enabling remote access.
cd /d "%~dp0"
node gateway\server.js --local-preview %*
pause
