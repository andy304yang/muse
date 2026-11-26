"""Finish on a recorder pump boundary so Playwright can flush in-flight events."""
import os
import sys
from pathlib import Path
from openadapt_flow.interactive_recorder import InteractiveRecorder

url, output, *endpoint = sys.argv[1:]
if not endpoint:
    # The Mac installer provisions the browser before any capture starts.
    os.environ["OPENADAPT_FLOW_NO_AUTO_INSTALL"] = "1"
recorder = InteractiveRecorder(url, Path(output),
    cdp_endpoint=endpoint[0] if endpoint else None,
    browser_page_url=url if endpoint else None, stop_when=Path("finish").exists)
recorder.start()
Path("ready").touch()
recorder.run()
