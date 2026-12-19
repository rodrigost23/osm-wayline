// The popup of a stop on the map: whether passengers get on, get off or both
// there, for a stop on the route, and a button that opens the stop on
// OpenStreetMap.
import { typedId } from "./engine/stops.ts"
import { menuDivider, menuHtml, menuItem, menuNote, setMenuHeading } from "./mapMenu.ts"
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
const CHECK_HTML = '<span class="material-symbols-outlined map-menu-check" aria-hidden="true">check</span>'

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
        // the check after the label, as showContextMenu draws it
        const check = button.querySelector(".map-menu-check")
        if (active && !check) button.insertAdjacentHTML("beforeend", CHECK_HTML)
        else if (!active) check?.remove()
    }
}

// A row of the menu that does something to the stop, such as pairing it; the
// label is HTML written by us, and run is called once the menu is closed. done:
// a state the row carries beyond its action, shown after it as "✓ done".
export type StopAction = { icon: string; label: string; done?: string; run: () => void }

// entryExit: for a stop on the route, { choice, choose(choice) }: the choice
// in effect (or null when it is not known yet), and what to do when the user
// picks one. null for other stops, which get no choices.
// actions: the rows for pairing a platform and a stop position (see busStopsLayer.ts).
export function showContextMenu(
    latLng: LatLng,
    stop: Pick<StopElement, "type" | "id" | "name">,
    entryExit: EntryExitMenu | null = null,
    position: number | null = null,
    actions: StopAction[] = [],
): void {
    clearBusStopsPopup()
    entryExitShown = entryExit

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

    closePopup = openPopup(
        latLng,
        menuHtml(
            "Stop actions",
            `${choices}${actionRows}${menuItem({ id: "bs-open-osm", icon: "open_in_new", label: "Inspect in OpenStreetMap" })}`,
        ),
        { className: "popup-menu" },
    )
    // the position on the route, when it is on one, and the name, as the design's "05 · Denfert-Rochereau"
    const heading = [position ? String(position).padStart(2, "0") : "", stop.name || typedId(stop)].filter(Boolean).join(" · ")
    setMenuHeading(closePopup.element, heading)

    const content = closePopup.element
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const openOsmButton = content.querySelector<HTMLButtonElement>("#bs-open-osm")!

    openOsmButton.onclick = () => {
        openInOpenStreetMap(typedId(stop))
        clearBusStopsPopup()
    }

    for (const button of content.querySelectorAll<HTMLButtonElement>("button[data-action]")) {
        button.onclick = () => {
            const action = actions[Number(button.dataset["action"])]
            clearBusStopsPopup()
            action?.run()
        }
    }

    // picking the choice in effect changes nothing
    for (const button of content.querySelectorAll<HTMLButtonElement>("button[data-choice]")) {
        button.onclick = () => {
            // TODO(ts-migration): cast to EntryExitChoice, not checked
            const choice = button.dataset["choice"] as EntryExitChoice
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            const changed = choice !== entryExit!.choice
            clearBusStopsPopup()
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            if (changed) entryExit!.choose(choice)
        }
    }
}

export const entryExitText = (choice: EntryExitChoice): string => CHOICE_TEXT[choice]
