/**
 * sender.js — Sender logic for File Transfer App
 * File selection, SHA-256 pre-hash, chunking, retry handling
 */

(function () {
    'use strict';

    const FT = window.FTApp;

    // ============================================================
    // SENDER STATE
    // ============================================================

    let peer = null;
    let conn = null;
    let stateMachine = null;
    let heartbeat = null;
    let selectedFiles = [];
    let currentFileIndex = 0;
    let retryCounts = {};     // { chunkIndex: count }
    let currentChunks = [];   // ArrayBuffer[] for current file
    let currentFileMeta = null;
    let currentFileHash = '';
    let totalChunks = 0;
    let sentChunks = 0;

    // ============================================================
    // UI REFERENCES
    // ============================================================

    function el(id) { return document.getElementById(id); }

    function updateUI(state) {
        const statusEl = el('connection-status');
        const statusDot = el('status-dot');
        const statusText = el('status-text');
        const connectBtn = el('connect-btn');
        const fileSection = el('file-section');
        const sendBtn = el('send-btn');
        const progressSection = el('progress-section');

        if (statusText) statusText.textContent = state;
        if (statusDot) {
            statusDot.className = 'status-dot';
            if (state === FT.STATES.CONNECTED || state === FT.STATES.COMPLETED) {
                statusDot.classList.add('status-connected');
            } else if (state === FT.STATES.ERROR || state === FT.STATES.DISCONNECTED) {
                statusDot.classList.add('status-error');
            } else if (state === FT.STATES.TRANSFERRING || state === FT.STATES.VERIFYING) {
                statusDot.classList.add('status-transferring');
            } else {
                statusDot.classList.add('status-idle');
            }
        }

        if (connectBtn) {
            connectBtn.disabled = (state !== FT.STATES.IDLE && state !== FT.STATES.DISCONNECTED && state !== FT.STATES.ERROR);
        }

        if (fileSection) {
            fileSection.style.display = (state === FT.STATES.CONNECTED || state === FT.STATES.COMPLETED) ? 'block' : 'none';
        }

        if (sendBtn) {
            sendBtn.disabled = !(state === FT.STATES.CONNECTED || state === FT.STATES.COMPLETED) || selectedFiles.length === 0;
        }

        if (progressSection) {
            progressSection.style.display = (state === FT.STATES.TRANSFERRING || state === FT.STATES.VERIFYING) ? 'block' : 'none';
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
    // STATE MACHINE SETUP
    // ============================================================

    function onStateChange(newState, oldState) {
        updateUI(newState);
        logMessage(`State: ${oldState || 'init'} → ${newState}`, 'system');
    }

    // ============================================================
    // PEER INITIALIZATION
    // ============================================================

    function initialize() {
        const myId = FT.generateSecureId();
        stateMachine = new FT.StateMachine(onStateChange);

        el('my-peer-id').textContent = myId;
        setupCopyButton();

        peer = FT.initPeer(myId,
            // onOpen
            (id) => {
                el('my-peer-id').textContent = id;
                logMessage('Ready. Share your ID with the receiver.', 'info');
            },
            // onError
            (err) => {
                logMessage('Peer error: ' + err.message, 'error');
                if (stateMachine.state !== FT.STATES.IDLE) {
                    stateMachine.transition(FT.STATES.ERROR);
                }
            },
            // onDisconnected
            () => {
                stateMachine.transition(FT.STATES.DISCONNECTED);
                logMessage('Disconnected from signaling server', 'error');
            }
        );

        // Incoming connections (reverse)
        peer.on('connection', (dataConn) => {
            handleConnection(dataConn);
        });

        // Bind UI events
        el('connect-btn').addEventListener('click', connectToReceiver);
        el('file-input').addEventListener('change', handleFileSelect);
        el('folder-input').addEventListener('change', handleFileSelect);
        el('send-btn').addEventListener('click', startTransfer);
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

    function connectToReceiver() {
        const receiverId = el('receiver-id-input').value.trim();
        if (!receiverId) {
            logMessage('Please enter receiver ID', 'warning');
            return;
        }

        stateMachine.transition(FT.STATES.CONNECTING);
        logMessage('Connecting to ' + receiverId + '...', 'info');

        const dataConn = peer.connect(receiverId, { reliable: true });
        handleConnection(dataConn);
    }

    function handleConnection(dataConn) {
        conn = dataConn;

        conn.on('open', () => {
            stateMachine.transition(FT.STATES.CONNECTED);
            logMessage('Connected to peer: ' + conn.peer, 'info');

            // Monitor ICE
            FT.monitorICE(conn);

            // Start heartbeat
            heartbeat = new FT.HeartbeatManager(
                (msg) => conn.send(msg),
                () => {
                    stateMachine.transition(FT.STATES.DISCONNECTED);
                    logMessage('Heartbeat timeout — disconnected', 'error');
                }
            );
            heartbeat.start();
        });

        conn.on('data', handleIncomingMessage);

        conn.on('close', () => {
            if (heartbeat) heartbeat.stop();
            stateMachine.transition(FT.STATES.DISCONNECTED);
            logMessage('Connection closed', 'error');
        });

        conn.on('error', (err) => {
            logMessage('Connection error: ' + err, 'error');
            stateMachine.transition(FT.STATES.ERROR);
        });
    }

    // ============================================================
    // MESSAGE HANDLING
    // ============================================================

    function handleIncomingMessage(data) {
        if (!FT.validateMessage(data)) {
            console.warn('[Sender] Invalid message received:', data);
            return;
        }

        switch (data.type) {
            case 'heartbeat':
                if (heartbeat) heartbeat.receivedHeartbeat();
                break;

            case 'error':
                handleChunkError(data);
                break;

            case 'system':
                logMessage('Receiver: ' + data.message, 'info');
                break;

            case 'warning':
                logMessage('Receiver warning: ' + data.message, 'warning');
                break;

            default:
                console.log('[Sender] Unhandled message type:', data.type);
        }
    }

    // ============================================================
    // FILE SELECTION
    // ============================================================

    function handleFileSelect(e) {
        const files = Array.from(e.target.files);
        if (files.length === 0) return;

        selectedFiles = files;
        const fileList = el('file-list');
        fileList.innerHTML = '';

        files.forEach((f, idx) => {
            const item = document.createElement('div');
            item.className = 'file-item';
            item.innerHTML = `
        <span class="file-name">${f.webkitRelativePath || f.name}</span>
        <span class="file-size">${FT.formatBytes(f.size)}</span>
      `;
            fileList.appendChild(item);
        });

        el('file-count').textContent = `${files.length} file(s) selected — ${FT.formatBytes(files.reduce((a, f) => a + f.size, 0))} total`;
        el('send-btn').disabled = false;
        logMessage(`Selected ${files.length} file(s)`, 'info');
    }

    // ============================================================
    // TRANSFER ORCHESTRATOR
    // ============================================================

    async function startTransfer() {
        if (selectedFiles.length === 0) return;
        if (stateMachine.state !== FT.STATES.CONNECTED &&
            stateMachine.state !== FT.STATES.COMPLETED) return;

        stateMachine.transition(FT.STATES.TRANSFERRING);
        currentFileIndex = 0;

        logMessage(`Starting transfer of ${selectedFiles.length} file(s)`, 'info');
        await sendNextFile();
    }

    async function sendNextFile() {
        if (currentFileIndex >= selectedFiles.length) {
            // All files sent
            stateMachine.transition(FT.STATES.VERIFYING);
            stateMachine.transition(FT.STATES.COMPLETED);
            logMessage('All files transferred successfully!', 'info');
            cleanupTransferState();
            return;
        }

        const file = selectedFiles[currentFileIndex];
        logMessage(`Preparing file ${currentFileIndex + 1}/${selectedFiles.length}: ${file.name}`, 'info');

        // Step 1: Compute SHA-256 BEFORE transfer
        logMessage('Computing SHA-256 hash...', 'info');
        const blob = new Blob([file]);
        currentFileHash = await FT.computeSHA256(blob);
        logMessage(`Hash: ${currentFileHash.substring(0, 16)}...`, 'info');

        // Step 2: Prepare chunks
        totalChunks = Math.ceil(file.size / FT.CHUNK_SIZE);
        sentChunks = 0;
        retryCounts = {};
        currentChunks = [];

        for (let i = 0; i < totalChunks; i++) {
            const start = i * FT.CHUNK_SIZE;
            const end = Math.min(start + FT.CHUNK_SIZE, file.size);
            const chunkBlob = file.slice(start, end);
            currentChunks.push(await chunkBlob.arrayBuffer());
        }

        // Step 3: Send file-meta
        currentFileMeta = {
            name: file.webkitRelativePath || file.name,
            size: file.size,
            mimeType: file.type || 'application/octet-stream',
            totalChunks: totalChunks,
            hash: currentFileHash
        };

        conn.send(FT.createMessage('file-meta', currentFileMeta));
        logMessage(`Sending: ${currentFileMeta.name} (${FT.formatBytes(file.size)}, ${totalChunks} chunks)`, 'info');

        // Step 4: Send chunks sequentially
        await sendChunksSequentially();
    }

    async function sendChunksSequentially() {
        for (let i = 0; i < totalChunks; i++) {
            // Check state — abort if error or disconnected
            if (stateMachine.state === FT.STATES.ERROR ||
                stateMachine.state === FT.STATES.DISCONNECTED) {
                logMessage('Transfer aborted due to state change', 'error');
                return;
            }

            conn.send(FT.createMessage('file-chunk', {
                chunkIndex: i,
                totalChunks: totalChunks,
                data: currentChunks[i]
            }));

            sentChunks++;
            updateProgress(sentChunks, totalChunks);

            // Yield to event loop for responsiveness
            if (i % 10 === 0) {
                await new Promise(resolve => setTimeout(resolve, 0));
            }
        }

        // Step 5: Send file-complete
        conn.send(FT.createMessage('file-complete', {
            name: currentFileMeta.name,
            hash: currentFileHash,
            totalChunks: totalChunks
        }));

        logMessage(`File complete: ${currentFileMeta.name}`, 'info');

        // Next file
        currentFileIndex++;
        await sendNextFile();
    }

    // ============================================================
    // CHUNK RETRY HANDLING
    // ============================================================

    function handleChunkError(data) {
        if (typeof data.missingChunkIndex !== 'number') {
            logMessage('Received error: ' + (data.message || 'Unknown'), 'error');
            return;
        }

        const idx = data.missingChunkIndex;
        retryCounts[idx] = (retryCounts[idx] || 0) + 1;

        if (retryCounts[idx] > FT.MAX_CHUNK_RETRIES) {
            logMessage(`Chunk ${idx} exceeded max retries (${FT.MAX_CHUNK_RETRIES}). Aborting.`, 'error');
            stateMachine.transition(FT.STATES.ERROR);
            conn.send(FT.createMessage('error', { message: 'Max retries exceeded for chunk ' + idx }));
            return;
        }

        logMessage(`Resending chunk ${idx} (retry ${retryCounts[idx]}/${FT.MAX_CHUNK_RETRIES})`, 'warning');

        conn.send(FT.createMessage('file-chunk', {
            chunkIndex: idx,
            totalChunks: totalChunks,
            data: currentChunks[idx]
        }));
    }

    // ============================================================
    // PROGRESS
    // ============================================================

    function updateProgress(sent, total) {
        const pct = Math.round((sent / total) * 100);
        const bar = el('progress-bar');
        const text = el('progress-text');
        if (bar) bar.style.width = pct + '%';
        if (text) text.textContent = `${pct}% — Chunk ${sent}/${total}`;
    }

    // ============================================================
    // CLEANUP
    // ============================================================

    function cleanupTransferState() {
        currentChunks = [];
        retryCounts = {};
        currentFileMeta = null;
        currentFileHash = '';
        totalChunks = 0;
        sentChunks = 0;
    }

    // ============================================================
    // SESSION CONTROL
    // ============================================================

    function handleRegenerate() {
        if (heartbeat) heartbeat.stop();
        if (conn) conn.close();

        const result = FT.regenerateSession(peer, stateMachine);
        selectedFiles = [];
        cleanupTransferState();

        el('file-list').innerHTML = '';
        el('file-count').textContent = '';
        el('log').innerHTML = '';

        // Reinitialize with new ID
        peer = FT.initPeer(result.newId,
            (id) => {
                el('my-peer-id').textContent = id;
                logMessage('New session — ID regenerated', 'info');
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
        selectedFiles = [];
        cleanupTransferState();

        el('file-list').innerHTML = '';
        el('file-count').textContent = '';
        el('progress-section').style.display = 'none';

        logMessage('New session — stats reset, connection preserved', 'info');
    }

    // ============================================================
    // BOOT
    // ============================================================

    document.addEventListener('DOMContentLoaded', initialize);

})();
