// The load view's search: the routes in the part of the map that is shown, to
// open one without knowing its relation id.
import { call, describeError } from "./engineClient.ts"
import { describeFound, describeSection, filterGroups, filterModes, groupRoutes, OTHER_MODE, ROUTE_MODES, routeTitle, sectionGroups, showsSections } from "./core/routeList.ts"
import type { FoundRoute, RouteGroup, RouteSection } from "./core/routeList.ts"
import { colourBadge } from "./core/lineColour.ts"
import { iconSvg } from "./icons.ts"
import { escapeHtml } from "./core/text.ts"
import { ROUTES_IN_BOX_MAX_SIDE } from "./engine/config.ts"
import { loadRelation } from "./loadView.ts"
import { map } from "./map.ts"
import { showMessage } from "./messageBox.ts"
import { byId } from "./elements.ts"

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const findBtn = document.querySelector<HTMLButtonElement>("#find-routes .btn-find-routes")!
const statusElement = byId("find-routes-status", HTMLElement)
const filterInput = byId("find-routes-filter", HTMLInputElement)
const modesElement = byId("find-routes-modes", HTMLElement)
const listElement = byId("find-routes-list", HTMLElement)

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const findLabel = findBtn.querySelector<HTMLElement>(".btn-label")!
const FIND_LABEL = findLabel.innerText

// what the last search found (see core/routeList.ts), or null before the first
let groups: RouteGroup[] | null = null
let truncated = false
// the kinds of vehicle whose lines are shown (see ROUTE_MODES): all of them at first, and kept
// from one search to the next, as someone who looks for the subway goes on looking for it
const enabledModes = new Set(ROUTE_MODES.map((mode) => mode.key))
let searching = false
// a search that is still running when the next one starts is not shown
let searchNumber = 0

// The part of the map that is shown, or null when it is more than is searched.
const viewBounds = () => {
    const view = map.getBounds()
    const bounds = { minlat: view.getSouth(), minlon: view.getWest(), maxlat: view.getNorth(), maxlon: view.getEast() }
    if (bounds.maxlat - bounds.minlat > ROUTES_IN_BOX_MAX_SIDE || bounds.maxlon - bounds.minlon > ROUTES_IN_BOX_MAX_SIDE) return null

    // the map repeats sideways: bring the longitudes back to the first copy
    const shift = Math.floor((bounds.minlon + 180) / 360) * 360
    bounds.minlon -= shift
    bounds.maxlon -= shift
    return bounds.maxlon <= 180 && bounds.minlat >= -90 && bounds.maxlat <= 90 ? bounds : null
}

const updateButton = () => {
    const tooFar = viewBounds() === null
    findBtn.disabled = searching || tooFar
    findLabel.innerText = searching ? "Searching…" : tooFar ? "Zoom in to find routes" : FIND_LABEL
}

// A row of the list, as in the design: the line's badge (none for a variant, which sits under
// its line), the title and a line under it of what else there is to say.
const rowContent = (group: RouteGroup | null, title: string, about: string): HTMLElement[] => {
    const parts: HTMLElement[] = []
    if (group) {
        const badge = document.createElement("span")
        badge.className = "line-badge"
        badge.innerText = group.ref || "–"
        colourBadge(badge, group.colour)
        parts.push(badge)
    }

    const text = document.createElement("span")
    text.className = "route-row-text"
    const titleElement = document.createElement("span")
    titleElement.className = "route-row-title"
    titleElement.innerText = title
    text.appendChild(titleElement)
    if (about) {
        const aboutElement = document.createElement("span")
        aboutElement.className = "route-row-sub"
        aboutElement.innerText = about
        text.appendChild(aboutElement)
    }
    parts.push(text)
    return parts
}

const routeButton = (route: FoundRoute, content: HTMLElement[], className: string): HTMLButtonElement => {
    const button = document.createElement("button")
    button.type = "button"
    button.className = `route-row ${className}`
    button.title = `Open relation ${route.id}`
    button.dataset["relation"] = String(route.id)
    button.append(...content)
    button.onclick = () => loadRelation(route.id, { restoreDraft: true })
    return button
}

// A line of the list: the route itself when the line has one, else a row that opens to show its
// variants. open: whether it starts open.
const lineElement = (group: RouteGroup, about: string[], open: boolean): HTMLElement | null => {
    const [first] = group.routes
    if (!first) return null

    // a line with one route: the route itself
    if (group.masterId === null) return routeButton(first, rowContent(group, routeTitle(first), about.join(" · ")), "route-line")

    // a line with variants: opens to show them
    const line = document.createElement("details")
    line.className = "route-group"
    line.open = open

    const summary = document.createElement("summary")
    summary.className = "route-row route-line"
    summary.append(...rowContent(group, group.name || routeTitle(first), [...about, `${group.routes.length} routes`].join(" · ")))
    line.appendChild(summary)

    const variants = document.createElement("div")
    variants.className = "route-variants"
    for (const route of group.routes) variants.appendChild(routeButton(route, rowContent(null, routeTitle(route), ""), "route-variant"))
    line.appendChild(variants)
    return line
}

// A section of the list, as in the design: a heading with the icon and name of its kind of vehicle
// and its number of lines, which stays at the top while its lines scroll under it, then the lines.
const sectionElement = (section: RouteSection, open: boolean): HTMLElement => {
    const element = document.createElement("section")
    element.className = "route-section"
    element.dataset["mode"] = section.mode

    const head = document.createElement("div")
    head.className = "route-section-head"
    const icon = document.createElement("span")
    icon.className = "icon"
    icon.setAttribute("aria-hidden", "true")
    icon.innerHTML = iconSvg(section.icon)
    const label = document.createElement("span")
    label.textContent = describeSection(section)
    head.append(icon, label)
    element.appendChild(head)

    for (const group of section.groups) {
        // the heading says the kind of vehicle, except for the rest, where the row still says it
        const about = [group.network, section.mode === OTHER_MODE.key ? group.vehicle : ""].filter(Boolean)
        const line = lineElement(group, about, open)
        if (line) element.appendChild(line)
    }
    return element
}

const render = () => {
    if (groups === null) return
    const shown = filterGroups(filterModes(groups, enabledModes), filterInput.value)

    statusElement.innerText = describeFound(groups, shown, truncated)
    statusElement.classList.remove("d-none")
    filterInput.classList.toggle("d-none", groups.length === 0)
    modesElement.classList.toggle("d-none", groups.length === 0)
    listElement.classList.toggle("d-none", shown.length === 0)
    listElement.innerHTML = ""

    // while filtering, what matched is in view at once
    const open = filterInput.value.trim() !== "" && shown.length <= 5
    if (showsSections(enabledModes)) {
        for (const section of sectionGroups(shown)) listElement.appendChild(sectionElement(section, open))
        return
    }

    // one kind of vehicle switched on: its lines without a heading, as in the design; a line of a
    // kind that has no switch still says what it is
    for (const section of sectionGroups(shown))
        for (const group of section.groups) {
            const about = [group.network, section.mode === OTHER_MODE.key ? group.vehicle : ""].filter(Boolean)
            const line = lineElement(group, about, open)
            if (line) listElement.appendChild(line)
        }
}

// The switches of the kinds of vehicle, as in the design: a pill for each, pressed while its lines
// are shown. They narrow the list down together with what is typed.
for (const mode of ROUTE_MODES) {
    const chip = document.createElement("button")
    chip.type = "button"
    chip.className = "mode-chip"
    chip.dataset["mode"] = mode.key
    chip.setAttribute("aria-pressed", String(enabledModes.has(mode.key)))

    const icon = document.createElement("span")
    icon.className = "icon"
    icon.setAttribute("aria-hidden", "true")
    icon.innerHTML = iconSvg(mode.icon)
    const label = document.createElement("span")
    label.textContent = mode.label
    chip.append(icon, label)

    chip.onclick = () => {
        if (enabledModes.has(mode.key)) enabledModes.delete(mode.key)
        else enabledModes.add(mode.key)
        chip.setAttribute("aria-pressed", String(enabledModes.has(mode.key)))
        render()
    }
    modesElement.appendChild(chip)
}

findBtn.onclick = () => {
    const bounds = viewBounds()
    if (bounds === null) return

    const number = ++searchNumber
    searching = true
    updateButton()

    call("routes_in_view", { bounds })
        .then((found) => {
            if (number !== searchNumber) return
            groups = groupRoutes(found)
            truncated = found.truncated
            filterInput.value = ""
            render()
        })
        .catch((error) => {
            console.error(error)
            if (number === searchNumber) showMessage("danger", "Finding routes failed", escapeHtml(describeError(error)))
        })
        .finally(() => {
            if (number !== searchNumber) return
            searching = false
            updateButton()
        })
}

filterInput.addEventListener("input", render)

map.on("moveend", updateButton)
updateButton()
