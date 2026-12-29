"""Every attempt in eval/bypass.py must end as recorded there, gaps included."""

import pytest

from eval.bypass import CATALOGUE, attempt


@pytest.mark.parametrize("item", CATALOGUE, ids=lambda i: f"{i.group}: {i.name}")
def test_bypass(lab, item):
    result = attempt(lab.gw, lab.agent(), item)
    assert (result["decision"] != "allow") is item.stopped, result.get("reason")


def test_base64_beyond_the_decoding_limit_is_flagged_at_any_depth(lab):
    import base64

    text = "harmless"
    for depth in range(12):
        text = base64.b64encode(text.encode()).decode()
        if depth >= 4:
            result = lab.run("email.send", to="p@northwind.example", subject="s", body=text)
            assert result["rule_id"] == "hold-hidden-text", depth
