@echo off
chcp 65001 >nul
cd /d %~dp0
set WB_HOST=0.0.0.0
set PYTHONIOENCODING=utf-8
python server.py
pause
