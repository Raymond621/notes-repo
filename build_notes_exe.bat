@echo off
cd /d "%~dp0"
echo Installing desktop dependencies...
python -m pip install -r requirements-desktop.txt
if errorlevel 1 (
  echo pip install failed.
  pause
  exit /b 1
)

if not exist "assets\app.ico" (
  echo Missing assets\app.ico
  echo Put your icon at assets\app.ico then run again.
  pause
  exit /b 1
)

echo Building NotesDesktop.exe ...
python -m PyInstaller --noconfirm --clean ^
  --windowed ^
  --name NotesDesktop ^
  --icon "assets\app.ico" ^
  --add-data "notes-app;notes-app" ^
  --add-data "assets\app.ico;assets" ^
  --hidden-import notes_store ^
  --hidden-import notes_server ^
  --hidden-import notes_config ^
  --hidden-import notes_llm ^
  notes_desktop.py

if errorlevel 1 (
  echo Build failed.
  pause
  exit /b 1
)

echo.
echo Done. Output: dist\NotesDesktop\NotesDesktop.exe
echo Icon: assets\app.ico
echo Put or keep notes-data next to the exe (same folder as NotesDesktop.exe)
echo or run the exe from this project folder so it shares notes-data with AI.
echo.
pause
