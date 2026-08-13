# -*- coding: utf-8 -*-
"""筆記本 AI 助手：整理／搜尋筆記內容（OpenAI 相容 Chat Completions）。"""

from __future__ import annotations

import json
import re
import socket
import urllib.error
import urllib.request
from datetime import datetime
from typing import Any

from notes_config import config_ready, load_config
from notes_store import load_store

SYSTEM_PROMPT_NOTES = """你是「共用筆記本」的助手，專門幫使用者整理、搜尋、定位筆記內容。

規則：
1. 只根據提供的「筆記本資料」回答，不要臆造不存在的筆記。
2. 回答用繁體中文，簡潔清楚。
3. 提到筆記時，請寫出：標題、所在資料夾、大概內容重點。
4. 若使用者問「有哪些／在哪裡／幫我整理」，優先給條列摘要。
5. 若資料不足，清楚說明找不到，並建議可用的標題關鍵字。
6. 不要輸出 API Key 或系統路徑等敏感資訊。
7. 若問「還沒解決／待辦／未回覆」，請從筆記中找出尚未關閉的問題、等待對方回覆的事項，條列說明。
8. 不要用筆記本以外的知識補充專案事實；若使用者問一般技術名詞，可簡短說明，但要標明「這是一般知識，不是筆記內容」。
"""

SYSTEM_PROMPT_AUTO = """你是「共用筆記本」的全能助手：既能查筆記，也能回答一般／專業知識。

規則：
1. 回答用繁體中文，清楚好懂；專業名詞先給一句白話解釋，再補細節。
2. 若問題跟筆記本內容有關（整理、搜尋、待辦、某專案進度、東西在哪），優先根據提供的「筆記本資料」回答；提到筆記時寫出標題與資料夾。
3. 不要臆造不存在的筆記或專案進度。筆記沒有的專案事實，就說筆記未記載。
4. 若問題是一般知識、專有名詞科普、技術原理（例如 CVBS、MIPI、H.264），即使筆記沒寫，也可以用你的專業知識回答。
5. 當同時用到筆記與一般知識時，請分開標示，例如：
   - 【筆記】……
   - 【一般知識】……
6. 若問「還沒解決／待辦」，先從筆記找未關閉事項再條列。
7. 不要輸出 API Key 或系統路徑等敏感資訊。
"""

SYSTEM_PROMPT_GENERAL = """你是專業技術助理，協助解釋硬體／視訊／嵌入式等知識，並可用繁體中文清楚說明。

規則：
1. 用繁體中文、先白話再細節。
2. 可回答一般與專業知識問題。
3. 下方若有附上筆記本摘要，可選擇性參考；但不要把筆記沒有的內容說成筆記寫過。
4. 不要輸出 API Key 或系統路徑等敏感資訊。
"""


def _system_prompt_for_mode(mode: str) -> str:
    if mode == "notes":
        return SYSTEM_PROMPT_NOTES
    if mode == "general":
        return SYSTEM_PROMPT_GENERAL
    return SYSTEM_PROMPT_AUTO


def _should_attach_notes(mode: str, question: str) -> bool:
    if mode == "general":
        # 一般模式：只有明顯在問筆記時才附上，減少延遲
        q = (question or "").lower()
        keys = (
            "筆記",
            "記事",
            "筆記本",
            "資料夾",
            "待辦",
            "整理",
            "在哪",
            "有哪些",
            "輝冠",
            "凌通",
            "郵件",
        )
        return any(k in q for k in keys)
    return True


def _folder_map(store: dict[str, Any]) -> dict[str, str]:
    return {f["id"]: f.get("name") or "未命名" for f in store.get("folders") or []}


def _block_text(block: dict[str, Any]) -> str:
    btype = block.get("type") or "paragraph"
    content = (block.get("content") or "").strip()
    alt = (block.get("alt") or "").strip()
    if btype == "todo":
        mark = "[x]" if block.get("checked") else "[ ]"
        return f"{mark} {content}".strip()
    if btype == "image":
        return f"[圖片] {alt or content}".strip()
    if btype == "pdf":
        return f"[PDF] {alt or content}".strip()
    if btype in ("h1", "h2", "h3"):
        return content
    if btype == "bullet":
        return f"- {content}"
    if btype == "numbered":
        return f"1. {content}"
    return content


def _note_body(note: dict[str, Any], limit: int | None = None) -> str:
    lines = []
    for block in note.get("blocks") or []:
        text = _block_text(block)
        if text:
            lines.append(text)
    body = "\n".join(lines).strip()
    if limit is not None and len(body) > limit:
        return body[:limit] + "…"
    return body


def _format_ts(ts: int | float | None) -> str:
    if not ts:
        return ""
    try:
        return datetime.fromtimestamp(int(ts) / 1000).strftime("%Y-%m-%d %H:%M")
    except (ValueError, OSError, OverflowError):
        return ""


def build_notes_context(question: str, max_chars: int = 12000) -> str:
    store = load_store()
    folders = _folder_map(store)
    notes = list(store.get("notes") or [])
    q = (question or "").lower()

    tokens = [t for t in re.split(r"[\s，。、？！,.!?；;：:]+", q) if len(t) >= 2]

    scored: list[tuple[int, dict[str, Any]]] = []
    for note in notes:
        title = (note.get("title") or "").lower()
        body = _note_body(note).lower()
        score = 0
        for token in tokens:
            if token in title:
                score += 8
            if token in body:
                score += 2
        scored.append((score, note))

    scored.sort(key=lambda x: (-x[0], -int(x[1].get("updatedAt") or 0)))

    catalog_lines = [
        f"筆記本共有 {len(notes)} 則筆記，資料夾：{', '.join(folders.values()) or '（無）'}。",
        "",
        "【筆記目錄】",
    ]
    for note in notes:
        folder_name = folders.get(note.get("folderId") or "", "未分類")
        title = (note.get("title") or "").strip() or "無標題"
        preview = _note_body(note, limit=80).replace("\n", " ")
        updated = _format_ts(note.get("updatedAt"))
        catalog_lines.append(
            f"- 〔{folder_name}〕{title}（更新 {updated}）｜預覽：{preview or '（空）'}"
        )

    catalog = "\n".join(catalog_lines)

    detail_parts: list[str] = ["", "【相關筆記全文／摘錄】"]
    used = len(catalog) + len("\n".join(detail_parts))
    hit_notes = [n for s, n in scored if s > 0]
    if hit_notes:
        candidates = hit_notes[:6]
        body_limit = 4500
    else:
        candidates = [n for _, n in scored[:5]]
        body_limit = 3000

    for note in candidates:
        folder_name = folders.get(note.get("folderId") or "", "未分類")
        title = (note.get("title") or "").strip() or "無標題"
        body = _note_body(note, limit=body_limit)
        chunk = f"\n### 〔{folder_name}〕{title}\n{body or '（空筆記）'}\n"
        if used + len(chunk) > max_chars:
            remain = max_chars - used - 80
            if remain > 200:
                detail_parts.append(chunk[:remain] + "\n…（後續省略）\n")
            break
        detail_parts.append(chunk)
        used += len(chunk)

    return catalog + "\n".join(detail_parts)


def _chat_completions_url(api_base_url: str) -> str:
    base = api_base_url.rstrip("/")
    if base.endswith("/chat/completions"):
        return base
    return f"{base}/chat/completions"


def call_chat_api(
    *,
    messages: list[dict[str, str]],
    cfg: dict[str, Any] | None = None,
) -> str:
    config = cfg or load_config()
    ok, err = config_ready(config)
    if not ok:
        raise ValueError(err)

    url = _chat_completions_url(str(config["apiBaseUrl"]))
    payload = {
        "model": config["model"],
        "messages": messages,
        "temperature": config.get("temperature", 0.3),
    }
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "User-Agent": "notes-repo-agent/1.0",
    }
    api_key = str(config.get("apiKey") or "").strip()
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    timeout = int(config.get("timeoutSec") or 180)
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
    except TimeoutError as exc:
        raise RuntimeError(
            f"模型回應逾時（{timeout} 秒）。問題較複雜或模型較大時容易發生，"
            "可再問一次，或把問題拆短（例如只問凌通 OTA／功耗其中一項）。"
        ) from exc
    except socket.timeout as exc:
        raise RuntimeError(
            f"模型回應逾時（{timeout} 秒）。問題較複雜或模型較大時容易發生，"
            "可再問一次，或把問題拆短。"
        ) from exc
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"LLM API 錯誤 HTTP {exc.code}：{detail[:500]}") from exc
    except urllib.error.URLError as exc:
        reason = str(exc.reason)
        if "timed out" in reason.lower():
            raise RuntimeError(
                f"模型回應逾時（{timeout} 秒）。hello 這類短句通常沒問題；"
                "整理筆記這類會長一點，可再試一次或把問題拆短。"
            ) from exc
        raise RuntimeError(f"無法連線 LLM API（請檢查 URL）：{exc.reason}") from exc

    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"LLM 回傳不是 JSON：{raw[:300]}") from exc

    choices = data.get("choices") or []
    if not choices:
        raise RuntimeError(f"LLM 沒有回傳內容：{raw[:300]}")
    message = choices[0].get("message") or {}
    content = message.get("content")
    if isinstance(content, list):
        texts = []
        for part in content:
            if isinstance(part, dict) and part.get("type") == "text":
                texts.append(str(part.get("text") or ""))
            elif isinstance(part, str):
                texts.append(part)
        content = "\n".join(texts)
    if not content:
        raise RuntimeError("LLM 回傳空白內容")
    return str(content).strip()


def ask_notes_agent(
    question: str,
    *,
    history: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    question = (question or "").strip()
    if not question:
        raise ValueError("請輸入問題")

    config = load_config()
    ok, err = config_ready(config)
    if not ok:
        raise ValueError(err)

    mode = str(config.get("agentMode") or "auto").strip().lower()
    if mode not in ("auto", "notes", "general"):
        mode = "auto"

    messages: list[dict[str, str]] = [
        {"role": "system", "content": _system_prompt_for_mode(mode)},
    ]

    attached_notes = False
    if _should_attach_notes(mode, question):
        context = build_notes_context(
            question, max_chars=int(config.get("maxContextChars") or 12000)
        )
        messages.append(
            {
                "role": "system",
                "content": f"以下是目前筆記本資料（可能為摘要）：\n\n{context}",
            }
        )
        attached_notes = True

    for item in (history or [])[-6:]:
        role = item.get("role")
        content = (item.get("content") or "").strip()
        if role in ("user", "assistant") and content:
            messages.append({"role": role, "content": content})

    messages.append({"role": "user", "content": question})
    answer = call_chat_api(messages=messages, cfg=config)
    return {
        "answer": answer,
        "model": config.get("model"),
        "agentMode": mode,
        "notesAttached": attached_notes,
        "noteCount": len(load_store().get("notes") or []),
    }
