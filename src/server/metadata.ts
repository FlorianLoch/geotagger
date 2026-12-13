import { constants } from "node:fs"
import { copyFile, lstat, mkdtemp, readFile, rename, rm, unlink } from "node:fs/promises"
import { basename, dirname, extname, join } from "node:path"
import { ExifTool, type WriteTags } from "exiftool-vendored"
import type { Photo, Position } from "../shared/alignment"
import { photoFormat, usesSidecar } from "../shared/photo-formats"
import { messageOf } from "../shared/results"

const exiftool = new ExifTool({
  maxProcs: 2,
  minDelayBetweenSpawnMillis: 0,
  taskTimeoutMillis: 120_000,
})

interface Version {
  size: bigint
  mtimeNs: bigint
  ctimeNs: bigint
  ino: bigint
}

export interface LocalPhoto {
  path: string
  photo: Photo
  version: Version
  sidecar: string | null
  sidecarVersion: Version | null
  lightroom?: { catalog: string; uuid: string }
}

type RawTags = Record<string, unknown>

const capturePattern =
  /^(\d{4})[:-](\d\d)[:-](\d\d)[ T](\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?\s*(Z|[+-]\d\d:\d\d)?$/
const readArgs = [
  "-G1",
  "-n",
  "-a",
  "-FileType",
  "-MajorBrand",
  "-CompatibleBrands",
  "-DateTimeOriginal",
  "-SubSecTimeOriginal",
  "-OffsetTimeOriginal",
  "-GPSLatitude",
  "-GPSLongitude",
  "-GPSLatitudeRef",
  "-GPSLongitudeRef",
  "-GPSAltitude",
  "-GPSAltitudeRef",
]

async function read(path: string, hash = false): Promise<RawTags> {
  const tags = (await exiftool.readRaw(path, {
    readArgs: hash ? [...readArgs, "-api", "ImageHashType=SHA256", "-ImageDataHash"] : readArgs,
  })) as unknown as RawTags

  if (Array.isArray(tags.errors) && tags.errors.length) throw new Error(tags.errors.join("; "))
  if (!tags["File:FileType"]) throw new Error("ExifTool could not identify this file")
  return tags
}

function number(tag: unknown): number | undefined {
  return typeof tag === "number" && Number.isFinite(tag) ? tag : undefined
}

function gps(tags: RawTags, group: "XMP-exif" | "GPS"): Position | null {
  let latitude = number(tags[group + ":GPSLatitude"])
  let longitude = number(tags[group + ":GPSLongitude"])
  let elevation = number(tags[group + ":GPSAltitude"])
  if (
    latitude === undefined ||
    longitude === undefined ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  )
    return null
  if (group === "GPS") {
    if (tags["GPS:GPSLatitudeRef"] === "S") latitude = -Math.abs(latitude)
    if (tags["GPS:GPSLongitudeRef"] === "W") longitude = -Math.abs(longitude)
  }
  if (elevation !== undefined && tags[group + ":GPSAltitudeRef"] === 1)
    elevation = -Math.abs(elevation)
  return { latitude, longitude, elevation }
}

function capture(tags: RawTags, sidecarTags?: RawTags) {
  const rawTime =
    tags["ExifIFD:DateTimeOriginal"] ??
    tags["CanonRaw:DateTimeOriginal"] ??
    sidecarTags?.["XMP-exif:DateTimeOriginal"] ??
    tags["XMP-exif:DateTimeOriginal"]
  const match = rawTime == null ? null : capturePattern.exec(String(rawTime))
  if (!match) return { captured: null, offset: null }
  const [, year, month, day, time, fraction, explicitOffset] = match
  const subseconds = fraction || String(tags["ExifIFD:SubSecTimeOriginal"] ?? "")
  const offset = explicitOffset ?? tags["ExifIFD:OffsetTimeOriginal"]
  return {
    captured: `${year}-${month}-${day}T${time}${/^\d{1,9}$/.test(subseconds) ? "." + subseconds : ""}`,
    offset: typeof offset === "string" && /^(?:Z|[+-]\d\d:\d\d)$/.test(offset) ? offset : null,
  }
}

function isHevcHeif(tags: RawTags) {
  if (tags["File:FileType"] !== "HEIF") return false
  const brands = tags["QuickTime:CompatibleBrands"]
  return (
    tags["QuickTime:MajorBrand"] === "heix" ||
    (Array.isArray(brands) && brands.some((brand) => brand === "heic" || brand === "heix"))
  )
}

async function fileVersion(path: string): Promise<Version | null> {
  try {
    const info = await lstat(path, { bigint: true })
    if (!info.isFile()) throw new Error(`${basename(path)} is not a regular file`)
    return info
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

function sameVersion(first: Version | null, second: Version | null) {
  if (!first || !second) return first === second
  return (
    first.size === second.size &&
    first.mtimeNs === second.mtimeNs &&
    first.ctimeNs === second.ctimeNs &&
    first.ino === second.ino
  )
}

async function findSidecar(path: string) {
  const stem = path.slice(0, -extname(path).length)
  for (const extension of [".xmp", ".XMP"]) {
    const candidate = stem + extension
    const version = await fileVersion(candidate)
    if (version) return { path: candidate, version }
  }
  return { path: stem + ".xmp", version: null }
}

export async function inspectPhoto(
  path: string,
  id: string = crypto.randomUUID()
): Promise<LocalPhoto> {
  const version = await fileVersion(path)
  if (!version) throw new Error("The photo is no longer available")
  const tags = await read(path)
  const format = photoFormat(extname(path))
  if (!format || (tags["File:FileType"] !== format && !(format === "HEIC" && isHevcHeif(tags)))) {
    throw new Error("The file contents do not match a supported image format")
  }
  const sidecar = usesSidecar(format) ? await findSidecar(path) : null
  const sidecarTags = sidecar?.version ? await read(sidecar.path) : undefined
  const position =
    (sidecarTags && gps(sidecarTags, "XMP-exif")) || gps(tags, "XMP-exif") || gps(tags, "GPS")
  return {
    path,
    version,
    sidecar: sidecar?.path ?? null,
    sidecarVersion: sidecar?.version ?? null,
    photo: {
      id,
      name: basename(path),
      format,
      gps: position,
      hasSidecar: Boolean(sidecarTags),
      ...capture(tags, sidecarTags),
    },
  }
}

export async function preview(photo: LocalPhoto): Promise<Blob | Uint8Array<ArrayBuffer> | null> {
  if (photo.photo.format === "JPEG") {
    const file = Bun.file(photo.path)
    return (await file.exists()) ? file : null
  }
  for (const tag of ["PreviewImage", "JpgFromRaw", "OtherImage", "ThumbnailImage"] as const) {
    const bytes = await exiftool.extractBinaryTagToBuffer(tag, photo.path).catch(() => null)
    if (bytes && bytes[0] === 0xff && bytes[1] === 0xd8) return new Uint8Array(bytes)
  }
  if (photo.photo.format === "HEIC") {
    const { default: convert } = await import("heic-convert")
    const buffer = await readFile(photo.path)
    return new Uint8Array(await convert({ buffer, format: "JPEG", quality: 0.85 }))
  }
  return null
}

function matches(actual: Position | null, expected: Position) {
  return (
    actual &&
    Math.abs(actual.latitude - expected.latitude) < 1e-6 &&
    Math.abs(actual.longitude - expected.longitude) < 1e-6 &&
    (expected.elevation === undefined
      ? actual.elevation === undefined
      : actual.elevation !== undefined && Math.abs(actual.elevation - expected.elevation) < 0.02)
  )
}

function gpsTags(position: Position, embedded: boolean): WriteTags {
  const { latitude, longitude, elevation } = position
  const altitude = elevation === undefined ? "" : Math.abs(elevation)
  const altitudeRef =
    elevation === undefined ? "" : elevation < 0 ? "Below Sea Level" : "Above Sea Level"
  const tags: WriteTags & Record<string, string | number> = {
    "XMP-exif:GPSLatitude": latitude,
    "XMP-exif:GPSLongitude": longitude,
    "XMP-exif:GPSAltitude": altitude,
    "XMP-exif:GPSAltitudeRef": altitudeRef,
  }
  if (embedded) {
    Object.assign(tags, {
      "EXIF:GPSLatitude": Math.abs(latitude),
      "EXIF:GPSLatitudeRef": latitude < 0 ? "S" : "N",
      "EXIF:GPSLongitude": Math.abs(longitude),
      "EXIF:GPSLongitudeRef": longitude < 0 ? "W" : "E",
      "EXIF:GPSAltitude": altitude,
      "EXIF:GPSAltitudeRef": altitudeRef,
    })
  }
  return tags
}

async function backupFile(path: string) {
  const preferred = path + "_original"
  try {
    await copyFile(path, preferred, constants.COPYFILE_EXCL)
    return preferred
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    const alternate = preferred + "_" + crypto.randomUUID()
    await copyFile(path, alternate, constants.COPYFILE_EXCL)
    return alternate
  }
}

async function assertCurrent(photo: LocalPhoto) {
  const version = await fileVersion(photo.path)
  const sidecar = photo.sidecar ? await findSidecar(photo.path) : null
  if (
    !sameVersion(photo.version, version) ||
    !sameVersion(photo.sidecarVersion, sidecar?.version ?? null) ||
    (sidecar && sidecar.path !== photo.sidecar)
  ) {
    throw new Error("File changed on disk. Select it again before writing")
  }
}

export async function writePosition(photo: LocalPhoto, expected: Position, removeBackup = false) {
  await assertCurrent(photo)
  const embedded = photo.sidecar === null
  const target = photo.sidecar ?? photo.path
  const targetExists = embedded || Boolean(photo.sidecarVersion)
  const original = targetExists ? await read(target, embedded) : null
  const alreadyMatches =
    original &&
    matches(gps(original, "XMP-exif"), expected) &&
    (!embedded || matches(gps(original, "GPS"), expected))
  if (alreadyMatches) return { unchanged: true } as const

  const temp = await mkdtemp(join(dirname(target), ".geotagger-"))
  const staged = join(temp, "staged" + extname(target))
  try {
    if (targetExists) await copyFile(target, staged)
    await exiftool.write(staged, gpsTags(expected, embedded), {
      writeArgs: ["-overwrite_original"],
    })
    const updated = await read(staged, embedded)
    if (
      !matches(gps(updated, "XMP-exif"), expected) ||
      (embedded && !matches(gps(updated, "GPS"), expected))
    ) {
      throw new Error("GPS read-back did not match the preview")
    }
    if (
      embedded &&
      (typeof original?.["File:ImageDataHash"] !== "string" ||
        original["File:ImageDataHash"] !== updated["File:ImageDataHash"])
    ) {
      throw new Error(`Could not verify the ${photo.photo.format} image data`)
    }

    await assertCurrent(photo)
    let backup = targetExists ? await backupFile(target) : undefined
    const backupVersion =
      removeBackup && backup ? await fileVersion(backup).catch(() => null) : null
    // The source may have changed while copying the backup.
    await assertCurrent(photo)
    await rename(staged, target)
    let backupWarning: string | undefined
    if (removeBackup && backup) {
      try {
        const current = await fileVersion(backup)
        if (current && !sameVersion(backupVersion, current))
          throw new Error("Backup changed on disk")
        if (current) await unlink(backup)
        backup = undefined
      } catch (error) {
        backupWarning = messageOf(error)
      }
    }
    return { unchanged: false, backup, backupWarning } as const
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => {})
  }
}
