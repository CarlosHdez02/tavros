/**
 * Keeps the TV screen awake.
 *
 * While a YouTube video plays, the browser itself stops the TV from dimming or
 * starting its screensaver. On the schedule/gallery slides nothing does, so a
 * long static slide (the 5-minute schedule at the start of every loop) lets the
 * TV blank the screen — and the next video does not wake it up again.
 *
 * Two mechanisms:
 *  1. Screen Wake Lock API, held for the whole session where the browser has it.
 *  2. Where it is missing or refused (older TV browsers): a tiny, silent,
 *     invisible video that plays only while a non-video slide is showing, so it
 *     never competes with the YouTube player for the TV's video decoder.
 *
 * Everything here is best-effort and must never break the display.
 */

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener: (type: "release", listener: () => void) => void;
}

interface WakeLockLike {
  request: (type: "screen") => Promise<WakeLockSentinelLike>;
}

export interface KeepAwake {
  /** True while a slide without video is on screen. */
  setStaticSlide: (isStatic: boolean) => void;
  stop: () => void;
}

const FALLBACK_FRAME_MS = 1_000;

function getWakeLock(): WakeLockLike | null {
  try {
    const wl = (navigator as unknown as { wakeLock?: WakeLockLike }).wakeLock;
    return wl && typeof wl.request === "function" ? wl : null;
  } catch {
    return null;
  }
}

export function startKeepAwake(): KeepAwake {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return { setStaticSlide: () => {}, stop: () => {} };
  }

  let stopped = false;
  let staticSlide = false;
  let sentinel: WakeLockSentinelLike | null = null;
  let requesting = false;
  /** Wake Lock API missing or refused → rely on the silent video instead. */
  let needFallback = false;

  let video: HTMLVideoElement | null = null;
  let frameTimer: ReturnType<typeof setInterval> | null = null;

  const stopFallbackVideo = () => {
    if (frameTimer) {
      clearInterval(frameTimer);
      frameTimer = null;
    }
    if (video) {
      try {
        video.pause();
        const stream = video.srcObject as MediaStream | null;
        for (const track of stream?.getTracks?.() ?? []) track.stop();
        video.srcObject = null;
        video.remove();
      } catch {
        // ignore
      }
      video = null;
    }
  };

  const startFallbackVideo = () => {
    if (video) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 2;
      canvas.height = 2;
      if (typeof canvas.captureStream !== "function") return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      // The stream only produces frames when the canvas changes
      let flip = false;
      const paint = () => {
        flip = !flip;
        ctx.fillStyle = flip ? "#0f1419" : "#0f141a";
        ctx.fillRect(0, 0, 2, 2);
      };
      paint();

      const el = document.createElement("video");
      el.muted = true;
      el.playsInline = true;
      el.setAttribute("muted", "");
      el.setAttribute("playsinline", "");
      el.setAttribute("aria-hidden", "true");
      el.setAttribute("data-keep-awake", "");
      // Kept in the layout (not display:none) so the browser really plays it
      el.style.cssText =
        "position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1;";
      el.srcObject = canvas.captureStream(1);
      document.body.appendChild(el);
      video = el;
      frameTimer = setInterval(paint, FALLBACK_FRAME_MS);
      void Promise.resolve(el.play()).catch(() => {
        // autoplay refused — nothing more we can do from the page
      });
    } catch {
      stopFallbackVideo();
    }
  };

  const syncFallback = () => {
    if (!stopped && needFallback && staticSlide) startFallbackVideo();
    else stopFallbackVideo();
  };

  const acquire = async () => {
    if (stopped || requesting) return;
    if (sentinel && sentinel.released !== true) return;
    const wakeLock = getWakeLock();
    if (!wakeLock) {
      needFallback = true;
      syncFallback();
      return;
    }
    // The API only grants a lock to a visible page; retry on visibilitychange
    if (document.visibilityState !== "visible") return;
    requesting = true;
    try {
      const lock = await wakeLock.request("screen");
      if (stopped) {
        void lock.release().catch(() => {});
        return;
      }
      sentinel = lock;
      needFallback = false;
      // The browser drops the lock when the page is hidden; take it back
      lock.addEventListener("release", () => {
        if (sentinel === lock) sentinel = null;
        void acquire();
      });
    } catch {
      needFallback = true;
    } finally {
      requesting = false;
      syncFallback();
    }
  };

  const onVisibility = () => {
    if (document.visibilityState === "visible") void acquire();
  };
  document.addEventListener("visibilitychange", onVisibility);
  void acquire();

  return {
    setStaticSlide: (isStatic: boolean) => {
      staticSlide = isStatic;
      // A refused lock may be granted later (e.g. after the page becomes visible)
      if (isStatic && !sentinel) void acquire();
      syncFallback();
    },
    stop: () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisibility);
      stopFallbackVideo();
      const lock = sentinel;
      sentinel = null;
      if (lock) void lock.release().catch(() => {});
    },
  };
}
