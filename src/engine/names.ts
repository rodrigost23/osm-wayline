// Stop name clean-up, used to decide which stops and platforms belong together.

const WORD = "\\p{L}\\p{N}_"
const TWO_DIGITS = new RegExp(`(?<![${WORD}])(\\p{Nd}\\p{Nd})(?![${WORD}])`, "gu")
const ONE_DIGIT = new RegExp(`(?<![${WORD}])(\\p{Nd})(?![${WORD}])`, "gu")
const SPECIAL = new RegExp(`[^${WORD}\\s]`, "gu")

export const normalizeName = (
    name: string,
    { lower = false, number = false, special = false, whitespace = false }: { lower?: boolean; number?: boolean; special?: boolean; whitespace?: boolean } = {},
): string => {
    if (lower) name = name.toLowerCase()
    if (number) {
        // pad standalone numbers to three digits, so that "2" and "12" do not look alike
        name = name.replace(TWO_DIGITS, "0$1")
        name = name.replace(ONE_DIGIT, "00$1")
    }
    if (special) name = name.replace(SPECIAL, "")
    if (whitespace) name = name.replace(/\s+/g, " ").trim()
    return name
}

// The numbers in a text, as a set of canonical strings ("007" -> "7").
export const extractNumbers = (text: string): Set<string> => new Set((text.match(/\d+/g) ?? []).map((n) => n.replace(/^0+(?=\d)/, "")))
