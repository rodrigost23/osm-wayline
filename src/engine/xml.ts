// A small XML reader and writer for OpenStreetMap API documents (no DOM is
// available in a worker). It handles what those documents contain: elements,
// attributes, text and the XML declaration; not DTDs or namespaces.
//
// An element is a plain object: attributes under "@name" keys, text under
// "#text", and child elements under their tag name. Children are grouped by
// tag name, in the order in which each name first appears:
//   <way id="1"><nd ref="2"/><nd ref="3"/><tag k="a" v="b"/></way>
//   { "@id": "1", nd: [{ "@ref": "2" }, { "@ref": "3" }], tag: [{ "@k": "a", "@v": "b" }] }
// A tag name that occurs once holds the element itself, not an array, unless
// the name is listed in forceList.

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }

const decode = (text: string): string =>
    text.includes("&")
        ? text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole: string, name: string) => {
              if (name[0] === "#") return String.fromCodePoint(name[1] === "x" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1)))
              return ENTITIES[name] ?? whole
          })
        : text

const ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

// An element as it is built up: its attributes, its text and its children.
// What a document holds depends on the document, so parseXml gives it
// untyped: its readers know its shape.
type Element = { [key: string]: unknown }

const textOf = (element: Element): string => {
    const text = element["#text"]
    return typeof text === "string" ? text : ""
}

// Returns { rootName: element }. convertAttribute(name, value) may turn an
// attribute's text into another value.
export const parseXml = (
    text: string,
    { forceList = [], convertAttribute = null }: { forceList?: string[]; convertAttribute?: ((name: string, value: string) => unknown) | null } = {},
// TODO(ts-migration): typed as any, not checked
): any => {
    const forced = new Set(forceList)
    const document: Element = {}
    // the element being filled, and the open elements around it, the document first
    let top: { name: string | null; element: Element } = { name: null, element: document }
    const parents: (typeof top)[] = []
    let position = 0

    // the children of each element by tag name, as they are added
    const children = new Map<Element, Map<string, Element[]>>()
    const addChild = (parent: Element, name: string, child: Element) => {
        let byName = children.get(parent)
        if (byName === undefined) children.set(parent, (byName = new Map()))
        const list = byName.get(name)
        if (list === undefined) {
            const first = [child]
            byName.set(name, first)
            parent[name] = forced.has(name) ? first : child
        } else {
            list.push(child)
            parent[name] = list
        }
    }

    while (position < text.length) {
        const open = text.indexOf("<", position)
        const chunk = (open === -1 ? text.slice(position) : text.slice(position, open)).trim()
        if (chunk && top.name !== null) top.element["#text"] = textOf(top.element) + decode(chunk)
        if (open === -1) break

        if (text.startsWith("<!--", open)) {
            const end = text.indexOf("-->", open)
            if (end === -1) throw new Error("Invalid XML: unterminated comment")
            position = end + 3
            continue
        }
        if (text.startsWith("<![CDATA[", open)) {
            const end = text.indexOf("]]>", open)
            if (end === -1) throw new Error("Invalid XML: unterminated CDATA section")
            top.element["#text"] = textOf(top.element) + text.slice(open + 9, end)
            position = end + 3
            continue
        }

        const close = text.indexOf(">", open)
        if (close === -1) throw new Error("Invalid XML: unterminated tag")
        position = close + 1

        const second = text[open + 1]
        if (second === "?" || second === "!") continue // declaration, doctype

        if (second === "/") {
            const name = text.slice(open + 2, close).trim()
            const parent = parents.pop()
            if (parent === undefined || top.name !== name) throw new Error(`Invalid XML: unexpected </${name}>`)
            top = parent
            continue
        }

        const selfClosing = text[close - 1] === "/"
        const inner = text.slice(open + 1, selfClosing ? close - 1 : close)
        const nameEnd = inner.search(/\s/)
        const name = nameEnd === -1 ? inner : inner.slice(0, nameEnd)

        const element: Element = {}
        if (nameEnd !== -1) {
            ATTRIBUTE.lastIndex = nameEnd
            for (let match; (match = ATTRIBUTE.exec(inner)); ) {
                // the name, and the value in one of the two quotes
                const [, attribute, doubleQuoted, singleQuoted] = match
                const quoted = doubleQuoted ?? singleQuoted
                if (attribute === undefined || quoted === undefined) throw new Error(`Invalid XML: an attribute of <${name}> has no name or no value`)
                const value = decode(quoted)
                element[`@${attribute}`] = convertAttribute ? convertAttribute(attribute, value) : value
            }
        }

        addChild(top.element, name, element)
        if (!selfClosing) {
            parents.push(top)
            top = { name, element }
        }
    }

    if (parents.length > 0) throw new Error(`Invalid XML: <${top.name}> is not closed`)
    return document
}

const escapeText = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

const quoteAttribute = (value: string): string => {
    const escaped = escapeText(value).replace(/\n/g, "&#10;").replace(/\r/g, "&#13;").replace(/\t/g, "&#9;")
    if (!escaped.includes('"')) return `"${escaped}"`
    if (!escaped.includes("'")) return `'${escaped}'`
    return `"${escaped.replace(/"/g, "&quot;")}"`
}

const toText = (value: unknown): string => (value === null || value === undefined ? "" : typeof value === "boolean" ? (value ? "true" : "false") : String(value))

// Writes { rootName: element } as a document. Empty arrays produce no element.
export const buildXml = (document: Record<string, unknown>, { pretty = false }: { pretty?: boolean } = {}): string => {
    const newline = pretty ? "\n" : ""
    const out = ['<?xml version="1.0" encoding="utf-8"?>\n']

    const emit = (name: string, value: unknown, depth: number) => {
        if (Array.isArray(value)) {
            for (const item of value) emit(name, item, depth)
            return
        }
        if (value === null || value === undefined || typeof value !== "object") value = { "#text": toText(value) }

        const indent = pretty ? "\t".repeat(depth) : ""
        let attributes = ""
        let text: string | null = null
        const children: [string, unknown][] = []
        // an object by now
        // TODO(ts-migration): cast to object, not checked
        for (const [key, item] of Object.entries(value as object)) {
            if (key === "#text") text = toText(item)
            else if (key[0] === "@") attributes += ` ${key.slice(1)}=${quoteAttribute(toText(item))}`
            else if (!(Array.isArray(item) && item.length === 0)) children.push([key, item])
        }

        out.push(`${indent}<${name}${attributes}>`)
        if (children.length > 0) out.push(newline)
        for (const [childName, child] of children) emit(childName, child, depth + 1)
        if (text) out.push(escapeText(text))
        if (children.length > 0) out.push(indent)
        out.push(`</${name}>`)
        if (depth > 0) out.push(newline)
    }

    const [root, ...others] = Object.entries(document)
    if (root === undefined || others.length > 0) throw new Error("Document must have exactly one root.")
    emit(root[0], root[1], 0)
    return out.join("")
}
