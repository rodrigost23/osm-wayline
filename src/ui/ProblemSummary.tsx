// What is wrong with a route, in one card above the finish button: a line that says how many
// errors and warnings there are and what the first is, over a list of them that can be folded
// away. An error keeps the route from being uploaded, a warning does not. One problem alone has
// no list: its line is it.
import type { ComponentChildren } from "preact"
import { useState } from "preact/hooks"
import { Icon } from "./Icon.tsx"

export type Problem = {
    tone: "error" | "warning"
    title: string
    // said under the title where a click has nowhere to show what is wrong
    description?: string | undefined
    // buttons and links beside it
    actions?: ComponentChildren
    // what a click does: shows where the problem is
    onChoose?: (() => void) | undefined
}

const counted = (n: number, word: string): string => (n > 0 ? `${n} ${word}${n === 1 ? "" : "s"}` : "")

const Line = ({ problem }: { problem: Problem }) => (
    <li class={`problem problem-${problem.tone}`}>
        {problem.onChoose ? (
            <button type="button" class="problem-text" onClick={problem.onChoose}>
                <Icon name={problem.tone} />
                <span>{problem.title}</span>
            </button>
        ) : (
            <div class="problem-text">
                <Icon name={problem.tone} />
                <span>
                    {problem.title}
                    {problem.description && <span class="problem-detail">{problem.description}</span>}
                </span>
            </div>
        )}
        {problem.actions}
    </li>
)

export const ProblemSummary = ({ problems }: { problems: Problem[] }) => {
    const [open, setOpen] = useState(true)
    const errors = problems.filter((problem) => problem.tone === "error")
    const sorted = [...errors, ...problems.filter((problem) => problem.tone === "warning")]
    const [first] = sorted
    if (!first) return null

    const alone = sorted.length === 1
    const summary = [counted(errors.length, "error"), counted(sorted.length - errors.length, "warning"), first.title].filter(Boolean).join(" · ")
    const head = (
        <>
            <Icon name={first.tone} />
            <span class="problem-summary-text">{summary}</span>
        </>
    )
    const classes = `problem-summary problem-summary-${first.tone}${alone ? " problem-summary-alone" : ""}`

    if (alone) {
        const detail = !first.onChoose && first.description
        return (
            <div class={classes}>
                {first.onChoose ? (
                    <button type="button" class="problem-summary-head" onClick={first.onChoose}>
                        {head}
                        <Icon name="chevron_right" class="problem-summary-chevron" />
                    </button>
                ) : (
                    <div class="problem-summary-head">{head}</div>
                )}
                {(detail || first.actions) && (
                    <div class="problem-summary-extra">
                        <span>{detail}</span>
                        {first.actions}
                    </div>
                )}
            </div>
        )
    }

    return (
        <div class={classes}>
            <button type="button" class="problem-summary-head" aria-expanded={open} onClick={() => setOpen(!open)}>
                {head}
                <Icon name={open ? "expand_more" : "expand_less"} class="problem-summary-chevron" />
            </button>
            {open && (
                <ul class="problem-list">
                    {sorted.map((problem) => (
                        <Line problem={problem} key={problem.title} />
                    ))}
                </ul>
            )}
        </div>
    )
}
