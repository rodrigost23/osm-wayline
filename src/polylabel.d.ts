// polylabel ships no types of its own
declare module "polylabel" {
    // The point inside a polygon (its outer ring, then its holes) farthest from any edge of it,
    // found to within `precision`, in the units of the points.
    export default function polylabel(polygon: [number, number][][], precision?: number): [number, number]
}
