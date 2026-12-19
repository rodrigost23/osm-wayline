// Name comparison and clean-up, element ids, grid arithmetic, and XML.
import assert from "node:assert/strict"
import { test } from "node:test"
import { elementId, splitElementId } from "../src/engine/elementId.ts"
import { extract, tokenRatio } from "../src/engine/fuzz.ts"
import { bboxFromGridCells, bboxString, extendBboxMeters, floorDiv, gridCells, haversineDistance } from "../src/engine/geo.ts"
import { extractNumbers, normalizeName } from "../src/engine/names.ts"
import { stopFromData } from "../src/engine/stops.ts"
import { buildXml, parseXml } from "../src/engine/xml.ts"

const close = (actual: number, expected: number, delta = 1e-9) => assert.ok(Math.abs(actual - expected) <= delta, `${actual} != ${expected}`)

test("token ratio", () => {
    assert.equal(tokenRatio("main street", "street main"), 100)
    assert.equal(tokenRatio("main street", "main street 001"), 100)
    assert.equal(tokenRatio("", "main"), 0)
    // values from the rapidfuzz library
    close(tokenRatio("main street", "rynek"), 25)
    close(tokenRatio("dworzec główny 001", "dworzec 002"), 77.77777777777777)
    close(tokenRatio("north station", "n station 12"), 73.6842105263158)
    close(tokenRatio("bay 003 16103", "aurora village transit center bay 003 16103"), 100)
})

test("extract orders by score, then by position", () => {
    const result = extract("main street", ["rynek", "street main", "main street", "main"], { scoreCutoff: 89 })
    assert.deepEqual(
        result.map(([choice, , index]) => [choice, index]),
        [
            ["street main", 1],
            ["main street", 2],
            ["main", 3],
        ],
    )
    assert.equal(extract("a", ["a", "a", "a"], { limit: 2 }).length, 2)
})

test("name clean-up", () => {
    assert.equal(normalizeName("  Main   St \n 5 ", { whitespace: true }), "Main St 5")
    assert.equal(normalizeName("Bay 3", { lower: true, number: true }), "bay 003")
    assert.equal(normalizeName("Stop 12 / 7a", { lower: true, special: true, number: true }), "stop 012  7a")
    // letters of other alphabets are word characters: no padding inside words
    assert.equal(normalizeName("Żółta 7 é5", { lower: true, special: true, number: true }), "żółta 007 é5")
    assert.equal(normalizeName("Main St (16103)", { lower: true, special: true, number: true }), "main st 16103")
})

test("numbers in a name", () => {
    assert.deepEqual([...extractNumbers("Bay 007, stop 12 and 0")].sort(), ["0", "12", "7"])
    assert.equal(extractNumbers("no digits").size, 0)
})

test("stop names include the local ref and refs", () => {
    const stop = stopFromData({
        type: "node",
        id: 5,
        lat: 1,
        lon: 2,
        tags: { name: "Main St", local_ref: "B", "ref:operator": "12; 13", ref: "7", public_transport: "platform", highway: "bus_stop" },
    })
    assert.equal(stop.name, "Main St B (7;operator:12;operator:13)")
    assert.equal(stop.groupName, "main st b 007operator012operator013")
    assert.deepEqual(stop.latLng, [1, 2])
    assert.equal(stop.id, "5")
    assert.equal(stop.member, null)

    // a local ref that the name already ends with is not repeated
    const bay = stopFromData({ type: "node", id: 6, lat: 1, lon: 2, tags: { name: "Center Bay 3", local_ref: "Bay 3", public_transport: "stop_position" } })
    assert.equal(bay.name, "Center Bay 3")
    assert.equal(bay.highway, null)

    assert.throws(() => stopFromData({ type: "node", id: 7, lat: 1, lon: 2, tags: { name: "x", public_transport: "station" } }))
})

test("element ids", () => {
    assert.equal(elementId(12), "12")
    assert.equal(elementId(12, 2, 5), "12_2_5")
    assert.deepEqual(splitElementId("12"), { id: 12, extraNum: null, maxNum: null })
    assert.deepEqual(splitElementId("12_2_5"), { id: 12, extraNum: 2, maxNum: 5 })
    assert.throws(() => elementId(12, 6, 5))
})

test("grid cells use the exact quotient", () => {
    // 0.07 / 0.01 is 7.000000000000001 in floating point; these are the exact floors
    assert.equal(floorDiv(0.07, 0.01), 7)
    assert.equal(floorDiv(47.6, 0.01), 4760)
    assert.equal(floorDiv(-122.34, 0.01), -12235)
    assert.equal(floorDiv(-0.005, 0.01), -1)
    assert.equal(floorDiv(0, 0.01), 0)

    assert.deepEqual(gridCells({ minlat: 47.601, minlon: -122.339, maxlat: 47.611, maxlon: -122.331 }), [
        { x: -12234, y: 4760 },
        { x: -12234, y: 4761 },
    ])
    assert.equal(gridCells({ minlat: 0.005, minlon: 0.005, maxlat: 0.005, maxlon: 0.005 }, 1).length, 9)
})

test("bounding boxes", () => {
    assert.equal(bboxString(bboxFromGridCells(-12234, 4760)), "47.600000,-122.340000,47.610000,-122.330000")
    assert.equal(bboxString(bboxFromGridCells(-12234, 4760, -12232, 4761)), "47.600000,-122.340000,47.620000,-122.310000")
    // a box that ends at cell 0 (the equator, the prime meridian) is not cut short
    assert.equal(bboxString(bboxFromGridCells(-2, -2, 0, 0)), "-0.020000,-0.020000,0.010000,0.010000")

    const extended = extendBboxMeters({ minlat: 47.6, minlon: -122.34, maxlat: 47.61, maxlon: -122.33 }, 250)
    close(haversineDistance([47.6, -122.34], [extended.minlat, -122.34]), 250, 1e-6)
    close(haversineDistance([47.6, -122.34], [47.6, extended.minlon]), 250, 1e-3)
})

test("XML: reading", () => {
    const text =
        '<?xml version="1.0" encoding="UTF-8"?>\n<!-- comment -->\n<osm version="0.6">\n' +
        ' <way id="1" user="a &amp; &quot;b&quot; &#233;&#x1F68C;">\n  <nd ref="2"/><nd ref="3"/>\n  <tag k="name" v="it\'s &lt;x&gt;"/>\n </way>\n</osm>'

    assert.deepEqual(parseXml(text), {
        osm: {
            "@version": "0.6",
            way: { "@id": "1", "@user": 'a & "b" é🚌', nd: [{ "@ref": "2" }, { "@ref": "3" }], tag: { "@k": "name", "@v": "it's <x>" } },
        },
    })

    const converted = parseXml(text, { forceList: ["way", "tag"], convertAttribute: (name, value) => (name === "id" || name === "ref" ? Number(value) : value) })
    assert.equal(converted.osm.way[0]["@id"], 1)
    assert.deepEqual(converted.osm.way[0].nd, [{ "@ref": 2 }, { "@ref": 3 }])
    assert.ok(Array.isArray(converted.osm.way[0].tag))

    assert.deepEqual(parseXml("<a>text <![CDATA[<raw>]]></a>"), { a: { "#text": "text<raw>" } })
    assert.deepEqual(parseXml("<diffResult/>"), { diffResult: {} })
    assert.throws(() => parseXml("<a><b></a>"))
    assert.throws(() => parseXml("<a>"))
})

test("XML: writing", () => {
    const document = {
        osmChange: {
            "@version": "0.6",
            create: { way: [] },
            modify: { way: [{ "@id": 1, "@visible": true, nd: [{ "@ref": 2 }], tag: [{ "@k": "a", "@v": 'x & "y" <z>' }, { "@k": "b", "@v": "it's \"q\"\n" }] }] },
        },
    }
    assert.equal(
        buildXml(document, { pretty: true }),
        '<?xml version="1.0" encoding="utf-8"?>\n' +
            '<osmChange version="0.6">\n' +
            "\t<create></create>\n" +
            "\t<modify>\n" +
            '\t\t<way id="1" visible="true">\n' +
            '\t\t\t<nd ref="2"></nd>\n' +
            "\t\t\t<tag k=\"a\" v='x &amp; \"y\" &lt;z&gt;'></tag>\n" +
            '\t\t\t<tag k="b" v="it\'s &quot;q&quot;&#10;"></tag>\n' +
            "\t\t</way>\n" +
            "\t</modify>\n" +
            "</osmChange>",
    )
    assert.equal(buildXml({ osm: { changeset: { tag: [{ "@k": "a", "@v": "b" }] } } }), '<?xml version="1.0" encoding="utf-8"?>\n<osm><changeset><tag k="a" v="b"></tag></changeset></osm>')

    // what is written can be read back
    assert.deepEqual(parseXml(buildXml(document, { pretty: true }), { forceList: ["way", "nd", "tag"] }).osmChange.modify.way[0].tag[1], {
        "@k": "b",
        "@v": 'it\'s "q"\n',
    })
    assert.throws(() => buildXml({ a: {}, b: {} }))
})
