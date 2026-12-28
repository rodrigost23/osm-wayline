// Minimal TTL cache for async functions. Values are cached once they resolve;
// the key is built by the caller.
// Keys are compared as a Map compares them. Until the code that uses it is
// typed, a value is any by default.
// TODO(ts-migration): typed as any, not checked
export class TtlCache<V = any, K = string | number> {
    declare maxsize: number
    declare ttl: number // in seconds
    declare entries: Map<K, { expires: number; value: V }>

    constructor({ maxsize, ttl }: { maxsize: number; ttl: number }) {
        this.maxsize = maxsize
        this.ttl = ttl
        this.entries = new Map()
    }

    // in seconds
    now() {
        return performance.now() / 1000
    }

    async get(key: K, compute: () => V | Promise<V>): Promise<V> {
        const now = this.now()
        const hit = this.entries.get(key)
        if (hit !== undefined && hit.expires > now) return hit.value

        const value = await compute()
        this.set(key, value)
        return value
    }

    // The value for the key, or undefined when there is none or it has expired.
    peek(key: K): V | undefined {
        const hit = this.entries.get(key)
        return hit !== undefined && hit.expires > this.now() ? hit.value : undefined
    }

    set(key: K, value: V) {
        const now = this.now()
        for (const [k, entry] of this.entries) if (entry.expires <= now) this.entries.delete(k)
        // TODO(ts-migration): cast to K, not checked
        while (this.entries.size >= this.maxsize) this.entries.delete(this.entries.keys().next().value as K)
        this.entries.set(key, { expires: now + this.ttl, value })
    }

    clear() {
        this.entries.clear()
    }
}
