import { expect, test } from "bun:test"
import type { Alignment } from "../shared/alignment"
import { app } from "./index"
import { loadSelection, prepareCatalogBatch, registerSelection } from "./lightroom"
import type { LocalPhoto } from "./metadata"

const alignment: Alignment = {
  zone: "UTC",
  useEmbeddedOffset: true,
  correction: 0,
  overwrite: false,
  interpolateGaps: false,
  elevation: false,
  useSrtm: false,
  preferSrtm: false,
}
const catalog = process.platform === "win32" ? "C:\\Photos\\Travel.lrcat" : "/Photos/Travel.lrcat"
const otherCatalog = catalog.replace("Travel", "Other")
const position = { latitude: 13.743, longitude: 100.488 }
const local: LocalPhoto = {
  path: catalog.replace(/Travel\.lrcat$/, "temple.dng"),
  photo: {
    id: "local",
    name: "temple.dng",
    format: "DNG",
    captured: null,
    offset: null,
    gps: null,
    hasSidecar: false,
  },
  version: { size: 1n, mtimeNs: 0n, ctimeNs: 0n, ino: 1n },
  sidecar: null,
  sidecarVersion: null,
  lightroom: { catalog, uuid: "lightroom-photo" },
}

function request(path: string, body?: unknown) {
  return app.handle(
    new Request(
      "http://127.0.0.1/api/lightroom" + path,
      (body && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }) ||
        undefined
    )
  )
}

test("keeps an active Lightroom selection available through its original expiry", async () => {
  const dateNow = Date.now
  let now = dateNow()
  Date.now = () => now
  try {
    const photos = new Map<string, LocalPhoto>()
    const entries = [{ path: "unavailable.dng", uuid: "missing", gps: null }]
    const code = registerSelection(catalog, entries)
    const unopened = registerSelection(catalog, entries)
    expect(loadSelection(code, photos)?.selection).toBeNull()

    now += 10 * 60_000
    expect(loadSelection(unopened, photos)).toBeUndefined()
    expect(loadSelection(code, photos)?.selection).toBeNull()

    await new Promise((resolve) => setTimeout(resolve, 0))
    const loaded = loadSelection(code, photos)
    expect(loaded?.progress).toEqual({ completed: 1, total: 1 })
    expect(loaded?.selection?.failures).toHaveLength(1)

    now += 10 * 60_000
    expect(loadSelection(code, photos)).toBeUndefined()
  } finally {
    Date.now = dateNow
  }
})

test("a Lightroom batch can be claimed only once in the source catalog", async () => {
  const batch = prepareCatalogBatch(
    [
      {
        photo: local.photo,
        status: "matched",
        source: "manual",
        position,
      },
    ],
    [local],
    alignment
  )
  await Promise.resolve()
  const route = "/batches/" + batch.id
  const plan = await request(route + "/plan")
  expect(plan.headers.get("cache-control")).toBe("no-store")
  expect(await plan.json()).toMatchObject({
    catalog,
    entries: [
      {
        id: local.photo.id,
        path: local.path,
        uuid: "lightroom-photo",
        position,
        replaceExisting: true,
      },
    ],
  })
  expect((await request(route + "/claim", { catalog: otherCatalog })).status).toBe(409)
  const claims = await Promise.all([
    request(route + "/claim", { catalog }),
    request(route + "/claim", { catalog }),
  ])
  expect(claims.map((claim) => claim.status).sort()).toEqual([200, 409])
  expect((await request(route + "/discard", {})).status).toBe(409)

  const receipt = {
    catalog,
    results: [{ id: local.photo.id, status: "written", message: "Verified", gps: position }],
  }
  expect((await request(route + "/finish", { ...receipt, results: [] })).status).toBe(400)
  const inFlight = await request(route)
  expect(await inFlight.json()).toMatchObject({ phase: "applying", results: [] })
  expect((await request(route + "/finish", receipt)).status).toBe(200)
  expect((await request(route + "/finish", receipt)).status).toBe(200)
  const completed = await request(route)
  expect(await completed.json()).toMatchObject({
    done: true,
    results: [{ id: local.photo.id, name: "temple.dng", status: "written" }],
  })
  expect((await request(route + "/plan")).status).toBe(409)
})
