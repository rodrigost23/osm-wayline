// An icon of the page (see ../icons.ts), in the span that sizes and colours it. It says nothing to a
// screen reader: what it stands in names itself.
import { iconSvg } from "../icons.ts"

export const Icon = ({ name, class: className }: { name: string; class?: string }) => (
    <span class={className ? `icon ${className}` : "icon"} aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconSvg(name) }} />
)
