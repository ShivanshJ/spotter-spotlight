"""``role=<role>[name="<accessible name>"]`` selectors. Mirrors ``src/graph/selector.ts``."""

import re

from .ids import ROLE_PATTERN

_ROLE_SELECTOR = re.compile(rf'role=({ROLE_PATTERN})\[name="((?:[^"\\]|\\.)*)"\]', re.DOTALL)


def role_selector(role: str, name: str) -> str:
    escaped = name.replace("\\", "\\\\").replace('"', '\\"')
    return f'role={role}[name="{escaped}"]'


def parse_role_selector(selector: str) -> tuple[str, str] | None:
    match = _ROLE_SELECTOR.fullmatch(selector)
    if not match:
        return None
    return match.group(1), re.sub(r"\\(.)", r"\1", match.group(2), flags=re.DOTALL)
