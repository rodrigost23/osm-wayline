// The stops of the route, in the first tab of the edit view, checked off one by
// one to verify them against the map, with the relation's members that the route
// cannot use in their places among them.
import { render } from "preact"
import { cancelPick, currentPick, entryExitChoiceOf, onPickChange, showCheckedStops, startPairing, startReplacingMember, stopMenuFor } from "./busStopsLayer.ts"
import type { Picking } from "./busStopsLayer.ts"
import { entryExitText } from "./stopPopup.ts"
import { openListMenu } from "./listMenu.ts"
import { collectionKey, stopKeys, stopKindOf } from "./core/stops.ts"
import { removeMemberEntry } from "./core/history.ts"
import { escapeHtml, memberRowText, stopTitle, styleStopName } from "./core/text.ts"
import { stopMarks } from "./core/problems.ts"
import type { Mark } from "./core/problems.ts"
import { bestOf, typedId } from "./engine/stops.ts"
import { pinPlacer } from "./core/visibility.ts"
import { SEVERITY_HIGH, WARNING_MEMBER_NOT_FOUND, WARNING_MEMBER_WRONG_ROLE } from "./engine/codes.ts"
import { isAnyInView, showOnMap, slideTo } from "./map.ts"
import { session } from "./session.ts"
import { currentView, onViewShown } from "./views.ts"
import type { Route, Warning } from "./core/session.ts"
import type { StopCollection, StopElement } from "./core/stops.ts"
import type { UnmatchedMember } from "./engine/stops.ts"
import { byId } from "./elements.ts"
import { Icon } from "./ui/Icon.tsx"
import { ListRow } from "./ui/ListRow.tsx"

const routeSummary = byId("route-summary", HTMLElement)
// what scrolls with the list: the edit view, below its heading and its tabs
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const summaryScroller = document.querySelector("#view-edit .view-scroll") as HTMLElement

// The stops the user has checked off, by their place on the route: the key of
// the collection and which time the route passes it ("node,1#0"), as a route
// can pass a stop twice. Kept by stop rather than by place in the list, so the
// checks survive stops added or removed while the summary is open, and going
// back to the edit view; kept only while the relation is open, not in drafts.
let checked = new Set<string>()

// The stops that came into the list while it was there (added on the map, in
// the summary or in the edit view, or put back with undo), by the same keys:
// marked until they are checked off, so that they can be found in it.
let marked = new Set<string>()

// A stop at its place on the route, with the key of that place (see checked).
type Place = { key: string; collection: StopCollection }

// A member the route cannot use as it is. after: the typed id of the stop on the
// route that the relation lists before it, or null.
type MemberProblemRow = { member: UnmatchedMember; after: string | null }

// What the list shows: the stops, what the warnings say of each, how many of
// them the route reaches, and the members it cannot use. null before the first.
type Shown = { places: Place[]; marks: Mark[][]; reachedCount: number; problems: MemberProblemRow[] }
let shown: Shown | null = null
// what it was built from, to leave it alone when a new route has the same stops
// (the other relations of split ways checked, a way changed elsewhere)
let shownSignature: string | null = null

// The stops that left the list while the route had errors, by the same keys. Such a route can be
// cut short, by a missing way, and leave out the stops after the gap; they keep their checks and
// marks, and are not new when the gap is mended. A route without errors settles the list.
let heldKeys = new Set<string>()

// Whether stops can be checked off: not while the route has errors, as it may be cut short and
// its list of stops is not the route's yet.
let ticking = true

const placesOf = (busStops: StopCollection[]): Place[] => {
    const passes = new Map<string | null, number>()
    return busStops.map((collection) => {
        const key = collectionKey(collection)
        const pass = passes.get(key) ?? 0
        passes.set(key, pass + 1)
        return { key: `${key}#${pass}`, collection }
    })
}

// The members the route cannot use as they are, from its warnings (see
// engine/codes.ts, WARNING_MEMBER_NOT_FOUND), with what the query found out
// about each: name, place, what it is.
const memberProblemsOf = (warnings: Warning[]): MemberProblemRow[] =>
    warnings.flatMap((warning): MemberProblemRow[] => {
        if (warning["code"] !== WARNING_MEMBER_NOT_FOUND && warning["code"] !== WARNING_MEMBER_WRONG_ROLE) return []
        // the session does not type its warnings: what is read is checked
        const listed: { type?: unknown; id?: unknown; role?: unknown } | undefined = Array.isArray(warning["members"]) ? warning["members"][0] : undefined
        if (!listed || typeof listed.type !== "string" || typeof listed.id !== "number" || typeof listed.role !== "string") return []
        const key = `${listed.type}/${listed.id}`
        const found = session.unmatchedMembers.find((member) => member.key === key)
        const reason = warning["code"] === WARNING_MEMBER_WRONG_ROLE ? "wrong_role" : "not_found"
        const member: UnmatchedMember = found ?? {
            key,
            type: listed.type,
            id: listed.id,
            role: listed.role,
            reason,
            kind: /^stop(_|$)/.test(listed.role) ? "stop_position" : "platform",
            latLng: null,
            name: "",
            description: "",
        }
        const after = warning["after"]
        return [{ member, after: typeof after === "string" ? after : null }]
    })

// --- a row of the list ---

// What the row a pick started from says while it waits, with the way to cancel it.
const RowPick = ({ wanted }: { wanted: Picking["wanted"] }) => (
    <span class="row-pick">
        <span>Picking {wanted === "stop" ? "stop position" : "platform"}…</span>
        <button
            type="button"
            class="row-pick-cancel"
            onClick={(e) => {
                e.stopPropagation()
                cancelPick()
            }}
        >
            Cancel
        </button>
    </span>
)

// Which of the stop's parts it has, stop position first as in the design; one it
// lacks is shown dimmed, so that the columns line up. onPick: starts a pairing
// for the missing element. waiting: that pairing is under way.
const Badge = ({ element, letter, kind, title, missing, onPick, waiting }: { element: StopElement | null | undefined; letter: string; kind: string; title: string; missing: string; onPick?: () => void; waiting?: boolean }) => {
    // what the user added is not on OpenStreetMap yet (its id is negative)
    if (element && Number(element.id) < 0)
        return (
            <span class={`stop-badge stop-info-${kind} stop-badge-new`} title={`New ${kind === "platform" ? "platform" : "stop position"}, added when you upload`}>
                {letter}
            </span>
        )
    if (element)
        return (
            <a class={`stop-badge stop-info-${kind}`} title={title} href={`https://www.openstreetmap.org/${encodeURIComponent(element.type)}/${encodeURIComponent(element.id)}`} target="_blank" rel="noopener">
                {letter}
            </a>
        )
    const className = `stop-badge stop-badge-missing${waiting ? " stop-badge-picking" : ""}`
    if (!onPick)
        return (
            <span class={className} title={missing}>
                {letter}
            </span>
        )
    return (
        <button
            type="button"
            class={className}
            title={`${missing} · Click to pair on map`}
            onClick={(e) => {
                e.stopPropagation()
                onPick()
            }}
        >
            {letter}
        </button>
    )
}

// The mark after the name of a stop where passengers only get on or only get off, as the design has
// it: a login or logout icon (none when they both get on and off).
const EntryExitMark = ({ collection }: { collection: StopCollection }) => {
    const choice = entryExitChoiceOf(collection)
    if (choice !== "entry_only" && choice !== "exit_only") return null
    return (
        <span class="stop-role" title={entryExitText(choice)}>
            <Icon name={choice === "entry_only" ? "login" : "logout"} />
        </span>
    )
}

const loadedStops = () => {
    const loaded = session.loaded()
    if (!loaded) throw new Error("A stop of the route is shown, but no relation is loaded")
    return loaded.stops
}

const Stop = ({ shown, index, picking }: { shown: Shown; index: number; picking: Picking | null }) => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const { key, collection } = shown.places[index]!
    const why = shown.marks[index] ?? []
    const unreached = index >= shown.reachedCount
    const isChecked = checked.has(key)
    const source = picking !== null && "element" in picking && stopKeys(collection).includes(picking.element)
    const locked = picking !== null && !source
    const { name, unnamed, ref, differences } = stopTitle(collection)

    // the stop area, as a relation to link to: the platform's, else the stop position's
    const area = collection.platform?.stopArea ?? collection.stop?.stopArea ?? null

    // Checking a stop that is not checked checks it off, and every stop before
    // it; the checks after it stay, as a stop added while checking comes in
    // between them. Clicking one that is checked takes its check off, and only
    // its own.
    const check = (e: MouseEvent) => {
        e.stopPropagation()
        if (checked.has(key)) checked = new Set([...checked].filter((other) => other !== key))
        else checked = new Set([...checked, ...shown.places.slice(0, index + 1).map((place) => place.key)])

        // a marked stop checked off is no longer marked
        marked = new Set([...marked].filter((other) => !checked.has(other)))
        renderList()
        showCheckedOnMap()
    }
    // where its pin is, placed among all the stops as on the map
    const placeOnMap = () => pinPlacer(loadedStops())(collection)
    // the badge of a missing platform or stop position waits for one, with the map on the stop
    const pair = () => {
        const latLng = placeOnMap()
        if (!isAnyInView([latLng])) slideTo(latLng, 17)
        startPairing(collection)
    }
    // Clicking anywhere else on the stop (but its links) moves the map to it.
    const show = (e: MouseEvent) => {
        e.stopPropagation()
        if (!(e.target instanceof Element && e.target.closest("a"))) slideTo(placeOnMap(), 17)
    }
    // the stop's menu, where the row was right-clicked: the same options as on the map
    const openMenu = (e: MouseEvent) => {
        e.preventDefault()
        e.stopPropagation()
        const sessionIndex = (session.stops ?? []).findIndex((other) => collectionKey(other) === collectionKey(collection))
        if (sessionIndex === -1) return
        const menu = stopMenuFor(sessionIndex)
        if (menu) openListMenu(menu, e.clientX, e.clientY)
    }

    // the spine of the route runs through the numbers: not above the first, nor under the last
    const className = [
        "route-summary-item",
        index === 0 && "route-summary-item-first",
        index === shown.places.length - 1 && "route-summary-item-last",
        unreached && "route-summary-item-unreached",
        isChecked && "route-summary-item-checked",
        marked.has(key) && "route-summary-item-new",
        source && "pick-source",
        locked && "pick-locked",
    ]
        .filter(Boolean)
        .join(" ")

    return (
        <ListRow
            class={className}
            tone={why.some((mark) => mark.tone === "error") ? "error" : why.length > 0 ? "warning" : undefined}
            data-codes={why.map((mark) => mark.code).join(" ")}
            title={unreached ? "Not reached by the route" : undefined}
            inert={locked}
            onClick={show}
            onContextMenu={openMenu}
            lead={
                <button
                    type="button"
                    class="stop-icon"
                    disabled={!ticking}
                    title={!ticking ? "Fix the route's errors to check off stops" : isChecked ? "Take the check off" : "Check off, with the stops before it"}
                    aria-pressed={isChecked}
                    aria-label={`Stop ${index + 1}, ${isChecked ? "checked off" : "not checked off"}`}
                    inert={source}
                    onClick={check}
                >
                    <span class="stop-number">{index + 1}</span>
                    <Icon name="check" />
                </button>
            }
            end={
                <span class="stop-info" inert={source}>
                    <Badge element={collection.stop} letter="S" kind="stop" title="This stop has a stopping position" missing="No stopping position" onPick={pair} waiting={source && picking.wanted === "stop"} />
                    <Badge element={collection.platform} letter="P" kind="platform" title="This stop has a platform" missing="No platform" onPick={pair} waiting={source && picking.wanted === "platform"} />
                    <Badge element={area === null ? null : { type: "relation", id: area }} letter="A" kind="area" title="This stop is in a stop area" missing="No stop area" />
                </span>
            }
            below={source && <RowPick wanted={picking.wanted} />}
        >
            <span class="list-row-title stop-name">
                {name ? <span dangerouslySetInnerHTML={{ __html: styleStopName(escapeHtml(name)) }} /> : <span class="stop-unnamed">{unnamed}</span>}
                {ref && <span class="stop-ref">{ref}</span>}
                <EntryExitMark collection={collection} />
            </span>
            {differences.map((difference) => (
                <span class="list-row-sub stop-difference" key={difference}>
                    {difference}
                </span>
            ))}
            {why.map((mark) => (
                <span class={`row-note row-note-${mark.tone}`} key={mark.note}>
                    <Icon name={mark.tone} />
                    {mark.note}
                </span>
            ))}
        </ListRow>
    )
}

// A member of the relation that the route cannot use as it is, after the design's
// stop list: a red "!" on the spine, what is wrong with it, a button to zoom to
// where it was when that is known, and Replace and Remove.
const Member = ({ member, picking }: { member: UnmatchedMember; picking: Picking | null }) => {
    const source = picking !== null && "member" in picking && picking.member === member.key
    const locked = picking !== null && !source
    const { name, detail } = memberRowText(member)
    const { latLng } = member

    return (
        <ListRow
            class={["member-row", source && "pick-source", locked && "pick-locked"].filter(Boolean).join(" ")}
            data-member={member.key}
            inert={locked}
            lead={
                <span class="member-row-mark" title="Member the route cannot use">
                    !
                </span>
            }
            end={
                latLng && (
                    <button type="button" class="btn member-row-zoom" aria-label="Zoom to last known position" title="Zoom to last known position" onClick={() => showOnMap(latLng, 19)}>
                        <Icon name="my_location" />
                    </button>
                )
            }
        >
            <span class="list-row-title">{name}</span>
            <span class="list-row-sub">{detail}</span>
            <span class="member-row-actions">
                {source ? (
                    <RowPick wanted={picking.wanted} />
                ) : (
                    <>
                        <button type="button" class="btn btn-sm btn-outline-secondary member-row-replace" onClick={() => startReplacingMember(member)}>
                            Replace
                        </button>
                        <button type="button" class="btn btn-sm btn-danger member-row-remove" onClick={() => session.commit(removeMemberEntry(`Remove ${member.key}`, member.key, session))}>
                            Remove
                        </button>
                    </>
                )}
            </span>
        </ListRow>
    )
}

// --- the list ---

// Each member the route cannot use goes after the stop on the route that the
// relation lists before it, or at the top; several after one stop keep their
// order.
const rowsOf = (shown: Shown, picking: Picking | null) => {
    const holds = (collection: StopCollection, key: string): boolean => [collection.platform, collection.stop].some((element) => element && `${element.type}/${element.id}` === key)
    const membersAfter = (index: number) =>
        shown.problems
            .filter(({ after }) => (after === null ? -1 : shown.places.findIndex(({ collection }) => holds(collection, after))) === index)
            .map(({ member }) => <Member key={`member:${member.key}`} member={member} picking={picking} />)

    return [...membersAfter(-1), ...shown.places.flatMap(({ key }, index) => [<Stop key={key} shown={shown} index={index} picking={picking} />, ...membersAfter(index)])]
}

const renderList = (): void => render(shown && <>{rowsOf(shown, currentPick())}</>, routeSummary)

// The red row of a member in the list, to bring it into view and focus its
// Replace button (see the member warnings in editView.tsx).
export const focusMemberRow = (key: string): void => {
    const row = [...routeSummary.querySelectorAll<HTMLElement>(".member-row")].find((element) => element.dataset["member"] === key)
    if (!row) return
    reveal(row)
    row.querySelector<HTMLElement>(".member-row-replace")?.focus()
}

// Brings into view the first stop that a warning of the given code marks.
export const revealStopRow = (code: string): void => reveal(routeSummary.querySelector<HTMLElement>(`.route-summary-item[data-codes~="${code}"]`))

// blocked: whether the route has errors, so that its stops may not be all the route's stops
const processRouteStops = (data: Route, blocked: boolean): void => {
    // the vehicle of the route, as on the map pins
    const stopKind = stopKindOf(session.tags)

    // While the route has errors the relation's stops that it does not reach are listed too, after
    // those it does, so that a gap does not leave the list empty. They are not on the route.
    // TODO(ts-migration): cast to StopCollection[], not checked
    const unreached: StopCollection[] = blocked ? ((data["unreachedStops"] ?? []) as StopCollection[]) : []
    // TODO(ts-migration): cast to StopCollection[], not checked
    const listed = [...(data.busStops as StopCollection[]), ...unreached]

    const places = placesOf(listed)
    const keys = places.map(({ key }) => key)
    const problems = memberProblemsOf(data.warnings)
    const choices = listed.map((collection) => entryExitChoiceOf(collection) ?? "").join(",")
    // what the warnings say of each stop, named by the element it is known by
    // TODO(ts-migration): cast to Parameters<typeof stopMarks>[0], not checked
    const marks = stopMarks(data.warnings as unknown as Parameters<typeof stopMarks>[0])
    // TODO(ts-migration): core's stop types and the engine's disagree (ids are numbers in one, text in the other), so they are cast
    const marksOf = listed.map((collection) => marks.get(typedId(bestOf(collection as never))) ?? [])
    const markedCodes = marksOf.map((of) => of.map((mark) => mark.code).join(" ")).join(",")
    const signature = `${stopKind}|${blocked}|${keys.join("|")}|${choices}|${markedCodes}|${problems.map((problem) => `${problem.member.key}@${problem.after}`).join("|")}`
    if (signature === shownSignature) return

    // a stop that was not in the list before, nor held, is marked
    const previousKeys = shown === null ? null : new Set(shown.places.map(({ key }) => key))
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
        const listedKeys = new Set(keys)
        heldKeys = new Set([...heldKeys, ...(previousKeys ?? [])].filter((key) => !listedKeys.has(key)))
        marked = new Set([...marked, ...added])
    }

    shown = { places, marks: marksOf, reachedCount: data.busStops.length, problems }
    shownSignature = signature
    renderList()
    showCheckedOnMap()

    // a stop just added in the summary is brought into view
    const [firstAdded] = added
    if (firstAdded !== undefined) reveal(itemAt(keys.indexOf(firstAdded)))
}

const forgetChecks = () => {
    checked = new Set()
    marked = new Set()
    shown = null
    shownSignature = null
    heldKeys = new Set()
    ticking = true
    renderList()
    showCheckedOnMap()
}

// --- a pick on the map ---

// While a pick waits, the panel is locked but for the row it started from, which says what it
// waits for and can cancel it. The list is shown, with that row in view.
const PANEL_PARTS = "#view-edit > header, #edit-notices, #view-edit .view-tabs, #view-edit .view-footer, #view-submit > header, #view-submit .body, #view-submit .view-footer"

onPickChange((picking) => {
    for (const element of document.querySelectorAll(PANEL_PARTS)) {
        element.classList.toggle("pick-locked", picking !== null)
        element.toggleAttribute("inert", picking !== null)
    }
    renderList()
    if (!picking || currentView() !== "edit") return
    document.getElementById("edit-tab-stops")?.click()
    reveal(routeSummary.querySelector<HTMLElement>(".pick-source"))
})

const itemAt = (index: number): HTMLElement | null => routeSummary.querySelectorAll<HTMLElement>(".route-summary-item")[index] ?? null

// While a relation is open, the stops checked off have a ring on the map. A
// stop that the route passes twice has one when both are checked off.
const showCheckedOnMap = () => {
    if (currentView() === "load" || shown === null) {
        showCheckedStops(new Set())
        return
    }

    const { places } = shown
    const unchecked = new Set(places.filter(({ key }) => !checked.has(key)).map(({ collection }) => collectionKey(collection)))
    const done = places.map(({ collection }) => collection).filter((collection) => !unchecked.has(collectionKey(collection)))
    showCheckedStops(new Set(done.flatMap(stopKeys)))
}

// Shows an item of the list: the list is scrolled only when the item is out
// of view, and then to put it in the middle, with the stops around it. Only
// while the list is shown: a hidden one has no size.
const reveal = (item: HTMLElement | null): void => {
    if (!item || item.offsetParent === null) return
    const scroller = summaryScroller
    const top = item.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
    const bottom = top + item.offsetHeight
    const inView = top >= scroller.scrollTop && bottom <= scroller.scrollTop + scroller.clientHeight

    if (!inView) scroller.scrollTop = (top + bottom) / 2 - scroller.clientHeight / 2
}

// Back in the stops, they are where they were left (see views.ts), with the
// first stop that is not checked off, where checking goes on, in view.
export const revealNextStop = (): void => {
    if (shown === null) return
    const next = shown.places.findIndex(({ key }) => !checked.has(key))
    if (next !== -1) reveal(itemAt(next))
}

onViewShown((name: string) => {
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
    if (route) processRouteStops(route, route.warnings.some((warning) => warning.severity === SEVERITY_HIGH))
})

// another relation, or this one loaded again as it is on OpenStreetMap, starts
// with nothing checked; refreshing the map data keeps the checks
session.on("load", ({ merge }) => {
    if (!merge) forgetChecks()
})
session.on("clear", forgetChecks)
