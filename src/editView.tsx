// The edit view: what the editor says about the relation that is open (the
// age of the data, unsaved changes, the warnings about the route), and the
// buttons to leave it, start over, refresh and finish. Its tags are in
// tagEditor.ts.
import { render } from "preact"
import { confirmDialog } from "./confirmBox.ts"
import { describeError } from "./engineClient.ts"
import type { Draft } from "./core/drafts.ts"
import { removeDraft } from "./core/drafts.ts"
import { removeMemberEntry, waysEntry } from "./core/history.ts"
import { describeDataAge, escapeHtml, formatSavedAt, hiddenMembers } from "./core/text.ts"
import { gapsTogether, problemTabOf, turnsTogether } from "./core/problems.ts"
import type { CallError, QueryResult, Route } from "./core/session.ts"
import { pinPlacer } from "./core/visibility.ts"
import {
    ERROR_ROUTE_CANCELLED,
    SEVERITY_HIGH,
    SEVERITY_LOW,
    WARNING_DOUBLED_BACK,
    WARNING_END_NOT_REACHED,
    WARNING_MEMBER_NOT_FOUND,
    WARNING_MEMBER_WRONG_ROLE,
    WARNING_MEMBERS_NOT_LOADED,
    WARNING_RELATION_INVALID,
    WARNING_RELATION_NOT_UPDATED,
    WARNING_ROUNDTRIP_VALUE,
    WARNING_ROUTE_GAP,
    WARNING_STOPS_FAR_AWAY,
    WARNING_STOPS_NOT_REACHED,
    WARNING_TAGS_REMOVED,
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
import { loadRelation } from "./loadView.tsx"
import { showAllOnMap, showOnMap } from "./map.ts"
import { showMessage } from "./messageBox.ts"
import { refreshMapData, routeQueue } from "./queues.ts"
import { session } from "./session.ts"
import { focusMemberRow, revealNextStop, revealStopRow } from "./stopList.tsx"
import { Alert } from "./ui/Alert.tsx"
import type { Tone } from "./ui/Alert.tsx"
import { Icon } from "./ui/Icon.tsx"
import { ProblemSummary } from "./ui/ProblemSummary.tsx"
import type { Problem } from "./ui/ProblemSummary.tsx"
import { RowButton } from "./ui/RowButton.tsx"
import { ListRow } from "./ui/ListRow.tsx"
import { currentView, switchView, takeSubmitWish } from "./views.ts"
import { byId } from "./elements.ts"
import { revealGapRow, revealWayRows } from "./waysList.tsx"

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

// The number of errors on the Stops tab: the high-severity warnings about stops.
const stopsErrors = byId("edit-tab-stops-errors", HTMLElement)

// A warning about a member of the relation that the route cannot use (see stops.UnmatchedMember).
const isMemberProblem = (warning: Warning): boolean =>
    (warning.code === WARNING_MEMBER_NOT_FOUND || warning.code === WARNING_MEMBER_WRONG_ROLE) && warning.extra.length > 0

// Shows ways on the map, all in sight, and their rows among the ways: those a warning of the
// given code marks, or without one those the route leaves out.
const showWays = (wayIds: (string | number)[], code?: string) => {
    const loaded = session.loaded()
    if (!loaded) throw new Error("Ways are to be shown, but no relation is loaded")
    const points = wayIds.flatMap((id) => loaded.ways[id]?.latLngs ?? [])
    if (points.length > 0) showAllOnMap(points, 18)
    selectTab(byId("edit-tab-ways", HTMLElement))
    revealWayRows(code)
}

// The same for stops, which a warning names by the element each is known by, with its type
// ("node/104"), as a node and a way can have the same number.
const showStops = (keys: (string | number)[], code: string) => {
    const loaded = session.loaded()
    if (!loaded) throw new Error("Stops are to be shown, but no relation is loaded")
    // where their pins are
    const placeOf = pinPlacer(loaded.stops)
    // TODO(ts-migration): core's stop types and the engine's disagree (ids are numbers in one, text in the other), so they are cast
    const points = loaded.stops.filter((c) => keys.includes(typedId(bestOf(c as never)))).map(placeOf)
    if (points.length > 0) showAllOnMap(points, 18)
    const stopsTab = tabs[0]
    if (stopsTab) selectTab(stopsTab)
    revealStopRow(code)
}

// The members of the relation that are neither a stop or platform nor a way of the route, in
// the Details tab: each with its role, and a button that takes it out of the relation.
const OtherMembers = ({ members, stale }: { members: Warning["members"]; stale: boolean }) => {
    const listed = hiddenMembers(members)
    if (listed.length === 0) return null
    return (
        <>
            <div class="section-label way-list-head">Other members</div>
            {listed.map(({ name, role }) => (
                <ListRow
                    class="way-row other-member"
                    key={name}
                    end={<RowButton label={`Remove ${name}`} disabled={stale} onClick={() => session.commit(removeMemberEntry(`Remove ${name}`, name, session))} />}
                >
                    <a class="list-row-sub way-row-id" href={`https://www.openstreetmap.org/${name}`} target="_blank" rel="noopener">
                        {name}
                    </a>
                    <span class="list-row-sub">{role}</span>
                </ListRow>
            ))}
        </>
    )
}

const editOtherMembers = byId("edit-other-members", HTMLElement)

const renderOtherMembers = (stale: boolean) => {
    const members = shownWarnings?.warnings.find((warning) => warning.code === WARNING_MEMBERS_NOT_LOADED)?.members
    render(<OtherMembers members={members} stale={stale} />, editOtherMembers)
}

// What a warning's line in the summary says and does, or null where it has no line of its own.
// stale: the route it is about has gone, so its buttons are not to be used.
const problemOf = (warning: Warning, warnings: Warning[], stale: boolean): Omit<Problem, "tone"> | null => {
    const card = { title: warning.title, description: warning.description }
    const link = () => (
        <a class="problem-action" href={`https://www.openstreetmap.org/relation/${warning.extra[0]}`} target="_blank" rel="noopener">
            Open
            <Icon name="open_in_new" />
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
            onChoose: () => showWays(warning.extra),
            actions: (
                <button type="button" class="problem-action" disabled={stale} onClick={() => removeUnusedWays(warning.extra)}>
                    {warning.extra.length === 1 ? "Deselect" : "Deselect all"}
                </button>
            ),
        }

    // the route likely ends (or starts) in the wrong place
    if (warning.code === WARNING_WAYS_AFTER_END || warning.code === WARNING_WAYS_BEFORE_START) return { ...card, onChoose: () => showWays(warning.extra, warning.code) }

    // Several gaps are one card, which shows them all, with the first one's row among the ways.
    // One gap has the two ways on either side of it, and shows where they are nearest each other.
    if (warning.code === WARNING_ROUTE_GAP) {
        const together = gapsTogether(warnings)
        if (together) {
            if (warnings.find((other) => other.code === WARNING_ROUTE_GAP) !== warning) return null
            return {
                title: together.title,
                onChoose: () => {
                    showAllOnMap(together.ends, 18)
                    selectTab(byId("edit-tab-ways", HTMLElement))
                    revealGapRow(together.first)
                },
            }
        }
        return {
            ...card,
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
    }

    if (warning.code === WARNING_DOUBLED_BACK && warning.extra.length > 0) return { ...card, onChoose: () => showWays(warning.extra, warning.code) }

    if (warning.code === WARNING_END_NOT_REACHED) return { ...card, onChoose: () => showWays(session.stopWay ? [session.stopWay.id] : [], warning.code) }

    if ((warning.code === WARNING_STOPS_FAR_AWAY || warning.code === WARNING_STOPS_NOT_REACHED) && warning.extra.length > 0)
        return { ...card, onChoose: () => showStops(warning.extra, warning.code) }

    // the relation to fix or edit elsewhere
    if ((warning.code === WARNING_RELATION_INVALID || warning.code === WARNING_RELATION_NOT_UPDATED) && Number.isSafeInteger(warning.extra[0]))
        return { ...card, actions: link() }

    // Turn restrictions are one line for each kind. One alone says which it is, and has a link to
    // it on OpenStreetMap.
    if (warning.code === WARNING_TURN_RESTRICTION_BROKEN || warning.code === WARNING_TURN_RESTRICTION_AVOIDED) {
        const together = turnsTogether(warnings, warning.code)
        if (!together || warnings.find((other) => other.code === warning.code) !== warning) return null
        const alone = warnings.filter((other) => other.code === warning.code).length === 1
        return {
            title: together.title,
            description: alone ? warning.description : undefined,
            onChoose: () => showWays(together.ways, warning.code),
            actions: alone && Number.isSafeInteger(warning.extra[0]) ? link() : undefined,
        }
    }

    // what they are about is in the Details tab
    if (warning.code === WARNING_MEMBERS_NOT_LOADED || warning.code === WARNING_ROUNDTRIP_VALUE || warning.code === WARNING_TAGS_REMOVED) return { ...card, onChoose: () => selectTab(byId("edit-tab-tags", HTMLElement)) }

    return card
}

// the warnings shown, which stay while the route they are about is calculated again
let shownWarnings: RouteWarnings | null = null

const renderWarnings = (stale: boolean) => {
    if (!shownWarnings) return
    renderOtherMembers(stale)
    const { warnings, relationCheck, relationCheckError } = shownWarnings
    const problems: Problem[] = warnings.flatMap((warning) => {
        const problem = problemOf(warning, warnings, stale)
        return problem ? [{ ...problem, tone: warning.severity === SEVERITY_HIGH ? "error" : "warning" }] : []
    })
    if (relationCheck === "failed")
        problems.push({ tone: "error", title: "Other relations could not be checked", description: `${describeError(relationCheckError)}. Change the route to try again.` })

    render(
        <>
            <ProblemSummary problems={problems} />
            {/* the other relations of the ways the route splits, checked after it */}
            {relationCheck === "pending" && <Alert tone="warning" title="Checking other relations" />}
        </>,
        editWarnings,
    )
}

// a relation that is closed takes its cards and its list of other members with it
session.on("clear", () => {
    shownWarnings = null
    render(null, editWarnings)
    render(null, editOtherMembers)
})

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
