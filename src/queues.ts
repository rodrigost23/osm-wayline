// The page's two queues. One calculates the route again whenever the session
// changes (see core/routeQueue.ts). The other downloads more map around the
// ways the user adds to the route, and the same map again on request (see
// core/downloadQueue.ts).
import { createDownloadQueue } from "./core/downloadQueue.ts"
import { createRouteQueue } from "./core/routeQueue.ts"
import { call } from "./engineClient.ts"
import { hideDownloadBar, showDownloadBar } from "./map.ts"
import { session } from "./session.ts"
import type { EngineCall } from "./core/session.ts"

// TODO(ts-migration): the typed engine call does not fit EngineCall in core, so it is cast
export const routeQueue = createRouteQueue({ session, call: call as EngineCall })

const downloads = createDownloadQueue({
    session,
    // TODO(ts-migration): the typed engine call does not fit EngineCall in core, so it is cast
    call: call as EngineCall,
    onBusy: (busy) => (busy ? showDownloadBar() : hideDownloadBar()),
    onError: (error) => console.error(error),
})

// Downloads the loaded map again and keeps the user's changes. Resolves to
// false when the relation was closed in the meantime; rejects when it failed.
export const refreshMapData = (): Promise<boolean> => downloads.refresh()
