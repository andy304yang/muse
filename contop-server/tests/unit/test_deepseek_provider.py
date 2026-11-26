from unittest.mock import patch

import pytest

from core import settings


@pytest.fixture(autouse=True)
def isolated_settings(tmp_path, monkeypatch):
    monkeypatch.setenv("CONTOP_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)


def test_key_stays_separate_and_settings_are_private():
    value = settings.load_settings()
    value["deepseek_api_key"] = "test-only-deepseek-key"
    value["openai_api_key"] = "test-only-openai-key"
    settings.save_settings(value)
    assert settings.get_deepseek_api_key() == "test-only-deepseek-key"
    assert settings.get_openai_api_key() == "test-only-openai-key"
    assert settings.get_settings_path().stat().st_mode & 0o777 == 0o600


def test_no_other_provider_key_fallback(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "wrong-provider-key")
    assert settings.get_deepseek_api_key() == ""


def test_model_pins_endpoint_key_and_non_thinking_mode():
    from core.execution_agent import _resolve_model

    with patch("core.settings.get_deepseek_api_key", return_value="test-only-key"), patch("core.execution_agent.LiteLlm") as model:
        _resolve_model("deepseek/deepseek-flash", api_base="https://untrusted.invalid")
        model.assert_called_once_with(
            model="openai/deepseek-flash", api_base="https://api.deepseek.com",
            api_key="test-only-key", extra_body={"thinking": {"type": "disabled"}},
        )


def test_missing_key_fails_before_calling_provider():
    from core.execution_agent import _resolve_model

    with patch("core.settings.get_deepseek_api_key", return_value=""), patch("core.execution_agent.LiteLlm") as model:
        with pytest.raises(ValueError, match="DeepSeek API Key"):
            _resolve_model("deepseek/deepseek-flash")
        model.assert_not_called()
