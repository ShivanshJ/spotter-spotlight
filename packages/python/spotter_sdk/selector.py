"""``role=<role>[name="<accessible name>"]`` selectors. Mirrors ``src/graph/selector.ts``."""

import re

from .ids import ROLE_PATTERN

# JavaScript's `.`: anything but a line terminator.
_ANY = "[^\n\r\u2028\u2029]"
_ROLE_SELECTOR = re.compile(rf'role=({ROLE_PATTERN})\[name="((?:[^"\\]|\\{_ANY})*)"\]')
_ESCAPED = re.compile(rf"\\({_ANY})")


def role_selector(role: str, name: str) -> str:
    escaped = name.replace("\\", "\\\\").replace('"', '\\"')
    return f'role={role}[name="{escaped}"]'


def parse_role_selector(selector: str) -> tuple[str, str] | None:
    match = _ROLE_SELECTOR.fullmatch(selector)
    if not match:
        return None
    return match.group(1), _ESCAPED.sub(r"\1", match.group(2))
