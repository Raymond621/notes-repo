(function () {
  "use strict";

  const STORAGE_KEY = "chat-space-notes-v1";
  const SAVE_DELAY_MS = 400;
  const POLL_MS = 2000;
  const API_STORE = "/api/store";
  const API_IMAGES = "/api/images";
  const API_FILES = "/api/files";
  const API_CONFIG = "/api/config";
  const API_CHAT = "/api/chat";
  const FOLDER_ALL = "all";
  const FOLDER_UNCAT = "uncategorized";
  const AGENT_COLLAPSE_KEY = "notes-agent-collapsed";

  const BLOCK_TYPES = [
    { type: "paragraph", label: "正文", hint: "一般段落文字" },
    { type: "h1", label: "大標題", hint: "頁面主標題" },
    { type: "h2", label: "中標題", hint: "章節標題" },
    { type: "h3", label: "小標題", hint: "小節標題" },
    { type: "bullet", label: "項目符號", hint: "無序清單" },
    { type: "numbered", label: "編號清單", hint: "有序清單" },
    { type: "todo", label: "待辦事項", hint: "可勾選的任務" },
    { type: "image", label: "圖片", hint: "插入或貼上圖片" },
    { type: "pdf", label: "PDF", hint: "上傳並預覽 PDF" },
  ];

  const PLACEHOLDERS = {
    paragraph: "輸入內容，或輸入 / 選擇區塊類型…",
    h1: "大標題",
    h2: "中標題",
    h3: "小標題",
    bullet: "清單項目",
    numbered: "編號項目",
    todo: "待辦事項",
  };

  const state = {
    notes: [],
    folders: [],
    activeId: null,
    activeFolderId: FOLDER_ALL,
    search: "",
    saveTimer: null,
    focusedBlockId: null,
    slashBlockId: null,
    slashSelectedIndex: 0,
    revision: 0,
    isDirty: false,
    isSaving: false,
    remotePending: false,
    pollTimer: null,
    pasteImageLock: false,
    agentHistory: [],
    agentBusy: false,
    agentCollapsed: true,
    agentAvailable: false,
  };

  const els = {
    noteList: document.getElementById("note-list"),
    folderList: document.getElementById("folder-list"),
    folderSelect: document.getElementById("note-folder-select"),
    emptyState: document.getElementById("empty-state"),
    workspace: document.getElementById("note-workspace"),
    title: document.getElementById("note-title"),
    editor: document.getElementById("block-editor"),
    saveStatus: document.getElementById("save-status"),
    search: document.getElementById("search-input"),
    slashMenu: document.getElementById("slash-menu"),
    toolbar: document.getElementById("toolbar"),
    syncBanner: document.getElementById("sync-banner"),
    btnReload: document.getElementById("btn-reload"),
    agentPane: document.getElementById("agent-pane"),
    agentMessages: document.getElementById("agent-messages"),
    agentInput: document.getElementById("agent-input"),
    agentForm: document.getElementById("agent-form"),
    agentStatus: document.getElementById("agent-status"),
    agentSettings: document.getElementById("agent-settings"),
    agentFab: document.getElementById("btn-agent-open"),
    btnAgentSend: document.getElementById("btn-agent-send"),
  };

  function uid() {
    return crypto.randomUUID();
  }

  function now() {
    return Date.now();
  }

  function normalizeBlock(b) {
    return {
      id: b.id || uid(),
      type: b.type || "paragraph",
      content: b.content || "",
      checked: !!b.checked,
      alt: b.alt || "",
    };
  }

  function imageUrl(filename) {
    return `${API_IMAGES}/${encodeURIComponent(filename)}`;
  }

  function fileUrl(filename) {
    return `${API_FILES}/${encodeURIComponent(filename)}`;
  }

  function isMediaBlockType(type) {
    return type === "image" || type === "pdf";
  }

  function isPdfFile(file) {
    if (!file) return false;
    const name = (file.name || "").toLowerCase();
    return file.type === "application/pdf" || name.endsWith(".pdf");
  }

  function asImageFile(file) {
    if (!file) return null;
    const type =
      file.type && file.type.startsWith("image/") ? file.type : "image/png";
    const name = file.name && file.name.includes(".") ? file.name : "screenshot.png";
    if (file.type === type && file.name === name) return file;
    return new File([file], name, { type });
  }

  async function uploadImageFile(file) {
    const imageFile = asImageFile(file);
    if (!imageFile) throw new Error("無法讀取圖片");

    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("讀取圖片失敗"));
      reader.readAsDataURL(imageFile);
    });
    const comma = String(dataUrl).indexOf(",");
    const base64 = String(dataUrl).slice(comma + 1);
    if (!base64) throw new Error("剪貼簿沒有有效的圖片資料");

    const res = await fetch(API_IMAGES, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mime: imageFile.type || "image/png",
        data: base64,
      }),
    });
    if (!res.ok) {
      if (res.status === 404) {
        throw new Error(
          "筆記本服務版本過舊。請關閉黑色命令視窗後，重新執行 start_notes.bat"
        );
      }
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `圖片上傳失敗（HTTP ${res.status}）`);
    }
    return res.json();
  }

  async function uploadPdfFile(file) {
    if (!isPdfFile(file)) throw new Error("請選擇 PDF 檔案");

    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("讀取 PDF 失敗"));
      reader.readAsDataURL(file);
    });
    const comma = String(dataUrl).indexOf(",");
    const base64 = String(dataUrl).slice(comma + 1);
    if (!base64) throw new Error("沒有有效的 PDF 資料");

    const res = await fetch(API_FILES, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mime: file.type || "application/pdf",
        name: file.name || "document.pdf",
        data: base64,
      }),
    });
    if (!res.ok) {
      if (res.status === 404) {
        throw new Error(
          "筆記本服務版本過舊。請關閉黑色命令視窗後，重新執行 start_notes.bat"
        );
      }
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `PDF 上傳失敗（HTTP ${res.status}）`);
    }
    return res.json();
  }

  async function insertImageFromFile(note, anchorBlock, file) {
    const imageFile = asImageFile(file);
    if (!note || !imageFile) return;
    els.saveStatus.textContent = "上傳圖片中…";
    els.saveStatus.classList.add("saving");
    try {
      const uploaded = await uploadImageFile(file);
      const idx = note.blocks.findIndex((b) => b.id === anchorBlock.id);
      const emptyText =
        !isMediaBlockType(anchorBlock.type) && !(anchorBlock.content || "").trim();

      if (emptyText) {
        anchorBlock.type = "image";
        anchorBlock.content = uploaded.filename;
        anchorBlock.alt = "";
        anchorBlock.checked = false;
      } else {
        const imageBlock = {
          id: uid(),
          type: "image",
          content: uploaded.filename,
          checked: false,
          alt: "",
        };
        note.blocks.splice(idx + 1, 0, imageBlock);
      }
      touchNote(note);
      renderEditor();
      const imageBlockId = emptyText
        ? anchorBlock.id
        : note.blocks[idx + 1]?.id;
      if (imageBlockId) focusImageBlock(imageBlockId);
      els.saveStatus.textContent = "已儲存";
      els.saveStatus.classList.remove("saving");
    } catch (err) {
      els.saveStatus.textContent = err.message || "圖片上傳失敗";
      els.saveStatus.classList.remove("saving");
      alert(err.message || "圖片上傳失敗，請確認筆記本服務有在執行。");
    }
  }

  async function insertPdfFromFile(note, anchorBlock, file) {
    if (!note || !isPdfFile(file)) return;
    els.saveStatus.textContent = "上傳 PDF 中…";
    els.saveStatus.classList.add("saving");
    try {
      const uploaded = await uploadPdfFile(file);
      const displayName = uploaded.name || file.name || "document.pdf";
      const idx = note.blocks.findIndex((b) => b.id === anchorBlock.id);
      const emptyText =
        !isMediaBlockType(anchorBlock.type) && !(anchorBlock.content || "").trim();

      if (emptyText) {
        anchorBlock.type = "pdf";
        anchorBlock.content = uploaded.filename;
        anchorBlock.alt = displayName;
        anchorBlock.checked = false;
      } else {
        const pdfBlock = {
          id: uid(),
          type: "pdf",
          content: uploaded.filename,
          checked: false,
          alt: displayName,
        };
        note.blocks.splice(idx + 1, 0, pdfBlock);
      }
      touchNote(note);
      renderEditor();
      const pdfBlockId = emptyText ? anchorBlock.id : note.blocks[idx + 1]?.id;
      if (pdfBlockId) focusMediaBlock(pdfBlockId, "pdf");
      els.saveStatus.textContent = "已儲存";
      els.saveStatus.classList.remove("saving");
    } catch (err) {
      els.saveStatus.textContent = err.message || "PDF 上傳失敗";
      els.saveStatus.classList.remove("saving");
      alert(err.message || "PDF 上傳失敗，請確認筆記本服務有在執行。");
    }
  }

  function getClipboardImageFile(clipboardData) {
    if (!clipboardData) return null;

    if (clipboardData.items?.length) {
      for (const item of clipboardData.items) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) return file;
        }
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) return file;
        }
      }
    }

    if (clipboardData.files?.length) {
      for (const file of clipboardData.files) {
        if (file.type?.startsWith("image/")) return file;
      }
    }

    return null;
  }

  function resolveAnchorBlockForImage(note) {
    syncEditorToNote();
    if (state.focusedBlockId) {
      const block = note.blocks.find((b) => b.id === state.focusedBlockId);
      if (block) return block;
    }
    const last = note.blocks[note.blocks.length - 1];
    if (last) return last;
    const fresh = { id: uid(), type: "paragraph", content: "", checked: false, alt: "" };
    note.blocks.push(fresh);
    return fresh;
  }

  function tryHandleImagePaste(e) {
    if (els.workspace.classList.contains("hidden")) return false;

    const file = getClipboardImageFile(e.clipboardData);
    if (!file) return false;

    e.preventDefault();
    e.stopPropagation();

    if (state.pasteImageLock) return true;
    state.pasteImageLock = true;

    const note = getActiveNote();
    if (!note) {
      state.pasteImageLock = false;
      return true;
    }

    const anchor = resolveAnchorBlockForImage(note);
    insertImageFromFile(note, anchor, file).finally(() => {
      state.pasteImageLock = false;
    });
    return true;
  }

  function defaultBlocks() {
    return [{ id: uid(), type: "paragraph", content: "", checked: false, alt: "" }];
  }

  function defaultNote(folderId) {
    const t = now();
    let resolved = folderId;
    if (resolved === FOLDER_ALL || resolved === FOLDER_UNCAT) resolved = null;
    return {
      id: uid(),
      title: "",
      blocks: defaultBlocks(),
      folderId: resolved || null,
      createdAt: t,
      updatedAt: t,
      source: "user",
    };
  }

  function normalizeFolder(f) {
    return {
      id: f.id || uid(),
      name: (f.name || "").trim() || "未命名資料夾",
      createdAt: f.createdAt || now(),
    };
  }

  function countNotesInFolder(folderKey) {
    if (folderKey === FOLDER_ALL) return state.notes.length;
    if (folderKey === FOLDER_UNCAT) {
      return state.notes.filter((n) => !n.folderId).length;
    }
    return state.notes.filter((n) => n.folderId === folderKey).length;
  }

  function notesInActiveFolder() {
    const folderKey = state.activeFolderId || FOLDER_ALL;
    if (folderKey === FOLDER_ALL) return state.notes;
    if (folderKey === FOLDER_UNCAT) return state.notes.filter((n) => !n.folderId);
    return state.notes.filter((n) => n.folderId === folderKey);
  }

  function loadStoreFromLocal() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { notes: [], folders: [], activeId: null, activeFolderId: FOLDER_ALL };
      const data = JSON.parse(raw);
      return {
        notes: Array.isArray(data.notes) ? data.notes : [],
        folders: Array.isArray(data.folders) ? data.folders : [],
        activeId: data.activeId || null,
        activeFolderId: data.activeFolderId || FOLDER_ALL,
      };
    } catch {
      return { notes: [], folders: [], activeId: null, activeFolderId: FOLDER_ALL };
    }
  }

  async function fetchStore(sinceRevision) {
    const qs =
      typeof sinceRevision === "number" && sinceRevision >= 0
        ? `?since=${sinceRevision}`
        : "";
    const res = await fetch(`${API_STORE}${qs}`);
    if (!res.ok) throw new Error("無法連線筆記伺服器");
    return res.json();
  }

  async function persistStoreToServer() {
    state.isSaving = true;
    try {
      const remote = await fetchStore(state.revision);
      if (!remote.unchanged) {
        state.isSaving = false;
        showSyncBanner();
        throw new Error("遠端資料已更新，請先重新載入");
      }
    } catch (err) {
      if (err.message && err.message.includes("重新載入")) {
        state.isSaving = false;
        throw err;
      }
      // 無法檢查遠端時仍嘗試儲存
    }

    const res = await fetch(API_STORE, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        notes: state.notes,
        folders: state.folders,
        activeId: state.activeId,
        activeFolderId: state.activeFolderId,
      }),
    });
    if (!res.ok) throw new Error("儲存失敗");
    const data = await res.json();
    state.revision = data.revision || state.revision;
    state.isDirty = false;
    state.isSaving = false;
    localStorage.removeItem(STORAGE_KEY);
    return data;
  }

  function applyStoreData(data, { rerender = true } = {}) {
    state.notes = (data.notes || []).map((note) => ({
      ...note,
      folderId: note.folderId || null,
      blocks: (note.blocks || defaultBlocks()).map((b) => normalizeBlock(b)),
    }));
    state.folders = (data.folders || []).map((f) => normalizeFolder(f));
    if (data.activeId !== undefined) {
      state.activeId = data.activeId;
    }
    if (data.activeFolderId !== undefined && data.activeFolderId !== null) {
      state.activeFolderId = data.activeFolderId;
    }
    state.revision = data.revision || state.revision;
    if (rerender) renderAll();
  }

  function showSyncBanner() {
    state.remotePending = true;
    els.syncBanner.classList.remove("hidden");
    if (els.btnReload) els.btnReload.classList.add("syncing");
  }

  function hideSyncBanner() {
    state.remotePending = false;
    els.syncBanner.classList.add("hidden");
    if (els.btnReload) els.btnReload.classList.remove("syncing");
  }

  async function reloadFromServer({ force = true } = {}) {
    if (els.btnReload) {
      els.btnReload.disabled = true;
      els.btnReload.textContent = "載入中…";
    }
    try {
      if (state.isDirty) {
        const ok = confirm(
          "目前有尚未儲存的修改。重新載入會放棄這些修改，改用伺服器上的最新資料。確定繼續？"
        );
        if (!ok) return;
        state.isDirty = false;
        clearTimeout(state.saveTimer);
      }
      const data = await fetchStore(force ? undefined : state.revision);
      if (data.unchanged) {
        els.saveStatus.textContent = "已是最新";
        els.saveStatus.classList.remove("saving");
        return;
      }
      applyStoreData(data);
      hideSyncBanner();
      els.saveStatus.textContent = "已同步";
      els.saveStatus.classList.remove("saving");
    } catch (err) {
      els.saveStatus.textContent = "重新載入失敗";
      alert(err.message || "重新載入失敗，請確認筆記本服務有在執行。");
    } finally {
      if (els.btnReload) {
        els.btnReload.disabled = false;
        els.btnReload.textContent = "重新載入";
      }
    }
  }

  async function pollRemoteChanges() {
    if (state.isDirty || state.isSaving || document.hidden) return;
    try {
      const data = await fetchStore(state.revision);
      if (data.unchanged) return;
      if (state.isDirty) {
        showSyncBanner();
        return;
      }
      applyStoreData(data);
      els.saveStatus.textContent = "已同步";
      els.saveStatus.classList.remove("saving");
    } catch {
      // 伺服器未啟動時略過
    }
  }

  function startPolling() {
    clearInterval(state.pollTimer);
    state.pollTimer = setInterval(pollRemoteChanges, POLL_MS);
  }

  async function migrateLocalStorageIfNeeded() {
    const local = loadStoreFromLocal();
    if (!local.notes.length) return;
    try {
      const remote = await fetchStore();
      if ((remote.notes || []).length > 0) return;
      applyStoreData(
        {
          notes: local.notes,
          folders: local.folders || [],
          activeId: local.activeId,
          activeFolderId: local.activeFolderId || FOLDER_ALL,
          revision: 0,
        },
        { rerender: false }
      );
      await persistStoreToServer();
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // 離線時保留 localStorage
    }
  }

  function persistStore() {
    scheduleSave();
  }

  function getActiveNote() {
    return state.notes.find((n) => n.id === state.activeId) || null;
  }

  function notePreview(note) {
    const title = note.title.trim();
    if (title) return title;
    const first = note.blocks.find((b) => b.content.trim());
    return first ? first.content.trim().slice(0, 40) : "無標題";
  }

  function formatDate(ts) {
    const d = new Date(ts);
    return d.toLocaleString("zh-TW", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function scheduleSave() {
    state.isDirty = true;
    els.saveStatus.textContent = "儲存中…";
    els.saveStatus.classList.add("saving");
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(async () => {
      try {
        await persistStoreToServer();
        els.saveStatus.textContent = "已儲存";
        els.saveStatus.classList.remove("saving");
        renderFolderList();
        renderNoteList();
      } catch (err) {
        if (err && String(err.message || "").includes("重新載入")) {
          els.saveStatus.textContent = "有新資料，請重新載入";
          els.saveStatus.classList.remove("saving");
          return;
        }
        els.saveStatus.textContent = "離線（僅本機暫存）";
        els.saveStatus.classList.remove("saving");
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            notes: state.notes,
            folders: state.folders,
            activeId: state.activeId,
            activeFolderId: state.activeFolderId,
          })
        );
        state.isDirty = true;
      }
    }, SAVE_DELAY_MS);
  }

  function touchNote(note) {
    note.updatedAt = now();
    const preview = notePreview(note);
    if (!note.title.trim() && preview !== "無標題") {
      // 不自動覆蓋使用者清空的標題；僅在列表顯示用 preview
    }
    scheduleSave();
  }

  function renderFolderList() {
    if (!els.folderList) return;
    els.folderList.innerHTML = "";

    const entries = [
      { id: FOLDER_ALL, name: "全部", canEdit: false },
      { id: FOLDER_UNCAT, name: "未分類", canEdit: false },
      ...state.folders
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name, "zh-Hant"))
        .map((f) => ({ id: f.id, name: f.name, canEdit: true })),
    ];

    entries.forEach((entry) => {
      const li = document.createElement("li");
      li.className =
        "folder-item" + (entry.id === state.activeFolderId ? " active" : "");

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "folder-item-btn";
      btn.innerHTML =
        `<span class="folder-item-name">${escapeHtml(entry.name)}</span>` +
        `<span class="folder-item-count">${countNotesInFolder(entry.id)}</span>`;
      btn.addEventListener("click", () => selectFolder(entry.id));
      li.appendChild(btn);

      if (entry.canEdit) {
        const actions = document.createElement("div");
        actions.className = "folder-item-actions";

        const renameBtn = document.createElement("button");
        renameBtn.type = "button";
        renameBtn.className = "folder-action";
        renameBtn.title = "重新命名";
        renameBtn.textContent = "改名";
        renameBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          renameFolder(entry.id);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "folder-action danger";
        delBtn.title = "刪除資料夾";
        delBtn.textContent = "刪";
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          deleteFolder(entry.id);
        });

        actions.append(renameBtn, delBtn);
        li.appendChild(actions);
      }

      els.folderList.appendChild(li);
    });
  }

  function renderFolderSelect() {
    if (!els.folderSelect) return;
    const note = getActiveNote();
    const current = note?.folderId || "";
    els.folderSelect.innerHTML = "";

    const optNone = document.createElement("option");
    optNone.value = "";
    optNone.textContent = "未分類";
    els.folderSelect.appendChild(optNone);

    state.folders
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, "zh-Hant"))
      .forEach((folder) => {
        const opt = document.createElement("option");
        opt.value = folder.id;
        opt.textContent = folder.name;
        els.folderSelect.appendChild(opt);
      });

    els.folderSelect.value = current;
    els.folderSelect.disabled = !note;
  }

  function selectFolder(folderId) {
    state.activeFolderId = folderId;
    scheduleSave();
    renderFolderList();
    renderNoteList();
  }

  function createFolder() {
    const name = prompt("請輸入資料夾名稱（例如：工作用、實做筆記）");
    if (!name || !name.trim()) return;
    const trimmed = name.trim();
    if (state.folders.some((f) => f.name.toLowerCase() === trimmed.toLowerCase())) {
      alert("已有同名資料夾");
      return;
    }
    const folder = normalizeFolder({ name: trimmed, createdAt: now() });
    state.folders.push(folder);
    state.activeFolderId = folder.id;
    scheduleSave();
    renderAll();
  }

  function renameFolder(folderId) {
    const folder = state.folders.find((f) => f.id === folderId);
    if (!folder) return;
    const name = prompt("重新命名資料夾", folder.name);
    if (!name || !name.trim()) return;
    const trimmed = name.trim();
    if (
      state.folders.some(
        (f) => f.id !== folderId && f.name.toLowerCase() === trimmed.toLowerCase()
      )
    ) {
      alert("已有同名資料夾");
      return;
    }
    folder.name = trimmed;
    scheduleSave();
    renderFolderList();
    renderFolderSelect();
  }

  function deleteFolder(folderId) {
    const folder = state.folders.find((f) => f.id === folderId);
    if (!folder) return;
    const count = countNotesInFolder(folderId);
    const msg =
      count > 0
        ? `刪除資料夾「${folder.name}」後，裡面的 ${count} 則筆記會移到「未分類」。確定刪除？`
        : `確定刪除資料夾「${folder.name}」？`;
    if (!confirm(msg)) return;

    state.notes.forEach((note) => {
      if (note.folderId === folderId) note.folderId = null;
    });
    state.folders = state.folders.filter((f) => f.id !== folderId);
    if (state.activeFolderId === folderId) state.activeFolderId = FOLDER_ALL;
    scheduleSave();
    renderAll();
  }

  function renderNoteList() {
    const q = state.search.trim().toLowerCase();
    const filtered = notesInActiveFolder()
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .filter((note) => {
        if (!q) return true;
        const hay = [note.title, ...note.blocks.map((b) => b.content)].join(" ").toLowerCase();
        return hay.includes(q);
      });

    els.noteList.innerHTML = "";

    if (filtered.length === 0) {
      const li = document.createElement("li");
      li.className = "note-list-empty";
      li.style.cssText = "padding:12px;color:#787774;font-size:13px;";
      li.textContent = q ? "找不到符合的筆記" : "此分類尚無筆記，點上方新增";
      els.noteList.appendChild(li);
      return;
    }

    filtered.forEach((note) => {
      const li = document.createElement("li");
      li.className = "note-item" + (note.id === state.activeId ? " active" : "");

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "note-item-btn";
      btn.innerHTML =
        escapeHtml(notePreview(note)) +
        `<span class="note-item-meta">${formatDate(note.updatedAt)}</span>`;
      btn.addEventListener("click", () => selectNote(note.id));

      const del = document.createElement("button");
      del.type = "button";
      del.className = "note-delete";
      del.title = "刪除筆記";
      del.textContent = "×";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        deleteNote(note.id);
      });

      li.append(btn, del);
      els.noteList.appendChild(li);
    });
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function selectNote(id) {
    syncEditorToNote();
    state.activeId = id;
    persistStore();
    renderAll();
  }

  function createNote() {
    syncEditorToNote();
    const note = defaultNote(state.activeFolderId);
    state.notes.unshift(note);
    state.activeId = note.id;
    persistStore();
    renderAll();
    els.title.focus();
  }

  function moveActiveNoteToFolder(folderId) {
    const note = getActiveNote();
    if (!note) return;
    note.folderId = folderId || null;
    touchNote(note);
    renderFolderList();
    renderNoteList();
    renderFolderSelect();
  }

  function deleteNote(id) {
    const note = state.notes.find((n) => n.id === id);
    const name = note ? notePreview(note) : "這則筆記";
    if (!confirm(`確定刪除「${name}」？此操作無法復原。`)) return;

    state.notes = state.notes.filter((n) => n.id !== id);
    if (state.activeId === id) {
      const remaining = notesInActiveFolder().filter((n) => n.id !== id);
      state.activeId = remaining[0]?.id || state.notes[0]?.id || null;
    }
    persistStore();
    renderAll();
  }

  function renderWorkspaceVisibility() {
    const hasNote = !!getActiveNote();
    els.emptyState.classList.toggle("hidden", hasNote);
    els.workspace.classList.toggle("hidden", !hasNote);
  }

  function renderAll() {
    renderFolderList();
    renderNoteList();
    renderWorkspaceVisibility();
    renderEditor();
    renderFolderSelect();
  }

  function blockClass(type) {
    return `block block-${type}`;
  }

  function updateNumberedMarkers() {
    let index = 0;
    els.editor.querySelectorAll(".block-numbered").forEach((el) => {
      index += 1;
      const marker = el.querySelector(".block-marker");
      if (marker) marker.dataset.index = String(index);
    });
  }

  function getBlockEl(blockId) {
    return els.editor.querySelector(`[data-block-id="${blockId}"]`);
  }

  function focusBlock(blockId, atEnd = true) {
    const note = getActiveNote();
    const block = note?.blocks.find((b) => b.id === blockId);
    if (isMediaBlockType(block?.type)) {
      focusMediaBlock(blockId, block.type);
      return;
    }
    const el = getBlockEl(blockId);
    if (!el) return;
    const content = el.querySelector(".block-content");
    if (!content) return;
    content.focus();
    const range = document.createRange();
    const sel = window.getSelection();
    if (atEnd) {
      range.selectNodeContents(content);
      range.collapse(false);
    } else {
      range.setStart(content, 0);
      range.collapse(true);
    }
    sel.removeAllRanges();
    sel.addRange(range);
    state.focusedBlockId = blockId;
    updateToolbarForBlock(blockId);
  }

  function focusMediaBlock(blockId, type) {
    const el = getBlockEl(blockId);
    if (!el) return;
    el.focus();
    state.focusedBlockId = blockId;
    els.toolbar.querySelectorAll(".tool-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.type === type);
    });
  }

  function focusImageBlock(blockId) {
    focusMediaBlock(blockId, "image");
  }

  function updateToolbarForBlock(blockId) {
    const note = getActiveNote();
    if (!note) return;
    const block = note.blocks.find((b) => b.id === blockId);
    if (!block) return;
    els.toolbar.querySelectorAll(".tool-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.type === block.type);
    });
  }

  function createBlockElement(block, note) {
    const wrap = document.createElement("div");
    wrap.className = blockClass(block.type);
    wrap.dataset.blockId = block.id;

    if (block.type === "image") {
      wrap.classList.add("block-image-wrap");
      wrap.tabIndex = 0;

      const img = document.createElement("img");
      img.className = "block-image";
      img.src = imageUrl(block.content);
      img.alt = block.alt || "筆記圖片";
      img.loading = "lazy";

      const caption = document.createElement("div");
      caption.className = "block-image-caption";
      caption.contentEditable = "true";
      caption.dataset.placeholder = "圖片說明（選填）";
      caption.textContent = block.alt || "";
      caption.addEventListener("input", () => {
        block.alt = caption.textContent;
        img.alt = block.alt || "筆記圖片";
        touchNote(note);
      });
      caption.addEventListener("focus", () => {
        state.focusedBlockId = block.id;
        updateToolbarForBlock(block.id);
      });

      wrap.addEventListener("focus", () => {
        state.focusedBlockId = block.id;
        updateToolbarForBlock(block.id);
      });
      wrap.addEventListener("keydown", (e) => {
        if (e.key === "Backspace" || e.key === "Delete") {
          e.preventDefault();
          removeBlock(note, block.id);
        }
      });

      wrap.append(img, caption);
      return wrap;
    }

    if (block.type === "pdf") {
      wrap.classList.add("block-pdf-wrap");
      wrap.tabIndex = 0;

      const header = document.createElement("div");
      header.className = "block-pdf-header";

      const title = document.createElement("div");
      title.className = "block-pdf-title";
      title.contentEditable = "true";
      title.dataset.placeholder = "PDF 檔名（選填）";
      title.textContent = block.alt || "";
      title.addEventListener("input", () => {
        block.alt = title.textContent;
        touchNote(note);
      });
      title.addEventListener("focus", () => {
        state.focusedBlockId = block.id;
        updateToolbarForBlock(block.id);
      });

      const openLink = document.createElement("a");
      openLink.className = "block-pdf-open";
      openLink.href = fileUrl(block.content);
      openLink.target = "_blank";
      openLink.rel = "noopener noreferrer";
      openLink.textContent = "新分頁開啟";

      header.append(title, openLink);

      const frame = document.createElement("iframe");
      frame.className = "block-pdf-frame";
      frame.src = fileUrl(block.content);
      frame.title = block.alt || "PDF 預覽";

      wrap.addEventListener("focus", () => {
        state.focusedBlockId = block.id;
        updateToolbarForBlock(block.id);
      });
      wrap.addEventListener("keydown", (e) => {
        if (e.target === title) return;
        if (e.key === "Backspace" || e.key === "Delete") {
          e.preventDefault();
          removeBlock(note, block.id);
        }
      });

      wrap.append(header, frame);
      return wrap;
    }

    if (block.type === "bullet" || block.type === "numbered") {
      const marker = document.createElement("div");
      marker.className = "block-marker";
      if (block.type === "numbered") marker.dataset.index = "1";
      wrap.appendChild(marker);
    }

    if (block.type === "todo") {
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !!block.checked;
      cb.addEventListener("change", () => {
        block.checked = cb.checked;
        wrap.classList.toggle("done", cb.checked);
        touchNote(note);
      });
      wrap.appendChild(cb);
      if (block.checked) wrap.classList.add("done");
    }

    const content = document.createElement("div");
    content.className = "block-content";
    content.contentEditable = "true";
    content.spellcheck = true;
    content.dataset.placeholder = PLACEHOLDERS[block.type] || "";
    content.textContent = block.content;

    content.addEventListener("focus", () => {
      state.focusedBlockId = block.id;
      updateToolbarForBlock(block.id);
    });

    content.addEventListener("input", () => {
      block.content = content.textContent;
      touchNote(note);
      handleSlashInput(block, content);
    });

    content.addEventListener("keydown", (e) => onBlockKeyDown(e, block, note, content));

    content.addEventListener("paste", (e) => {
      if (getClipboardImageFile(e.clipboardData)) return;
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData).getData("text/plain");
      document.execCommand("insertText", false, text);
    });

    wrap.appendChild(content);
    return wrap;
  }

  function renderEditor() {
    const note = getActiveNote();
    els.editor.innerHTML = "";
    if (!note) return;

    els.title.value = note.title;
    note.blocks.forEach((block) => {
      els.editor.appendChild(createBlockElement(block, note));
    });
    updateNumberedMarkers();
  }

  function syncEditorToNote() {
    const note = getActiveNote();
    if (!note) return;

    note.title = els.title.value;
    note.blocks.forEach((block) => {
      const el = getBlockEl(block.id);
      if (!el) return;
      if (block.type === "image") {
        const caption = el.querySelector(".block-image-caption");
        if (caption) block.alt = caption.textContent;
        return;
      }
      if (block.type === "pdf") {
        const title = el.querySelector(".block-pdf-title");
        if (title) block.alt = title.textContent;
        return;
      }
      const content = el.querySelector(".block-content");
      if (content) block.content = content.textContent;
      if (block.type === "todo") {
        const cb = el.querySelector('input[type="checkbox"]');
        block.checked = cb ? cb.checked : false;
      }
    });
  }

  function insertBlockAfter(note, afterId, blockData) {
    const idx = note.blocks.findIndex((b) => b.id === afterId);
    const newBlock = {
      id: uid(),
      type: blockData.type || "paragraph",
      content: blockData.content || "",
      checked: !!blockData.checked,
      alt: blockData.alt || "",
    };
    note.blocks.splice(idx + 1, 0, newBlock);
    touchNote(note);
    renderEditor();
    focusBlock(newBlock.id, blockData.focusStart !== true);
    return newBlock;
  }

  function removeBlock(note, blockId) {
    const block = note.blocks.find((b) => b.id === blockId);
    if (note.blocks.length <= 1) {
      const b = note.blocks[0];
      b.content = "";
      b.type = "paragraph";
      b.checked = false;
      b.alt = "";
      touchNote(note);
      renderEditor();
      focusBlock(b.id);
      return null;
    }
    const idx = note.blocks.findIndex((b) => b.id === blockId);
    const prev = note.blocks[idx - 1];
    note.blocks.splice(idx, 1);
    touchNote(note);
    renderEditor();
    if (prev) focusBlock(prev.id, true);
    return prev;
  }

  function splitBlock(block, note, contentEl) {
    const sel = window.getSelection();
    if (!sel.rangeCount) return;

    const range = sel.getRangeAt(0);
    const preRange = range.cloneRange();
    preRange.selectNodeContents(contentEl);
    preRange.setEnd(range.endContainer, range.endOffset);
    const before = preRange.toString();
    const postRange = range.cloneRange();
    postRange.selectNodeContents(contentEl);
    postRange.setStart(range.endContainer, range.endOffset);
    const after = postRange.toString();

    block.content = before;
    insertBlockAfter(note, block.id, {
      type: block.type === "h1" || block.type === "h2" || block.type === "h3" ? "paragraph" : block.type,
      content: after,
      focusStart: true,
    });
  }

  function mergeWithPrevious(block, note) {
    const idx = note.blocks.findIndex((b) => b.id === block.id);
    if (idx <= 0) return;
    const prev = note.blocks[idx - 1];
    if (isMediaBlockType(prev.type) || isMediaBlockType(block.type)) return;
    const prevText = prev.content;
    prev.content = prevText + block.content;
    note.blocks.splice(idx, 1);
    touchNote(note);
    renderEditor();
    focusBlock(prev.id, true);
    const el = getBlockEl(prev.id);
    const content = el?.querySelector(".block-content");
    if (content && prevText.length > 0) {
      const range = document.createRange();
      const sel = window.getSelection();
      const textNode = content.firstChild;
      if (textNode && textNode.nodeType === Node.TEXT_NODE) {
        range.setStart(textNode, Math.min(prevText.length, textNode.length));
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  }

  function onBlockKeyDown(e, block, note, contentEl) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      hideSlashMenu();
      splitBlock(block, note, contentEl);
      return;
    }

    if (e.key === "Backspace" && isCaretAtStart(contentEl)) {
      const text = contentEl.textContent;
      if (!text) {
        e.preventDefault();
        hideSlashMenu();
        removeBlock(note, block.id);
        return;
      }
      if (note.blocks.findIndex((b) => b.id === block.id) > 0) {
        e.preventDefault();
        hideSlashMenu();
        mergeWithPrevious(block, note);
      }
    }

    if (e.key === "ArrowUp" && isCaretAtStart(contentEl)) {
      const idx = note.blocks.findIndex((b) => b.id === block.id);
      if (idx > 0) {
        e.preventDefault();
        focusBlock(note.blocks[idx - 1].id, true);
      }
    }

    if (e.key === "ArrowDown" && isCaretAtEnd(contentEl)) {
      const idx = note.blocks.findIndex((b) => b.id === block.id);
      if (idx < note.blocks.length - 1) {
        e.preventDefault();
        focusBlock(note.blocks[idx + 1].id, false);
      }
    }

    if (state.slashBlockId === block.id) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        state.slashSelectedIndex = Math.min(state.slashSelectedIndex + 1, BLOCK_TYPES.length - 1);
        highlightSlashItem();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        state.slashSelectedIndex = Math.max(state.slashSelectedIndex - 1, 0);
        highlightSlashItem();
      } else if (e.key === "Enter") {
        e.preventDefault();
        applySlashSelection(block, note);
      } else if (e.key === "Escape") {
        hideSlashMenu();
      }
    }
  }

  function isCaretAtStart(el) {
    const sel = window.getSelection();
    if (!sel.rangeCount) return true;
    const range = sel.getRangeAt(0);
    if (!el.contains(range.startContainer)) return false;
    const pre = range.cloneRange();
    pre.selectNodeContents(el);
    pre.setEnd(range.startContainer, range.startOffset);
    return pre.toString().length === 0;
  }

  function isCaretAtEnd(el) {
    const sel = window.getSelection();
    if (!sel.rangeCount) return true;
    const range = sel.getRangeAt(0);
    if (!el.contains(range.endContainer)) return false;
    const post = range.cloneRange();
    post.selectNodeContents(el);
    post.setStart(range.endContainer, range.endOffset);
    return post.toString().length === 0;
  }

  function setBlockType(block, type, note) {
    if (type === "image") {
      document.getElementById("image-input").click();
      return;
    }
    if (type === "pdf") {
      document.getElementById("pdf-input").click();
      return;
    }
    block.type = type;
    if (type !== "todo") block.checked = false;
    touchNote(note);
    renderEditor();
    focusBlock(block.id);
    updateToolbarForBlock(block.id);
  }

  function handleSlashInput(block, contentEl) {
    const text = contentEl.textContent;
    if (text === "/") {
      showSlashMenu(block, contentEl);
    } else {
      hideSlashMenu();
    }
  }

  function showSlashMenu(block, anchorEl) {
    state.slashBlockId = block.id;
    state.slashSelectedIndex = 0;
    els.slashMenu.innerHTML = "";
    BLOCK_TYPES.forEach((item, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "slash-item" + (i === 0 ? " active" : "");
      btn.dataset.index = String(i);
      btn.innerHTML = `${escapeHtml(item.label)}<small>${escapeHtml(item.hint)}</small>`;
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        state.slashSelectedIndex = i;
        applySlashSelection(block, getActiveNote());
      });
      els.slashMenu.appendChild(btn);
    });

    const rect = anchorEl.getBoundingClientRect();
    els.slashMenu.style.left = `${rect.left}px`;
    els.slashMenu.style.top = `${rect.bottom + 6}px`;
    els.slashMenu.classList.remove("hidden");
  }

  function highlightSlashItem() {
    els.slashMenu.querySelectorAll(".slash-item").forEach((el, i) => {
      el.classList.toggle("active", i === state.slashSelectedIndex);
    });
  }

  function hideSlashMenu() {
    state.slashBlockId = null;
    state.slashSelectedIndex = 0;
    els.slashMenu.classList.add("hidden");
  }

  function applySlashSelection(block, note) {
    if (!note) return;
    const choice = BLOCK_TYPES[state.slashSelectedIndex];
    hideSlashMenu();
    if (choice.type === "image") {
      document.getElementById("image-input").click();
      block.content = "";
      return;
    }
    if (choice.type === "pdf") {
      document.getElementById("pdf-input").click();
      block.content = "";
      return;
    }
    block.content = "";
    setBlockType(block, choice.type, note);
  }

  function appendAgentMessage(role, content) {
    if (!els.agentMessages) return;
    const div = document.createElement("div");
    div.className = `agent-msg ${role}`;
    div.textContent = content;
    els.agentMessages.appendChild(div);
    els.agentMessages.scrollTop = els.agentMessages.scrollHeight;
  }

  function renderAgentWelcome() {
    if (!els.agentMessages) return;
    els.agentMessages.innerHTML = "";
    appendAgentMessage(
      "system",
      "可問筆記內容，也可問專業知識（例如 CVBS／MIPI）。右側設定可切換：全能／只查筆記／一般知識。"
    );
  }

  function setAgentCollapsed(collapsed) {
    state.agentCollapsed = !!collapsed;
    if (els.agentPane) {
      els.agentPane.classList.toggle("collapsed", state.agentCollapsed);
      els.agentPane.hidden = state.agentCollapsed || !state.agentAvailable;
    }
    if (els.agentFab) {
      const showFab = state.agentAvailable && state.agentCollapsed;
      els.agentFab.classList.toggle("hidden", !showFab);
    }
    try {
      localStorage.setItem(AGENT_COLLAPSE_KEY, state.agentCollapsed ? "1" : "0");
    } catch {
      // ignore
    }
  }

  function applyAgentAvailability(cfg) {
    const exists = !!(cfg && cfg.configExists);
    const enabled = exists && cfg.enabled !== false;
    state.agentAvailable = exists;
    document.body.classList.toggle("agent-off", !exists);
    if (!exists) {
      if (els.agentPane) {
        els.agentPane.classList.add("collapsed");
        els.agentPane.hidden = true;
      }
      if (els.agentFab) els.agentFab.classList.add("hidden");
      return;
    }
    if (!enabled) {
      setAgentCollapsed(true);
      return;
    }
    setAgentCollapsed(state.agentCollapsed);
  }

  async function loadAgentConfigToForm() {
    try {
      const res = await fetch(API_CONFIG, { cache: "no-store" });
      if (!res.ok) throw new Error("無法讀取設定");
      const cfg = await res.json();
      applyAgentAvailability(cfg);
      const baseEl = document.getElementById("cfg-api-base");
      const keyEl = document.getElementById("cfg-api-key");
      const modelEl = document.getElementById("cfg-model");
      if (baseEl) baseEl.value = cfg.apiBaseUrl || "";
      if (keyEl) keyEl.value = cfg.apiKey || "";
      if (modelEl) modelEl.value = cfg.model || "";
      const enabledEl = document.getElementById("cfg-enabled");
      if (enabledEl) enabledEl.checked = cfg.enabled !== false;
      const modeEl = document.getElementById("cfg-agent-mode");
      if (modeEl) modeEl.value = cfg.agentMode || "auto";
      const hint = document.getElementById("agent-config-hint");
      if (hint) {
        hint.textContent = cfg.apiKeySet
          ? "已設定 API Key（只存在本機，不會進 Git）"
          : "尚未設定 API Key（Ollama 可留空）";
      }
      const modeLabel =
        cfg.agentMode === "notes"
          ? "只查筆記"
          : cfg.agentMode === "general"
            ? "一般知識"
            : "全能";
      if (els.agentStatus) {
        els.agentStatus.textContent = cfg.enabled === false
          ? "AI 助手已停用"
          : cfg.apiKeySet || (cfg.apiBaseUrl || "").includes("11434")
            ? `就緒｜${modeLabel}`
            : "請先填寫 API 設定";
      }
    } catch {
      applyAgentAvailability(null);
      if (els.agentStatus) els.agentStatus.textContent = "無法讀取 AI 設定";
    }
  }

  async function saveAgentConfigFromForm() {
    const payload = {
      apiBaseUrl: document.getElementById("cfg-api-base").value.trim(),
      apiKey: document.getElementById("cfg-api-key").value,
      model: document.getElementById("cfg-model").value.trim(),
      enabled: document.getElementById("cfg-enabled").checked,
      agentMode: document.getElementById("cfg-agent-mode")?.value || "auto",
    };
    const res = await fetch(API_CONFIG, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "儲存設定失敗");
    await loadAgentConfigToForm();
    appendAgentMessage("system", "設定已儲存。");
    return data;
  }

  async function sendAgentMessage() {
    if (state.agentBusy) return;
    const text = (els.agentInput?.value || "").trim();
    if (!text) return;

    state.agentBusy = true;
    if (els.btnAgentSend) els.btnAgentSend.disabled = true;
    if (els.agentStatus) els.agentStatus.textContent = "思考中…";
    els.agentInput.value = "";
    appendAgentMessage("user", text);

    try {
      const res = await fetch(API_CHAT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          history: state.agentHistory,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `請求失敗（HTTP ${res.status}）`);

      const answer = data.answer || "（沒有回覆）";
      appendAgentMessage("assistant", answer);
      state.agentHistory.push({ role: "user", content: text });
      state.agentHistory.push({ role: "assistant", content: answer });
      if (state.agentHistory.length > 16) {
        state.agentHistory = state.agentHistory.slice(-16);
      }
      if (els.agentStatus) {
        els.agentStatus.textContent = "就緒";
      }
    } catch (err) {
      appendAgentMessage("error", err.message || "發送失敗");
      if (els.agentStatus) els.agentStatus.textContent = "發生錯誤，請檢查設定";
    } finally {
      state.agentBusy = false;
      if (els.btnAgentSend) els.btnAgentSend.disabled = false;
      els.agentInput?.focus();
    }
  }

  function bindAgentEvents() {
    if (!els.agentForm) return;

    document.getElementById("btn-agent-settings")?.addEventListener("click", () => {
      els.agentSettings?.classList.toggle("hidden");
      if (els.agentSettings && !els.agentSettings.classList.contains("hidden")) {
        loadAgentConfigToForm();
      }
    });

    document.getElementById("btn-agent-clear")?.addEventListener("click", () => {
      state.agentHistory = [];
      renderAgentWelcome();
    });

    document.getElementById("btn-agent-toggle")?.addEventListener("click", () => {
      setAgentCollapsed(true);
    });

    els.agentFab?.addEventListener("click", () => {
      setAgentCollapsed(false);
    });

    document.getElementById("btn-agent-save-config")?.addEventListener("click", async () => {
      try {
        await saveAgentConfigFromForm();
      } catch (err) {
        alert(err.message || "儲存失敗");
      }
    });

    els.agentForm.addEventListener("submit", (e) => {
      e.preventDefault();
      sendAgentMessage();
    });

    els.agentInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendAgentMessage();
      }
    });
  }

  function exportBackup() {
    syncEditorToNote();
    const blob = new Blob(
      [
        JSON.stringify(
          {
            notes: state.notes,
            folders: state.folders,
            exportedAt: now(),
          },
          null,
          2
        ),
      ],
      { type: "application/json" }
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `notes-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function importBackup(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        if (!Array.isArray(data.notes)) throw new Error("格式錯誤");
        if (
          !confirm(
            `將匯入 ${data.notes.length} 則筆記，並與現有筆記合併。確定繼續？`
          )
        ) {
          return;
        }

        const folderIdMap = new Map();
        if (Array.isArray(data.folders)) {
          data.folders.forEach((incoming) => {
            const name = (incoming.name || "").trim();
            if (!name) return;
            let existing = state.folders.find(
              (f) => f.name.toLowerCase() === name.toLowerCase()
            );
            if (!existing) {
              existing = normalizeFolder({ name, createdAt: incoming.createdAt || now() });
              state.folders.push(existing);
            }
            if (incoming.id) folderIdMap.set(incoming.id, existing.id);
          });
        }

        const existingIds = new Set(state.notes.map((n) => n.id));
        data.notes.forEach((note) => {
          if (!note.id || existingIds.has(note.id)) note.id = uid();
          if (!Array.isArray(note.blocks) || note.blocks.length === 0) {
            note.blocks = defaultBlocks();
          }
          note.blocks = note.blocks.map((b) => normalizeBlock(b));
          note.createdAt = note.createdAt || now();
          note.updatedAt = note.updatedAt || now();
          if (note.folderId && folderIdMap.has(note.folderId)) {
            note.folderId = folderIdMap.get(note.folderId);
          } else if (note.folderId && !state.folders.some((f) => f.id === note.folderId)) {
            note.folderId = null;
          }
          state.notes.push(note);
        });
        state.activeId = state.notes[0]?.id || null;
        persistStore();
        renderAll();
        alert("匯入完成！");
      } catch {
        alert("無法讀取備份檔，請確認檔案格式正確。");
      }
    };
    reader.readAsText(file);
  }

  function bindEvents() {
    bindAgentEvents();
    document.getElementById("btn-new-note").addEventListener("click", createNote);
    document.getElementById("btn-new-folder").addEventListener("click", createFolder);
    document.getElementById("btn-reload").addEventListener("click", () => {
      reloadFromServer({ force: true });
    });

    if (els.folderSelect) {
      els.folderSelect.addEventListener("change", () => {
        moveActiveNoteToFolder(els.folderSelect.value || null);
      });
    }

    els.title.addEventListener("input", () => {
      const note = getActiveNote();
      if (!note) return;
      note.title = els.title.value;
      touchNote(note);
    });

    els.workspace.addEventListener("paste", (e) => tryHandleImagePaste(e), true);

    els.editor.tabIndex = 0;
    els.editor.addEventListener("click", (e) => {
      if (e.target !== els.editor) return;
      const note = getActiveNote();
      if (!note?.blocks.length) return;
      focusBlock(note.blocks[note.blocks.length - 1].id);
    });

    els.search.addEventListener("input", () => {
      state.search = els.search.value;
      renderNoteList();
    });

    els.toolbar.addEventListener("click", (e) => {
      if (e.target.closest("#btn-insert-image") || e.target.closest("#btn-insert-pdf")) {
        return;
      }
      const btn = e.target.closest(".tool-btn");
      if (!btn) return;
      const note = getActiveNote();
      if (!note || !state.focusedBlockId) return;
      const block = note.blocks.find((b) => b.id === state.focusedBlockId);
      if (!block) return;
      setBlockType(block, btn.dataset.type, note);
    });

    document.getElementById("btn-insert-image").addEventListener("click", () => {
      document.getElementById("image-input").click();
    });

    document.getElementById("btn-insert-pdf").addEventListener("click", () => {
      document.getElementById("pdf-input").click();
    });

    const imageInput = document.getElementById("image-input");
    imageInput.addEventListener("change", async () => {
      const file = imageInput.files?.[0];
      imageInput.value = "";
      const note = getActiveNote();
      if (!file || !note) return;
      syncEditorToNote();
      let block = note.blocks.find((b) => b.id === state.focusedBlockId);
      if (!block) block = note.blocks[note.blocks.length - 1];
      await insertImageFromFile(note, block, file);
    });

    const pdfInput = document.getElementById("pdf-input");
    pdfInput.addEventListener("change", async () => {
      const file = pdfInput.files?.[0];
      pdfInput.value = "";
      const note = getActiveNote();
      if (!file || !note) return;
      syncEditorToNote();
      let block = note.blocks.find((b) => b.id === state.focusedBlockId);
      if (!block) block = note.blocks[note.blocks.length - 1];
      await insertPdfFromFile(note, block, file);
    });

    els.editor.addEventListener("dragover", (e) => {
      e.preventDefault();
      els.editor.classList.add("drag-over");
    });
    els.editor.addEventListener("dragleave", () => {
      els.editor.classList.remove("drag-over");
    });
    els.editor.addEventListener("drop", async (e) => {
      e.preventDefault();
      els.editor.classList.remove("drag-over");
      const note = getActiveNote();
      const file = e.dataTransfer?.files?.[0];
      if (!note || !file) return;
      syncEditorToNote();
      let block = note.blocks.find((b) => b.id === state.focusedBlockId);
      if (!block) block = note.blocks[note.blocks.length - 1];
      if (file.type?.startsWith("image/")) {
        await insertImageFromFile(note, block, file);
        return;
      }
      if (isPdfFile(file)) {
        await insertPdfFromFile(note, block, file);
      }
    });

    document.getElementById("btn-export").addEventListener("click", exportBackup);

    const importInput = document.getElementById("import-file");
    document.getElementById("btn-import").addEventListener("click", () => importInput.click());
    importInput.addEventListener("change", () => {
      const file = importInput.files?.[0];
      if (file) importBackup(file);
      importInput.value = "";
    });

    document.addEventListener("click", (e) => {
      if (!els.slashMenu.contains(e.target)) hideSlashMenu();
    });

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) pollRemoteChanges();
    });
    window.addEventListener("focus", () => {
      pollRemoteChanges();
    });

    window.addEventListener("beforeunload", () => {
      syncEditorToNote();
      if (state.isDirty) {
        fetch(API_STORE, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            notes: state.notes,
            folders: state.folders,
            activeId: state.activeId,
            activeFolderId: state.activeFolderId,
          }),
          keepalive: true,
        });
      }
    });

    document.getElementById("btn-sync-reload").addEventListener("click", () => {
      reloadFromServer({ force: true });
    });
    document.getElementById("btn-sync-dismiss").addEventListener("click", hideSyncBanner);
  }

  async function checkMediaSupport() {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      if (!res.ok) return false;
      const data = await res.json();
      return !!(data.images && data.files);
    } catch {
      return false;
    }
  }

  async function init() {
    await migrateLocalStorageIfNeeded();

    try {
      const data = await fetchStore();
      if (!data.unchanged) {
        applyStoreData(data, { rerender: false });
      }
      const mediaOk = await checkMediaSupport();
      if (!mediaOk) {
        els.saveStatus.textContent = "圖片／PDF 需重啟筆記本服務";
      }
    } catch {
      const local = loadStoreFromLocal();
      state.notes = local.notes.map((note) => ({
        ...note,
        folderId: note.folderId || null,
        blocks: (note.blocks || defaultBlocks()).map((b) => normalizeBlock(b)),
      }));
      state.folders = (local.folders || []).map((f) => normalizeFolder(f));
      state.activeId = local.activeId;
      state.activeFolderId = local.activeFolderId || FOLDER_ALL;
      els.saveStatus.textContent = "請執行 start_notes.py 以啟用共用儲存";
    }

    if (state.notes.length === 0) {
      const welcome = defaultNote();
      welcome.title = "歡迎使用筆記本";
      welcome.blocks = [
        { id: uid(), type: "h1", content: "歡迎使用筆記本", checked: false, alt: "" },
        {
          id: uid(),
          type: "paragraph",
          content: "這裡可以直接打字，不需要學 Markdown。就像寫 Word 或 Notion 一樣。",
          checked: false,
          alt: "",
        },
        { id: uid(), type: "h2", content: "基本操作", checked: false, alt: "" },
        { id: uid(), type: "bullet", content: "左側可新增資料夾（例如：工作用、實做筆記）來分類", checked: false, alt: "" },
        { id: uid(), type: "bullet", content: "點「重新載入」可立刻同步 AI 或其他地方寫入的內容", checked: false, alt: "" },
        { id: uid(), type: "bullet", content: "上方工具列可切換：標題、清單、待辦", checked: false, alt: "" },
        { id: uid(), type: "bullet", content: "Ctrl+V 或拖曳可貼上圖片；也可插入 PDF 並直接預覽", checked: false, alt: "" },
        { id: uid(), type: "todo", content: "試著勾選這個待辦事項", checked: false, alt: "" },
        {
          id: uid(),
          type: "paragraph",
          content: "內容存在 notes-data/store.json，你與 AI 可共同編輯。開著時會約每 2 秒自動同步。",
          checked: false,
          alt: "",
        },
      ];
      state.notes.push(welcome);
      state.activeId = welcome.id;
      try {
        await persistStoreToServer();
      } catch {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            notes: state.notes,
            folders: state.folders,
            activeId: state.activeId,
            activeFolderId: state.activeFolderId,
          })
        );
      }
    }

    bindEvents();
    document.body.classList.add("agent-off");
    try {
      state.agentCollapsed = localStorage.getItem(AGENT_COLLAPSE_KEY) === "1";
    } catch {
      state.agentCollapsed = true;
    }
    renderAgentWelcome();
    await loadAgentConfigToForm();
    renderAll();
    startPolling();
  }

  init();
})();
