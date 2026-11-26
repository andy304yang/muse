#!/usr/bin/env python3
"""Patch Windows MCP text input to avoid unreliable RDP clipboard paste.

Apply with the Windows MCP service stopped. Keep its auth/control guards and
per-character cancellation checkpoints intact. Product input is capped at 500
characters so this path stays inside its 60-second transport deadline.
"""
import argparse
from datetime import datetime
from pathlib import Path
import py_compile
import shutil

MARKER = '# Jerry: Unicode text input independent of RDP clipboard.'


def patch(service_file: Path):
    source = service_file.read_text(encoding='utf-8')
    if MARKER in source:
        return False
    start = source.index('        # Per-key SendKeys for short text')
    end = source.index('        if press_enter:', start)
    original = source[start:end]
    if 'self._paste_text(text)' not in original or 'owner.checkpoint_current()' not in original:
        raise RuntimeError('Unexpected Windows MCP input implementation; refusing patch')
    replacement = '''        # Jerry: Unicode text input independent of RDP clipboard.
        # Escape braces so arbitrary text cannot become a SendKeys shortcut.
        for ch in text:
            owner.checkpoint_current()
            uia.SendKeys(_escape_text_for_sendkeys(ch), interval=0.04,
                         waitTime=0.01, charMode=True)
            owner.record_step_current()
'''
    updated = source[:start] + replacement + source[end:]
    compile(updated, str(service_file), 'exec')
    backup = service_file.with_name(service_file.name + '.before-unicode-' + datetime.now().strftime('%Y%m%d%H%M%S'))
    shutil.copy2(service_file, backup)
    service_file.write_text(updated, encoding='utf-8')
    py_compile.compile(str(service_file), doraise=True)
    return True


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--service-file', type=Path, required=True)
    args = parser.parse_args()
    print('patched' if patch(args.service_file) else 'already patched')
