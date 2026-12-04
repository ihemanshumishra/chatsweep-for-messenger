/*
 * Copyright (c) 2026 ihemanshumishra. All Rights Reserved.
 * Governed by the ChatSweep Proprietary License (see LICENSE).
 * Unauthorized redistribution, Chrome Web Store re-uploading, or commercial use
 * without an active renewed license is strictly prohibited.
 */

const SPEED_STORAGE_KEY = "chatsweep_speed";
const VALID_SPEEDS = new Set(["super", "fast", "normal", "slow"]);

const state = {
  tab: null,
  connected: false,
  archived: false,
  speed: "super",
  operation: {
    status: "idle",
    operation: null,
    processed: 0,
    totalHint: 0,
    message: ""
  }
};

const els = {
  connectCard: document.querySelector(".chatsweep-card-connect"),
  connectionPill: document.getElementById("connectionPill"),
  statusDot: document.getElementById("statusDot"),
  connectionTitle: document.getElementById("connectionTitle"),
  connectionUrl: document.getElementById("connectionUrl"),
  refreshBtn: document.getElementById("refreshBtn"),
  openMessengerWrap: document.getElementById("openMessengerWrap"),
  openMessengerBtn: document.getElementById("openMessengerBtn"),

  viewBadge: document.getElementById("viewBadge"),
  speedSelect: document.getElementById("speedSelect"),
  deleteActionBtn: document.getElementById("deleteActionBtn"),
  archiveActionBtn: document.getElementById("archiveActionBtn"),
  restoreActionBtn: document.getElementById("restoreActionBtn"),
  restoreSubtitle: document.getElementById("restoreSubtitle"),
  inlineAlert: document.getElementById("inlineAlert"),

  progressPanel: document.getElementById("progressPanel"),
  progressIndicator: document.getElementById("progressIndicator"),
  progressPhase: document.getElementById("progressPhase"),
  progressMessage: document.getElementById("progressMessage"),
  processedBadge: document.getElementById("processedBadge"),
  progressBar: document.getElementById("progressBar"),
  progressControls: document.getElementById("progressControls"),
  pauseResumeBtn: document.getElementById("pauseResumeBtn"),
  stopBtn: document.getElementById("stopBtn"),

  confirmDeleteDialog: document.getElementById("confirmDeleteDialog"),
  cancelDeleteBtn: document.getElementById("cancelDeleteBtn"),
  confirmDeleteBtn: document.getElementById("confirmDeleteBtn")
};

function hasChromeApi() {
  return typeof chrome !== "undefined" && Boolean(chrome.runtime && chrome.runtime.id);
}

function sendRuntimeMessage(message) {
  if (!hasChromeApi()) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(response || null);
      });
    } catch {
      resolve(null);
    }
  });
}

function sendTabMessage(tabId, message) {
  if (!hasChromeApi() || !chrome.tabs || typeof tabId !== "number") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(response || null);
      });
    } catch {
      resolve(null);
    }
  });
}

function formatDisplayUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") {
    return "facebook.com/messages/";
  }
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./i, "");
    const pathname = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "/";
    return `${host}${pathname}`;
  } catch {
    return "facebook.com/messages/";
  }
}

function showInlineAlert(text, isError = false) {
  if (!text) {
    els.inlineAlert.textContent = "";
    els.inlineAlert.hidden = true;
    els.inlineAlert.classList.remove("is-error");
    return;
  }
  els.inlineAlert.textContent = text;
  els.inlineAlert.hidden = false;
  els.inlineAlert.classList.toggle("is-error", Boolean(isError));
}

function renderConnection() {
  const isConnected = Boolean(state.connected && state.tab && state.tab.supported);

  els.connectCard.classList.toggle("is-disconnected", !isConnected);
  els.connectionPill.textContent = isConnected ? "Connected" : "Disconnected";
  els.connectionPill.className = isConnected
    ? "chatsweep-pill chatsweep-pill-connected"
    : "chatsweep-pill chatsweep-pill-disconnected";

  els.statusDot.className = isConnected
    ? "chatsweep-status-dot chatsweep-dot-connected"
    : "chatsweep-status-dot chatsweep-dot-disconnected";

  els.connectionTitle.textContent = isConnected
    ? "Connected to Messenger"
    : "Messenger Not Active";

  els.connectionUrl.textContent = isConnected
    ? formatDisplayUrl(state.tab.url)
    : "facebook.com/messages/";

  els.openMessengerWrap.hidden = isConnected;

  els.viewBadge.textContent = state.archived ? "Archived" : "Inbox";
  els.viewBadge.classList.toggle("is-archived", Boolean(state.archived));

  els.restoreSubtitle.textContent = state.archived
    ? "Unarchive visible conversations back to Inbox"
    : "Open Archive helper to restore threads";
}

function renderActionsAvailability() {
  const opStatus = state.operation ? state.operation.status : "idle";
  const isBusy = opStatus === "running" || opStatus === "paused";
  const disabled = !state.connected || isBusy;

  els.deleteActionBtn.disabled = disabled;
  els.archiveActionBtn.disabled = disabled;
  els.restoreActionBtn.disabled = disabled;
}

function renderOperation() {
  const op = state.operation || {
    status: "idle",
    operation: null,
    processed: 0,
    totalHint: 0,
    message: ""
  };

  if (!op.status || op.status === "idle") {
    els.progressPanel.hidden = true;
    renderActionsAvailability();
    return;
  }

  els.progressPanel.hidden = false;

  const statusUpper = String(op.status).toUpperCase();
  els.progressPhase.textContent = statusUpper;
  els.progressMessage.textContent = op.message || "Working on your conversations...";
  const count = Number.isFinite(op.processed) ? op.processed : 0;
  els.processedBadge.textContent = `Processed: ${count} ${count === 1 ? "chat" : "chats"}`;

  els.progressIndicator.className = "chatsweep-progress-dot";
  if (op.status === "running") {
    els.progressIndicator.classList.add("is-running");
  } else if (op.status === "paused") {
    els.progressIndicator.classList.add("is-paused");
  } else if (op.status === "completed") {
    els.progressIndicator.classList.add("is-completed");
  } else {
    els.progressIndicator.classList.add("is-stopped");
  }

  const isActive = op.status === "running" || op.status === "paused";
  els.progressControls.hidden = !isActive;
  els.pauseResumeBtn.textContent = op.status === "paused" ? "Resume" : "Pause";

  if (op.status === "running") {
    if (op.totalHint > 0) {
      const pct = Math.min(95, Math.max(12, Math.round((count / op.totalHint) * 100)));
      els.progressBar.classList.remove("is-indeterminate");
      els.progressBar.style.width = `${pct}%`;
    } else {
      els.progressBar.classList.add("is-indeterminate");
    }
  } else if (op.status === "completed") {
    els.progressBar.classList.remove("is-indeterminate");
    els.progressBar.style.width = "100%";
  } else {
    els.progressBar.classList.remove("is-indeterminate");
    els.progressBar.style.width = count > 0 ? "50%" : "0%";
  }

  renderActionsAvailability();
}

function renderAll() {
  renderConnection();
  renderOperation();
}

async function loadSavedSpeed() {
  if (!hasChromeApi() || !chrome.storage || !chrome.storage.local) {
    els.speedSelect.value = state.speed;
    return;
  }
  try {
    const stored = await chrome.storage.local.get([SPEED_STORAGE_KEY]);
    const saved = stored && stored[SPEED_STORAGE_KEY];
    if (typeof saved === "string" && VALID_SPEEDS.has(saved)) {
      state.speed = saved;
    }
  } catch {
    state.speed = "super";
  }
  els.speedSelect.value = state.speed;
}

async function persistSpeed(speedValue) {
  state.speed = VALID_SPEEDS.has(speedValue) ? speedValue : "super";
  els.speedSelect.value = state.speed;

  if (hasChromeApi() && chrome.storage && chrome.storage.local) {
    try {
      await chrome.storage.local.set({ [SPEED_STORAGE_KEY]: state.speed });
    } catch {
      // Ignore storage write errors
    }
  }

  if (state.connected && state.tab) {
    await sendTabMessage(state.tab.id, {
      type: "CHATSWEEP_SET_SPEED",
      speed: state.speed
    });
  }
}

async function syncWithActiveTab() {
  const res = await sendRuntimeMessage({ type: "CHATSWEEP_GET_ACTIVE_TAB" });
  const tab = res && res.tab ? res.tab : null;
  state.tab = tab;

  if (!tab || !tab.supported) {
    state.connected = false;
    state.archived = false;
    state.operation = {
      status: "idle",
      operation: null,
      processed: 0,
      totalHint: 0,
      message: ""
    };
    renderAll();
    return;
  }

  const ensured = await sendRuntimeMessage({
    type: "CHATSWEEP_ENSURE_CONTENT",
    tabId: tab.id
  });

  if (!ensured || !ensured.ok) {
    state.connected = false;
    renderAll();
    if (tab.status === "loading") {
      showInlineAlert("Messenger is still loading. Click refresh once the inbox appears.", false);
    } else if (ensured && ensured.error) {
      showInlineAlert(ensured.error, true);
    }
    return;
  }

  const pageState = await sendTabMessage(tab.id, { type: "CHATSWEEP_GET_PAGE_STATE" });
  state.connected = Boolean(pageState);
  if (pageState) {
    state.archived = Boolean(pageState.archived);
    if (pageState.operation) {
      state.operation = pageState.operation;
    }
    showInlineAlert("");
  }

  renderAll();
}

async function startBulkOperation(operation) {
  showInlineAlert("");
  if (!state.connected || !state.tab) {
    showInlineAlert("Open Messenger in the active tab first.", true);
    return;
  }

  const ensured = await sendRuntimeMessage({
    type: "CHATSWEEP_ENSURE_CONTENT",
    tabId: state.tab.id
  });
  if (!ensured || !ensured.ok) {
    showInlineAlert((ensured && ensured.error) || "Could not connect to the Messenger tab.", true);
    return;
  }

  const response = await sendTabMessage(state.tab.id, {
    type: "CHATSWEEP_START_OPERATION",
    operation,
    speed: state.speed
  });

  if (!response || !response.ok) {
    showInlineAlert((response && response.error) || "Could not start the action on Messenger.", true);
    return;
  }

  await syncWithActiveTab();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function handleRestoreAction() {
  showInlineAlert("");
  if (!state.connected || !state.tab) {
    showInlineAlert("Open Messenger in the active tab first.", true);
    return;
  }

  if (state.archived) {
    await startBulkOperation("unarchive");
    return;
  }

  const openRes = await sendTabMessage(state.tab.id, { type: "CHATSWEEP_OPEN_ARCHIVED" });
  if (!openRes || !openRes.ok) {
    showInlineAlert(
      (openRes && openRes.error) ||
        "Could not open Archived chats automatically. Switch to Archived chats in Messenger, then click Restore Archived Chats again.",
      true
    );
    return;
  }

  showInlineAlert("Opening Archived chats in Messenger...", false);

  for (let attempt = 0; attempt < 8; attempt += 1) {
    await sleep(320);
    await syncWithActiveTab();
    if (state.connected && state.archived) {
      const pageState = await sendTabMessage(state.tab.id, { type: "CHATSWEEP_GET_PAGE_STATE" });
      if (pageState && pageState.rowCount > 0) {
        showInlineAlert("");
        await startBulkOperation("unarchive");
        return;
      }
      showInlineAlert(
        "Archived chats view opened. Once your archived threads finish loading, click Restore Archived Chats to unarchive them.",
        false
      );
      return;
    }
  }

  showInlineAlert(
    "Switched toward Archived chats. Once Messenger shows Archived chats, click Restore Archived Chats to unarchive them.",
    false
  );
}

function setupEventListeners() {
  els.refreshBtn.addEventListener("click", () => {
    void syncWithActiveTab();
  });

  els.openMessengerBtn.addEventListener("click", async () => {
    showInlineAlert("");
    const result = await sendRuntimeMessage({ type: "CHATSWEEP_OPEN_MESSENGER" });
    if (!result || !result.ok) {
      showInlineAlert((result && result.error) || "Unable to open Messenger tab.", true);
      return;
    }
    setTimeout(() => {
      void syncWithActiveTab();
    }, 350);
  });

  els.speedSelect.addEventListener("change", (event) => {
    void persistSpeed(event.target.value);
  });

  els.deleteActionBtn.addEventListener("click", () => {
    if (!state.connected) {
      showInlineAlert("Open Messenger in the active tab first.", true);
      return;
    }
    if (typeof els.confirmDeleteDialog.showModal === "function") {
      els.confirmDeleteDialog.showModal();
    } else {
      void startBulkOperation("delete");
    }
  });

  els.cancelDeleteBtn.addEventListener("click", () => {
    if (els.confirmDeleteDialog.open) {
      els.confirmDeleteDialog.close();
    }
  });

  els.confirmDeleteBtn.addEventListener("click", () => {
    if (els.confirmDeleteDialog.open) {
      els.confirmDeleteDialog.close();
    }
    void startBulkOperation("delete");
  });

  els.confirmDeleteDialog.addEventListener("click", (event) => {
    if (event.target === els.confirmDeleteDialog) {
      els.confirmDeleteDialog.close();
    }
  });

  els.archiveActionBtn.addEventListener("click", () => {
    void startBulkOperation("archive");
  });

  els.restoreActionBtn.addEventListener("click", () => {
    void handleRestoreAction();
  });

  els.pauseResumeBtn.addEventListener("click", async () => {
    if (!state.tab) {
      return;
    }
    const isPaused = state.operation && state.operation.status === "paused";
    const type = isPaused ? "CHATSWEEP_RESUME_OPERATION" : "CHATSWEEP_PAUSE_OPERATION";
    await sendTabMessage(state.tab.id, { type });
  });

  els.stopBtn.addEventListener("click", async () => {
    if (!state.tab) {
      return;
    }
    await sendTabMessage(state.tab.id, { type: "CHATSWEEP_STOP_OPERATION" });
  });

  if (hasChromeApi() && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message) => {
      if (!message || typeof message.type !== "string") {
        return;
      }

      if (message.type === "CHATSWEEP_TAB_CHANGED") {
        void syncWithActiveTab();
        return;
      }

      if (message.type === "CHATSWEEP_OPERATION_STATE") {
        if (state.tab && message.tabId === state.tab.id && message.operation) {
          state.operation = message.operation;
          renderOperation();
        }
        return;
      }

      if (message.type === "CHATSWEEP_PAGE_STATE") {
        if (state.tab && message.tabId === state.tab.id) {
          state.archived = Boolean(message.archived);
          if (message.operation) {
            state.operation = message.operation;
          }
          renderAll();
        }
      }
    });
  }
}

async function init() {
  setupEventListeners();
  await loadSavedSpeed();
  renderAll();
  await syncWithActiveTab();
}

void init();
