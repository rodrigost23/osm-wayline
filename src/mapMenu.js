// The look of the map's right-click menus, after the design's "Way actions" and "Stop and
// platform actions": a heading in the code font, then rows of an icon and a label. Labels
// passed in are written by us; anything from OSM is set through setMenuHeading instead.

export function menuItem({ id = "", icon = "", label, trailing = "", className = "", attrs = "", role = "menuitem" }) {
    return `<button type="button" role="${role}" class="map-menu-item ${className}"${id ? ` id="${id}"` : ""} ${attrs}>
        <span class="map-menu-label">
            ${!icon ? "" : icon.startsWith("<") ? icon : `<span class="material-symbols-outlined" aria-hidden="true">${icon}</span>`}
            <span>${label}</span>
        </span>
        ${trailing}
    </button>`
}

export const menuChip = (text) => `<span class="map-menu-chip">${text}</span>`
export const menuNote = (text, className = "") => `<span class="map-menu-note ${className}">${text}</span>`
export const menuDivider = `<div class="map-menu-divider" role="separator"></div>`

export const menuHtml = (ariaLabel, items) =>
    `<div class="map-menu" role="menu" aria-label="${ariaLabel}"><div class="map-menu-heading"></div>${items}</div>`

// set through the DOM, so a name from OSM is never parsed as HTML
export function setMenuHeading(root, text) {
    const heading = root.querySelector(".map-menu-heading")
    if (text) heading.textContent = text
    else heading.remove()
}
