// The part of the page's address that says where to show the map. No DOM.
//
// #map=zoom/latitude/longitude, as written by getLocationHash() in map.js.
// A link can contain any numbers, so only a view MapLibre accepts is usable:
// latitude -90..90, longitude -180..180. Anything else is not a view at all.
//
// hash: location.hash
// -> [lat, lng, zoom] (as the rest of the page, lat before lng), or null
export const readMapHash = (hash) => {
    const hashPattern = /map=(\d+)\/(-?\d+\.\d+)\/(-?\d+\.\d+)/
    const match = hash.match(hashPattern)
    if (match === null) return null

    const [, zoom, lat, lng] = match
    const view = [Number.parseFloat(lat), Number.parseFloat(lng), Number.parseInt(zoom, 10)]
    return Math.abs(view[0]) <= 90 && Math.abs(view[1]) <= 180 ? view : null
}

// The view to open the map at: the one in the address (a link to a place),
// else the one the map was left at last time (savedView: a "map=..." string
// as kept in storage, or null), else fallback.
// -> [lat, lng, zoom]
export const initialMapView = (hash, savedView, fallback) => readMapHash(hash) ?? (savedView ? readMapHash(savedView) : null) ?? fallback
