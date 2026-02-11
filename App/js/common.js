/**
 * common.js — Shared utilities for File Transfer App
 * State machine, SHA-256, heartbeat, IndexedDB, constants
 */

// ============================================================
// CONSTANTS
// ============================================================

const CHUNK_SIZE = 65536; // 64KB — FIXED, NON-NEGOTIABLE

const HEARTBEAT_INTERVAL_MS = 5000;   // Send every 5 seconds
const HEARTBEAT_TIMEOUT_MS  = 15000;  // Disconnect after 15s silence

const MAX_CHUNK_RETRIES = 3;

const VALID_MESSAGE_TYPES = [
  'file-meta',
  'file-chunk',
  'file-complete',
  'error',
  'warning',
  'system',
  'heartbeat'
];

const ICE_CONFIG = {
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' }
    ]
  }
};

// ============================================================
// STATE MACHINE
// ============================================================

const STATES = {
  IDLE:          'idle',
  CONNECTING:    'connecting',
  CONNECTED:     'connected',
  TRANSFERRING:  'transferring',
  VERIFYING:     'verifying',
  SAVING:        'saving',
  COMPLETED:     'completed',
  ERROR:         'error',
  DISCONNECTED:  'disconnected'
};

const VALID_TRANSITIONS = {
  idle:          ['connecting'],
  connecting:    ['connected', 'error', 'disconnected'],
  connected:     ['transferring', 'disconnected', 'error', 'idle'],
  transferring:  ['verifying', 'error', 'disconnected'],
  verifying:     ['saving', 'error', 'disconnected'],
  saving:        ['completed', 'error', 'disconnected'],
  completed:     ['idle', 'transferring', 'disconnected', 'error'],
  error:         ['idle', 'disconnected'],
  disconnected:  ['idle', 'connecting']
};

class StateMachine {
  constructor(onChange) {
    this._state = STATES.IDLE;
    this._onChange = onChange;
    this._log('Initial state: idle');
  }

  get state() {
    return this._state;
  }

  transition(newState) {
    const allowed = VALID_TRANSITIONS[this._state];
    if (!allowed || !allowed.includes(newState)) {
      this._log(`BLOCKED transition: ${this._state} → ${newState}`);
      console.warn(`[StateMachine] Invalid transition: ${this._state} → ${newState}`);
      return false;
    }
    const oldState = this._state;
    this._state = newState;
    this._log(`Transition: ${oldState} → ${newState}`);
    if (this._onChange) {
      this._onChange(newState, oldState);
    }
    return true;
  }

  reset() {
    this._state = STATES.IDLE;
    this._log('State machine reset to idle');
    if (this._onChange) {
      this._onChange(STATES.IDLE, null);
    }
  }

  _log(msg) {
    console.log(`[StateMachine] ${msg}`);
  }
}

// ============================================================
// SHA-256 HASHING
// ============================================================

async function computeSHA256(blob) {
  const buffer = await blob.arrayBuffer();
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// ============================================================
// MESSAGE VALIDATION
// ============================================================

function createMessage(type, payload) {
  if (!VALID_MESSAGE_TYPES.includes(type)) {
    throw new Error(`Invalid message type: ${type}`);
  }
  return { type, ...payload };
}

function validateMessage(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (!msg.type || !VALID_MESSAGE_TYPES.includes(msg.type)) return false;
  return true;
}

// ============================================================
// HEARTBEAT MANAGER
// ============================================================

class HeartbeatManager {
  constructor(sendFn, onTimeout) {
    this._sendFn = sendFn;
    this._onTimeout = onTimeout;
    this._sendInterval = null;
    this._timeoutTimer = null;
  }

  start() {
    this.stop();
    // Send heartbeat at interval
    this._sendInterval = setInterval(() => {
      try {
        this._sendFn(createMessage('heartbeat'));
      } catch (e) {
        console.warn('[Heartbeat] Failed to send:', e);
      }
    }, HEARTBEAT_INTERVAL_MS);

    // Reset the timeout watcher
    this._resetTimeout();
  }

  receivedHeartbeat() {
    this._resetTimeout();
  }

  stop() {
    if (this._sendInterval) {
      clearInterval(this._sendInterval);
      this._sendInterval = null;
    }
    if (this._timeoutTimer) {
      clearTimeout(this._timeoutTimer);
      this._timeoutTimer = null;
    }
  }

  _resetTimeout() {
    if (this._timeoutTimer) {
      clearTimeout(this._timeoutTimer);
    }
    this._timeoutTimer = setTimeout(() => {
      console.warn('[Heartbeat] Timeout — no heartbeat for 15 seconds');
      if (this._onTimeout) this._onTimeout();
    }, HEARTBEAT_TIMEOUT_MS);
  }
}

// ============================================================
// INDEXEDDB — DUPLICATE CONTROL
// ============================================================

const DB_NAME = 'FileTransferApp';
const DB_VERSION = 1;
const STORE_NAME = 'fileHashes';

function openDatabase() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'hash' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function isDuplicate(hash) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(hash);
    req.onsuccess = () => resolve(!!req.result);
    req.onerror = () => reject(req.error);
  });
}

async function storeHash(hash, fileName, timestamp) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put({ hash, fileName, timestamp });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ============================================================
// SECURE ID GENERATOR
// ============================================================

function generateSecureId() {
  const array = new Uint8Array(8);
  crypto.getRandomValues(array);
  return 'ft-' + Array.from(array)
    .map(b => b.toString(36).padStart(2, '0'))
    .join('')
    .substring(0, 16);
}

// ============================================================
// FORMAT UTILITIES
// ============================================================

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return (bytes / Math.pow(1024, i)).toFixed(2) + ' ' + units[i];
}

function formatSpeed(bytesPerSec) {
  if (bytesPerSec === 0) return '0 B/s';
  const mbps = bytesPerSec / (1024 * 1024);
  if (mbps >= 1) return mbps.toFixed(2) + ' MB/s';
  const kbps = bytesPerSec / 1024;
  return kbps.toFixed(1) + ' KB/s';
}

function formatDuration(ms) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}h ${m % 60}m ${s % 60}s`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

// ============================================================
// EXPORT (GLOBAL for static usage)
// ============================================================

window.FTApp = window.FTApp || {};
Object.assign(window.FTApp, {
  CHUNK_SIZE,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TIMEOUT_MS,
  MAX_CHUNK_RETRIES,
  VALID_MESSAGE_TYPES,
  ICE_CONFIG,
  STATES,
  VALID_TRANSITIONS,
  StateMachine,
  HeartbeatManager,
  computeSHA256,
  createMessage,
  validateMessage,
  openDatabase,
  isDuplicate,
  storeHash,
  generateSecureId,
  formatBytes,
  formatSpeed,
  formatDuration
});
