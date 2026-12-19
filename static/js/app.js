// Page entry point.
import "./preflight.js" // first: it stops the page in a browser that cannot run it
import { config } from "../../config.js"
import { completeLogin, fetchUser, getAccessToken, isLoginReturn, loginAvailable, logout } from "./auth.js"
import { showMessage } from "./messageBox.js"
import "./tooltips.js"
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

const userBox = document.getElementById("user-box")

// The account chip, at the top right: the picture and name of whoever is
// signed in, or the app's own, as signing in is only needed to upload. Its
// menu holds the sign-in (or the profile and sign-out), the help, the
// settings and the source code of this deployment.
const element = (tag, className, text) => {
    const created = document.createElement(tag)
    created.className = className
    if (text !== undefined) created.innerText = text
    return created
}

// a row of the menu: a link, a button, or one that opens a dialog
const menuItem = (menu, { text, icon, href, onClick, modal }) => {
    const li = document.createElement("li")
    const row = element(href ? "a" : "button", "dropdown-item")
    if (icon) row.appendChild(element("span", `icon menu-item-icon${icon === "help" ? " icon-primary" : ""}`, icon))
    row.appendChild(element("span", "menu-item-text", text))
    // a link that leaves this page says so
    if (href) row.appendChild(element("span", "icon menu-item-external", "open_in_new"))
    if (href) {
        row.href = href
        row.target = "_blank"
        row.rel = "noopener"
    } else {
        row.type = "button"
        if (modal) {
            row.dataset.bsToggle = "modal"
            row.dataset.bsTarget = modal
        }
        if (onClick) row.onclick = onClick
    }
    li.appendChild(row)
    menu.appendChild(li)
}

const menuDivider = (menu) => menu.appendChild(element("li", "dropdown-divider"))

// the picture, or a symbol when there is none or it does not load
const chipPicture = (user) => {
    const symbol = () => element("span", "icon account-chip-dot", "person")
    if (!user?.img?.href) return symbol()
    const img = element("img", "account-chip-avatar")
    img.src = user.img.href
    img.width = 24
    img.height = 24
    img.alt = ""
    img.onerror = () => img.replaceWith(symbol())
    return img
}

// Signed out: a "Log in" pill that logs in, with no menu behind it. Signed in:
// the picture and name, which open the profile and the sign-out.
const renderChip = ({ user = null, checking = false } = {}) => {
    userBox.innerHTML = ""

    if (checking) {
        const waiting = element("button", "account-chip-toggle")
        waiting.type = "button"
        waiting.disabled = true
        waiting.setAttribute("aria-label", "Checking your OpenStreetMap account")
        waiting.appendChild(chipPicture(null))
        userBox.appendChild(waiting)
        return
    }

    if (!user) {
        if (!loginAvailable()) return

        const login = element("button", "account-chip-toggle")
        login.type = "button"
        login.append(element("span", "icon account-chip-login-icon", "login"), "Log in")
        login.title = "Signing in is only needed to upload"
        // imported here, not at the top: it needs the editor, which loads below
        login.onclick = async () => (await import("./loginReturn.js")).loginAndReturn()
        userBox.appendChild(login)
        return
    }

    const toggle = element("button", "account-chip-toggle dropdown-toggle")
    toggle.type = "button"
    toggle.dataset.bsToggle = "dropdown"
    toggle.setAttribute("aria-expanded", "false")
    toggle.setAttribute("aria-label", `Account: ${user.display_name}`)
    toggle.title = user.display_name
    toggle.appendChild(chipPicture(user))
    toggle.appendChild(element("span", "account-chip-name", user.display_name))
    userBox.appendChild(toggle)

    const menu = element("ul", "dropdown-menu dropdown-menu-end account-chip-menu")
    menuItem(menu, { text: "OSM profile", href: `https://www.openstreetmap.org/user/${encodeURIComponent(user.display_name)}` })
    menuItem(menu, {
        text: "Sign out",
        onClick: async () => {
            logout()
            renderChip()
            const { updateUploadButton } = await import("./submitView.js")
            updateUploadButton()
        },
    })
    userBox.appendChild(menu)
}

const renderUser = (user) => renderChip({ user })

// The round button beside it: what the old top bar held. The app's own name
// and tagline, the help, the settings and the source code of this deployment.
const helpBox = document.getElementById("help-box")

const renderHelp = () => {
    const toggle = element("button", "help-button")
    toggle.appendChild(element("span", "icon", "more_horiz"))
    toggle.type = "button"
    toggle.dataset.bsToggle = "dropdown"
    toggle.setAttribute("aria-expanded", "false")
    toggle.setAttribute("aria-label", "HumPTy-osm menu")
    toggle.title = "Help and settings"
    helpBox.appendChild(toggle)

    const menu = element("ul", "dropdown-menu dropdown-menu-end account-chip-menu account-chip-menu-app")

    // a tonal header with the name and the tagline, as in the design
    const brand = element("li", "account-chip-brand")
    brand.appendChild(element("div", "account-chip-title", "HumPTy-osm"))
    brand.appendChild(element("div", "account-chip-sub", "puts Public Transport routes back together"))
    menu.appendChild(brand)

    menuItem(menu, { text: "How to use", icon: "help", modal: "#tutorial-modal" })
    menuItem(menu, { text: "Settings", icon: "tune", modal: "#settings-modal" })
    if (config.repositoryUrl) menuItem(menu, { text: "Source code", icon: "code", href: config.repositoryUrl.replace(/\/$/, "") })

    helpBox.appendChild(menu)
}

renderHelp()

// Signed in, until OpenStreetMap says who it is: the chip waits, so that it
// does not show a signed-out menu for a moment first.
const renderChecking = () => renderChip({ checking: true })

// The chip is drawn before the editor is loaded below, which takes a while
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
await import("./queues.js")
await import("./undoButtons.js")
const { wantSubmit } = await import("./views.js")
const { loadRelation, prefillRelationId } = await import("./loadView.js")
await import("./routeFinder.js")
await import("./tagEditor.js")
await import("./editView.js")
const { updateUploadButton } = await import("./submitView.js")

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
