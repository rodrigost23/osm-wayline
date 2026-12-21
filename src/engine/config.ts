// Engine constants.
export const VERSION = "0.2.0"
export const CREATED_BY = `HumPTy-osm ${VERSION}`

export const DEFAULT_OVERPASS_API_INTERPRETER = "https://overpass-api.de/api/interpreter"
export const DEFAULT_POSTPASS_API_INTERPRETER = "https://postpass.geofabrik.de/api/interpreter"
export const OSM_API_URL = "https://api.openstreetmap.org/api"

export const TAG_MAX_LENGTH = 255

// Multi-fetch calls to the OSM API. The ids go in the URL, which the API
// limits to about 8000 characters.
export const OSM_MULTI_FETCH_SIZE = 500
export const OSM_MULTI_FETCH_CONCURRENCY = 4

// That many random bytes, in hexadecimal.
export const randomHex = (bytes: number): string => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("")

// Stands in for the changeset id until the changeset has been opened. The
// random part keeps it from matching anything in the data.
export const CHANGESET_ID_PLACEHOLDER = `__CHANGESET_ID_PLACEHOLDER__${randomHex(8)}__`

export const DOWNLOAD_RELATION_WAY_BB_EXPAND = 250 // meters
export const DOWNLOAD_RELATION_GRID_SIZE = 0.01 // degrees
export const DOWNLOAD_RELATION_GRID_CELL_EXPAND = 0.001 // degrees

// How often along a way the cells around it are looked for, in metres: well under
// the distance around the way that is downloaded, so that a cell the corridor only
// clips between two points looked at is still found.
export const DOWNLOAD_CORRIDOR_SAMPLE_STEP = 100

// The most cells one download asks for. A longer route is downloaded in parts of
// this many cells, one after the other, each a query an Overpass server can take:
// about a hundred kilometres of corridor along a road or a track.
export const DOWNLOAD_MAX_CELLS = 256

// What Overpass is told a download may need, in MiB: this much for each cell,
// and no less and no more than the bounds below. A busy server turns away a query
// that asks for its default of 512 MiB, while a cell dense with roads and stops
// takes a few tens of MiB to work through.
export const DOWNLOAD_MIB_PER_CELL = 32
export const DOWNLOAD_MIN_MIB = 128
export const DOWNLOAD_MAX_MIB = 512

// The widest and the tallest box that is searched for routes (see routesInBox.ts).
// About what a full screen shows at zoom 14; in a city that is several hundred routes.
export const ROUTES_IN_BOX_MAX_SIDE = 0.2 // degrees

export const BUS_COLLECTION_SEARCH_AREA = 50 // meters
