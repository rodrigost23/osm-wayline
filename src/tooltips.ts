// The tooltip of the buttons that have a data-tip: shown on hover or keyboard focus, also for
// disabled buttons. It is one element in the body, placed from the rectangle of the button
// and kept inside the window, so that no panel clips it. It goes below the button, or above
// when there is no room.
const EDGE = 8 // the least space left to the edge of the window
const GAP = 4 // between the button and the tip

const tip = document.createElement("div")
tip.className = "tip"
tip.setAttribute("role", "tooltip")
tip.hidden = true
document.body.appendChild(tip)

let current: HTMLElement | null = null

const hide = (): void => {
    current = null
    tip.hidden = true
}

const show = (target: HTMLElement): void => {
    const text = target.dataset["tip"]
    if (!text) return hide()

    current = target
    tip.textContent = text
    tip.hidden = false

    const box = target.getBoundingClientRect()
    const width = tip.offsetWidth
    const height = tip.offsetHeight
    const room = document.documentElement.clientWidth

    // centred on the button, then moved in
    const left = Math.max(EDGE, Math.min(box.left + box.width / 2 - width / 2, room - width - EDGE))
    const below = box.bottom + GAP
    const top = below + height + EDGE > window.innerHeight && box.top - GAP - height >= EDGE ? box.top - GAP - height : below

    tip.style.left = `${left}px`
    tip.style.top = `${top}px`
}

const tipTarget = (event: Event): HTMLElement | null => (event.target instanceof Element ? event.target.closest<HTMLElement>("[data-tip]") : null)

document.addEventListener("mouseover", (event) => {
    const target = tipTarget(event)
    if (target && target !== current) show(target)
    else if (!target) hide()
})
document.addEventListener("mouseout", (event) => {
    // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
    if (current && !current.contains(event.relatedTarget as Node | null)) hide()
})
document.addEventListener("focusin", (event) => {
    const target = tipTarget(event)
    if (target?.matches(":focus-visible")) show(target)
})
document.addEventListener("focusout", hide)
document.addEventListener("keydown", (event) => event.key === "Escape" && hide())
document.addEventListener("scroll", hide, true)
window.addEventListener("resize", hide)

// a button whose tip changes while it is shown (the refresh button) says the new one
new MutationObserver(() => current && show(current)).observe(document.body, { attributes: true, attributeFilter: ["data-tip"], subtree: true })
