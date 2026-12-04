/*
 * Copyright (c) 2026 ihemanshumishra. All Rights Reserved.
 * Governed by the ChatSweep Proprietary License (see LICENSE).
 * Unauthorized redistribution, Chrome Web Store re-uploading, or commercial use
 * without an active renewed license is strictly prohibited.
 */

const MESSENGER_HOME_URL = "https://www.facebook.com/messages/";

function isSupportedMessengerUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();

    if (host === "www.messenger.com" || host === "messenger.com") {
      return true;
    }
    if (
      (host === "www.facebook.com" ||
        host === "web.facebook.com" ||
        host === "m.facebook.com") &&
      (path === "/messages" || path.startsWith("/messages/"))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function enableSidePanelBehavior() {
  try {
    if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    }
  } catch {
    // Ignore errors in environments where sidePanel behavior is already locked
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void enableSidePanelBehavior();
});

chrome.runtime.onStartup.addListener(() => {
  void enableSidePanelBehavior();
});

void enableSidePanelBehavior();

function serializeTab(tab) {
  if (!tab || typeof tab.id !== "number") {
    return null;
  }
  const url = tab.url || tab.pendingUrl || "";
  return {
    id: tab.id,
    url,
    title: tab.title || "",
    status: tab.status || "complete",
    supported: isSupportedMessengerUrl(url)
  };
}

async function getActiveTabInfo() {
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tabs && tabs.length > 0) {
      return serializeTab(tabs[0]);
    }
    const currentTabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (currentTabs && currentTabs.length > 0) {
      return serializeTab(currentTabs[0]);
    }
    return null;
  } catch {
    return null;
  }
}

function sendTabMessageSafe(tabId, message) {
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

function sendRuntimeMessageSafe(message) {
  try {
    chrome.runtime.sendMessage(message, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    // Side panel might be closed
  }
}

async function ensureContentScript(tabId) {
  if (typeof tabId !== "number" || tabId < 0) {
    return { ok: false, error: "Invalid tab id." };
  }

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return { ok: false, error: "Active tab is unavailable." };
  }

  const url = tab?.url || tab?.pendingUrl || "";
  if (!isSupportedMessengerUrl(url)) {
    return { ok: false, error: "Active tab is not a supported Messenger page." };
  }

  const existing = await sendTabMessageSafe(tabId, { type: "CHATSWEEP_PING" });
  if (existing && existing.ok) {
    return { ok: true, injected: false };
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"]
    });
    const verified = await sendTabMessageSafe(tabId, { type: "CHATSWEEP_PING" });
    if (verified && verified.ok) {
      return { ok: true, injected: true };
    }
    return { ok: false, error: "Content script did not respond after injection." };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : "Failed to inject ChatSweep content script."
    };
  }
}

async function openOrFocusMessenger(requestedUrl) {
  const targetUrl = isSupportedMessengerUrl(requestedUrl)
    ? requestedUrl
    : MESSENGER_HOME_URL;

  try {
    const tabs = await chrome.tabs.query({});
    const existing = tabs.find((tab) =>
      isSupportedMessengerUrl(tab.url || tab.pendingUrl || "")
    );

    if (existing && typeof existing.id === "number") {
      await chrome.tabs.update(existing.id, { active: true });
      if (typeof existing.windowId === "number") {
        await chrome.windows.update(existing.windowId, { focused: true });
      }
      return { ok: true, tab: serializeTab(existing), reused: true };
    }

    const created = await chrome.tabs.create({ url: targetUrl, active: true });
    return { ok: true, tab: serializeTab(created), reused: false };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : "Could not open Messenger tab."
    };
  }
}

chrome.tabs.onActivated.addListener((activeInfo) => {
  sendRuntimeMessageSafe({
    type: "CHATSWEEP_TAB_CHANGED",
    reason: "activated",
    tabId: activeInfo.tabId
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === "complete") {
    sendRuntimeMessageSafe({
      type: "CHATSWEEP_TAB_CHANGED",
      reason: "updated",
      tabId,
      tab: serializeTab(tab)
    });
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  sendRuntimeMessageSafe({
    type: "CHATSWEEP_TAB_CHANGED",
    reason: "removed",
    tabId
  });
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) {
    sendRuntimeMessageSafe({
      type: "CHATSWEEP_TAB_CHANGED",
      reason: "window_focus"
    });
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  if (message.type === "CHATSWEEP_GET_ACTIVE_TAB") {
    void getActiveTabInfo().then((tab) => {
      sendResponse({ ok: true, tab });
    });
    return true;
  }

  if (message.type === "CHATSWEEP_ENSURE_CONTENT") {
    void ensureContentScript(message.tabId).then((result) => {
      sendResponse(result);
    });
    return true;
  }

  if (message.type === "CHATSWEEP_OPEN_MESSENGER") {
    void openOrFocusMessenger(message.url).then((result) => {
      sendResponse(result);
    });
    return true;
  }

  if (
    message.type === "CHATSWEEP_PAGE_STATE" ||
    message.type === "CHATSWEEP_OPERATION_STATE"
  ) {
    if (sender && sender.tab && typeof sender.tab.id === "number") {
      sendRuntimeMessageSafe({
        ...message,
        tabId: sender.tab.id
      });
    }
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
