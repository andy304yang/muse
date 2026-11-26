"""Resolve Contop state without creating directories or reading credentials."""

import os
from pathlib import Path


def data_dir() -> Path:
    """Use CONTOP_DATA_DIR when set, otherwise retain the installed app's path.

    Resolve on each call so isolated development/test environments do not inherit
    an import-time path. Relative overrides are relative to the working directory.
    """
    configured = os.environ.get("CONTOP_DATA_DIR")
    if configured:
        return Path(configured).expanduser().resolve()
    return Path.home() / ".contop"
