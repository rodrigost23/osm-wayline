// What this site keeps in browser storage has a key that starts with
// KEY_PREFIX, except the chosen background of the map, which is kept under
// "baseLayer" (see map.ts). Before the site was renamed the keys started
// with "humpty.", and before that with "relatify.". Loading this module moves
// values kept under the old names to the new ones, so that a login, a draft
// and the settings survive a rename. Modules that read storage import
// KEY_PREFIX from here, which also makes sure the move has happened before
// they read. No DOM, so it also runs under Node.

export const KEY_PREFIX = "wayline."
// newest first: of two old values for the same key, the newer one is kept
const OLD_KEY_PREFIXES = ["humpty.", "relatify."]

// The parts of a Storage that moving the keys uses.
export type KeyedStorage = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">

// Moves every value under an old key to the matching new key. A value already
// under the new key wins. storage: a Storage (localStorage, sessionStorage).
export const moveOldKeys = (storage: KeyedStorage): void => {
    // listed before any is moved, as moving changes what key(i) gives
    const keys: string[] = []
    for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)
        if (key !== null) keys.push(key)
    }

    for (const prefix of OLD_KEY_PREFIXES) {
        for (const oldKey of keys.filter((key) => key.startsWith(prefix))) {
            const key = KEY_PREFIX + oldKey.slice(prefix.length)
            try {
                // the value is there, as the key was listed; String() is what setItem does with it anyway
                if (storage.getItem(key) === null) storage.setItem(key, String(storage.getItem(oldKey)))
                storage.removeItem(oldKey)
            } catch {
                // storage is full: the value stays under the old key for the next visit
            }
        }
    }
}

for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
        if (globalThis[name]) moveOldKeys(globalThis[name])
    } catch {
        // storage is turned off in this browser
    }
}
