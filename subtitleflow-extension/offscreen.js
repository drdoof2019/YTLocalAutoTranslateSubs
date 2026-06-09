/**
 * offscreen.js — Audio capture & chunked upload engine.
 *
 * Runs inside an offscreen document (MV3). This is the ONLY extension context
 * that has DOM access, which is required for MediaRecorder.
 *
 * Flow:
 *   1. Receive { streamId, apiUrl, targetTabId } from background.
 *   2. Obtain a MediaStream via getUserMedia with chromeMediaSource constraints.
 *   3. Route audio through AudioContext → destination so the user can still hear.
 *   4. Start a MediaRecorder in 1.5-second timeslices for low-latency sync.
 *   5. On each chunk: POST to the local API, forward translation + timing metadata.
 *   6. On stopRecording: tear down recorder and stream.
 */

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let mediaRecorder = null;
let mediaStream = null;
let audioContext = null;
let apiUrl = "";
let targetTabId = null;
let chunkIndex = 0;
let recordingStartTime = 0;
const CHUNK_DURATION_S = 1.5; // seconds — smaller chunks = tighter sync

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function log(...args) {
  console.log("[SubtitleFlow:offscreen]", ...args);
}

/** Notify the background service worker of an error. */
async function notifyError(message) {
  try {
    await chrome.runtime.sendMessage({ action: "offscreenError", error: message });
  } catch {
    // Background may be gone.
  }
}

// ---------------------------------------------------------------------------
// Audio capture
// ---------------------------------------------------------------------------

/**
 * Obtain the tab audio stream, create an AudioContext loopback so the user
 * can still hear the video, then start MediaRecorder.
 */
async function startRecording(streamId, _apiUrl, _targetTabId) {
  apiUrl = _apiUrl;
  targetTabId = _targetTabId;

  log("Requesting MediaStream with streamId:", streamId);

  // Build the constraints for tab audio capture.
  const constraints = {
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  };

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    log("getUserMedia failed:", err);
    await notifyError("Microphone / tab audio access denied");
    return;
  }

  // Verify we actually got an audio track.
  const audioTracks = mediaStream.getAudioTracks();
  if (audioTracks.length === 0) {
    log("No audio track in stream");
    await notifyError("No audio track available");
    return;
  }
  log(`Got audio track: ${audioTracks[0].label}`);

  // ---------- CRITICAL: AudioContext loopback ----------
  // chrome.tabCapture mutes the tab by default when the stream is consumed.
  // We route the audio through an AudioContext → destination so the user
  // can still hear the video while we record it.
  try {
    // Use a minimal sample rate to save a tiny bit of CPU.
    audioContext = new AudioContext({ sampleRate: 16000 });
    const source = audioContext.createMediaStreamSource(mediaStream);
    source.connect(audioContext.destination);
    log("AudioContext loopback active — user can hear tab audio");
  } catch (err) {
    log("AudioContext creation failed (non-fatal):", err);
    // The extension still works — the user just won't hear audio.
  }

  // Pick the best supported MIME type.
  let mimeType = "";
  for (const candidate of [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
  ]) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      mimeType = candidate;
      break;
    }
  }

  if (!mimeType) {
    log("No supported audio MIME type found");
    await notifyError("Browser does not support required audio formats");
    return;
  }
  log(`Using MIME type: ${mimeType}`);

  // Create the MediaRecorder — 1500 ms timeslices for tighter sync.
  try {
    mediaRecorder = new MediaRecorder(mediaStream, {
      mimeType,
      audioBitsPerSecond: 64000,  // 64 kbps — good for speech
    });
  } catch (err) {
    log("MediaRecorder creation failed:", err);
    await notifyError("Failed to create audio recorder");
    return;
  }

  // ---- Event: data available (a new 1.5-second chunk) ----
  mediaRecorder.ondataavailable = async (event) => {
    if (!event.data || event.data.size === 0) return;

    // Capture timing BEFORE the async fetch so timestamps are accurate.
    const thisChunkIndex = chunkIndex;
    const chunkStartOffset = thisChunkIndex * CHUNK_DURATION_S;
    chunkIndex++;

    log(`Chunk #${thisChunkIndex}: ${event.data.size} bytes, offset=${chunkStartOffset.toFixed(1)}s`);

    // Build a FormData payload identical to what the API expects.
    const formData = new FormData();
    formData.append("file", event.data, "audio.webm");

    try {
      const response = await fetch(apiUrl, {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        log(`API returned ${response.status} ${response.statusText}`);
        return;
      }

      const json = await response.json();
      const translatedText = (json && json.text) ? json.text.trim() : "";

      log(`Chunk #${thisChunkIndex} → "${translatedText}"`);

      if (translatedText) {
        // Forward to background → content script WITH timing metadata.
        await chrome.runtime.sendMessage({
          action: "translationResult",
          text: translatedText,
          chunkIndex: thisChunkIndex,
          chunkStartOffset: chunkStartOffset,
          chunkDuration: CHUNK_DURATION_S,
        });
      }
    } catch (err) {
      // Network errors (server down, etc.) are expected and non-fatal.
      log("Fetch error:", err.message);
    }
  };

  // ---- Event: recorder stops ----
  mediaRecorder.onstop = () => {
    log("MediaRecorder stopped");
    cleanup();
  };

  // ---- Event: error ----
  mediaRecorder.onerror = (event) => {
    log("MediaRecorder error:", event.error);
    notifyError("Recording error: " + (event.error?.message || "unknown"));
  };

  // Reset chunk counter for new recording session.
  chunkIndex = 0;
  recordingStartTime = performance.now();

  // Start recording with 1.5-second timeslices.
  mediaRecorder.start(CHUNK_DURATION_S * 1000);
  log(`MediaRecorder started — chunk interval ${CHUNK_DURATION_S * 1000} ms`);
}

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

function cleanup() {
  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    mediaRecorder.stop();
  }
  if (audioContext && audioContext.state !== "closed") {
    audioContext.close().catch(() => {});
    audioContext = null;
  }
  if (mediaStream) {
    mediaStream.getTracks().forEach((track) => track.stop());
  }
  mediaRecorder = null;
  mediaStream = null;
}

async function stopRecording() {
  log("stopRecording requested");
  cleanup();
}

// ---------------------------------------------------------------------------
// Message handler
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    switch (message.action) {
      case "startRecording":
        await startRecording(message.streamId, message.apiUrl, message.targetTabId);
        break;

      case "stopRecording":
        await stopRecording();
        break;

      default:
        log("Unknown action:", message.action);
    }
  })();

  return true; // keep channel open for async
});

log("Offscreen document ready");
