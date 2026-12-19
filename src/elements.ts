// An element of the page by its id and kind. A missing one, or one of another kind, is a bug in
// index.html, so it stops here.
export const byId = <T extends HTMLElement>(id: string, kind: new () => T): T => {
    const found = document.getElementById(id)
    if (!(found instanceof kind)) throw new Error(`no ${kind.name} with the id ${id}`)
    return found
}
