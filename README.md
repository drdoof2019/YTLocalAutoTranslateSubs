# YTLocalAutoTranslateSubs

Local API server that transcribes English audio and translates it to Turkish — fully self-contained, no external LLM managers required.

## Quick Start

```powershell
# 1. Install dependencies
pip install -r requirements.txt

# 2. Run the server
python main.py
```

The server starts at **http://127.0.0.1:8000**. First run will download the models (~2 GB total).

## API Endpoint

```
POST http://127.0.0.1:8000/v1/audio/transcriptions
Content-Type: multipart/form-data
Field: file = <audio file>

Response: {"text": "Türkçe çeviri"}
```

## SubtitleFlow Chrome Extension

A custom Chrome extension is included in [`subtitleflow-extension/`](subtitleflow-extension/). It captures YouTube video audio, sends it to this API, and displays translated Turkish subtitles as an overlay on the video.

### Install the Extension

1. Open Chrome and go to `chrome://extensions/`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the [`subtitleflow-extension/`](subtitleflow-extension/) folder.
4. Start the API server (`python main.py`), open a YouTube video, click the extension icon, and hit **Start Capturing**.

See the [extension README](subtitleflow-extension/README.md) for full details.

## Project Structure

| File | Purpose |
|------|---------|
| `main.py` | FastAPI server with `/v1/audio/transcriptions` endpoint |
| `config.py` | Host, port, model names, auto device detection |
| `whisper_module.py` | Faster-Whisper transcription (English STT) |
| `translate_module.py` | NLLB-200 translation (English → Turkish) |
| `requirements.txt` | Python dependencies |
| `subtitleflow-extension/` | Chrome extension for YouTube subtitle overlay |