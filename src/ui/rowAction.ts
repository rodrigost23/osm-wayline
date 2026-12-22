// Props that make something with more in it act as a button: it takes the focus, and a click on it,
// or Enter or Space when it has the focus, chooses it. Its own buttons and links do what they say.
export const rowAction = (choose: () => void) => ({
    tabIndex: 0,
    onClick: (e: MouseEvent) => {
        if (!(e.target instanceof Element && e.target.closest("button, a"))) choose()
    },
    onKeyDown: (e: KeyboardEvent) => {
        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return
        e.preventDefault()
        choose()
    },
})
