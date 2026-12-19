// Stable names for what the engine reports, so that whoever uses it can tell
// one case from another without reading the English text, which may be
// reworded or translated. Imports nothing: the page uses these names as well.

// How much a warning matters. Only a route whose warnings are all LOW can be
// finished.
export const SEVERITY_LOW = 0
export const SEVERITY_HIGH = 1
export const SEVERITY_UNCHANGED = 10 // there is nothing to upload

// The `code` of a warning on a calculated route (see warnings.ts). `extra`
// holds ids where noted.
export const WARNING_WAYS_NOT_USED = "ways_not_used" // extra: the ids of the ways
// Unused ways go on from the route's end, or lead up to its start, which is
// then likely in the wrong place. extra: the way where the route may really
// end (or start), then the other ways of that group.
export const WARNING_WAYS_AFTER_END = "ways_after_end"
export const WARNING_WAYS_BEFORE_START = "ways_before_start"
export const WARNING_END_NOT_REACHED = "end_not_reached"
// The selected ways come in pieces that do not touch, and the start way and
// the end way are in different ones: the route cannot reach its end however it
// drives. One warning for each gap, in order from the start; while there is
// one, the ways that are not used, the end that is not reached and the stops
// that are not reached are not reported, as they may only follow from it. Ways that touch but cannot be
// driven (a one-way street against the route) are not a gap. High. extra: the
// ids of the two ways on either side of the gap, the one nearer the start
// first; ways: the same; ends: their ends nearest each other, [[lat, lng],
// [lat, lng]], in the same order; at: halfway between those.
export const WARNING_ROUTE_GAP = "route_gap"
export const WARNING_STOPS_FAR_AWAY = "stops_far_away" // extra: the ids of the stops
export const WARNING_STOPS_NOT_REACHED = "stops_not_reached" // extra: the ids of the stops
export const WARNING_TOO_FEW_STOPS = "too_few_stops"
export const WARNING_NOT_ROUNDTRIP = "not_roundtrip"
// The tag roundtrip is neither yes nor no, so the route is not taken for a
// roundtrip, whatever was meant. Low.
export const WARNING_ROUNDTRIP_VALUE = "roundtrip_value"
// The user took off tags that a route should have (see tags.ts). Low. Not
// given for a relation that never had them. extra: their keys.
export const WARNING_TAGS_REMOVED = "tags_removed"
export const WARNING_UNCHANGED = "unchanged"
// The relation has members that this editor did not load, as a stop or as a
// way to drive on, and so cannot show or change: they are kept as they are,
// where they are in the member list (https://github.com/watmildon/humPTy-osm/issues/19).
// Low. extra: them, as "type/id" ("node/9"), each once; members: the same as
// [{ type, id, role }], with id a number, for showing their roles.
export const WARNING_MEMBERS_NOT_LOADED = "members_not_loaded"
// A member with a stop or platform role that nothing loaded stands for, or
// whose role names the other kind than its tags (a stop position listed as a
// platform), and that the user has neither put on the route, replaced nor
// removed (see stops.findUnmatchedMembers). It is kept where it is until then,
// but the route cannot be finished. High. One warning for each member; extra:
// [its typed id]; members: [{ type, id, role }]; after: the typed id of the
// stop or platform on the route that the relation lists last before it, or
// null, so that the page can show it in its place among the stops.
export const WARNING_MEMBER_NOT_FOUND = "member_not_found"
export const WARNING_MEMBER_WRONG_ROLE = "member_wrong_role"
// Members the user chose to remove, or replaced with another stop: they leave
// the relation. Low. extra: their typed ids, in member order.
export const WARNING_MEMBERS_REMOVED = "members_removed"
// The route splits a way of another relation that this editor does not
// update, so it would be left as it is (see parentRelations.ts). One warning
// for each relation; extra: [the relation's id].
// It is broken, and should be fixed on OpenStreetMap: a restriction whose from
// way does not reach the via node, say.
export const WARNING_RELATION_INVALID = "relation_invalid"
// It is of a kind, or in a shape, that this editor does not update: the user
// has to change it in another editor.
export const WARNING_RELATION_NOT_UPDATED = "relation_not_updated"

// The route makes a turn that a turn restriction does not allow its vehicles
// (see turnRestrictions.ts). It does so only to reach its end or a member
// stop. Low: the route may be right and the restriction wrong, or missing its
// exception for buses. One warning for each restriction; extra: [the
// relation's id]; ways: the ids of the ways the route turns into against it;
// at: where the turn is, [lat, lng].
export const WARNING_TURN_RESTRICTION_BROKEN = "turn_restriction_broken"
// A turn restriction is why member ways are not used: the route drives up to
// the turn, and the turn onto them is not allowed. Low: it explains ways that
// another warning reports. One warning for each restriction; extra: [the
// relation's id]; ways: the ids of those ways; at: where the turn is.
export const WARNING_TURN_RESTRICTION_AVOIDED = "turn_restriction_avoided"

// The route drives ways one way and then back the other without reaching a
// member stop in between: a detour that serves nothing, which mostly means
// that ways are selected that the route does not take. Low: a bus may turn
// round like that. extra: the ids of the ways.
export const WARNING_DOUBLED_BACK = "doubled_back"

// The ways are too many to choose between: the search for the route gave up
// (see route.MAX_SEARCH_STEPS). The route is the best one it had by then,
// which may not be the best there is. High: fewer ways have to be selected.
export const WARNING_SEARCH_STOPPED = "search_stopped"

// The `code` of an error, where there is something particular to do about it.
// Other errors have none.
export const ERROR_OVERPASS_RATE_LIMITED = "overpass_rate_limited"
export const ERROR_OVERPASS_UNAVAILABLE = "overpass_unavailable"
export const ERROR_OVERPASS_UNREACHABLE = "overpass_unreachable"
export const ERROR_POSTPASS_REJECTED = "postpass_rejected"
export const ERROR_POSTPASS_UNAVAILABLE = "postpass_unavailable"
export const ERROR_POSTPASS_UNREACHABLE = "postpass_unreachable"
// The route calculation was stopped before it had finished.
export const ERROR_ROUTE_CANCELLED = "route_cancelled"
// A way changed on OpenStreetMap after it was downloaded: download the map again.
export const ERROR_WAY_CONFLICT = "way_conflict"
// The relation changed on OpenStreetMap after it was loaded: likewise.
export const ERROR_RELATION_CONFLICT = "relation_conflict"
// Uploading was refused: the route splits ways of relations that this editor
// does not update (see WARNING_RELATION_NOT_UPDATED). Exporting still works.
export const ERROR_RELATIONS_NOT_UPDATED = "relations_not_updated"
// The box to search for routes is larger than is searched: ask for a smaller one.
export const ERROR_AREA_TOO_LARGE = "area_too_large"
