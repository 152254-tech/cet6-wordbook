@echo off
chcp 65001 >nul
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
where python >nul 2>nul
if errorlevel 1 (
  py -3 "%~dp0取词助手.py"
) else (
  python "%~dp0取词助手.py"
)
if errorlevel 1 pause
