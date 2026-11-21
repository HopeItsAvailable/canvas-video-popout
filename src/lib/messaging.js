(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__CVP__ = root.__CVP__ || {};
  root.__CVP__.messaging = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function () {
  'use strict';

  function getChromeApi(overrideChrome) {
    if (overrideChrome) return overrideChrome;
    if (typeof chrome !== 'undefined' && chrome) return chrome;
    return null;
  }

  async function sendRuntimeMessage(message, overrideChrome) {
    const api = getChromeApi(overrideChrome);
    if (!api || !api.runtime || typeof api.runtime.sendMessage !== 'function') {
      return null;
    }
    try {
      return await api.runtime.sendMessage(message);
    } catch {
      return null;
    }
  }

  async function sendTabMessage(tabId, message, options, overrideChrome) {
    const api = getChromeApi(overrideChrome);
    if (!api || !api.tabs || typeof api.tabs.sendMessage !== 'function') {
      return null;
    }
    if (!Number.isInteger(tabId) || tabId < 0) {
      return null;
    }
    try {
      if (options && typeof options === 'object') {
        return await api.tabs.sendMessage(tabId, message, options);
      }
      return await api.tabs.sendMessage(tabId, message);
    } catch {
      return null;
    }
  }

  function getSessionStorage(overrideChrome) {
    const api = getChromeApi(overrideChrome);
    if (!api || !api.storage) return null;
    return api.storage.session || api.storage.local || null;
  }

  function getLocalStorage(overrideChrome) {
    const api = getChromeApi(overrideChrome);
    if (!api || !api.storage) return null;
    return api.storage.local || null;
  }

  async function storageGet(area, keys) {
    if (!area || typeof area.get !== 'function') return {};
    try {
      return (await area.get(keys)) || {};
    } catch {
      return {};
    }
  }

  async function storageSet(area, items) {
    if (!area || typeof area.set !== 'function') return false;
    try {
      await area.set(items);
      return true;
    } catch {
      return false;
    }
  }

  return Object.freeze({
    getChromeApi,
    sendRuntimeMessage,
    sendTabMessage,
    getSessionStorage,
    getLocalStorage,
    storageGet,
    storageSet
  });
});
