import { expect, test as base, type Page } from "@playwright/test"
import { ExifTool } from "exiftool-vendored"
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  chooseFiles,
  fixtures,
  goToAlignment,
  stubBasemap,
  visitFolder,
} from "../support/geotagger"

const test = base.extend<{ files: { root: string; photos: string; tracks: string } }>({
  files: async ({ browserName }, use) => {
    const root = await mkdtemp(join(tmpdir(), "geotagger-e2e-" + browserName + "-"))
    const photos = join(root, "photos")
    const tracks = join(root, "tracks")
    try {
      await cp(join(fixtures, "photos"), photos, { recursive: true })
      await mkdir(tracks)
      await copyFile(join(fixtures, "bangkok.gpx"), join(tracks, "bangkok.gpx"))
      await use({ root, photos, tracks })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
})

test.beforeEach(async ({ page }) => {
  await stubBasemap(page)
})

function photoRow(page: Page, name: string, match: string) {
  return page.getByRole("button", { name: "Preview " + name + ", " + match, exact: true })
}

async function expectPreview(page: Page, filename: string) {
  const preview = page.getByRole("dialog", { name: filename, exact: true })
  await expect(preview.getByRole("img", { name: filename, exact: true })).toBeVisible()
  await expect
    .poll(() => preview.getByRole("img").evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(320)
  await preview.getByRole("button", { name: "Close preview" }).click()
  await expect(preview).toBeHidden()
}

test("Shift-click selects a range of visible files in the picker", async ({ page, files }) => {
  await page.goto("/")
  await page.getByRole("button", { name: "Browse photos" }).click()
  const picker = page.getByRole("dialog", { name: "Select photos" })
  await visitFolder(picker, files.photos)
  const bridge = picker.getByRole("checkbox", { name: "Bridge.dng" })
  const canal = picker.getByRole("checkbox", { name: "Canal.ARW" })
  const hill = picker.getByRole("checkbox", { name: "Hill.dng" })
  const pier = picker.getByRole("checkbox", { name: "Pier.dng" })

  await hill.check()
  await picker.getByText("Bridge.dng", { exact: true }).click({ modifiers: ["Shift"] })
  await expect(canal).toBeChecked()
  await expect(pier).not.toBeChecked()
  await expect(picker.getByText("3 selected", { exact: true })).toBeVisible()
  await bridge.click({ modifiers: ["Shift"] })
  await expect(picker.getByRole("button", { name: "Use all files" })).toBeEnabled()

  await hill.check()
  await picker.getByRole("button", { name: "Clear", exact: true }).click()
  await bridge.click({ modifiers: ["Shift"] })
  await expect(picker.getByText("1 selected", { exact: true })).toBeVisible()
  await picker.getByRole("searchbox", { name: "Filter this folder" }).fill("dng")
  await hill.click({ modifiers: ["Shift"] })
  await picker.getByRole("searchbox", { name: "Filter this folder" }).clear()
  await expect(canal).not.toBeChecked()
  await expect(picker.getByText("2 selected", { exact: true })).toBeVisible()
  await picker.getByRole("button", { name: "Use selection" }).click()
  await expect(page.locator(".photo-list").getByRole("listitem")).toHaveCount(2)
  await expect(page.getByRole("button", { name: "Preview Bridge.dng" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Preview Hill.dng" })).toBeVisible()
})

test("filters leaf folders and confirms a recursive folder selection", async ({ page, files }) => {
  const album = join(files.root, "album")
  const day = join(album, "Day 1")
  await mkdir(join(day, "nested"), { recursive: true })
  await copyFile(join(files.photos, "Pier.dng"), join(day, "Pier.dng"))
  await copyFile(join(files.photos, "Canal.ARW"), join(day, "nested", "Canal.ARW"))

  await page.goto("/")
  await page.getByRole("button", { name: "Browse photos" }).click()
  const picker = page.getByRole("dialog", { name: "Select photos" })
  await visitFolder(picker, files.photos)
  await expect(picker.getByRole("button", { name: "Use all files" })).toBeEnabled()
  await picker.getByLabel("Filter this folder").fill("no matching photo")
  await expect(
    picker.getByText(
      "Supported image formats are DNG (.dng), Sony ARW (.arw), Nikon NEF (.nef), Canon RAW (.cr2, .cr3, .crw), HEIC (.heic), and JPEG (.jpg, .jpeg).",
      { exact: true }
    )
  ).toBeVisible()
  await picker.getByLabel("Filter this folder").fill("Pier")
  await picker.getByRole("button", { name: "Use matching files" }).click()
  const selectedPhotos = page.locator(".photo-list").getByRole("listitem")
  await expect(selectedPhotos).toHaveCount(1)
  await page.getByRole("button", { name: "Preview Pier.dng" }).click()
  await expectPreview(page, "Pier.dng")

  await page.getByRole("button", { name: "Preview Pier.dng" }).click()
  const preview = page.getByRole("dialog", { name: "Pier.dng", exact: true })
  await preview.getByRole("img", { name: "Pier.dng", exact: true }).click()
  await expect(preview).toBeVisible()
  await page.mouse.click(1, 1)
  await expect(preview).toBeHidden()

  await page.getByRole("button", { name: "Change photos" }).click()
  await visitFolder(picker, album)
  await picker.getByRole("checkbox", { name: "Select folder Day 1" }).check()
  await picker.getByRole("button", { name: "Use selection" }).click()
  const confirmation = page.getByRole("dialog", { name: "Scan selected folders?" })
  await expect(confirmation).toBeVisible()

  let release = () => {}
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  let showProgress = true
  await page.route(
    "**/api/photos",
    async (route) => {
      await hold
      await route.continue()
    },
    { times: 1 }
  )
  await page.route("**/api/photos/*", (route) =>
    showProgress
      ? route.fulfill({ json: { progress: { completed: 1, total: 2 }, selection: null } })
      : route.continue()
  )
  await page.route("**/api/photos/*", (route) => route.abort(), { times: 1 })
  await confirmation.getByRole("button", { name: "Scan folders" }).click()
  try {
    await expect(page.getByText("Scanning selected folders…", { exact: true })).toBeVisible()
  } finally {
    release()
  }
  const progress = page.getByRole("progressbar", { name: "Reading photo metadata…" })
  try {
    await expect(progress).toHaveAttribute("aria-valuenow", "1")
    await expect(progress).toHaveAttribute("aria-valuemax", "2")
    await expect(page.getByText("1 / 2", { exact: true })).toBeVisible()
  } finally {
    showProgress = false
  }
  await expect(progress).toBeHidden()
  await expect(selectedPhotos).toHaveCount(2)
  await expect(page.getByRole("button", { name: "Preview Canal.ARW" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Preview Pier.dng" })).toBeVisible()
})

test("preserves the workspace on reconnect and resets it after a backend restart", async ({
  page,
  files,
}) => {
  let instance: string | null = "initial"
  await page.route("**/api/health", (route) =>
    instance
      ? route.fulfill({ status: 204, headers: { "X-Geotagger-Instance": instance } })
      : route.fulfill({ status: 503 })
  )

  await page.goto("/")
  await chooseFiles(page, "photos", files.photos)
  const photo = page.getByRole("button", { name: "Preview Bridge.dng" })
  await expect(photo).toBeVisible()

  instance = null
  const outage = page.getByRole("dialog", { name: "Backend unavailable" })
  await expect(outage).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(outage).toBeVisible()

  instance = "initial"
  await expect(outage).toBeHidden()
  await expect(photo).toBeVisible()

  instance = "restarted"
  const expired = page.getByRole("dialog", { name: "Session ended" })
  await expect(expired).toBeVisible()
  await expired.getByRole("button", { name: "Start a new session" }).click()
  await expect(expired).toBeHidden()
  await expect(page.getByLabel("Current selection")).toContainText("0 photos")
})

test("asks before opening alignment without GPX tracks", async ({ page, files }) => {
  await page.goto("/")
  await chooseFiles(page, "photos", files.photos)
  const steps = page.getByRole("navigation", { name: "Steps" })
  const alignment = steps.getByRole("button", { name: "Alignment" })
  const confirmation = page.getByRole("dialog", { name: "Continue without GPX tracks?" })
  const chooseTracks = confirmation.getByRole("button", { name: "Choose GPX tracks" })
  const continueToAlignment = page.getByRole("button", { name: "Continue to alignment" })
  const alignCameraTime = page.getByRole("heading", { name: "Align camera time" })

  await alignment.click()
  await expect(confirmation).toBeVisible()
  await expect(chooseTracks).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(steps.getByRole("button", { name: "Photos" })).toHaveAttribute(
    "aria-current",
    "step"
  )

  await page.getByRole("button", { name: "Continue to tracks" }).click()
  await continueToAlignment.click()
  await confirmation.getByRole("button", { name: "Continue without GPX" }).click()
  await expect(alignCameraTime).toBeVisible()

  await page.getByRole("button", { name: "Back", exact: true }).click()
  await continueToAlignment.click()
  await chooseTracks.click()
  const picker = page.getByRole("dialog", { name: "Select GPX tracks" })
  await visitFolder(picker, files.tracks)
  await picker.getByRole("button", { name: "Use all files" }).click()
  await continueToAlignment.click()
  await expect(alignCameraTime).toBeVisible()
})

test("recalculates alignment and filters unmatched photos by reason", async ({ page, files }) => {
  await page.goto("/")
  await goToAlignment(page, files.photos, files.tracks)
  await expect(photoRow(page, "Canal.ARW", "Matched")).toBeVisible()

  await page.getByLabel("Clock correction", { exact: true }).fill("+00:00:25")
  await expect(photoRow(page, "Canal.ARW", "Between GPX segments")).toBeVisible()
  await page.getByRole("button", { name: "Reset", exact: true }).click()
  await expect(photoRow(page, "Canal.ARW", "Matched")).toBeVisible()

  await page.getByRole("checkbox", { name: "Show only unmatched" }).check()
  await expect(photoRow(page, "Canal.ARW", "Matched")).toHaveCount(0)
  const gap = page.locator("summary").filter({ hasText: "Between GPX segments" })
  await expect(gap).toBeVisible()
  await gap.click()
  await expect(photoRow(page, "Bridge.dng", "Between GPX segments")).toBeHidden()
  await gap.click()
  await expect(photoRow(page, "Bridge.dng", "Between GPX segments")).toBeVisible()

  await photoRow(page, "Hill.dng", "Outside GPX coverage").click()
  await expectPreview(page, "Hill.dng")
  await page
    .getByRole("checkbox", { name: "Interpolate between segments in the same GPX file" })
    .check()
  await expect(gap).toHaveCount(0)
  await page.getByRole("checkbox", { name: "Show only unmatched" }).uncheck()
  await expect(photoRow(page, "Bridge.dng", "Interpolated across gap")).toBeVisible()
})

test("drags from the list, clears a manual placement, and restores a removed marker", async ({
  page,
  files,
}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-desktop", "Uses native desktop drag and WebGL")
  await page.goto("/")
  await goToAlignment(page, files.photos, files.tracks)

  const canvas = page.locator(".maplibregl-canvas")
  await photoRow(page, "Hill.dng", "Outside GPX coverage").dragTo(canvas)
  const popup = page.locator(".photo-popup")
  await expect(popup.getByText("Hill.dng", { exact: true })).toBeVisible()
  await expect(photoRow(page, "Hill.dng", "Manual location")).toBeVisible()
  await popup.getByRole("button", { name: "Clear manual location for Hill.dng" }).click()
  await expect(popup).toBeHidden()
  await expect(photoRow(page, "Hill.dng", "Outside GPX coverage")).toBeVisible()

  await page.getByRole("button", { name: "Show on map Pier.dng" }).click()
  await popup.getByRole("button", { name: "Remove marker for Pier.dng" }).click()
  await expect(popup).toBeHidden()
  await expect(photoRow(page, "Pier.dng", "Marker removed")).toBeVisible()

  await page.getByRole("button", { name: "Restore marker for Pier.dng" }).click()
  await expect(photoRow(page, "Pier.dng", "Matched")).toBeVisible()
})

test("selects a range across alignment views and drags thumbnails to a shared map location", async ({
  page,
  files,
  request,
}, testInfo) => {
  await page.goto("/")
  await goToAlignment(page, files.photos, files.tracks)
  await page.getByRole("checkbox", { name: "Select Hill.dng" }).check()
  await page.getByRole("checkbox", { name: "Select Bridge.dng" }).click({ modifiers: ["Shift"] })
  await expect(page.getByText("3 selected", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Grid", exact: true }).click()
  await expect(page.getByRole("checkbox", { name: "Select Canal.ARW" })).toBeChecked()
  await expect(page.getByRole("checkbox", { name: "Select Pier.dng" })).not.toBeChecked()
  await expect(page.getByText("3 selected", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Clear", exact: true }).click()
  await page.getByRole("checkbox", { name: "Select Hill.dng" }).check()
  await photoRow(page, "Bridge.dng", "Between GPX segments").click({ modifiers: ["Shift"] })
  await expect(page.getByText("3 selected", { exact: true })).toBeVisible()
  await expect(page.getByRole("dialog", { name: "Bridge.dng" })).toHaveCount(0)
  await page.getByRole("button", { name: "Set location for Bridge.dng" }).click()
  await expect(page.getByText("Choose a location on the map for 3 photos.")).toBeVisible()
  await page.getByRole("button", { name: "Cancel", exact: true }).click()

  if (testInfo.project.name === "chromium-desktop") {
    const tile = photoRow(page, "Bridge.dng", "Between GPX segments")
    await tile.scrollIntoViewIfNeeded()
    const tileBox = (await tile.boundingBox())!
    const mapBox = (await page.locator(".maplibregl-canvas").boundingBox())!
    const start = { x: tileBox.x + tileBox.width / 2, y: tileBox.y + tileBox.height / 2 }
    const drop = {
      x: Math.round(mapBox.x + mapBox.width * 0.62),
      y: Math.round(mapBox.y + mapBox.height * 0.4),
    }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(drop.x, drop.y, { steps: 12 })
    await page.mouse.move(drop.x, drop.y)
    const marker = page.locator(".map-drop-marker")
    await expect(marker).toBeVisible()
    const markerBox = (await marker.boundingBox())!
    expect(markerBox.x + markerBox.width / 2).toBeCloseTo(drop.x, 0)
    expect(markerBox.y + markerBox.height / 2).toBeCloseTo(drop.y, 0)
    await page.mouse.move(start.x, start.y, { steps: 12 })
    await expect(marker).toBeHidden()
    await page.mouse.move(drop.x, drop.y, { steps: 12 })
    await page.mouse.move(drop.x, drop.y)
    await expect(marker).toBeVisible()
    await page.mouse.up()
    await expect(marker).toBeHidden()
    for (const name of ["Bridge.dng", "Canal.ARW", "Hill.dng"]) {
      await expect(photoRow(page, name, "Manual location")).toBeVisible()
    }
    await expect(photoRow(page, "Pier.dng", "Matched")).toBeVisible()
    await page.getByRole("button", { name: "Review writes" }).click()
    await page.getByLabel("Destination").selectOption("lightroom")
    await page.getByRole("button", { name: "Prepare Lightroom batch" }).click()
    const code = await page.getByRole("textbox", { name: "Batch code", exact: true }).inputValue()
    const response = await request.get("/api/lightroom/batches/" + code + "/plan")
    await expect(response).toBeOK()
    const { entries } = (await response.json()) as {
      entries: { replaceExisting: boolean; position: unknown }[]
    }
    const manual = entries.filter((entry) => entry.replaceExisting)
    expect(manual).toHaveLength(3)
    expect(manual.map((entry) => entry.position)).toEqual(Array(3).fill(manual[0].position))
  }
})

test("previews HEIC and JPEG and verifies embedded GPS writes", async ({ page, files }) => {
  const album = join(files.root, "phone")
  await mkdir(album)
  const names = ["Phone.HEIC", "Camera.JPG", "Export.jpeg"]
  const [heic, jpeg, exportPath] = names.map((name) => join(album, name))
  const exiftool = new ExifTool({ maxProcs: 1 })
  try {
    await copyFile(join(fixtures, "phone.heic"), heic)
    await copyFile(join(fixtures, "preview.jpg"), jpeg)
    await exiftool.write(
      jpeg,
      { DateTimeOriginal: "2026:01:17 19:31:10", OffsetTimeOriginal: "+07:00" },
      { writeArgs: ["-overwrite_original"] }
    )
    await copyFile(jpeg, exportPath)

    await page.goto("/")
    await chooseFiles(page, "photos", album)
    for (const name of names) {
      await page.getByRole("button", { name: "Preview " + name, exact: true }).click()
      await expectPreview(page, name)
    }

    await page.getByRole("button", { name: "Continue to tracks" }).click()
    await chooseFiles(page, "GPX tracks", files.tracks)
    await page.getByRole("button", { name: "Continue to alignment" }).click()
    await page.getByRole("button", { name: "Review writes" }).click()
    await page.getByRole("button", { name: "Write GPS", exact: true }).click()
    await expect(page.getByRole("heading", { name: "Write results" })).toBeVisible()
    await page.locator("summary").filter({ hasText: "Written" }).click()
    await expect(page.getByText("HEIC EXIF and XMP verified", { exact: true })).toBeVisible()
    await expect(page.getByText("JPEG EXIF and XMP verified", { exact: true })).toHaveCount(2)

    const readArgs = ["-G1", "-n", "-a", "-GPSLatitude", "-GPSLongitude", "-ImageDataHash"]
    const readRaw = async (path: string) =>
      (await exiftool.readRaw(path, { readArgs })) as unknown as Record<string, unknown>
    for (const path of [heic, jpeg, exportPath]) {
      const after = await readRaw(path)
      const before = await readRaw(path + "_original")
      expect(after["File:ImageDataHash"]).toBeTruthy()
      expect(after["File:ImageDataHash"]).toBe(before["File:ImageDataHash"])
      expect(after).toMatchObject({
        "GPS:GPSLatitude": 13.742,
        "GPS:GPSLongitude": 100.486,
        "XMP-exif:GPSLatitude": 13.742,
        "XMP-exif:GPSLongitude": 100.486,
      })
    }
    expect(await readdir(album)).toHaveLength(6)
  } finally {
    await exiftool.end()
  }
})

test("writes verified DNG metadata and an ARW sidecar", async ({ page, files }) => {
  const dng = join(files.photos, "Pier.dng")
  const arw = join(files.photos, "Canal.ARW")
  const oldBackup = dng + "_original"
  const arwBefore = await readFile(arw)
  const originalDng = await readFile(dng)
  await writeFile(oldBackup, originalDng)

  await page.goto("/")
  await goToAlignment(page, files.photos, files.tracks)
  await page.getByRole("checkbox", { name: "Include elevation", exact: true }).check()
  await page.getByRole("button", { name: "Review writes" }).click()
  await page
    .getByRole("checkbox", { name: "Remove new _original backups after successful writes" })
    .check()
  await page.getByRole("button", { name: "Write GPS", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Write results" })).toBeVisible()

  await page.locator("summary").filter({ hasText: "Written" }).click()
  await expect(page.getByText("DNG EXIF and XMP verified · GPX elevation")).toBeVisible()
  await expect(page.getByText("XMP sidecar verified · GPX elevation")).toBeVisible()
  await page.locator("summary").filter({ hasText: "Skipped" }).click()
  await expect(page.getByText("Outside GPX coverage", { exact: true })).toBeVisible()
  await expect(page.getByText("Between GPX segments", { exact: true })).toBeVisible()
  expect(await readFile(arw)).toEqual(arwBefore)
  expect(await readFile(oldBackup)).toEqual(originalDng)
  expect((await readdir(files.photos)).filter((name) => name.includes("_original"))).toEqual([
    "Pier.dng_original",
  ])

  const exiftool = new ExifTool({ maxProcs: 1 })
  const readArgs = [
    "-G1",
    "-n",
    "-a",
    "-GPSLatitude",
    "-GPSLongitude",
    "-GPSAltitude",
    "-ImageDataHash",
  ]
  try {
    const readRaw = async (path: string) =>
      (await exiftool.readRaw(path, { readArgs })) as unknown as Record<string, unknown>
    const [before, after, sidecar] = await Promise.all([
      readRaw(oldBackup),
      readRaw(dng),
      readRaw(join(files.photos, "Canal.xmp")),
    ])
    expect(after["File:ImageDataHash"]).toBeTruthy()
    expect(after["File:ImageDataHash"]).toBe(before["File:ImageDataHash"])
    expect(after).toMatchObject({
      "GPS:GPSLatitude": 13.742,
      "GPS:GPSLongitude": 100.486,
      "GPS:GPSAltitude": 15,
      "XMP-exif:GPSLatitude": 13.742,
      "XMP-exif:GPSLongitude": 100.486,
      "XMP-exif:GPSAltitude": 15,
    })
    expect(sidecar).toMatchObject({
      "XMP-exif:GPSLatitude": 13.743,
      "XMP-exif:GPSLongitude": 100.488,
      "XMP-exif:GPSAltitude": 20,
    })
  } finally {
    await exiftool.end()
  }
})

test("loads a Lightroom selection and reports the catalog write", async ({
  page,
  request,
  files,
  context,
  browserName,
}) => {
  const catalog = join(files.root, "Travel.lrcat")
  const path = join(files.photos, "Pier.dng")
  const original = await readFile(path)
  const selection = await request.post("/api/lightroom/selections", {
    data: { catalog, photos: [{ path, uuid: "test-photo-uuid", gps: null }] },
  })
  await expect(selection).toBeOK()
  const { code } = await selection.json()
  await page.goto("/#lightroom-selection=" + code)
  await expect(page.getByText("Photos selected in Travel.lrcat")).toBeVisible()
  await chooseFiles(page, "GPX tracks", files.tracks)
  await page.getByRole("button", { name: "Continue to alignment" }).click()
  await expect(photoRow(page, "Pier.dng", "Matched")).toBeVisible()
  await page.getByRole("button", { name: "Review writes" }).click()
  await page.getByRole("button", { name: "Prepare Lightroom batch" }).click()

  const batchCode = page.getByRole("textbox", { name: "Batch code", exact: true })
  await expect(batchCode).toBeVisible()
  const batchId = await batchCode.inputValue()
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    await page.getByRole("button", { name: "Copy batch code" }).click()
    await expect(page.getByText("Copied to clipboard.")).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(batchId)
  }
  const batch = "/api/lightroom/batches/" + batchId
  await expect(page.getByRole("link", { name: "Open in Lightroom" })).toHaveAttribute(
    "href",
    /^lightroom:\/\//
  )
  const plan = await request.get(batch + "/plan")
  await expect(plan).toBeOK()
  const payload = await plan.json()
  expect(payload).toMatchObject({
    catalog,
    entries: [{ path: await realpath(path), uuid: "test-photo-uuid" }],
  })
  const entry = payload.entries[0]

  const wrong = await request.post(batch + "/claim", {
    data: { catalog: join(files.root, "Other.lrcat") },
  })
  expect(wrong.status()).toBe(409)
  await expect(await request.post(batch + "/claim", { data: { catalog } })).toBeOK()
  await expect(
    await request.post(batch + "/finish", {
      data: {
        catalog,
        results: [
          {
            id: entry.id,
            status: "written",
            message: "GPS verified in Lightroom catalog",
            gps: entry.position,
          },
        ],
      },
    })
  ).toBeOK()
  await expect(page.getByRole("heading", { name: "Write results" })).toBeVisible()
  await page.locator("summary").filter({ hasText: "Written" }).click()
  await expect(page.getByText("GPS verified in Lightroom catalog", { exact: true })).toBeVisible()
  expect(await readFile(path)).toEqual(original)
})

test("persists an explicit theme and follows the browser in Auto", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" })
  await page.goto("/")
  const html = page.locator("html")
  await expect(html).toHaveCSS("color-scheme", "dark")
  await page.getByTitle("Bright", { exact: true }).click()
  await expect(html).toHaveAttribute("data-theme", "bright")
  await page.reload()
  await expect(html).toHaveCSS("color-scheme", "light")
  await page.getByTitle("Auto", { exact: true }).click()
  await expect(html).toHaveCSS("color-scheme", "dark")
  await page.emulateMedia({ colorScheme: "light" })
  await expect(html).toHaveCSS("color-scheme", "light")
})
