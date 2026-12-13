import { basename } from "node:path"
import { XMLParser, XMLValidator } from "fast-xml-parser"
import type { Track, TrackPoint } from "../shared/alignment"

interface GpxPoint {
  "@_lat"?: string
  "@_lon"?: string
  ele?: string
  time?: string
}

interface GpxDocument {
  gpx?: { trk?: { trkseg?: { trkpt?: GpxPoint[] }[] }[] }
}

const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  parseTagValue: false,
  processEntities: false,
  isArray: (name) => ["trk", "trkseg", "trkpt"].includes(name),
})

function finite(value: unknown): number | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

function parsePoint(point: GpxPoint): TrackPoint | undefined {
  const latitude = finite(point["@_lat"])
  const longitude = finite(point["@_lon"])
  if (
    latitude === undefined ||
    longitude === undefined ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  ) {
    return undefined
  }
  const time =
    typeof point.time === "string" && /(?:Z|[+-]\d\d:\d\d)$/i.test(point.time)
      ? Date.parse(point.time)
      : NaN
  return {
    latitude,
    longitude,
    time: Number.isFinite(time) ? time : null,
    elevation: finite(point.ele),
  }
}

export function parseTrack(xml: string, path: string, id: string): Track {
  if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true)
    throw new Error("Invalid GPX XML")
  const document = parser.parse(xml) as GpxDocument
  const segments: Track["segments"] = []
  let from = Infinity
  let to = -Infinity
  let hasPoints = false
  for (const track of document.gpx?.trk ?? []) {
    for (const segment of track.trkseg ?? []) {
      const points = (segment.trkpt ?? []).map((raw) => parsePoint(raw) ?? null)
      for (const point of points) {
        if (!point) continue
        hasPoints = true
        if (point.time !== null) {
          from = Math.min(from, point.time)
          to = Math.max(to, point.time)
        }
      }
      segments.push(points)
    }
  }
  if (!hasPoints) throw new Error("This GPX file has no track points")
  return { id, name: basename(path), segments, range: from <= to ? [from, to] : null }
}
