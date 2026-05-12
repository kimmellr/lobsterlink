# LobsterLink Hermes Integration — Feature Design

**Branch:** `feature/hermes-integration`
**Status:** Draft
**Author:** kimmellr (for merge consideration into `master`)

---

## Problem Statement

Hermes Agent cannot use LobsterLink's bridge UI because:
1. Hermes launches its own internal headless Chrome (`HeadlessChrome/147.0.0.0`) — a **separate process** from any Chrome the user has running with LobsterLink loaded
2. Headless Chrome does not support navigating to `chrome-extension://` URLs (Chrome team confirmed no plans to support this)
3. The existing OpenClaw integration works because OpenClaw's browser IS the LobsterLink Chrome; Hermes does not have this luxury

Current workaround: launch a separate Chrome manually on port 9223, then configure Hermes to use that CDP endpoint. This is fragile, manual, and not profile-aware.

---

## Design Goals

1. **Zero user setup** — Hermes can initiate a LobsterLink session without the user manually opening Chrome
2. **Mergeable** — Changes to the LobsterLink repo are minimal, non-breaking, and benefit all agent runtimes (not just Hermes)
3. **Secure by default** — The integration endpoint only listens on `localhost`, requires no new permissions beyond what the extension already has
4. **Extension-agnostic** — The mechanism works for any CDP-capable agent, not just Hermes

---

## Architecture

### Option A — Chrome Extension API over CDP (chosen)

**Core insight:** The extension's `background.js` service worker already maintains host state and exposes control via `chrome.runtime.sendMessage`. A content script injected into a regular page can bridge between an external CDP connection and the extension's message API.

**The mechanism:**

1. Hermes launches Chrome with `--remote-debugging-port=9222 --load-extension=...` (or connects to an existing Chrome)
2. Hermes uses CDP (`browser_cdp` tool) to attach to a tab (or creates a new one)
3. Hermes injects a **agent bridge script** into that tab via `Page.addScriptToEvaluateOnNewDocument`
4. The bridge script exposes an **HTTP API on localhost:9223** (configurable port) that proxies to `chrome.runtime.sendMessage`
5. Hermes communicates with the extension by calling `http://localhost:9223/lobsterlink/api?action=...` from the agent side

**Why this works:**
- No `chrome-extension://` navigation needed — the bridge runs on a regular `http://` tab URL
- Works in headless Chrome because regular HTTP pages are fully supported in headless mode
- Extension permissions (tabs, debugger, storage) are already granted; no new permissions needed
- The bridge script is added to all new documents, ensuring it persists across navigations

**Caveat:** Requires a regular HTTP page to be open (or created) in the Chrome instance. This is trivial — Hermes can open `about:blank` or a blank HTML page as the control context.

### Option B — Offscreen Document HTTP Server (rejected)

Use the offscreen document (`offscreen.js`) to run a TCP server. Rejected because:
- Chrome extensions cannot bind TCP sockets directly
- Would require a native component or extra permission
- More invasive to the extension architecture

### Option C — Chrome Native Messaging (rejected)

Use Chrome's native messaging host API. Rejected because:
- Requires a native binary installed on the system
- Not portable across platforms without compilation
- Overkill for what is essentially a message-passing problem

---

## Detailed Design: Option A

### New Files

#### `agent-bridge/bridge-agent.js`

A content script injected into a blank/control tab. It:
- Listens on `window` for postMessage events from the tab's JavaScript context
- Proxies those calls to `chrome.runtime.sendMessage` (extension API)
- Sends responses back via `window.postMessage`
- Optionally exposes a minimal HTTP fetch endpoint if the tab context allows

**Actually, a cleaner approach:** Instead of postMessage, the bridge script attaches an `XMLHttpRequest` interceptor or simply exposes a global function `__lobsterlink__(action, params)` that Hermes can call via `Runtime.evaluate`.

**Even cleaner (chosen):** Use a **fetch interceptor** on a dedicated localhost endpoint path. The bridge script registers a Service Worker that handles `http://localhost:<PORT>/lobsterlink/*` requests. But service workers in a blank tab may not persist...

**Most reliable approach:** The bridge script runs as a content script on a **persistent background page** or **new document**. It exposes a global function `window.LobsterLink = { api(action, params) }` that Hermes calls via CDP `Runtime.evaluate`.

### File Changes to Existing Extension

#### 1. `manifest.json` — add permissions and agent-bridge content script

```json
{
  "manifest_version": 3,
  "name": "LobsterLink",
  "version": "4.29.16.58",
  "description": "Remote browser tab viewing and control via WebRTC — now with Hermes/agent integration",
  "permissions": [
    "tabs",
    "debugger",
    "activeTab",
    "offscreen",
    "scripting",
    "clipboardWrite",
    "storage"
  ],
  "host_permissions": [
    "http://127.0.0.1/*",
    "http://localhost/*",
    "<all_urls>"
  ],
  "background": {
    "service_worker": "background.js"
  },
  "action": {
    "default_popup": "popup.html",
    "default_title": "LobsterLink"
  },
  "content_scripts": [
    {
      "matches": ["http://localhost:9224/*", "http://127.0.0.1:9224/*"],
      "js": ["agent-bridge/bridge-agent.js"],
      "run_at": "document_start"
    }
  ],
  "icons": {},
  "web_accessible_resources": []
}
```

**Key decisions:**
- Content script only loads on `http://localhost:9224/*` — a dedicated agent port, not `<all_urls>`
- No new permissions required — `host_permissions` already covers `http://127.0.0.1/*`

#### 2. `agent-bridge/bridge-agent.js` (new file)

```javascript
// agent-bridge/bridge-agent.js
// Content script loaded only on http://localhost:9224/*
// Exposes LobsterLink extension API to any CDP/Runtime.evaluate caller.

(function () {
  'use strict';

  // Port must match what Hermes configures
  const DEFAULT_AGENT_PORT = 9224;

  // Expose global API that Hermes can call via CDP Runtime.evaluate
  window.__lobsterlink__ = async function (action, params) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ action, ...params }, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve(response);
        }
      });
    });
  };

  // Also expose raw sendMessage for background.js to handle
  // Supported actions (from background.js message handler):
  //   - getStatus        → returns full host state
  //   - startHostingCDP  → { tabId }
  //   - stopHosting
  //   - controlEvent     → { event: { type, tabId?, width?, height? } }
  //   - getDiagnostics   → recent diagnostic log entries
  //   - ping             → health check

  window.__lobsterlink__.actions = [
    'getStatus',
    'startHostingCDP',
    'stopHosting',
    'controlEvent',
    'getDiagnostics',
    'ping'
  ];

  console.log('[LobsterLink] Agent bridge loaded on', window.location.href);
})();
```

#### 3. `hermes/SKILL.md` (new file in repo)

A proper Hermes SKILL.md that lives in the LobsterLink repo — installable via `hermes skills install`. This is the file referenced in the plan's success criteria.

```markdown
---
name: lobsterlink
description: Use when a human wants to share a logged-in browser tab via LobsterLink WebRTC so the agent can work through an authenticated session (2FA, CAPTCHAs, etc.). Triggers: "share the tab", "host this browser", "LobsterLink", "give me the viewer link", "I need to log in".
---

# LobsterLink Tab Share (Hermes Native)

Use LobsterLink to share a live browser tab with a human over WebRTC. The human opens a link, completes one step (login, 2FA, CAPTCHA), and closes it — the agent continues seamlessly.

## Prerequisites

- LobsterLink extension installed in Chrome with the `feature/hermes-integration` branch (or merged release)
- Chrome running with remote debugging enabled and the extension loaded
- Agent port 9224 available on localhost

## Quick Start

### 1. Launch Chrome (if not running)

Hermes can launch Chrome with the extension pre-loaded:

  browser_navigate to "about:blank"
  # Then evaluate via CDP to confirm extension is present

Or if Chrome is already running with LobsterLink, connect to it via the browser.cdp_url config.

### 2. Open the agent bridge tab

Navigate the browser to `http://localhost:9224/bridge`

This loads the content script that exposes `window.__lobsterlink__` to CDP.

### 3. Start hosting

Inject and call:

  __lobsterlink__('startHostingCDP', { tabId: <target-tab-id> })

### 4. Get viewer link

Call:

  const status = __lobsterlink__('getStatus')
  // status.peerId → the WebRTC peer ID
  // Viewer URL: https://lobsterl.ink/?host=<peerId>

## API Reference

### window.__lobsterlink__(action, params)

| Action | Params | Returns |
|--------|--------|---------|
| `ping` | none | `{ ok: true, ts }` |
| `getStatus` | none | Full host state object |
| `startHostingCDP` | `{ tabId: number }` | `{ success: true }` or `{ error }` |
| `stopHosting` | none | `{ success: true }` |
| `controlEvent` | `{ event: { type, tabId?, width?, height? } }` | `{ success: true }` |
| `getDiagnostics` | none | Array of recent diagnostic entries |

### Control event types

| Type | Additional Fields |
|------|-------------------|
| `focusTab` | `tabId` |
| `switchTab` | `tabId` |
| `setViewport` | `width`, `height` |

## Full Workflow

1. **browser_navigate** to `http://localhost:9224/` (agent bridge context)
2. **Find target tab** using CDP `Target.getTargets` or tab list
3. **Inject + call** `__lobsterlink__('startHostingCDP', { tabId })`
4. **Poll** `__lobsterlink__('getStatus')` until `hosting: true` and `peerId` is set
5. **Return** `https://lobsterl.ink/?host=${peerId}` to the user
6. **Wait** for human to complete their task
7. **Call** `__lobsterlink__('stopHosting')` to end the session

## Limitations

- The hosted tab must remain frontmost / active — screencast stalls if backgrounded
- Health check (`ping`) is the best way to confirm the bridge is loaded before issuing commands
- If the bridge tab navigates away, reload `http://localhost:9224/` to re-inject the content script

## Architecture

- `agent-bridge/bridge-agent.js` — content script injected on the agent bridge URL
- The bridge proxies calls to `chrome.runtime.sendMessage`, which `background.js` handles
- Background service worker manages PeerJS WebRTC and CDP screencast
- No `chrome-extension://` navigation needed — works in headless Chrome
```

---

## Hermes Code Changes Required (in `hermes-agent` repo, NOT in LobsterLink)

### 1. `tools/browser_tool.py` — support `--load-extension` flag

When `browser.extraArgs` includes `--load-extension`, Hermes should:
- Launch Chrome in a mode that allows extension loading (not default headless)
- OR pass `--headless=new` to enable extensions in headless mode

### 2. `hermes/skills/lobsterlink/SKILL.md` — new skill (already planned as T4)

The Hermes-side skill that wraps the full workflow.

### 3. Optional: Built-in CDP bridge command

A native Hermes tool like `browser_lobsterlink_start` that:
1. Launches/configures Chrome with LobsterLink extension
2. Opens the bridge tab
3. Exposes `lobsterlink_*` tools for start/stop/get_status

This would make the integration feel like a first-class Hermes feature.

---

## Breaking / Non-Breaking Considerations

- **Non-breaking:** All existing LobsterLink UI (bridge.html, popup.html) works unchanged
- **Non-breaking:** The agent bridge content script only loads on `http://localhost:9224/*` — no effect on normal browsing
- **Non-breaking:** No new extension permissions beyond existing `host_permissions` for localhost
- **Note:** Chrome 139+ (March 2026) removes `--disable-extensions-except` from branded Chrome builds — `--load-extension` still works but `--disable-extensions-except` may not. The integration should use `--load-extension` alone or investigate `--extensions-on-chrome-urls` as a replacement.

---

## Test Plan

1. Launch Chrome with `--load-extension=<lobsterlink-path> --remote-debugging-port=9222`
2. `browser_navigate` to `http://localhost:9224/` in Hermes
3. `browser_console` evaluate `window.__lobsterlink__('ping')` → `{ ok: true }`
4. `browser_console` evaluate `window.__lobsterlink__('getStatus')` → host state
5. Start hosting a tab, get peer ID
6. Open viewer URL, verify live tab view
7. Stop hosting, verify state clears

---

## Future Enhancements (Phase 2)

- Auto-detect when a site requires human intervention (2FA, CAPTCHA) and prompt proactively
- Support multiple simultaneous viewers
- Built-in `lobsterlink_*` native Hermes tools (not just skill-based)
