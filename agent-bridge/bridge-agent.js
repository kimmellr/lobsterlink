// agent-bridge/bridge-agent.js
// Content script loaded only on http://localhost:9224/*
// Exposes LobsterLink extension API to any CDP/Runtime.evaluate caller.
//
// HOW IT WORKS:
// The extension's background.js (service worker) handles all WebRTC/tab hosting logic
// and exposes control via chrome.runtime.sendMessage with action types.
// This bridge proxies calls from the CDP context into chrome.runtime.sendMessage.
//
// USAGE (from Hermes CDP Runtime.evaluate):
//   const result = await __lobsterlink__('getStatus')
//   const startResult = await __lobsterlink__('startHostingCDP', { tabId: 123 })
//   const stopResult = await __lobsterlink__('stopHosting')

(function () {
  'use strict';

  // Validate we're on the right context
  if (!window.chrome || !window.chrome.runtime) {
    console.error('[LobsterLink] bridge-agent: chrome.runtime not available');
    return;
  }

  // Expose the global API callable via CDP Runtime.evaluate
  window.__lobsterlink__ = async function (action, params) {
    return new Promise((resolve, reject) => {
      const message = params ? { action, ...params } : { action };

      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve(response);
        }
      });
    });
  };

  // Supported action types (mirrors background.js message handler)
  // background.js handles: ping, getStatus, startHostingCDP, stopHosting,
  //                       controlEvent, getDiagnostics, openViewer, clearDiagnostics
  window.__lobsterlink__.supportedActions = [
    'ping',
    'getStatus',
    'startHostingCDP',
    'stopHosting',
    'controlEvent',
    'getDiagnostics',
    'openViewer',
    'clearDiagnostics'
  ];

  // Sync version for cases where async isn't needed
  window.__lobsterlink__.send = function (action, params) {
    const message = params ? { action, ...params } : { action };
    chrome.runtime.sendMessage(message);
  };

  // Health check — call this first to verify the bridge is loaded
  window.__lobsterlink__.ping = async function () {
    return window.__lobsterlink__('ping');
  };

  // Full host state
  window.__lobsterlink__.getStatus = async function () {
    return window.__lobsterlink__('getStatus');
  };

  // Start hosting a tab
  // @param {number} tabId - Chrome tab ID to host
  window.__lobsterlink__.startHosting = async function (tabId) {
    return window.__lobsterlink__('startHostingCDP', { tabId });
  };

  // Stop hosting
  window.__lobsterlink__.stopHosting = async function () {
    return window.__lobsterlink__('stopHosting');
  };

  // Send a control event to the background script
  // @param {object} event - { type: 'focusTab'|'switchTab'|'setViewport', tabId?, width?, height? }
  window.__lobsterlink__.control = async function (event) {
    return window.__lobsterlink__('controlEvent', { event });
  };

  // Get peer ID and viewer URL in one call (convenience)
  window.__lobsterlink__.getViewerLink = async function () {
    const status = await window.__lobsterlink__('getStatus');
    if (!status?.hosting || !status?.peerId) {
      throw new Error('Not currently hosting');
    }
    return {
      peerId: status.peerId,
      viewerUrl: `https://lobsterl.ink/?host=${status.peerId}`,
      capturedTabId: status.capturedTabId,
      viewerConnected: status.viewerConnected
    };
  };

  console.log(
    '[LobsterLink] Agent bridge loaded on',
    window.location.href,
    '— supported actions:',
    window.__lobsterlink__.supportedActions.join(', ')
  );
})();
