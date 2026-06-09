"""
main.py — FastAPI server for the Local Audio Translation API.

Start with:
    python main.py

The server exposes a single endpoint:

    POST /v1/audio/transcriptions
        Accepts: multipart/form-data with a "file" field containing audio.
        Returns: {"text": "<Turkish translation>"}

The response format is intentionally kept simple and OpenAI-compatible so that
browser extensions and other clients can consume it with minimal adjustments.

Architecture
------------
1. Audio bytes arrive via UploadFile.
2. WhisperTranscriber converts audio → English text.
3. If English text is non-empty, NLLBTranslator produces Turkish text.
4. The Turkish text is returned as JSON.
"""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, File, UploadFile
from fastapi.middleware.cors import CORSMiddleware

import config
from whisper_module import WhisperTranscriber
from translate_module import NLLBTranslator

# ---------------------------------------------------------------------------
# Logging setup — MUST come before any logger usage
# ---------------------------------------------------------------------------
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)-8s  %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("main")

# ---------------------------------------------------------------------------
# Model singletons — loaded ONCE during lifespan startup
# ---------------------------------------------------------------------------
whisper: WhisperTranscriber | None = None
translator: NLLBTranslator | None = None


# ---------------------------------------------------------------------------
# Lifespan — controls startup / shutdown
# ---------------------------------------------------------------------------
@asynccontextmanager
async def lifespan(app: FastAPI):
    """Load models at startup, clean up at shutdown."""
    global whisper, translator

    logger.info("=" * 60)
    logger.info("  Initialising models – this may take a while on first run …")
    logger.info("=" * 60)

    whisper = WhisperTranscriber()
    translator = NLLBTranslator()

    logger.info("=" * 60)
    logger.info("  All models ready. Server starting …")
    logger.info("=" * 60)

    yield  # server runs here

    # ---- Shutdown ----
    logger.info("Shutting down …")


# ---------------------------------------------------------------------------
# FastAPI application
# ---------------------------------------------------------------------------
app = FastAPI(
    title="Local Audio Translation API",
    version="1.0.0",
    description="Transcribes English audio and translates to Turkish using local models.",
    lifespan=lifespan,
)

# Wide-open CORS so browser extensions can reach this local server.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# API endpoint
# ---------------------------------------------------------------------------
@app.post("/v1/audio/transcriptions")
async def transcribe_and_translate(file: UploadFile = File(...)):
    """
    Transcribe English audio and return a Turkish translation.

    The endpoint mimics a subset of the OpenAI audio transcriptions API
    response shape for drop-in compatibility with clients expecting that
    format.
    """
    # -- Step 1: read the incoming audio into memory --------------------
    logger.info(
        "[api] Received audio upload: filename=%s  content_type=%s",
        file.filename,
        file.content_type,
    )
    audio_bytes = await file.read()
    logger.info("[api] Read %d bytes of audio data", len(audio_bytes))

    # -- Step 2: transcribe with Whisper --------------------------------
    english_text: str = ""
    try:
        english_text = whisper.transcribe_audio(audio_bytes)
    except Exception:
        logger.exception("[api] Whisper transcription failed – returning empty text")
        return {"text": ""}

    logger.info("[api] English STT  →  %s", english_text)

    # Guard: if transcription produced nothing, skip translation entirely.
    if not english_text or not english_text.strip():
        logger.info("[api] Empty transcription – skipping translation")
        return {"text": ""}

    # -- Step 3: translate English → Turkish ----------------------------
    turkish_text: str = ""
    try:
        turkish_text = translator.translate_en_to_tr(english_text)
    except Exception:
        logger.exception("[api] NLLB translation failed – returning empty text")
        return {"text": ""}

    logger.info("[api] Turkish NMT   →  %s", turkish_text)

    # -- Step 4: return OpenAI-compatible JSON --------------------------
    return {"text": turkish_text}


# ---------------------------------------------------------------------------
# Entry-point
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    import uvicorn

    # IMPORTANT: Pass the app *object*, NOT the string "main:app".
    # Passing the string causes Uvicorn to re-import this module, which
    # would download all models a second time (~4.5 GB wasted).
    uvicorn.run(
        app,
        host=config.HOST,
        port=config.PORT,
        reload=False,
        log_level="info",
    )
