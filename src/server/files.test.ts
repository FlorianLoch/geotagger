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
    const progress: Array<[number, number]> = []
    const missingPhoto = join(missing, "missing.dng")
    const photos = await inspectFiles(
      [photo, ...scan.items, missingPhoto],
      "photos",
      async (path) => {
        inspections.push(path)
        return path
      },
      (completed, total) => progress.push([completed, total])
    )
    expect(photos.items.map((path) => path.split(/[\\/]/).at(-1))).toEqual([
      "nested.dng",
      "camera.ARW",
    ])
    expect(photos.failures).toEqual([expect.objectContaining({ path: missingPhoto })])
    expect(inspections).toHaveLength(2)
    expect(progress).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ])
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
