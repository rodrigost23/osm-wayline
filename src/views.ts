// The panel over the map shows one of three views: load (pick a relation),
// edit (the editor's notices and warnings) and submit (the summary and the
// upload). Which one is shown is kept here; what is in them is in loadView.tsx,
// editView.tsx and submitView.ts.
import { colourBadge } from "./core/lineColour.ts"
import { session } from "./session.ts"

// The views of the panel, by the end of their element's id (view-NAME).
export type ViewName = "load" | "edit" | "submit"

const routeTitles = document.querySelectorAll<HTMLElement>(".view .title-route")
const relationIdElements = document.querySelectorAll<HTMLElement>(".view .relation-id")
const relationUrlElements = document.querySelectorAll<HTMLAnchorElement>(".view .relation-url")

let activeView: ViewName = "load"

export const currentView = (): ViewName => activeView

// Below its heading (and its bar of buttons), each view scrolls on its own
// (.view-scroll in style.css). A view that is hidden loses where it was
// scrolled to, so it is put back there when shown again, while the relation
// is open.
const scrollTops = new Map<ViewName, number>()

const scrollerOf = (name: ViewName) => document.querySelector(`#view-${name} .view-scroll`)

// callbacks(name), after a view other than the one shown is shown
const shownListeners: ((name: ViewName) => void)[] = []

export const onViewShown = (callback: (name: ViewName) => void): number => shownListeners.push(callback)

export const switchView = (name: ViewName): void => {
    const className = `view-${name}`
    const changed = name !== activeView
    if (changed) scrollTops.set(activeView, scrollerOf(activeView)?.scrollTop ?? 0)

    for (const view of document.querySelectorAll(".view")) {
        if (view.id === className) view.classList.remove("d-none")
        else view.classList.add("d-none")
    }

    activeView = name

    if (changed) {
        const scroller = scrollerOf(name)
        if (scroller) scroller.scrollTop = scrollTops.get(name) ?? 0
        for (const callback of shownListeners) callback(name)
    }
}

// The headings of the edit and the submit view: the route's number as a badge in the colour of
// its line, and its name. One without a name is called by where it goes, or by its relation.
const showRouteName = () => {
    const tags = session.tags ?? {}
    const name = (tags["name"] ?? "").trim()
    const ref = (tags["ref"] ?? "").trim()
    const text = name || (tags["from"] && tags["to"] ? `${tags["from"]} → ${tags["to"]}` : `Relation ${session.relationId}`)

    for (const title of routeTitles) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        title.querySelector<HTMLElement>(".route-name")!.innerText = text
        // a long name is cut off
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        title.querySelector<HTMLElement>(".route-title")!.title = text

        // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
        const badge = title.querySelector(".line-badge") as HTMLElement
        badge.classList.toggle("d-none", !ref)
        badge.innerText = ref
        colourBadge(badge, tags["colour"])
    }
}

session.on("load", ({ merge }) => {
    // another relation, or this one loaded again, starts at the top
    if (!merge) scrollTops.clear()
    showRouteName()
    for (const element of relationIdElements) element.innerText = `${session.relationId}`
    for (const element of relationUrlElements) element.href = `https://www.openstreetmap.org/relation/${session.relationId}`
})

session.on("edit", ({ changes }) => {
    if (changes.tags?.length) showRouteName()
})

// a relation that is closed leaves the load view
session.on("clear", () => {
    switchView("load")
    scrollTops.clear()
})

// After signing in to upload, the page comes back and goes straight on to the
// summary, once there is a route that can be finished. The wish is made when
// the page loads and is used up by the first route (see editView.tsx).
let submitWanted = false

export const wantSubmit = (wanted: boolean): void => {
    submitWanted = wanted
}

export const takeSubmitWish = (): boolean => {
    const wanted = submitWanted
    submitWanted = false
    return wanted
}
