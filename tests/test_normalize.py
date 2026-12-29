import pytest

from agentguard import normalize as n


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("Meera@ACME.example", "Meera@acme.example"),
        ("a@acme.example.", "a@acme.example"),
        ("a@bücher.example", "a@xn--bcher-kva.example"),
        ("a@аcme.example", "a@xn--cme-5cd.example"),  # Cyrillic а
        ("a@ａcme.example", "a@acme.example"),  # full-width a maps to the real domain
    ],
)
def test_email_canonical(raw, clean):
    assert n.canonical_email(raw) == clean


@pytest.mark.parametrize(
    "raw",
    [
        "a@acme.example,b@evil.example", "a@acme.example;b@evil.example", "Meera <b@evil.example>",
        "a@acme.example\nBcc: b@evil.example", "a@evil.example@acme.example", '"x@evil.example"@acme.example',
        "a@[10.0.0.1]", "a%evil.example@acme.example", "evil.example!a@acme.example", " a@acme.example",
        "a@acme\u200b.example", "a@", "@acme.example", "a", "", "a@localdomain", 5, None, ["a@b.example"],
    ],
)  # fmt: skip
def test_email_with_more_than_one_reading_is_refused(raw):
    with pytest.raises(n.Rejected):
        n.canonical_email(raw)


def test_domain_patterns_match_on_label_boundaries():
    assert n.domain_matches("acme.example", "acme.example")
    assert not n.domain_matches("mail.acme.example", "acme.example")
    assert n.domain_matches("mail.acme.example", "*.acme.example")
    assert n.domain_matches("acme.example", "*.acme.example")
    assert not n.domain_matches("evilacme.example", "*.acme.example")
    assert not n.domain_matches("acme.example.evil.example", "*.acme.example")


@pytest.mark.parametrize(
    ("raw", "host", "private"),
    [
        ("HTTPS://Docs.Python.org/3/", "docs.python.org", False),
        ("http://2130706433/", "127.0.0.1", True),
        ("http://0x7f.1/", "127.0.0.1", True),
        ("http://0177.0.0.1/", "127.0.0.1", True),
        ("http://①②⑦.0.0.1/", "127.0.0.1", True),
        ("http://[::ffff:169.254.169.254]/", "169.254.169.254", True),
        ("http://[::1]:80/", "::1", True),
        ("http://metadata.google.internal/", "metadata.google.internal", True),
    ],
)
def test_url_hosts(raw, host, private):
    url = n.canonical_url(raw)
    assert (url.host, url.is_private) == (host, private)


@pytest.mark.parametrize(
    "raw",
    [
        "https://docs.python.org@evil.example/", "https://evil.example\\@docs.python.org/",
        "https://docs.python.org%2eevil.example/", "//evil.example", "/relative", "https://",
        "https://a.example/\nHost: evil", "https://999.1.1.1.1.1/x y", "http://256.256.256.256/", "https://a.example:99999/",
    ],
)  # fmt: skip
def test_ambiguous_urls_are_refused(raw):
    with pytest.raises(n.Rejected):
        n.canonical_url(raw)


@pytest.mark.parametrize(
    "raw",
    [
        "/docs/../etc/passwd", "/docs/%2e%2e/etc", "/docs/%252e%252e/etc", "/docs\\..\\etc", "/docs/a\x00.md",
        "docs/a", "~/a", "", "/docs/．．/etc", "/docs／..／etc", "/docs/a\u202e", "/docs/..",
    ],
)  # fmt: skip
def test_path_tricks_are_refused(raw):
    with pytest.raises(n.Rejected):
        n.canonical_path(raw)


def test_path_prefixes():
    assert n.canonical_path("//docs//./a.md") == "/docs/a.md"
    assert n.path_within("/docs/a.md", "/docs")
    assert n.path_within("/docs", "/docs/")
    assert not n.path_within("/docs-old/a.md", "/docs")
    assert not n.path_within("/DOCS/a.md", "/docs")
    assert n.path_within("/DOCS/a.md", "/docs", fold_case=True)
    assert n.path_within("/docs/file..name", "/docs")


def test_skeleton_folds_disguises():
    assert n.skeleton("Іgnоrе  аll\u200b prevïous") == "ignore all previous"
    assert n.skeleton("ｉｇｎｏｒｅ") == "ignore"


def test_aligned_clean_maps_back_to_the_original():
    text = "x\u200b４\u200b１é!"
    clean, index = n.aligned_clean(text)
    assert clean == "x41e!"
    assert [text[i] for i in index] == ["x", "４", "１", "é", "!"]


def test_obfuscation_marks():
    assert n.obfuscation_marks("plain é ü 日本語 Привет мир") == set()
    assert n.obfuscation_marks("pay\u200bload") == {"invisible_characters"}
    assert "bidi_control" in n.obfuscation_marks("abc\u202egnp.exe")
    assert n.obfuscation_marks("pаypal") == {"mixed_script"}
    assert n.obfuscation_marks("nice ❤️ 👩‍💻") == set()  # emoji joiners are normal
