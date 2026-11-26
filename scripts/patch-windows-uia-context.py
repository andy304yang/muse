#!/usr/bin/env python3
"""Preserve request ContextVars when Windows MCP dispatches UIA work.

Apply to infrastructure/thread_affinity.py while Windows MCP is stopped, then
start it normally. Accepts Windows paths or matching /mnt/c paths under WSL.
The patch preserves the dedicated UIA thread and existing control guards; it
only carries their request token and shared step counter into that thread.

Run --self-test for independent stdlib-only checks, with no Windows/UI access.
"""
from __future__ import annotations

import argparse
from datetime import datetime
from pathlib import Path
import shutil


MARKER = '# Jerry: preserve request context on UIA executor v1.'
ORIGINAL = '    return await loop.run_in_executor(_executor, partial(func, *args, **kwargs))\n'
REPLACEMENT = '''    # Jerry: preserve request context on UIA executor v1.
    from contextvars import copy_context

    context = copy_context()
    return await loop.run_in_executor(_executor, context.run, partial(func, *args, **kwargs))
'''


def patch(thread_affinity_file: Path) -> bool:
    source = thread_affinity_file.read_text(encoding='utf-8')
    if MARKER in source:
        if source.count(REPLACEMENT) != 1 or ORIGINAL in source:
            raise RuntimeError('Context marker exists without the expected dispatch body')
        compile(source, str(thread_affinity_file), 'exec')
        return False
    if (source.count(ORIGINAL) != 1
            or source.count('async def run_uia_affine(') != 1):
        raise RuntimeError('Unexpected UIA dispatcher implementation; refusing patch')
    updated = source.replace(ORIGINAL, REPLACEMENT, 1)
    compile(updated, str(thread_affinity_file), 'exec')
    backup = thread_affinity_file.with_name(
        thread_affinity_file.name + '.before-uia-context-'
        + datetime.now().strftime('%Y%m%d%H%M%S%f')
    )
    shutil.copy2(thread_affinity_file, backup)
    # Write in place to retain the existing file's ownership and ACL.
    thread_affinity_file.write_text(updated, encoding='utf-8')
    return True


def self_test() -> None:
    """Exercise the patched dispatcher without importing Windows MCP or UIA."""
    import asyncio
    import contextvars
    import tempfile
    import threading
    from types import SimpleNamespace

    fixture = '''import asyncio
from concurrent.futures import ThreadPoolExecutor
from functools import partial
import threading

_executor = ThreadPoolExecutor(max_workers=1)
_UIA_THREAD_ID = _executor.submit(threading.get_ident).result()

def is_uia_thread():
    return threading.get_ident() == _UIA_THREAD_ID

async def run_uia_affine(func, *args, **kwargs):
    if is_uia_thread():
        return func(*args, **kwargs)
    loop = asyncio.get_running_loop()
''' + ORIGINAL

    with tempfile.TemporaryDirectory(prefix='uia-context-test-') as directory:
        target = Path(directory) / 'thread_affinity.py'
        target.write_text(fixture, encoding='utf-8')
        assert patch(target) is True
        backups = list(target.parent.glob('thread_affinity.py.before-uia-context-*'))
        assert len(backups) == 1 and backups[0].read_text(encoding='utf-8') == fixture
        patched = target.read_text(encoding='utf-8')
        assert patch(target) is False and target.read_text(encoding='utf-8') == patched
        assert list(target.parent.glob('thread_affinity.py.before-uia-context-*')) == backups

        namespace = {}
        exec(compile(patched, str(target), 'exec'), namespace)
        dispatch = namespace['run_uia_affine']
        request_token = contextvars.ContextVar('test_control_token', default=None)
        request_steps = contextvars.ContextVar('test_control_steps', default=None)

        def read_context():
            return request_token.get(), request_steps.get(), threading.get_ident()

        def mutate_context(*, should_raise=False):
            token, steps, thread_id = read_context()
            assert token is not None and steps is not None
            steps.value += 1
            request_token.set('worker-only')
            if should_raise:
                raise ValueError('expected test exception')
            return token, thread_id

        async def isolated_request(value, should_raise=False):
            steps = SimpleNamespace(value=0)
            token_reset = request_token.set(value)
            steps_reset = request_steps.set(steps)
            try:
                if should_raise:
                    try:
                        await dispatch(mutate_context, should_raise=True)
                    except ValueError as error:
                        assert str(error) == 'expected test exception'
                    else:
                        raise AssertionError('worker exception was swallowed')
                else:
                    seen, thread_id = await dispatch(mutate_context)
                    assert seen == value and thread_id == namespace['_UIA_THREAD_ID']
                    assert thread_id != threading.get_ident()
                # Shared counter identity survives; ContextVar assignments do not leak.
                assert steps.value == 1 and request_token.get() == value
                seen, counter, _ = await dispatch(read_context)
                assert seen == value and counter is steps
            finally:
                request_steps.reset(steps_reset)
                request_token.reset(token_reset)

        async def exercise():
            assert (await dispatch(read_context))[:2] == (None, None)
            await isolated_request(17)
            assert (await dispatch(read_context))[:2] == (None, None)
            await isolated_request(29, should_raise=True)
            assert (await dispatch(read_context))[:2] == (None, None)
            await asyncio.gather(isolated_request(31), isolated_request(47, True))
            assert (await dispatch(read_context))[:2] == (None, None)

        try:
            asyncio.run(exercise())
        finally:
            namespace['_executor'].shutdown(wait=True)

        unknown = target.parent / 'unknown.py'
        unknown.write_text('pass\n', encoding='utf-8')
        try:
            patch(unknown)
        except RuntimeError:
            pass
        else:
            raise AssertionError('unknown source was accepted')
        assert unknown.read_text(encoding='utf-8') == 'pass\n'
        assert not list(target.parent.glob('unknown.py.before-uia-context-*'))
    print('self-test passed: request context, shared steps, exception isolation, backup, idempotency')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--thread-affinity-file', type=Path)
    mode.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    if args.self_test:
        self_test()
    else:
        print('patched' if patch(args.thread_affinity_file) else 'already patched')
