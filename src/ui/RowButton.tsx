// The button of a list's row that takes what the row is about off the relation: only an icon, so
// the label is its tooltip and its name to a screen reader.
import { Icon } from "./Icon.tsx"

export const RowButton = ({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }) => (
    <button type="button" class="way-row-remove" title={label} aria-label={label} disabled={disabled} onClick={onClick}>
        <Icon name="delete" />
    </button>
)
