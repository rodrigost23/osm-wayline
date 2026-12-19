// Minimal TTL cache for async functions. Values are cached once they resolve;
// the key is built by the caller.
export class TtlCache {
    constructor({ maxsize, ttl }) {
        this.maxsize = maxsize
        this.ttl = ttl
        this.entries = new Map()
    }

    // in seconds
    now() {
        return performance.now() / 1000
    }

    async get(key, compute) {
        const now = this.now()
        const hit = this.entries.get(key)
        if (hit !== undefined && hit.expires > now) return hit.value

        const value = await compute()
        this.set(key, value)
        return value
    }

    // The value for the key, or undefined when there is none or it has expired.
    peek(key) {
        const hit = this.entries.get(key)
        return hit !== undefined && hit.expires > this.now() ? hit.value : undefined
    }

    set(key, value) {
        const now = this.now()
        for (const [k, entry] of this.entries) if (entry.expires <= now) this.entries.delete(k)
        while (this.entries.size >= this.maxsize) this.entries.delete(this.entries.keys().next().value)
        this.entries.set(key, { expires: now + this.ttl, value })
    }

    clear() {
        this.entries.clear()
    }
}
