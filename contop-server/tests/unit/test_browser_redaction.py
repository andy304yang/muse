from core.browser_redaction import redact_data


def test_authenticated_mail_url_hides_sid_but_keeps_route_and_search():
    raw = "https://wx.mail.qq.com/home/index?sid=private-session&lang=en#/list/1"
    assert (
        redact_data(raw)
        == "https://wx.mail.qq.com/home/index?sid=[redacted]&lang=en#/list/1"
    )
    assert (
        redact_data("https://example.com/search?q=asyncio+TaskGroup")
        == "https://example.com/search?q=asyncio+TaskGroup"
    )


def test_nested_model_context_and_results_do_not_disclose_credentials():
    raw = [
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "URL: https://mail.example/?SID=private"}
            ],
        },
        {"access_token": "private", "url": "/inbox?session_id=private&folder=1"},
    ]
    safe = redact_data(raw)
    assert "private" not in str(safe)
    assert raw[0]["content"][0]["text"].endswith("private")
    assert safe[1]["url"].endswith("&folder=1")


def test_html_links_and_fragments_remain_well_formed():
    assert (
        redact_data('<a href="/?q=mail&amp;sid=private#inbox">mail</a>')
        == '<a href="/?q=mail&amp;sid=[redacted]#inbox">mail</a>'
    )
