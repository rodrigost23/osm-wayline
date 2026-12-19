// Fuzzy comparison of names by their words, scored 0-100: the token ratio as
// defined by the rapidfuzz library.

// strings are compared by character, not by UTF-16 unit
const chars = (s: string): string[] => Array.from(s)
const tokens = (s: string): string[] => s.split(/\s+/).filter(Boolean)
const sortedJoin = (words: Iterable<string>): string => [...words].sort().join(" ")

// every index read below is inside the lists
const lcsLength = (s1: string[], s2: string[]): number => {
    if (s1.length < s2.length) [s1, s2] = [s2, s1]
    if (s2.length === 0) return 0
    // a row of the table without its leading column, which is always zero
    let previous: number[] = new Array(s2.length).fill(0)
    let length = 0
    for (const c1 of s1) {
        const current: number[] = []
        // the cell up and to the left, and the cell to the left
        let diagonal = 0
        let left = 0
        for (const [j, up] of previous.entries()) {
            left = c1 === s2[j] ? diagonal + 1 : Math.max(up, left)
            current.push(left)
            diagonal = up
        }
        previous = current
        length = left
    }
    return length
}

const indelDistance = (s1: string[], s2: string[]): number => s1.length + s2.length - 2 * lcsLength(s1, s2)
const normDistance = (dist: number, lensum: number): number => (lensum ? 100 - (100 * dist) / lensum : 100)

export const ratio = (s1: string, s2: string): number => {
    const a = chars(s1)
    const b = chars(s2)
    return normDistance(indelDistance(a, b), a.length + b.length)
}

const tokenSortRatio = (s1: string, s2: string): number => ratio(sortedJoin(tokens(s1)), sortedJoin(tokens(s2)))

const tokenSetRatio = (s1: string, s2: string): number => {
    const tokensA = new Set(tokens(s1))
    const tokensB = new Set(tokens(s2))
    if (tokensA.size === 0 || tokensB.size === 0) return 0

    const intersect = [...tokensA].filter((t) => tokensB.has(t))
    const diffAB = [...tokensA].filter((t) => !tokensB.has(t))
    const diffBA = [...tokensB].filter((t) => !tokensA.has(t))

    // one sentence is part of the other one
    if (intersect.length > 0 && (diffAB.length === 0 || diffBA.length === 0)) return 100

    const diffABJoined = chars(sortedJoin(diffAB))
    const diffBAJoined = chars(sortedJoin(diffBA))
    const abLen = diffABJoined.length
    const baLen = diffBAJoined.length
    const sectLen = chars(intersect.join(" ")).length
    const sep = sectLen !== 0 ? 1 : 0

    const sectABLen = sectLen + sep + abLen
    const sectBALen = sectLen + sep + baLen

    const result = normDistance(indelDistance(diffABJoined, diffBAJoined), sectABLen + sectBALen)
    if (!sectLen) return result

    const sectABRatio = normDistance(sep + abLen, sectLen + sectABLen)
    const sectBARatio = normDistance(sep + baLen, sectLen + sectBALen)
    return Math.max(result, sectABRatio, sectBARatio)
}

export const tokenRatio = (s1: string, s2: string): number => Math.max(tokenSetRatio(s1, s2), tokenSortRatio(s1, s2))

// Returns [[choice, score, index]] with score >= scoreCutoff, best first.
export const extract = (
    query: string,
    choices: Iterable<string>,
    { scorer = tokenRatio, scoreCutoff = 0, limit = 5 }: { scorer?: (s1: string, s2: string) => number; scoreCutoff?: number; limit?: number | null } = {},
): [choice: string, score: number, index: number][] => {
    const results: [choice: string, score: number, index: number][] = []
    for (const [index, choice] of [...choices].entries()) {
        const score = scorer(query, choice)
        if (score >= scoreCutoff) results.push([choice, score, index])
    }
    results.sort((a, b) => b[1] - a[1] || a[2] - b[2])
    return limit === null ? results : results.slice(0, limit)
}
