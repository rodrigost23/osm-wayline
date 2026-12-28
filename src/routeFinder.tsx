// The load view's search: the routes in the part of the map that is shown, to
// open one without knowing its relation id.
import { render } from "preact"
import { useId, useState } from "preact/hooks"
import { call, describeError } from "./engineClient.ts"
import { describeFoundNote, describeLine, describeListed, describeSection, filterGroups, filterModes, groupRoutes, OTHER_MODE, ROUTE_MODES, routeTitle, sectionGroups, showsSections } from "./core/routeList.ts"
import type { FoundRoute, RouteGroup, RouteSection } from "./core/routeList.ts"
import { colourBadge, lineColour } from "./core/lineColour.ts"
import { iconSvg } from "./icons.ts"
import { escapeHtml } from "./core/text.ts"
import { ROUTES_IN_BOX_MAX_SIDE } from "./engine/config.ts"
import { loadRelation, onOpeningChange, openingRelation, showListed } from "./loadView.tsx"
import { Icon } from "./ui/Icon.tsx"
import { ListRow } from "./ui/ListRow.tsx"
import { map } from "./map.ts"
import { showMessage } from "./messageBox.ts"
import { byId } from "./elements.ts"

// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const findBtn = document.querySelector<HTMLButtonElement>("#find-routes .btn-find-routes")!
const statusElement = byId("find-routes-status", HTMLElement)
const filterInput = byId("find-routes-filter", HTMLInputElement)
const toolsElement = byId("find-routes-tools", HTMLElement)
const modesElement = byId("find-routes-modes", HTMLElement)
const filterToggle = byId("find-routes-filter-toggle", HTMLButtonElement)
const filterDrawer = byId("find-routes-filter-drawer", HTMLElement)
const listElement = byId("find-routes-list", HTMLElement)
// in the heading, once a search has run: searches the part of the map in view again
const reloadBtn = byId("find-routes-reload", HTMLButtonElement)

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
    // the reload turns while it searches, as the label of Find in view says it does
    reloadBtn.disabled = searching || tooFar
    reloadBtn.classList.toggle("is-loading", searching)
    reloadBtn.setAttribute("aria-busy", String(searching))
}

// The number of a line, in its colour.
const LineBadge = ({ group }: { group: RouteGroup }) => (
    <span
        class="line-badge"
        ref={(badge) => {
            if (badge) colourBadge(badge, group.colour)
        }}
    >
        {group.ref || "–"}
    </span>
)

// A row that opens a route: the line's badge (none for a variant, which sits under its line), the
// title and a line under it of what else there is to say.
const RouteRow = ({ route, group, title, about, class: className }: { route: FoundRoute; group?: RouteGroup; title: string; about: string; class: string }) => {
    const opening = openingRelation() === route.id
    const sub = opening ? "Opening…" : about
    return (
        <ListRow
            as="button"
            class={`route-row ${className}${opening ? " is-opening" : ""}`}
            title={`Open relation ${route.id}`}
            lead={group && <LineBadge group={group} />}
            end={!opening && <Icon name="chevron_right" class="route-row-chevron" />}
            onClick={() => loadRelation(route.id, { restoreDraft: true })}
        >
            <span class="list-row-title">{title}</span>
            {sub && <span class="list-row-sub">{sub}</span>}
        </ListRow>
    )
}

// A line of the list, as a card: the route itself when the line has one, else a row that opens to
// show its variants. Open, the card takes a wash of the line's colour and its variants hang from a
// thin bar of that colour under the badge (see .route-card in style.css). startOpen: whether it
// starts open.
const Line = ({ group, about, startOpen }: { group: RouteGroup; about: string[]; startOpen: boolean }) => {
    const [open, setOpen] = useState(startOpen)
    const variantsId = useId()
    const [first] = group.routes
    if (!first) return null

    // a line with one route: the route itself
    if (group.masterId === null) return <RouteRow route={first} group={group} title={routeTitle(first)} about={about.join(" · ")} class="route-line route-card" />

    // a line with variants: opens to show them. The wash and the bar are of the line's colour;
    // without one, they are neutral.
    const colour = lineColour(group.colour)
    return (
        <div class={open ? "route-card is-open" : "route-card"} style={colour === null ? "" : `--line-colour: ${colour}`}>
            <ListRow
                as="button"
                class="route-row route-line"
                aria-controls={variantsId}
                aria-expanded={open}
                lead={<LineBadge group={group} />}
                end={<Icon name={open ? "expand_less" : "expand_more"} class="route-row-chevron" />}
                onClick={() => setOpen(!open)}
            >
                <span class="list-row-title">{group.name || routeTitle(first)}</span>
                <span class="list-row-sub">{describeLine(group, about)}</span>
            </ListRow>
            <div class="route-variants" id={variantsId} hidden={!open}>
                {group.routes.map((route) => (
                    <RouteRow key={route.id} route={route} title={routeTitle(route)} about="" class="route-variant" />
                ))}
            </div>
        </div>
    )
}

// What the row of a line says under its title: its network, and for the lines of a kind that has
// no switch, what kind it is, as their section does not say it.
const aboutLine = (group: RouteGroup, section: RouteSection): string[] =>
    [group.network, section.mode === OTHER_MODE.key ? group.vehicle : ""].filter(Boolean)

const linesOf = (section: RouteSection, startOpen: boolean) =>
    section.groups.map((group) => <Line key={group.masterId ?? `route-${group.routes[0]?.id}`} group={group} about={aboutLine(group, section)} startOpen={startOpen} />)

// The lines shown. With more than one kind of vehicle switched on, each kind is a section, as in
// the design: a plain heading with its name and number of lines, which stays at the top while its
// lines scroll under it, then the lines. With one, the lines are without a heading, and a line of
// a kind that has no switch still says what it is.
const renderLines = () => {
    if (groups === null) return
    const shown = filterGroups(filterModes(groups, enabledModes), filterInput.value)
    // while filtering, what matched is in view at once
    const open = filterInput.value.trim() !== "" && shown.length <= 5
    const headed = showsSections(enabledModes)

    render(
        <>
            {sectionGroups(shown).map((section) =>
                headed ? (
                    <section class="route-section" data-mode={section.mode} key={section.mode}>
                        <div class="route-section-head">{describeSection(section)}</div>
                        {linesOf(section, open)}
                    </section>
                ) : (
                    linesOf(section, open)
                ),
            )}
        </>,
        listElement,
    )
}

// after a search, a change of the switches or of the filter
const update = () => {
    if (groups === null) return
    const shown = filterGroups(filterModes(groups, enabledModes), filterInput.value)

    showListed(describeListed(groups, shown))
    const note = describeFoundNote(groups, truncated)
    statusElement.innerText = note
    statusElement.classList.toggle("d-none", note === "")
    toolsElement.classList.toggle("d-none", groups.length === 0)
    // a switch only for the kinds of vehicle among what was found
    const found = new Set(groups.map((group) => group.vehicle))
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    for (const chip of modesElement.querySelectorAll<HTMLElement>(".mode-chip")) chip.hidden = !found.has(chip.dataset["mode"]!)
    updateModeArrows()
    listElement.classList.toggle("d-none", shown.length === 0)
    // built anew, so that no line stays open from before
    render(null, listElement)
    renderLines()
}

onOpeningChange(renderLines)

// The switches of the kinds of vehicle, as in the design: a pill of text for each, pressed while
// its lines are shown. They narrow the list down together with what is typed.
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
    label.textContent = mode.chipLabel
    chip.append(icon, label)
    // the shorter word on the switch still says the whole kind to a screen reader
    if (mode.chipLabel !== mode.label) chip.setAttribute("aria-label", mode.label)

    chip.onclick = () => {
        if (enabledModes.has(mode.key)) enabledModes.delete(mode.key)
        else enabledModes.add(mode.key)
        chip.setAttribute("aria-pressed", String(enabledModes.has(mode.key)))
        update()
    }
    modesElement.appendChild(chip)
}

// The switches are one row that scrolls sideways: each side with more of them has a fade and an
// arrow. The observer also covers the row first being shown, when it gets its width.
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const modesStrip = modesElement.parentElement!
const modesLeft = byId("find-routes-modes-left", HTMLButtonElement)
const modesRight = byId("find-routes-modes-right", HTMLButtonElement)
const updateModeArrows = (): void => {
    const { scrollLeft, scrollWidth, clientWidth } = modesElement
    modesLeft.hidden = scrollLeft <= 2
    modesRight.hidden = scrollLeft + clientWidth >= scrollWidth - 2
    modesStrip.classList.toggle("can-scroll-left", !modesLeft.hidden)
    modesStrip.classList.toggle("can-scroll-right", !modesRight.hidden)
}
modesElement.addEventListener("scroll", updateModeArrows, { passive: true })
new ResizeObserver(updateModeArrows).observe(modesElement)
modesLeft.onclick = () => modesElement.scrollBy({ left: -120 })
modesRight.onclick = () => modesElement.scrollBy({ left: 120 })

// The filter by number or name, in a drawer under the switches that the button beside them opens.
// Opened, it takes the keyboard; closed, what was typed is cleared, as a list narrowed down by
// words that are out of sight would look as if routes were missing.
const setFilterOpen = (open: boolean): void => {
    filterToggle.setAttribute("aria-expanded", String(open))
    filterDrawer.hidden = !open
    if (open) {
        filterInput.focus()
        return
    }
    if (filterInput.value !== "") {
        filterInput.value = ""
        update()
    }
}

filterToggle.onclick = () => setFilterOpen(filterToggle.getAttribute("aria-expanded") !== "true")

// Escape in the filter closes it, back to the button that opened it
filterInput.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return
    e.preventDefault()
    setFilterOpen(false)
    filterToggle.focus()
})

const search = () => {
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
            reloadBtn.classList.remove("d-none")
            filterInput.value = ""
            update()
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

findBtn.onclick = search
reloadBtn.onclick = search

filterInput.addEventListener("input", update)

map.on("moveend", updateButton)
updateButton()
