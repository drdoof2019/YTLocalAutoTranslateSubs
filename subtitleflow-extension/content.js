/**
 * content.js — Synchronized subtitle overlay for YouTube.
 *
 * Injected into youtube.com pages. Maintains a timestamp-indexed subtitle
 * queue and uses requestAnimationFrame to display each subtitle at the
 * correct video.currentTime position.
 *
 * Sync strategy:
 *   - offscreen.js tags each chunk with chunkStartOffset (seconds since
 *     recording started) and chunkDuration (1.5 s).
 *   - When the first chunk arrives we record recordingStartVideoTime —
 *     the video.currentTime at the moment recording began.
 *   - For any chunk N: videoTime = recordingStartVideoTime + chunkStartOffset.
 *   - A rAF loop checks video.currentTime against the queue and shows
 *     the subtitle whose time window contains the current position.
 */

(function () {
  "use strict";

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------
  let subtitleOverlay = null;

  /** @type {number | null} — video.currentTime when recording started. */
  let recordingStartVideoTime = null;

  /**
   * Subtitle queue.  Each entry:
   *   { videoTime: number,  // absolute video pos (s) when this subtitle should appear
   *     endTime: number,    // video pos (s) when this subtitle should disappear
   *     text: string }
   */
  let subtitleQueue = [];

  let rafId = null;
  let currentlyDisplayedText = "";

  // -------------------------------------------------------------------------
  // DOM helpers
  // -------------------------------------------------------------------------

  function log(...args) {
    console.log("[SubtitleFlow:content]", ...args);
  }

  /** Get the YouTube <video> element. Returns null if not found. */
  function getVideoElement() {
    // YouTube's main player video.
    const v = document.querySelector("#movie_player video.html5-main-video");
    if (v) return v;
    // Fallback: any video on the page (shorts, embedded players).
    return document.querySelector("video");
  }

  /** Create and inject the subtitle overlay directly onto document.body. */
  function createOverlay() {
    if (subtitleOverlay && document.body.contains(subtitleOverlay)) return;
    removeOverlay();

    subtitleOverlay = document.createElement("div");
    subtitleOverlay.id = "subtitleflow-overlay";
    subtitleOverlay.setAttribute("aria-live", "polite");

    if (!document.body) {
      setTimeout(createOverlay, 200);
      return;
    }
    document.body.appendChild(subtitleOverlay);
    log("Subtitle overlay injected on document.body ✓");
  }

  /** Remove the overlay from the DOM. */
  function removeOverlay() {
    stopRafLoop();
    if (subtitleOverlay) {
      subtitleOverlay.remove();
      subtitleOverlay = null;
    }
  }

  // -------------------------------------------------------------------------
  // Subtitle queue & synchronized display
  // -------------------------------------------------------------------------

  /**
   * Set the sync anchor. Called from recordingStarted (sent by background
   * exactly when recording begins) OR from the first subtitle if recordingStarted
   * didn't arrive (fallback).
   */
  function setRecordingAnchor() {
    if (recordingStartVideoTime !== null) return; // already set
    const video = getVideoElement();
    if (video) {
      recordingStartVideoTime = video.currentTime;
      log(`Sync anchor set: recordingStartVideoTime = ${recordingStartVideoTime.toFixed(2)}s`);
    } else {
      log("Warning: no video element found for anchor; retrying…");
      setTimeout(setRecordingAnchor, 200);
    }
  }

  /** Reset all sync state. Called on stopCapture or navigation. */
  function resetSyncState() {
    stopRafLoop();
    subtitleQueue = [];
    recordingStartVideoTime = null;
    currentlyDisplayedText = "";
    hideOverlay();
  }

  /** Add a translated subtitle to the queue with timing metadata. */
  function enqueueSubtitle(text, chunkStartOffset, chunkDuration) {
    if (!text) return;

    // Fallback: if anchor was never set, set it now using the first chunk.
    if (recordingStartVideoTime === null) {
      const video = getVideoElement();
      if (video) {
        // chunkStartOffset has already elapsed — subtract it to get the anchor.
        recordingStartVideoTime = video.currentTime - chunkStartOffset;
        log(`Sync anchor set (fallback): recordingStartVideoTime = ${recordingStartVideoTime.toFixed(2)}s`);
      } else {
        recordingStartVideoTime = 0;
        log("Warning: no video element found; using fallback anchor 0");
      }
    }

    const videoTime = recordingStartVideoTime + chunkStartOffset;
    const endTime = videoTime + chunkDuration;

    log(`Queued: [${videoTime.toFixed(1)}–${endTime.toFixed(1)}s] "${text}"`);

    subtitleQueue.push({ videoTime, endTime, text });

    // Keep queue from growing unbounded.
    pruneQueue();

    // Sort by videoTime (should already be sorted, but be safe).
    subtitleQueue.sort((a, b) => a.videoTime - b.videoTime);

    // Start the animation loop if it's not already running.
    startRafLoop();
  }

  /** Remove entries that are too old to ever be displayed. */
  function pruneQueue() {
    const video = getVideoElement();
    if (!video) return;
    const now = video.currentTime;
    subtitleQueue = subtitleQueue.filter((e) => e.endTime > now - 30);
  }

  /**
   * requestAnimationFrame loop.
   * Runs every frame, checks the video position, and displays the
   * appropriate subtitle from the queue.
   */
  function startRafLoop() {
    if (rafId !== null) return; // already running

    function tick() {
      rafId = requestAnimationFrame(tick);

      const video = getVideoElement();
      if (!video) return;

      const now = video.currentTime;

      // Find the subtitle whose time window contains the current position.
      let best = null;
      for (const entry of subtitleQueue) {
        if (now >= entry.videoTime && now < entry.endTime) {
          best = entry;
          break; // First match wins (queue is time-sorted).
        }
      }

      if (best) {
        if (best.text !== currentlyDisplayedText) {
          currentlyDisplayedText = best.text;
          showOverlay(best.text);
        }
      } else {
        // No subtitle matches the current time — hide overlay.
        if (currentlyDisplayedText !== "") {
          currentlyDisplayedText = "";
          hideOverlay();
        }
      }

      // Periodically prune old entries.
      pruneQueue();
    }

    rafId = requestAnimationFrame(tick);
  }

  function stopRafLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    currentlyDisplayedText = "";
    hideOverlay();
    subtitleQueue = [];
    recordingStartVideoTime = null;
  }

  // -------------------------------------------------------------------------
  // Overlay visibility
  // -------------------------------------------------------------------------

  function showOverlay(text) {
    if (!subtitleOverlay || !document.body.contains(subtitleOverlay)) {
      createOverlay();
    }
    if (!subtitleOverlay) return;
    subtitleOverlay.textContent = text;
    subtitleOverlay.classList.add("visible");
  }

  function hideOverlay() {
    if (subtitleOverlay) {
      subtitleOverlay.classList.remove("visible");
    }
  }

  // -------------------------------------------------------------------------
  // Message listener
  // -------------------------------------------------------------------------
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    switch (message.action) {
      case "recordingStarted":
        setRecordingAnchor();
        sendResponse({ received: true });
        break;

      case "displaySubtitle":
        enqueueSubtitle(
          message.text,
          message.chunkStartOffset || 0,
          message.chunkDuration || 1.5
        );
        sendResponse({ received: true });
        break;

      case "stopCapture":
        resetSyncState();
        sendResponse({ received: true });
        break;
    }
    return true;
  });

  // -------------------------------------------------------------------------
  // Initialisation & YouTube SPA navigation handling
  // -------------------------------------------------------------------------

  /** Inject the overlay. Retries if body isn't ready. */
  function init() {
    createOverlay();
    if (!subtitleOverlay) {
      setTimeout(init, 500);
    }
  }

  /**
   * Watch for YouTube's SPA-style navigation. When the page URL changes
   * without a full reload, YouTube may destroy and recreate the DOM.
   * We re-inject the overlay and reset sync state.
   */
  function watchForNavigation() {
    let lastUrl = location.href;

    const observer = new MutationObserver(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        log("YouTube SPA navigation detected — re-injecting overlay");
        removeOverlay();
        setTimeout(init, 1500);
      }
    });

    observer.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  // Kick off.
  if (document.body) {
    init();
  } else {
    document.addEventListener("DOMContentLoaded", init);
  }
  watchForNavigation();
  log("Content script loaded");
})();
