"""
whisper_module.py — Audio transcription via Faster-Whisper (CTranslate2 backend).

Provides the `WhisperTranscriber` class that loads a Faster-Whisper model
once and exposes a `transcribe_audio` method accepting raw audio bytes.

Usage:
    from whisper_module import WhisperTranscriber
    transcriber = WhisperTranscriber()
    english_text = transcriber.transcribe_audio(audio_bytes)
"""

import io
import logging
import tempfile
from pathlib import Path
from typing import Optional

from faster_whisper import WhisperModel

import config

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# WebM init-segment cache
# ---------------------------------------------------------------------------
# MediaRecorder with a timeslice only emits a complete WebM container
# (EBML header + codec-initialisation data) in the **first** chunk.
# Subsequent chunks are raw cluster data that av.open() cannot parse
# on their own.  We cache the init bytes from the first chunk and
# prepend them to every later chunk so the demuxer always has the
# codec metadata it needs.
# ---------------------------------------------------------------------------


class WhisperTranscriber:
    """
    Thin wrapper around the Faster-Whisper `WhisperModel`.

    The model is loaded at instantiation time so that subsequent calls to
    `transcribe_audio` are fast (no cold-start delay).
    """

    def __init__(self) -> None:
        logger.info(
            "[whisper] Loading Faster-Whisper model '%s' on %s (compute_type=%s) …",
            config.WHISPER_MODEL_NAME,
            config.DEVICE,
            config.COMPUTE_TYPE,
        )
        self._model = WhisperModel(
            config.WHISPER_MODEL_NAME,
            device=config.DEVICE,
            compute_type=config.COMPUTE_TYPE,
        )
        logger.info("[whisper] Model loaded successfully.")

        # Cache the WebM init segment (first ~1200 bytes of the stream).
        # This contains the EBML header, Segment, Info, and Tracks elements
        # that the Opus decoder needs to initialise.
        self._webm_init: Optional[bytes] = None

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------

    def transcribe_audio(self, audio_bytes: bytes) -> str:
        """
        Transcribe raw audio bytes to English text.

        Parameters
        ----------
        audio_bytes : bytes
            Audio data in WebM/Opus format (as produced by MediaRecorder).
            The first call should carry a complete WebM container; subsequent
            calls may be partial (header-stripped) chunks.

        Returns
        -------
        str
            The transcribed English text, trimmed of leading/trailing whitespace.
            Returns an empty string if transcription produced no segments.
        """
        logger.info("[whisper] Transcribing %d bytes of audio …", len(audio_bytes))

        # --- First attempt: decode as-is (works for chunk #1) ----------
        try:
            segments, info = self._decode_and_transcribe(audio_bytes)
        except Exception:
            # --- Second attempt: prepend cached init segment -----------
            if self._webm_init is not None and not self._is_webm_header(
                audio_bytes
            ):
                logger.info("[whisper] Prepending cached WebM init segment …")
                augmented = self._webm_init + audio_bytes
                segments, info = self._decode_and_transcribe(augmented)
            else:
                raise

        # Cache the init bytes on the FIRST successful decode so
        # subsequent chunks can be repaired.
        if self._webm_init is None:
            # The init segment is everything up to (and including) the
            # first byte of the first Cluster.  A generous 1500-byte
            # slice safely covers EBML + SegmentInfo + Tracks.
            self._webm_init = audio_bytes[:1500]
            logger.info("[whisper] Cached WebM init segment (%d bytes)", len(self._webm_init))

        # Collect all segment texts into a single string.
        parts: list[str] = []
        for segment in segments:
            text = segment.text.strip()
            if text:
                parts.append(text)

        transcript = " ".join(parts).strip()
        logger.info(
            "[whisper] Transcription complete → '%s'  (language=%.2f%%)",
            transcript,
            info.language_probability * 100,
        )
        return transcript

    # ------------------------------------------------------------------
    # Internal helpers
    # ------------------------------------------------------------------

    def _decode_and_transcribe(self, audio_bytes: bytes):
        """Thin wrapper that turns bytes into a file-like and calls the model."""
        audio_stream = io.BytesIO(audio_bytes)
        return self._model.transcribe(audio_stream)

    @staticmethod
    def _is_webm_header(data: bytes) -> bool:
        """Return True if *data* starts with the EBML magic number."""
        return data[:4] == b"\x1a\x45\xdf\xa3"
