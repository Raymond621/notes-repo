# -*- mode: python ; coding: utf-8 -*-


a = Analysis(
    ['notes_desktop.py'],
    pathex=[],
    binaries=[],
    datas=[('notes-app', 'notes-app'), ('assets\\app.ico', 'assets')],
    hiddenimports=['notes_store', 'notes_server', 'notes_config', 'notes_llm'],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='NotesDesktop',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=['assets\\app.ico'],
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name='NotesDesktop',
)
