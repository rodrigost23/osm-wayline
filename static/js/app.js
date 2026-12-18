// Page entry point.
import "./preflight.js" // first: it stops the page in a browser that cannot run it
import { config } from "../../config.js"
import { completeLogin, fetchUser, getAccessToken, isLoginReturn, loginAvailable, logout } from "./auth.js"
import { showMessage } from "./messageBox.js"
import { applySettings } from "./settings.js"
import { showTutorialOnLoad } from "./tutorial.js"
import { readStartParams } from "./core/startParams.js"
import { escapeHtml } from "./core/text.js"

// Whether the page comes back from signing in, asked before completeLogin
// takes the answer out of the address.
const loginReturn = isLoginReturn()

// Finish a login first: it restores the address (including ?relation=), which
// is read below, and by the map when it loads.
const loginError = await completeLogin()

// What the address asks for (see core/startParams.js): that is how a link
// opens a relation, and how the page comes back from signing in.
const start = readStartParams(window.location.search)

applySettings().catch((error) => console.error(error))

// links to the source code of this deployment
for (const item of document.querySelectorAll("[data-repository-link]")) {
    if (!config.repositoryUrl) continue
    item.querySelector("a").href = config.repositoryUrl.replace(/\/$/, "") + item.dataset.repositoryLink
    item.classList.remove("d-none")
}

const userBox = document.getElementById("user-box")

// Logged out: a "Sign In" button. Logged in: the profile picture, which opens a
// menu with the name, a link to the OpenStreetMap profile, and "Sign Out".
const renderUser = (user) => {
    userBox.innerHTML = ""
    userBox.classList.toggle("dropdown", Boolean(user))

    if (!user) {
        if (!loginAvailable()) return

        const button = document.createElement("button")
        button.className = "btn btn-sm btn-light text-nowrap"
        button.append("Sign In")
        const rest = document.createElement("span")
        rest.className = "d-none d-sm-inline"
        rest.innerText = " with OpenStreetMap"
        button.appendChild(rest)
        // imported here, not at the top: it needs the editor, which loads below
        button.onclick = async () => (await import("./loginReturn.js")).loginAndReturn()
        userBox.appendChild(button)
        return
    }

    const toggle = document.createElement("button")
    toggle.type = "button"
    toggle.className = "btn btn-sm btn-light dropdown-toggle user-toggle d-inline-flex align-items-center"
    toggle.dataset.bsToggle = "dropdown"
    toggle.setAttribute("aria-expanded", "false")
    toggle.title = user.display_name
    toggle.setAttribute("aria-label", `Account: ${user.display_name}`)

    // the picture, or a person symbol when there is none or it does not load
    const placeholder = () => {
        const icon = document.createElement("span")
        icon.className = "ph ph-person"
        return icon
    }
    if (user.img?.href) {
        const img = document.createElement("img")
        img.className = "rounded"
        img.src = user.img.href
        img.width = 28
        img.height = 28
        img.alt = ""
        img.onerror = () => img.replaceWith(placeholder())
        toggle.appendChild(img)
    } else toggle.appendChild(placeholder())
    userBox.appendChild(toggle)

    const menu = document.createElement("ul")
    menu.className = "dropdown-menu dropdown-menu-end"

    const item = (child) => {
        const li = document.createElement("li")
        li.appendChild(child)
        menu.appendChild(li)
    }

    const name = document.createElement("h6")
    name.className = "dropdown-header"
    name.innerText = user.display_name
    item(name)

    const profile = document.createElement("a")
    profile.className = "dropdown-item"
    profile.href = `https://www.openstreetmap.org/user/${encodeURIComponent(user.display_name)}`
    profile.target = "_blank"
    profile.rel = "noopener"
    profile.innerText = "OSM Profile"
    item(profile)

    const signOut = document.createElement("button")
    signOut.type = "button"
    signOut.className = "dropdown-item"
    signOut.innerText = "Sign Out"
    signOut.onclick = async () => {
        logout()
        renderUser(null)
        const { updateUploadButton } = await import("./submitView.js")
        updateUploadButton()
    }
    item(signOut)

    userBox.appendChild(menu)
}

// Signed in, until OpenStreetMap says who it is: the person symbol, so that
// "Sign In" does not show for a moment first.
const renderChecking = () => {
    userBox.innerHTML = ""
    userBox.classList.remove("dropdown")
    const placeholder = document.createElement("button")
    placeholder.type = "button"
    placeholder.className = "btn btn-sm btn-light user-toggle d-inline-flex align-items-center"
    placeholder.disabled = true
    placeholder.setAttribute("aria-label", "Checking your OpenStreetMap account")
    const icon = document.createElement("span")
    icon.className = "ph ph-person"
    placeholder.appendChild(icon)
    userBox.appendChild(placeholder)
}

// The navbar is drawn before the editor is loaded below, which takes a while
// on a first visit. Signed out, "Sign In" needs no request; signed in, the
// account is asked for now and shown when it comes.
if (getAccessToken()) renderChecking()
else renderUser(null)
const userRequest = fetchUser()
userRequest.then(renderUser)

// A visitor who has not been shown the tutorial gets it now, to read while
// the editor loads below.
showTutorialOnLoad({ start, loginReturn })

// The parts of the editor. Each listens to the session (session.js), so they
// are all loaded here: what is on the map, the two queues, and the panel over
// the map with its three views.
await import("./waysLayer.js")
await import("./busStopsLayer.js")
await import("./waysEndpoint.js")
await import("./antPathLayer.js")
await import("./waysRoute.js")
await import("./downloadTriggers.js")
await import("./edits.js")
const { wantSubmit } = await import("./views.js")
const { loadRelation, prefillRelationId } = await import("./loadView.js")
await import("./routeFinder.js")
await import("./tagEditor.js")
await import("./editView.js")
const { updateUploadButton } = await import("./submitView.js")
await import("./loginReturn.js") // so "Sign In" does not wait for it

// Now the editor is there, what the address asks for (read above).
if (start.relationId !== null) prefillRelationId(start.relationId)

if (start.hasUploadFlag) {
    const url = new URL(window.location.href)
    url.searchParams.delete("upload")
    window.history.replaceState(null, "", url)
}

if (start.load) {
    wantSubmit(start.submit)
    loadRelation(start.relationId, { restoreDraft: true })
}

if (loginError) showMessage("danger", "Sign-in failed", escapeHtml(loginError))

// fetchUser clears a token that OpenStreetMap no longer accepts
await userRequest
updateUploadButton()
