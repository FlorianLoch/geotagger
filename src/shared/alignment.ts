import { Temporal } from "@js-temporal/polyfill"
import type { PhotoFormat } from "./photo-formats"

export interface Position {
  latitude: number
  longitude: number
  elevation?: number
}

export interface TrackPoint extends Position {
  time: number | null
}

export interface Track {
  id: string
  name: string
  segments: (TrackPoint | null)[][]
  range: [number, number] | null
}

export interface Photo {
  id: string
  name: string
  format: PhotoFormat
  captured: string | null
  offset: string | null
  gps: Position | null
  hasSidecar: boolean
}

export interface Alignment {
  zone: string
  useEmbeddedOffset: boolean
  correction: number
  overwrite: boolean
  interpolateGaps: boolean
  elevation: boolean
  useSrtm: boolean
  preferSrtm: boolean
}

export type MatchStatus =
  | "matched"
  | "existing"
  | "removed"
  | "missing-time"
  | "timezone"
  | "invalid-time"
  | "no-track"
  | "track-gap"
  | "segment-gap"
  | "ambiguous"

type UnmatchedStatus = Exclude<MatchStatus, "matched" | "existing">

export type Match = { photo: Photo } & (
  | { status: "matched"; time?: number; position: Position; source: "gpx" | "gap" | "manual" }
  | { status: "existing"; time?: number; position: Position }
  | { status: UnmatchedStatus; time?: number; position?: undefined }
)

const matchLabels: Record<MatchStatus, string> = {
  matched: "Matched",
  existing: "Keeping existing GPS",
  removed: "Marker removed",
  "missing-time": "Capture timestamp missing",
  timezone: "Camera timezone needed",
  "invalid-time": "Invalid or ambiguous camera time",
  "no-track": "Outside GPX coverage",
  "track-gap": "Gap in GPX coverage",
  "segment-gap": "Between GPX segments",
  ambiguous: "Overlapping tracks disagree",
}

export function matchLabel(match: Match) {
  if (match.status === "matched") {
    if (match.source === "manual") return "Manual location"
    if (match.source === "gap") return "Interpolated across gap"
  }
  return matchLabels[match.status]
}

export type ManualLocations = Record<string, Position>

export function mapPosition(match: Match) {
  return match.status === "removed" ? null : (match.position ?? match.photo.gps)
}

type Capture = { photo: Photo } & (
  { time: number } | { status: "missing-time" | "timezone" | "invalid-time" }
)
type TimedPoint = TrackPoint & { time: number }
const maxGap = 5 * 60 * 1000

export function resolveCaptures(
  photos: Photo[],
  { zone, useEmbeddedOffset }: Pick<Alignment, "zone" | "useEmbeddedOffset">
): Capture[] {
  return photos.map((photo) => {
    if (!photo.captured) return { photo, status: "missing-time" }
    const timezone = (useEmbeddedOffset && photo.offset) || zone
    if (!timezone) return { photo, status: "timezone" }

    try {
      const wallClock = Temporal.PlainDateTime.from(photo.captured)
      const time = wallClock.toZonedDateTime(timezone, {
        disambiguation: "reject",
      }).epochMilliseconds
      return { photo, time }
    } catch {
      return { photo, status: "invalid-time" }
    }
  })
}

interface TrackIndex {
  runs: TimedPoint[][]
  gaps: [TimedPoint, TimedPoint][]
  coverage: [number, number][]
}

function timed(point: TrackPoint | null | undefined): TimedPoint | undefined {
  return point?.time != null ? { ...point, time: point.time } : undefined
}

export function indexTracks(tracks: Track[]): TrackIndex {
  const index: TrackIndex = { runs: [], gaps: [], coverage: [] }
  for (const track of tracks) {
    if (track.range) index.coverage.push(track.range)
    let previousEnd: TimedPoint | undefined
    for (const segment of track.segments) {
      const first = timed(segment[0])
      if (previousEnd && first && previousEnd.time < first.time)
        index.gaps.push([previousEnd, first])
      previousEnd = timed(segment.at(-1))

      let run: TimedPoint[] = []
      for (const raw of segment) {
        const point = timed(raw)
        const previous = run.at(-1)
        if (
          !point ||
          (previous && (point.time <= previous.time || point.time - previous.time > maxGap))
        ) {
          if (run.length) index.runs.push(run)
          run = []
        }
        if (point) run.push(point)
      }
      if (run.length) index.runs.push(run)
    }
  }
  return index
}

function positionAt(run: TimedPoint[], time: number): Position | undefined {
  if (time < run[0].time || time > run.at(-1)!.time) return undefined
  let left = 0
  let right = run.length - 1
  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (run[middle].time < time) left = middle + 1
    else right = middle
  }

  const after = run[left]
  if (after.time === time) {
    return { latitude: after.latitude, longitude: after.longitude, elevation: after.elevation }
  }

  const before = run[left - 1]
  const fraction = (time - before.time) / (after.time - before.time)
  const longitudeDelta = ((after.longitude - before.longitude + 540) % 360) - 180
  const longitude = ((before.longitude + fraction * longitudeDelta + 540) % 360) - 180
  return {
    latitude: before.latitude + fraction * (after.latitude - before.latitude),
    longitude,
    elevation:
      before.elevation !== undefined && after.elevation !== undefined
        ? before.elevation + fraction * (after.elevation - before.elevation)
        : undefined,
  }
}

function findPosition(runs: TimedPoint[][], time: number): Position | "ambiguous" | undefined {
  let position: Position | undefined
  for (const run of runs) {
    const candidate = positionAt(run, time)
    if (!candidate) continue
    if (
      position &&
      (Math.abs(position.latitude - candidate.latitude) > 1e-7 ||
        Math.abs(position.longitude - candidate.longitude) > 1e-7)
    ) {
      return "ambiguous"
    }
    position = candidate
  }
  return position
}

export function matchCaptures(
  captures: Capture[],
  index: TrackIndex,
  {
    correction,
    overwrite,
    interpolateGaps,
  }: Pick<Alignment, "correction" | "overwrite" | "interpolateGaps">,
  manual: ManualLocations = {},
  excluded?: ReadonlySet<string>
): Match[] {
  return captures.map((capture) => {
    const { photo } = capture
    const time = "time" in capture ? capture.time + correction * 1000 : undefined

    if (excluded?.has(photo.id)) return { photo, status: "removed", time }
    if (manual[photo.id]) {
      return { photo, status: "matched", source: "manual", time, position: manual[photo.id] }
    }
    if (photo.gps && !overwrite) return { photo, status: "existing", time, position: photo.gps }
    if ("status" in capture) return capture
    const timestamp = time!

    const directlyMatched = findPosition(index.runs, timestamp)
    if (directlyMatched === "ambiguous") return { photo, status: "ambiguous", time }
    if (directlyMatched)
      return { photo, status: "matched", source: "gpx", time, position: directlyMatched }

    const bracketing = index.gaps.filter(
      ([before, after]) => before.time < timestamp && timestamp < after.time
    )
    if (bracketing.length) {
      if (!interpolateGaps) return { photo, status: "segment-gap", time }
      const estimate = findPosition(bracketing, timestamp)
      if (estimate === "ambiguous") return { photo, status: "ambiguous", time }
      if (estimate) return { photo, status: "matched", source: "gap", time, position: estimate }
    }

    const covered = index.coverage.some(([from, to]) => from <= timestamp && timestamp <= to)
    return { photo, status: covered ? "track-gap" : "no-track", time }
  })
}
