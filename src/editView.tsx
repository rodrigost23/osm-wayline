// The edit view: what the editor says about the relation that is open (the
// age of the data, unsaved changes, the warnings about the route), and the
// buttons to leave it, start over, refresh and finish. Its tags are in
// tagEditor.ts.
import { render } from "preact"
import type { ComponentChildren } from "preact"
import { confirmDialog } from "./confirmBox.ts"
import { describeError } from "./engineClient.ts"
import type { Draft } from "./core/drafts.ts"
import { removeDraft } from "./core/drafts.ts"
import { endpointEntry, waysEntry } from "./core/history.ts"
import { describeDataAge, escapeHtml, formatSavedAt, gapDetail, hiddenMembers } from "./core/text.ts"
import { problemTabOf } from "./core/problems.ts"
import type { CallError, QueryResult, Route } from "./core/session.ts"
import { pinPlacer } from "./core/visibility.ts"
import {
    ERROR_ROUTE_CANCELLED,
    SEVERITY_HIGH,
    SEVERITY_LOW,
    SEVERITY_UNCHANGED,
    WARNING_DOUBLED_BACK,
    WARNING_MEMBER_NOT_FOUND,
    WARNING_MEMBER_WRONG_ROLE,
    WARNING_MEMBERS_NOT_LOADED,
    WARNING_RELATION_INVALID,
    WARNING_RELATION_NOT_UPDATED,
    WARNING_ROUTE_GAP,
    WARNING_STOPS_FAR_AWAY,
    WARNING_STOPS_NOT_REACHED,
    WARNING_TURN_RESTRICTION_AVOIDED,
    WARNING_TURN_RESTRICTION_BROKEN,
    WARNING_UNCHANGED,
    WARNING_WAYS_AFTER_END,
    WARNING_WAYS_BEFORE_START,
    WARNING_WAYS_NOT_USED,
} from "./engine/codes.ts"
import { bestOf, typedId } from "./engine/stops.ts"
import type { Warning } from "./engine/warnings.ts"
import { onDraftChangedElsewhere, onDraftSaveFailure, saveCurrentDraft } from "./draftSaver.ts"
import { loadRelation } from "./loadView.ts"
import { showAllOnMap, showOnMap } from "./map.ts"
import { showMessage } from "./messageBox.ts"
import { refreshMapData, routeQueue } from "./queues.ts"
import { session } from "./session.ts"
import { focusMemberRow, revealNextStop } from "./submitView.ts"
import { Alert } from "./ui/Alert.tsx"
import type { AlertProps, Tone } from "./ui/Alert.tsx"
import { currentView, switchView, takeSubmitWish } from "./views.ts"
import { byId } from "./elements.ts"
import { revealGapRow, revealUnusedRows } from "./waysList.ts"

// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const editBackBtn = document.querySelector("#view-edit .btn-back") as HTMLButtonElement
// in the bar of the changes over the map (undoButtons.ts keeps it disabled while there are none)
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const editStartOverBtn = document.querySelector("#changes-bar .btn-start-over") as HTMLButtonElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const editRefreshBtn = document.querySelector("#view-edit .btn-refresh") as HTMLButtonElement
const editWarnings = byId("edit-warnings", HTMLElement)
const editRouteProgress = byId("edit-route-progress", HTMLElement)
const editNotices = byId("edit-notices", HTMLElement)
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const editFinish = document.querySelector("#view-edit .edit-finish") as HTMLElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const editSubmitBtn = editFinish.querySelector(".btn-next") as HTMLButtonElement

// Reviewing (on to the summary and the upload) needs a route without high
// warnings. The .osc file is downloaded from the summary.
const reviewLabel = editSubmitBtn.textContent

// unchangedTitle: the warning that there is nothing to upload, which the button says itself
const setFinishButtons = ({ canFinish, unchangedTitle }: { canFinish: boolean; unchangedTitle?: string | undefined }) => {
    editSubmitBtn.disabled = !canFinish
    editSubmitBtn.textContent = unchangedTitle ?? reviewLabel
}

// --- the notices over the tabs ---

// about the changes that are kept in this browser, and about the age of the map data
let draftNotice: { tone: Tone; text: string; discardButton: boolean } | null = null
let dataAge: { text: string; stale: boolean } | null = null

const renderNotices = () =>
    render(
        <>
            {draftNotice && (
                <Alert
                    inset
                    id="edit-draft-notice"
                    tone={draftNotice.tone}
                    actions={
                        draftNotice.discardButton && (
                            <button class="btn btn-sm" onClick={() => startOver()}>
                                Discard my changes
                            </button>
                        )
                    }>
                    {draftNotice.text}
                </Alert>
            )}
            {/* data that is fresh enough is nothing to tell about: its age is filled in, but not shown */}
            <Alert inset id="edit-data-age" tone="warning" hidden={!dataAge?.stale}>
                {dataAge?.text}
            </Alert>
        </>,
        editNotices,
    )

// --- unsaved changes ---

const showDraftNotice = (tone: Tone, text: string, { discardButton = false }: { discardButton?: boolean } = {}) => {
    draftNotice = { tone, text, discardButton }
    renderNotices()
}

const hideDraftNotice = () => {
    draftNotice = null
    renderNotices()
}

const showRestoredNotice = (draft: Pick<Draft, "savedAt" | "relationVersion">, currentVersion: number | null | undefined) => {
    const when = formatSavedAt(draft.savedAt)
    const changed = draft.relationVersion != null && currentVersion != null && draft.relationVersion !== currentVersion

    if (changed)
        showDraftNotice(
            "warning",
            `Restored your unsaved changes from ${when}. The relation has been changed on OpenStreetMap since then (version ${draft.relationVersion} → ${currentVersion}). Uploading replaces its ways, its stops and the tags you changed with yours, so check them against the current version first.`,
            { discardButton: true },
        )
    else showDraftNotice("info",`Restored your unsaved changes from ${when}.`, { discardButton: true })
}

onDraftChangedElsewhere(({ removed }: { removed: boolean }) =>
    showDraftNotice(
        "warning",
        removed
            ? "This relation's changes were uploaded or discarded in another tab or window. Your changes here are kept while this page is open, and saved again with your next change."
            : "This relation is also being edited in another tab or window. Each saves its changes over the other's, so only the last one changed is kept: carry on in one of them only.",
    ),
)

onDraftSaveFailure(() => {
    saveFailed = true
    showDraftStatus()
    showDraftNotice(
        "warning",
        "Your changes could not be saved in this browser (its storage is full or turned off), so they will be lost if this page is closed.",
    )
})

// The dot in the changes bar says whether the changes are kept in this browser: nobody has to
// sign in to start editing. Green when they are, amber when the browser would not keep them.
const draftStatus = byId("draft-status", HTMLElement)
const SAVED_TIP = "Saved in this browser: your changes are still here if you reload the page"
const NOT_SAVED_TIP = "Not saved: this browser would not keep your changes, so reloading the page loses them"
let saveFailed = false

function showDraftStatus() {
    draftStatus.classList.toggle("d-none", !session.edited && !saveFailed)
    draftStatus.classList.toggle("changes-bar-save-failed", saveFailed)
    const tip = saveFailed ? NOT_SAVED_TIP : SAVED_TIP
    draftStatus.dataset["tip"] = tip
    draftStatus.setAttribute("aria-label", tip)
}

for (const event of ["edit", "load"] as const) session.on(event, showDraftStatus)
session.on("clear", () => {
    saveFailed = false
    showDraftStatus()
})

// --- the relation ---

// A query result was taken in by the session (with a draft, when one was restored).
session.on("load", ({ data, draft }) => {
    processDataAge(data)
    switchView("edit")

    // TODO(ts-migration): the load event gives a new draft, which has no savedAt, so it is cast
    if (draft) showRestoredNotice(draft as Draft, data.relationVersion)

    // the download history may have grown
    saveCurrentDraft()
})

session.on("clear", hideDraftNotice)

// A warning when the downloaded data is old (see describeDataAge).
const processDataAge = (data: QueryResult) => {
    // TODO(ts-migration): the query result type does not declare the data age fields, so it is cast
    dataAge = describeDataAge(data as Parameters<typeof describeDataAge>[0], Date.now())
    renderNotices()
}

// --- the tabs ---

// The stops, the ways and the tags are the tabs of the view. The warnings of the route
// are at the top of the stops, which they are mostly about.
const tabs = [...document.querySelectorAll<HTMLElement>("#view-edit .view-tab")]

const selectTab = (selected: HTMLElement, { focus = false }: { focus?: boolean } = {}) => {
    for (const tab of tabs) {
        const on = tab === selected
        tab.setAttribute("aria-selected", String(on))
        tab.tabIndex = on ? 0 : -1
        const panelId = tab.getAttribute("aria-controls")
        if (panelId === null) throw new Error(`the tab ${tab.id} names no panel`)
        byId(panelId, HTMLElement).classList.toggle("d-none", !on)
    }
    if (focus) selected.focus()
    // the list can only be scrolled to the next stop while it is shown
    if (selected === tabs[0]) revealNextStop()
}

for (const tab of tabs) tab.onclick = () => selectTab(tab)

// the arrow keys move between the tabs, as in any tab list
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
document.querySelector<HTMLElement>("#view-edit .view-tabs")!.addEventListener("keydown", (e) => {
    // TODO(ts-migration): cast to Record<string, number | undefined>, not checked
    const step = ({ ArrowRight: 1, ArrowLeft: -1 } as Record<string, number | undefined>)[e.key]
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    if (e.key === "Home" || e.key === "End") selectTab(tabs.at(e.key === "Home" ? 0 : -1)!, { focus: true })
    // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked; a value is asserted not to be null or undefined, not checked
    else if (step) selectTab(tabs[(tabs.indexOf(document.activeElement as HTMLElement) + step + tabs.length) % tabs.length]!, { focus: true })
    else return
    e.preventDefault()
})

// a relation that is closed or another that is opened starts at the stops
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
session.on("clear", () => selectTab(tabs[0]!))

// --- the route ---

// Takes ways off the route, except its first and last way: the unused ways
// of a warning.
const removeUnusedWays = (wayIds: (string | number)[]) => {
    // the warning comes with a route, which has a start and an end
    const loaded = session.loaded()
    const { startWay, stopWay } = session
    if (!loaded || !startWay || !stopWay) throw new Error("Unused ways are taken off the route, but it has no start or end")
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const pieces = wayIds.filter((wayId) => wayId !== startWay.id && wayId !== stopWay.id).map((wayId) => loaded.ways[wayId]!)
    session.commit(waysEntry(pieces.length === 1 ? "Deselect unused way" : `Deselect ${pieces.length} unused ways`, pieces, false))
}

// The tone of a warning's card, by its severity.
const TONES: Record<number, Tone> = { [SEVERITY_LOW]: "warning", [SEVERITY_HIGH]: "error", [SEVERITY_UNCHANGED]: "info" }

// Shows a loaded way at an OpenStreetMap zoom level; nothing when it is not loaded.
const showWay = (wayId: string | number, osmZoom: number) => {
    const loaded = session.loaded()
    if (!loaded) throw new Error(`Way ${wayId} is to be shown, but no relation is loaded`)
    const way = loaded.ways[wayId]
    if (way) showOnMap(way.midpoint, osmZoom)
}

// The number of errors on the Stops tab: the high-severity warnings about stops.
const stopsErrors = byId("edit-tab-stops-errors", HTMLElement)

// A warning about a member of the relation that the route cannot use (see stops.UnmatchedMember).
const isMemberProblem = (warning: Warning): boolean =>
    (warning.code === WARNING_MEMBER_NOT_FOUND || warning.code === WARNING_MEMBER_WRONG_ROLE) && warning.extra.length > 0

// The line under a gap's warning, about the two ways on either side of it.
const GapDetail = ({ wayIds }: { wayIds: Warning["extra"] }) => {
    const detail = gapDetail(wayIds)
    return detail ? <div class="warning-detail">{detail}</div> : null
}

// The members that are not loaded, each a link to it on OpenStreetMap with its role.
const MemberList = ({ members }: { members: Warning["members"] }) => (
    <ul class="warning-members">
        {hiddenMembers(members).map(({ name, role }) => (
            <li>
                <a href={`https://www.openstreetmap.org/${name}`} target="_blank" rel="noopener">
                    {name}
                </a>{" "}
                ({role})
            </li>
        ))}
    </ul>
)

// What a warning's card says and does, or null where it has no card of its own. A card that shows
// its part of the route is clicked to do so (onChoose). stale: the route it is about has gone, so
// its buttons are not to be used.
const cardOf = (warning: Warning, warnings: Warning[], stale: boolean): Omit<AlertProps, "tone"> | null => {
    const card = { title: warning.title, description: warning.description }
    const button = (label: ComponentChildren, style: string, onClick: () => void) => (
        <button class={`btn ${style}`} disabled={stale} onClick={onClick}>
            {label}
        </button>
    )
    const link = (style: string) => (
        <a class={`btn ${style}`} href={`https://www.openstreetmap.org/relation/${warning.extra[0]}`} target="_blank" rel="noopener">
            Open
        </a>
    )

    // there is nothing to upload: the button says so, in place of a card
    if (warning.code === WARNING_UNCHANGED) return null

    // The members the route cannot use: one card for each kind of problem, with how many there
    // are. It shows the first of them, whose red row in the stops is where the card goes.
    if (isMemberProblem(warning)) {
        const same = warnings.filter((other) => isMemberProblem(other) && other.code === warning.code)
        if (same[0] !== warning) return null

        const key = String(warning.extra[0])
        const onChoose = () => {
            const stopsTab = tabs[0]
            if (stopsTab) selectTab(stopsTab)
            focusMemberRow(key)
        }
        if (same.length === 1) return { ...card, onChoose }
        return warning.code === WARNING_MEMBER_NOT_FOUND
            ? { title: `${same.length} members are missing`, description: "The relation lists them, but they are not in the map data.", onChoose }
            : { ...card, title: `${same.length} members have the wrong role`, onChoose }
    }

    if (warning.code === WARNING_WAYS_NOT_USED)
        return {
            ...card,
            onChoose: () => {
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                showWay(warning.extra[0]!, 19)
                // and their rows among the ways
                selectTab(byId("edit-tab-ways", HTMLElement))
                revealUnusedRows()
            },
            actions: button(warning.extra.length === 1 ? "Deselect" : "Deselect all", "btn-outline-danger", () => removeUnusedWays(warning.extra)),
        }

    // the route likely ends (or starts) in the wrong place: extra[0] is where those ways lead,
    // which can be made the end (or the start)
    if (warning.code === WARNING_WAYS_AFTER_END || warning.code === WARNING_WAYS_BEFORE_START) {
        const atEnd = warning.code === WARNING_WAYS_AFTER_END
        const setThere = () => {
            const loaded = session.loaded()
            if (!loaded) throw new Error("The route is to end or start at a way, but no relation is loaded")
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const way = loaded.ways[warning.extra[0]!]
            if (!way) return
            if (atEnd) session.commit(endpointEntry("Set end", "stop", session.stopWay, way))
            else session.commit(endpointEntry("Set start", "start", session.startWay, way))
        }
        const label = (
            <>
                Set <b>{atEnd ? "END" : "START"}</b> there
            </>
        )
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        return { ...card, onChoose: () => showWay(warning.extra[0]!, 17), actions: button(label, "btn-outline-primary", setThere) }
    }

    // the two ways on either side, and where they are nearest each other
    if (warning.code === WARNING_ROUTE_GAP)
        return {
            ...card,
            children: <GapDetail wayIds={warning.extra} />,
            onChoose: () => {
                // both ends across the gap, close up but each in sight
                const ends = warning.ends ?? []
                if (ends.length > 0) showAllOnMap(ends, 18)
                else if (warning.at) showOnMap(warning.at, 19)
                // and its row among the ways
                selectTab(byId("edit-tab-ways", HTMLElement))
                revealGapRow(warning.extra)
            },
        }

    // the first of the ways
    if (warning.code === WARNING_DOUBLED_BACK && warning.extra.length > 0)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        return { ...card, onChoose: () => showWay(warning.extra[0]!, 17) }

    if ((warning.code === WARNING_STOPS_FAR_AWAY || warning.code === WARNING_STOPS_NOT_REACHED) && warning.extra.length > 0)
        return {
            ...card,
            onChoose: () => {
                // the warning names a stop by the element it is known by, with its type
                // ("node/104"), as a node and a way can have the same number
                const stopKey = warning.extra[0]
                const loaded = session.loaded()
                if (!loaded) throw new Error(`Stop ${stopKey} is to be shown, but no relation is loaded`)
                // TODO(ts-migration): core's stop types and the engine's disagree (ids are numbers in one, text in the other), so they are cast
                const stop = loaded.stops.find((c) => typedId(bestOf(c as never)) === stopKey)

                // where its pin is
                if (stop) showOnMap(pinPlacer(loaded.stops)(stop), 19)
            },
        }

    // the relation to fix or edit elsewhere
    if ((warning.code === WARNING_RELATION_INVALID || warning.code === WARNING_RELATION_NOT_UPDATED) && Number.isSafeInteger(warning.extra[0]))
        return { ...card, actions: link("btn-primary") }

    // where the turn is, and the restriction on OpenStreetMap
    if ((warning.code === WARNING_TURN_RESTRICTION_BROKEN || warning.code === WARNING_TURN_RESTRICTION_AVOIDED) && Number.isSafeInteger(warning.extra[0]))
        return {
            ...card,
            onChoose: () => {
                if (warning.at) showOnMap(warning.at, 19)
            },
            actions: link("btn-outline-primary"),
        }

    if (warning.code === WARNING_MEMBERS_NOT_LOADED) return { ...card, children: <MemberList members={warning.members} /> }

    return card
}

// the warnings shown, which stay while the route they are about is calculated again
let shownWarnings: RouteWarnings | null = null

const renderWarnings = (stale: boolean) => {
    if (!shownWarnings) return
    const { warnings, relationCheck, relationCheckError } = shownWarnings
    render(
        <>
            {warnings.map((warning, index) => {
                const card = cardOf(warning, warnings, stale)
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                return card && <Alert key={`${index}-${warning.code}`} tone={TONES[warning.severity]!} {...card} />
            })}
            {/* the other relations of the ways the route splits, checked after it */}
            {relationCheck === "pending" && <Alert tone="warning" title="Checking other relations" />}
            {relationCheck === "failed" && (
                <Alert tone="error" title="Other relations could not be checked" description={`${describeError(relationCheckError)}. Change the route to try again.`} />
            )}
        </>,
        editWarnings,
    )
}

const processRouteWarnings = (data: RouteWarnings) => {
    const errors = data.warnings.filter((warning) => warning.severity === SEVERITY_HIGH && problemTabOf(warning.code) === "stops").length
    stopsErrors.classList.toggle("d-none", errors === 0)
    stopsErrors.classList.toggle("view-tab-count-high", errors > 0)
    stopsErrors.textContent = String(errors)
    stopsErrors.title = errors === 1 ? "1 error" : `${errors} errors`
    stopsErrors.setAttribute("aria-label", stopsErrors.title)

    shownWarnings = data
    renderWarnings(false)

    let highestSeverityLevel = Math.max(0, ...data.warnings.map((warning) => warning.severity))
    if (data.relationCheck === "failed") highestSeverityLevel = Math.max(highestSeverityLevel, SEVERITY_HIGH)

    // the failures of a calculation come without a route
    const canFinish = highestSeverityLevel === SEVERITY_LOW && data.relationCheck !== "pending"
    setFinishButtons({ canFinish, unchangedTitle: data.warnings.find((warning) => warning.code === WARNING_UNCHANGED)?.title })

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

// What a list of warnings is drawn from: a route's, or one made here when
// there is no route.
type RouteWarnings = { warnings: Warning[]; relationCheck?: Route["relationCheck"]; relationCheckError?: CallError | undefined }

// A calculation that takes longer than this gets a notice with a button to
// stop it. Most take a few milliseconds; one of a tangled set of ways can
// take longer than anyone would wait.
const ROUTE_PROGRESS_DELAY = 1000 // milliseconds

let routeProgressTimer: ReturnType<typeof setTimeout> | undefined

const showRouteProgress = (pending: boolean) => {
    clearTimeout(routeProgressTimer)
    routeProgressTimer = undefined
    editRouteProgress.classList.add("d-none")
    if (pending) routeProgressTimer = setTimeout(() => editRouteProgress.classList.remove("d-none"), ROUTE_PROGRESS_DELAY)
}

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
editRouteProgress.querySelector("button")!.onclick = () => routeQueue.cancel()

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
                    title: "Route calculation was cancelled",
                    description: "Change the route, or undo the last change, to calculate it again.",
                    extra: [],
                },
            ],
        })
    } else if (error) {
        console.error(error)
        processRouteWarnings({
            warnings: [{ severity: SEVERITY_HIGH, code: "calculation_failed", title: "The route could not be calculated", description: describeError(error), extra: [] }],
        })
    // TODO(ts-migration): the session's warnings type is looser than the engine's, so it is cast
    } else if (route) processRouteWarnings(route as RouteWarnings)
    else {
        // a route on its way keeps the summary open (see processRouteWarnings);
        // without one coming, there is nothing to sum up
        if (currentView() === "submit" && !pending) switchView("edit")
        setFinishButtons({ canFinish: false })

        // the warnings shown are about the route that has gone
        renderWarnings(true)
    }
})

// --- the buttons ---

editBackBtn.onclick = () => session.clear()

// Drops the changes and loads the relation again, as it is on OpenStreetMap
// now, with freshly downloaded map data.
const startOver = async () => {
    if (session.relationId === null) return
    if (
        session.edited &&
        !(await confirmDialog({
            title: "Start over?",
            body: "Your changes to this relation will be discarded, and it will be loaded as it is on OpenStreetMap.",
            confirmLabel: "Discard and reload",
        }))
    )
        return
    // the question may have been open a while
    if (session.relationId === null) return

    const id = session.relationId
    removeDraft(id)
    session.clear()
    loadRelation(id, { restoreDraft: false })
}

editStartOverBtn.onclick = startOver

// The refresh button turns into a spinner while the map data downloads.
const refreshTip = editRefreshBtn.dataset["tip"]
const showRefreshing = (busy: boolean) => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editRefreshBtn.querySelector(".icon")!.classList.toggle("d-none", busy)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    editRefreshBtn.querySelector(".spinner-border")!.classList.toggle("d-none", !busy)
    editRefreshBtn.dataset["tip"] = busy ? "Refreshing the map data…" : refreshTip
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
