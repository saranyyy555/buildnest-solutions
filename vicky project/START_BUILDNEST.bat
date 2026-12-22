@echo off
title Buildnest Solutions Server
cd /d "%~dp0"
echo Starting Buildnest Solutions Server...
start "" "http://127.0.0.1:3000"
node server.js
pause
