import { getCurrentWindow } from '@tauri-apps/api/window';

/** Display-only mode: keep the same iframe/session and remote control owner. */
export function setupCloudFullscreen() {
  const button = document.getElementById('cloud-fullscreen') as HTMLButtonElement | null;
  const frame = document.getElementById('cloud-viewer') as HTMLIFrameElement | null;
  const page = document.getElementById('page-cloud');
  if (!button || !frame || !page) return;
  const label = button.querySelector('span')!;
  const appWindow = getCurrentWindow();
  let active = false, busy = false, enteredNative = false;

  function viewerOrigin() {
    try { const url = new URL(frame!.src); return url.protocol === 'http:' && url.hostname === '127.0.0.1' ? url.origin : null; }
    catch { return null; }
  }
  function notifyViewer() {
    const origin = viewerOrigin();
    if (origin) frame!.contentWindow?.postMessage({type:'jerry-desktop-fullscreen', active}, origin);
  }
  function render(value: boolean) {
    active = value;
    document.body.classList.toggle('cloud-desktop-fullscreen', active);
    button!.setAttribute('aria-pressed', String(active));
    button!.title = active ? '退出全屏（Esc）' : '全屏查看云电脑';
    label.textContent = active ? '退出全屏' : '全屏';
    notifyViewer();
    if (!active) button!.focus();
  }
  async function exit(restoreWindow = true) {
    if (!active || busy) return;
    busy = true; button!.disabled = true;
    try {
      if (restoreWindow && enteredNative) await appWindow.setFullscreen(false);
      enteredNative = false; render(false);
    } catch { button!.title = '退出全屏失败，请重试'; }
    finally { busy = false; button!.disabled = false; }
  }
  button.onclick = async () => {
    if (busy) return;
    if (active) { await exit(); return; }
    busy = true; button.disabled = true;
    try {
      const wasFullscreen = await appWindow.isFullscreen();
      if (!wasFullscreen) await appWindow.setFullscreen(true);
      enteredNative = !wasFullscreen; render(true);
    } catch { button.title = '进入全屏失败，请重试'; }
    finally { busy = false; button.disabled = false; }
  };
  document.addEventListener('keydown', event => {
    if (active && event.key === 'Escape') { event.preventDefault(); void exit(); }
  }, true);
  frame.addEventListener('load', notifyViewer);
  window.addEventListener('message', event => {
    if (active && event.source === frame.contentWindow && event.origin === viewerOrigin()
        && event.data?.type === 'jerry-desktop-exit-fullscreen') void exit();
  });
  // Restore the layout when macOS leaves fullscreen via its own controls.
  void appWindow.onResized(async () => {
    if (active && enteredNative && !busy && !await appWindow.isFullscreen()) await exit(false);
  });
  new MutationObserver(() => {
    if (active && !page.classList.contains('active')) void exit();
  }).observe(page, {attributes:true, attributeFilter:['class']});
}
