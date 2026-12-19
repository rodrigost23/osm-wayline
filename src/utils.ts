// Helpers that need the page. Text helpers that do not are in core/text.ts.

export const createElementFromHTML = <T extends Element = HTMLElement>(html: string): T => {
    const body = document.createElement("div")
    body.innerHTML = html.trim()
    // TODO(ts-migration): cast to T, not checked
    return body.firstChild as T
}
