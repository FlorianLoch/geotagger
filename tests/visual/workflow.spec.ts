import { expect, test, type Page } from "@playwright/test"
import { join } from "node:path"
import type { Photo, Track } from "../../src/shared/alignment"
import type { WriteJob } from "../../src/shared/results"
import { fixtures, goToAlignment, stubBasemap, visitFolder } from "../support/geotagger"

const photos: Photo[] = [
  {
    id: "bridge",
    name: "Bridge.dng",
    format: "DNG",
    captured: "2026-01-17T19:32:00",
    offset: "+07:00",
    gps: null,
    hasSidecar: false,
  },
  {
    id: "canal",
    name: "Canal.ARW",
    format: "ARW",
    captured: "2026-01-17T19:31:20",
    offset: "+07:00",
    gps: null,
    hasSidecar: false,
  },
  {
    id: "hill",
    name: "Hill.dng",
    format: "DNG",
    captured: "2026-01-17T19:34:30",
    offset: "+07:00",
    gps: null,
    hasSidecar: false,
  },
  {
    id: "pier",
    name: "Pier.dng",
    format: "DNG",
    captured: "2026-01-17T19:31:10",
    offset: "+07:00",
    gps: null,
    hasSidecar: false,
  },
]
const start = Date.UTC(2026, 0, 17, 12, 31)
const track: Track = {
  id: "walk",
  name: "bangkok.gpx",
  range: [start, start + 110_000],
  segments: [
    [
      { latitude: 13.741, longitude: 100.484, elevation: 10, time: start },
      { latitude: 13.745, longitude: 100.492, elevation: 30, time: start + 40_000 },
    ],
    [
      { latitude: 13.747, longitude: 100.496, elevation: 40, time: start + 80_000 },
      { latitude: 13.748, longitude: 100.498, elevation: 50, time: start + 110_000 },
    ],
  ],
}
const write: WriteJob = {
  id: "visual-write",
  total: 4,
  done: true,
  results: [
    {
      id: "pier",
      name: "Pier.dng",
      status: "written",
      message: "DNG EXIF and XMP verified · GPX elevation",
    },
    {
      id: "canal",
      name: "Canal.ARW",
      status: "written",
      message: "XMP sidecar verified · GPX elevation",
    },
    { id: "hill", name: "Hill.dng", status: "skipped", message: "Outside GPX coverage" },
    {
      id: "bridge",
      name: "Bridge.dng",
      status: "failed",
      message: "File changed on disk. Select it again before writing",
    },
  ],
}

test.beforeEach(async ({ page }) => {
  await stubBasemap(page)
  await page.route("**/api/health", (route) =>
    route.fulfill({ status: 204, headers: { "X-Geotagger-Instance": "visual-test" } })
  )
  await page.route(/\/api\/browse(?:\?|$)/, async (route) => {
    const query = new URL(route.request().url()).searchParams
    const tracks = query.get("kind") === "tracks"
    if (query.get("path") === "/archive") {
      await route.fulfill({
        json: {
          path: "/archive",
          parent: "/",
          name: "archive",
          locations: [],
          entries: [{ name: "Bangkok", path: "/archive/Bangkok", kind: "folder" }],
        },
      })
      return
    }
    const path = tracks ? "/tracks" : "/photos"
    const names = tracks ? [track.name] : photos.map(({ name }) => name)
    await route.fulfill({
      json: {
        path,
        parent: "/",
        name: tracks ? "tracks" : "photos",
        locations: [
          { name: "Home", path: "/" },
          { name: "Workspace", path: "/photos" },
        ],
        entries: names.map((name) => ({ name, path: path + "/" + name, kind: "file" })),
      },
    })
  })
  await page.route("**/api/photos", (route) => route.fulfill({ json: { id: "visual-photos" } }))
  await page.route("**/api/photos/visual-photos", (route) =>
    route.fulfill({
      json: {
        progress: { completed: photos.length, total: photos.length },
        selection: { items: photos, failures: [] },
      },
    })
  )
  await page.route("**/api/tracks", (route) =>
    route.fulfill({ json: { items: [track], failures: [] } })
  )
  await page.route("**/api/preview/*", (route) =>
    route.fulfill({ path: join(fixtures, "preview.jpg"), contentType: "image/jpeg" })
  )
  await page.route("**/api/write", (route) => route.fulfill({ json: { id: write.id } }))
  await page.route("**/api/write/visual-write", (route) =>
    route.fulfill({ json: { ...write, photos: [] } })
  )

  const response = await page.goto("/")
  expect(response?.ok()).toBe(true)
  await expect(page.getByRole("heading", { name: "Select photos" })).toBeVisible()
})

async function capture(page: Page, name: string) {
  await page.mouse.move(0, 0)
  await page.evaluate(async () => {
    for (const image of document.images) image.loading = "eager"
    await document.fonts.ready
    await Promise.all(Array.from(document.images, (image) => image.decode()))
  })
  await expect(page).toHaveScreenshot(name + ".webp", { fullPage: true })
}

test("workspace theme modes", async ({ page }) => {
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark")
  await capture(page, "workspace-dark")
  await page.getByTitle("Bright", { exact: true }).click()
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light")
  await capture(page, "workspace-bright")
})

test("photo picker and preview", async ({ page }) => {
  await page.getByRole("button", { name: "Browse photos" }).click()
  const picker = page.getByRole("dialog", { name: "Select photos" })
  const useAll = picker.getByRole("button", { name: "Use all files" })
  await expect(useAll).toBeEnabled()
  await capture(page, "photo-picker")
  await useAll.click()
  await page.getByRole("button", { name: "Preview Pier.dng" }).click()
  await expect(page.getByRole("dialog", { name: "Pier.dng" }).getByRole("img")).toBeVisible()
  await capture(page, "photo-preview")
})

test("alignment with unmatched groups", async ({ page }) => {
  await goToAlignment(page)
  await page.getByRole("checkbox", { name: "Show only unmatched" }).check()
  const groups = page.locator(".unmatched-groups")
  await expect(groups.getByText("Between GPX segments")).toBeVisible()
  await expect(groups.getByText("Outside GPX coverage")).toBeVisible()
  await groups.scrollIntoViewIfNeeded()
  await capture(page, "alignment-unmatched")
})

test("verified write results", async ({ page }) => {
  await goToAlignment(page)
  await page.getByRole("button", { name: "Review writes" }).click()
  await page.getByRole("button", { name: "Write GPS", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Write results" })).toBeVisible()
  await page.locator("summary").filter({ hasText: "Failed" }).click()
  await capture(page, "write-results")
})

test("recursive folder confirmation", async ({ page }) => {
  await page.getByRole("button", { name: "Browse photos" }).click()
  const picker = page.getByRole("dialog", { name: "Select photos" })
  await visitFolder(picker, "/archive")
  await picker.getByRole("checkbox", { name: "Select folder Bangkok" }).check()
  await picker.getByRole("button", { name: "Use selection" }).click()
  await expect(page.getByRole("dialog", { name: "Scan selected folders?" })).toBeVisible()
  await capture(page, "folder-confirmation")
})

test("thumbnail grid and shared map placement", async ({ page }) => {
  await goToAlignment(page)
  await page.getByRole("button", { name: "Grid", exact: true }).click()
  await page.getByRole("checkbox", { name: "Select Canal.ARW" }).check()
  await page.getByRole("checkbox", { name: "Select Pier.dng" }).click({ modifiers: ["Shift"] })
  await expect(page.getByText("3 selected", { exact: true })).toBeVisible()
  await capture(page, "alignment-grid")
  const canvas = page.locator(".maplibregl-canvas")
  await expect(canvas.or(page.getByText("The map requires WebGL support.")).first()).toBeVisible()
  if (await canvas.isVisible()) {
    await canvas.scrollIntoViewIfNeeded()
    await canvas.evaluate((element) => {
      const { left, top, width, height } = element.getBoundingClientRect()
      const dataTransfer = new DataTransfer()
      dataTransfer.setData("application/x-geotagger-photo", "canal\nhill\npier")
      element.dispatchEvent(
        new DragEvent("dragover", {
          bubbles: true,
          cancelable: true,
          clientX: left + width * 0.6,
          clientY: top + height * 0.5,
          dataTransfer,
        })
      )
    })
    await expect(page.locator(".map-drop-marker")).toBeVisible()
  } else {
    await page.getByRole("button", { name: "Set location for Canal.ARW" }).click()
    await expect(page.getByText("Choose a location on the map for 3 photos.")).toBeVisible()
  }
  await capture(page, "shared-map-placement")
})

test("Lightroom batch ready to copy", async ({ page }) => {
  const id = "edd81674-dcbc-4c33-8375-945dd5b561e5"
  const batch = { id, total: 4, phase: "ready", ready: 2, done: false, results: [], photos: [] }
  await page.route("**/api/lightroom/batches", (route) => route.fulfill({ json: batch }))
  await page.route("**/api/lightroom/batches/" + id, (route) => route.fulfill({ json: batch }))
  await goToAlignment(page)
  await page.getByRole("button", { name: "Review writes" }).click()
  await page.getByLabel("Destination").selectOption("lightroom")
  await page.getByRole("button", { name: "Prepare Lightroom batch" }).click()
  await expect(page.getByRole("button", { name: "Copy batch code" })).toBeVisible()
  await capture(page, "lightroom-batch")
})
