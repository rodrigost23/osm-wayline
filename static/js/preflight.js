// Checks that the browser can run the page before anything else of it loads
// (app.js imports this first). When it cannot, the page is replaced with a
// message that says why, and loading stops here: a module that throws while it
// loads keeps the modules after it from loading.
import { missingCapabilities, PROBLEMS } from "./core/capabilities.js"

// Replaces the page with the messages for the given problems (keys of PROBLEMS).
export const showStartupProblems = (problems) => {
    const container = document.createElement("div")
    container.className = "container py-5"
    container.style.maxWidth = "40em"
    for (const problem of problems) {
        const alert = document.createElement("div")
        alert.className = "alert alert-danger"
        alert.setAttribute("role", "alert")
        alert.innerHTML = `<h4 class="alert-heading">${PROBLEMS[problem].title}</h4><p class="mb-0">${PROBLEMS[problem].body}</p>`
        container.appendChild(alert)
    }
    document.body.replaceChildren(container)
}

const missing = missingCapabilities(window)
if (missing.length > 0) {
    showStartupProblems(missing)
    throw new Error(`The page cannot run in this browser: missing ${missing.join(", ")}`)
}
