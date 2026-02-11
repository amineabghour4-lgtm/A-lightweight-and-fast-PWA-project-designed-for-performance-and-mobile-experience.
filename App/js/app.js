/**
 * app.js — PeerJS initialization, Service Worker registration
 * Shared entry-point logic for sender.html and receiver.html
 */

(function () {
    'use strict';

    const FT = window.FTApp;

    // ============================================================
    // SERVICE WORKER REGISTRATION
    // ============================================================

    function registerServiceWorker() {
        if ('serviceWorker' in navigator) {
            navigator.serviceWorker
                .register('./sw.js', { scope: './' })
                .then((registration) => {
                    console.log('[SW] Registered with scope:', registration.scope);
                })
                .catch((error) => {
                    console.error('[SW] Registration failed:', error);
                });
        } else {
            console.warn('[SW] Service Workers not supported');
        }
    }

    // ============================================================
    // PEERJS INITIALIZATION
    // ============================================================

    function initPeer(peerId, onOpen, onError, onDisconnected) {
        const peer = new Peer(peerId, FT.ICE_CONFIG);

        peer.on('open', (id) => {
            console.log('[Peer] Open with ID:', id);
            if (onOpen) onOpen(id);
        });

        peer.on('error', (err) => {
            console.error('[Peer] Error:', err.type, err.message);
            if (onError) onError(err);
        });

        peer.on('disconnected', () => {
            console.warn('[Peer] Disconnected from signaling server');
            if (onDisconnected) onDisconnected();
        });

        peer.on('close', () => {
            console.log('[Peer] Connection closed');
        });

        return peer;
    }

    // ============================================================
    // CONNECTION HELPERS
    // ============================================================

    function monitorICE(conn) {
        if (!conn || !conn.peerConnection) return;
        const pc = conn.peerConnection;

        pc.addEventListener('iceconnectionstatechange', () => {
            console.log('[ICE] iceConnectionState:', pc.iceConnectionState);
        });

        pc.addEventListener('connectionstatechange', () => {
            console.log('[ICE] connectionState:', pc.connectionState);
        });
    }

    // ============================================================
    // SESSION CONTROL
    // ============================================================

    /**
     * Regenerate Session:
     * - Destroy connection
     * - Generate new secure ID
     * - Reinitialize PeerJS
     * - Reset state machine to idle
     */
    function regenerateSession(peer, stateMachine) {
        if (peer) {
            peer.destroy();
        }
        stateMachine.reset();
        const newId = FT.generateSecureId();
        return { newId };
    }

    /**
     * New Session:
     * - Reset statistics only
     * - Keep connection alive
     * - Do NOT modify session ID
     * - Do NOT reinitialize PeerJS
     */
    function newSession(stateMachine) {
        if (stateMachine.state !== FT.STATES.IDLE &&
            stateMachine.state !== FT.STATES.COMPLETED &&
            stateMachine.state !== FT.STATES.ERROR) {
            stateMachine.transition(FT.STATES.IDLE);
        } else if (stateMachine.state !== FT.STATES.IDLE) {
            stateMachine.transition(FT.STATES.IDLE);
        }
        return true;
    }

    // ============================================================
    // INIT
    // ============================================================

    registerServiceWorker();

    // Export to global
    Object.assign(FT, {
        initPeer,
        monitorICE,
        regenerateSession,
        newSession
    });

})();
