// Minimum-cost assignment of every row to a distinct column (the Hungarian
// algorithm, shortest augmenting paths with potentials). Requires
// rows <= columns, and every row as long. Returns [rowIndices, colIndices],
// rows ascending.
export const linearSumAssignment = (cost: number[][]): [rows: number[], columns: number[]] => {
    const n = cost.length
    if (n === 0) return [[], []]
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const m = cost[0]!.length
    if (n > m) throw new Error("linearSumAssignment requires rows <= columns")

    // 1-indexed
    const u = new Array(n + 1).fill(0)
    const v = new Array(m + 1).fill(0)
    const match = new Array(m + 1).fill(0) // match[j] = row assigned to column j
    const way = new Array(m + 1).fill(0)

    for (let i = 1; i <= n; i++) {
        match[0] = i
        let j0 = 0
        const minv = new Array(m + 1).fill(Infinity)
        const used = new Array(m + 1).fill(false)
        do {
            used[j0] = true
            const i0 = match[j0]
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const row = cost[i0 - 1]!
            let delta = Infinity
            let j1 = 0
            for (let j = 1; j <= m; j++) {
                if (used[j]) continue
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                const cur = row[j - 1]! - u[i0] - v[j]
                if (cur < minv[j]) {
                    minv[j] = cur
                    way[j] = j0
                }
                if (minv[j] < delta) {
                    delta = minv[j]
                    j1 = j
                }
            }
            for (let j = 0; j <= m; j++) {
                if (used[j]) {
                    u[match[j]] += delta
                    v[j] -= delta
                } else minv[j] -= delta
            }
            j0 = j1
        } while (match[j0] !== 0)
        do {
            const j1 = way[j0]
            match[j0] = match[j1]
            j0 = j1
        } while (j0 !== 0)
    }

    const pairs: [row: number, column: number][] = []
    for (let j = 1; j <= m; j++) if (match[j]) pairs.push([match[j] - 1, j - 1])
    pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1])
    return [pairs.map((p) => p[0]), pairs.map((p) => p[1])]
}
