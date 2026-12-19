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

// The widest and the tallest box that is searched for routes (see routesInBox.ts).
// About what a full screen shows at zoom 14; in a city that is several hundred routes.
export const ROUTES_IN_BOX_MAX_SIDE = 0.2 // degrees

export const BUS_COLLECTION_SEARCH_AREA = 50 // meters
