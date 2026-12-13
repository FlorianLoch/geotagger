import { expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { accepts, inspectFiles, scanPhotoFolders } from "./files"

test("recognizes supported photo extensions in mixed case", () => {
  for (const extension of ["Dng", "ArW", "NEF", "Cr2", "CR3", "CrW", "HEIC", "JPG", "Jpeg"]) {
    expect(accepts("photo." + extension, "photos")).toBe(true)
  }
  for (const extension of ["gpx", "xmp", "png", "jpg_original"]) {
    expect(accepts("photo." + extension, "photos")).toBe(false)
  }
})

test("loads nested photos once when file and folder selections overlap", async () => {
  const temp = await mkdtemp(join(tmpdir(), "geotagger-folders-"))
  try {
    const trip = join(temp, "trip")
    const nested = join(trip, "nested")
    const photo = join(nested, "nested.dng")
    const raw = join(trip, "camera.ARW")
    const missing = join(temp, "missing")
    await mkdir(nested, { recursive: true })
    await Promise.all(
      [photo, raw, join(trip, "track.gpx"), join(trip, "._camera.ARW")].map((path) =>
        writeFile(path, "")
      )
    )

    const scan = await scanPhotoFolders([trip, nested, missing])
    expect(scan.items).toEqual(await Promise.all([raw, photo].map((path) => realpath(path))))
    expect(scan.failures).toEqual([expect.objectContaining({ path: missing })])

    const inspections: string[] = []
    const photos = await inspectFiles([photo, ...scan.items], "photos", async (path) => {
      inspections.push(path)
      return path
    })
    expect(photos.items.map((path) => path.split(/[\\/]/).at(-1))).toEqual([
      "nested.dng",
      "camera.ARW",
    ])
    expect(photos.failures).toEqual([])
    expect(inspections).toHaveLength(2)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
