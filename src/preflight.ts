// Checks that the browser can run the page before anything else of it loads
// (main.ts imports this first). When it cannot, the page is replaced with a
// message that says why, and loading stops here: a module that throws while it
// loads keeps the modules after it from loading.
import { missingCapabilities, PROBLEMS } from "./core/capabilities.ts"
import type { Capability } from "./core/capabilities.ts"

// Replaces the page with the messages for the given problems (keys of PROBLEMS).
export const showStartupProblems = (problems: readonly Capability[]): void => {
    const container = document.createElement("div")
    container.className = "container py-5"
    container.style.maxWidth = "40em"
    for (const problem of problems) {
        // the same card as the warnings of a route, the state being an error
        const card = document.createElement("div")
        card.className = "warning warning-HIGH"
        card.setAttribute("role", "alert")
        card.innerHTML = `<div class="warning-body"><div class="warning-message"><div class="fw-semibold">${PROBLEMS[problem].title}</div>${PROBLEMS[problem].body}</div></div>`
        container.appendChild(card)
    }
    document.body.replaceChildren(container)
}

const missing = missingCapabilities(window)
if (missing.length > 0) {
    showStartupProblems(missing)
    throw new Error(`The page cannot run in this browser: missing ${missing.join(", ")}`)
}
