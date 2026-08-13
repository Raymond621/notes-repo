#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""筆記本獨立視窗（pywebview + 本機 API）。"""

from __future__ import annotations

import sys
from pathlib import Path

from notes_server import (
    DEFAULT_PORT,
    app_dir,
    is_notes_server_running,
    notes_url,
    resolve_listen_port,
    server_supports_images,
    start_server_thread,
    wait_until_ready,
)
from notes_store import STORE_PATH, data_root, resource_root


def resolve_window_icon() -> str | None:
    """優先用打包進去的 assets/app.ico，其次開發目錄。"""
    candidates = [
        resource_root() / "assets" / "app.ico",
        data_root() / "assets" / "app.ico",
        Path(__file__).resolve().parent / "assets" / "app.ico",
    ]
    for path in candidates:
        if path.is_file():
            return str(path)
    return None


def main() -> int:
    try:
        import webview
    except ImportError:
        print("尚未安裝 pywebview。請先執行：", file=sys.stderr)
        print("  pip install -r requirements-desktop.txt", file=sys.stderr)
        return 1

    static = app_dir()
    if not static.is_dir():
        print(f"找不到筆記本目錄：{static}", file=sys.stderr)
        return 1

    owns_server = False
    httpd = None

    if is_notes_server_running(DEFAULT_PORT) and server_supports_images(DEFAULT_PORT):
        # 重用既有網頁版 server，避免兩份服務搶同一份資料
        port = DEFAULT_PORT
        print(f"連線既有筆記本服務：{notes_url(port)}")
    else:
        try:
            port = resolve_listen_port(restart_old=True)
        except RuntimeError as exc:
            print(str(exc), file=sys.stderr)
            return 1

        if is_notes_server_running(port) and server_supports_images(port):
            print(f"連線既有筆記本服務：{notes_url(port)}")
        else:
            httpd, _thread = start_server_thread(port, static)
            owns_server = True
            if not wait_until_ready(port):
                print("筆記本服務啟動逾時。", file=sys.stderr)
                httpd.shutdown()
                return 1
            print(f"已啟動本機服務：{notes_url(port)}")
            print(f"資料：{STORE_PATH}")

    url = notes_url(port)
    window_kwargs = {
        "title": "我的筆記本",
        "url": url,
        "width": 1280,
        "height": 840,
        "min_size": (900, 600),
    }
    icon = resolve_window_icon()
    if icon:
        # pywebview 各後端支援度不同；有支援就套用，沒支援也不影響啟動
        window_kwargs["icon"] = icon

    try:
        webview.create_window(**window_kwargs)
    except TypeError:
        window_kwargs.pop("icon", None)
        webview.create_window(**window_kwargs)

    try:
        webview.start()
    finally:
        if owns_server and httpd is not None:
            httpd.shutdown()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
