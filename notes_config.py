# -*- coding: utf-8 -*-
"""筆記本 AI 助手設定（OpenAI 相容 API）。"""

from __future__ import annotations

import json
from typing import Any

from notes_store import data_root

CONFIG_PATH = data_root() / "llm-config.json"

DEFAULT_CONFIG: dict[str, Any] = {
    "apiBaseUrl": "https://api.openai.com/v1",
    "apiKey": "",
    "model": "gpt-4o-mini",
    "enabled": False,
    "temperature": 0.3,
    "maxContextChars": 12000,
    "timeoutSec": 180,
    # auto=筆記+一般知識；notes=只依筆記；general=一般問答（少帶筆記）
    "agentMode": "auto",
}


def ensure_example_config() -> None:
    """在專案根目錄放一份範例（不含真實金鑰）。"""
    example = data_root() / "llm-config.example.json"
    if example.exists():
        return
    payload = {
        **DEFAULT_CONFIG,
        "apiKey": "請填入你的 API Key（本機 Ollama 可留空）",
        "_comment": (
            "複製此檔為 llm-config.json 後填入真實設定。"
            "也可在筆記本右側「AI 助手」→「設定」填寫。"
            "apiBaseUrl 需含 /v1，例如 https://api.openai.com/v1 "
            "或 http://127.0.0.1:11434/v1（Ollama）。"
        ),
    }
    example.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _normalize(data: dict[str, Any]) -> dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    for key in DEFAULT_CONFIG:
        if key in data:
            cfg[key] = data[key]
    cfg["apiBaseUrl"] = str(cfg.get("apiBaseUrl") or DEFAULT_CONFIG["apiBaseUrl"]).rstrip("/")
    cfg["apiKey"] = str(cfg.get("apiKey") or "")
    cfg["model"] = str(cfg.get("model") or DEFAULT_CONFIG["model"]).strip()
    cfg["enabled"] = bool(cfg.get("enabled", True))
    try:
        cfg["temperature"] = float(cfg.get("temperature", 0.3))
    except (TypeError, ValueError):
        cfg["temperature"] = 0.3
    try:
        cfg["maxContextChars"] = max(2000, int(cfg.get("maxContextChars", 12000)))
    except (TypeError, ValueError):
        cfg["maxContextChars"] = 12000
    try:
        cfg["timeoutSec"] = max(30, int(cfg.get("timeoutSec", 180)))
    except (TypeError, ValueError):
        cfg["timeoutSec"] = 180
    mode = str(cfg.get("agentMode") or "auto").strip().lower()
    if mode not in ("auto", "notes", "general"):
        mode = "auto"
    cfg["agentMode"] = mode
    return cfg


def load_config() -> dict[str, Any]:
    ensure_example_config()
    if not CONFIG_PATH.exists():
        return dict(DEFAULT_CONFIG)
    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return dict(DEFAULT_CONFIG)
    return _normalize(data)


def save_config(payload: dict[str, Any]) -> dict[str, Any]:
    previous = load_config()
    merged = dict(previous)

    for key in DEFAULT_CONFIG:
        if key == "apiKey":
            continue
        if key in payload:
            merged[key] = payload[key]

    if "apiKey" in payload:
        incoming = str(payload.get("apiKey") or "").strip()
        # 前端遮罩或空白：保留原金鑰
        if incoming and incoming != "••••••••":
            merged["apiKey"] = incoming

    normalized = _normalize(merged)
    CONFIG_PATH.write_text(json.dumps(normalized, ensure_ascii=False, indent=2), encoding="utf-8")
    return normalized


def public_config(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """回給前端的設定（API Key 遮罩）。"""
    data = dict(cfg or load_config())
    key = str(data.get("apiKey") or "")
    data["apiKeySet"] = bool(key.strip())
    data["apiKey"] = "••••••••" if key.strip() else ""
    data["configExists"] = CONFIG_PATH.exists()
    data["configPath"] = "llm-config.json"
    return data


def config_ready(cfg: dict[str, Any] | None = None) -> tuple[bool, str]:
    data = cfg or load_config()
    if not data.get("enabled", True):
        return False, "AI 助手已停用，請在設定中開啟"
    base = str(data.get("apiBaseUrl") or "").strip()
    if not base:
        return False, "請填寫 API Base URL"
    if not str(data.get("model") or "").strip():
        return False, "請填寫 Model 名稱"
    key = str(data.get("apiKey") or "").strip()
    # 常見雲端服務需要 Key；本機 Ollama / 127.0.0.1 允許空白
    needs_key = "openai.com" in base or "api.anthropic" in base or "deepseek.com" in base
    local = "127.0.0.1" in base or "localhost" in base
    if needs_key and not key and not local:
        return False, "請填寫 API Key（右側 AI 助手 → 設定）"
    return True, ""

