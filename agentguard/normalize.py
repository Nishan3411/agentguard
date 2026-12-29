"""Normalisation of security-relevant values.

Rule used throughout: if a value has one obvious meaning, reduce it to that
meaning before comparing it with an allow-list. If two components could read it
differently, reject it. The tool runs the original value, so guessing would only
move the bypass one step down.
"""

from __future__ import annotations

import base64
import binascii
import html
import ipaddress
import posixpath
import re
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from urllib.parse import unquote, urlsplit

import idna


class Rejected(ValueError):
    """A value that cannot be given one unambiguous meaning."""


# --- text -----------------------------------------------------------------

# Characters that render like ASCII letters. Not the full Unicode confusables
# table: Cyrillic, Greek, Armenian and Latin letters seen in real spoofing.
_CONFUSABLES = str.maketrans(
    {
        **dict(zip("авекмнорстухіјѕԁԛԝһӏґ", "abekmhopctyxijsdqwhlr", strict=True)),
        **dict(zip("АВЕКМНОРСТУХІЈЅԌԚԜҺӀ", "ABEKMHOPCTYXIJSGQWHI", strict=True)),
        **dict(zip("αβεικνορτυχγηω", "abeiKvoptuxynw".lower(), strict=True)),
        **dict(zip("ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ", "ABEZHIKMNOPTYX", strict=True)),
        **dict(zip("օոսհցɡıƖǀ∣", "onuhggill|", strict=True)),
        "ł": "l", "ø": "o", "đ": "d", "ħ": "h", "ß": "b",
        "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "−": "-",
        "⁄": "/", "∕": "/", "․": ".", "。": ".", "’": "'", "‘": "'", "“": '"', "”": '"',
    }
)  # fmt: skip

_INVISIBLE = {0x115F, 0x1160, 0x3164, 0xFFA0, 0x2800, 0x034F}


def _is_invisible(char: str) -> bool:
    code = ord(char)
    return (
        unicodedata.category(char) == "Cf"
        or code in _INVISIBLE
        or 0xFE00 <= code <= 0xFE0F
        or 0xE0100 <= code <= 0xE01EF
    )


def aligned_clean(text: str) -> tuple[str, list[int] | None]:
    """Fold a string to its visual skeleton and keep a map back to the original.

    Returns (clean, index_map); index_map[i] is the original offset of clean[i],
    or None when the text is ASCII and offsets are unchanged. Detectors run on
    the clean text, redaction uses the map to cut the original.
    """
    if text.isascii():
        return text, None
    out: list[str] = []
    index: list[int] = []
    for i, char in enumerate(text):
        if char.isascii():
            out.append(char)
            index.append(i)
            continue
        if _is_invisible(char):
            continue
        if char.isdigit() and unicodedata.decimal(char, None) is not None:
            folded = str(unicodedata.decimal(char))
        else:
            folded = unicodedata.normalize("NFKC", char).translate(_CONFUSABLES)
            decomposed = unicodedata.normalize("NFKD", folded)
            if decomposed and decomposed[0].isascii():
                folded = "".join(c for c in decomposed if not unicodedata.combining(c))
            elif unicodedata.combining(char):
                continue
        for piece in folded:
            out.append(piece)
            index.append(i)
    return "".join(out), index


def skeleton(text: str) -> str:
    """Lower-cased, whitespace-collapsed visual skeleton, for phrase matching."""
    return re.sub(r"\s+", " ", aligned_clean(text)[0]).strip().casefold()


def obfuscation_marks(text: str) -> set[str]:
    """Which hiding techniques a string appears to use."""
    if text.isascii():
        return set()
    marks: set[str] = set()
    if any(_is_invisible(c) and ord(c) not in (0xFE0F, 0x200D) for c in text):
        marks.add("invisible_characters")
    if any(0x202A <= ord(c) <= 0x202E or 0x2066 <= ord(c) <= 0x2069 for c in text):
        marks.add("bidi_control")
    # A word mixing ASCII letters with look-alikes from another script.
    for word in re.findall(r"\w{3,}", text):
        if word.isascii():
            continue
        has_ascii = any(c.isascii() and c.isalpha() for c in word)
        has_lookalike = any(
            not c.isascii()
            and ord(c) in _CONFUSABLES
            and unicodedata.name(c, "").split(" ")[0] in {"CYRILLIC", "GREEK", "ARMENIAN"}
            for c in word
        )
        if has_ascii and has_lookalike:
            marks.add("mixed_script")
            break
    return marks


@dataclass(frozen=True)
class Decoded:
    """Text recovered from original[start:end].

    For escapes mixed into normal text (percent, HTML, \\u) the whole string is
    decoded and `index` maps each decoded character to its original [start, end).
    """

    start: int
    end: int
    via: str
    text: str
    index: list[tuple[int, int]] | None = None

    def locate(self, start: int, end: int) -> tuple[int, int]:
        """Original offsets of decoded[start:end]."""
        if self.index is None:
            return self.start, self.end
        return self.index[start][0], self.index[end - 1][1]


_BASE64 = re.compile(r"(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{16,}(?:\r?\n[A-Za-z0-9+/_-]{16,})*={0,2}")
_HEX = re.compile(
    r"(?:\\x[0-9A-Fa-f]{2}){6,}"
    r"|(?:0x[0-9A-Fa-f]{2}[ ,]{0,2}){6,}"
    r"|(?<![0-9A-Fa-f])(?:[0-9A-Fa-f]{2}){8,}(?![0-9A-Za-z])"
    r"|(?<![0-9A-Za-z])(?:[0-9A-Fa-f]{2}[ :,-]){7,}[0-9A-Fa-f]{2}(?![0-9A-Za-z])"
)
_PERCENT = re.compile(r"(?:%[0-9A-Fa-f]{2})+")
_ENTITY = re.compile(r"&(?:#\d{1,7}|#[xX][0-9A-Fa-f]{1,6}|[a-zA-Z]{2,10});")
_UNICODE_ESCAPE = re.compile(r"\\u[0-9A-Fa-f]{4}")


def _printable(raw: bytes) -> str | None:
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        return None
    if len(text) < 6:
        return None
    good = sum(1 for c in text if c.isprintable() or c in "\r\n\t")
    return text if good / len(text) >= 0.95 else None


def _unescape(text: str, pattern: re.Pattern[str], via: str, decode: Callable[[str], str]) -> Decoded | None:
    out: list[str] = []
    index: list[tuple[int, int]] = []
    cursor = 0
    changed = False
    for match in pattern.finditer(text):
        plain = decode(match.group())
        if plain == match.group():
            continue
        changed = True
        for i in range(cursor, match.start()):
            out.append(text[i])
            index.append((i, i + 1))
        for char in plain:
            out.append(char)
            index.append(match.span())
        cursor = match.end()
    if not changed:
        return None
    for i in range(cursor, len(text)):
        out.append(text[i])
        index.append((i, i + 1))
    return Decoded(0, len(text), via, "".join(out), index)


def _decode_escape(escape: str) -> str:
    code = int(escape[2:], 16)
    return escape if 0xD800 <= code <= 0xDFFF else chr(code)


def decode_segments(text: str) -> list[Decoded]:
    """One layer of decoding: base64, hex, percent, HTML entities, \\u escapes."""
    found: list[Decoded] = []
    for match in _BASE64.finditer(text):
        blob = re.sub(r"\s", "", match.group()).rstrip("=").replace("-", "+").replace("_", "/")
        if len(blob) % 4 == 1:
            continue
        try:
            raw = base64.b64decode(blob + "=" * (-len(blob) % 4), validate=True)
        except (binascii.Error, ValueError):
            continue
        plain = _printable(raw)
        if plain:
            found.append(Decoded(match.start(), match.end(), "base64", plain))
    for match in _HEX.finditer(text):
        plain = _printable(bytes.fromhex(re.sub(r"\\x|0x|[ :,-]", "", match.group())))
        if plain:
            found.append(Decoded(match.start(), match.end(), "hex", plain))
    for mark, pattern, via, decode in (
        ("%", _PERCENT, "percent", unquote),
        ("&", _ENTITY, "html_entity", html.unescape),
        ("\\u", _UNICODE_ESCAPE, "unicode_escape", _decode_escape),
    ):
        if mark in text:
            decoded = _unescape(text, pattern, via, decode)
            if decoded:
                found.append(decoded)
    return found


# --- domains and emails ------------------------------------------------------


def _no_control(value: str, what: str) -> None:
    for char in value:
        if unicodedata.category(char) in {"Cc", "Cf", "Zl", "Zp", "Cs"}:
            raise Rejected(f"{what} contains a control or invisible character (U+{ord(char):04X})")


def canonical_domain(value: str) -> str:
    """Lower-case ASCII (punycode) form. A Cyrillic look-alike becomes xn--..., so
    it can never equal the ASCII domain it imitates."""
    _no_control(value, "domain")
    host = value.strip().rstrip(".")
    if not host:
        raise Rejected("empty domain")
    try:
        ascii_host = idna.encode(host, uts46=True).decode("ascii").lower()
    except idna.IDNAError as exc:
        raise Rejected(f"invalid domain: {value[:80]!r}") from exc
    if len(ascii_host) > 253 or ("." not in ascii_host and ascii_host != "localhost"):
        raise Rejected(f"not a full domain name: {value[:80]!r}")
    return ascii_host


_LOCAL_PART = re.compile(r"[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}")


def canonical_email(value: str) -> str:
    """Exactly one bare address. Display names, lists, comments, quoted local
    parts and source routes are rejected: mail libraries disagree about them."""
    if not isinstance(value, str):
        raise Rejected("email address must be a string")
    _no_control(value, "email address")
    if value != value.strip():
        raise Rejected("email address has surrounding whitespace")
    if any(c in value for c in ',;<>()[]"\\: \t'):
        raise Rejected("expected one bare address (no display name, list or comment)")
    if value.count("@") != 1:
        raise Rejected("email address must contain exactly one '@'")
    local, domain = value.split("@")
    if not _LOCAL_PART.fullmatch(local) or ".." in local or local[0] == "." or local[-1] == ".":
        raise Rejected("email local part has unsupported characters")
    if "%" in local or "!" in local:
        raise Rejected("email local part uses a relay form (% or !)")
    return f"{local}@{canonical_domain(domain)}"


def domain_matches(domain: str, pattern: str) -> bool:
    """`example.com` matches only itself; `*.example.com` matches subdomains and
    the apex; `*` matches everything. Comparison is on label boundaries."""
    if pattern == "*":
        return True
    if pattern.startswith("*."):
        base = canonical_domain(pattern[2:])
        return domain == base or domain.endswith("." + base)
    return domain == canonical_domain(pattern)


# --- URLs ---------------------------------------------------------------------


@dataclass(frozen=True)
class CanonicalUrl:
    url: str
    scheme: str
    host: str
    port: int | None
    path: str
    is_ip: bool
    is_private: bool


def _legacy_ipv4(host: str) -> ipaddress.IPv4Address | None:
    """inet_aton forms that HTTP clients accept: 2130706433, 0x7f.1, 0177.0.0.1."""
    parts = host.split(".")
    if not 1 <= len(parts) <= 4 or not all(re.fullmatch(r"0[xX][0-9a-fA-F]*|[0-9]+", p) for p in parts):
        return None
    numbers = []
    for part in parts:
        try:
            if part[:2].lower() == "0x":
                numbers.append(int(part[2:] or "0", 16))
            else:
                numbers.append(int(part, 8 if len(part) > 1 and part[0] == "0" else 10))
        except ValueError:
            raise Rejected(f"malformed numeric host: {host[:60]!r}") from None
    *head, last = numbers
    if any(n > 255 for n in head) or last >= 256 ** (4 - len(head)):
        raise Rejected(f"malformed numeric host: {host[:60]!r}")
    value = last
    for i, n in enumerate(head):
        value += n << (8 * (3 - i))
    return ipaddress.IPv4Address(value)


def canonical_url(value: str) -> CanonicalUrl:
    if not isinstance(value, str):
        raise Rejected("URL must be a string")
    _no_control(value, "URL")
    if value != value.strip() or " " in value:
        raise Rejected("URL contains whitespace")
    if "\\" in value:
        raise Rejected("URL contains a backslash (browsers and servers read it differently)")
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError as exc:
        raise Rejected("malformed URL") from exc
    scheme = parts.scheme.lower()
    if not scheme or not parts.netloc:
        raise Rejected("URL must be absolute")
    if "@" in parts.netloc:
        raise Rejected("URL contains credentials before the host")
    if "%" in parts.netloc:
        raise Rejected("URL host is percent-encoded")
    raw_host = parts.hostname or ""
    address: ipaddress.IPv4Address | ipaddress.IPv6Address | None = None
    if ":" in raw_host:
        try:
            address = ipaddress.IPv6Address(raw_host)
        except ValueError as exc:
            raise Rejected("malformed IPv6 host") from exc
        address = address.ipv4_mapped or address
    else:
        folded = unicodedata.normalize("NFKC", raw_host).rstrip(".")
        address = _legacy_ipv4(folded)
    if address is not None:
        host = str(address)
        private = not address.is_global
    else:
        host = canonical_domain(raw_host)
        private = host == "localhost" or host.endswith((".localhost", ".local", ".internal"))
    path = parts.path or "/"
    netloc = f"[{host}]" if ":" in host else host
    if port is not None:
        netloc += f":{port}"
    query = f"?{parts.query}" if parts.query else ""
    return CanonicalUrl(
        f"{scheme}://{netloc}{path}{query}", scheme, host, port, path, address is not None, private
    )


# --- paths ---------------------------------------------------------------------


def canonical_path(value: str) -> str:
    """Absolute POSIX path with one meaning. `..` is rejected rather than
    resolved: with a symlink in the way, lexical and real resolution differ."""
    if not isinstance(value, str):
        raise Rejected("path must be a string")
    _no_control(value, "path")
    if "\\" in value:
        raise Rejected("path contains a backslash")
    if re.search(r"%[0-9A-Fa-f]{2}", value):
        raise Rejected("path is percent-encoded")
    folded = unicodedata.normalize("NFKC", value)
    if folded != unicodedata.normalize("NFC", value) and any(c in folded for c in "./"):
        raise Rejected("path uses compatibility characters that fold to '.' or '/'")
    path = unicodedata.normalize("NFC", value)
    if not path.startswith("/"):
        raise Rejected("path must be absolute")
    segments = path.split("/")
    if ".." in segments:
        raise Rejected(f"path contains '..' (would resolve to {posixpath.normpath(path)[:120]})")
    clean = posixpath.normpath(path)
    return "/" + clean.lstrip("/")


def path_within(path: str, prefix: str, *, fold_case: bool = False) -> bool:
    base = canonical_path(prefix).rstrip("/")
    if fold_case:  # deny-lists: macOS and Windows volumes ignore case
        path, base = path.casefold(), base.casefold()
    return base == "" or path == base or path.startswith(base + "/")
