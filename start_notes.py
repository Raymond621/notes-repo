#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""啟動本機筆記本（靜態頁面 + 共用 API，瀏覽器開啟）。"""

from __future__ import annotations

import sys
import webbrowser

from notes_server import (
    DEFAULT_PORT,
    app_dir,
    create_server,
    is_notes_server_running,
    notes_url,
    resolve_listen_port,
    server_supports_images,
)
from notes_store import FILES_DIR, IMAGES_DIR, STORE_PATH


def main() -> None:
    static = app_dir()
    if not static.is_dir():
        raise SystemExit(f"找不到筆記本目錄：{static}")

    if is_notes_server_running(DEFAULT_PORT) and server_supports_images(DEFAULT_PORT):
        url = notes_url(DEFAULT_PORT)
        print("=" * 48)
        print("  筆記本已在執行中（未重複啟動）")
        print(f"  網址：{url}")
        print("  若要關閉，請關掉先前啟動的黑色命令視窗")
        print("=" * 48)
        webbrowser.open(url)
        return

    try:
        port = resolve_listen_port(restart_old=True)
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        print(f'  netstat -ano | findstr ":{DEFAULT_PORT}"', file=sys.stderr)
        print("  taskkill /PID <PID> /F", file=sys.stderr)
        raise SystemExit(1)

    # 若 resolve 後發現仍是既有可用 server（理論上上面已處理）
    if is_notes_server_running(port) and server_supports_images(port):
        url = notes_url(port)
        webbrowser.open(url)
        return

    url = notes_url(port)
    with create_server(port, static) as httpd:
        print("=" * 48)
        print("  筆記本已啟動（你與 AI 共用同一份資料）")
        print(f"  網址：{url}")
        print(f"  資料：{STORE_PATH}")
        print(f"  圖片：{IMAGES_DIR}")
        print(f"  檔案：{FILES_DIR}")
        print("  關閉此視窗即可停止服務")
        print("=" * 48)
        webbrowser.open(url)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n已停止。")


if __name__ == "__main__":
    main()
