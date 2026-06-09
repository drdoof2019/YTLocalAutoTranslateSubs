/**
 * popup.js — SubtitleFlow popup UI logic.
 *
 * Handles:
 *  - Loading/saving the API endpoint URL via chrome.storage.local
 *  - Start/Stop capture toggle that communicates with the background service worker
 *  - Status display updates
 */

// ---------------------------------------------------------------------------
// DOM references
// ---------------------------------------------------------------------------
const apiUrlInput   = /** @type {HTMLInputElement} */ (document.getElementById("apiUrl"));
const saveUrlBtn    = /** @type {HTMLButtonElement} */ (document.getElementById("saveUrlBtn"));
const toggleBtn     = /** @type {HTMLButtonElement} */ (document.getElementById("toggleCaptureBtn"));
const statusEl      = /** @type {HTMLDivElement} */ (document.getElementById("status"));

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let isCapturing = false;
const DEFAULT_API_URL = "http://127.0.0.1:8000/v1/audio/transcriptions";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Update the status bar appearance. */
function setStatus(type, text) {
  statusEl.className = `status ${type}`;
  statusEl.querySelector(".status-text").textContent = text;
}

/** Enable the main toggle button. */
function enableToggle() {
  toggleBtn.disabled = false;
}

/** Disable the main toggle button. */
function disableToggle() {
  toggleBtn.disabled = true;
}

/** Reflect the current capturing state on the toggle button. */
function updateToggleUI() {
  if (isCapturing) {
    toggleBtn.textContent = "⏹ Stop Capturing";
    toggleBtn.classList.add("capturing");
  } else {
    toggleBtn.textContent = "▶ Start Capturing";
    toggleBtn.classList.remove("capturing");
  }
}

// ---------------------------------------------------------------------------
// API URL persistence
// ---------------------------------------------------------------------------

/** Load saved URL from storage and populate the input. */
async function loadSavedUrl() {
  const result = await chrome.storage.local.get(["apiUrl"]);
  apiUrlInput.value = result.apiUrl || DEFAULT_API_URL;
}

/** Save the current URL value to storage. */
async function saveUrl() {
  const url = apiUrlInput.value.trim();
  if (!url) {
    setStatus("error", "Please enter a valid API URL");
    return;
  }
  await chrome.storage.local.set({ apiUrl: url });
  setStatus("idle", "URL saved ✓");
  setTimeout(() => setStatus("idle", "Ready — open a YouTube video"), 1500);
}

// ---------------------------------------------------------------------------
// Capture control
// ---------------------------------------------------------------------------

/** Start audio capture on the currently active YouTube tab. */
async function startCapture() {
  const url = apiUrlInput.value.trim();
  if (!url) {
    setStatus("error", "Enter an API URL first");
    return;
  }

  // Persist the current URL just in case the user forgot to save.
  await chrome.storage.local.set({ apiUrl: url });

  try {
    await chrome.runtime.sendMessage({ action: "startCapture", apiUrl: url });
  } catch (err) {
    console.error("[popup] startCapture failed:", err);
    setStatus("error", "Failed to start capture — is a YouTube tab active?");
    return;
  }

  isCapturing = true;
  updateToggleUI();
  setStatus("active", "Capturing & translating …");
}

/** Stop audio capture. */
async function stopCapture() {
  try {
    await chrome.runtime.sendMessage({ action: "stopCapture" });
  } catch (err) {
    console.error("[popup] stopCapture failed:", err);
  }

  isCapturing = false;
  updateToggleUI();
  setStatus("idle", "Capture stopped");
}

// ---------------------------------------------------------------------------
// Message listener — status updates from background
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((message) => {
  if (message.action === "captureStatus") {
    if (message.status === "active") {
      isCapturing = true;
      updateToggleUI();
      setStatus("active", "Capturing & translating …");
    } else if (message.status === "stopped") {
      isCapturing = false;
      updateToggleUI();
      setStatus("idle", message.reason || "Capture stopped");
    } else if (message.status === "error") {
      setStatus("error", message.message || "An error occurred");
    }
  }
});

// ---------------------------------------------------------------------------
// Event bindings
// ---------------------------------------------------------------------------
saveUrlBtn.addEventListener("click", saveUrl);

toggleBtn.addEventListener("click", async () => {
  if (isCapturing) {
    await stopCapture();
  } else {
    await startCapture();
  }
});

// ---------------------------------------------------------------------------
// Startup — check if we're on a YouTube tab
// ---------------------------------------------------------------------------
async function init() {
  await loadSavedUrl();

  // Check if the current active tab is a YouTube page.
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.url && tab.url.includes("youtube.com")) {
    enableToggle();
    setStatus("idle", "Ready — click Start to begin");
  } else {
    disableToggle();
    setStatus("idle", "Open a YouTube video first");
  }
}

init();
