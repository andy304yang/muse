"""Observe, act once and return the next frame on the local Mac."""
import asyncio
import subprocess
import time
import uuid

import pyautogui

from core.agent_tools import _capture_screen_sync, _gui_automation, execute_accessible, get_ui_context
from platform_adapters import get_adapter

SCREEN_TOOLS = frozenset({"mac_observe", "mac_input", "mac_app", "mac_control"})
_APP_ALIASES = {
    "飞书": ("飞书", "Lark", "Feishu"),
    "feishu": ("飞书", "Lark", "Feishu"),
    "lark": ("Lark", "飞书", "Feishu"),
    "计算器": ("Calculator",),
    "iphone 镜像": ("iPhone Mirroring",),
    "iphone镜像": ("iPhone Mirroring",),
}


class MacDesktop:
    def __init__(self):
        self._frame = None
        self._lock = asyncio.Lock()

    async def _observe(self):
        self._frame = None
        try:
            image, width, height, _, _ = await asyncio.to_thread(_capture_screen_sync)
            input_size = await asyncio.to_thread(pyautogui.size)
            context = await get_ui_context(max_depth=12)
        except Exception:
            return {"status": "error", "message": "无法取得 Mac 画面，请检查录屏权限。"}
        frame_id = uuid.uuid4().hex
        controls = context.get("interactive_elements", [])[:65]
        foreground = context.get("foreground_window", "")
        self._frame = (frame_id, time.monotonic(), width, height, tuple(input_size), foreground, controls)
        return {
            "status": "success", "observation_id": frame_id,
            "width": width, "height": height, "image_b64": image,
            "foreground_window": foreground, "controls": controls,
        }

    async def mac_observe(self) -> dict:
        """See the current local Mac display. Coordinates use pixels in this image."""
        async with self._lock:
            return await self._observe()

    async def _after_action(self):
        frame = await self._observe()
        if frame["status"] != "success":
            return {"status": "partial", "action_status": "success",
                    "message": "操作已执行，请重新观察确认结果；不要重复该操作。"}
        return {**frame, "action_status": "success"}

    async def mac_app(self, name: str) -> dict:
        """Open or switch to a named installed Mac app and return its next screen. Accepts local names such as 飞书. Do not pass paths or commands."""
        name = name.strip()
        if not name or len(name) > 100 or name.startswith("-") or any(c in name for c in "/\\\x00\r\n"):
            return {"status": "error", "message": "请输入应用名称。"}
        async with self._lock:
            self._frame = None
            for candidate in _APP_ALIASES.get(name.casefold(), (name,)):
                try:
                    opened = await asyncio.to_thread(
                        subprocess.run, ["/usr/bin/open", "-a", candidate],
                        capture_output=True, timeout=5,
                    )
                except (OSError, subprocess.TimeoutExpired):
                    return {"status": "error", "message": "应用启动结果未知，请先查看当前画面。"}
                if opened.returncode == 0:
                    names = {name.casefold(), candidate.casefold()}
                    deadline = time.monotonic() + 0.6
                    adapter = get_adapter()
                    while time.monotonic() < deadline:
                        foreground = await asyncio.to_thread(adapter.get_foreground_window_name)
                        if foreground.casefold() in names:
                            break
                        await asyncio.sleep(0.05)
                    return await self._after_action()
            return {"status": "error", "message": "系统未找到该应用，请核对名称。"}

    async def mac_control(self, action: str, observation_id: str,
                          element_name: str = "", automation_id: str = "",
                          control_type: str = "", value: str = "") -> dict:
        """Use an exact control name or ID from the latest Mac observation. Actions: click or set_value. Returns the next screen and controls."""
        async with self._lock:
            frame = self._frame
            if not frame or observation_id != frame[0] or time.monotonic() - frame[1] > 30:
                return {"status": "error", "message": "画面已过期，请先重新观察。"}
            if action not in {"click", "set_value"} or not (element_name or automation_id):
                return {"status": "error", "message": "请选择刚观察到的确切控件。"}
            matches = [
                control for control in frame[6]
                if (not element_name or control.get("name") == element_name)
                and (not automation_id or control.get("automation_id") == automation_id)
                and (not control_type or control.get("type") == control_type)
            ]
            if len(matches) != 1:
                return {"status": "error", "message": "控件未唯一匹配，请使用画面中可见的位置。"}
            self._frame = None
            if await asyncio.to_thread(get_adapter().get_foreground_window_name) != frame[5]:
                return {"status": "error", "message": "前台应用已变化，请重新观察。"}
            result = await execute_accessible(
                action, "Mac 控件", element_name=element_name or None,
                automation_id=automation_id or None, control_type=control_type or None,
                value=value if action == "set_value" else None,
            )
            if result.get("status") != "success":
                return result
            return await self._after_action()

    async def mac_input(self, action: str, observation_id: str, x: int, y: int,
                        text: str = "", direction: str = "down") -> dict:
        """Act at coordinates from the latest Mac screen, then return a NEW screen. Actions: click, double_click, right_click, fill (replace field), type (append), scroll. For typing use a visible field and a single line. Submission is separate: verify recipient/content first, then click the visible Send button only if the user requested sending."""
        async with self._lock:
            frame = self._frame
            if not frame or observation_id != frame[0] or time.monotonic() - frame[1] > 30:
                return {"status": "error", "message": "画面已过期，请先重新观察。"}
            _, _, width, height, input_size, foreground, _ = frame
            if not (0 <= x < width and 0 <= y < height):
                return {"status": "error", "message": "坐标超出观察画面。"}
            if tuple(await asyncio.to_thread(pyautogui.size)) != input_size:
                self._frame = None
                return {"status": "error", "message": "屏幕尺寸已变化，请先重新观察。"}
            if action not in {"click", "double_click", "right_click", "fill", "type", "scroll"}:
                return {"status": "error", "message": "不支持该操作。"}
            if action in {"fill", "type"} and (not text or len(text) > 1000 or any(not c.isprintable() for c in text)):
                return {"status": "error", "message": "请输入一行文本。"}
            if action == "scroll" and direction not in {"up", "down"}:
                return {"status": "error", "message": "滚动方向无效。"}
            self._frame = None
            if await asyncio.to_thread(get_adapter().get_foreground_window_name) != foreground:
                return {"status": "error", "message": "前台应用已变化，请重新观察。"}
            sx, sy = input_size[0] / width, input_size[1] / height
            coords = {"x": x, "y": y}
            if action == "fill":
                focused = await _gui_automation.run("click", "输入框", coords, sx, sy)
                if focused.get("status") != "success":
                    return focused
                selected = await _gui_automation.run("hotkey", "选中输入框内容", {"keys": ["command", "a"]})
                if selected.get("status") != "success":
                    return selected
                action, coords = "type", {}
            if action == "type":
                coords = {**coords, "text": text}
            if action == "scroll":
                await asyncio.to_thread(pyautogui.moveTo, int(x * sx), int(y * sy))
                await asyncio.to_thread(pyautogui.scroll, 5 if direction == "up" else -5)
                return await self._after_action()
            result = await _gui_automation.run(action, "Mac 界面", coords, sx, sy)
            if result.get("status") != "success":
                return result
            return await self._after_action()
