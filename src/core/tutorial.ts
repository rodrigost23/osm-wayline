// The tutorial (see tutorial.ts): whether this visitor has been shown it,
// when it opens by itself as the page loads, and moving between its steps.
// No DOM, so it also runs under Node.
import type { StartParams } from "./startParams.ts"
import { KEY_PREFIX } from "./storageKeys.ts"

export const TUTORIAL_SEEN_KEY = `${KEY_PREFIX}tutorialSeen`

// Whether the tutorial was shown in this browser before. storage: a Storage
// (localStorage), or null where the browser gives none. Storage that is
// turned off counts as not shown.
export const readSeen = (storage: Pick<Storage, "getItem"> | null | undefined): boolean => {
    try {
        return storage?.getItem(TUTORIAL_SEEN_KEY) === "1"
    } catch {
        return false
    }
}

// Notes that the tutorial was shown. -> true when that was saved, false when
// the browser would not (storage full or turned off).
export const markSeen = (storage: Pick<Storage, "setItem"> | null | undefined): boolean => {
    if (!storage) return false
    try {
        storage.setItem(TUTORIAL_SEEN_KEY, "1")
        return true
    } catch {
        return false
    }
}

// Whether the tutorial opens by itself as the page loads: once, for a visitor
// who has not been shown it. It waits for another visit when the address asks
// to load a relation (a link to one, or the way back from signing in to
// upload), and when the page comes back from signing in, which may show a
// dialog of its own.
// seen: from readSeen. start: from readStartParams.
// loginReturn: from isLoginReturn in auth.ts.
export const opensOnLoad = ({ seen, start, loginReturn }: { seen: boolean; start: StartParams | null | undefined; loginReturn: boolean }): boolean =>
    !seen && !start?.load && !loginReturn

// A step's index kept within the count steps there are: 0..count-1.
export const clampStep = (index: number, count: number): number => {
    if (!Number.isFinite(index) || count < 1) return 0
    return Math.min(Math.max(Math.trunc(index), 0), count - 1)
}
