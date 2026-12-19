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

const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }

const decode = (text) =>
    text.includes("&")
        ? text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, name) => {
              if (name[0] === "#") return String.fromCodePoint(name[1] === "x" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1)))
              return ENTITIES[name] ?? whole
          })
        : text

const ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

// Returns { rootName: element }. convertAttribute(name, value) may turn an
// attribute's text into another value.
export const parseXml = (text, { forceList = [], convertAttribute = null } = {}) => {
    const forced = new Set(forceList)
    const document = {}
    const stack = [{ name: null, element: document }]
    let position = 0

    const addChild = (parent, name, child) => {
        const existing = parent[name]
        if (existing === undefined) parent[name] = forced.has(name) ? [child] : child
        else if (Array.isArray(existing)) existing.push(child)
        else parent[name] = [existing, child]
    }

    while (position < text.length) {
        const open = text.indexOf("<", position)
        const top = stack[stack.length - 1]

        const chunk = (open === -1 ? text.slice(position) : text.slice(position, open)).trim()
        if (chunk && top.name !== null) top.element["#text"] = (top.element["#text"] ?? "") + decode(chunk)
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
            top.element["#text"] = (top.element["#text"] ?? "") + text.slice(open + 9, end)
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
            if (stack.length === 1 || top.name !== name) throw new Error(`Invalid XML: unexpected </${name}>`)
            stack.pop()
            continue
        }

        const selfClosing = text[close - 1] === "/"
        const inner = text.slice(open + 1, selfClosing ? close - 1 : close)
        const nameEnd = inner.search(/\s/)
        const name = nameEnd === -1 ? inner : inner.slice(0, nameEnd)

        const element = {}
        if (nameEnd !== -1) {
            ATTRIBUTE.lastIndex = nameEnd
            for (let match; (match = ATTRIBUTE.exec(inner)); ) {
                const value = decode(match[2] ?? match[3])
                element[`@${match[1]}`] = convertAttribute ? convertAttribute(match[1], value) : value
            }
        }

        addChild(top.element, name, element)
        if (!selfClosing) stack.push({ name, element })
    }

    if (stack.length !== 1) throw new Error(`Invalid XML: <${stack[stack.length - 1].name}> is not closed`)
    return document
}

const escapeText = (value) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

const quoteAttribute = (value) => {
    const escaped = escapeText(value).replace(/\n/g, "&#10;").replace(/\r/g, "&#13;").replace(/\t/g, "&#9;")
    if (!escaped.includes('"')) return `"${escaped}"`
    if (!escaped.includes("'")) return `'${escaped}'`
    return `"${escaped.replace(/"/g, "&quot;")}"`
}

const toText = (value) => (value === null || value === undefined ? "" : typeof value === "boolean" ? (value ? "true" : "false") : String(value))

// Writes { rootName: element } as a document. Empty arrays produce no element.
export const buildXml = (document, { pretty = false } = {}) => {
    const newline = pretty ? "\n" : ""
    const out = ['<?xml version="1.0" encoding="utf-8"?>\n']

    const emit = (name, value, depth) => {
        if (Array.isArray(value)) {
            for (const item of value) emit(name, item, depth)
            return
        }
        if (value === null || value === undefined || typeof value !== "object") value = { "#text": toText(value) }

        const indent = pretty ? "\t".repeat(depth) : ""
        let attributes = ""
        let text = null
        const children = []
        for (const [key, item] of Object.entries(value)) {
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

    const roots = Object.entries(document)
    if (roots.length !== 1) throw new Error("Document must have exactly one root.")
    emit(roots[0][0], roots[0][1], 0)
    return out.join("")
}
