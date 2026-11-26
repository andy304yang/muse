"""Responses-backed Browser Use model for GPT gateways; no provider fallback."""
from browser_use.llm.openai.chat import ChatOpenAI
from browser_use.llm.openai.serializer import OpenAIMessageSerializer
from browser_use.llm.schema import SchemaOptimizer
from browser_use.llm.views import ChatInvokeCompletion, ChatInvokeUsage
from browser_use.llm.exceptions import ModelProviderError
from browser_redaction import redact_data


class ChatGPTResponses(ChatOpenAI):
    wire_api = "responses"
    async def ainvoke(self, messages, output_format=None, **kwargs):
        clean = [type(m).model_validate(redact_data(m.model_dump())) for m in messages]
        if self.wire_api == "chat_completions":
            return await super().ainvoke(clean, output_format=output_format, **kwargs)
        inputs = []
        for message in OpenAIMessageSerializer.serialize_messages(clean):
            role = message["role"]
            content = message.get("content") or ""
            if isinstance(content, list):
                converted = []
                for part in content:
                    if part["type"] == "text":
                        converted.append({"type": "output_text" if role == "assistant" else "input_text", "text": part["text"]})
                    elif part["type"] == "image_url":
                        converted.append({"type": "input_image", "image_url": part["image_url"]["url"], "detail": part["image_url"].get("detail", "auto")})
                    else:
                        raise ValueError("Unsupported browser message part")
                content = converted
            inputs.append({"role": role, "content": content})
        params = {"model": self.model, "input": inputs, "store": False,
                  "reasoning": {"effort": self.reasoning_effort}}
        if output_format:
            params["text"] = {"format": {"type": "json_schema", "name": "agent_output", "strict": True,
                "schema": SchemaOptimizer.create_optimized_json_schema(output_format, remove_defaults=True)}}
        try:
            # Some Codex-compatible gateways require streaming Responses requests.
            stream = await self.get_client().responses.create(**params, stream=True)
            response = None
            async for event in stream:
                if event.type == "response.completed":
                    response = event.response
                elif event.type in {"response.failed", "response.incomplete", "error"}:
                    raise ValueError("GPT response did not complete")
            if response is None or not response.output_text:
                raise ValueError("GPT returned no completed output")
            usage = response.usage
            return ChatInvokeCompletion(
                completion=output_format.model_validate_json(response.output_text) if output_format else response.output_text,
                usage=ChatInvokeUsage(prompt_tokens=usage.input_tokens, completion_tokens=usage.output_tokens,
                    prompt_cached_tokens=getattr(usage.input_tokens_details, "cached_tokens", None),
                    prompt_cache_creation_tokens=None, prompt_image_tokens=None, total_tokens=usage.total_tokens) if usage else None,
                stop_reason="stop")
        except Exception as error:
            # Do not include raw provider bodies, which can echo input or credentials.
            raise ModelProviderError(message="GPT Responses 调用未完成，请检查接口、模型权限或稍后重试。",
                                     status_code=getattr(error, "status_code", 502), model=self.model) from None
