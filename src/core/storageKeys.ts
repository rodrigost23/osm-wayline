// What this site keeps in browser storage has a key that starts with
// KEY_PREFIX, except the chosen background of the map, which is kept under
// "baseLayer" (see map.ts). Before the site was renamed the keys started
// with "relatify.". Loading this module moves values kept under the old
// names to the new ones, so that a login, a draft and the settings survive
// the rename. Modules that read storage import KEY_PREFIX from here, which
// also makes sure the move has happened before they read. No DOM, so it also
// runs under Node.

export const KEY_PREFIX = "humpty."
const OLD_KEY_PREFIX = "relatify."

// The parts of a Storage that moving the keys uses.
export type KeyedStorage = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">

// Moves every value under an old key to the matching new key. A value already
// under the new key wins. storage: a Storage (localStorage, sessionStorage).
export const moveOldKeys = (storage: KeyedStorage): void => {
    const oldKeys: string[] = []
    for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)
        if (key?.startsWith(OLD_KEY_PREFIX)) oldKeys.push(key)
    }

    for (const oldKey of oldKeys) {
        const key = KEY_PREFIX + oldKey.slice(OLD_KEY_PREFIX.length)
        try {
            // the value is there, as the key was listed; String() is what setItem does with it anyway
            if (storage.getItem(key) === null) storage.setItem(key, String(storage.getItem(oldKey)))
            storage.removeItem(oldKey)
        } catch {
            // storage is full: the value stays under the old key for the next visit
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
