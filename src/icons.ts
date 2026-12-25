// The icons of the page: the Material Symbols (Outlined, weight 500), each as its SVG from the
// @material-symbols/svg-500 package, so they take the colour of the text around them.
// The OpenStreetMap logo, a trademark of the OpenStreetMap Foundation, is from simple-icons.
import openstreetmap from "simple-icons/icons/openstreetmap.svg?raw"
import u_turn_left from "@material-symbols/svg-500/outlined/u_turn_left.svg?raw"
import undo from "@material-symbols/svg-500/outlined/undo.svg?raw"
import redo from "@material-symbols/svg-500/outlined/redo.svg?raw"
import delete_icon from "@material-symbols/svg-500/outlined/delete.svg?raw"
import search from "@material-symbols/svg-500/outlined/search.svg?raw"
import travel_explore from "@material-symbols/svg-500/outlined/travel_explore.svg?raw"
import arrow_back from "@material-symbols/svg-500/outlined/arrow_back.svg?raw"
import arrow_forward from "@material-symbols/svg-500/outlined/arrow_forward.svg?raw"
import open_in_new from "@material-symbols/svg-500/outlined/open_in_new.svg?raw"
import refresh from "@material-symbols/svg-500/outlined/refresh.svg?raw"
import add from "@material-symbols/svg-500/outlined/add.svg?raw"
import remove from "@material-symbols/svg-500/outlined/remove.svg?raw"
import sync from "@material-symbols/svg-500/outlined/sync.svg?raw"
import download from "@material-symbols/svg-500/outlined/download.svg?raw"
import edit from "@material-symbols/svg-500/outlined/edit.svg?raw"
import error from "@material-symbols/svg-500/outlined/error.svg?raw"
import close from "@material-symbols/svg-500/outlined/close.svg?raw"
import layers from "@material-symbols/svg-500/outlined/layers.svg?raw"
import login from "@material-symbols/svg-500/outlined/login.svg?raw"
import logout from "@material-symbols/svg-500/outlined/logout.svg?raw"
import check from "@material-symbols/svg-500/outlined/check.svg?raw"
import check_circle from "@material-symbols/svg-500/outlined/check_circle.svg?raw"
import my_location from "@material-symbols/svg-500/outlined/my_location.svg?raw"
import location_disabled from "@material-symbols/svg-500/outlined/location_disabled.svg?raw"
import warning from "@material-symbols/svg-500/outlined/warning.svg?raw"
import link from "@material-symbols/svg-500/outlined/link.svg?raw"
import link_off from "@material-symbols/svg-500/outlined/link_off.svg?raw"
import directions_bus from "@material-symbols/svg-500/outlined/directions_bus.svg?raw"
import tram from "@material-symbols/svg-500/outlined/tram.svg?raw"
import subway from "@material-symbols/svg-500/outlined/subway.svg?raw"
import train from "@material-symbols/svg-500/outlined/train.svg?raw"
import commute from "@material-symbols/svg-500/outlined/commute.svg?raw"
import help from "@material-symbols/svg-500/outlined/help.svg?raw"
import tune from "@material-symbols/svg-500/outlined/tune.svg?raw"
import code from "@material-symbols/svg-500/outlined/code.svg?raw"
import start from "@material-symbols/svg-500/outlined/start.svg?raw"
import sports_score from "@material-symbols/svg-500/outlined/sports_score.svg?raw"
import resume from "@material-symbols/svg-500/outlined/resume-fill.svg?raw"
import person from"@material-symbols/svg-500/outlined/person.svg?raw"
import more_horiz from "@material-symbols/svg-500/outlined/more_horiz.svg?raw"
import swap_vert from "@material-symbols/svg-500/outlined/swap_vert.svg?raw"
import alt_route from "@material-symbols/svg-500/outlined/alt_route.svg?raw"
import call_split from "@material-symbols/svg-500/outlined/call_split.svg?raw"
import chevron_left from "@material-symbols/svg-500/outlined/chevron_left.svg?raw"
import chevron_right from "@material-symbols/svg-500/outlined/chevron_right.svg?raw"
import expand_more from "@material-symbols/svg-500/outlined/keyboard_arrow_down.svg?raw"
import expand_less from "@material-symbols/svg-500/outlined/keyboard_arrow_up.svg?raw"
import tag from "@material-symbols/svg-500/outlined/tag.svg?raw"
import filter_list from "@material-symbols/svg-500/outlined/filter_list.svg?raw"
import sync_problem from "@material-symbols/svg-500/outlined/sync_problem.svg?raw"
import ads_click from "@material-symbols/svg-500/outlined/ads_click.svg?raw"
// the Material bus with a pantograph added (see the file), the same glyph as the trolleybus pins on the map
import trolleybus from "./trolleybus.svg?raw"

const SOURCES: Record<string, string> = {
    u_turn_left, undo, redo, delete: delete_icon, search, travel_explore, arrow_back, arrow_forward, open_in_new,
    refresh, add, remove, sync, download, edit, error, close, layers, login, logout, check, check_circle, my_location,
    location_disabled, warning, link, link_off, directions_bus, tram, subway, train, commute, help, tune,
    code, start, resume, sports_score,person, more_horiz, trolleybus, ads_click,
    swap_vert, alt_route, call_split, chevron_left, chevron_right, expand_more, expand_less, sync_problem, tag, filter_list,
    openstreetmap,
}

// The SVG of the icon with that name, to put in the HTML.
export const iconSvg = (name: string): string => {
    const source = SOURCES[name]
    if (source === undefined) throw new Error(`there is no icon named ${name}`)
    // without its <title>, which the browser would show as a tooltip over the button's own
    return source.trim().replace(/<title>.*?<\/title>/, "").replace("<svg ",'<svg class="icon-svg" aria-hidden="true" focusable="false" ')
}

// Puts the icon named in each element's data-icon into it, for the icons written into the HTML.
export const hydrateIcons = (root: ParentNode = document): void => {
    for (const element of root.querySelectorAll<HTMLElement>("[data-icon]")) element.innerHTML = iconSvg(element.dataset["icon"] ?? "")
}
