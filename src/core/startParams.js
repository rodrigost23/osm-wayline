// What the page's address asks for when the page loads. No DOM.
//
// ?relation=123 names a relation, &load=1 asks for it to be loaded, and
// &upload=1 (set before signing in to upload, see loginReturn.js) asks to go
// on to the summary once its route is there.
//
// search: the query part of the address, as location.search.
// -> { relationId: number | null, load, submit, hasUploadFlag }
export const readStartParams = (search) => {
    const params = new URLSearchParams(search)
    const digits = (params.get("relation") ?? "").match(/\d+/)
    const relationId = digits === null ? null : Number.parseInt(digits[0], 10)
    const load = relationId !== null && params.get("load") === "1"

    return {
        relationId,
        load,
        submit: load && params.get("upload") === "1",
        // the flag applies to one page load only, so it is taken out of the address
        hasUploadFlag: params.has("upload"),
    }
}
