"""``JSON.stringify`` for the values a graph holds, so both SDKs print numbers alike.

Python and JavaScript both pick the shortest digits that round-trip a double; they differ only in
how they lay those digits out, which ``js_number`` ports from ``Number.prototype.toString``.
"""

import json
import math
from decimal import Decimal
from typing import Any

_MAX_PLAIN_EXPONENT = 21
_MIN_PLAIN_EXPONENT = -6


def _laid_out(digits: str, point: int) -> str:
    """``digits`` × 10^(``point`` − len(digits)), written as JavaScript writes it."""
    count = len(digits)
    if count <= point <= _MAX_PLAIN_EXPONENT:
        return digits + "0" * (point - count)
    if 0 < point <= _MAX_PLAIN_EXPONENT:
        return f"{digits[:point]}.{digits[point:]}"
    if _MIN_PLAIN_EXPONENT < point <= 0:
        return "0." + "0" * -point + digits
    exponent = point - 1
    fraction = f".{digits[1:]}" if count > 1 else ""
    return f"{digits[0]}{fraction}e{'+' if exponent >= 0 else '-'}{abs(exponent)}"


def js_number(value: int | float) -> str:
    try:
        number = float(value)
    except OverflowError:
        return "null"
    if not math.isfinite(number):
        return "null"
    if number == 0:
        return "0"
    _, digit_tuple, exponent = Decimal(repr(abs(number))).normalize().as_tuple()
    digits = "".join(str(d) for d in digit_tuple)
    text = _laid_out(digits, len(digits) + int(exponent))
    return f"-{text}" if number < 0 else text


def _reject_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


def parse_js_json(text: str | bytes) -> Any:
    """``JSON.parse``: ``NaN`` and ``Infinity`` are errors, as in JavaScript. Raises ``ValueError``."""
    return json.loads(text, parse_constant=_reject_constant)


def js_stringify(value: Any) -> str:
    """Compact, like ``JSON.stringify(value)``."""
    if isinstance(value, bool) or value is None or isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, (int, float)):
        return js_number(value)
    if isinstance(value, dict):
        return "{" + ",".join(f"{js_stringify(str(k))}:{js_stringify(v)}" for k, v in value.items()) + "}"
    return "[" + ",".join(js_stringify(v) for v in value) + "]"
