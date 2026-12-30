type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
type FsDoc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> | void };

/** True when the browser can full-screen an ordinary element (not iPhone Safari, which only does it for <video>). */
export const canFullscreen = () => { const e = document.documentElement as FsEl; return !!(e.requestFullscreen || e.webkitRequestFullscreen); };
export const fsElement = () => document.fullscreenElement ?? (document as FsDoc).webkitFullscreenElement ?? null;
export async function enterFs(el: HTMLElement): Promise<boolean> {
  const e = el as FsEl;
  try {
    if (e.requestFullscreen) await e.requestFullscreen();
    else if (e.webkitRequestFullscreen) await e.webkitRequestFullscreen();
    else return false;
    return true;
  } catch { return false; }
}
export const exitFs = () => { const d = document as FsDoc; return (d.exitFullscreen?.() ?? d.webkitExitFullscreen?.()) ?? Promise.resolve(); };
