# -*- coding: utf-8 -*-
"""本機筆記本 HTTP 服務（網頁版與桌面版共用）。"""

from __future__ import annotations

import base64
import http.server
import json
import mimetypes
import socket
import socketserver
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from notes_config import load_config, public_config, save_config
from notes_llm import ask_notes_agent
from notes_store import (
    add_note,
    append_to_note,
    file_path,
    image_path,
    load_store,
    resource_root,
    save_file_bytes,
    save_image_bytes,
    save_store,
)

DEFAULT_PORT = 8765
PORT_TRY_COUNT = 10
SERVER_VERSION = 7


def app_dir() -> Path:
    return resource_root() / "notes-app"


class ReusableTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def make_handler(static_dir: Path) -> type[http.server.SimpleHTTPRequestHandler]:
    class NotesHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(static_dir), **kwargs)

        def log_message(self, format, *args):
            pass

        def _send_json(self, status: int, payload: dict) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> dict:
            length = int(self.headers.get("Content-Length", 0))
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            return json.loads(raw.decode("utf-8"))

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, PUT, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Max-Age", "86400")
            self.end_headers()

        def _send_bytes(
            self,
            status: int,
            data: bytes,
            content_type: str,
            *,
            inline_name: str | None = None,
        ) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Cache-Control", "public, max-age=86400")
            if inline_name:
                safe = Path(inline_name).name.replace('"', "")
                self.send_header(
                    "Content-Disposition",
                    f'inline; filename="{safe}"',
                )
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path == "/api/store":
                store = load_store()
                params = parse_qs(parsed.query)
                since = int(params.get("since", ["-1"])[0])
                if since >= 0 and store["revision"] <= since:
                    self._send_json(200, {"unchanged": True, "revision": store["revision"]})
                else:
                    self._send_json(200, store)
                return
            if parsed.path == "/api/health":
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "version": SERVER_VERSION,
                        "images": True,
                        "files": True,
                        "folders": True,
                        "agent": True,
                    },
                )
                return
            if parsed.path == "/api/config":
                self._send_json(200, public_config())
                return
            if parsed.path.startswith("/api/images/"):
                filename = unquote(parsed.path[len("/api/images/") :])
                try:
                    path = image_path(filename)
                    mime, _ = mimetypes.guess_type(str(path))
                    data = path.read_bytes()
                    self._send_bytes(200, data, mime or "application/octet-stream")
                except FileNotFoundError:
                    self.send_error(404)
                return
            if parsed.path.startswith("/api/files/"):
                filename = unquote(parsed.path[len("/api/files/") :])
                try:
                    path = file_path(filename)
                    mime, _ = mimetypes.guess_type(str(path))
                    data = path.read_bytes()
                    self._send_bytes(
                        200,
                        data,
                        mime or "application/pdf",
                        inline_name=path.name,
                    )
                except FileNotFoundError:
                    self.send_error(404)
                return

            # HTML / JS / CSS 不快取，避免介面改版後還看到舊畫面
            if parsed.path in ("/", "/index.html", "/app.js", "/styles.css") or parsed.path.endswith(
                (".html", ".js", ".css")
            ):
                rel = "index.html" if parsed.path in ("/", "") else unquote(parsed.path.lstrip("/"))
                file_path_static = (static_dir / rel).resolve()
                try:
                    file_path_static.relative_to(static_dir.resolve())
                except ValueError:
                    self.send_error(403)
                    return
                if not file_path_static.is_file():
                    self.send_error(404)
                    return
                data = file_path_static.read_bytes()
                mime, _ = mimetypes.guess_type(str(file_path_static))
                self.send_response(200)
                self.send_header("Content-Type", mime or "application/octet-stream")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store, max-age=0")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(data)
                return

            return super().do_GET()

        def do_PUT(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path == "/api/config":
                try:
                    payload = self._read_json()
                    cfg = save_config(payload)
                    self._send_json(200, public_config(cfg))
                except Exception as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            if parsed.path != "/api/store":
                self.send_error(404)
                return
            try:
                payload = self._read_json()
                payload_store: dict = {
                    "activeId": payload.get("activeId"),
                    "notes": payload.get("notes", []),
                }
                if "folders" in payload:
                    payload_store["folders"] = payload.get("folders") or []
                if "activeFolderId" in payload:
                    payload_store["activeFolderId"] = payload.get("activeFolderId")
                store = save_store(payload_store)
                self._send_json(200, store)
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            try:
                if parsed.path == "/api/images":
                    payload = self._read_json()
                    raw = payload.get("data") or ""
                    mime = payload.get("mime") or "image/png"
                    data = base64.b64decode(raw)
                    filename = save_image_bytes(data, mime)
                    self._send_json(
                        201,
                        {"filename": filename, "url": f"/api/images/{filename}"},
                    )
                    return

                if parsed.path == "/api/files":
                    payload = self._read_json()
                    raw = payload.get("data") or ""
                    mime = payload.get("mime") or "application/pdf"
                    original_name = payload.get("name") or ""
                    data = base64.b64decode(raw)
                    filename = save_file_bytes(
                        data, mime, original_name=original_name
                    )
                    self._send_json(
                        201,
                        {
                            "filename": filename,
                            "url": f"/api/files/{filename}",
                            "name": Path(original_name).name if original_name else filename,
                        },
                    )
                    return

                payload = self._read_json()
                if parsed.path == "/api/chat":
                    result = ask_notes_agent(
                        question=payload.get("message") or payload.get("question") or "",
                        history=payload.get("history") or [],
                    )
                    self._send_json(200, result)
                    return
                if parsed.path == "/api/notes":
                    note = add_note(
                        title=payload.get("title") or "無標題",
                        text=payload.get("text") or "",
                        blocks=payload.get("blocks"),
                        source=payload.get("source") or "ai",
                        set_active=bool(payload.get("setActive")),
                    )
                    created = note["notes"][0]
                    self._send_json(201, {"store": note, "note": created})
                    return
                if parsed.path == "/api/notes/append":
                    store = append_to_note(
                        title_query=payload.get("title") or "",
                        text=payload.get("text") or "",
                        source=payload.get("source") or "ai",
                    )
                    self._send_json(200, {"store": store})
                    return
                self.send_error(404)
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})

    return NotesHandler


def get_server_health(port: int) -> dict | None:
    url = f"http://127.0.0.1:{port}/api/health"
    try:
        with urllib.request.urlopen(url, timeout=2) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError):
        return None


def find_pid_on_port(port: int) -> int | None:
    result = subprocess.run(
        ["netstat", "-ano"],
        capture_output=True,
        text=True,
        check=False,
    )
    for line in result.stdout.splitlines():
        if f":{port}" not in line or "LISTENING" not in line:
            continue
        parts = line.split()
        if not parts:
            continue
        try:
            return int(parts[-1])
        except ValueError:
            continue
    return None


def kill_process_on_port(port: int) -> bool:
    pid = find_pid_on_port(port)
    if not pid:
        return False
    subprocess.run(["taskkill", "/PID", str(pid), "/F"], check=False)
    time.sleep(0.6)
    return True


def server_supports_images(port: int) -> bool:
    """舊名稱保留：實際上檢查目前所需媒體功能（圖片 + 檔案）。"""
    return server_is_current(port)


def server_is_current(port: int) -> bool:
    health = get_server_health(port)
    if not health:
        return False
    if int(health.get("version") or 0) >= SERVER_VERSION:
        return True
    # 舊版相容：至少要有媒體；AI agent 需要 version >= 5
    return False


def is_notes_server_running(port: int) -> bool:
    url = f"http://127.0.0.1:{port}/api/store"
    try:
        with urllib.request.urlopen(url, timeout=2) as resp:
            return resp.status == 200
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def is_port_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind(("", port))
            return True
        except OSError:
            return False


def pick_port() -> int | None:
    if is_notes_server_running(DEFAULT_PORT):
        return None

    for port in range(DEFAULT_PORT, DEFAULT_PORT + PORT_TRY_COUNT):
        if is_port_free(port):
            return port
    return None


def resolve_listen_port(*, restart_old: bool = True) -> int:
    """決定要監聽的連接埠。若已有可用 server，回傳 DEFAULT_PORT 並由呼叫端判斷是否重用。"""
    if is_notes_server_running(DEFAULT_PORT):
        if server_is_current(DEFAULT_PORT):
            return DEFAULT_PORT
        if restart_old:
            kill_process_on_port(DEFAULT_PORT)
        else:
            return DEFAULT_PORT

    port = pick_port()
    if port is None and not is_port_free(DEFAULT_PORT):
        if restart_old:
            kill_process_on_port(DEFAULT_PORT)
        port = DEFAULT_PORT if is_port_free(DEFAULT_PORT) else pick_port()

    if port is None:
        raise RuntimeError(
            f"無法啟動筆記本：連接埠被佔用。請關閉佔用 {DEFAULT_PORT} 的程式。"
        )
    return port


def create_server(port: int, static_dir: Path | None = None) -> ReusableTCPServer:
    directory = static_dir or app_dir()
    if not directory.is_dir():
        raise FileNotFoundError(f"找不到筆記本目錄：{directory}")
    handler = make_handler(directory)
    return ReusableTCPServer(("", port), handler)


def start_server_thread(
    port: int,
    static_dir: Path | None = None,
) -> tuple[ReusableTCPServer, threading.Thread]:
    httpd = create_server(port, static_dir)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, thread


def wait_until_ready(port: int, timeout: float = 5.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if is_notes_server_running(port):
            return True
        time.sleep(0.05)
    return False


def notes_url(port: int) -> str:
    return f"http://127.0.0.1:{port}"
