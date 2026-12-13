import type { Alignment, Match } from "../shared/alignment";
import { messageOf } from "../shared/results";
import type { SrtmLookup } from "./srtm";

export async function resolveElevation(
  match: Extract<Match, { status: "matched" }>,
  alignment: Alignment,
  terrain: SrtmLookup,
) {
  const position = { ...match.position };
  let note = "";
  if (!alignment.elevation) {
    delete position.elevation;
    return { position, note };
  }

  if (position.elevation !== undefined) {
    note = match.source === "gap" ? " · GPX elevation interpolated across gap" : " · GPX elevation";
  }
  if (alignment.useSrtm && (alignment.preferSrtm || position.elevation === undefined)) {
    try {
      const estimate = await terrain.elevation(position);
      if (estimate === undefined) {
        note += " · SRTM elevation unavailable";
      } else {
        position.elevation = estimate;
        note = " · SRTM terrain elevation";
      }
    } catch (error) {
      note += " · SRTM lookup failed (" + messageOf(error) + ")";
    }
  }
  return { position, note };
}
