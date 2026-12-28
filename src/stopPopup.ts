// The popup of a stop on the map: whether passengers get on, get off or both
// there, for a stop on the route, and a button that opens the stop on
// OpenStreetMap.
import { typedId } from "./engine/stops.ts"
import { menuDivider, menuHtml, menuItem, menuNote, setMenuHeading } from "./mapMenu.ts"
import { iconSvg } from "./icons.ts"
import { openInOpenStreetMap, openPopup } from "./map.ts"
import type { EntryExitChoice, StopElement } from "./core/stops.ts"
import type { LatLng } from "./engine/geo.ts"

// The entry and exit choices of a stop on the route, as its popup offers them.
export type EntryExitMenu = { choice: EntryExitChoice | null; choose: (choice: EntryExitChoice) => void }

let closePopup: ReturnType<typeof openPopup> | null = null
let entryExitShown: EntryExitMenu | null = null // the entryExit of the popup that is open, as given

// The choices of entry and exit at a stop (see ENTRY_EXIT_CHOICES), as the popup shows them.
const CHOICE_TEXT: Record<EntryExitChoice, string> = { entry_and_exit: "Board & exit", entry_only: "Board only (entry_only)", exit_only: "Exit only (exit_only)" }

// the mark after the choice in effect
const CHECK_HTML = `<span class="map-menu-check" aria-hidden="true">${iconSvg("check")}</span>`

export function clearBusStopsPopup(): void {
    closePopup?.()
    closePopup = null
    entryExitShown = null
}

// Marks the choice in effect in the open popup again (or none, for null),
// as when the route was calculated anew.
export function markEntryExit(choice: EntryExitChoice | null): void {
    if (!entryExitShown) return
    entryExitShown.choice = choice
    for (const button of document.querySelectorAll<HTMLButtonElement>("button[data-choice]")) {
        const active = button.dataset["choice"] === choice
        button.classList.toggle("active", active)
        button.classList.toggle("is-active", active)
        button.setAttribute("aria-checked", String(active))
        // the check after the label, as the menu draws it
        const check = button.querySelector(".map-menu-check")
        if (active && !check) button.insertAdjacentHTML("beforeend", CHECK_HTML)
        else if (!active) check?.remove()
    }
}

// A row of the menu that does something to the stop, such as pairing it; the
// label is HTML written by us, and run is called once the menu is closed. done:
// a state the row carries beyond its action, shown after it as "✓ done".
export type StopAction = { icon: string; label: string; done?: string; run: () => void }

// The menu of a stop, as the map's popup and the stop list both show it: its
// heading, its HTML, and how to wire it once it is in the page. Picking a row
// calls close (the menu is closed), then does what the row does.
export type StopMenu = { html: string; heading: string; wire: (root: HTMLElement, close: () => void) => void }

// entryExit: for a stop on the route, { choice, choose(choice) }: the choice
// in effect (or null when it is not known yet), and what to do when the user
// picks one. null for other stops, which get no choices.
// actions: the rows for pairing a platform and a stop position (see busStopsLayer.ts).
export function stopMenu(
    stop: Pick<StopElement, "type" | "id" | "name" | "public_transport">,
    entryExit: EntryExitMenu | null = null,
    position: number | null = null,
    actions: StopAction[] = [],
): StopMenu {
    // the passengers' choices, as radio items: the one in effect is checked, and picking it again changes nothing
    const choices = entryExit
        ? Object.entries(CHOICE_TEXT)
              .map(([choice, text]) => {
                  const active = choice === entryExit.choice
                  return menuItem({
                      role: "menuitemradio",
                      label: text,
                      className: active ? "is-active active" : "",
                      trailing: active ? CHECK_HTML : "",
                      attrs: `data-choice="${choice}" aria-checked="${active}"`,
                  })
              })
              .join("") + menuDivider
        : ""

    const actionRows = actions.length
        ? actions.map((action, i) =>
              menuItem({ icon: action.icon, label: action.label, trailing: action.done ? menuNote(`✓ ${action.done}`, "is-done") : "", attrs: `data-action="${i}"` }),
          ).join("") + menuDivider
        : ""

    // what the user added is not on OpenStreetMap yet (its id is negative)
    const isNew = Number(stop.id) < 0

    // the position on the route, when it is on one, and the name, as the design's "05 · Denfert-Rochereau"
    const heading = [position ? String(position).padStart(2, "0") : "", stop.name || (isNew ? (stop.public_transport === "platform" ? "New platform" : "New stop position") : typedId(stop))].filter(Boolean).join(" · ")

    return {
        html: menuHtml("Stop actions", `${choices}${actionRows}${isNew ? "" : menuItem({ id: "bs-open-osm", icon: "open_in_new", label: "Inspect in OpenStreetMap" })}`),
        heading,
        wire: (root, close) => {
            setMenuHeading(root, heading)

            const openOsmButton = root.querySelector<HTMLButtonElement>("#bs-open-osm")
            if (openOsmButton)
                openOsmButton.onclick = () => {
                    openInOpenStreetMap(typedId(stop))
                    close()
                }

            for (const button of root.querySelectorAll<HTMLButtonElement>("button[data-action]")) {
                button.onclick = () => {
                    const action = actions[Number(button.dataset["action"])]
                    close()
                    action?.run()
                }
            }

            // picking the choice in effect changes nothing
            for (const button of root.querySelectorAll<HTMLButtonElement>("button[data-choice]")) {
                button.onclick = () => {
                    // TODO(ts-migration): cast to EntryExitChoice, not checked
                    const choice = button.dataset["choice"] as EntryExitChoice
                    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                    const changed = choice !== entryExit!.choice
                    close()
                    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                    if (changed) entryExit!.choose(choice)
                }
            }
        },
    }
}

// The stop's menu on the map, in a popup at its place.
export function showContextMenu(
    latLng: LatLng,
    stop: Pick<StopElement, "type" | "id" | "name" | "public_transport">,
    entryExit: EntryExitMenu | null = null,
    position: number | null = null,
    actions: StopAction[] = [],
): void {
    clearBusStopsPopup()
    entryExitShown = entryExit

    const menu = stopMenu(stop, entryExit, position, actions)
    closePopup = openPopup(latLng, menu.html, { className: "popup-menu" })
    // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
    menu.wire(closePopup.element as HTMLElement, clearBusStopsPopup)
}

export const entryExitText = (choice: EntryExitChoice): string => CHOICE_TEXT[choice]
