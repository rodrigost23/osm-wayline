// A message in a tinted card: what is wrong with a route, or what the user is to know about it.
// info: nothing is wrong. warning: to look at, but the route can still be uploaded. error: it cannot.
import type { ComponentChildren } from "preact"
import { rowAction } from "./rowAction.ts"

export type Tone = "info" | "warning" | "error"

// the classes of style.css: of a card, and of a notice over the tabs, which is inset as they are
const CARD: Record<Tone, string> = { info: "warning-UNCHANGED", warning: "warning-LOW", error: "warning-HIGH" }
const INSET: Record<Tone, string> = { info: "alert-secondary", warning: "alert-warning", error: "alert-danger" }

export type AlertProps = {
    tone: Tone
    title?: string | undefined
    // a line under the title
    description?: string | undefined
    children?: ComponentChildren
    // buttons and links beside the message
    actions?: ComponentChildren
    // what a click on the card does, such as showing on the map what it is about
    onChoose?: (() => void) | undefined
    inset?: boolean
    hidden?: boolean
    id?: string
}

export const Alert = ({ tone, title, description, children, actions, onChoose, inset = false, hidden = false, id }: AlertProps) => {
    const classes = [
        inset ? `alert notice-card ${INSET[tone]}` : `warning ${CARD[tone]}`,
        onChoose ? "warning-clickable" : "",
        hidden ? "d-none" : "",
    ]
        .filter(Boolean)
        .join(" ")
    const message = (
        <>
            {title}
            {description && <div class="warning-detail">{description}</div>}
            {children}
        </>
    )
    return (
        <div id={id} class={classes} {...(onChoose ? rowAction(onChoose) : {})}>
            {inset ? (
                <div class="notice-message">
                    {actions ? (
                        <>
                            <div>{message}</div>
                            {actions}
                        </>
                    ) : (
                        message
                    )}
                </div>
            ) : (
                <div class="warning-body">
                    <div class="warning-message">{message}</div>
                    {/* a click beside a button is not a click on the card */}
                    {actions && (
                        <div class="warning-actions" onClick={(e) => e.stopPropagation()}>
                            {actions}
                        </div>
                    )}
                </div>
            )}
        </div>
    )
}
