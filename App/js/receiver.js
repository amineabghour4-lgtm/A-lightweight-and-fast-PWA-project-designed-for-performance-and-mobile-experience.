/**
 * receiver.js — Receiver logic for File Transfer App
 * Chunk reception, SHA-256 verification, duplicate detection,
 * File System Access API, transfer speed via getStats()
 */

(function () {
    'use strict';

    const FT = window.FTApp;

    // ============================================================
    // RECEIVER STATE
    // ============================================================

    let peer = null;
    let conn = null;
    let stateMachine = null;
    let heartbeat = null;

    // Current transfer state
    let incomingMeta = null;
    let chunkBuffer = [];       // ArrayBuffer[]
    let receivedChunkCount = 0;
    let missingChunks = new Set();

    // File System Access API
    let directoryHandle = null;
    let fsAccessSupported = false;

    // Speed tracking
    let speedInterval = null;
    let lastBytesReceived = 0;
    let lastSpeedTime = 0;

    // Stats
    let stats = {
        filesReceived: 0,
        totalBytes: 0,
        duplicatesBlocked: 0,
        startTime: null
    };

    // ============================================================
    // UI HELPERS
    // ============================================================

    function el(id) { return document.getElementById(id); }

    function updateUI(state) {
        const statusDot = el('status-dot');
        const statusText = el('status-text');

        if (statusText) statusText.textContent = state;
        if (statusDot) {
            statusDot.className = 'status-dot';
            if (state === FT.STATES.CONNECTED || state === FT.STATES.COMPLETED) {
                statusDot.classList.add('status-connected');
            } else if (state === FT.STATES.ERROR || state === FT.STATES.DISCONNECTED) {
                statusDot.classList.add('status-error');
            } else if (state === FT.STATES.TRANSFERRING || state === FT.STATES.VERIFYING || state === FT.STATES.SAVING) {
                statusDot.classList.add('status-transferring');
            } else {
                statusDot.classList.add('status-idle');
            }
        }

        // Toggle sections
        const waitSection = el('waiting-section');
        const transferSection = el('transfer-section');

        if (waitSection) {
            waitSection.style.display = (state === FT.STATES.IDLE || state === FT.STATES.CONNECTING || state === FT.STATES.CONNECTED) ? 'block' : 'none';
        }
        if (transferSection) {
            transferSection.style.display = (state === FT.STATES.TRANSFERRING || state === FT.STATES.VERIFYING || state === FT.STATES.SAVING || state === FT.STATES.COMPLETED) ? 'block' : 'none';
        }
    }

    function logMessage(msg, type) {
        const logEl = el('log');
        if (!logEl) return;
        const entry = document.createElement('div');
        entry.className = 'log-entry log-' + (type || 'info');
        const time = new Date().toLocaleTimeString();
        entry.textContent = `[${time}] ${msg}`;
        logEl.appendChild(entry);
        logEl.scrollTop = logEl.scrollHeight;
    }

    // ============================================================
    // STATE MACHINE
    // ============================================================

    function onStateChange(newState, oldState) {
        updateUI(newState);
        logMessage(`State: ${oldState || 'init'} → ${newState}`, 'system');
    }

    // ============================================================
    // FILE SYSTEM ACCESS API
    // ============================================================

    async function selectSaveFolder() {
        if (!('showDirectoryPicker' in window)) {
            fsAccessSupported = false;
            logMessage('File System Access API not supported — will use download fallback.', 'warning');
            el('fs-status').textContent = 'Not supported (will use download fallback)';
            el('fs-status').className = 'fs-status fs-unsupported';
            return;
        }

        try {
            directoryHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
            fsAccessSupported = true;
            el('fs-status').textContent = 'Folder selected: ' + directoryHandle.name;
            el('fs-status').className = 'fs-status fs-active';
            logMessage('Save folder selected: ' + directoryHandle.name, 'info');
        } catch (err) {
            if (err.name !== 'AbortError') {
                logMessage('Folder selection error: ' + err.message, 'error');
            }
        }
    }

    async function saveToFileSystem(blob, fileName) {
        if (!fsAccessSupported || !directoryHandle) {
            // Fallback download
            downloadFile(blob, fileName);
            return;
        }

        try {
            // Handle nested paths
            const parts = fileName.split('/').filter(Boolean);
            let currentDir = directoryHandle;

            for (let i = 0; i < parts.length - 1; i++) {
                currentDir = await currentDir.getDirectoryHandle(parts[i], { create: true });
            }

            const actualName = parts[parts.length - 1];
            const fileHandle = await currentDir.getFileHandle(actualName, { create: true });
            const writable = await fileHandle.createWritable();
            await writable.write(blob);
            await writable.close();

            logMessage(`Saved: ${fileName}`, 'info');
        } catch (err) {
            logMessage('Save error (falling back to download): ' + err.message, 'warning');
            downloadFile(blob, fileName);
        }
    }

    function downloadFile(blob, fileName) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName.includes('/') ? fileName.split('/').pop() : fileName;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            URL.revokeObjectURL(url);
            a.remove();
        }, 1000);
    }

    // ============================================================
    // TRANSFER SPEED (via RTCPeerConnection.getStats())
    // ============================================================

    function startSpeedTracking() {
        lastBytesReceived = 0;
        lastSpeedTime = performance.now();

        speedInterval = setInterval(async () => {
            if (!conn || !conn.peerConnection) return;

            try {
                const statsReport = await conn.peerConnection.getStats();
                let totalBytesReceived = 0;

                statsReport.forEach((report) => {
                    if (report.type === 'candidate-pair' && report.state === 'succeeded') {
                        totalBytesReceived = report.bytesReceived || 0;
                    }
                });

                const now = performance.now();
                const deltaBytes = totalBytesReceived - lastBytesReceived;
                const deltaTime = (now - lastSpeedTime) / 1000;

                if (deltaTime > 0 && deltaBytes > 0) {
                    const speed = deltaBytes / deltaTime;
                    el('transfer-speed').textContent = FT.formatSpeed(speed);
                }

                lastBytesReceived = totalBytesReceived;
                lastSpeedTime = now;
            } catch (e) {
                // Ignore
            }
        }, 1000);
    }

    function stopSpeedTracking() {
        if (speedInterval) {
            clearInterval(speedInterval);
            speedInterval = null;
        }
    }

    // ============================================================
    // PEER INITIALIZATION
    // ============================================================

    function initialize() {
        const myId = FT.generateSecureId();
        stateMachine = new FT.StateMachine(onStateChange);

        // Check File System Access API support
        fsAccessSupported = 'showDirectoryPicker' in window;
        if (!fsAccessSupported) {
            el('fs-status').textContent = 'Not supported (download fallback)';
            el('fs-status').className = 'fs-status fs-unsupported';
            el('select-folder-btn').disabled = true;
        }

        el('my-peer-id').textContent = myId;
        setupCopyButton();
        stats.startTime = Date.now();

        peer = FT.initPeer(myId,
            (id) => {
                el('my-peer-id').textContent = id;
                logMessage('Receiver ready. Share your ID with the sender.', 'info');
            },
            (err) => {
                logMessage('Peer error: ' + err.message, 'error');
                if (stateMachine.state !== FT.STATES.IDLE) {
                    stateMachine.transition(FT.STATES.ERROR);
                }
            },
            () => {
                stateMachine.transition(FT.STATES.DISCONNECTED);
                logMessage('Disconnected from signaling server', 'error');
            }
        );

        peer.on('connection', handleConnection);

        // Bind UI
        el('select-folder-btn').addEventListener('click', selectSaveFolder);
        el('connect-btn').addEventListener('click', connectToSender);
        el('regenerate-btn').addEventListener('click', handleRegenerate);
        el('new-session-btn').addEventListener('click', handleNewSession);
    }

    function setupCopyButton() {
        const copyBtn = el('copy-id-btn');
        if (copyBtn) {
            copyBtn.addEventListener('click', () => {
                const id = el('my-peer-id').textContent;
                navigator.clipboard.writeText(id).then(() => {
                    copyBtn.textContent = 'Copied!';
                    setTimeout(() => { copyBtn.textContent = 'Copy ID'; }, 2000);
                });
            });
        }
    }

    // ============================================================
    // CONNECTION
    // ============================================================

    function connectToSender() {
        const senderId = el('sender-id-input').value.trim();
        if (!senderId) {
            logMessage('Please enter sender ID', 'warning');
            return;
        }

        stateMachine.transition(FT.STATES.CONNECTING);
        logMessage('Connecting to ' + senderId + '...', 'info');

        const dataConn = peer.connect(senderId, { reliable: true });
        handleConnection(dataConn);
    }

    function handleConnection(dataConn) {
        conn = dataConn;

        conn.on('open', () => {
            stateMachine.transition(FT.STATES.CONNECTED);
            logMessage('Connected to peer: ' + conn.peer, 'info');

            FT.monitorICE(conn);

            heartbeat = new FT.HeartbeatManager(
                (msg) => conn.send(msg),
                () => {
                    stateMachine.transition(FT.STATES.DISCONNECTED);
                    logMessage('Heartbeat timeout', 'error');
                    stopSpeedTracking();
                }
            );
            heartbeat.start();

            conn.send(FT.createMessage('system', { message: 'Receiver connected' }));
        });

        conn.on('data', handleIncomingMessage);

        conn.on('close', () => {
            if (heartbeat) heartbeat.stop();
            stopSpeedTracking();
            if (stateMachine.state !== FT.STATES.IDLE) {
                stateMachine.transition(FT.STATES.DISCONNECTED);
            }
            logMessage('Connection closed', 'error');
        });

        conn.on('error', (err) => {
            logMessage('Connection error: ' + err, 'error');
            stateMachine.transition(FT.STATES.ERROR);
        });
    }

    // ============================================================
    // MESSAGE ROUTER
    // ============================================================

    function handleIncomingMessage(data) {
        if (!FT.validateMessage(data)) {
            console.warn('[Receiver] Invalid message:', data);
            return;
        }

        switch (data.type) {
            case 'heartbeat':
                if (heartbeat) heartbeat.receivedHeartbeat();
                break;

            case 'file-meta':
                handleFileMeta(data);
                break;

            case 'file-chunk':
                handleFileChunk(data);
                break;

            case 'file-complete':
                handleFileComplete(data);
                break;

            case 'error':
                logMessage('Sender error: ' + (data.message || 'Unknown'), 'error');
                if (data.message && data.message.includes('Max retries')) {
                    stateMachine.transition(FT.STATES.ERROR);
                }
                break;

            case 'warning':
                logMessage('Sender warning: ' + (data.message || ''), 'warning');
                break;

            case 'system':
                logMessage('Sender: ' + (data.message || ''), 'info');
                break;

            default:
                console.log('[Receiver] Unhandled:', data.type);
        }
    }

    // ============================================================
    // FILE-META HANDLER
    // ============================================================

    function handleFileMeta(meta) {
        incomingMeta = meta;
        chunkBuffer = new Array(meta.totalChunks);
        receivedChunkCount = 0;
        missingChunks = new Set();

        for (let i = 0; i < meta.totalChunks; i++) {
            missingChunks.add(i);
        }

        // Start transfer state
        if (stateMachine.state === FT.STATES.CONNECTED ||
            stateMachine.state === FT.STATES.COMPLETED) {
            stateMachine.transition(FT.STATES.TRANSFERRING);
        }

        startSpeedTracking();

        // Update UI
        el('current-file-name').textContent = meta.name;
        el('current-file-size').textContent = FT.formatBytes(meta.size);
        el('transfer-speed').textContent = '—';
        updateProgress(0, meta.totalChunks);

        logMessage(`Receiving: ${meta.name} (${FT.formatBytes(meta.size)}, ${meta.totalChunks} chunks)`, 'info');
    }

    // ============================================================
    // FILE-CHUNK HANDLER
    // ============================================================

    function handleFileChunk(chunk) {
        if (!incomingMeta) {
            console.warn('[Receiver] Chunk received but no file-meta');
            return;
        }

        // Validate totalChunks matches
        if (chunk.totalChunks !== incomingMeta.totalChunks) {
            logMessage(`Chunk totalChunks mismatch: ${chunk.totalChunks} vs ${incomingMeta.totalChunks}`, 'error');
            return;
        }

        const idx = chunk.chunkIndex;
        if (idx < 0 || idx >= incomingMeta.totalChunks) {
            logMessage(`Invalid chunk index: ${idx}`, 'error');
            return;
        }

        chunkBuffer[idx] = chunk.data;
        missingChunks.delete(idx);
        receivedChunkCount++;

        updateProgress(receivedChunkCount, incomingMeta.totalChunks);
    }

    // ============================================================
    // FILE-COMPLETE HANDLER
    // ============================================================

    async function handleFileComplete(data) {
        stopSpeedTracking();

        // Check for missing chunks
        if (missingChunks.size > 0) {
            logMessage(`Missing ${missingChunks.size} chunk(s) — requesting retry`, 'warning');

            for (const idx of missingChunks) {
                conn.send(FT.createMessage('error', { missingChunkIndex: idx }));
            }
            // Wait for retry — don't proceed yet
            return;
        }

        // ---- VERIFY ----
        stateMachine.transition(FT.STATES.VERIFYING);
        logMessage('Verifying file integrity...', 'info');

        // Reconstruct full Blob
        const fullBlob = new Blob(chunkBuffer);

        // Compute SHA-256 AFTER reconstruction
        const computedHash = await FT.computeSHA256(fullBlob);
        const expectedHash = data.hash || incomingMeta.hash;

        if (computedHash !== expectedHash) {
            logMessage(`Hash mismatch! Expected: ${expectedHash.substring(0, 16)}... Got: ${computedHash.substring(0, 16)}...`, 'error');
            // Discard and abort
            cleanupTransferState();
            stateMachine.transition(FT.STATES.ERROR);
            conn.send(FT.createMessage('error', { message: 'Hash verification failed' }));
            return;
        }

        logMessage(`Hash verified: ${computedHash.substring(0, 16)}...`, 'info');

        // ---- DUPLICATE CHECK ----
        const isDup = await FT.isDuplicate(computedHash);
        if (isDup) {
            logMessage(`DUPLICATE detected: ${incomingMeta.name} — skipping save`, 'warning');
            stats.duplicatesBlocked++;
            updateStatsUI();
            cleanupTransferState();
            stateMachine.transition(FT.STATES.COMPLETED);
            conn.send(FT.createMessage('warning', { message: 'Duplicate file — skipped' }));
            return;
        }

        // ---- SAVE ----
        stateMachine.transition(FT.STATES.SAVING);
        logMessage('Saving file...', 'info');

        await saveToFileSystem(fullBlob, incomingMeta.name);

        // Store hash in IndexedDB
        await FT.storeHash(computedHash, incomingMeta.name, Date.now());

        // Update stats
        stats.filesReceived++;
        stats.totalBytes += fullBlob.size;
        updateStatsUI();

        // Add to received files list
        addToReceivedList(incomingMeta.name, fullBlob.size, computedHash);

        // Cleanup
        cleanupTransferState();

        stateMachine.transition(FT.STATES.COMPLETED);
        logMessage(`File saved: ${data.name || incomingMeta.name}`, 'info');
    }

    // ============================================================
    // PROGRESS
    // ============================================================

    function updateProgress(received, total) {
        const pct = total > 0 ? Math.round((received / total) * 100) : 0;
        const bar = el('progress-bar');
        const text = el('progress-text');
        if (bar) bar.style.width = pct + '%';
        if (text) text.textContent = `${pct}% — Chunk ${received}/${total}`;
    }

    // ============================================================
    // STATS UI
    // ============================================================

    function updateStatsUI() {
        el('stat-files').textContent = stats.filesReceived;
        el('stat-size').textContent = FT.formatBytes(stats.totalBytes);
        el('stat-duplicates').textContent = stats.duplicatesBlocked;

        const elapsed = Date.now() - stats.startTime;
        el('stat-duration').textContent = FT.formatDuration(elapsed);
    }

    function addToReceivedList(name, size, hash) {
        const list = el('received-files');
        if (!list) return;

        const item = document.createElement('div');
        item.className = 'received-file-item';
        item.innerHTML = `
      <div class="rf-name">${name}</div>
      <div class="rf-details">
        <span>${FT.formatBytes(size)}</span>
        <span class="rf-hash" title="${hash}">${hash.substring(0, 12)}…</span>
      </div>
    `;
        list.prepend(item);
    }

    // ============================================================
    // CLEANUP
    // ============================================================

    function cleanupTransferState() {
        chunkBuffer = [];
        incomingMeta = null;
        receivedChunkCount = 0;
        missingChunks = new Set();
    }

    // ============================================================
    // SESSION CONTROL
    // ============================================================

    function handleRegenerate() {
        if (heartbeat) heartbeat.stop();
        stopSpeedTracking();
        if (conn) conn.close();

        const result = FT.regenerateSession(peer, stateMachine);
        cleanupTransferState();
        resetStatsUI();

        peer = FT.initPeer(result.newId,
            (id) => {
                el('my-peer-id').textContent = id;
                logMessage('Session regenerated — new ID', 'info');
            },
            (err) => {
                logMessage('Peer error: ' + err.message, 'error');
                stateMachine.transition(FT.STATES.ERROR);
            },
            () => {
                stateMachine.transition(FT.STATES.DISCONNECTED);
            }
        );

        peer.on('connection', handleConnection);
    }

    function handleNewSession() {
        FT.newSession(stateMachine);
        cleanupTransferState();
        resetStatsUI();
        logMessage('New session — stats reset, connection preserved', 'info');
    }

    function resetStatsUI() {
        stats = { filesReceived: 0, totalBytes: 0, duplicatesBlocked: 0, startTime: Date.now() };
        el('stat-files').textContent = '0';
        el('stat-size').textContent = '0 B';
        el('stat-duplicates').textContent = '0';
        el('stat-duration').textContent = '0s';
        el('received-files').innerHTML = '';
        el('log').innerHTML = '';
    }

    // ============================================================
    // BOOT
    // ============================================================

    document.addEventListener('DOMContentLoaded', initialize);

})();
