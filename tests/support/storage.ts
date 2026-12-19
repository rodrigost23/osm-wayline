// A Storage (localStorage, sessionStorage) backed by a Map, for page code
// run in Node. map is the Map itself, to read what was stored.
export const fakeStorage = (entries: Record<string, string> = {}) => {
    const map = new Map<string, string>(Object.entries(entries))
    return {
        map,
        get length() {
            return map.size
        },
        key: (i: number): string | null => [...map.keys()][i] ?? null,
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        getItem: (key: string): string | null => (map.has(key) ? map.get(key)! : null),
        setItem: (key: string, value: unknown): void => void map.set(key, String(value)),
        removeItem: (key: string): void => void map.delete(key),
    }
}
