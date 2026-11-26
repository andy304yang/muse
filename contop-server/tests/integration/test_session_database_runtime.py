"""Exercise the real ADK async SQLite path, not a mocked session service."""
import pytest
from google.adk.sessions import DatabaseSessionService


@pytest.mark.asyncio
async def test_session_database_create_and_reload(tmp_path):
    service = DatabaseSessionService(db_url=f"sqlite+aiosqlite:///{tmp_path / 'sessions.db'}")
    try:
        session = await service.create_session(
            app_name="jerry_runtime_test", user_id="test-user", state={"probe": "ok"}
        )
        loaded = await service.get_session(
            app_name="jerry_runtime_test", user_id="test-user", session_id=session.id
        )
        assert loaded is not None
        assert loaded.state["probe"] == "ok"
    finally:
        await service.db_engine.dispose()
