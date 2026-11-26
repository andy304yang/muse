#!/usr/bin/env python3
"""Developer compatibility entry point; the shipped helper lives with the backend."""
import runpy
from pathlib import Path
if __name__ == '__main__':
    runpy.run_path(str(Path(__file__).resolve().parents[1] / 'contop-server/core/workbuddy_cli.py'), run_name='__main__')
