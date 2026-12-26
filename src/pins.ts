// The Material Symbols in the pins of the map (see core/pins.ts for the pins themselves).
import directions_bus from "@material-symbols/svg-500/outlined/directions_bus.svg?raw"
import directions_railway from "@material-symbols/svg-500/outlined/directions_railway.svg?raw"
import directions_subway from "@material-symbols/svg-500/outlined/directions_subway.svg?raw"
import tram from "@material-symbols/svg-500/outlined/tram.svg?raw"
import resume from "@material-symbols/svg-500/outlined/resume-fill.svg?raw"
import sports_score from "@material-symbols/svg-500/outlined/sports_score.svg?raw"
import u_turn_left from "@material-symbols/svg-500/outlined/u_turn_left.svg?raw"
import { nudged, vehicleSymbols } from "./core/pins.ts"

// the vehicle on a platform's pin
export const VEHICLE_SYMBOLS = vehicleSymbols({ bus: directions_bus, tram, subway: directions_subway, train: directions_railway })

export const START_SYMBOL = resume
export const FINISH_SYMBOL = sports_score
// its arrowhead sticks out to the left, so that the arrow looks left of the middle
export const TURN_SYMBOL = nudged(u_turn_left, 34, 0)
