# SubtitleFlow — Chrome Extension

Live English-to-Turkish subtitle translation for YouTube using your local API server.

## How It Works

1. The extension captures YouTube video audio via `chrome.tabCapture`.
2. Audio is recorded in 3-second chunks and sent to your local API server.
3. The server transcribes (Faster-Whisper) and translates (NLLB-200) the audio.
4. Translated Turkish subtitles are overlaid directly on the YouTube video player.

## Installation

### Step 1: Make sure your local API server is running
```powershell
cd YTLocalAutoTranslateSubs
pip install -r requirements.txt
python main.py
```
The server starts at **http://127.0.0.1:8000**.

### Step 2: Load the extension in Chrome

1. Open Chrome and go to `chrome://extensions/`.
2. Enable **Developer mode** (toggle in the top-right corner).
3. Click **Load unpacked**.
4. Select the [`subtitleflow-extension/`](.) folder (this folder).
5. The **SubtitleFlow** icon will appear in your extensions toolbar.

> **Recommended:** Pin the extension to your toolbar for quick access.

### Step 3: Configure the API URL

1. Click the **SubtitleFlow** icon in your toolbar.
2. The default API URL is already set to:
   ```
   http://127.0.0.1:8000/v1/audio/transcriptions
   ```
3. If your server runs on a different port, update the URL and click **💾 Save URL**.

## Usage

1. Open a **YouTube video**.
2. Click the **SubtitleFlow** extension icon.
3. Click **▶ Start Capturing**.
4. After a few seconds, Turkish subtitles will appear on the video.
5. Click **⏹ Stop Capturing** to end the session.

## Troubleshooting

| Problem | Solution |
|---------|----------|
| "Open a YouTube video first" | Navigate to a YouTube page before clicking Start. |
| No subtitles appear | Make sure the local API server is running (`python main.py`). Check the server console for errors. |
| "Could not capture tab audio" | The video must be actively playing sound. Refresh the YouTube page and try again. |
| Translation is slow | The first request warms up the models. Subsequent chunks are faster. On CPU, expect 2-5 seconds per chunk. |
| Extension icon is blank | Placeholder teal-colored icons are generated. Replace `icons/icon16.png`, `icon48.png`, `icon128.png` with your own designs. |
| Chrome blocks mixed content | The local server runs on HTTP while YouTube is HTTPS. This is expected and works because the extension uses `fetch` from its own context (not from the YouTube page). If you encounter CORS errors, check that the server's `CORSMiddleware` is configured correctly. |

## Permissions Explained

| Permission | Why |
|------------|-----|
| `tabCapture` | Captures YouTube tab audio for transcription. |
| `offscreen` | Required to create a hidden document that runs `MediaRecorder`. |
| `storage` | Saves your API URL preference. |
| `scripting` / `activeTab` | Injects the subtitle overlay into YouTube pages. |
| `*://*.youtube.com/*` | Content script matches YouTube URLs. |
| `http://127.0.0.1:8000/*` | Allows `fetch` requests to your local API. |

## Project Structure

```
subtitleflow-extension/
├── manifest.json       # Chrome MV3 manifest
├── popup.html          # Extension popup UI
├── popup.css           # Popup styling
├── popup.js            # Popup logic (save URL, start/stop)
├── background.js       # Service worker (orchestration)
├── offscreen.html      # Offscreen document host
├── offscreen.js        # Audio capture & API upload
├── content.js          # YouTube subtitle overlay injection
├── content.css         # Subtitle overlay styling
├── icons/              # Extension icons
└── README.md           # This file
```
