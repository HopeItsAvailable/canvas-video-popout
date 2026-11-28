'use strict';

function createStorageArea(areaName, onChangedListeners) {
  const store = new Map();

  return {
    _store: store,
    async get(keys) {
      if (keys === null || keys === undefined) {
        return Object.fromEntries(store.entries());
      }
      if (typeof keys === 'string') {
        return store.has(keys) ? { [keys]: structuredClone(store.get(keys)) } : {};
      }
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) {
          if (store.has(k)) out[k] = structuredClone(store.get(k));
        }
        return out;
      }
      if (typeof keys === 'object') {
        const out = {};
        for (const [k, defVal] of Object.entries(keys)) {
          out[k] = store.has(k) ? structuredClone(store.get(k)) : defVal;
        }
        return out;
      }
      return {};
    },
    async set(items) {
      const changes = {};
      for (const [k, v] of Object.entries(items || {})) {
        const oldValue = store.has(k) ? structuredClone(store.get(k)) : undefined;
        const newValue = structuredClone(v);
        store.set(k, newValue);
        changes[k] = { oldValue, newValue };
      }
      for (const listener of onChangedListeners) {
        listener(changes, areaName);
      }
    },
    async remove(keys) {
      const arr = Array.isArray(keys) ? keys : [keys];
      for (const k of arr) store.delete(k);
    }
  };
}

function createMockChrome() {
  const storageListeners = [];
  const runtimeListeners = [];
  const windowRemovedListeners = [];
  const windowBoundsListeners = [];
  const tabRemovedListeners = [];
  const tabAttachedListeners = [];
  const actionClickListeners = [];

  const local = createStorageArea('local', storageListeners);
  const session = createStorageArea('session', storageListeners);

  let nextWindowId = 100;
  let nextTabId = 500;
  const openWindows = new Map();
  const tabMessages = [];
  const runtimeMessages = [];
  const tabMessageHandlers = new Map();
  const dnrSessionRules = new Map();
  const dnrUpdateSessionRules = [];

  const api = {
    _calls: {
      windowsCreate: [],
      windowsUpdate: [],
      tabsUpdate: [],
      tabMessages,
      runtimeMessages,
      dnrUpdateSessionRules
    },
    _openWindows: openWindows,
    _dnrSessionRules: dnrSessionRules,
    _setTabMessageHandler(tabId, fn) {
      tabMessageHandlers.set(tabId, fn);
    },
    declarativeNetRequest: {
      async updateSessionRules({ removeRuleIds = [], addRules = [] } = {}) {
        const INT32_MAX = 2147483647;
        for (const id of removeRuleIds) {
          if (!Number.isInteger(id) || id < 1 || id > INT32_MAX) {
            throw new Error(`Invalid DNR rule id: ${id}`);
          }
        }
        for (const rule of addRules) {
          if (!rule || !Number.isInteger(rule.id) || rule.id < 1 || rule.id > INT32_MAX) {
            throw new Error(`Invalid DNR rule id: ${rule && rule.id}`);
          }
        }
        dnrUpdateSessionRules.push({
          removeRuleIds: structuredClone(removeRuleIds),
          addRules: structuredClone(addRules)
        });
        for (const id of removeRuleIds) {
          dnrSessionRules.delete(id);
        }
        for (const rule of addRules) {
          dnrSessionRules.set(rule.id, structuredClone(rule));
        }
      },
      async getSessionRules() {
        return Array.from(dnrSessionRules.values(), (rule) => structuredClone(rule));
      }
    },
    storage: {
      local,
      session,
      onChanged: {
        addListener(fn) {
          storageListeners.push(fn);
        },
        removeListener(fn) {
          const idx = storageListeners.indexOf(fn);
          if (idx !== -1) storageListeners.splice(idx, 1);
        }
      }
    },
    runtime: {
      id: 'mock-extension-id',
      getURL(p) {
        return `chrome-extension://mock-extension-id/${String(p || '').replace(/^\/+/, '')}`;
      },
      async sendMessage(msg) {
        runtimeMessages.push(msg);
        for (const listener of runtimeListeners) {
          let responded = false;
          let responseValue;
          const keepOpen = listener(msg, { tab: { id: 1, windowId: 10 }, frameId: 0 }, (val) => {
            responded = true;
            responseValue = val;
          });
          if (responded) return responseValue;
          if (keepOpen === true) {
            return new Promise((resolve) => {
              listener(msg, { tab: { id: 1, windowId: 10 }, frameId: 0 }, resolve);
            });
          }
        }
        return null;
      },
      onMessage: {
        addListener(fn) {
          runtimeListeners.push(fn);
        },
        removeListener(fn) {
          const idx = runtimeListeners.indexOf(fn);
          if (idx !== -1) runtimeListeners.splice(idx, 1);
        },
        _listeners: runtimeListeners
      }
    },
    tabs: {
      async sendMessage(tabId, message, options) {
        tabMessages.push({ tabId, message, options });
        const handler = tabMessageHandlers.get(tabId);
        if (handler) {
          return handler(message, options);
        }
        return { ok: true };
      },
      async get(tabId) {
        for (const win of openWindows.values()) {
          const tab = (win.tabs || []).find((t) => t.id === tabId);
          if (tab) return structuredClone(tab);
        }
        throw new Error('No tab with id: ' + tabId);
      },
      async query(queryInfo = {}) {
        const out = [];
        for (const win of openWindows.values()) {
          for (const tab of win.tabs || []) {
            if (queryInfo.windowId !== undefined && tab.windowId !== queryInfo.windowId) continue;
            if (queryInfo.url !== undefined && tab.url !== queryInfo.url) continue;
            out.push(structuredClone(tab));
          }
        }
        return out;
      },
      async move(tabId, moveProperties) {
        let movedTab = null;
        let oldWin = null;
        for (const win of openWindows.values()) {
          const idx = (win.tabs || []).findIndex((t) => t.id === tabId);
          if (idx !== -1) {
            movedTab = win.tabs.splice(idx, 1)[0];
            oldWin = win;
            break;
          }
        }
        if (!movedTab) throw new Error('No tab with id: ' + tabId);
        let targetWin = openWindows.get(moveProperties.windowId);
        if (!targetWin) {
          targetWin = { id: moveProperties.windowId, type: 'normal', tabs: [] };
          openWindows.set(moveProperties.windowId, targetWin);
        }
        movedTab.windowId = targetWin.id;
        targetWin.tabs.push(movedTab);
        for (const fn of tabAttachedListeners) {
          fn(tabId, { newWindowId: targetWin.id, newPosition: targetWin.tabs.length - 1 });
        }
        if (oldWin && oldWin.tabs.length === 0 && oldWin.id !== targetWin.id) {
          openWindows.delete(oldWin.id);
          for (const fn of windowRemovedListeners) fn(oldWin.id);
        }
        return structuredClone(movedTab);
      },
      async update(tabId, updateProperties) {
        api._calls.tabsUpdate.push({ tabId, updateProperties });
        for (const win of openWindows.values()) {
          const tab = (win.tabs || []).find((t) => t.id === tabId);
          if (tab && updateProperties.url) tab.url = updateProperties.url;
        }
        return { id: tabId, ...updateProperties };
      },
      onRemoved: {
        addListener(fn) {
          tabRemovedListeners.push(fn);
        }
      },
      onAttached: {
        addListener(fn) {
          tabAttachedListeners.push(fn);
        }
      }
    },
    windows: {
      async create(createData) {
        api._calls.windowsCreate.push(createData);
        const winId = nextWindowId++;
        const tabId = nextTabId++;
        const win = {
          id: winId,
          type: createData.type || 'normal',
          width: createData.width,
          height: createData.height,
          focused: Boolean(createData.focused),
          tabs: [{ id: tabId, windowId: winId, url: createData.url }]
        };
        openWindows.set(winId, win);
        return win;
      },
      async get(windowId) {
        const win = openWindows.get(windowId);
        if (!win) throw new Error('No window with id ' + windowId);
        return win;
      },
      async update(windowId, updateInfo) {
        api._calls.windowsUpdate.push({ windowId, updateInfo });
        const win = openWindows.get(windowId);
        if (win) Object.assign(win, updateInfo);
        return win || { id: windowId };
      },
      async remove(windowId) {
        openWindows.delete(windowId);
        for (const fn of windowRemovedListeners) fn(windowId);
      },
      onRemoved: {
        addListener(fn) {
          windowRemovedListeners.push(fn);
        }
      },
      onBoundsChanged: {
        addListener(fn) {
          windowBoundsListeners.push(fn);
        }
      }
    },
    action: {
      onClicked: {
        addListener(fn) {
          actionClickListeners.push(fn);
        }
      }
    }
  };

  return api;
}

module.exports = { createMockChrome };
