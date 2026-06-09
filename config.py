"""
config.py — Central configuration for the Local Audio Translation API Server.

This module handles:
- Host / port binding for the FastAPI server
- Whisper model selection (Faster-Whisper)
- NLLB translation model selection (Hugging Face transformers)
- Automatic device detection (CUDA GPU vs CPU fallback) with appropriate compute types
"""

import torch

# ---------------------------------------------------------------------------
# Server binding
# ---------------------------------------------------------------------------
HOST: str = "127.0.0.1"
PORT: int = 8000

# ---------------------------------------------------------------------------
# Model identifiers
# ---------------------------------------------------------------------------
# Faster-Whisper model size – "tiny", "base", "small", "medium", "large-v2", "large-v3"
# "small" offers a good balance of speed and accuracy for English audio.
WHISPER_MODEL_NAME: str = "small"

# Meta NLLB-200 distilled 600M-parameter translation model.
# Supports 200 languages; we explicitly set src_lang / tgt_lang in the pipeline.
TRANSLATION_MODEL_NAME: str = "facebook/nllb-200-distilled-600M"

# ---------------------------------------------------------------------------
# Device & compute type detection
# ---------------------------------------------------------------------------
if torch.cuda.is_available():
    DEVICE: str = "cuda"
    COMPUTE_TYPE: str = "float16"          # half-precision on GPU
else:
    DEVICE: str = "cpu"
    COMPUTE_TYPE: str = "int8"             # 8-bit integer quantisation for CPU

# Log what was detected so the user can verify at a glance
print(f"[config] Torch version: {torch.__version__}")
print(f"[config] CUDA available: {torch.cuda.is_available()}")
if torch.cuda.is_available():
    print(f"[config] GPU: {torch.cuda.get_device_name(0)}")
print(f"[config] Selected device: {DEVICE}  |  compute type: {COMPUTE_TYPE}")
