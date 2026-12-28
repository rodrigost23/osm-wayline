// Page entry point.
import "./preflight.ts" // first: it stops the page in a browser that cannot run it
import { config } from "./config.ts"
import { fetchUser, getAccessToken, loginAvailable, logout, onAuthChange } from "./auth.ts"
import "./tooltips.ts"
import { applySettings } from "./settings.ts"
import { showTutorialOnLoad } from "./tutorial.ts"
import { readStartParams } from "./core/startParams.ts"
import { byId } from "./elements.ts"
import { hydrateIcons, iconSvg } from "./icons.ts"
import { signIn } from "./signIn.ts"

// the icons written into the HTML, as their SVGs
hydrateIcons()

// The account as OpenStreetMap gives it: the picture is optional.
type User = {
    display_name: string
    img?: { href?: string } | null
}

// What the address asks for (see core/startParams.ts): that is how a link
// opens a relation.
const start = readStartParams(window.location.search)

applySettings().catch((error: unknown) => console.error(error))

const userBox = byId("user-box", HTMLElement)

// The account chip, at the top right: the picture and name of whoever is
// signed in, or the app's own, as signing in is only needed to upload. Its
// menu holds the sign-in (or the profile and sign-out), the help, the
// settings and the source code of this deployment.
const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
    const created = document.createElement(tag)
    created.className = className
    if (text !== undefined) created.innerText = text
    return created
}

type MenuRow = { text: string; icon?: string; href?: string; onClick?: () => void; modal?: string }

// a row of the menu: a link, a button, or one that opens a dialog
const menuItem = (menu: HTMLElement, { text, icon, href, onClick, modal }: MenuRow): void => {
    const li = document.createElement("li")
    const row = element(href ? "a" : "button", "dropdown-item")
    if (icon) {
        const mark = element("span", `icon menu-item-icon${icon === "help" ? " icon-primary" : ""}`)
        mark.innerHTML = iconSvg(icon)
        row.appendChild(mark)
    }
    row.appendChild(element("span", "menu-item-text", text))
    // a link that leaves this page says so
    if (href) {
        const mark = element("span", "icon menu-item-external")
        mark.innerHTML = iconSvg("open_in_new")
        row.appendChild(mark)
    }
    if (href && row instanceof HTMLAnchorElement) {
        row.href = href
        row.target = "_blank"
        row.rel = "noopener"
    } else if (row instanceof HTMLButtonElement) {
        row.type = "button"
        if (modal) {
            row.dataset["bsToggle"] = "modal"
            row.dataset["bsTarget"] = modal
        }
        if (onClick) row.onclick = onClick
    }
    li.appendChild(row)
    menu.appendChild(li)
}

// the picture, or a symbol when there is none or it does not load
const chipPicture = (user: User | null): HTMLElement => {
    const symbol = (): HTMLElement => {
        const mark = element("span", "icon account-chip-dot")
        mark.innerHTML = iconSvg("person")
        return mark
    }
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
const renderChip = ({ user = null, checking = false }: { user?: User | null; checking?: boolean } = {}): void => {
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
        const loginMark = element("span", "icon account-chip-login-icon")
        loginMark.innerHTML = iconSvg("login")
        login.append(loginMark, "Log in")
        login.title = "Signing in is only needed to upload"
        login.onclick = signIn
        userBox.appendChild(login)
        return
    }

    const toggle = element("button", "account-chip-toggle dropdown-toggle")
    toggle.type = "button"
    toggle.dataset["bsToggle"] = "dropdown"
    toggle.setAttribute("aria-expanded", "false")
    toggle.setAttribute("aria-label", `Account: ${user.display_name}`)
    toggle.title = user.display_name
    toggle.appendChild(chipPicture(user))
    toggle.appendChild(element("span", "account-chip-name", user.display_name))
    userBox.appendChild(toggle)

    const menu = element("ul", "dropdown-menu dropdown-menu-end account-chip-menu")
    menuItem(menu, { text: "OSM profile", href: `https://www.openstreetmap.org/user/${encodeURIComponent(user.display_name)}` })
    menuItem(menu, { text: "Sign out", onClick: logout })
    userBox.appendChild(menu)
}

// The round button beside it: what the old top bar held. The app's own name
// and tagline, the help, the settings and the source code of this deployment.
const helpBox = byId("help-box", HTMLElement)

const renderHelp = (): void => {
    const toggle = element("button", "help-button")
    const more = element("span", "icon")
    more.innerHTML = iconSvg("more_horiz")
    toggle.appendChild(more)
    toggle.type = "button"
    toggle.dataset["bsToggle"] = "dropdown"
    toggle.setAttribute("aria-expanded", "false")
    toggle.setAttribute("aria-label", "Wayline menu")
    toggle.title = "Help and settings"
    helpBox.appendChild(toggle)

    const menu = element("ul", "dropdown-menu dropdown-menu-end account-chip-menu account-chip-menu-app")

    // a tonal header with the name and the tagline, as in the design
    const brand = element("li", "account-chip-brand")
    brand.appendChild(element("div", "account-chip-title", "Wayline"))
    brand.appendChild(element("div", "account-chip-sub", "A public transport editor for OpenStreetMap"))
    menu.appendChild(brand)

    menuItem(menu, { text: "How to use", icon: "help", modal: "#tutorial-modal" })
    menuItem(menu, { text: "Settings", icon: "tune", modal: "#settings-modal" })
    if (config.repositoryUrl) menuItem(menu, { text: "Source code", icon: "code", href: config.repositoryUrl.replace(/\/$/, "") })

    helpBox.appendChild(menu)
}

renderHelp()

// Signed out, "Log in" needs no request. Signed in, the chip waits until
// OpenStreetMap says who it is, so that it does not show "Log in" for a moment
// first.
let accountAsked = 0
const renderAccount = async (): Promise<void> => {
    const asked = ++accountAsked
    renderChip({ checking: getAccessToken() !== null })
    const user = await fetchUser()
    // the account changed again while this was asked: the newer answer is shown
    if (asked === accountAsked) renderChip({ user })
}

// drawn before the editor is loaded below, which takes a while on a first visit
renderAccount()
onAuthChange(renderAccount)

// A visitor who has not been shown the tutorial gets it now, to read while
// the editor loads below.
showTutorialOnLoad({ start })

// The parts of the editor. Each listens to the session (session.ts), so they
// are all loaded here: what is on the map, the two queues, and the panel over
// the map with its three views.
await import("./waysLayer.ts")
await import("./busStopsLayer.ts")
await import("./waysEndpoint.ts")
await import("./queues.ts")
await import("./undoButtons.ts")
const { loadRelation, prefillRelationId } = await import("./loadView.tsx")
await import("./routeFinder.tsx")
await import("./tagEditor.ts")
await import("./editView.tsx")
await import("./submitView.ts")

// Now the editor is there, what the address asks for (read above).
if (start.relationId !== null) prefillRelationId(start.relationId)

if (start.load) {
    // TODO(ts-migration): the address asks to load only with a relation id, which the type does not say; cast to number, not checked
    loadRelation(start.relationId as number, { restoreDraft: true })
}
