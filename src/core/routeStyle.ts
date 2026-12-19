// The background made for editing routes: the OSMF's vector tiles, in the
// Shortbread schema (https://shortbread-tiles.org/schema/1.1/), drawn so that
// what matters when choosing ways and stops stands out: the roads and what
// kind they are, their names, bus-only roads, tram track and the stops. The
// rest is kept quiet, and the roads are in sand and grey so that nothing in
// them is taken for the orange route drawn over them. Shops, amenities and
// house numbers are left out.
//
// The tiles carry no bus access, no platforms or stop positions and no
// routes (see https://github.com/watmildon/humPTy-osm/issues/24 and the
// schema): the page draws those from its own data.
//
// Zoom levels here are MapLibre's, one less than those of OpenStreetMap: 15
// here is zoom 16 on openstreetmap.org. The tiles go to 14, and are enlarged
// beyond it.

const TILES = "https://vector.openstreetmap.org/shortbread_v1/{z}/{x}/{y}.mvt"
const GLYPHS = "https://vector.openstreetmap.org/styles/shortbread/fonts/{fontstack}/{range}.pbf"
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'

// A MapLibre expression, and a layer, as this file builds them.
type Expression = unknown[]
export type Layer = {
    id: string
    type: string
    source?: string
    "source-layer"?: string
    minzoom?: number
    filter?: Expression
    layout?: Record<string, unknown>
    paint?: Record<string, unknown>
}
// [[zoom, pixels], ...]; the pixels may be an expression
type ZoomStops<Value = number> = [zoom: number, value: Value][]
// in a tunnel, on the ground or on a bridge
type Structure = "tunnel" | "ground" | "bridge"

const SOURCE = "shortbread"
const REGULAR = ["noto_sans_regular"]
const BOLD = ["noto_sans_bold"]

// The colours, light and dark (the dark one for the page's dark mode of the
// map, see map.ts).
const LIGHT = {
    land: "#f4f3f0",
    urban: "#efedea",
    industrial: "#ecebe8",
    green: "#e2ebd8",
    wood: "#d7e4cc",
    water: "#c3d6e6",
    waterLabel: "#4d7293",
    building: "#e3e0db",
    buildingEdge: "#d3cfc8",
    parking: "#ebeae6",
    pedestrianArea: "#ebe8e3",
    boundary: "#b9a9c4",
    bridgeCasing: "#8a8173",

    // roads: fill and casing, by class
    major: "#f3dfb2",
    majorCasing: "#c2a46c",
    primary: "#f8e9c6",
    primaryCasing: "#c9b083",
    secondary: "#fcf4df",
    secondaryCasing: "#c6b9a0",
    minor: "#ffffff",
    minorCasing: "#c4beb5",
    service: "#ffffff",
    serviceCasing: "#d2ccc3",
    pedestrian: "#f2efea",
    pedestrianCasing: "#cdc6bc",
    // bus-only roads (highway=busway, bus_guideway)
    bus: "#dce8f7",
    busCasing: "#5b82b5",
    track: "#b59f84",
    path: "#b0a597",

    rail: "#8c8c8c",
    railDashes: "#ffffff",
    tram: "#5e5e66",

    streetLabel: "#2f2c28",
    majorLabel: "#1f1c18",
    labelHalo: "rgba(255,255,255,0.9)",
    placeLabel: "#6a655f",
    busStop: "#2f6db5",
    tramStop: "#8a3fa0",
    stopEdge: "#ffffff",
    // stop names as dark as the streets' (contrast about 11:1 on white), still blue
    stopLabel: "#1b3a60",
    tramStopLabel: "#6a2580",
    stationLabel: "#7a4f9a",
}

type Colours = typeof LIGHT

// Dark: roads lighter than the ground, with dark edges; the main roads in
// dull ochre, still apart from the orange route.
const DARK: Colours = {
    land: "#1f2124",
    urban: "#232529",
    industrial: "#25262a",
    green: "#1f2a22",
    wood: "#1b281e",
    water: "#16283a",
    waterLabel: "#7fa6c9",
    building: "#2b2d32",
    buildingEdge: "#36383e",
    parking: "#27292d",
    pedestrianArea: "#2a2c30",
    boundary: "#6f6080",
    bridgeCasing: "#0c0c0d",

    major: "#6b5633",
    majorCasing: "#141516",
    primary: "#5b4e36",
    primaryCasing: "#141516",
    secondary: "#4a4740",
    secondaryCasing: "#141516",
    minor: "#3d4046",
    minorCasing: "#141516",
    service: "#34373c",
    serviceCasing: "#141516",
    pedestrian: "#33353a",
    pedestrianCasing: "#141516",
    bus: "#284563",
    busCasing: "#5d8ccc",
    track: "#6e624f",
    path: "#5f5a52",

    rail: "#77777d",
    railDashes: "#1f2124",
    tram: "#a9a9b6",

    streetLabel: "#d6d2ca",
    majorLabel: "#efebe3",
    labelHalo: "rgba(20,21,23,0.9)",
    placeLabel: "#9a958d",
    busStop: "#5b9be6",
    tramStop: "#c27ad8",
    stopEdge: "#1f2124",
    stopLabel: "#bcd7f5",
    tramStopLabel: "#dcaaec",
    stationLabel: "#c99be2",
}

const kindIn = (...kinds: string[]): Expression => ["in", ["get", "kind"], ["literal", kinds]]
const is = (field: string): Expression => ["==", ["get", field], true]
const isNot = (field: string): Expression => ["!=", ["get", field], true]

// A width that grows with the zoom: [[zoom, pixels], ...].
const byZoom = (stops: ZoomStops<number | Expression>): Expression => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops.flat()]
const linear = (stops: ZoomStops): Expression => ["interpolate", ["linear"], ["zoom"], ...stops.flat()]
// the casing round a road: its width and some on each side
const casingStops = (stops: ZoomStops): ZoomStops => stops.map(([zoom, width]) => [zoom, width + (zoom < 13 ? 0.8 : zoom < 15 ? 1.5 : 2.5)])

type Road = { id: string; kinds: string[]; fill: string; casing: string; minzoom: number; widths: ZoomStops }

// The roads, least first: a later class is drawn over an earlier one where
// they meet. widths: [[zoom, pixels]] of the fill.
const roads = (c: Colours): Road[] => [
    {
        id: "service",
        kinds: ["service"],
        fill: c.service,
        casing: c.serviceCasing,
        minzoom: 13,
        widths: [
            [13, 0.6],
            [15, 2.5],
            [17, 8],
            [19, 20],
        ],
    },
    {
        id: "pedestrian",
        kinds: ["pedestrian", "living_street"],
        fill: c.pedestrian,
        casing: c.pedestrianCasing,
        minzoom: 13,
        widths: [
            [13, 0.8],
            [15, 3.5],
            [17, 11],
            [19, 30],
        ],
    },
    {
        id: "minor",
        kinds: ["residential", "unclassified", "road"],
        fill: c.minor,
        casing: c.minorCasing,
        minzoom: 11,
        widths: [
            [11, 0.5],
            [13, 1.5],
            [15, 4.5],
            [17, 13],
            [19, 36],
        ],
    },
    {
        id: "bus",
        kinds: ["busway", "bus_guideway"],
        fill: c.bus,
        casing: c.busCasing,
        minzoom: 11,
        widths: [
            [11, 0.5],
            [13, 1.5],
            [15, 4.5],
            [17, 13],
            [19, 36],
        ],
    },
    {
        id: "tertiary",
        kinds: ["tertiary"],
        fill: c.secondary,
        casing: c.secondaryCasing,
        minzoom: 9,
        widths: [
            [9, 0.6],
            [12, 1.5],
            [15, 5.5],
            [17, 15],
            [19, 40],
        ],
    },
    {
        id: "secondary",
        kinds: ["secondary"],
        fill: c.secondary,
        casing: c.secondaryCasing,
        minzoom: 8,
        widths: [
            [8, 0.6],
            [12, 2],
            [15, 6.5],
            [17, 17],
            [19, 44],
        ],
    },
    {
        id: "primary",
        kinds: ["primary"],
        fill: c.primary,
        casing: c.primaryCasing,
        minzoom: 7,
        widths: [
            [7, 0.6],
            [12, 2.5],
            [15, 7.5],
            [17, 19],
            [19, 48],
        ],
    },
    {
        id: "major",
        kinds: ["trunk", "motorway"],
        fill: c.major,
        casing: c.majorCasing,
        minzoom: 4,
        widths: [
            [4, 0.5],
            [8, 1],
            [12, 3],
            [15, 8.5],
            [17, 21],
            [19, 52],
        ],
    },
]

// Ways for walking and cycling: faint, and only close in.
const PATH_KINDS = ["footway", "path", "cycleway", "steps", "bridleway"]

// The track that trams run on, and other railways.
const TRAM_KINDS = ["tram", "light_rail"]
const RAIL_KINDS = ["rail", "narrow_gauge", "funicular", "monorail", "subway"]

// Roads, paths and railways in one of the three structures: in a tunnel, on
// the ground or on a bridge, each drawn over the one before. Casings first,
// so that where roads meet their fills join.
const streetLayers = (c: Colours) => (structure: Structure) => {
    const filter = (more: Expression) => {
        const where = structure === "tunnel" ? is("tunnel") : structure === "bridge" ? is("bridge") : ["all", isNot("tunnel"), isNot("bridge")]
        return ["all", where, more]
    }
    const tunnel = structure === "tunnel"
    const layers: Layer[] = []

    layers.push({
        id: `${structure}-paths`,
        type: "line",
        source: SOURCE,
        "source-layer": "streets",
        minzoom: 15,
        filter: filter(kindIn(...PATH_KINDS)),
        layout: { "line-cap": "butt" },
        paint: {
            "line-color": c.path,
            "line-width": byZoom([
                [15, 0.7],
                [17, 1.5],
                [19, 3],
            ]),
            "line-dasharray": [2, 1.5],
            "line-opacity": tunnel ? 0.4 : 0.8,
        },
    })
    layers.push({
        id: `${structure}-tracks`,
        type: "line",
        source: SOURCE,
        "source-layer": "streets",
        minzoom: 13,
        filter: filter(kindIn("track")),
        paint: {
            "line-color": c.track,
            "line-width": byZoom([
                [13, 0.7],
                [17, 2.5],
                [19, 5],
            ]),
            "line-dasharray": [3, 1],
            "line-opacity": tunnel ? 0.4 : 0.9,
        },
    })

    for (const road of roads(c))
        layers.push({
            id: `${structure}-${road.id}-casing`,
            type: "line",
            source: SOURCE,
            "source-layer": "streets",
            minzoom: road.minzoom,
            filter: filter(kindIn(...road.kinds)),
            layout: { "line-cap": tunnel ? "butt" : "round", "line-join": "round" },
            paint: {
                "line-color": structure === "bridge" ? c.bridgeCasing : road.casing,
                "line-width": byZoom(casingStops(road.widths)),
                ...(tunnel && { "line-dasharray": [3, 2], "line-opacity": 0.6 }),
            },
        })
    for (const road of roads(c))
        layers.push({
            id: `${structure}-${road.id}`,
            type: "line",
            source: SOURCE,
            "source-layer": "streets",
            minzoom: road.minzoom,
            filter: filter(kindIn(...road.kinds)),
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
                "line-color": road.fill,
                "line-width": byZoom(road.widths),
                ...(tunnel && { "line-opacity": 0.5 }),
            },
        })

    // railways: a grey line with white dashes in it; tram track, which buses
    // often share the street with, solid and darker
    layers.push({
        id: `${structure}-rail`,
        type: "line",
        source: SOURCE,
        "source-layer": "streets",
        minzoom: 8,
        filter: filter(["all", kindIn(...RAIL_KINDS), ["!", ["has", "service"]]]),
        paint: {
            "line-color": c.rail,
            "line-width": byZoom([
                [8, 0.8],
                [13, 1.5],
                [17, 3],
            ]),
            "line-opacity": tunnel ? 0.35 : 1,
        },
    })
    if (!tunnel)
        layers.push({
            id: `${structure}-rail-dashes`,
            type: "line",
            source: SOURCE,
            "source-layer": "streets",
            minzoom: 12,
            filter: filter(["all", kindIn(...RAIL_KINDS), ["!", ["has", "service"]]]),
            paint: {
                "line-color": c.railDashes,
                "line-width": byZoom([
                    [12, 0.6],
                    [17, 1.5],
                ]),
                "line-dasharray": [4, 4],
            },
        })
    layers.push({
        id: `${structure}-tram`,
        type: "line",
        source: SOURCE,
        "source-layer": "streets",
        minzoom: 11,
        filter: filter(kindIn(...TRAM_KINDS)),
        paint: {
            "line-color": c.tram,
            "line-width": byZoom([
                [11, 0.8],
                [15, 1.8],
                [17, 3],
            ]),
            "line-opacity": tunnel ? 0.4 : 1,
        },
    })

    return layers
}

const GREEN_KINDS = [
    "park",
    "garden",
    "grass",
    "meadow",
    "village_green",
    "recreation_ground",
    "playground",
    "allotments",
    "cemetery",
    "grave_yard",
    "golf_course",
    "heath",
    "scrub",
    "farmland",
    "orchard",
    "vineyard",
    "plant_nursery",
]
const WOOD_KINDS = ["forest", "wood"]
const URBAN_KINDS = ["residential", "commercial", "retail"]
const INDUSTRIAL_KINDS = ["industrial", "railway", "brownfield", "landfill", "quarry", "construction"]

const groundLayers = (c: Colours): Layer[] => [
    { id: "background", type: "background", paint: { "background-color": c.land } },
    {
        id: "ocean",
        type: "fill",
        source: SOURCE,
        "source-layer": "ocean",
        paint: { "fill-color": c.water },
    },
    {
        id: "land",
        type: "fill",
        source: SOURCE,
        "source-layer": "land",
        filter: kindIn(...GREEN_KINDS, ...WOOD_KINDS, ...URBAN_KINDS, ...INDUSTRIAL_KINDS),
        paint: {
            "fill-color": [
                "case",
                kindIn(...WOOD_KINDS),
                c.wood,
                kindIn(...GREEN_KINDS),
                c.green,
                kindIn(...INDUSTRIAL_KINDS),
                c.industrial,
                c.urban,
            ],
        },
    },
    {
        id: "parking",
        type: "fill",
        source: SOURCE,
        "source-layer": "sites",
        minzoom: 14,
        filter: kindIn("parking"),
        paint: { "fill-color": c.parking },
    },
    {
        id: "water",
        type: "fill",
        source: SOURCE,
        "source-layer": "water_polygons",
        paint: { "fill-color": c.water },
    },
    {
        id: "waterways",
        type: "line",
        source: SOURCE,
        "source-layer": "water_lines",
        minzoom: 9,
        filter: isNot("tunnel"),
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
            "line-color": c.water,
            // rivers and canals wider than streams (a zoom may only be at the top)
            "line-width": byZoom([
                [9, ["case", kindIn("river", "canal"), 1, 0]],
                [14, ["case", kindIn("river", "canal"), 3, 1]],
                [18, ["case", kindIn("river", "canal"), 12, 3]],
            ]),
        },
    },
    {
        id: "pedestrian-areas",
        type: "fill",
        source: SOURCE,
        "source-layer": "street_polygons",
        minzoom: 13,
        filter: ["all", kindIn("pedestrian"), isNot("tunnel")],
        paint: { "fill-color": c.pedestrianArea },
    },
    {
        id: "buildings",
        type: "fill",
        source: SOURCE,
        "source-layer": "buildings",
        minzoom: 14,
        paint: {
            "fill-color": c.building,
            "fill-outline-color": c.buildingEdge,
            "fill-opacity": linear([
                [14, 0],
                [14.5, 1],
            ]),
        },
    },
    {
        id: "boundaries",
        type: "line",
        source: SOURCE,
        "source-layer": "boundaries",
        filter: ["all", ["<=", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], true]],
        paint: {
            "line-color": c.boundary,
            "line-width": ["case", ["==", ["get", "admin_level"], 2], 1.5, 0.8],
            "line-dasharray": [4, 2],
        },
    },
]

// the stops in the tiles: highway=bus_stop and railway=tram_stop
const stopLayers = (c: Colours): Layer[] => [
    {
        id: "stops",
        type: "circle",
        source: SOURCE,
        "source-layer": "public_transport",
        minzoom: 13,
        filter: kindIn("bus_stop", "tram_stop"),
        paint: {
            "circle-color": ["case", kindIn("tram_stop"), c.tramStop, c.busStop],
            "circle-radius": linear([
                [13, 1.5],
                [15, 3],
                [18, 5],
            ]),
            "circle-stroke-color": c.stopEdge,
            "circle-stroke-width": linear([
                [13, 0.5],
                [15, 1.2],
            ]),
        },
    },
]

// The labels, last: names of streets over the roads; then those of the
// stops, stations and places.
const labelLayers = (c: Colours): Layer[] => [
    {
        id: "water-labels",
        type: "symbol",
        source: SOURCE,
        "source-layer": "water_polygons_labels",
        minzoom: 12,
        layout: { "text-field": ["get", "name"], "text-font": REGULAR, "text-size": 11, "text-max-width": 8 },
        paint: { "text-color": c.waterLabel, "text-halo-color": c.labelHalo, "text-halo-width": 1.2 },
    },
    {
        id: "street-labels-minor",
        type: "symbol",
        source: SOURCE,
        "source-layer": "street_labels",
        minzoom: 13,
        filter: kindIn("residential", "unclassified", "road", "living_street", "pedestrian", "service", "busway", "bus_guideway", "track"),
        layout: {
            "symbol-placement": "line",
            "text-field": ["get", "name"],
            "text-font": REGULAR,
            "text-size": linear([
                [13, 10],
                [15, 12],
                [17, 14],
            ]),
            "text-max-angle": 30,
            "symbol-spacing": 250,
        },
        paint: { "text-color": c.streetLabel, "text-halo-color": c.labelHalo, "text-halo-width": 1.6 },
    },
    {
        id: "street-labels-major",
        type: "symbol",
        source: SOURCE,
        "source-layer": "street_labels",
        minzoom: 10,
        filter: kindIn("motorway", "trunk", "primary", "secondary", "tertiary"),
        layout: {
            "symbol-placement": "line",
            "text-field": ["coalesce", ["get", "name"], ["get", "ref"]],
            "text-font": BOLD,
            "text-size": linear([
                [10, 10],
                [14, 12],
                [17, 15],
            ]),
            "text-max-angle": 30,
            "symbol-spacing": 300,
        },
        paint: { "text-color": c.majorLabel, "text-halo-color": c.labelHalo, "text-halo-width": 1.8 },
    },
    {
        id: "stop-labels",
        type: "symbol",
        source: SOURCE,
        "source-layer": "public_transport",
        minzoom: 16,
        filter: kindIn("bus_stop", "tram_stop"),
        layout: {
            "text-field": ["get", "name"],
            "text-font": REGULAR,
            "text-size": 12,
            "text-anchor": "left",
            // clear of the pin drawn over the stop, 13 pixels from its middle
            // to its edge (mapView.ts): 1.3 ems of 12 pixels
            "text-offset": [1.3, 0],
            "text-max-width": 8,
            "text-optional": true,
        },
        paint: {
            "text-color": ["case", kindIn("tram_stop"), c.tramStopLabel, c.stopLabel],
            "text-halo-color": c.labelHalo,
            "text-halo-width": 1.8,
        },
    },
    // in a colour of their own, so that "50th Street" the station is not
    // taken for a street
    {
        id: "station-labels",
        type: "symbol",
        source: SOURCE,
        "source-layer": "public_transport",
        minzoom: 13,
        filter: kindIn("station", "halt", "bus_station", "ferry_terminal"),
        layout: { "text-field": ["get", "name"], "text-font": BOLD, "text-size": 11, "text-max-width": 8 },
        paint: { "text-color": c.stationLabel, "text-halo-color": c.labelHalo, "text-halo-width": 1.6 },
    },
    {
        id: "place-labels",
        type: "symbol",
        source: SOURCE,
        "source-layer": "place_labels",
        filter: kindIn("city", "town", "village", "suburb", "quarter", "neighbourhood"),
        layout: {
            "text-field": ["get", "name"],
            "text-font": ["case", kindIn("city", "town"), ["literal", BOLD], ["literal", REGULAR]],
            "text-size": ["match", ["get", "kind"], "city", 16, "town", 14, "village", 12, 11],
            "text-transform": ["case", kindIn("suburb", "quarter", "neighbourhood"), "uppercase", "none"],
            "text-letter-spacing": ["case", kindIn("suburb", "quarter", "neighbourhood"), 0.08, 0],
            "text-max-width": 8,
        },
        paint: { "text-color": c.placeLabel, "text-halo-color": c.labelHalo, "text-halo-width": 1.5 },
    },
]

// dark: the dark colours
export const routeStyle = ({ dark = false } = {}) => {
    const c = dark ? DARK : LIGHT
    return {
        version: 8,
        name: dark ? "humpty-route-editing-dark" : "humpty-route-editing",
        glyphs: GLYPHS,
        sources: {
            [SOURCE]: { type: "vector", tiles: [TILES], minzoom: 0, maxzoom: 14, attribution: ATTRIBUTION },
        },
        layers: [...groundLayers(c), ...(["tunnel", "ground", "bridge"] as const).flatMap(streetLayers(c)), ...stopLayers(c), ...labelLayers(c)],
    }
}
