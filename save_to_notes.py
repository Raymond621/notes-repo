#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把文字寫入共用筆記本（給 AI 或你自己在終端機使用）。"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from notes_store import add_note, append_to_note, load_store

ROOT = Path(__file__).resolve().parent


def main() -> int:
    parser = argparse.ArgumentParser(description="寫入共用筆記本")
    parser.add_argument("--title", help="筆記標題")
    parser.add_argument("--text", help="筆記內容文字")
    parser.add_argument("--file", help="從檔案讀取內容")
    parser.add_argument("--append", action="store_true", help="追加到同名筆記（模糊比對標題）")
    parser.add_argument("--folder", help="資料夾名稱（不存在會自動建立，例如：工作用）")
    parser.add_argument("--list", action="store_true", help="列出所有筆記標題")
    args = parser.parse_args()

    if args.list:
        store = load_store()
        if not store["notes"]:
            print("（尚無筆記）")
            return 0
        folders = {f["id"]: f["name"] for f in store.get("folders", [])}
        for note in store["notes"]:
            folder_name = folders.get(note.get("folderId") or "", "未分類")
            print(f"- [{folder_name}] {note['title'] or '無標題'}  [{note['id'][:8]}…]")
        return 0

    if not args.title:
        print("請提供 --title", file=sys.stderr)
        return 1

    text = args.text or ""
    if args.file:
        text = Path(args.file).read_text(encoding="utf-8")

    if not text.strip():
        print("請提供 --text 或 --file", file=sys.stderr)
        return 1

    if args.append:
        store = append_to_note(args.title, text, source="ai")
    else:
        store = add_note(
            args.title,
            text,
            source="ai",
            set_active=True,
            folder=args.folder,
        )

    folder_msg = f"（資料夾：{args.folder}）" if args.folder and not args.append else ""
    print(f"已寫入筆記：{args.title}{folder_msg}")
    print(f"資料檔：{ROOT / 'notes-data' / 'store.json'}")
    print(f"版本：{store['revision']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
