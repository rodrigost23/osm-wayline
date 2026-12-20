// The look of the map's right-click menus, after the design's "Way actions" and "Stop and
// platform actions": a heading in the code font, then rows of an icon and a label. Labels
// passed in are written by us; anything from OSM is set through setMenuHeading instead.
import { iconSvg } from "./icons.ts"

// The parts of a menu row; label, icon and trailing are HTML.
export type MenuItemOptions = { id?: string; icon?: string; label: string; trailing?: string; className?: string; attrs?: string; role?: string }

export function menuItem({ id = "", icon = "", label, trailing = "", className = "", attrs = "", role = "menuitem" }: MenuItemOptions): string {
    return `<button type="button" role="${role}" class="map-menu-item ${className}"${id ? ` id="${id}"` : ""} ${attrs}>
        <span class="map-menu-label">
            ${!icon ? "" : icon.startsWith("<") ? icon : `<span class="map-menu-icon" aria-hidden="true">${iconSvg(icon)}</span>`}
            <span>${label}</span>
        </span>
        ${trailing}
    </button>`
}

export const menuChip = (text: string): string => `<span class="map-menu-chip">${text}</span>`
export const menuNote = (text: string, className: string = ""): string => `<span class="map-menu-note ${className}">${text}</span>`
export const menuDivider = `<div class="map-menu-divider" role="separator"></div>`

export const menuHtml = (ariaLabel: string, items: string): string =>
    `<div class="map-menu" role="menu" aria-label="${ariaLabel}"><div class="map-menu-heading"></div>${items}</div>`

// set through the DOM, so a name from OSM is never parsed as HTML
export function setMenuHeading(root: ParentNode, text: string | null | undefined): void {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const heading = root.querySelector(".map-menu-heading")!
    if (text) heading.textContent = text
    else heading.remove()
}
