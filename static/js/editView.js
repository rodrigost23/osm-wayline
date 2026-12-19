// The edit view: what the editor says about the relation that is open (the
// age of the data, unsaved changes, the warnings about the route), and the
// buttons to leave it, start over, refresh and finish. Its tags are in
// tagEditor.js.
import { describeError } from "./engineClient.js"
import { removeDraft } from "./core/drafts.js"
import { endpointEntry, waysEntry } from "./core/history.js"
import { describeDataAge, escapeHtml, formatSavedAt, hiddenMembersHtml } from "./core/text.js"
import { pinPlacer } from "./core/visibility.js"
import {
    ERROR_ROUTE_CANCELLED,
    SEVERITY_HIGH,
    SEVERITY_LOW,
    SEVERITY_UNCHANGED,
    WARNING_DOUBLED_BACK,
    WARNING_MEMBERS_NOT_LOADED,
    WARNING_RELATION_INVALID,
    WARNING_RELATION_NOT_UPDATED,
    WARNING_STOPS_FAR_AWAY,
    WARNING_STOPS_NOT_REACHED,
    WARNING_TURN_RESTRICTION_AVOIDED,
    WARNING_TURN_RESTRICTION_BROKEN,
    WARNING_WAYS_AFTER_END,
    WARNING_WAYS_BEFORE_START,
    WARNING_WAYS_NOT_USED,
} from "./engine/codes.js"
import { bestOf, typedId } from "./engine/stops.js"
import { onDraftChangedElsewhere, onDraftSaveFailure, saveCurrentDraft } from "./draftSaver.js"
import { loadRelation } from "./loadView.js"
import { showOnMap } from "./map.js"
import { showMessage } from "./messageBox.js"
import { refreshMapData, routeQueue } from "./queues.js"
import { session } from "./session.js"
import { revealNextStop } from "./submitView.js"
import { createElementFromHTML } from "./utils.js"
import { currentView, switchView, takeSubmitWish } from "./views.js"

const editBackBtn = document.querySelector("#view-edit .btn-back")
// in the bar of the changes over the map (undoButtons.js keeps it disabled while there are none)
const editStartOverBtn = document.querySelector("#changes-bar .btn-start-over")
const editRefreshBtn = document.querySelector("#view-edit .btn-refresh")
const editWarnings = document.getElementById("edit-warnings")
const editRouteProgress = document.getElementById("edit-route-progress")
const editDataAge = document.getElementById("edit-data-age")
const editDraftNotice = document.getElementById("edit-draft-notice")
const editFinish = document.querySelector("#view-edit .edit-finish")
const editSubmitBtn = editFinish.querySelector(".btn-next")

// Reviewing (on to the summary and the upload) needs a route without high
// warnings. The .osc file is downloaded from the summary.
const setFinishButtons = ({ canFinish }) => {
    editSubmitBtn.disabled = !canFinish
}

// --- unsaved changes ---

const showDraftNotice = (alertClass, text, { discardButton = false } = {}) => {
    editDraftNotice.innerHTML = ""
    editDraftNotice.className = `alert notice-card ${alertClass}`

    const icon = document.createElement("span")
    icon.className = "icon"
    icon.setAttribute("aria-hidden", "true")
    icon.textContent = alertClass === "alert-warning" ? "warning" : "info"

    const body = document.createElement("div")
    body.className = "notice-message"
    const message = document.createElement("div")
    message.innerText = text
    body.appendChild(message)

    if (discardButton) {
        const button = document.createElement("button")
        button.className = "btn btn-sm"
        button.innerText = "Discard my changes"
        button.onclick = () => startOver()
        body.appendChild(button)
    }
    editDraftNotice.append(icon, body)
}

const hideDraftNotice = () => {
    editDraftNotice.innerHTML = ""
    editDraftNotice.className = "d-none"
}

const showRestoredNotice = (draft, currentVersion) => {
    const when = formatSavedAt(draft.savedAt)
    const changed = draft.relationVersion != null && currentVersion != null && draft.relationVersion !== currentVersion

    if (changed)
        showDraftNotice(
            "alert-warning",
            `Restored your unsaved changes from ${when}. The relation has been changed on OpenStreetMap since then (version ${draft.relationVersion} → ${currentVersion}). Uploading replaces its ways, its stops and the tags you changed with yours, so check them against the current version first.`,
            { discardButton: true },
        )
    else showDraftNotice("alert-secondary", `Restored your unsaved changes from ${when}.`, { discardButton: true })
}

onDraftChangedElsewhere(({ removed }) =>
    showDraftNotice(
        "alert-warning",
        removed
            ? "This relation's changes were uploaded or discarded in another tab or window. Your changes here are kept while this page is open, and saved again with your next change."
            : "This relation is also being edited in another tab or window. Each saves its changes over the other's, so only the last one changed is kept: carry on in one of them only.",
    ),
)

onDraftSaveFailure(() => {
    saveFailed = true
    showDraftStatus()
    showDraftNotice(
        "alert-warning",
        "Your changes could not be saved in this browser (its storage is full or turned off), so they will be lost if this page is closed.",
    )
})

// The dot in the changes bar says whether the changes are kept in this browser: nobody has to
// sign in to start editing. Green when they are, amber when the browser would not keep them.
const draftStatus = document.getElementById("draft-status")
const SAVED_TIP = "Saved in this browser: your changes are still here if you reload the page"
const NOT_SAVED_TIP = "Not saved: this browser would not keep your changes, so reloading the page loses them"
let saveFailed = false

function showDraftStatus() {
    draftStatus.classList.toggle("d-none", !session.edited && !saveFailed)
    draftStatus.classList.toggle("changes-bar-save-failed", saveFailed)
    const tip = saveFailed ? NOT_SAVED_TIP : SAVED_TIP
    draftStatus.dataset.tip = tip
    draftStatus.setAttribute("aria-label", tip)
}

for (const event of ["edit", "load"]) session.on(event, showDraftStatus)
session.on("clear", () => {
    saveFailed = false
    showDraftStatus()
})

// --- the relation ---

// A query result was taken in by the session (with a draft, when one was restored).
session.on("load", ({ data, draft }) => {
    processDataAge(data)
    switchView("edit")

    if (draft) showRestoredNotice(draft, data.relationVersion)

    // the download history may have grown
    saveCurrentDraft()
})

session.on("clear", hideDraftNotice)

// A warning when the downloaded data is old (see describeDataAge). Data that
// is fresh enough is nothing to tell the user about: its age is filled in, but
// not shown.
const processDataAge = (data) => {
    const age = describeDataAge(data, Date.now())
    if (!age) {
        editDataAge.classList.add("d-none")
        return
    }

    document.getElementById("edit-data-age-text").innerText = age.text
    editDataAge.classList.toggle("d-none", !age.stale)
}

// --- the tabs ---

// The stops and the tags are two tabs of the view. The warnings of the route
// are at the top of the stops, which they are mostly about.
const tabs = [...document.querySelectorAll("#view-edit .view-tab")]
const warningCount = document.getElementById("edit-warnings-count")

const selectTab = (selected, { focus = false } = {}) => {
    for (const tab of tabs) {
        const on = tab === selected
        tab.setAttribute("aria-selected", String(on))
        tab.tabIndex = on ? 0 : -1
        document.getElementById(tab.getAttribute("aria-controls")).classList.toggle("d-none", !on)
    }
    if (focus) selected.focus()
    // the list can only be scrolled to the next stop while it is shown
    if (selected === tabs[0]) revealNextStop()
}

for (const tab of tabs) tab.onclick = () => selectTab(tab)

// the arrow keys move between the tabs, as in any tab list
document.querySelector("#view-edit .view-tabs").addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (e.key === "Home" || e.key === "End") selectTab(tabs.at(e.key === "Home" ? 0 : -1), { focus: true })
    else if (step) selectTab(tabs[(tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length], { focus: true })
    else return
    e.preventDefault()
})

// a relation that is closed or another that is opened starts at the stops
session.on("clear", () => selectTab(tabs[0]))

// How many warnings the route has, on its tab, in the colour of the worst. A
// number is never the only sign: the tab's label says it too.
const showWarningCount = (count, severity) => {
    warningCount.classList.toggle("d-none", count === 0)
    warningCount.innerText = String(count)
    warningCount.classList.toggle("view-tab-count-high", severity >= SEVERITY_HIGH)
    tabs[0].setAttribute("aria-label", count ? `Stops, ${count} ${count === 1 ? "warning" : "warnings"}` : "Stops")
}

// --- the route ---

// Takes ways off the route, except its first and last way: the unused ways
// of a warning.
const removeUnusedWays = (wayIds) => {
    const pieces = wayIds.filter((wayId) => wayId !== session.startWay.id && wayId !== session.stopWay.id).map((wayId) => session.ways[wayId])
    session.commit(waysEntry(pieces.length === 1 ? "Deselect unused way" : `Deselect ${pieces.length} unused ways`, pieces, false))
}

// The class of a warning by its severity: warning-LOW, warning-HIGH, warning-UNCHANGED.
const SEVERITY_TEXT = { [SEVERITY_LOW]: "LOW", [SEVERITY_HIGH]: "HIGH", [SEVERITY_UNCHANGED]: "UNCHANGED" }

// A warning in the list: its message, and the buttons beside it, if any (both HTML).
const WARNING_ICONS = { LOW: "warning", HIGH: "error_outline", UNCHANGED: "info" }

const warningCard = (severityText, messageHtml, buttonsHtml = "") => {
    const buttons = buttonsHtml ? `<div class="warning-actions">${buttonsHtml}</div>` : ""
    const icon = `<span class="icon" aria-hidden="true">${WARNING_ICONS[severityText] ?? "warning"}</span>`
    return createElementFromHTML(
        `<div class="warning warning-${severityText}">${icon}<div class="warning-body"><div class="warning-message">${messageHtml}</div>${buttons}</div></div>`,
    )
}

const SHOW_ME = '<button class="btn primary btn-primary">Show me</button>'

// Shows a loaded way at an OpenStreetMap zoom level; nothing when it is not loaded.
const showWay = (wayId, osmZoom) => {
    const way = session.ways[wayId]
    if (way) showOnMap(way.midpoint, osmZoom)
}

const processRouteWarnings = (data) => {
    editWarnings.innerHTML = ""
    let highestSeverityLevel = 0

    for (const warning of data.warnings) {
        const severityLevel = warning.severity
        const severityText = SEVERITY_TEXT[severityLevel]
        const message = escapeHtml(warning.message)

        highestSeverityLevel = Math.max(highestSeverityLevel, severityLevel)

        if (warning.code === WARNING_WAYS_NOT_USED) {
            const child = warningCard(
                severityText,
                message,
                `${SHOW_ME}<button class="btn secondary btn-outline-danger">${warning.extra.length === 1 ? "Deselect" : "Deselect all"}</button>`,
            )

            child.querySelector("button.primary").onclick = () => {
                // show me
                const wayId = warning.extra[0]
                const way = session.ways[wayId]
                showOnMap(way.midpoint, 19)
            }

            child.querySelector("button.secondary").onclick = () => {
                // deselect all
                removeUnusedWays(warning.extra)
            }

            editWarnings.appendChild(child)
        } else if (warning.code === WARNING_WAYS_AFTER_END || warning.code === WARNING_WAYS_BEFORE_START) {
            // the route likely ends (or starts) in the wrong place: extra[0] is
            // where those ways lead, which can be made the end (or the start)
            const atEnd = warning.code === WARNING_WAYS_AFTER_END
            const child = warningCard(
                severityText,
                message,
                `${SHOW_ME}<button class="btn secondary btn-outline-primary">Set <b>${atEnd ? "END" : "START"}</b> there</button>`,
            )

            child.querySelector("button.primary").onclick = () => showWay(warning.extra[0], 17)

            child.querySelector("button.secondary").onclick = () => {
                const way = session.ways[warning.extra[0]]
                if (!way) return
                if (atEnd) session.commit(endpointEntry("Set end", "stop", session.stopWay, way))
                else session.commit(endpointEntry("Set start", "start", session.startWay, way))
            }

            editWarnings.appendChild(child)
        } else if (warning.code === WARNING_DOUBLED_BACK && warning.extra.length > 0) {
            const child = warningCard(severityText, message, SHOW_ME)

            // show me: the first of the ways
            child.querySelector("button.primary").onclick = () => showWay(warning.extra[0], 17)

            editWarnings.appendChild(child)
        } else if ((warning.code === WARNING_STOPS_FAR_AWAY || warning.code === WARNING_STOPS_NOT_REACHED) && warning.extra.length > 0) {
            const child = warningCard(severityText, message, SHOW_ME)

            child.querySelector("button.primary").onclick = () => {
                // show me: the warning names a stop by the element it is
                // known by, with its type ("node/104"), as a node and a way
                // can have the same number
                const stopKey = warning.extra[0]
                const stop = session.stops.find((c) => typedId(bestOf(c)) === stopKey)

                // where its pin is
                if (stop) showOnMap(pinPlacer(session.stops)(stop), 19)
            }

            editWarnings.appendChild(child)
        } else if ((warning.code === WARNING_RELATION_INVALID || warning.code === WARNING_RELATION_NOT_UPDATED) && Number.isSafeInteger(warning.extra[0])) {
            // the relation to fix or edit elsewhere
            const url = `https://www.openstreetmap.org/relation/${warning.extra[0]}`
            editWarnings.appendChild(
                warningCard(severityText, message, `<a class="btn primary btn-primary" href="${url}" target="_blank" rel="noopener">Open</a>`),
            )
        } else if ((warning.code === WARNING_TURN_RESTRICTION_BROKEN || warning.code === WARNING_TURN_RESTRICTION_AVOIDED) && Number.isSafeInteger(warning.extra[0])) {
            // where the turn is, and the restriction on OpenStreetMap
            const url = `https://www.openstreetmap.org/relation/${warning.extra[0]}`
            const child = warningCard(
                severityText,
                message,
                `${SHOW_ME}<a class="btn secondary btn-outline-primary" href="${url}" target="_blank" rel="noopener">Open</a>`,
            )

            child.querySelector("button.primary").onclick = () => {
                // show me: the junction
                if (warning.at) showOnMap(warning.at, 19)
            }

            editWarnings.appendChild(child)
        } else if (warning.code === WARNING_MEMBERS_NOT_LOADED) {
            // the members, each a link to it on OpenStreetMap with its role
            editWarnings.appendChild(warningCard(severityText, message + hiddenMembersHtml(warning.members)))
        } else {
            editWarnings.appendChild(warningCard(severityText, message))
        }
    }

    // the other relations of the ways the route splits, checked after it
    if (data.relationCheck === "pending") {
        editWarnings.appendChild(warningCard("LOW", "Checking the other relations of the ways the route splits…"))
    } else if (data.relationCheck === "failed") {
        highestSeverityLevel = Math.max(highestSeverityLevel, SEVERITY_HIGH)
        const message = `Could not check the other relations of the ways the route splits: ${describeError(data.relationCheckError)}. Change the route to try again.`
        editWarnings.appendChild(warningCard("HIGH", escapeHtml(message)))
    }

    // A card that shows its route part is itself the button for it: a click on it, or Enter or
    // Space when it has the focus, does what "Show me" did. Its other buttons do what they say.
    for (const card of editWarnings.querySelectorAll(".warning")) {
        const showMe = card.querySelector(".warning-actions > button.btn-primary")
        if (!showMe) continue
        showMe.remove()
        card.querySelector(".warning-actions:empty")?.remove()

        card.classList.add("warning-clickable")
        card.tabIndex = 0
        card.addEventListener("click", (e) => {
            if (!e.target.closest(".warning-actions")) showMe.click()
        })
        card.addEventListener("keydown", (e) => {
            if (e.target !== card || (e.key !== "Enter" && e.key !== " ")) return
            e.preventDefault()
            showMe.click()
        })
    }

    showWarningCount(editWarnings.querySelectorAll(".warning").length, highestSeverityLevel)

    // the failures of a calculation come without a route
    const canFinish = highestSeverityLevel === SEVERITY_LOW && data.relationCheck !== "pending"
    setFinishButtons({ canFinish })

    // The summary stays open through changes made while it is shown, as long
    // as the route can still be finished: only the edit view shows what
    // keeps it from being finished. While the other relations of split ways
    // are being checked, the summary waits for the result.
    if (currentView() === "submit" && !canFinish && data.relationCheck !== "pending") switchView("edit")

    // after signing in to upload: straight on to the summary, if the route
    // allows (kept while the relations of split ways are being checked)
    if (data.relationCheck !== "pending") {
        const submitWanted = takeSubmitWish()
        if (canFinish && submitWanted) switchView("submit")
    }
}

// A calculation that takes longer than this gets a notice with a button to
// stop it. Most take a few milliseconds; one of a tangled set of ways can
// take longer than anyone would wait.
const ROUTE_PROGRESS_DELAY = 1000 // milliseconds

let routeProgressTimer = null

const showRouteProgress = (pending) => {
    clearTimeout(routeProgressTimer)
    routeProgressTimer = null
    editRouteProgress.classList.add("d-none")
    if (pending) routeProgressTimer = setTimeout(() => editRouteProgress.classList.remove("d-none"), ROUTE_PROGRESS_DELAY)
}

editRouteProgress.querySelector("button").onclick = () => routeQueue.cancel()

// A route was calculated, or could not be, or the one there was has gone
// because something changed. Only a route of what is on the screen can be
// finished and uploaded.
session.on("route", ({ route, error, pending }) => {
    showRouteProgress(pending)

    if (error?.code === ERROR_ROUTE_CANCELLED) {
        processRouteWarnings({
            warnings: [
                {
                    severity: SEVERITY_HIGH,
                    code: "calculation_cancelled",
                    message: "Route calculation was cancelled. Change the route, or undo the last change, to calculate it again.",
                    extra: [],
                },
            ],
        })
    } else if (error) {
        console.error(error)
        processRouteWarnings({
            warnings: [{ severity: SEVERITY_HIGH, code: "calculation_failed", message: `Route calculation failed: ${describeError(error)}`, extra: [] }],
        })
    } else if (route) processRouteWarnings(route)
    else {
        // a route on its way keeps the summary open (see processRouteWarnings);
        // without one coming, there is nothing to sum up
        if (currentView() === "submit" && !pending) switchView("edit")
        setFinishButtons({ canFinish: false })

        // the warnings shown are about the route that has gone
        for (const button of editWarnings.querySelectorAll("button")) button.disabled = true
    }
})

// --- the buttons ---

editBackBtn.onclick = () => session.clear()

// Drops the changes and loads the relation again, as it is on OpenStreetMap
// now, with freshly downloaded map data.
const startOver = () => {
    if (session.relationId === null) return
    if (session.edited && !confirm("Discard your changes to this relation and load it as it is on OpenStreetMap?")) return

    const id = session.relationId
    removeDraft(id)
    session.clear()
    loadRelation(id, { restoreDraft: false })
}

editStartOverBtn.onclick = startOver

// The refresh button turns into a spinner while the map data downloads.
const refreshTip = editRefreshBtn.dataset.tip
const showRefreshing = (busy) => {
    editRefreshBtn.querySelector(".icon").classList.toggle("d-none", busy)
    editRefreshBtn.querySelector(".spinner-border").classList.toggle("d-none", !busy)
    editRefreshBtn.dataset.tip = busy ? "Refreshing the map data…" : refreshTip
}

// Downloads the map data again (the same cells) and keeps the changes and
// what can be undone: to pick up what was changed on OpenStreetMap in the
// meantime, as after a conflict on upload.
editRefreshBtn.onclick = () => {
    const buttons = [editBackBtn, editStartOverBtn, editRefreshBtn]
    for (const button of buttons) button.disabled = true
    showRefreshing(true)

    refreshMapData()
        .catch((error) => {
            console.error(error)
            showMessage("danger", "Refreshing the map data failed", escapeHtml(describeError(error)))
        })
        .finally(() => {
            showRefreshing(false)
            for (const button of buttons) button.disabled = false
            // discarding is only possible with changes
            editStartOverBtn.disabled = !session.edited
        })
}

editSubmitBtn.onclick = () => switchView("submit")
