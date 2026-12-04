/*
 * Copyright (c) 2026 ihemanshumishra. All Rights Reserved.
 * Governed by the ChatSweep Proprietary License (see LICENSE).
 * Unauthorized redistribution, Chrome Web Store re-uploading, or commercial use
 * without an active renewed license is strictly prohibited.
 */

(() => {
  if (globalThis.__chatsweepContentLoaded) {
    return;
  }
  globalThis.__chatsweepContentLoaded = true;

  const SPEED_PRESETS = {
    super: {
      instantObserver: true,
      interThreadMs: 0,
      hoverMs: 0,
      menuWaitMs: 650,
      actionWaitMs: 450,
      confirmWaitMs: 900,
      settleWaitMs: 900,
      scrollWaitMs: 1200,
      microYieldMs: 25
    },
    fast: {
      instantObserver: false,
      interThreadMs: 800,
      hoverMs: 70,
      menuWaitMs: 900,
      actionWaitMs: 650,
      confirmWaitMs: 1200,
      settleWaitMs: 1200,
      scrollWaitMs: 850,
      microYieldMs: 60
    },
    normal: {
      instantObserver: false,
      interThreadMs: 1500,
      hoverMs: 110,
      menuWaitMs: 1100,
      actionWaitMs: 800,
      confirmWaitMs: 1400,
      settleWaitMs: 1500,
      scrollWaitMs: 950,
      microYieldMs: 80
    },
    slow: {
      instantObserver: false,
      interThreadMs: 2500,
      hoverMs: 160,
      menuWaitMs: 1300,
      actionWaitMs: 950,
      confirmWaitMs: 1600,
      settleWaitMs: 1800,
      scrollWaitMs: 1100,
      microYieldMs: 100
    }
  };

  const TRASH_SVG_PREFIXES = ["M8.75.5A2.25", "M6 7h12v13"];
  const ARCHIVE_SVG_PREFIXES = ["M12.78 7.22a.75"];
  const MORE_SVG_PREFIXES = ["M2.25 10a1.75", "1.75 1.75"];

  const runtime = {
    runId: 0,
    speed: "super",
    stopRequested: false,
    paused: false,
    pausedByVisibility: false,
    pauseWaiters: [],
    operation: {
      status: "idle",
      operation: null,
      processed: 0,
      totalHint: 0,
      message: ""
    }
  };

  class AbortSweepError extends Error {
    constructor(message = "Stopped by user") {
      super(message);
      this.name = "AbortSweepError";
    }
  }

  function getSpeedConfig() {
    return SPEED_PRESETS[runtime.speed] || SPEED_PRESETS.super;
  }

  function sendRuntimeState(type, extra = {}) {
    if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
      return;
    }
    try {
      chrome.runtime.sendMessage({ type, ...extra }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Side panel may be closed
    }
  }

  function updateOperationState(patch) {
    runtime.operation = {
      ...runtime.operation,
      ...patch
    };
    sendRuntimeState("CHATSWEEP_OPERATION_STATE", {
      operation: { ...runtime.operation }
    });
  }

  function checkNotAborted(runId) {
    if (runtime.stopRequested || runId !== runtime.runId) {
      throw new AbortSweepError();
    }
  }

  async function waitIfPaused(runId) {
    checkNotAborted(runId);
    while (runtime.paused) {
      await new Promise((resolve) => {
        runtime.pauseWaiters.push(resolve);
      });
      checkNotAborted(runId);
    }
  }

  function releasePauseWaiters() {
    const waiters = runtime.pauseWaiters.splice(0, runtime.pauseWaiters.length);
    for (const resolve of waiters) {
      resolve();
    }
  }

  function sleepAbortable(ms, runId) {
    if (ms <= 0) {
      checkNotAborted(runId);
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const started = performance.now();
      const timer = setInterval(() => {
        if (runtime.stopRequested || runId !== runtime.runId) {
          clearInterval(timer);
          reject(new AbortSweepError());
          return;
        }
        if (performance.now() - started >= ms) {
          clearInterval(timer);
          resolve();
        }
      }, Math.min(40, ms));
    });
  }

  async function paceDelay(ms, runId) {
    await waitIfPaused(runId);
    await sleepAbortable(ms, runId);
    await waitIfPaused(runId);
  }

  function waitForDomCondition(predicate, rootNode = document.body, timeoutMs = 800, runId = runtime.runId) {
    return new Promise((resolve, reject) => {
      if (runtime.stopRequested || runId !== runtime.runId) {
        reject(new AbortSweepError());
        return;
      }

      try {
        const immediate = predicate();
        if (immediate) {
          resolve(immediate);
          return;
        }
      } catch {
        // Ignore transient DOM predicate error
      }

      const targetRoot = rootNode || document.documentElement;
      if (!targetRoot) {
        resolve(null);
        return;
      }

      let settled = false;
      let observer = null;
      let timeoutId = null;
      let abortInterval = null;

      const cleanup = () => {
        if (observer) {
          observer.disconnect();
          observer = null;
        }
        if (timeoutId !== null) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
        if (abortInterval !== null) {
          clearInterval(abortInterval);
          abortInterval = null;
        }
      };

      const tryEvaluate = () => {
        if (settled) {
          return;
        }
        if (runtime.stopRequested || runId !== runtime.runId) {
          settled = true;
          cleanup();
          reject(new AbortSweepError());
          return;
        }
        try {
          const result = predicate();
          if (result) {
            settled = true;
            cleanup();
            resolve(result);
          }
        } catch {
          // Continue observing mutations
        }
      };

      observer = new MutationObserver(() => {
        tryEvaluate();
      });

      observer.observe(targetRoot, {
        childList: true,
        subtree: true,
        attributes: true
      });

      abortInterval = setInterval(() => {
        if (runtime.stopRequested || runId !== runtime.runId) {
          settled = true;
          cleanup();
          reject(new AbortSweepError());
        }
      }, 45);

      timeoutId = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        try {
          resolve(predicate() || null);
        } catch {
          resolve(null);
        }
      }, timeoutMs);
    });
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) {
      return false;
    }
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function normalizeText(el) {
    return (el && (el.textContent || el.innerText) ? el.textContent || el.innerText : "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function isInsideOverlay(el) {
    return Boolean(el && el.closest && el.closest('[role="dialog"], [role="menu"]'));
  }

  function isArchivedView() {
    const path = (location.pathname || "").toLowerCase();
    if (path.includes("/archived")) {
      return true;
    }
    const headers = document.querySelectorAll("h1, h2, [role='heading'], [aria-current='page']");
    for (const heading of headers) {
      if (!isElementVisible(heading)) {
        continue;
      }
      const txt = normalizeText(heading);
      if (txt === "archived chats" || txt === "archived threads") {
        return true;
      }
    }
    return false;
  }

  function getRowContainer(node) {
    if (!node) {
      return null;
    }
    const container =
      node.closest('[data-virtualized-list-anchor]') ||
      node.closest('[data-testid="mwthreadlist-item"]') ||
      node.closest('[data-testid="conversation_row"]') ||
      node.closest('[role="row"]') ||
      node.closest('[role="listitem"]');
    return container || node;
  }

  function findVisibleThreadRows() {
    const seenContainers = new Set();
    const rows = [];

    const candidates = document.querySelectorAll(
      [
        'a[href*="/messages/t/"]',
        'a[href*="/messages/e2ee/t/"]',
        'a[href*="/t/"]',
        '[data-virtualized-list-anchor]',
        '[data-testid="mwthreadlist-item"]',
        '[data-testid="conversation_row"]',
        '[role="main"] [role="listitem"]',
        '[role="main"] [role="row"]',
        '[role="grid"] [role="row"]'
      ].join(", ")
    );

    for (const candidate of candidates) {
      if (isInsideOverlay(candidate)) {
        continue;
      }
      const container = getRowContainer(candidate);
      if (!container || seenContainers.has(container) || isInsideOverlay(container)) {
        continue;
      }
      if (!isElementVisible(container)) {
        continue;
      }

      const rect = container.getBoundingClientRect();
      if (rect.height < 36 || rect.width < 120) {
        continue;
      }

      const hasThreadLink = Boolean(
        container.matches('a[href*="/t/"]') || container.querySelector('a[href*="/t/"]')
      );
      const isRowRole =
        container.hasAttribute("data-virtualized-list-anchor") ||
        container.getAttribute("data-testid") === "mwthreadlist-item" ||
        container.getAttribute("data-testid") === "conversation_row" ||
        container.getAttribute("role") === "listitem" ||
        container.getAttribute("role") === "row";

      if (!hasThreadLink && !isRowRole) {
        continue;
      }

      seenContainers.add(container);
      rows.push(container);
    }

    rows.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    return rows;
  }

  function getRowKey(row) {
    if (!row) {
      return "";
    }
    const anchor = row.matches('a[href*="/t/"]')
      ? row
      : row.querySelector('a[href*="/t/"]');
    if (anchor) {
      const href = anchor.getAttribute("href") || "";
      const match = href.match(/\/(?:e2ee\/)?t\/([^/?#]+)/i);
      if (match && match[1]) {
        return `t:${match[1]}`;
      }
      if (href) {
        return `href:${href.split("?")[0]}`;
      }
    }

    const rowId = row.getAttribute("data-testid") || row.id || "";
    const text = normalizeText(row).slice(0, 80);
    return `${rowId}|${text}`;
  }

  function dispatchHoverEvents(target) {
    if (!target) {
      return;
    }
    const rect = target.getBoundingClientRect();
    const clientX = Math.round(rect.left + Math.min(24, rect.width / 2));
    const clientY = Math.round(rect.top + Math.min(24, rect.height / 2));

    const eventInit = {
      bubbles: true,
      cancelable: false,
      view: window,
      clientX,
      clientY
    };

    for (const type of ["pointerenter", "pointerover", "mouseenter", "mouseover", "mousemove"]) {
      try {
        const EventCtor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
        target.dispatchEvent(new EventCtor(type, eventInit));
      } catch {
        target.dispatchEvent(new MouseEvent(type, eventInit));
      }
    }
  }

  function isThreeDotSvg(svg) {
    if (!svg) {
      return false;
    }
    const circles = svg.querySelectorAll("circle");
    if (circles.length === 3) {
      return true;
    }
    const paths = svg.querySelectorAll("path");
    for (const pathEl of paths) {
      const d = pathEl.getAttribute("d") || "";
      if (MORE_SVG_PREFIXES.some((prefix) => d.includes(prefix))) {
        return true;
      }
    }
    return false;
  }

  function findMoreButtonInRow(row) {
    if (!row || !row.isConnected) {
      return null;
    }

    const searchScopes = [row];
    if (row.parentElement && row.parentElement.children.length <= 4) {
      searchScopes.push(row.parentElement);
    }

    for (const scope of searchScopes) {
      const labeledButtons = scope.querySelectorAll(
        'button, [role="button"]'
      );
      for (const btn of labeledButtons) {
        if (!isElementVisible(btn)) {
          continue;
        }
        const aria = (btn.getAttribute("aria-label") || "").toLowerCase();
        const title = (btn.getAttribute("title") || "").toLowerCase();
        const label = `${aria} ${title}`.trim();
        if (
          label.includes("more") ||
          label.includes("menu") ||
          label.includes("option") ||
          label.includes("action")
        ) {
          return btn;
        }
        if (btn.querySelector("svg") && isThreeDotSvg(btn.querySelector("svg"))) {
          return btn;
        }
      }
    }

    return null;
  }

  function dispatchRealClick(el) {
    if (!el) {
      return;
    }
    const rect = el.getBoundingClientRect();
    const clientX = Math.round(rect.left + rect.width / 2);
    const clientY = Math.round(rect.top + rect.height / 2);
    const opts = { bubbles: true, cancelable: true, view: window, clientX, clientY, button: 0 };

    try {
      el.dispatchEvent(new PointerEvent("pointerdown", opts));
      el.dispatchEvent(new MouseEvent("mousedown", opts));
      el.dispatchEvent(new PointerEvent("pointerup", opts));
      el.dispatchEvent(new MouseEvent("mouseup", opts));
    } catch {
      // Fallback to native click
    }
    el.click();
  }

  function findVisibleMenuItems() {
    const items = document.querySelectorAll(
      '[role="menu"] [role="menuitem"], [role="menu"] [role="button"], [role="menu"] button'
    );
    return Array.from(items).filter((el) => isElementVisible(el));
  }

  function matchMenuActionItem(operation) {
    const items = findVisibleMenuItems();
    if (items.length === 0) {
      return null;
    }

    for (const item of items) {
      const label = `${normalizeText(item)} ${(item.getAttribute("aria-label") || "").toLowerCase()}`.trim();

      if (operation === "delete") {
        if (
          label.includes("delete chat") ||
          label.includes("delete conversation") ||
          label === "delete"
        ) {
          return item;
        }
        const svgPaths = item.querySelectorAll("svg path");
        for (const p of svgPaths) {
          const d = p.getAttribute("d") || "";
          if (TRASH_SVG_PREFIXES.some((prefix) => d.startsWith(prefix))) {
            return item;
          }
        }
      } else if (operation === "archive") {
        if (
          !label.includes("unarchive") &&
          (label.includes("archive chat") ||
            label.includes("archive conversation") ||
            label === "archive")
        ) {
          return item;
        }
        const svgPaths = item.querySelectorAll("svg path");
        for (const p of svgPaths) {
          const d = p.getAttribute("d") || "";
          if (ARCHIVE_SVG_PREFIXES.some((prefix) => d.startsWith(prefix))) {
            return item;
          }
        }
      } else if (operation === "unarchive") {
        if (
          label.includes("unarchive") ||
          label.includes("restore") ||
          label.includes("move to inbox")
        ) {
          return item;
        }
        const svgPaths = item.querySelectorAll("svg path");
        for (const p of svgPaths) {
          const d = p.getAttribute("d") || "";
          if (ARCHIVE_SVG_PREFIXES.some((prefix) => d.startsWith(prefix))) {
            return item;
          }
        }
      }
    }

    return null;
  }

  function findConfirmDeleteButton() {
    const dialogs = document.querySelectorAll('[role="dialog"], [aria-modal="true"]');
    for (const dialog of dialogs) {
      if (!isElementVisible(dialog)) {
        continue;
      }
      const buttons = dialog.querySelectorAll('button, [role="button"]');
      const candidates = [];
      for (const btn of buttons) {
        if (!isElementVisible(btn)) {
          continue;
        }
        if (btn.getAttribute("aria-disabled") === "true" || btn.disabled) {
          continue;
        }
        const label = `${normalizeText(btn)} ${(btn.getAttribute("aria-label") || "").toLowerCase()}`.trim();
        if (label.includes("cancel") || label === "close") {
          continue;
        }
        if (
          label === "delete chat" ||
          label === "delete conversation" ||
          label === "delete"
        ) {
          candidates.push(btn);
        }
      }
      if (candidates.length > 0) {
        return candidates[candidates.length - 1];
      }
    }
    return null;
  }

  async function openMenuForRow(row, runId) {
    const cfg = getSpeedConfig();
    const anchor = row.querySelector('a[href*="/t/"]') || row;

    dispatchHoverEvents(row);
    dispatchHoverEvents(anchor);
    if (cfg.hoverMs > 0) {
      await paceDelay(cfg.hoverMs, runId);
    }

    let moreBtn = await waitForDomCondition(
      () => findMoreButtonInRow(row),
      row.parentElement || document.body,
      cfg.menuWaitMs,
      runId
    );

    if (!moreBtn) {
      const rect = row.getBoundingClientRect();
      row.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          view: window,
          button: 2,
          clientX: Math.round(rect.left + rect.width / 2),
          clientY: Math.round(rect.top + rect.height / 2)
        })
      );
      const menuFromContext = await waitForDomCondition(
        () => (findVisibleMenuItems().length > 0 ? true : null),
        document.body,
        cfg.actionWaitMs,
        runId
      );
      return Boolean(menuFromContext);
    }

    dispatchRealClick(moreBtn);
    const menuOpened = await waitForDomCondition(
      () => (findVisibleMenuItems().length > 0 ? true : null),
      document.body,
      cfg.menuWaitMs,
      runId
    );
    return Boolean(menuOpened);
  }

  function closeDanglingMenus() {
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        keyCode: 27,
        bubbles: true
      })
    );
  }

  function findScrollableContainer(seedRow) {
    let el = seedRow ? seedRow.parentElement : null;
    while (el && el !== document.documentElement) {
      const style = getComputedStyle(el);
      const scrollableY =
        style.overflowY === "auto" ||
        style.overflowY === "scroll" ||
        style.overflow === "auto" ||
        style.overflow === "scroll";
      if (scrollableY && el.scrollHeight > el.clientHeight + 24) {
        return el;
      }
      el = el.parentElement;
    }
    return null;
  }

  async function scrollSidebarForMore(container, knownKeys, runId) {
    const cfg = getSpeedConfig();
    if (!container || !container.isConnected) {
      return false;
    }

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const beforeTop = container.scrollTop;
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);

      if (beforeTop >= maxTop - 2) {
        if (attempt > 0) {
          return false;
        }
        container.dispatchEvent(new Event("scroll", { bubbles: true }));
        const loadedAtEdge = await waitForDomCondition(
          () => {
            const currentRows = findVisibleThreadRows();
            for (const r of currentRows) {
              const k = getRowKey(r);
              if (k && !knownKeys.has(k)) {
                return true;
              }
            }
            return null;
          },
          container,
          Math.min(cfg.scrollWaitMs, 300),
          runId
        );
        return Boolean(loadedAtEdge);
      }

      const step = Math.max(420, Math.round(container.clientHeight * 0.85));
      container.scrollTop = Math.min(container.scrollHeight, beforeTop + step);
      container.dispatchEvent(new Event("scroll", { bubbles: true }));

      const loaded = await waitForDomCondition(
        () => {
          const currentRows = findVisibleThreadRows();
          for (const r of currentRows) {
            const k = getRowKey(r);
            if (k && !knownKeys.has(k)) {
              return true;
            }
          }
          return null;
        },
        container,
        cfg.scrollWaitMs,
        runId
      );

      if (loaded) {
        return true;
      }

      if (container.scrollTop <= beforeTop) {
        return false;
      }
    }

    return false;
  }

  async function processSingleRow(row, rowKey, operation, runId) {
    const cfg = getSpeedConfig();
    await waitIfPaused(runId);

    row.scrollIntoView({ block: "nearest" });
    const menuReady = await openMenuForRow(row, runId);
    if (!menuReady) {
      closeDanglingMenus();
      return false;
    }

    const menuItem = await waitForDomCondition(
      () => matchMenuActionItem(operation),
      document.body,
      cfg.actionWaitMs,
      runId
    );

    if (!menuItem) {
      closeDanglingMenus();
      return false;
    }

    dispatchRealClick(menuItem);

    if (operation === "delete") {
      const confirmBtn = await waitForDomCondition(
        () => findConfirmDeleteButton(),
        document.body,
        cfg.confirmWaitMs,
        runId
      );
      if (!confirmBtn) {
        closeDanglingMenus();
        return false;
      }
      dispatchRealClick(confirmBtn);
    }

    await waitForDomCondition(
      () => {
        if (!row.isConnected || !isElementVisible(row)) {
          return true;
        }
        const currentRows = findVisibleThreadRows();
        const stillSameKey = currentRows.some((r) => getRowKey(r) === rowKey);
        return stillSameKey ? null : true;
      },
      document.body,
      cfg.settleWaitMs,
      runId
    );

    return true;
  }

  async function runBulkOperation(operation) {
    const runId = ++runtime.runId;
    runtime.stopRequested = false;
    runtime.paused = false;
    runtime.pausedByVisibility = false;
    releasePauseWaiters();

    const actionVerb =
      operation === "delete"
        ? "Deleting"
        : operation === "archive"
          ? "Archiving"
          : "Restoring";

    updateOperationState({
      status: "running",
      operation,
      processed: 0,
      totalHint: findVisibleThreadRows().length,
      message: `${actionVerb} conversations...`
    });

    const failedKeys = new Set();
    let processed = 0;
    let lastScrollContainer = null;

    try {
      while (true) {
        await waitIfPaused(runId);
        const cfg = getSpeedConfig();

        const rows = findVisibleThreadRows();
        const allKeys = new Set();
        let targetRow = null;
        let targetKey = "";

        for (const r of rows) {
          const key = getRowKey(r);
          if (key) {
            allKeys.add(key);
          }
          if (!targetRow && key && !failedKeys.has(key)) {
            targetRow = r;
            targetKey = key;
          }
        }

        if (rows.length > 0) {
          const detectedContainer = findScrollableContainer(rows[rows.length - 1]);
          if (detectedContainer) {
            lastScrollContainer = detectedContainer;
          }
        }

        if (!targetRow) {
          const scrollTarget =
            (rows.length > 0 ? findScrollableContainer(rows[rows.length - 1]) : null) ||
            (lastScrollContainer && lastScrollContainer.isConnected ? lastScrollContainer : null);
          const gotMore = await scrollSidebarForMore(scrollTarget, allKeys, runId);
          if (gotMore) {
            continue;
          }
          break;
        }

        updateOperationState({
          status: "running",
          operation,
          processed,
          totalHint: Math.max(processed + rows.length, runtime.operation.totalHint),
          message: `${actionVerb} conversation ${processed + 1}...`
        });

        const ok = await processSingleRow(targetRow, targetKey, operation, runId);
        if (ok) {
          processed += 1;
          updateOperationState({
            status: "running",
            operation,
            processed,
            totalHint: Math.max(processed, runtime.operation.totalHint),
            message: `${actionVerb} (${processed} completed)...`
          });
        } else {
          failedKeys.add(targetKey);
        }

        const waitMs = cfg.instantObserver ? cfg.microYieldMs : cfg.interThreadMs;
        await paceDelay(waitMs, runId);
      }

      if (processed === 0 && failedKeys.size === 0) {
        updateOperationState({
          status: "completed",
          operation,
          processed: 0,
          totalHint: 0,
          message: "No visible conversations left to process."
        });
      } else if (processed === 0 && failedKeys.size > 0) {
        updateOperationState({
          status: "completed",
          operation,
          processed: 0,
          totalHint: failedKeys.size,
          message: "Could not find matching menu action on visible rows. Confirm Messenger language is English."
        });
      } else {
        updateOperationState({
          status: "completed",
          operation,
          processed,
          totalHint: processed,
          message: `Finished! Processed ${processed} ${processed === 1 ? "conversation" : "conversations"}.`
        });
      }
    } catch (err) {
      if (err && err.name === "AbortSweepError") {
        updateOperationState({
          status: "stopped",
          operation,
          processed,
          message: `Stopped after ${processed} ${processed === 1 ? "conversation" : "conversations"}.`
        });
      } else {
        updateOperationState({
          status: "error",
          operation,
          processed,
          message: err && err.message ? err.message : "Unexpected error while automating Messenger."
        });
      }
    }
  }

  function openArchivedChatsView() {
    const selectors = [
      'a[href*="/messages/archived"]',
      'a[href*="/archived"]',
      '[aria-label*="Archived chats" i]',
      '[aria-label*="Archived" i]'
    ];
    for (const selector of selectors) {
      const matches = document.querySelectorAll(selector);
      for (const el of matches) {
        if (!isElementVisible(el)) {
          continue;
        }
        dispatchRealClick(el);
        return { ok: true, method: "clicked" };
      }
    }

    const host = location.hostname.toLowerCase();
    const targetUrl =
      host === "messenger.com" || host === "www.messenger.com"
        ? `${location.origin}/archived/`
        : `${location.origin}/messages/archived/`;

    location.assign(targetUrl);
    return { ok: true, method: "navigated", targetUrl };
  }

  document.addEventListener("visibilitychange", () => {
    if (runtime.operation.status !== "running") {
      if (!document.hidden && runtime.paused && runtime.pausedByVisibility) {
        runtime.paused = false;
        runtime.pausedByVisibility = false;
        updateOperationState({
          status: "running",
          message: "Tab visible again — resuming ChatSweep..."
        });
        releasePauseWaiters();
      }
      return;
    }

    if (document.hidden && !runtime.paused) {
      runtime.paused = true;
      runtime.pausedByVisibility = true;
      updateOperationState({
        status: "paused",
        message: "Auto-paused while Messenger tab is hidden."
      });
    }
  });

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message.type !== "string") {
        return false;
      }

      if (message.type === "CHATSWEEP_PING") {
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === "CHATSWEEP_GET_PAGE_STATE") {
        sendResponse({
          url: location.href,
          title: document.title,
          archived: isArchivedView(),
          rowCount: findVisibleThreadRows().length,
          operation: { ...runtime.operation }
        });
        return false;
      }

      if (message.type === "CHATSWEEP_SET_SPEED") {
        if (typeof message.speed === "string" && SPEED_PRESETS[message.speed]) {
          runtime.speed = message.speed;
        }
        sendResponse({ ok: true, speed: runtime.speed });
        return false;
      }

      if (message.type === "CHATSWEEP_START_OPERATION") {
        if (
          runtime.operation.status === "running" ||
          runtime.operation.status === "paused"
        ) {
          sendResponse({ ok: false, error: "An operation is already in progress." });
          return false;
        }
        const op = message.operation;
        if (op !== "delete" && op !== "archive" && op !== "unarchive") {
          sendResponse({ ok: false, error: "Unsupported operation requested." });
          return false;
        }
        if (typeof message.speed === "string" && SPEED_PRESETS[message.speed]) {
          runtime.speed = message.speed;
        }
        void runBulkOperation(op);
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === "CHATSWEEP_PAUSE_OPERATION") {
        if (runtime.operation.status === "running") {
          runtime.paused = true;
          runtime.pausedByVisibility = false;
          updateOperationState({
            status: "paused",
            message: "Paused by user."
          });
        }
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === "CHATSWEEP_RESUME_OPERATION") {
        if (runtime.operation.status === "paused") {
          runtime.paused = false;
          runtime.pausedByVisibility = false;
          updateOperationState({
            status: "running",
            message: "Resuming ChatSweep..."
          });
          releasePauseWaiters();
        }
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === "CHATSWEEP_STOP_OPERATION") {
        if (
          runtime.operation.status === "running" ||
          runtime.operation.status === "paused"
        ) {
          runtime.stopRequested = true;
          runtime.paused = false;
          runtime.pausedByVisibility = false;
          releasePauseWaiters();
          updateOperationState({
            status: "stopped",
            message: `Stopping (${runtime.operation.processed} processed)...`
          });
        }
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === "CHATSWEEP_OPEN_ARCHIVED") {
        const res = openArchivedChatsView();
        sendResponse(res);
        return false;
      }

      return false;
    });
  }
})();
