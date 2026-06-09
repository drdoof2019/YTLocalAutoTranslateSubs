"""
translate_module.py — English → Turkish translation via Meta's NLLB-200 model.

Provides the `NLLBTranslator` class that loads the
"facebook/nllb-200-distilled-600M" model and tokenizer directly
(no brittle pipeline task registration) and exposes a
`translate_en_to_tr` method.

Usage:
    from translate_module import NLLBTranslator
    translator = NLLBTranslator()
    turkish_text = translator.translate_en_to_tr("Hello, world!")
"""

import logging

import torch
from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

import config

logger = logging.getLogger(__name__)

# Language codes required by the NLLB tokenizer.
_SRC_LANG = "eng_Latn"   # English
_TGT_LANG = "tur_Latn"   # Turkish

# Default max generation length – NLLB typically produces compact output, so
# 128 tokens is generous enough for most subtitle-length phrases.
_MAX_LENGTH = 128


class NLLBTranslator:
    """
    NLLB-200 translator using Hugging Face model + tokenizer directly.

    Avoiding the ``pipeline("translation", …)`` API because recent versions
    of ``transformers`` removed the ``"translation"`` task from the registry.
    Using ``AutoModelForSeq2SeqLM`` + ``AutoTokenizer`` is the canonical
    (and most stable) approach for NLLB.
    """

    def __init__(self) -> None:
        device_label = "cuda:0" if config.DEVICE == "cuda" else "cpu"
        logger.info(
            "[translate] Loading NLLB model '%s' on %s …",
            config.TRANSLATION_MODEL_NAME,
            device_label,
        )

        # ---- Tokenizer (with language hints baked in) ----
        self._tokenizer = AutoTokenizer.from_pretrained(
            config.TRANSLATION_MODEL_NAME,
            src_lang=_SRC_LANG,
            tgt_lang=_TGT_LANG,
        )

        # ---- Model ----
        self._model = AutoModelForSeq2SeqLM.from_pretrained(
            config.TRANSLATION_MODEL_NAME,
        )

        if config.DEVICE == "cuda":
            self._model = self._model.to("cuda")

        self._model.eval()
        logger.info("[translate] Translation model loaded successfully.")

        # Pre-compute the forced BOS token id so we don't look it up on
        # every call.
        self._forced_bos_id = self._tokenizer.convert_tokens_to_ids(_TGT_LANG)

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------

    def translate_en_to_tr(self, text: str) -> str:
        """
        Translate English text into Turkish.

        Parameters
        ----------
        text : str
            Clean English source text (already transcribed & trimmed).

        Returns
        -------
        str
            Fluent Turkish translation, trimmed of surrounding whitespace.
        """
        logger.info("[translate] Translating → '%s'", text)

        # Tokenize with automatic padding / truncation.
        inputs = self._tokenizer(text, return_tensors="pt")

        # Move tensors to the correct device.
        if config.DEVICE == "cuda":
            inputs = {k: v.to("cuda") for k, v in inputs.items()}

        # Generate translation with forced target-language BOS token.
        #
        # Generation parameters tuned for subtitle-length text:
        #   - num_beams=4  → beam search avoids greedy-decode repetition
        #   - no_repeat_ngram_size=3  → blocks tri-gram repeats ("yakalayıp yakalayıp…")
        #   - early_stopping=True  → stops once all beams hit EOS
        with torch.no_grad():
            generated = self._model.generate(
                **inputs,
                forced_bos_token_id=self._forced_bos_id,
                max_length=_MAX_LENGTH,
                num_beams=4,
                no_repeat_ngram_size=3,
                early_stopping=True,
            )

        translated: str = self._tokenizer.decode(
            generated[0], skip_special_tokens=True
        ).strip()

        logger.info("[translate] Result → '%s'", translated)
        return translated
