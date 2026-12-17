/**
 * Directory Auto-Save Manager.
 * Persists a user-chosen FileSystemDirectoryHandle in IndexedDB and writes
 * session `.groa.json` files every ~2 minutes ONLY when audio playback is paused.
 */

const DB_NAME = 'groa.fs.v1';
const STORE_NAME = 'handles';
const HANDLE_KEY = 'autosaveDir';
const NATIVE_DIR_KEY = 'groa.nativeSaveDir';
const MEDIA_DB_NAME = 'groa.media.v1';
const MEDIA_STORE_NAME = 'files';
const MEDIA_CHUNK_BYTES = 3 * 1024 * 1024; // 3 MiB binary IPC chunks

function hasNativeBridge() {
  return typeof window !== 'undefined' && Boolean(window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function');
}

const pendingNative = new Map();
let nativeListenerAttached = false;
let nativeReqSeq = 0;

function ensureNativeListener() {
  if (nativeListenerAttached || !hasNativeBridge()) return;
  nativeListenerAttached = true;
  window.chrome.webview.addEventListener('message', (event) => {
    let msg = event?.data;
    if (typeof msg === 'string') {
      try { msg = JSON.parse(msg); } catch { return; }
    }
    if (!msg || !msg.id) return;
    const entry = pendingNative.get(msg.id);
    if (!entry) return;
    pendingNative.delete(msg.id);
    entry.resolve(msg);
  });
}

function callNative(cmd, payload = {}) {
  ensureNativeListener();
  return new Promise((resolve, reject) => {
    const id = `groa-fs-${++nativeReqSeq}-${Date.now()}`;
    const timer = setTimeout(() => {
      pendingNative.delete(id);
      reject(new Error('Desktop file request timed out'));
    }, 120000);
    pendingNative.set(id, {
      resolve: (res) => {
        clearTimeout(timer);
        resolve(res);
      },
    });
    window.chrome.webview.postMessage({ id, cmd, ...payload });
  });
}

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function uint8ToBase64(bytes) {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

export function sanitizeSessionFileName(trackName) {
  const base = (trackName || 'groa-session')
    .replace(/\.[^./\\]+$/, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return `${base || 'groa-session'}.groa.json`;
}

function shortHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function sanitizeMediaStorageName(trackKey, fileName) {
  const extMatch = /\.([a-zA-Z0-9]+)$/.exec(fileName || '');
  const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '.bin';
  const base = (fileName || 'audio')
    .replace(/\.[^./\\]+$/, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 56) || 'audio';
  const tag = shortHash(`${trackKey || fileName || ''}`);
  return `${base}__${tag}${ext}`;
}

function openMediaDb() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    const req = indexedDB.open(MEDIA_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(MEDIA_STORE_NAME)) {
        const store = db.createObjectStore(MEDIA_STORE_NAME, { keyPath: 'trackKey' });
        store.createIndex('byFileName', 'fileName', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function saveMediaBlobToDb(trackKey, file) {
  if (!trackKey || !file) return;
  const db = await openMediaDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(MEDIA_STORE_NAME, 'readwrite');
      tx.objectStore(MEDIA_STORE_NAME).put({
        trackKey,
        fileName: file.name,
        fileSize: file.size || 0,
        type: file.type || 'application/octet-stream',
        blob: file,
        savedAt: Date.now(),
      });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function loadMediaBlobFromDb(trackKey, fileName) {
  const db = await openMediaDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(MEDIA_STORE_NAME, 'readonly');
      const store = tx.objectStore(MEDIA_STORE_NAME);
      const finish = (rec) => {
        db.close();
        if (!rec?.blob) {
          resolve(null);
          return;
        }
        const f = rec.blob instanceof File
          ? rec.blob
          : new File([rec.blob], rec.fileName || fileName || 'audio', { type: rec.type || 'application/octet-stream' });
        resolve(f);
      };

      if (trackKey) {
        const r = store.get(trackKey);
        r.onsuccess = () => {
          if (r.result?.blob) {
            finish(r.result);
          } else if (fileName) {
            const idxReq = store.index('byFileName').get(fileName);
            idxReq.onsuccess = () => finish(idxReq.result);
            idxReq.onerror = () => finish(null);
          } else {
            finish(null);
          }
        };
        r.onerror = () => finish(null);
      } else if (fileName) {
        const idxReq = store.index('byFileName').get(fileName);
        idxReq.onsuccess = () => finish(idxReq.result);
        idxReq.onerror = () => finish(null);
      } else {
        finish(null);
      }
    } catch {
      db.close();
      resolve(null);
    }
  });
}

function openHandleDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveDirHandle(handle) {
  const db = await openHandleDb().catch(() => null);
  if (!db) return;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(handle, HANDLE_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      resolve();
    };
  });
}

async function loadDirHandle() {
  const db = await openHandleDb().catch(() => null);
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
    req.onsuccess = () => {
      db.close();
      resolve(req.result || null);
    };
    req.onerror = () => {
      db.close();
      resolve(null);
    };
  });
}

export class AutoSaveManager {
  /**
   * @param {object} opts
   * @param {() => string} opts.getSessionJson
   * @param {() => string} opts.getTrackName
   * @param {() => boolean} opts.hasTrack
   * @param {() => boolean} opts.isPlaying
   * @param {(status: object) => void} [opts.onStatusChange]
   * @param {number} [opts.intervalMs=120000]
   */
  constructor({
    getSessionJson,
    getTrackName,
    getTrackKey = () => '',
    getMediaFile = () => null,
    hasTrack,
    isPlaying,
    onStatusChange,
    intervalMs = 120000,
  }) {
    this.getSessionJson = getSessionJson;
    this.getTrackName = getTrackName;
    this.getTrackKey = getTrackKey;
    this.getMediaFile = getMediaFile;
    this.hasTrack = hasTrack;
    this.isPlaying = isPlaying;
    this.onStatusChange = onStatusChange;
    this.intervalMs = intervalMs;

    this.isNative = hasNativeBridge();
    this.dirHandle = null;
    this.nativeFolderPath = null;
    this.nativeFolderName = null;
    this.permission = 'none'; // 'none' | 'granted' | 'prompt'
    this.dirty = false;
    this.pendingSave = false;
    this.lastSaveAt = 0;
    this.lastSavedTimeStr = '';
    this.writing = false;
    this.timerId = null;
    this.pauseFlushTimer = null;
  }

  hasDirectory() {
    return this.isNative ? Boolean(this.nativeFolderPath) : Boolean(this.dirHandle);
  }

  getFolderName() {
    return this.isNative ? (this.nativeFolderName || '') : (this.dirHandle ? this.dirHandle.name : '');
  }

  async init() {
    if (this.isNative) {
      try {
        const raw = localStorage.getItem(NATIVE_DIR_KEY);
        if (raw) {
          const saved = JSON.parse(raw);
          if (saved?.folderPath) {
            const check = await callNative('checkFolder', { folderPath: saved.folderPath });
            if (check?.ok) {
              this.nativeFolderPath = check.folderPath;
              this.nativeFolderName = check.folderName || saved.folderName || saved.folderPath;
              this.permission = 'granted';
              this._emitStatus();
            }
          }
        }
      } catch {
        // Ignore stale folder info
      }
      this.startTimer();
      return;
    }

    const saved = await loadDirHandle();
    if (saved) {
      this.dirHandle = saved;
      try {
        this.permission = await saved.queryPermission({ mode: 'readwrite' });
      } catch {
        this.permission = 'prompt';
      }
      this._emitStatus();
    }
    this.startTimer();
  }

  startTimer() {
    if (this.timerId) clearInterval(this.timerId);
    const checkPeriod = Math.min(15000, Math.max(20, Math.floor(this.intervalMs / 6)));
    this.timerId = setInterval(() => {
      this.tick();
    }, checkPeriod);
  }

  stopTimer() {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.pauseFlushTimer) {
      clearTimeout(this.pauseFlushTimer);
      this.pauseFlushTimer = null;
    }
  }

  markDirty() {
    this.dirty = true;
    this._emitStatus();
  }

  resetForTrack() {
    this.dirty = false;
    this.pendingSave = false;
    this.lastSaveAt = Date.now();
    this._emitStatus();
  }

  async chooseDirectory() {
    if (this.isNative) {
      const res = await callNative('chooseSaveFolder');
      if (!res?.ok) {
        if (res?.cancelled) {
          const err = new Error('Cancelled');
          err.name = 'AbortError';
          throw err;
        }
        throw new Error(res?.error || 'Could not select folder');
      }
      this.nativeFolderPath = res.folderPath;
      this.nativeFolderName = res.folderName;
      this.permission = 'granted';
      try {
        localStorage.setItem(NATIVE_DIR_KEY, JSON.stringify({
          folderPath: this.nativeFolderPath,
          folderName: this.nativeFolderName,
        }));
      } catch {}
      this._emitStatus();
      if (this.hasTrack() && !this.isPlaying()) {
        await this.saveNow();
      }
      return this.nativeFolderName;
    }

    if (typeof window === 'undefined' || typeof window.showDirectoryPicker !== 'function') {
      throw new Error('Directory picker unavailable in this browser');
    }
    const handle = await window.showDirectoryPicker({
      id: 'groa-sessions',
      mode: 'readwrite',
    });
    this.dirHandle = handle;
    this.permission = 'granted';
    await saveDirHandle(handle);
    this._emitStatus();

    if (this.hasTrack() && !this.isPlaying()) {
      await this.saveNow();
    }
    return handle.name;
  }

  async ensurePermission() {
    if (this.isNative) return Boolean(this.nativeFolderPath);
    if (!this.dirHandle) return false;
    try {
      const q = await this.dirHandle.queryPermission({ mode: 'readwrite' });
      if (q === 'granted') {
        this.permission = 'granted';
        return true;
      }
      const req = await this.dirHandle.requestPermission({ mode: 'readwrite' });
      this.permission = req;
      this._emitStatus();
      return req === 'granted';
    } catch {
      return false;
    }
  }

  /**
   * Periodic check every ~15s. Saves every 2 minutes ONLY when paused.
   */
  async tick(now = Date.now()) {
    if (!this.hasDirectory() || !this.hasTrack() || !this.dirty) return false;
    if (now - this.lastSaveAt < this.intervalMs) return false;

    if (this.isPlaying()) {
      this.pendingSave = true;
      return false;
    }

    return this.saveNow({ auto: true });
  }

  /**
   * Called whenever playback pauses or ends. Flushes any overdue auto-save
   * cleanly after playback has stopped.
   */
  onPlaybackPaused() {
    if (!this.hasDirectory() || !this.hasTrack() || !this.dirty) return;
    const overdue = this.pendingSave || Date.now() - this.lastSaveAt >= this.intervalMs;
    if (!overdue) return;

    if (this.pauseFlushTimer) clearTimeout(this.pauseFlushTimer);
    this.pauseFlushTimer = setTimeout(() => {
      this.pauseFlushTimer = null;
      if (!this.isPlaying()) {
        this.saveNow({ auto: true });
      }
    }, 350);
  }

  async cacheMediaFile(trackKey, file) {
    if (!trackKey || !file) return;
    await saveMediaBlobToDb(trackKey, file);
  }

  async _ensureMediaLinkedInFolder() {
    if (!this.hasDirectory() || this.permission !== 'granted') return;
    const mediaFile = this.getMediaFile?.();
    if (!mediaFile) return;

    const trackKey = this.getTrackKey?.() || mediaFile.name;
    const storageName = sanitizeMediaStorageName(trackKey, mediaFile.name);
    const expectedSize = mediaFile.size || 0;

    if (this.isNative) {
      const check = await callNative('hasMediaFile', {
        folderPath: this.nativeFolderPath,
        fileName: storageName,
      });
      if (check?.exists && (expectedSize === 0 || Number(check.size) === expectedSize)) {
        return;
      }
      const total = expectedSize;
      for (let offset = 0; offset < total || offset === 0; offset += MEDIA_CHUNK_BYTES) {
        const end = Math.min(total, offset + MEDIA_CHUNK_BYTES);
        const buf = await mediaFile.slice(offset, end).arrayBuffer();
        const b64 = uint8ToBase64(new Uint8Array(buf));
        const res = await callNative('writeMediaChunk', {
          folderPath: this.nativeFolderPath,
          fileName: storageName,
          base64: b64,
          append: offset > 0,
        });
        if (!res?.ok) break;
        if (end >= total) break;
      }
      return;
    }

    if (this.dirHandle && typeof this.dirHandle.getDirectoryHandle === 'function') {
      const mediaDir = await this.dirHandle.getDirectoryHandle('.groa-media', { create: true });
      try {
        const existingHandle = await mediaDir.getFileHandle(storageName, { create: false });
        const existingFile = await existingHandle.getFile();
        if (expectedSize === 0 || existingFile.size === expectedSize) return;
      } catch {
        // Needs write
      }
      const outHandle = await mediaDir.getFileHandle(storageName, { create: true });
      const writable = await outHandle.createWritable();
      await writable.write(mediaFile);
      await writable.close();
    }
  }

  async saveNow({ auto = false } = {}) {
    if (!this.hasDirectory() || !this.hasTrack() || this.writing) return false;
    if (auto && this.isPlaying()) {
      this.pendingSave = true;
      return false;
    }

    if (this.permission !== 'granted') {
      if (auto) return false; // Never prompt mid-background tick
      const ok = await this.ensurePermission();
      if (!ok) return false;
    }

    this.writing = true;
    try {
      const fileName = sanitizeSessionFileName(this.getTrackName());
      const content = this.getSessionJson();
      if (this.isNative) {
        const res = await callNative('saveSessionFile', {
          folderPath: this.nativeFolderPath,
          fileName,
          content,
        });
        if (!res?.ok) return false;
      } else {
        const fileHandle = await this.dirHandle.getFileHandle(fileName, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(content);
        await writable.close();
      }

      // Tie media binary cleanly once per track inside <SavesFolder>/.groa-media/
      try {
        await this._ensureMediaLinkedInFolder();
      } catch {
        // Do not fail session JSON write if media backup encounters an error
      }

      this.dirty = false;
      this.pendingSave = false;
      this.lastSaveAt = Date.now();
      const d = new Date(this.lastSaveAt);
      this.lastSavedTimeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      this._emitStatus();
      return true;
    } catch {
      return false;
    } finally {
      this.writing = false;
    }
  }

  async tryReadTrackSession(trackName) {
    if (!this.hasDirectory() || this.permission !== 'granted') return null;
    try {
      const fileName = sanitizeSessionFileName(trackName);
      if (this.isNative) {
        const res = await callNative('readSessionFile', {
          folderPath: this.nativeFolderPath,
          fileName,
        });
        return res?.ok ? res.content : null;
      }
      const fileHandle = await this.dirHandle.getFileHandle(fileName, { create: false });
      const file = await fileHandle.getFile();
      return await file.text();
    } catch {
      return null;
    }
  }

  async listSessionFiles() {
    if (!this.hasDirectory()) return [];
    const ok = await this.ensurePermission();
    if (!ok) throw new Error('Folder permission denied');

    if (this.isNative) {
      const res = await callNative('listSessionFiles', { folderPath: this.nativeFolderPath });
      if (!res?.ok) throw new Error(res?.error || 'Could not list folder');
      return Array.isArray(res.files) ? res.files : [];
    }

    const files = [];
    for await (const [name, entry] of this.dirHandle.entries()) {
      if (entry.kind === 'file' && (name.endsWith('.groa.json') || name.endsWith('.json'))) {
        try {
          const file = await entry.getFile();
          files.push({
            name,
            lastModified: file.lastModified || 0,
            size: file.size || 0,
          });
        } catch {
          files.push({ name, lastModified: 0, size: 0 });
        }
      }
    }
    files.sort((a, b) => b.lastModified - a.lastModified || a.name.localeCompare(b.name));
    return files;
  }

  async readSessionFile(fileName) {
    if (!this.hasDirectory()) throw new Error('No saves folder selected');
    const ok = await this.ensurePermission();
    if (!ok) throw new Error('Folder permission denied');
    if (this.isNative) {
      const res = await callNative('readSessionFile', {
        folderPath: this.nativeFolderPath,
        fileName,
      });
      if (!res?.ok) throw new Error(res?.error || 'Could not read session file');
      return res.content;
    }
    const fileHandle = await this.dirHandle.getFileHandle(fileName, { create: false });
    const file = await fileHandle.getFile();
    return file.text();
  }

  async tryLoadLinkedMedia(sessionData) {
    const fileName = sessionData?.fileName;
    if (!fileName) return null;
    const trackKey = sessionData?.trackKey || fileName;
    const storageName = sanitizeMediaStorageName(trackKey, fileName);

    if (this.hasDirectory() && this.permission === 'granted') {
      try {
        if (this.isNative) {
          const info = await callNative('tryGetMediaInfo', {
            folderPath: this.nativeFolderPath,
            fileName: storageName,
            fallbackName: fileName,
          });
          if (info?.ok && info.size > 0) {
            const parts = [];
            for (let offset = 0; offset < info.size; offset += MEDIA_CHUNK_BYTES) {
              const chunk = await callNative('readMediaChunk', {
                folderPath: this.nativeFolderPath,
                fileName: info.fileName,
                scope: info.scope,
                offset,
                length: MEDIA_CHUNK_BYTES,
              });
              if (!chunk?.ok || !chunk.base64) break;
              parts.push(base64ToUint8Array(chunk.base64));
            }
            if (parts.length > 0) {
              return new File(parts, fileName, { type: info.mime || 'application/octet-stream' });
            }
          }
        } else if (this.dirHandle) {
          if (typeof this.dirHandle.getDirectoryHandle === 'function') {
            try {
              const mediaDir = await this.dirHandle.getDirectoryHandle('.groa-media', { create: false });
              const fh = await mediaDir.getFileHandle(storageName, { create: false });
              const linked = await fh.getFile();
              return new File([linked], fileName, { type: linked.type || 'application/octet-stream' });
            } catch {
              // Fall through to root directory & cache
            }
          }
          try {
            const fh = await this.dirHandle.getFileHandle(fileName, { create: false });
            return await fh.getFile();
          } catch {
            // Fall through to IndexedDB cache
          }
        }
      } catch {
        // Fall through to IndexedDB cache
      }
    }

    return loadMediaBlobFromDb(trackKey, fileName);
  }

  async tryGetFile(fileName) {
    if (!this.hasDirectory() || this.permission !== 'granted' || !fileName) return null;
    try {
      if (this.isNative) {
        const res = await callNative('tryGetFile', {
          folderPath: this.nativeFolderPath,
          fileName,
        });
        if (!res?.ok || !res.base64) return null;
        const bytes = base64ToUint8Array(res.base64);
        return new File([bytes], res.name || fileName, { type: res.mime || 'application/octet-stream' });
      }
      const fileHandle = await this.dirHandle.getFileHandle(fileName, { create: false });
      return await fileHandle.getFile();
    } catch {
      return null;
    }
  }

  getStatus() {
    return {
      folderName: this.hasDirectory() ? this.getFolderName() : null,
      permission: this.permission,
      dirty: this.dirty,
      pendingSave: this.pendingSave,
      lastSavedTimeStr: this.lastSavedTimeStr,
    };
  }

  _emitStatus() {
    if (this.onStatusChange) {
      this.onStatusChange(this.getStatus());
    }
  }
}
