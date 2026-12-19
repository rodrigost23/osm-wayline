// The load view's search: the routes in the part of the map that is shown, to
// open one without knowing its relation id.
import { call, describeError } from "./engineClient.ts"
import { describeFound, filterGroups, groupRoutes, routeTitle } from "./core/routeList.ts"
import type { FoundRoute, RouteGroup } from "./core/routeList.ts"
import { colourBadge } from "./core/lineColour.ts"
import { escapeHtml } from "./core/text.ts"
import { ROUTES_IN_BOX_MAX_SIDE } from "./engine/config.ts"
import { loadRelation } from "./loadView.ts"
import { map } from "./map.ts"
import { showMessage } from "./messageBox.ts"

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const findBtn = document.querySelector<HTMLButtonElement>("#find-routes .btn-find-routes")!
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const statusElement = document.getElementById("find-routes-status")!
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const filterInput = document.getElementById("find-routes-filter") as HTMLInputElement
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const listElement = document.getElementById("find-routes-list")!

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const findLabel = findBtn.querySelector<HTMLElement>(".btn-label")!
const FIND_LABEL = findLabel.innerText

// what the last search found (see core/routeList.ts), or null before the first
let groups: RouteGroup[] | null = null
let truncated = false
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

const render = () => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const shown = filterGroups(groups!, filterInput.value)

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    statusElement.innerText = describeFound(groups!, shown, truncated)
    statusElement.classList.remove("d-none")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    filterInput.classList.toggle("d-none", groups!.length === 0)
    listElement.classList.toggle("d-none", shown.length === 0)
    listElement.innerHTML = ""

    for (const group of shown) {
        const about = [group.network, group.vehicle !== "bus" ? group.vehicle : ""].filter(Boolean)

        // a line with one route: the route itself
        if (group.masterId === null) {
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const route = group.routes[0]!
            listElement.appendChild(routeButton(route, rowContent(group, routeTitle(route), about.join(" · ")), "route-line"))
            continue
        }

        // a line with variants: opens to show them
        const line = document.createElement("details")
        line.className = "route-group"
        // while filtering, what matched is in view at once
        line.open = filterInput.value.trim() !== "" && shown.length <= 5

        const summary = document.createElement("summary")
        summary.className = "route-row route-line"
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        summary.append(...rowContent(group, group.name || routeTitle(group.routes[0]!), [...about, `${group.routes.length} routes`].join(" · ")))
        line.appendChild(summary)

        const variants = document.createElement("div")
        variants.className = "route-variants"
        for (const route of group.routes) variants.appendChild(routeButton(route, rowContent(null, routeTitle(route), ""), "route-variant"))
        line.appendChild(variants)

        listElement.appendChild(line)
    }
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
