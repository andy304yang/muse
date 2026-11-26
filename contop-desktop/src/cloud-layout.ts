const STORAGE_KEY = 'dodo-cloud-chat-width';

export function setupCloudLayout() {
  const workspace = document.getElementById('cloud-workspace');
  const divider = document.getElementById('cloud-divider');
  if (!workspace || !divider) return;
  let ratio = .32;
  try {
    const saved = Number(localStorage.getItem(STORAGE_KEY));
    if (saved > 0 && saved < 1) ratio = saved;
  } catch { /* Layout remains usable when storage is unavailable. */ }

  function apply(save = false) {
    const width = workspace!.getBoundingClientRect().width;
    if (!width) return;
    const available = width - 8;
    const min = Math.min(280, available / 2);
    const max = Math.max(min, available - 340);
    const pixels = Math.min(max, Math.max(min, available * ratio));
    workspace!.style.setProperty('--cloud-chat-width', `${pixels}px`);
    divider!.setAttribute('aria-valuemin', String(Math.round(min / available * 100)));
    divider!.setAttribute('aria-valuemax', String(Math.round(max / available * 100)));
    divider!.setAttribute('aria-valuenow', String(Math.round(pixels / available * 100)));
    if (save) {
      ratio = pixels / available;
      try { localStorage.setItem(STORAGE_KEY, String(ratio)); } catch { /* Optional preference. */ }
    }
  }

  let pointer: number | null = null;
  function finish(event: PointerEvent) {
    if (event.pointerId !== pointer) return;
    pointer = null;
    workspace!.classList.remove('is-resizing');
    if (divider!.hasPointerCapture(event.pointerId)) divider!.releasePointerCapture(event.pointerId);
    apply(true);
  }
  divider.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    pointer = event.pointerId;
    divider.setPointerCapture(pointer);
    divider.focus();
    workspace.classList.add('is-resizing');
  });
  divider.addEventListener('pointermove', event => {
    if (event.pointerId !== pointer) return;
    const bounds = workspace.getBoundingClientRect();
    ratio = (event.clientX - bounds.left - 4) / (bounds.width - 8);
    apply();
  });
  divider.addEventListener('pointerup', finish);
  divider.addEventListener('pointercancel', finish);
  divider.addEventListener('lostpointercapture', finish);
  divider.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    ratio = event.key === 'Home' ? 0 : event.key === 'End' ? 1
      : ratio + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? .1 : .02);
    apply(true);
  });
  divider.addEventListener('dblclick', () => { ratio = .32; apply(true); });
  new ResizeObserver(() => apply()).observe(workspace);
  apply();
}
