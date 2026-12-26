// What the page's address asks for when the page loads. No DOM.
//
// ?relation=123 names a relation, and &load=1 asks for it to be loaded.
//
// search: the query part of the address, as location.search.
// -> { relationId: number | null, load }
export type StartParams = {
    relationId: number | null
    load: boolean
}

export const readStartParams = (search: string): StartParams => {
    const params = new URLSearchParams(search)
    const digits = (params.get("relation") ?? "").match(/\d+/)?.[0]
    const relationId = digits === undefined ? null : Number.parseInt(digits, 10)

    return { relationId, load: relationId !== null && params.get("load") === "1" }
}
