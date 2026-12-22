// A message in a tinted card: what the user is to know about the relation that is open.
// info: nothing is wrong. warning: to look at. error: something failed.
import type { ComponentChildren } from "preact"

export type Tone = "info" | "warning" | "error"

// the classes of style.css: of a card, and of a notice over the tabs, which is inset as they are
const CARD: Record<Tone, string> = { info: "warning-UNCHANGED", warning: "warning-LOW", error: "warning-HIGH" }
const INSET: Record<Tone, string> = { info: "alert-secondary", warning: "alert-warning", error: "alert-danger" }

export type AlertProps = {
    tone: Tone
    title?: string | undefined
    children?: ComponentChildren
    // buttons beside the message, of a notice over the tabs (inset)
    actions?: ComponentChildren
    inset?: boolean
    hidden?: boolean
    id?: string
}

export const Alert = ({ tone, title, children, actions, inset = false, hidden = false, id }: AlertProps) => {
    const classes = [inset ? `alert notice-card ${INSET[tone]}` : `warning ${CARD[tone]}`, hidden ? "d-none" : ""].filter(Boolean).join(" ")
    const message = (
        <>
            {title}
            {children}
        </>
    )
    return (
        <div id={id} class={classes}>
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
                </div>
            )}
        </div>
    )
}
