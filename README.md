# 共用筆記本（Notes）

本機筆記應用：瀏覽器／桌面視窗共用同一份 `notes-data/`。

這個倉庫只提供**程式框架**。你自己的筆記、圖片、PDF、API Key **不會**進 Git，clone 下來會是空白筆記本。

## 快速開始

### 瀏覽器版

```bat
start_notes.bat
```

或：

```bat
python start_notes.py
```

開啟後網址：`http://127.0.0.1:8765`

第一次啟動會自動建立空白的 `notes-data/store.json`。

### 桌面獨立視窗

```bat
pip install -r requirements-desktop.txt
start_notes_desktop.bat
```

### 指令列寫入

```bat
python save_to_notes.py --title "標題" --text "內容"
python save_to_notes.py --title "標題" --folder "工作用" --text "內容"
python save_to_notes.py --list
```

## 本機 AI 助手（選用）

沒有本機 `llm-config.json` 時，介面不會出現右側 AI 側欄。

若要啟用：複製 `llm-config.example.json` 為 `llm-config.json`，填入自己的 API 設定。該檔已在 `.gitignore`，不會被提交。

## 目錄說明

| 路徑 | 說明 |
|------|------|
| `notes-app/` | 前端（HTML / CSS / JS） |
| `notes-data/` | 本機筆記（`store.json`、圖片、PDF；不進 Git） |
| `notes_store.py` | 資料讀寫與區塊格式 |
| `notes_server.py` | 本機 HTTP API |
| `notes_config.py` / `notes_llm.py` | AI 助手設定與呼叫 |
| `llm-config.example.json` | API 設定範例（不含真實金鑰） |
| `notes_desktop.py` | 桌面視窗（pywebview） |
| `save_to_notes.py` | 指令列寫入筆記 |
| `.cursor/rules/shared-notes.mdc` | Cursor AI 協作規則 |

## 打包 exe

```bat
build_notes_exe.bat
```

產出在 `dist\NotesDesktop\`。執行時請讓 `notes-data` 與 exe 同層或放在可被找到的上層目錄。

### 更換桌面圖示

1. 準備一個 `.ico` 檔（建議含 16／32／48／256 多尺寸）
2. 覆蓋 `assets\app.ico`（可先看 `assets\app.png` 預覽）
3. 再執行一次 `build_notes_exe.bat`

## Git 注意

這個倉庫只放框架，下列內容**不會**提交：

- `notes-data/store.json`（你的筆記）
- `notes-data/images/`、`notes-data/files/`（圖片與 PDF）
- `llm-config.json`（API Key 與模型網址）
- `build/`、`dist/`、`__pycache__/`
