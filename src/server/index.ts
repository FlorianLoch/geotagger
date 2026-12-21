import { Elysia, t, type Static } from "elysia"
import { isAbsolute, join } from "node:path"
import {
  indexTracks,
  matchCaptures,
  matchLabel,
  resolveCaptures,
  type Alignment,
  type Match,
  type Photo,
  type Track,
} from "../shared/alignment"
import {
  messageOf,
  type FileProgress,
  type FileSelection,
  type WriteJob,
  type WriteResult,
} from "../shared/results"
import { resolveElevation } from "./elevation"
import { browse, inspectFiles, scanPhotoFolders } from "./files"
import { parseTrack } from "./gpx"
import {
  batchProgress,
  catalogBatch,
  discardCatalogBatch,
  finishCatalogBatch,
  loadSelection,
  prepareCatalogBatch,
  registerSelection,
} from "./lightroom"
import { inspectPhoto, preview, writePosition, type LocalPhoto } from "./metadata"
import { SrtmLookup } from "./srtm"

const photos = new Map<string, LocalPhoto>()
const tracks = new Map<string, Track>()
const instanceId = crypto.randomUUID()
let job: WriteJob | undefined

interface PhotoLoad {
  progress: FileProgress | null
  selection: FileSelection<Photo> | null
  error?: string
  expires: number
}

const photoLoads = new Map<string, PhotoLoad>()

async function loadPhotos(load: PhotoLoad, paths: string[], directories: string[]) {
  try {
    const folders = await scanPhotoFolders(directories)
    const selection = await inspectFiles(
      [...paths, ...folders.items],
      "photos",
      async (path) => {
        const local = await inspectPhoto(path)
        photos.set(local.photo.id, local)
        return local.photo
      },
      (completed, total) => {
        load.progress = { completed, total }
      }
    )
    load.selection = { ...selection, failures: [...folders.failures, ...selection.failures] }
  } catch (error) {
    load.error = messageOf(error)
  } finally {
    load.expires = Date.now() + 10 * 60_000
  }
}

function resolveSelection<T>(items: Map<string, T>, ids: string[]) {
  return [...new Set(ids)].map((id) => {
    const item = items.get(id)
    if (!item) throw new Error("Select the files again")
    return item
  })
}

async function executeWrite(
  match: Match,
  alignment: Alignment,
  terrain: SrtmLookup,
  removeBackups: boolean
): Promise<WriteResult> {
  const { photo, status } = match
  const item = { id: photo.id, name: photo.name }
  if (status !== "matched") return { ...item, status: "skipped", message: matchLabel(match) }

  try {
    const { position: location, note } = await resolveElevation(match, alignment, terrain)
    const local = photos.get(photo.id)
    if (!local) throw new Error("Select the photo again")
    const result = await writePosition(local, location, removeBackups)
    if (result.unchanged)
      return { ...item, status: "skipped", message: "Coordinates already match" }
    const refreshed = await inspectPhoto(local.path, photo.id).catch(() => undefined)
    if (refreshed) photos.set(photo.id, refreshed)
    return {
      ...item,
      status: "written",
      message:
        (local.sidecar ? "XMP sidecar verified" : `${photo.format} EXIF and XMP verified`) +
        note +
        (result.backupWarning ? " · Backup kept (" + result.backupWarning + ")" : ""),
      backup: result.backup,
    }
  } catch (error) {
    return { ...item, status: "failed", message: messageOf(error) }
  }
}

async function runWrite(
  current: WriteJob,
  matches: Match[],
  alignment: Alignment,
  removeBackups: boolean
) {
  const terrain = new SrtmLookup()
  try {
    for (const match of matches)
      current.results.push(await executeWrite(match, alignment, terrain, removeBackups))
  } finally {
    current.done = true
  }
}

const supportedPaths = t.Object({ paths: t.Array(t.String()) })
const alignmentSchema = t.Object({
  zone: t.String(),
  useEmbeddedOffset: t.Boolean(),
  correction: t.Integer(),
  overwrite: t.Boolean(),
  interpolateGaps: t.Optional(t.Boolean()),
  elevation: t.Boolean(),
  useSrtm: t.Boolean(),
  preferSrtm: t.Optional(t.Boolean()),
})
const manualPosition = t.Object({
  latitude: t.Number({ minimum: -90, maximum: 90 }),
  longitude: t.Number({ minimum: -180, maximum: 180 }),
})

const catalogPosition = t.Object({
  ...manualPosition.properties,
  elevation: t.Optional(t.Number()),
})
const writeSelection = t.Object({
  photos: t.Array(t.String()),
  tracks: t.Array(t.String()),
  alignment: alignmentSchema,
  manual: t.Optional(t.Record(t.String(), manualPosition)),
  excluded: t.Optional(t.Array(t.String())),
})
const catalogRequest = t.Object({ catalog: t.String({ minLength: 1 }) })

function planMatches(
  body: Static<typeof writeSelection>,
  locals: LocalPhoto[],
  forCatalog: boolean
) {
  const selectedPhotos = locals.map(({ photo, lightroom }) =>
    forCatalog && !lightroom ? { ...photo, gps: null } : photo
  )
  const alignment = {
    ...body.alignment,
    interpolateGaps: body.alignment.interpolateGaps ?? false,
    preferSrtm: body.alignment.preferSrtm ?? false,
  }
  const captures = resolveCaptures(selectedPhotos, alignment)
  const index = indexTracks(resolveSelection(tracks, body.tracks))
  const matches = matchCaptures(captures, index, alignment, body.manual, new Set(body.excluded))
  return { alignment, matches }
}

const dist = join(import.meta.dir, "../../dist")
const app = new Elysia()
  .onRequest(({ request, set, status }) => {
    const url = new URL(request.url)
    const host = request.headers.get("host") || url.host
    const origin = request.headers.get("origin")
    if (
      !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(host) ||
      (origin && origin !== "http://" + host)
    ) {
      return status(
        403,
        "Open GPS Recorder - Image Tagger on this computer using its local address"
      )
    }
    if (url.pathname.startsWith("/api/lightroom/")) set.headers["Cache-Control"] = "no-store"
  })
  .onError(({ error, code, status }) => {
    if (code === "NOT_FOUND") return status(404, { message: "Not found" })
    if (code === "VALIDATION") return status(422, { message: "Invalid request" })
    return status(400, { message: messageOf(error) })
  })
  .group("/api", (api) =>
    api
      .get(
        "/health",
        () =>
          new Response(null, {
            status: 204,
            headers: { "Cache-Control": "no-store", "X-Geotagger-Instance": instanceId },
          })
      )
      .get("/browse", ({ query }) => browse(query.path, query.kind), {
        query: t.Object({
          path: t.Optional(t.String()),
          kind: t.Union([t.Literal("photos"), t.Literal("tracks")]),
        }),
      })
      .post(
        "/photos",
        ({ body }) => {
          const now = Date.now()
          for (const [id, load] of photoLoads) if (load.expires <= now) photoLoads.delete(id)
          const id = crypto.randomUUID()
          const load: PhotoLoad = { progress: null, selection: null, expires: Infinity }
          photoLoads.set(id, load)
          void loadPhotos(load, body.paths, body.folders ?? [])
          return { id }
        },
        {
          body: t.Object({
            ...supportedPaths.properties,
            folders: t.Optional(t.Array(t.String())),
          }),
        }
      )
      .get("/photos/:id", ({ params, set, status }) => {
        set.headers["Cache-Control"] = "no-store"
        const load = photoLoads.get(params.id)
        if (!load || load.expires <= Date.now())
          return status(404, { message: "Photo selection expired. Select the photos again." })
        if (load.error !== undefined) return status(400, { message: load.error })
        return { progress: load.progress, selection: load.selection }
      })
      .post(
        "/tracks",
        ({ body }) =>
          inspectFiles(body.paths, "tracks", async (path) => {
            const track = parseTrack(await Bun.file(path).text(), path, crypto.randomUUID())
            tracks.set(track.id, track)
            return track
          }),
        { body: supportedPaths }
      )
      .get("/preview/:id", async ({ params, status }) => {
        const item = photos.get(params.id)
        if (!item) return status(404, "Photo not found")
        const image = await preview(item).catch(() => null)
        if (!image) return status(404, "No preview is available for this photo")
        return new Response(image, {
          headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=300" },
        })
      })

      .post(
        "/lightroom/selections",
        ({ body }) => ({
          code: registerSelection(body.catalog, body.photos),
        }),
        {
          body: t.Object({
            ...catalogRequest.properties,
            photos: t.Array(
              t.Object({
                path: t.String({ minLength: 1 }),
                uuid: t.String({ minLength: 1 }),
                gps: t.Union([catalogPosition, t.Null()]),
              }),
              { minItems: 1 }
            ),
          }),
        }
      )
      .post(
        "/lightroom/selections/:code/open",
        ({ params, status }) =>
          loadSelection(params.code, photos) ??
          status(404, { message: "Lightroom selection expired. Send it again from Lightroom." })
      )
      .post(
        "/lightroom/batches",
        ({ body }) => {
          const locals = resolveSelection(photos, body.photos)
          const { alignment, matches } = planMatches(body, locals, true)
          return batchProgress(prepareCatalogBatch(matches, locals, alignment))
        },
        { body: writeSelection }
      )
      .get("/lightroom/batches/:id", ({ params, status }) => {
        const batch = catalogBatch(params.id)
        if (!batch)
          return status(404, {
            message: "Lightroom batch expired. Check Lightroom before preparing another batch.",
          })
        return batchProgress(batch)
      })
      .post("/lightroom/batches/:id/discard", ({ params, status }) =>
        discardCatalogBatch(params.id)
          ? { ok: true }
          : status(409, { message: "This batch has expired or is already being applied." })
      )
      .get("/lightroom/batches/:id/plan", ({ params, status }) => {
        const batch = catalogBatch(params.id)
        if (!batch)
          return status(404, {
            message: "Lightroom batch expired. Prepare it again in Image Tagger.",
          })
        if (batch.phase !== "ready")
          return status(409, { message: "This batch is unavailable or has already been claimed." })
        return { catalog: batch.catalog ?? null, entries: batch.entries }
      })
      .post(
        "/lightroom/batches/:id/claim",
        ({ params, body, status }) => {
          const batch = catalogBatch(params.id)
          if (!batch)
            return status(404, {
              message: "Lightroom batch expired. Prepare it again in Image Tagger.",
            })
          if (batch.phase !== "ready")
            return status(409, {
              message: "This batch is unavailable or has already been claimed.",
            })
          if (!isAbsolute(body.catalog) || (batch.catalog && batch.catalog !== body.catalog)) {
            return status(409, {
              message: "Open the catalog that supplied these photos before applying the batch.",
            })
          }
          batch.catalog = body.catalog
          batch.phase = "applying"
          batch.expires = Date.now() + 30 * 60_000
          return { ok: true }
        },
        { body: catalogRequest }
      )
      .post(
        "/lightroom/batches/:id/finish",
        ({ params, body, status }) => {
          const batch = catalogBatch(params.id)
          if (!batch)
            return status(404, {
              message: "Lightroom batch expired. Check Lightroom for its result.",
            })
          if (
            batch.catalog !== body.catalog ||
            (batch.phase !== "applying" && batch.phase !== "done")
          ) {
            return status(409, { message: "The active catalog does not have this batch." })
          }
          finishCatalogBatch(batch, body.results, photos)
          return { ok: true }
        },
        {
          body: t.Object({
            ...catalogRequest.properties,
            results: t.Array(
              t.Object({
                id: t.String(),
                status: t.Union([t.Literal("written"), t.Literal("skipped"), t.Literal("failed")]),
                message: t.String(),
                gps: t.Optional(catalogPosition),
              })
            ),
          }),
        }
      )
      .post(
        "/write",
        ({ body, status }) => {
          if (job && !job.done) return status(409, { message: "A batch is already writing" })
          const locals = resolveSelection(photos, body.photos)
          if (locals.some((local) => local.lightroom)) {
            return status(409, {
              message:
                "Apply this selection in Lightroom, or select the files in Image Tagger to write them directly.",
            })
          }
          const { alignment, matches } = planMatches(body, locals, false)
          const current: WriteJob = {
            id: crypto.randomUUID(),
            total: matches.length,
            done: false,
            results: [],
          }
          job = current
          void runWrite(current, matches, alignment, body.removeBackups ?? false)
          return { id: current.id }
        },
        { body: t.Object({ ...writeSelection.properties, removeBackups: t.Optional(t.Boolean()) }) }
      )
      .get("/write/:id", ({ params, status }) => {
        if (job?.id !== params.id) return status(404, { message: "Batch not found" })
        return {
          ...job,
          photos: job.results.flatMap((result) => {
            const photo = photos.get(result.id)?.photo
            return result.status === "written" && photo ? [photo] : []
          }),
        }
      })
  )
  .get("/", async ({ status }) => {
    const page = Bun.file(join(dist, "index.html"))
    return (await page.exists())
      ? page
      : status(503, "Build the frontend with bun run build, or use bun run dev")
  })
  .get("/assets/:name", async ({ params, status }) => {
    if (!/^[\w.-]+\.(?:m?js|css|woff2)$/.test(params.name)) return status(404, "Asset not found")
    const file = Bun.file(join(dist, "assets", params.name))
    return (await file.exists()) ? file : status(404, "Asset not found")
  })

export type App = typeof app
export { app }

if (import.meta.main) {
  const port = Number(process.env.GEOTAGGER_PORT ?? 4179)
  app.listen({ hostname: "127.0.0.1", port })
  const url = `http://127.0.0.1:${app.server?.port}`
  console.log(`GPS Recorder - Image Tagger is at ${url}`)

  if (!Bun.argv.includes("--no-open")) {
    const command =
      process.platform === "darwin"
        ? ["open", url]
        : process.platform === "win32"
          ? ["rundll32.exe", "url.dll,FileProtocolHandler", url]
          : ["xdg-open", url]
    try {
      Bun.spawn(command, { stdout: "ignore", stderr: "ignore" }).unref()
    } catch {
      // The URL remains available in the terminal if the opener is missing.
    }
  }
}
