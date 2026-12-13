import { expect, test } from "bun:test"
import {
  indexTracks,
  mapPosition,
  matchCaptures,
  resolveCaptures,
  type Photo,
  type Track,
  type TrackPoint,
} from "./alignment"

const photo: Photo = {
  id: "example",
  name: "example.dng",
  format: "DNG",
  captured: "2026-01-17T19:31:18",
  offset: "+07:00",
  gps: null,
  hasSidecar: false,
}
const start = Date.parse("2026-01-17T12:31:00Z")
const end = start + 150_000
const first: TrackPoint = { latitude: 13.741, longitude: 100.484, time: start, elevation: 10 }
const last: TrackPoint = { latitude: 13.745, longitude: 100.491, time: end, elevation: 20 }
const track: Track = {
  id: "track",
  name: "walk.gpx",
  segments: [[first, last]],
  range: [start, end],
}
const options = {
  zone: "Europe/Berlin",
  useEmbeddedOffset: true,
  correction: 120,
  overwrite: false,
  interpolateGaps: false,
}

test("uses the embedded camera offset before adding clock correction", () => {
  const captures = resolveCaptures([photo], options)
  const [match] = matchCaptures(captures, indexTracks([track]), options)
  expect(match.status).toBe("matched")
  expect(match.time).toBe(Date.parse("2026-01-17T12:33:18Z"))
  expect(match.position!.latitude).toBeCloseTo(13.74468, 6)
  expect(match.position!.elevation).toBeCloseTo(19.2, 6)
  const [overridden] = resolveCaptures([photo], { ...options, useEmbeddedOffset: false })
  expect("time" in overridden && overridden.time).toBe(Date.parse("2026-01-17T18:31:18Z"))
})

test("asks for an explicit offset when local DST time is ambiguous", () => {
  const [capture] = resolveCaptures(
    [{ ...photo, captured: "2026-10-25T02:30:00", offset: null }],
    options
  )
  expect("status" in capture && capture.status).toBe("invalid-time")
})

test("preserves existing GPS until replacement is enabled", () => {
  const captures = resolveCaptures([{ ...photo, gps: { latitude: -10, longitude: -20 } }], options)
  expect(matchCaptures(captures, indexTracks([track]), options)[0].status).toBe("existing")
  expect(
    matchCaptures(captures, indexTracks([track]), { ...options, overwrite: true })[0].status
  ).toBe("matched")
})

test("can estimate across segment boundaries in the same file", () => {
  const captures = resolveCaptures([photo], options)
  const segmented = { ...track, segments: [[first], [last]] }
  const index = indexTracks([segmented])
  const enabled = { ...options, interpolateGaps: true }
  expect(matchCaptures(captures, index, options)[0].status).toBe("segment-gap")
  const [estimate] = matchCaptures(captures, index, enabled)
  expect(estimate).toMatchObject({ status: "matched", source: "gap" })
  expect(estimate.position?.elevation).toBeCloseTo(19.2, 6)
  expect(matchCaptures(captures, indexTracks([segmented, track]), enabled)[0]).toMatchObject({
    status: "matched",
    source: "gpx",
  })
})

test("does not bridge invalid samples or long recording gaps within a segment", () => {
  const tracks: Track[] = [
    { ...track, segments: [[first, null, last]] },
    { ...track, segments: [[first, { ...last, time: null }, last]] },
    {
      ...track,
      range: [start, start + 360_000],
      segments: [[first, { ...last, time: start + 360_000 }]],
    },
    { ...track, segments: [[first, null], [last]] },
  ]
  const captures = resolveCaptures([photo], options)
  for (const candidate of tracks) {
    const [match] = matchCaptures(captures, indexTracks([candidate]), {
      ...options,
      interpolateGaps: true,
    })
    expect(match.status).toBe("track-gap")
  }
})

test("reports outside coverage between GPX files", () => {
  const files: Track[] = [
    { ...track, range: [start, start], segments: [[first]] },
    { ...track, id: "other", range: [end, end], segments: [[last]] },
  ]
  const captures = resolveCaptures([photo], options)
  expect(
    matchCaptures(captures, indexTracks(files), { ...options, interpolateGaps: true })[0].status
  ).toBe("no-track")
})

test("uses a manual position without GPX or a capture time and with existing GPS", () => {
  const captures = resolveCaptures(
    [{ ...photo, captured: null, gps: { latitude: -10, longitude: -20 } }],
    options
  )
  const position = { latitude: 0, longitude: 0 }
  const [match] = matchCaptures(captures, indexTracks([]), options, { [photo.id]: position })
  expect(match).toMatchObject({ status: "matched", source: "manual", position })
  expect(match.time).toBeUndefined()
})

test("excludes a removed marker even if the photo has manual or saved coordinates", () => {
  const saved = { ...photo, gps: { latitude: -10, longitude: -20 } }
  const captures = resolveCaptures([saved], options)
  const index = indexTracks([track])
  const approximate = { [saved.id]: { latitude: 0, longitude: 0 } }
  const [removed] = matchCaptures(captures, index, options, approximate, new Set([saved.id]))
  expect(removed.status).toBe("removed")
  expect(mapPosition(removed)).toBeNull()
  const [restored] = matchCaptures(captures, index, options, approximate, new Set())
  expect(mapPosition(restored)).toEqual(approximate[saved.id])
})

test("flags disagreeing matches on overlapping tracks", () => {
  const overlap = {
    ...track,
    id: "overlap",
    segments: [
      [first, last].map((point) => ({
        ...point,
        longitude: point.longitude + 1,
      })),
    ],
  }
  const captures = resolveCaptures([photo], options)
  expect(matchCaptures(captures, indexTracks([track, overlap]), options)[0].status).toBe(
    "ambiguous"
  )
})
