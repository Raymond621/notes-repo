@echo off
cd /d "%~dp0"
python notes_desktop.py
if errorlevel 1 pause
