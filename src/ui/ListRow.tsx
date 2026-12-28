// A row of a list of the panel: something at its start (a badge, a number), its text, and something
// at its end. A slot with nothing in it takes no room. What the row does, and what else it looks
// like, is up to each list.
import type { ComponentChildren, HTMLAttributes } from "preact"

type Props = Omit<HTMLAttributes<HTMLDivElement>, "as" | "class" | "children"> & {
    // "button" for a row that is one button, with none inside it
    as?: "div" | "button"
    class?: string
    tone?: "error" | "warning" | undefined
    lead?: ComponentChildren
    end?: ComponentChildren
    // after the slots, for what a list puts under them
    below?: ComponentChildren
    children: ComponentChildren
}

export const ListRow = ({ as = "div", class: className, tone, lead, end, below, children, ...props }: Props) => {
    // TODO(ts-migration): cast to "div", not checked
    const Tag = as as "div"
    return (
        <Tag
            class={["list-row", tone && `list-row-${tone}`, className].filter(Boolean).join(" ")}
            {...(as === "button" ? { type: "button" } : {})}
            {...props}
        >
            {lead && <span class="list-row-lead">{lead}</span>}
            <span class="list-row-text">{children}</span>
            {end && <span class="list-row-end">{end}</span>}
            {below}
        </Tag>
    )
}
