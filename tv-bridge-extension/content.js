// ============================================================
// content.js  –  TradingView Alert Capturer
// ============================================================
// This script runs inside every TradingView chart page.
// It watches the page for popup alert dialogs that TradingView
// creates when a price alert is triggered.
// When it finds one, it reads the text, checks if it's valid
// JSON, and sends it to the background script.
// ============================================================

// ------------------------------------------------------------------
// Step 1 – Create a MutationObserver that watches the whole page
// ------------------------------------------------------------------
// A MutationObserver lets us react whenever new HTML elements are
// added to the page. This is better than polling every X seconds
// because it's instant and uses less CPU.
// ------------------------------------------------------------------

const observer = new MutationObserver(function (mutations) {
  // For every batch of changes that happened on the page…
  for (const mutation of mutations) {
    // Look at each new element that was added
    for (const node of mutation.addedNodes) {
      // We only care about actual HTML elements (not text nodes)
      if (node.nodeType !== Node.ELEMENT_NODE) continue;

      const el = /** @type {HTMLElement} */ (node);

      // ---------------------------
      // 1a. Check for known popup containers
      // ---------------------------
      // TradingView uses several different CSS classes for its
      // alert popups depending on the version of the site.
      // We check for the most common ones here.
      // ---------------------------
      const isAlertPopup =
        el.classList.contains("tv-alert-notification") ||
        el.classList.contains("alert-notification") ||
        el.classList.contains("tv-dialog__modal") ||
        el.classList.contains("tv-modal") ||
        el.matches('[class*="alert"]') ||
        el.matches('[class*="notification"]');

      if (isAlertPopup) {
        // Grab all the visible text inside the popup
        const text = el.innerText || el.textContent || "";
        if (text.trim()) {
          trySendAlert(text.trim());
        }
        continue; // already handled this node
      }

      // ---------------------------
      // 1b. Also check child elements inside the added node
      // ---------------------------
      // Sometimes the parent container is added first, and the actual
      // popup element is deeper inside. So we search recursively.
      // ---------------------------
      const popup = el.querySelector(
        ".tv-alert-notification, " +
        ".alert-notification, " +
        ".tv-dialog__modal, " +
        ".tv-modal, " +
        '[class*="alert"], ' +
        '[class*="notification"]'
      );
      if (popup) {
        const text = popup.innerText || popup.textContent || "";
        if (text.trim()) {
          trySendAlert(text.trim());
        }
      }
    }
  }
});

// ------------------------------------------------------------------
// Step 2 – Start watching the page
// ------------------------------------------------------------------
// Watch the entire document body for any new child nodes being added.
// This covers both the initial page load and any later DOM changes.
// ------------------------------------------------------------------
observer.observe(document.body, {
  childList: true,        // watch direct children being added/removed
  subtree: true,          // also watch all descendants (nested elements)
  attributes: false,      // we don't care about style changes
  characterData: false    // we don't care about individual text changes
});

console.log("[TV-Bridge] Alert observer started. Waiting for popups…");

// ------------------------------------------------------------------
// Helper – trySendAlert(text)
// ------------------------------------------------------------------
// This function tries to parse the captured text as JSON.
// If it succeeds, we send the JSON object to the background script.
// If it fails (e.g. the popup is just a human-readable message),
// we silently ignore it.
// ------------------------------------------------------------------
function trySendAlert(text) {
  // Remove extra whitespace/newlines to make parsing easier
  const cleaned = text.replace(/\s+/g, " ").trim();

  // Does the text *look* like it could be JSON?
  // JSON always starts with '{' or '[' and ends with '}' or ']'
  const looksLikeJson =
    (cleaned.startsWith("{") && cleaned.endsWith("}")) ||
    (cleaned.startsWith("[") && cleaned.endsWith("]"));

  if (!looksLikeJson) {
    console.log("[TV-Bridge] Popup detected but text is not JSON – ignoring:", cleaned);
    return;
  }

  try {
    const json = JSON.parse(cleaned);
    console.log("[TV-Bridge] JSON alert captured:", json);

    // Send the parsed JSON object to the background script
    chrome.runtime.sendMessage(
      { type: "ALERT_TRIGGERED", payload: json },
      function (response) {
        // Optional callback – we just log if there was an error
        if (chrome.runtime.lastError) {
          console.warn("[TV-Bridge] Message send failed:", chrome.runtime.lastError.message);
        } else {
          console.log("[TV-Bridge] Background script responded:", response);
        }
      }
    );
  } catch (e) {
    // Text looked like JSON but wasn't valid – skip it
    console.log("[TV-Bridge] Text looks like JSON but failed to parse:", e.message);
  }
}