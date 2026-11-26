"""Keep complete Responses tool calls intact across the ADK/LiteLLM bridge."""
from google.adk.models.lite_llm import LiteLlm


class GPTResponsesModel(LiteLlm):
    async def generate_content_async(self, llm_request, stream=False):
        # The current LiteLLM streaming bridge can discard Responses tool calls.
        # ADK can consume complete events even when its runner requests SSE.
        async for response in super().generate_content_async(llm_request, stream=False):
            yield response
