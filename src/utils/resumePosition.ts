/**
 * Remembers which slide was on screen across ONE page refresh.
 *
 * The carousel normally refreshes only at the end of a loop (back at slide 0).
 * With a very long sheet it has to refresh mid-loop instead; this lets the new
 * page continue from the same slide, so no slide is skipped or repeated.
 *
 * Kept in sessionStorage (survives a reload of the same tab, nothing else) and
 * removed as soon as it is read, so it is only ever used once.
 */

export const RESUME_STORAGE_KEY = "tavros:resumePosition";
/** A saved position older than this is ignored (e.g. the reload never happened). */
export const RESUME_MAX_AGE_MS = 10 * 60 * 1000;

export interface ResumePosition {
  index: number;
  /** Id of the slide at `index`, to check the sheet did not change in between. */
  slideId: string;
  galleryIndex: number;
  savedAt: number;
}

export function saveResumePosition(position: ResumePosition): void {
  try {
    sessionStorage.setItem(RESUME_STORAGE_KEY, JSON.stringify(position));
  } catch {
    // storage unavailable — the page simply starts from the first slide
  }
}

export function clearResumePosition(): void {
  try {
    sessionStorage.removeItem(RESUME_STORAGE_KEY);
  } catch {
    // ignore
  }
}

const isNonNegativeInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0;

/** Reads the saved position once (it is deleted) and returns it if still fresh. */
export function takeResumePosition(now = Date.now()): ResumePosition | null {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(RESUME_STORAGE_KEY);
    sessionStorage.removeItem(RESUME_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<ResumePosition>;
    if (
      !isNonNegativeInt(p.index) ||
      typeof p.slideId !== "string" ||
      !isNonNegativeInt(p.galleryIndex) ||
      typeof p.savedAt !== "number" ||
      !Number.isFinite(p.savedAt)
    ) {
      return null;
    }
    const age = now - p.savedAt;
    if (age < 0 || age > RESUME_MAX_AGE_MS) return null;
    return p as ResumePosition;
  } catch {
    return null;
  }
}

/**
 * Where to continue in the current list of slides. The saved index is used if
 * the same slide is still there; otherwise the slide is looked up by id; if it
 * is gone, the carousel starts from the first slide.
 */
export function resolveResumeIndex(
  position: ResumePosition,
  slideIds: string[],
): number {
  if (slideIds[position.index] === position.slideId) return position.index;
  const byId = slideIds.indexOf(position.slideId);
  return byId >= 0 ? byId : 0;
}
