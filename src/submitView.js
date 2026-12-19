// The stops of the route, in the first tab of the edit view (checked off one
// by one, to verify them against the map), and the submit view: the review,
// where the route is uploaded or downloaded as a file.
import { call, describeErrorHtml } from "./engineClient.js"
import { getAccessToken, loginAvailable } from "./auth.js"
import { removeDraft } from "./core/drafts.js"
import { showCheckedStops } from "./busStopsLayer.js"
import { collectionKey, stopKeys, stopKindOf } from "./core/stops.js"
import { escapeHtml, stopNameHtml, styleStopName } from "./core/text.js"
import { pinPlacer } from "./core/visibility.js"
import { SEVERITY_HIGH } from "./engine/codes.js"
import { loginAndReturn } from "./loginReturn.js"
import { slideTo } from "./map.js"
import { showMessage } from "./messageBox.js"
import { downloadOsmChange } from "./oscDownload.js"
import { session } from "./session.js"
import { createElementFromHTML } from "./utils.js"
import { currentView, onViewShown, switchView } from "./views.js"

const submitBackBtn = document.querySelector("#view-submit .btn-back")
const routeSummary = document.getElementById("route-summary")
const submitUploadBtn = document.querySelector("#view-submit .btn-upload")
const submitDownloadBtn = document.querySelector("#view-submit .btn-download")
// what scrolls with the list: the edit view, below its heading and its tabs
const summaryScroller = document.querySelector("#view-edit .view-scroll")

// --- the stops ---

// The stops the user has checked off, by their place on the route: the key of
// the collection and which time the route passes it ("node,1#0"), as a route
// can pass a stop twice. Kept by stop rather than by place in the list, so the
// checks survive stops added or removed while the summary is open, and going
// back to the edit view; kept only while the relation is open, not in drafts.
let checked = new Set()

// The stops that came into the list while it was there (added on the map, in
// the summary or in the edit view, or put back with undo), by the same keys:
// marked until they are checked off, so that they can be found in it.
let marked = new Set()

// What the list shows now: its key for each item, and what it was built from,
// to leave it alone when a new route has the same stops (the other relations
// of split ways checked, a way changed elsewhere). null before the first list.
let shownKeys = null
let shownSignature = null
let shownCollections = []

// The stops that left the list while the route had errors, by the same keys. Such a route can be
// cut short, by a missing way, and leave out the stops after the gap; they keep their checks and
// marks, and are not new when the gap is mended. A route without errors settles the list.
let heldKeys = new Set()

// Whether stops can be checked off: not while the route has errors, as it may be cut short and
// its list of stops is not the route's yet.
let ticking = true

const placeKeys = (busStops) => {
    const passes = new Map()
    return busStops.map((collection) => {
        const key = collectionKey(collection)
        const pass = passes.get(key) ?? 0
        passes.set(key, pass + 1)
        return `${key}#${pass}`
    })
}

const forgetChecks = () => {
    checked = new Set()
    marked = new Set()
    shownKeys = null
    shownSignature = null
    shownCollections = []
    heldKeys = new Set()
    ticking = true
    routeSummary.innerHTML = ""
    showCheckedOnMap()
}

// blocked: whether the route has errors, so that its stops may not be all the route's stops
const processRouteStops = (data, blocked) => {
    // the vehicle of the route, as on the map pins
    const stopKind = stopKindOf(session.tags)

    const keys = placeKeys(data.busStops)
    const signature = `${stopKind}|${blocked}|${keys.join("|")}`
    if (signature === shownSignature) return

    // a stop that was not in the list before, nor held, is marked
    const previousKeys = shownKeys === null ? null : new Set(shownKeys)
    const added = previousKeys === null ? [] : keys.filter((key) => !previousKeys.has(key) && !heldKeys.has(key))

    ticking = !blocked
    if (!blocked) {
        // a stop taken off the route loses its check and its mark: one put back
        // (or added again elsewhere) is to be checked again
        checked = new Set(keys.filter((key) => checked.has(key)))
        marked = new Set([...keys.filter((key) => marked.has(key)), ...added])
        heldKeys = new Set()
    } else {
        // a stop that left the list is held, with its check and its mark, until the route has no errors
        const shown = new Set(keys)
        heldKeys = new Set([...heldKeys, ...(previousKeys ?? [])].filter((key) => !shown.has(key)))
        marked = new Set([...marked, ...added])
    }

    // the list is built again in place: where it was scrolled to stays
    const scrollTop = summaryScroller.scrollTop
    routeSummary.innerHTML = ""

    for (const [index, collection] of data.busStops.entries()) {
        const isPlatform = collection.platform != null
        const isStop = collection.stop != null

        // The badges say which of the stop's parts it has, stop position first as
        // in the design; one it lacks is shown dimmed, so that the columns line up.
        const badge = (element, letter, className, title, missingTitle) =>
            element
                ? `<a class="stop-badge ${className}" title="${title}"
                    href="https://www.openstreetmap.org/${encodeURIComponent(element.type)}/${encodeURIComponent(element.id)}"
                    target="_blank" rel="noopener">${letter}</a>`
                : `<span class="stop-badge stop-badge-missing" title="${missingTitle}">${letter}</span>`

        // the spine of the route runs through the numbers: not above the first, nor under the last
        const item = createElementFromHTML(`
        <div class="route-summary-item${index === 0 ? " route-summary-item-first" : ""}${index === data.busStops.length - 1 ? " route-summary-item-last" : ""}">
            <button type="button" class="stop-icon"><span class="stop-number">${index + 1}</span><span class="icon">check</span></button>
            <div class="stop-name">${styleStopName(stopNameHtml(collection))}</div>
            <div class="stop-info">${badge(collection.stop, "S", "stop-info-stop", "This stop has a stopping position", "No stopping position")}${badge(collection.platform, "P", "stop-info-platform", "This stop has a platform", "No platform")}</div>
        </div>`)

        routeSummary.appendChild(item)
    }

    shownKeys = keys
    shownSignature = signature
    shownCollections = data.busStops
    showChecks()

    summaryScroller.scrollTop = scrollTop
    // a stop just added in the summary is brought into view
    if (added.length > 0) reveal(itemAt(keys.indexOf(added[0])))

    // Clicking the icon of a stop that is not checked checks it off, and every
    // stop before it; the checks after it stay, as a stop added while checking
    // comes in between them. Clicking one that is checked takes its check off,
    // and only its own. Clicking anywhere else on the stop (but its links)
    // moves the map to it.
    for (const [index, item] of Array.from(routeSummary.querySelectorAll(".route-summary-item")).entries()) {
        item.querySelector(".stop-icon").onclick = (e) => {
            e.stopPropagation()

            const key = keys[index]
            if (checked.has(key)) checked = new Set([...checked].filter((other) => other !== key))
            else checked = new Set([...checked, ...keys.slice(0, index + 1)])

            // a marked stop checked off is no longer marked
            marked = new Set([...marked].filter((other) => !checked.has(other)))
            showChecks()
        }

        item.onclick = (e) => {
            e.stopPropagation()
            if (e.target.closest("a")) return
            // where its pin is, placed among all the stops as on the map
            slideTo(pinPlacer(session.stops)(data.busStops[index]), 17)
        }
    }
}

const itemAt = (index) => routeSummary.querySelectorAll(".route-summary-item")[index] ?? null

const showChecks = () => {
    for (const [index, item] of routeSummary.querySelectorAll(".route-summary-item").entries()) {
        const isChecked = checked.has(shownKeys[index])
        item.classList.toggle("route-summary-item-checked", isChecked)
        item.classList.toggle("route-summary-item-new", marked.has(shownKeys[index]))

        const icon = /** @type {HTMLButtonElement} */ (item.querySelector(".stop-icon"))
        icon.disabled = !ticking
        if (!ticking) icon.title = "Fix the route's errors to check off stops"
        else icon.title = isChecked ? "Take the check off" : "Check off, with the stops before it"
        icon.setAttribute("aria-pressed", String(isChecked))
        icon.setAttribute("aria-label", `Stop ${index + 1}, ${isChecked ? "checked off" : "not checked off"}`)
    }
    showCheckedOnMap()
}

// While a relation is open, the stops checked off have a ring on the map. A
// stop that the route passes twice has one when both are checked off.
const showCheckedOnMap = () => {
    if (currentView() === "load" || shownKeys === null) {
        showCheckedStops(new Set())
        return
    }

    const unchecked = new Set(shownCollections.filter((_, index) => !checked.has(shownKeys[index])).map(collectionKey))
    const done = shownCollections.filter((collection) => !unchecked.has(collectionKey(collection)))
    showCheckedStops(new Set(done.flatMap(stopKeys)))
}

// Shows an item of the list: the list is scrolled only when the item is out
// of view, and then to put it in the middle, with the stops around it. Only
// while the list is shown: a hidden one has no size.
const reveal = (item) => {
    if (!item || item.offsetParent === null) return
    const scroller = summaryScroller
    const top = item.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
    const bottom = top + item.offsetHeight
    const inView = top >= scroller.scrollTop && bottom <= scroller.scrollTop + scroller.clientHeight

    if (!inView) scroller.scrollTop = (top + bottom) / 2 - scroller.clientHeight / 2
}

// Back in the stops, they are where they were left (see views.js), with the
// first stop that is not checked off, where checking goes on, in view.
export const revealNextStop = () => {
    if (shownKeys === null) return
    const next = shownKeys.findIndex((key) => !checked.has(key))
    if (next !== -1) reveal(itemAt(next))
}

onViewShown((name) => {
    showCheckedOnMap()
    if (name === "edit") revealNextStop()
})

// The list stays while a change is being calculated, greyed out: the route
// that comes next fills it in again, with the checks kept. It is shown for any
// route that was worked out, whatever its warnings and errors: the stops are
// what those are about. Only a calculation that failed leaves it as it was.
// A route with errors can be cut short, so the stops it leaves out are held
// (see heldKeys) rather than taken off the list's checks, and no stop can be
// checked off until the errors are fixed.
session.on("route", ({ route }) => {
    routeSummary.classList.toggle("route-summary-stale", !route)
    submitDownloadBtn.disabled = !route
    if (route) processRouteStops(route, route.warnings.some((warning) => warning.severity === SEVERITY_HIGH))
    updateUploadButton()
})

// another relation, or this one loaded again as it is on OpenStreetMap, starts
// with nothing checked; refreshing the map data keeps the checks
session.on("load", ({ merge }) => {
    if (!merge) forgetChecks()
})
session.on("clear", forgetChecks)

submitBackBtn.onclick = () => switchView("edit")

// --- uploading and downloading ---

const pageElement = document.querySelector(".container-full-screen")
let uploading = false

// A route can be uploaded once it is calculated and the other relations of
// the ways it splits are checked.
const routeReady = () => Boolean(session.route) && session.route.relationCheck !== "pending"

// Uploading needs an OpenStreetMap login; everything else works without one.
export const updateUploadButton = () => {
    const label = submitUploadBtn.querySelector(".upload-label")
    if (uploading) {
        label.innerText = "Uploading…"
        submitUploadBtn.disabled = true
    } else if (getAccessToken() && !routeReady()) {
        label.innerText = "Checking the route…"
        submitUploadBtn.disabled = true
    } else if (getAccessToken()) {
        label.innerText = "Upload to OSM"
        submitUploadBtn.disabled = false
    } else if (loginAvailable()) {
        label.innerText = "Sign in to upload"
        submitUploadBtn.disabled = false
    } else {
        label.innerText = "Upload unavailable (sign-in is not configured)"
        submitUploadBtn.disabled = true
    }
}

updateUploadButton()

submitUploadBtn.onclick = () => {
    if (!getAccessToken()) {
        loginAndReturn({ toSummary: true })
        return
    }

    // no route of what is on the screen: nothing to upload
    if (!routeReady() || uploading) return

    const uploadRelationId = session.relationId
    const uploadEpoch = session.epoch
    setUploading(true)

    call("upload_osm", {
        relationId: uploadRelationId,
        route: session.route,
        tags: session.tags,
        relationVersion: session.baseVersion,
        accessToken: getAccessToken(),
    })
        .then((data) => {
            const changesetId = Number(data.changeset_id)
            const changesetLink = `<a href="https://www.openstreetmap.org/changeset/${changesetId}" target="_blank">${changesetId}</a>`
            const leftOpen = data.changeset_left_open
                ? `<br><br>The changeset could not be closed. OpenStreetMap closes it by itself after an hour.`
                : ""

            if (data.uncertain) {
                showMessage(
                    "warning",
                    "Upload not confirmed",
                    `OpenStreetMap did not answer in time, and changeset ${changesetLink} does not show the change. It may still go in.<br><br>Your changes are kept here. Look at the changeset before you upload again.${leftOpen}`,
                )
                return
            }
            if (!data.ok) {
                showMessage("danger", `Upload failed - ${data.error_code}`, escapeHtml(data.error_message) + leftOpen)
                return
            }

            showMessage(
                "success",
                "Upload successful",
                `The changeset ${changesetLink} has been uploaded.<br><br><i>Something broke? Use <a href="https://revert.monicz.dev/?changesets=${changesetId}" target="_blank">this tool</a> to revert it.</i>${leftOpen}`,
            )
            removeDraft(uploadRelationId)
            // only the relation that was uploaded is closed
            if (session.epoch === uploadEpoch) session.clear()
        })
        .catch((error) => {
            console.error(error)
            showMessage("danger", "Upload failed", describeErrorHtml(error))
        })
        .finally(() => setUploading(false))
}

// While an upload runs, the page cannot be used: an edit made then would be
// lost when the upload succeeds and the relation is closed.
const warnBeforeLeaving = (e) => e.preventDefault()

const setUploading = (value) => {
    uploading = value
    pageElement.inert = value
    document.body.classList.toggle("uploading", value)
    submitUploadBtn.querySelector(".spinner-border").classList.toggle("d-none", !value)
    if (value) window.addEventListener("beforeunload", warnBeforeLeaving)
    else window.removeEventListener("beforeunload", warnBeforeLeaving)
    updateUploadButton()
}

submitDownloadBtn.onclick = () => downloadOsmChange(submitDownloadBtn)
