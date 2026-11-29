@echo off
cd /d "%~dp0"
echo Starting the guitar teacher test page...
start "" http://localhost:8000/web/follow.html
where node >nul 2>nul && (node tools\serve.js) || (python -m http.server 8000)
pause
