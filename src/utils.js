// Helpers that need the page. Text helpers that do not are in core/text.ts.

export const createElementFromHTML = (html) => {
    const body = document.createElement("div")
    body.innerHTML = html.trim()
    return body.firstChild
}
