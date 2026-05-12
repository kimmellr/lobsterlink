---
name: lobsterlink
description: Use when a human wants to share a logged-in browser tab via LobsterLink WebRTC so the agent can work through an authenticated session (2FA, CAPTCHAs, etc.). Triggers: "share the tab", "host this browser", "LobsterLink", "give me the viewer link", "I need to log in". Requires LobsterLink extension branch feature/hermes-integration.
---

# LobsterLink — Hermes Native Integration

Shares a live browser tab with a human over WebRTC via LobsterLink. The human opens a link, completes one step (login, 2FA, CAPTCHA), and closes it — the agent continues seamlessly.

## How it works

LobsterLink runs as a Chrome extension. The `feature/hermes-integration` branch adds an **agent bridge** — a content script loaded on `http://localhost:9224/*` that exposes `window.__lobsterlink__`. Hermes calls this via CDP `Runtime.evaluate`, bypassing the need for `chrome-extension://` navigation entirely.

## Prerequisites

1. Chrome with LobsterLink extension loaded (`feature/hermes-integration` branch)
2. Chrome running with remote debugging: `--remote-debugging-port=9222 --load-extension=<path>`
3. Agent bridge tab open at `http://localhost:9224/bridge`

## Setup (one-time)

### 1. Install LobsterLink extension

On the `feature/hermes-integration` branch:

```bash
# Clone the fork
git clone https://github.com/kimmellr/lobsterlink ~/lobsterlink

# Install in Chrome:
# 1. Open chrome://extensions
# 2. Enable "Developer mode" (top right)
# 3. Click "Load unpacked"
# 4. Select ~/lobsterlink
# 5. Copy the extension ID from the card

# Or via CLI (Mac):
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
  --remote-debugging-port=9222 \
  --load-extension=$HOME/lobsterlink
```

### 2. Verify extension loaded

Navigate Chrome to `http://localhost:9224/bridge` (or any `http://localhost:9224/*` URL).
Open DevTools → Console. You should see:
```
[LobsterLink] Agent bridge loaded on http://localhost:9224/... — supported actions: ...
```

### 3. Configure Hermes CDP URL (if not using Hermes's own Chrome)

In `~/.hermes/config.yaml`:

```yaml
browser:
  cdp_url: "ws://127.0.0.1:9222"
```

## API — `window.__lobsterlink__`

Call these via CDP `Runtime.evaluate` in the bridge tab context:

```javascript
// Ping — verify bridge is alive
const pong = await __lobsterlink__('ping')
// → { ok: true, ts: 1715500000000, version: "4.29.16.58" }

// Get full host status
const status = await __lobsterlink__('getStatus')
// → { hosting: false, peerId: null, capturedTabId: null, viewerConnected: false, ... }

// Start hosting a tab
const result = await __lobsterlink__('startHostingCDP', { tabId: 42 })
// → { success: true } or { error: "..." }

// Stop hosting
const stopped = await __lobsterlink__('stopHosting')
// → { success: true, alreadyStopping: false }

// Get viewer link (convenience)
const link = await __lobsterlink__('getViewerLink')
// → { peerId: "abc-123", viewerUrl: "https://lobsterl.ink/?host=abc-123", capturedTabId: 42, viewerConnected: false }
```

### Full workflow

```javascript
// 1. Open the agent bridge tab
browser_navigate("http://localhost:9224/")

// 2. Find or create the target tab to share
// Use CDP Target.getTargets or browser_snapshot to find the tab ID

// 3. Start hosting
const start = await __lobsterlink__('startHostingCDP', { tabId: <TARGET_TAB_ID> })

// 4. Poll until hosting is active
let peerId = null
for (let i = 0; i < 30; i++) {
  const s = await __lobsterlink__('getStatus')
  if (s.hosting && s.peerId) {
    peerId = s.peerId
    break
  }
  await new Promise(r => setTimeout(r, 500))
}

// 5. Return viewer link
const viewerUrl = `https://lobsterl.ink/?host=${peerId}`

// 6. Human completes their task...

// 7. Stop hosting
await __lobsterlink__('stopHosting')
```

## Hard Rules

- **The hosted tab must remain frontmost.** If it goes background, screencast stalls and the viewer goes black. Use `__lobsterlink__('controlEvent', { event: { type: 'focusTab', tabId } })` to refocus.
- **Always verify with `ping`** before issuing commands — confirms the bridge is loaded.
- **Extension ID is not needed** for the CDP bridge approach. The bridge tab context IS the integration point.
- If the bridge tab navigates away, reload `http://localhost:9224/` to re-inject the content script.

## Limitations

- Screencast stalls if the hosted tab loses focus — keep it frontmost
- `chrome-extension://` URLs are NOT used in this flow — all communication goes through the bridge tab HTTP endpoint
- The `ping` response includes the extension version — use this to verify the right branch is loaded

## Architecture

```
Hermes (CDP)                    Chrome + LobsterLink Extension
    │                                      │
    │  1. browser_navigate("http://localhost:9224/")
    │     (opens agent bridge tab)
    │                                      │
    │  2. Runtime.evaluate: __lobsterlink__('getStatus')
    │     │
    │     ├─→ content script (bridge-agent.js)
    │     │      window.__lobsterlink__(action)
    │     │
    │     └─→ chrome.runtime.sendMessage
    │              │
    │              └─→ background.js service worker
    │                        │
    │                        ├─→ chrome.tabs (tab control)
    │                        ├─→ PeerJS (WebRTC setup)
    │                        └─→ CDP Page.startScreencast
    │
    │  3. Viewer URL returned: https://lobsterl.ink/?host=<peerId>
    │     Human opens link → live tab view at lobsterl.ink
```

## Uninstall

To remove the extension: open `chrome://extensions` and click "Remove" on LobsterLink.

## References

- Extension repo: `https://github.com/kimmellr/lobsterlink` (branch `feature/hermes-integration`)
- Design doc: `docs/hermes-integration-design.md`
- Upstream: `https://github.com/davidguttman/lobsterlink`
- Live viewer: `https://lobsterl.ink`
