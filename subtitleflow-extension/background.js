/**
 * background.js — SubtitleFlow service worker (MV3).
 *
 * Responsibilities:
 *  1. Handle startCapture / stopCapture messages from the popup.
 *  2. Obtain a tabCapture stream ID for the active YouTube tab.
 *  3. Manage the offscreen document lifecycle.
 *  4. Relay translation results from offscreen → content script.
 *  5. Monitor YouTube tab close/navigation to auto-stop capture.
 */

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
/** @type {number | null} */
let activeYouTubeTabId = null;
let isCapturing = false;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Log with a consistent prefix so debugging is easier. */
function log(...args) {
  console.log("[SubtitleFlow:bg]", ...args);
}

/** Send a status update to the popup (if open). */
async function notifyPopup(status, extra = {}) {
  try {
    await chrome.runtime.sendMessage({ action: "captureStatus", status, ...extra });
  } catch {
    // Popup is not open — that's fine.
  }
}

/** Query the current active YouTube tab. Returns null if none. */
async function getYouTubeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id && tab.url && tab.url.includes("youtube.com")) {
    return tab;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Offscreen document management
// ---------------------------------------------------------------------------
const OFFSCREEN_PATH = "offscreen.html";

/** Ensure exactly one offscreen document exists. */
async function createOffscreen() {
  const clients = await chrome.offscreen.hasDocument();
  if (!clients) {
    log("Creating offscreen document …");
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ["USER_MEDIA"],
      justification: "Capture tab audio for transcription",
    });
    // Give the offscreen document a moment to initialise its message listener.
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** Tear down the offscreen document. */
async function closeOffscreen() {
  try {
    await chrome.offscreen.closeDocument();
  } catch {
    // Already closed or never created.
  }
}

// ---------------------------------------------------------------------------
// Start / Stop orchestration
// ---------------------------------------------------------------------------

/**
 * Start the capture pipeline.
 * Called when the popup sends { action: "startCapture", apiUrl }.
 */
async function handleStartCapture(apiUrl) {
  if (isCapturing) {
    log("Capture already running — ignoring duplicate start");
    return;
  }

  const tab = await getYouTubeTab();
  if (!tab) {
    log("No active YouTube tab found");
    await notifyPopup("error", { message: "Open a YouTube video first" });
    return;
  }

  activeYouTubeTabId = /** @type {number} */ (tab.id);
  log(`YouTube tab found — id=${activeYouTubeTabId}`);

  // Step 1: Get a stream ID for tab audio capture.
  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({
      targetTabId: activeYouTubeTabId,
    });
  } catch (err) {
    log("tabCapture.getMediaStreamId failed:", err);

    // Provide specific guidance based on the error.
    let msg = "Could not capture tab audio.";
    if (err.message && err.message.includes("permission")) {
      msg += " Permission denied — you must click the capture dialog.";
    } else if (err.message && err.message.includes("active")) {
      msg += " Make sure the YouTube tab is the active tab and video is playing.";
    } else {
      msg += " Refresh the YouTube page, make sure the video is playing, and try again.";
    }
    await notifyPopup("error", { message: msg });
    return;
  }

  log(`Got stream ID: ${streamId}`);

  // Step 2: Create the offscreen document.
  try {
    await createOffscreen();
  } catch (err) {
    log("Failed to create offscreen document:", err);
    await notifyPopup("error", { message: "Failed to initialise audio capture" });
    return;
  }

  // Step 3: Tell the offscreen document to start recording.
  try {
    await chrome.runtime.sendMessage({
      action: "startRecording",
      streamId,
      apiUrl,
      targetTabId: activeYouTubeTabId,
    });
  } catch (err) {
    log("Failed to send startRecording to offscreen:", err);
    await closeOffscreen();
    await notifyPopup("error", { message: "Failed to start audio capture" });
    return;
  }

  isCapturing = true;

  // Step 4: Tell the content script recording has started so it can
  // capture the video.currentTime anchor for subtitle sync.
  try {
    await chrome.tabs.sendMessage(activeYouTubeTabId, {
      action: "recordingStarted",
    });
  } catch {
    // Content script may not be injected yet — inject it now.
    try {
      await chrome.scripting.executeScript({
        target: { tabId: activeYouTubeTabId },
        files: ["content.js"],
      });
      await chrome.scripting.insertCSS({
        target: { tabId: activeYouTubeTabId },
        files: ["content.css"],
      });
      await chrome.tabs.sendMessage(activeYouTubeTabId, {
        action: "recordingStarted",
      });
    } catch (injectErr) {
      log("Content script injection failed:", injectErr.message);
    }
  }

  await notifyPopup("active");
  log("Capture pipeline started ✓");
}

/** Stop the capture pipeline. */
async function handleStopCapture(reason = "user") {
  if (!isCapturing) return;

  log(`Stopping capture (reason: ${reason}) …`);

  // Tell offscreen to tear down media.
  try {
    await chrome.runtime.sendMessage({ action: "stopRecording" });
  } catch {
    // Offscreen may already be gone.
  }

  // Tell content script to reset its sync state.
  if (activeYouTubeTabId) {
    try {
      await chrome.tabs.sendMessage(activeYouTubeTabId, { action: "stopCapture" });
    } catch {
      // Content script may be gone — fine.
    }
  }

  await closeOffscreen();
  activeYouTubeTabId = null;
  isCapturing = false;
  await notifyPopup("stopped", { reason: reason === "user" ? "Capture stopped" : `Stopped: ${reason}` });
  log("Capture pipeline stopped ✓");
}

// ---------------------------------------------------------------------------
// Message routing
// ---------------------------------------------------------------------------

/**
 * Forward a subtitle to the YouTube content script, including timing metadata
 * so the content script can display it at the correct video timestamp.
 */
async function forwardSubtitle(text, chunkIndex, chunkStartOffset, chunkDuration) {
  if (!activeYouTubeTabId) return;
  try {
    await chrome.tabs.sendMessage(activeYouTubeTabId, {
      action: "displaySubtitle",
      text,
      chunkIndex,
      chunkStartOffset,
      chunkDuration,
    });
  } catch (err) {
    log("Failed to forward subtitle:", err.message);
    // The content script might need re-injection.
    // Try injecting programmatically.
    try {
      await chrome.scripting.executeScript({
        target: { tabId: activeYouTubeTabId },
        files: ["content.js"],
      });
      await chrome.scripting.insertCSS({
        target: { tabId: activeYouTubeTabId },
        files: ["content.css"],
      });
      // Retry the message after injection.
      await chrome.tabs.sendMessage(activeYouTubeTabId, {
        action: "displaySubtitle",
        text,
        chunkIndex,
        chunkStartOffset,
        chunkDuration,
      });
    } catch (injectErr) {
      log("Re-injection also failed:", injectErr.message);
    }
  }
}

// ---------------------------------------------------------------------------
// Tab lifecycle monitoring
// ---------------------------------------------------------------------------

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === activeYouTubeTabId) {
    handleStopCapture("YouTube tab closed");
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (tabId === activeYouTubeTabId && changeInfo.url) {
    if (!changeInfo.url.includes("youtube.com")) {
      handleStopCapture("navigated away from YouTube");
    }
  }
});

// ---------------------------------------------------------------------------
// Message handler
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    switch (message.action) {
      case "startCapture":
        await handleStartCapture(message.apiUrl);
        break;

      case "stopCapture":
        await handleStopCapture("user");
        break;

      case "translationResult":
        await forwardSubtitle(
          message.text,
          message.chunkIndex,
          message.chunkStartOffset,
          message.chunkDuration
        );
        break;

      case "offscreenError":
        log("Offscreen error:", message.error);
        await handleStopCapture(message.error || "offscreen error");
        break;

      default:
        log("Unknown action:", message.action);
    }
  })();

  return true;
});

log("Background service worker initialised");
