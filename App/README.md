# File Transfer App

> **Peer-to-Peer File Transfer PWA** — Zero backend, fully static, deployable to GitHub Pages.

## Overview

A production-grade Progressive Web App for direct browser-to-browser file transfer using WebRTC. No servers, no cloud storage, no accounts — just encrypted peer-to-peer connections.

## Features

- **WebRTC P2P** — Direct encrypted data channel between browsers
- **SHA-256 Integrity** — Files hashed before send and after receive; mismatches rejected
- **64KB Fixed Chunks** — Deterministic chunking with sequential delivery
- **Chunk Retry** — Missing chunks detected and re-requested (max 3 retries)
- **Duplicate Detection** — SHA-256 hashes stored in IndexedDB; duplicates blocked
- **File System Access API** — Save directly to a chosen folder (Chromium desktop)
- **Transfer Speed** — Real-time speed via `RTCPeerConnection.getStats()`
- **Heartbeat Monitor** — 5s heartbeat, 15s timeout → auto-disconnect
- **Finite State Machine** — 9 explicit states with validated transitions
- **PWA / Offline** — Installable, service worker cached, works offline
- **Zero Backend** — Fully static, GitHub Pages compatible

## Project Structure

```
App/
├── index.html          # Landing page
├── sender.html         # Sender interface
├── receiver.html       # Receiver interface
├── manifest.json       # PWA manifest
├── sw.js               # Service worker
├── css/
│   └── style.css       # Design system
├── js/
│   ├── common.js       # State machine, SHA-256, heartbeat, IndexedDB
│   ├── app.js          # PeerJS init, SW registration, session control
│   ├── sender.js       # File selection, chunking, retry handling
│   └── receiver.js     # Chunk reception, verification, saving
└── assets/
    ├── icons/
    │   ├── icon-192.png
    │   └── icon-512.png
    └── images/
        └── logo.png
```

## Deployment

### GitHub Pages

1. Push the `App/` directory contents to a GitHub repository
2. Enable GitHub Pages in Settings → Pages → Source: main branch
3. Access at `https://username.github.io/repo-name/`

### Local Testing

Serve with any static server:

```bash
# Python
python -m http.server 8000

# Node.js
npx serve .
```

> **Note:** WebRTC requires HTTPS in production. localhost is exempt for testing.

## Usage

1. Open **Receiver** page → copy Peer ID
2. Open **Sender** page → paste Receiver ID → Connect
3. Select files or folders → Send
4. Receiver verifies integrity and saves automatically

## Message Protocol

| Type | Direction | Purpose |
|------|-----------|---------|
| `file-meta` | Sender → Receiver | File name, size, hash, chunk count |
| `file-chunk` | Sender → Receiver | Individual chunk data |
| `file-complete` | Sender → Receiver | Transfer completion signal |
| `error` | Both | Missing chunk request / abort |
| `warning` | Both | Non-fatal notifications |
| `system` | Both | Status messages |
| `heartbeat` | Both | Keep-alive signal |

## Connection States

`idle` → `connecting` → `connected` → `transferring` → `verifying` → `saving` → `completed`

Error/disconnect can occur from most states. All transitions are logged and validated.

## License

MIT
