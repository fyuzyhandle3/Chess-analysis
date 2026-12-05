@echo off
rem Starts a local server for the site and opens it in the browser. Close this window to stop.
cd /d "%~dp0"
start "" http://localhost:8000
rem "py" is the Python launcher; plain "python" may be the Microsoft Store stub on Windows
py -m http.server 8000
pause
