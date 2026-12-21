import { basename, isAbsolute } from "node:path"
import {
  type Alignment,
  type Match,
  type Photo,
  type Position,
  matchLabel,
} from "../shared/alignment"
import {
  messageOf,
  type FileProgress,
  type FileSelection,
  type WriteResult,
} from "../shared/results"
import { resolveElevation } from "./elevation"
import { filePath } from "./files"
import { inspectPhoto, type LocalPhoto } from "./metadata"
import { SrtmLookup } from "./srtm"

interface CatalogPhoto {
  path: string
  uuid: string
  gps: Position | null
}

type CatalogSelection = FileSelection<Photo> & { catalogName: string }
interface IncomingSelection {
  catalog: string
  photos: CatalogPhoto[]
  expires: number
  progress: FileProgress
  loaded?: Promise<CatalogSelection>
  result?: CatalogSelection
}

interface CatalogEntry {
  id: string
  path: string
  uuid?: string
  position: Position
  replaceExisting: boolean
  elevationNote: string
}

export type CatalogWriteResult = Omit<WriteResult, "name" | "backup"> & { gps?: Position }
export interface CatalogBatch {
  id: string
  expires: number
  total: number
  prepared: number
  phase: "preparing" | "ready" | "applying" | "done"
  catalog?: string
  entries: CatalogEntry[]
  results: WriteResult[]
  photos: Photo[]
  names: Map<string, string>
}

const selections = new Map<string, IncomingSelection>()
const batches = new Map<string, CatalogBatch>()
const minute = 60_000
const selectionLifetime = 10 * minute

function removeExpired(items: Map<string, { expires: number }>) {
  for (const [id, item] of items) if (item.expires <= Date.now()) items.delete(id)
}

export function registerSelection(catalog: string, photos: CatalogPhoto[]) {
  if (!isAbsolute(catalog)) throw new Error("Lightroom did not provide an absolute catalog path")
  removeExpired(selections)
  const code = crypto.randomUUID()
  const entries = new Map<string, CatalogPhoto>()
  for (const photo of photos) if (!entries.has(photo.uuid)) entries.set(photo.uuid, photo)
  selections.set(code, {
    catalog,
    photos: [...entries.values()],
    expires: Date.now() + selectionLifetime,
    progress: { completed: 0, total: entries.size },
  })
  return code
}

export function loadSelection(code: string, photos: Map<string, LocalPhoto>) {
  removeExpired(selections)
  const selection = selections.get(code)
  if (!selection) return
  selection.loaded ??= (async () => {
    selection.expires = Infinity
    const result: CatalogSelection = {
      catalogName: basename(selection.catalog),
      items: [],
      failures: [],
    }
    const originals = new Map<string, Promise<LocalPhoto>>()
    const rows = await Promise.all(
      selection.photos.map(async (entry) => {
        try {
          const path = await filePath(entry.path, "photos")
          let inspection = originals.get(path)
          if (!inspection) {
            inspection = inspectPhoto(path)
            originals.set(path, inspection)
          }
          const original = await inspection
          const photo = { ...original.photo, id: crypto.randomUUID(), gps: entry.gps }
          photos.set(photo.id, {
            ...original,
            photo,
            lightroom: { catalog: selection.catalog, uuid: entry.uuid },
          })
          return { photo }
        } catch (error) {
          return { failure: { path: entry.path, message: messageOf(error) } }
        } finally {
          selection.progress.completed++
        }
      })
    )
    for (const row of rows) {
      if (row.failure) result.failures.push(row.failure)
      else result.items.push(row.photo)
    }
    selection.expires = Date.now() + selectionLifetime
    return (selection.result = result)
  })()
  return { progress: selection.progress, selection: selection.result ?? null }
}

export function catalogBatch(id: string) {
  removeExpired(batches)
  return batches.get(id)
}

export function discardCatalogBatch(id: string) {
  const batch = catalogBatch(id)
  return batch?.phase === "ready" && batches.delete(id)
}

export function batchProgress(batch: CatalogBatch) {
  return {
    id: batch.id,
    total: batch.total,
    results: batch.results,
    photos: batch.photos,
    done: batch.phase === "done",
    phase: batch.phase,
    prepared: batch.prepared,
    ready: batch.entries.length,
  }
}

export function prepareCatalogBatch(matches: Match[], locals: LocalPhoto[], alignment: Alignment) {
  const catalog = locals[0]?.lightroom?.catalog
  if (locals.some((local) => local.lightroom?.catalog !== catalog)) {
    throw new Error("Select photos from one Lightroom catalog")
  }
  const sources = new Map(locals.map((local) => [local.photo.id, local]))
  removeExpired(batches)
  const batch: CatalogBatch = {
    id: crypto.randomUUID(),
    expires: Date.now() + 30 * minute,
    total: matches.length,
    phase: "preparing",
    prepared: 0,
    catalog,
    entries: [],
    results: [],
    photos: [],
    names: new Map(matches.map(({ photo }) => [photo.id, photo.name])),
  }
  batches.set(batch.id, batch)

  void (async () => {
    const terrain = new SrtmLookup()
    for (const match of matches) {
      const item = { id: match.photo.id, name: match.photo.name }
      try {
        if (match.status !== "matched") {
          batch.results.push({ ...item, status: "skipped", message: matchLabel(match) })
        } else {
          const local = sources.get(item.id)!
          const { position, note } = await resolveElevation(match, alignment, terrain)
          batch.entries.push({
            id: item.id,
            path: local.path,
            uuid: local.lightroom?.uuid,
            position,
            replaceExisting: alignment.overwrite || match.source === "manual",
            elevationNote: note,
          })
        }
      } catch (error) {
        batch.results.push({ ...item, status: "failed", message: messageOf(error) })
      } finally {
        batch.prepared++
        batch.expires = Date.now() + 30 * minute
      }
    }
    batch.phase = batch.entries.length ? "ready" : "done"
    batch.expires = Date.now() + 30 * minute
  })()
  return batch
}

export function finishCatalogBatch(
  batch: CatalogBatch,
  results: CatalogWriteResult[],
  photos: Map<string, LocalPhoto>
) {
  const entries = new Map(batch.entries.map((entry) => [entry.id, entry]))
  if (
    results.length !== entries.size ||
    new Set(results.map((result) => result.id)).size !== entries.size ||
    results.some(
      (result) => !entries.has(result.id) || (result.status === "written" && !result.gps)
    )
  ) {
    throw new Error("Lightroom returned results for a different batch")
  }
  if (batch.phase === "done") return
  for (const result of results) {
    const { id, status, message, gps } = result
    const entry = entries.get(id)!
    batch.results.push({
      id,
      status,
      name: batch.names.get(id)!,
      message: status === "written" ? message + entry.elevationNote : message,
    })
    const local = photos.get(id)
    if (local?.lightroom && gps) {
      local.photo = { ...local.photo, gps }
      batch.photos.push(local.photo)
    }
  }
  batch.phase = "done"
  batch.expires = Date.now() + 30 * minute
}
