// The ways on the map: draws those of the session, and turns clicks on them
// into changes.
import { waysEntry } from "./core/history.ts"
import { visibleWayIds } from "./core/visibility.ts"
import { fitToBounds } from "./map.ts"
import { tagValue } from "./engine/tags.ts"
import { setMapHandlers, setRouteColour, showWays } from "./mapView.ts"
import { session } from "./session.ts"
import { showContextMenu } from "./waysEndpoint.ts"

// The route is drawn in its colour tag, with the changes made to it: session.tags already has
// them, so a colour taken off is gone from it too.
const drawColour = () => {
    setRouteColour(session.tags ? tagValue(session.tags, "colour") : null)
}

// Shown are the members of the route and the ways connected to them.
const draw = () => {
    drawColour()
    const ways = session.ways
    showWays(
        ways
            ? visibleWayIds(ways).map((wayId) => {
                  const way = ways[wayId]
                  if (!way) throw new Error(`Way ${wayId} is shown but not loaded`)
                  return way
              })
            : [],
    )
}

session.on("load", ({ data, merge }) => {
    draw()

    // a relation that was just opened is brought into view
    if (session.ways && !merge) fitToBounds(data["bounds"])
})

session.on("clear", draw)

session.on("edit", ({ changes }) => {
    if (changes.ways.length > 0) draw()
    else if ((changes.tags?.length ?? 0) > 0) drawColour()
})

setMapHandlers({
    wayClick: (wayId) => {
        const way = session.ways?.[wayId]

        // the first and the last way stay on the route
        if (!way || way.id === session.startWay?.id || way.id === session.stopWay?.id) return

        session.commit(waysEntry(way.member ? "Remove way" : "Add way", [way], !way.member))
    },
    wayContextMenu: (wayId, latLng) => {
        const way = session.ways?.[wayId]
        if (way) showContextMenu(latLng, way)
    },
})
