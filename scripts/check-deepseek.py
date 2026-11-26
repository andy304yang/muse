"""Opt-in live check: synthetic text/tool exchange only, no computer actions.

Run with the server venv and CONTOP_DATA_DIR pointing to the configured app.
Uses a few API tokens. Never prints credentials, request objects or raw errors.
"""
import asyncio
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "contop-server"))

from google.adk.models.llm_request import LlmRequest
from google.genai import types
from core.execution_agent import _resolve_model


async def main():
    logging.disable(logging.CRITICAL)
    model = _resolve_model("deepseek/deepseek-flash")
    request = LlmRequest(
        contents=[types.Content(role="user", parts=[types.Part(text="Call report_status with status OK. This is a synthetic API test; do not perform any computer action.")])],
        config=types.GenerateContentConfig(
            max_output_tokens=128,
            tools=[types.Tool(function_declarations=[types.FunctionDeclaration(
                name="report_status", description="Return synthetic test status, no side effects",
                parameters=types.Schema(type="OBJECT", properties={"status": types.Schema(type="STRING")}, required=["status"]),
            )])],
        ),
    )
    response = None
    async for item in model.generate_content_async(request):
        if item.content:
            response = item.content
    assert response is not None
    call = next(p.function_call for p in response.parts if p.function_call)
    assert call.name == "report_status" and call.args.get("status") == "OK"
    request.contents.extend([
        response,
        types.Content(role="user", parts=[types.Part(function_response=types.FunctionResponse(name=call.name, id=call.id, response={"status": "OK"}))]),
        types.Content(role="user", parts=[types.Part(text="The test completed. Reply with exactly OK, without calling any tool.")]),
    ])
    replies = []
    async for item in model.generate_content_async(request):
        if item.content:
            replies.extend(p.text for p in item.content.parts if p.text)
    assert "OK" in "".join(replies)
    print("DeepSeek ADK adapter: tool call + synthetic tool result round-trip PASS")


if __name__ == "__main__":
    try:
        asyncio.run(asyncio.wait_for(main(), timeout=60))
    except Exception as exc:
        print(f"DeepSeek check failed ({type(exc).__name__}); details suppressed to protect credentials.")
        raise SystemExit(1) from None
