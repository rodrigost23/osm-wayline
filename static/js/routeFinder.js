// The load view's search: the routes in the part of the map that is shown, to
// open one without knowing its relation id.
import { call, describeError } from "./engineClient.js"
import { describeFound, filterGroups, groupRoutes, routeTitle } from "./core/routeList.js"
import { escapeHtml } from "./core/text.js"
import { ROUTES_IN_BOX_MAX_SIDE } from "./engine/config.js"
import { loadRelation } from "./loadView.js"
import { map } from "./map.js"
import { showMessage } from "./messageBox.js"

const findBtn = document.querySelector("#find-routes .btn-find-routes")
const statusElement = document.getElementById("find-routes-status")
const filterInput = document.getElementById("find-routes-filter")
const listElement = document.getElementById("find-routes-list")

const FIND_LABEL = "Find routes in this view"

// what the last search found (see core/routeList.js), or null before the first
let groups = null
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
    findBtn.innerText = searching ? "Searching…" : tooFar ? "Zoom in to find routes" : FIND_LABEL
}

const refBadge = (group) => {
    const badge = document.createElement("span")
    badge.className = "route-ref"
    badge.innerText = group.ref || "–"
    return badge
}

const routeButton = (route, label, className) => {
    const button = document.createElement("button")
    button.type = "button"
    button.className = `list-group-item list-group-item-action ${className}`
    button.title = `Open relation ${route.id}`
    button.append(...label)
    button.onclick = () => loadRelation(route.id, { restoreDraft: true })
    return button
}

const muted = (text) => {
    const element = document.createElement("span")
    element.className = "text-muted"
    element.innerText = text
    return element
}

const render = () => {
    const shown = filterGroups(groups, filterInput.value)

    statusElement.innerText = describeFound(groups, shown, truncated)
    statusElement.classList.remove("d-none")
    filterInput.classList.toggle("d-none", groups.length === 0)
    listElement.classList.toggle("d-none", shown.length === 0)
    listElement.innerHTML = ""

    for (const group of shown) {
        const about = [group.vehicle !== "bus" ? group.vehicle : "", group.network].filter(Boolean).join(" · ")

        // a line with one route: the route itself
        if (group.masterId === null) {
            const route = group.routes[0]
            const label = [refBadge(group), ` ${routeTitle(route)}`]
            if (about) label.push(" ", muted(about))
            listElement.appendChild(routeButton(route, label, "route-line"))
            continue
        }

        // a line with variants: opens to show them
        const line = document.createElement("details")
        line.className = "list-group-item p-0"
        // while filtering, what matched is in view at once
        line.open = filterInput.value.trim() !== "" && shown.length <= 5

        const summary = document.createElement("summary")
        summary.className = "route-line"
        summary.append(refBadge(group), ` ${group.name || routeTitle(group.routes[0])} `, muted([about, `${group.routes.length}`].filter(Boolean).join(" · ")))
        line.appendChild(summary)

        const variants = document.createElement("div")
        variants.className = "list-group list-group-flush"
        for (const route of group.routes) variants.appendChild(routeButton(route, [routeTitle(route)], "route-variant"))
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
