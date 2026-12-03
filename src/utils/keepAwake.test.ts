import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startKeepAwake } from "./keepAwake";

type Listener = () => void;

function makeSentinel() {
  const listeners: Listener[] = [];
  const sentinel = {
    released: false,
    release: vi.fn(async () => {
      sentinel.released = true;
    }),
    addEventListener: (_type: "release", l: Listener) => {
      listeners.push(l);
    },
    /** Simulates the browser dropping the lock (page hidden, power saving…). */
    drop: () => {
      sentinel.released = true;
      for (const l of listeners) l();
    },
  };
  return sentinel;
}

const setWakeLock = (value: unknown) =>
  Object.defineProperty(navigator, "wakeLock", { value, configurable: true });

const setVisibility = (state: "visible" | "hidden") =>
  Object.defineProperty(document, "visibilityState", {
    value: state,
    configurable: true,
  });

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const fallbackVideo = () =>
  document.querySelector<HTMLVideoElement>("video[data-keep-awake]");

describe("startKeepAwake", () => {
  let play: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    setVisibility("visible");
    play = vi.fn(async () => {});
    HTMLMediaElement.prototype.play = play as unknown as () => Promise<void>;
    HTMLMediaElement.prototype.pause = vi.fn();
    // jsdom has neither a 2d context nor captureStream
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      fillRect: vi.fn(),
      fillStyle: "",
    })) as unknown as HTMLCanvasElement["getContext"];
    HTMLCanvasElement.prototype.captureStream = vi.fn(() => ({
      getTracks: () => [{ stop: vi.fn() }],
    })) as unknown as HTMLCanvasElement["captureStream"];
  });

  afterEach(() => {
    setWakeLock(undefined);
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("holds a screen wake lock and never starts the fallback video", async () => {
    const sentinel = makeSentinel();
    const request = vi.fn(async () => sentinel);
    setWakeLock({ request });

    const keep = startKeepAwake();
    await flush();
    keep.setStaticSlide(true);
    await flush();

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("screen");
    expect(fallbackVideo()).toBeNull();

    keep.stop();
    expect(sentinel.release).toHaveBeenCalled();
  });

  it("takes the lock back when the browser drops it", async () => {
    const first = makeSentinel();
    const second = makeSentinel();
    const request = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    setWakeLock({ request });

    const keep = startKeepAwake();
    await flush();
    first.drop();
    await flush();

    expect(request).toHaveBeenCalledTimes(2);
    keep.stop();
  });

  it("waits for the page to be visible, then takes the lock", async () => {
    const request = vi.fn(async () => makeSentinel());
    setWakeLock({ request });
    setVisibility("hidden");

    const keep = startKeepAwake();
    await flush();
    expect(request).not.toHaveBeenCalled();

    setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    keep.stop();
  });

  it("without the API, plays the silent video only on non-video slides", async () => {
    setWakeLock(undefined);

    const keep = startKeepAwake();
    await flush();
    expect(fallbackVideo()).toBeNull();

    keep.setStaticSlide(true);
    await flush();
    const video = fallbackVideo();
    expect(video).not.toBeNull();
    expect(video?.muted).toBe(true);
    expect(play).toHaveBeenCalledTimes(1);

    // A YouTube slide starts: the helper video must get out of the way
    keep.setStaticSlide(false);
    expect(fallbackVideo()).toBeNull();

    keep.setStaticSlide(true);
    expect(fallbackVideo()).not.toBeNull();
    keep.stop();
    expect(fallbackVideo()).toBeNull();
  });

  it("falls back to the silent video when the lock is refused", async () => {
    const request = vi.fn(async () => {
      throw new DOMException("denied", "NotAllowedError");
    });
    setWakeLock({ request });

    const keep = startKeepAwake();
    keep.setStaticSlide(true);
    await flush();

    expect(fallbackVideo()).not.toBeNull();
    keep.stop();
  });

  it("never throws when nothing is supported", async () => {
    setWakeLock(undefined);
    HTMLCanvasElement.prototype.captureStream =
      undefined as unknown as HTMLCanvasElement["captureStream"];
    play.mockRejectedValue(new Error("autoplay refused"));

    const keep = startKeepAwake();
    expect(() => keep.setStaticSlide(true)).not.toThrow();
    await flush();
    expect(fallbackVideo()).toBeNull();
    expect(() => keep.stop()).not.toThrow();
  });
});
