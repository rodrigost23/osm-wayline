// A Storage (localStorage, sessionStorage) backed by a Map, for page code
// run in Node. map is the Map itself, to read what was stored.
export const fakeStorage = (entries = {}) => {
    const map = new Map(Object.entries(entries))
    return {
        map,
        get length() {
            return map.size
        },
        key: (i) => [...map.keys()][i] ?? null,
        getItem: (key) => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => void map.set(key, String(value)),
        removeItem: (key) => void map.delete(key),
    }
}
