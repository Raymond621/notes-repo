# -*- coding: utf-8 -*-
"""共用筆記儲存：網頁筆記本與 AI 腳本讀寫同一份資料。"""

from __future__ import annotations

import json
import sys
import time
import uuid
from pathlib import Path
from typing import Any


def data_root() -> Path:
    """筆記資料目錄所在根：開發時為專案根；打包成 exe 時優先找既有 notes-data。"""
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        for candidate in (exe_dir, exe_dir.parent, exe_dir.parent.parent):
            if (candidate / "notes-data").is_dir():
                return candidate
        return exe_dir
    return Path(__file__).resolve().parent


def resource_root() -> Path:
    """靜態資源根（notes-app）：開發時為專案根；exe 時為 PyInstaller 暫存目錄。"""
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent))
    return Path(__file__).resolve().parent


# 模組載入時解析一次；exe 與開發模式路徑不同
ROOT = data_root()
DATA_DIR = ROOT / "notes-data"
STORE_PATH = DATA_DIR / "store.json"
IMAGES_DIR = DATA_DIR / "images"
FILES_DIR = DATA_DIR / "files"
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_FILE_BYTES = 50 * 1024 * 1024

MIME_EXT = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "image/bmp": ".bmp",
}

FILE_MIME_EXT = {
    "application/pdf": ".pdf",
}

DEFAULT_STORE: dict[str, Any] = {
    "revision": 0,
    "activeId": None,
    "activeFolderId": "all",
    "folders": [],
    "notes": [],
}


def _ensure_data_dir() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)


def _normalize_block(block: dict[str, Any]) -> dict[str, Any]:
    block_type = block.get("type") or "paragraph"
    if block_type in ("image", "pdf"):
        return {
            "id": block.get("id") or str(uuid.uuid4()),
            "type": block_type,
            "content": block.get("content") or "",
            "checked": False,
            "alt": block.get("alt") or "",
        }
    return {
        "id": block.get("id") or str(uuid.uuid4()),
        "type": block_type,
        "content": block.get("content") or "",
        "checked": bool(block.get("checked", False)),
        "alt": block.get("alt") or "",
    }


def _normalize_folder(folder: dict[str, Any]) -> dict[str, Any]:
    ts = int(folder.get("createdAt") or time.time() * 1000)
    return {
        "id": folder.get("id") or str(uuid.uuid4()),
        "name": (folder.get("name") or "").strip() or "未命名資料夾",
        "createdAt": ts,
    }


def _normalize_note(note: dict[str, Any]) -> dict[str, Any]:
    ts = int(note.get("updatedAt") or note.get("createdAt") or time.time() * 1000)
    blocks = note.get("blocks") or []
    if not blocks:
        blocks = [_normalize_block({"type": "paragraph", "content": ""})]
    folder_id = note.get("folderId")
    if folder_id in ("", "all", "uncategorized"):
        folder_id = None
    return {
        "id": note.get("id") or str(uuid.uuid4()),
        "title": note.get("title") or "",
        "blocks": [_normalize_block(b) for b in blocks],
        "folderId": folder_id or None,
        "createdAt": int(note.get("createdAt") or ts),
        "updatedAt": int(note.get("updatedAt") or ts),
        "source": note.get("source") or "user",
    }


def save_image_bytes(data: bytes, mime: str = "image/png") -> str:
    """儲存圖片到 notes-data/images/，回傳檔名。"""
    if len(data) > MAX_IMAGE_BYTES:
        raise ValueError(f"圖片太大（上限 {MAX_IMAGE_BYTES // (1024 * 1024)}MB）")
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    ext = MIME_EXT.get((mime or "").lower(), ".png")
    filename = f"{uuid.uuid4()}{ext}"
    (IMAGES_DIR / filename).write_bytes(data)
    return filename


def image_path(filename: str) -> Path:
    safe = Path(filename).name
    path = IMAGES_DIR / safe
    if not path.is_file():
        raise FileNotFoundError(safe)
    return path


def save_file_bytes(
    data: bytes,
    mime: str = "application/pdf",
    *,
    original_name: str = "",
) -> str:
    """儲存附件到 notes-data/files/，回傳檔名。"""
    if len(data) > MAX_FILE_BYTES:
        raise ValueError(f"檔案太大（上限 {MAX_FILE_BYTES // (1024 * 1024)}MB）")
    mime_l = (mime or "").lower()
    if mime_l not in FILE_MIME_EXT and not (original_name or "").lower().endswith(".pdf"):
        raise ValueError("目前僅支援 PDF 檔案")
    # 簡易 PDF 魔術位元組檢查，避免誤存非 PDF
    if not data.startswith(b"%PDF"):
        raise ValueError("檔案內容不是有效的 PDF")
    FILES_DIR.mkdir(parents=True, exist_ok=True)
    ext = FILE_MIME_EXT.get(mime_l, ".pdf")
    filename = f"{uuid.uuid4()}{ext}"
    (FILES_DIR / filename).write_bytes(data)
    return filename


def file_path(filename: str) -> Path:
    safe = Path(filename).name
    path = FILES_DIR / safe
    if not path.is_file():
        raise FileNotFoundError(safe)
    return path


def load_store() -> dict[str, Any]:
    _ensure_data_dir()
    if not STORE_PATH.exists():
        return dict(DEFAULT_STORE)
    try:
        data = json.loads(STORE_PATH.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return dict(DEFAULT_STORE)

    notes = [_normalize_note(n) for n in data.get("notes", [])]
    folders = [_normalize_folder(f) for f in data.get("folders", [])]
    folder_ids = {f["id"] for f in folders}
    for note in notes:
        if note.get("folderId") and note["folderId"] not in folder_ids:
            note["folderId"] = None

    active_folder = data.get("activeFolderId", "all")
    if active_folder not in ("all", "uncategorized", None) and active_folder not in folder_ids:
        active_folder = "all"

    return {
        "revision": int(data.get("revision", 0)),
        "activeId": data.get("activeId"),
        "activeFolderId": active_folder or "all",
        "folders": folders,
        "notes": notes,
    }


def save_store(store: dict[str, Any], bump_revision: bool = True) -> dict[str, Any]:
    _ensure_data_dir()
    current = load_store()
    revision = int(current.get("revision", 0))
    if bump_revision:
        revision += 1

    # 舊版前端未送 folders 時，保留既有分類，避免被蓋掉
    if "folders" in store:
        folders = [_normalize_folder(f) for f in store.get("folders") or []]
    else:
        folders = [_normalize_folder(f) for f in current.get("folders", [])]

    folder_ids = {f["id"] for f in folders}
    notes = [_normalize_note(n) for n in store.get("notes", [])]
    for note in notes:
        if note.get("folderId") and note["folderId"] not in folder_ids:
            note["folderId"] = None

    if "activeFolderId" in store:
        active_folder = store.get("activeFolderId") or "all"
    else:
        active_folder = current.get("activeFolderId") or "all"
    if active_folder not in ("all", "uncategorized") and active_folder not in folder_ids:
        active_folder = "all"

    normalized = {
        "revision": revision,
        "activeId": store.get("activeId"),
        "activeFolderId": active_folder,
        "folders": folders,
        "notes": notes,
    }
    STORE_PATH.write_text(
        json.dumps(normalized, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return normalized


def find_or_create_folder(name: str) -> dict[str, Any]:
    """依名稱找資料夾；找不到就新建。回傳更新後的 store。"""
    store = load_store()
    q = name.strip().lower()
    for folder in store["folders"]:
        if (folder.get("name") or "").strip().lower() == q:
            return store
    folder = _normalize_folder({"name": name.strip(), "createdAt": int(time.time() * 1000)})
    store["folders"].append(folder)
    return save_store(store)


def resolve_folder_id(folder_name: str | None) -> str | None:
    if not folder_name or not folder_name.strip():
        return None
    store = find_or_create_folder(folder_name.strip())
    q = folder_name.strip().lower()
    for folder in store["folders"]:
        if (folder.get("name") or "").strip().lower() == q:
            return folder["id"]
    return None


def text_to_blocks(text: str) -> list[dict[str, Any]]:
    """把純文字或簡單條列轉成筆記區塊（不需使用者懂 Markdown）。"""
    blocks: list[dict[str, Any]] = []
    for raw_line in text.splitlines():
        line = raw_line.rstrip()
        if not line.strip():
            continue

        stripped = line.strip()
        block_type = "paragraph"
        content = stripped
        checked = False

        if stripped.startswith("### "):
            block_type, content = "h3", stripped[4:].strip()
        elif stripped.startswith("## "):
            block_type, content = "h2", stripped[3:].strip()
        elif stripped.startswith("# "):
            block_type, content = "h1", stripped[2:].strip()
        elif stripped.startswith(("- [x] ", "- [X] ", "* [x] ", "* [X] ", "• [x] ", "• [X] ")):
            block_type, content, checked = "todo", stripped[6:].strip(), True
        elif stripped.startswith(("- [ ] ", "* [ ] ", "• [ ] ")):
            block_type, content, checked = "todo", stripped[6:].strip(), False
        elif stripped.startswith("[x] ") or stripped.startswith("[X] "):
            block_type, content, checked = "todo", stripped[4:].strip(), True
        elif stripped.startswith("[ ] "):
            block_type, content, checked = "todo", stripped[4:].strip(), False
        elif stripped.startswith(("- ", "• ", "* ")):
            block_type, content = "bullet", stripped[2:].strip()
        elif len(stripped) > 2 and stripped[0].isdigit() and stripped[1:3] == ". ":
            block_type, content = "numbered", stripped[3:].strip()

        blocks.append(_normalize_block({"type": block_type, "content": content, "checked": checked}))

    if not blocks:
        blocks = [_normalize_block({"type": "paragraph", "content": ""})]
    return blocks


def add_note(
    title: str,
    text: str = "",
    *,
    blocks: list[dict[str, Any]] | None = None,
    source: str = "ai",
    set_active: bool = False,
    folder: str | None = None,
    folder_id: str | None = None,
) -> dict[str, Any]:
    resolved_folder_id = folder_id
    if resolved_folder_id is None and folder:
        resolved_folder_id = resolve_folder_id(folder)
    store = load_store()
    ts = int(time.time() * 1000)
    note = _normalize_note(
        {
            "id": str(uuid.uuid4()),
            "title": title,
            "blocks": blocks if blocks is not None else text_to_blocks(text),
            "folderId": resolved_folder_id,
            "createdAt": ts,
            "updatedAt": ts,
            "source": source,
        }
    )
    store["notes"].insert(0, note)
    if set_active:
        store["activeId"] = note["id"]
        if resolved_folder_id:
            store["activeFolderId"] = resolved_folder_id
    return save_store(store)


def append_to_note(title_query: str, text: str, *, source: str = "ai") -> dict[str, Any]:
    store = load_store()
    q = title_query.strip().lower()
    note = next((n for n in store["notes"] if q in (n.get("title") or "").lower()), None)
    if note is None:
        return add_note(title_query, text, source=source)

    new_blocks = text_to_blocks(text)
    if note["blocks"] and note["blocks"][-1].get("content", "").strip():
        note["blocks"].append(_normalize_block({"type": "paragraph", "content": ""}))
    note["blocks"].extend(new_blocks)
    note["updatedAt"] = int(time.time() * 1000)
    note["source"] = source
    return save_store(store)


def update_note(note_id: str, *, title: str | None = None, text: str | None = None, blocks: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    store = load_store()
    note = next((n for n in store["notes"] if n["id"] == note_id), None)
    if note is None:
        raise ValueError(f"找不到筆記：{note_id}")

    if title is not None:
        note["title"] = title
    if blocks is not None:
        note["blocks"] = [_normalize_block(b) for b in blocks]
    elif text is not None:
        note["blocks"] = text_to_blocks(text)
    note["updatedAt"] = int(time.time() * 1000)
    return save_store(store)
