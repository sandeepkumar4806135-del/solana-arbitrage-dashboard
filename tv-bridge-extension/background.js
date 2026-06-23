// ============================================================
// background.js  –  TradingView Alert Forwarder
// ============================================================
// This is the "service worker" that runs in the background
// inside the Chrome Extension process.
// It listens for messages sent by content.js (which runs inside
// the TradingView page) and forwards any captured JSON alerts
// to your local arbitrage engine via HTTP POST.
//
// Paper Trading Mode:
//   When the dashboard has paper trading enabled, the engine
//   will simulate trades instead of executing on mainnet.
//   The extension sends a "paperTrading" flag in the POST body
//   so the backend can route accordingly.
// ============================================================

// ------------------------------------------------------------------
// Configuration – change these to match your setup
// ------------------------------------------------------------------
const ENGINE_URL = "http://localhost:3000/api/trade";

// ------------------------------------------------------------------
// Step 1 – Listen for messages from content.js
// ------------------------------------------------------------------
chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  // --- Step 1a – Only handle alert-triggered messages -------------
  if (message.type !== "ALERT_TRIGGERED") {
    return;
  }

  // --- Step 1b – Extract the JSON payload ------------------------
  const payload = message.payload;

  if (!payload) {
    console.warn("[TV-Bridge] Received ALERT_TRIGGERED but payload is empty.");
    sendResponse({ status: "error", reason: "empty payload" });
    return;
  }

  console.log("[TV-Bridge] Forwarding alert to engine:", payload);

  // ------------------------------------------------------------------
  // Step 2 – POST the payload to the engine
  // ------------------------------------------------------------------
  // We augment the payload with a `paperTrading` flag so the backend
  // knows whether to simulate or execute for real. The flag is read
  // from chrome.storage.local, which the dashboard sets whenever the
  // user toggles Paper Trading Mode.
  // ------------------------------------------------------------------
  chrome.storage.local.get(["paperTradingEnabled"], function (result) {
    const paperTrading = result.paperTradingEnabled === true;

    const body = {
      ...payload,
      paperTrading: paperTrading,
      source: "tradingview-bridge",
      timestamp: Date.now(),
    };

    fetch(ENGINE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
      .then(function (response) {
        if (!response.ok) {
          throw new Error(
            "Server responded with " + response.status + " " + response.statusText
          );
        }
        return response.text();
      })
      .then(function (body) {
        console.log(
          "[TV-Bridge] Engine accepted the alert" +
            (paperTrading ? " (PAPER MODE)" : " (LIVE MODE)") +
            ". Response:",
          body
        );
        sendResponse({ status: "ok", serverResponse: body, paperTrading });
      })
      .catch(function (error) {
        console.error("[TV-Bridge] Failed to forward alert:", error.message);
        sendResponse({ status: "error", reason: error.message });
      });
  });

  // ------------------------------------------------------------------
  // IMPORTANT: Return true to indicate async sendResponse
  // ------------------------------------------------------------------
  return true;
});

// ------------------------------------------------------------------
// (Optional) – Log that the background script has started
// ------------------------------------------------------------------
console.log("[TV-Bridge] Background service worker started. Waiting for alerts…");