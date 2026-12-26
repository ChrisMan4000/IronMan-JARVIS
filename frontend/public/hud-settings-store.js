/* The settings while the HUD runs: read once before anything draws (hud.html calls load), changed with JarvisSettings.set, and
   saved in the real file ~/.openjarvis/hud-settings.json. hud.html gets that file as hud-saved.json (served by Vite); saving
   goes through /v1/speech/hud-settings and is retried until the server answers. localStorage 'jvHudS' is only a copy.
   window.HUDS stays the same object for the whole session, because the other scripts keep a reference to it. */
/* exported JarvisSettings */
const JarvisSettings = (() => {
  'use strict';
  const { DEFAULTS, validSettings, fillSettings } = JarvisSettingsModel;
  const SETTINGS_URL = '/v1/speech/hud-settings';
  const STORAGE_KEY = 'jvHudS';
  const RETRY_MS = 3000;
  /** @typedef {(key: ?string) => void} SettingListener  key: the changed setting, null = any of them (file read, RESET) */
  /** @type {SettingListener[]} */
  const changeListeners = [];
  /** @type {((text: string, keepVisible: boolean) => void)[]} */
  const saveStateListeners = [];

  /** @param {string} text  @returns {Partial<HudSettings>} */
  function parseSettings(text) {
    try {
      return validSettings(JSON.parse(text));
    } catch {
      return {}; // damaged: the defaults and the other source count
    }
  }

  /* The saved file wins, and it is read synchronously: the server may still be starting, and browsers can clear localStorage on
     exit. */
  function readSavedFile() {
    try {
      const request = new XMLHttpRequest();
      request.open('GET', 'hud-saved.json', false);
      request.send();
      return request.status === 200 ? parseSettings(request.responseText) : {};
    } catch {
      return {}; // no web server that has the file: the copy in localStorage is used
    }
  }

  /** @returns {HudSettings} */
  function load() {
    const settings = { ...parseSettings(JarvisHud.readStorage(STORAGE_KEY) || '{}'), ...readSavedFile() };
    fillSettings(settings);
    return /** @type {HudSettings} */ (settings);
  }

  /** @param {?string} key */
  const announce = (key) => changeListeners.forEach((listener) => listener(key));
  /** @param {string} text  @param {boolean} [keepVisible] */
  const announceSaveState = (text, keepVisible = false) => saveStateListeners.forEach((listener) => listener(text, keepVisible));

  /* ---------- saving: read the file first, put only the changed keys on top, write it back. So a page that
     started before the server, or a second open HUD, never overwrites the file with old values. ---------- */
  /** @type {Record<string, any>} */
  const changed = {}; // keys not yet written to the file
  let syncTimer = 0;
  let isSyncing = false;
  let syncAgain = false;
  let lastSyncError = '';

  const saveLocalCopy = () => JarvisHud.writeStorage(STORAGE_KEY, JSON.stringify(window.HUDS));

  /** @param {number} ms */
  function scheduleSync(ms) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncFile, ms);
  }

  /** @param {RequestInit} options */
  async function requestFile(options) {
    const response = await fetch(SETTINGS_URL, options);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response;
  }

  async function readAndWriteFile() {
    const loaded = await (await requestFile({ cache: 'no-store' })).json();
    const isEmpty = !loaded || typeof loaded !== 'object' || !Object.keys(loaded).length;
    Object.assign(window.HUDS, validSettings(loaded), changed);
    saveLocalCopy();
    announce(null);
    const sent = { ...changed };
    if (!isEmpty && !Object.keys(sent).length) return;
    const headers = { 'Content-Type': 'application/json' };
    await requestFile({ method: 'POST', headers, body: JSON.stringify(window.HUDS) });
    for (const key in sent) {
      if (changed[key] === sent[key]) delete changed[key]; // else changed again meanwhile: next round
    }
    announceSaveState('SAVED · KEPT AFTER RESTART');
  }

  async function syncFile() {
    if (isSyncing) {
      syncAgain = true;
      return;
    }
    isSyncing = true;
    try {
      await readAndWriteFile();
      lastSyncError = '';
    } catch (error) {
      if (error.message !== lastSyncError) console.warn('hud settings: ' + error.message); // once, not every retry
      lastSyncError = error.message;
      if (Object.keys(changed).length) announceSaveState('NOT SAVED YET · RETRYING', true);
      scheduleSync(RETRY_MS);
    }
    isSyncing = false;
    if (syncAgain) {
      syncAgain = false;
      scheduleSync(0);
    }
  }

  /** @param {Partial<HudSettings>} values  @param {?string} key  what the listeners are told */
  function change(values, key) {
    Object.assign(window.HUDS, values);
    Object.assign(changed, values);
    saveLocalCopy();
    scheduleSync(300);
    announce(key);
  }

  return {
    load,
    sync: syncFile,
    /** @template {keyof HudSettings} K  @param {K} key  @param {HudSettings[K]} value */
    set: (key, value) => change({ [key]: value }, key),
    reset: () => change(DEFAULTS, null),
    /** @param {SettingListener} listener */
    onChange: (listener) => changeListeners.push(listener),
    /** @param {(text: string, keepVisible: boolean) => void} listener  keepVisible: until the next text */
    onSaveState: (listener) => saveStateListeners.push(listener),
  };
})();
