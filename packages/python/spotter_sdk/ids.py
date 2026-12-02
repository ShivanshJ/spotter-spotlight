"""Ids, roles and paths. Mirrors ``src/graph/ids.ts``; match these with ``re.fullmatch``."""

import re

# ASCII classes on purpose: ``\w`` would let Unicode letters through, which TypeScript rejects.
IDENTIFIER = re.compile(r"[A-Za-z0-9_]+")
# `/`, or `/` and a first character that isn't a slash. No backslash, control characters, space, DEL or quotes.
PATH = re.compile(r'/([^/\\\x00-\x20"\x7f][^\\\x00-\x20"\x7f]*)?')
ROLE_PATTERN = "[a-z]+"
ROLE = re.compile(ROLE_PATTERN)


def snake_case(name: str) -> str:
    split = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", name)
    return re.sub(r"^_|_\Z", "", re.sub(r"[^A-Za-z0-9]+", "_", split)).lower()


def words(name: str) -> str:
    spaced = snake_case(name).replace("_", " ")
    return spaced[:1].upper() + spaced[1:]


def element_id(key: str) -> str:
    return snake_case(key) or "control"


def claim_id(candidate_id: str, taken: set[str]) -> str:
    """Adds the id to ``taken``, suffixing _2, _3, ... when it is already used."""
    candidate = candidate_id
    n = 2
    while candidate in taken:
        candidate = f"{candidate_id}_{n}"
        n += 1
    taken.add(candidate)
    return candidate
