// The part of the page's address that says where to show the map. No DOM.
//
// #map=zoom/latitude/longitude, as written by getLocationHash() in map.ts.
// A link can contain any numbers, so only a view MapLibre accepts is usable:
// latitude -90..90, longitude -180..180. Anything else is not a view at all.

// A view of the map: lat before lng, as in the rest of the page.
export type MapView = [lat: number, lng: number, zoom: number]

// hash: location.hash
// -> the view, or null
export const readMapHash = (hash: string): MapView | null => {
    const hashPattern = /map=(\d+)\/(-?\d+\.\d+)\/(-?\d+\.\d+)/
    const match = hash.match(hashPattern)
    if (match === null) return null

    // the pattern has three groups, and a match fills all of them
    // TODO(ts-migration): cast to unknown as [string, string, string, string], not checked
    const [, zoom, lat, lng] = match as unknown as [string, string, string, string]
    const view: MapView = [Number.parseFloat(lat), Number.parseFloat(lng), Number.parseInt(zoom, 10)]
    return Math.abs(view[0]) <= 90 && Math.abs(view[1]) <= 180 ? view : null
}

// The view to open the map at: the one in the address (a link to a place),
// else the one the map was left at last time (savedView: a "map=..." string
// as kept in storage, or null), else fallback.
export const initialMapView = (hash: string, savedView: string | null, fallback: MapView): MapView =>
    readMapHash(hash) ?? (savedView ? readMapHash(savedView) : null) ?? fallback
