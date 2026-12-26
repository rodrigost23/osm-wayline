// Site configuration. Edit this file for your deployment.
export const config = {
    // OAuth 2 client ID of an application registered at
    // https://www.openstreetmap.org/oauth2/applications
    //   - Redirect URI: the URL this page is served from, followed by oauth-callback.html
    //   - Confidential application: no (this is a browser app, it uses PKCE)
    //   - Permissions: read_prefs, write_api
    // A client ID is not a secret. Leave empty to disable login and uploading;
    // loading, editing and downloading .osc files still work.
    osmClientId: "y9-pRJ4xyEfCE9W7X-U8aFCc2b0ONuGAfQoUK1BnASo",

    // Overpass interpreters, used when the visitor picks Overpass under
    // "Download from" in Settings, until they set their own there. Tried in order.
    defaultOverpassUrls: ["https://overpass-api.de/api/interpreter"],

    // Postpass interpreter, where map data comes from unless the visitor picks
    // Overpass under "Download from" in Settings, until they set their own there.
    defaultPostpassUrl: "https://postpass.geofabrik.de/api/interpreter",

    // Link to the source code of this deployment (the licence, AGPL-3.0, asks
    // for one). Leave empty to hide the link.
    repositoryUrl: "https://github.com/rodrigost23/osm-wayline",
}
