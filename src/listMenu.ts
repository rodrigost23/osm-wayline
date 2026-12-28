// The menu of a row of a list (a stop's or a way's), where the row was right-clicked: the map's
// menu in a box at the pointer. It closes when one of its rows is picked, when a click is made
// elsewhere, or with Escape.
import type { StopMenu } from "./stopPopup.ts"

let listMenu: HTMLElement | null = null

export const closeListMenu = (): void => {
    listMenu?.remove()
    listMenu = null
}

export const openListMenu = (menu: Pick<StopMenu, "html" | "wire">, x: number, y: number): void => {
    closeListMenu()
    const box = document.createElement("div")
    box.className = "list-menu"
    box.innerHTML = menu.html
    menu.wire(box, closeListMenu)
    document.body.append(box)
    // kept on the screen
    box.style.left = `${Math.max(0, Math.min(x, innerWidth - box.offsetWidth - 8))}px`
    box.style.top = `${Math.max(0, Math.min(y, innerHeight - box.offsetHeight - 8))}px`
    listMenu = box
}

document.addEventListener("pointerdown", (e) => {
    // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
    if (listMenu && !listMenu.contains(e.target as Node)) closeListMenu()
})
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeListMenu()
})
