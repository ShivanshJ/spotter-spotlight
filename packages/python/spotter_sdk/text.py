"""Whitespace handling both SDKs agree on. Mirrors ``src/agent/text.ts``; never ``\\s`` or bare ``strip()``."""

import re

_SPACE = " \t\r\n"


def trim_text(text: str) -> str:
    return text.strip(_SPACE)


def inline(text: str) -> str:
    return trim_text(re.sub(r"[ \t\r\n]+", " ", text))


def cut_text(text: str, limit: int) -> str:
    """Counts code points, as the TypeScript does."""
    return text[:limit]
