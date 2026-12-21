import { readdir, realpath, stat } from "node:fs/promises"
import { homedir, userInfo } from "node:os"
import { photoFormat } from "../shared/photo-formats"
import { messageOf, type FileSelection } from "../shared/results"
import { basename, dirname, extname, isAbsolute, join, parse } from "node:path"

export type FileKind = "photos" | "tracks"

export function accepts(path: string, kind: FileKind) {
  const extension = extname(path).toLowerCase()
  return kind === "photos" ? photoFormat(extension) !== undefined : extension === ".gpx"
}

export async function filePath(path: string, kind: FileKind) {
  if (!isAbsolute(path) || !accepts(path, kind)) throw new Error("Unsupported file")
  const resolved = await realpath(path)
  if (!accepts(resolved, kind) || !(await stat(resolved)).isFile())
    throw new Error("Unsupported file")
  return resolved
}

export async function inspectFiles<T>(
  paths: string[],
  kind: FileKind,
  inspect: (path: string) => Promise<T>,
  onProgress?: (completed: number, total: number) => void
): Promise<FileSelection<T>> {
  const inputs = await Promise.all(
    [...new Set(paths)].map(async (input) => {
      try {
        return { input, path: await filePath(input, kind) }
      } catch (error) {
        return { failure: { path: input, message: messageOf(error) } }
      }
    })
  )

  const distinctPaths = new Set(inputs.flatMap(({ path }) => (path === undefined ? [] : [path])))
  let completed = inputs.filter(({ failure }) => failure).length
  const total = completed + distinctPaths.size
  onProgress?.(completed, total)
  const inspections = new Map<string, Promise<T>>()
  const results = await Promise.all(
    inputs.map(async ({ failure, input, path }) => {
      if (failure) return { failure }
      try {
        let item = inspections.get(path)
        if (!item) {
          item = (async () => {
            try {
              return await inspect(path)
            } finally {
              onProgress?.(++completed, total)
            }
          })()
          inspections.set(path, item)
        }
        return { path, item: await item }
      } catch (error) {
        return { failure: { path: input, message: messageOf(error) } }
      }
    })
  )

  const selection: FileSelection<T> = { items: [], failures: [] }
  const seen = new Set<string>()
  for (const result of results) {
    if (result.failure) selection.failures.push(result.failure)
    else if (!seen.has(result.path)) {
      selection.items.push(result.item)
      seen.add(result.path)
    }
  }
  return selection
}

export async function scanPhotoFolders(paths: string[]): Promise<FileSelection<string>> {
  const selection: FileSelection<string> = { items: [], failures: [] }
  const visited = new Set<string>()

  for (const path of new Set(paths)) {
    let root: string
    try {
      if (!isAbsolute(path)) throw new Error("Enter an absolute folder path")
      root = await realpath(path)
    } catch (error) {
      selection.failures.push({ path, message: messageOf(error) })
      continue
    }

    const pending = [root]
    while (pending.length) {
      const directory = pending.pop()!
      if (visited.has(directory)) continue
      visited.add(directory)
      try {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          if (entry.name.startsWith(".")) continue
          const entryPath = join(directory, entry.name)
          if (entry.isDirectory()) pending.push(entryPath)
          else if (entry.isFile() && accepts(entry.name, "photos")) selection.items.push(entryPath)
        }
      } catch (error) {
        selection.failures.push({ path: directory, message: messageOf(error) })
      }
    }
  }

  selection.items.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  return selection
}

async function locations() {
  const home = homedir()
  const candidates = [
    { name: "Home", path: home },
    { name: "Workspace", path: process.cwd() },
  ]
  if (process.platform === "win32") {
    for (const drive of "ABCDEFGHIJKLMNOPQRSTUVWXYZ")
      candidates.push({ name: drive + ":", path: drive + ":\\" })
  } else {
    candidates.push({ name: "Computer", path: "/" })
    if (process.platform === "darwin") candidates.push({ name: "Volumes", path: "/Volumes" })
    if (process.platform === "linux") {
      candidates.push(
        { name: "Media", path: "/media" },
        { name: "Removable drives", path: join("/run/media", userInfo().username) },
        { name: "Mounts", path: "/mnt" }
      )
    }
  }
  return (
    await Promise.all(
      candidates.map(async (location) => {
        try {
          return (await stat(location.path)).isDirectory() ? location : null
        } catch {
          return null
        }
      })
    )
  ).filter((location) => location !== null)
}

export async function browse(input: string | undefined, kind: FileKind) {
  const path = input || homedir()
  if (!isAbsolute(path)) throw new Error("Enter an absolute folder path")
  const items = await readdir(path, { withFileTypes: true })
  const entries = await Promise.all(
    items
      .filter((item) => !item.name.startsWith("."))
      .map(async (item) => {
        const itemPath = join(path, item.name)
        const info = item.isSymbolicLink() ? await stat(itemPath).catch(() => undefined) : item
        if (info?.isDirectory()) return { name: item.name, path: itemPath, kind: "folder" as const }
        if (info?.isFile() && accepts(item.name, kind))
          return { name: item.name, path: itemPath, kind: "file" as const }
        return null
      })
  )

  return {
    path,
    parent: dirname(path) === path ? null : dirname(path),
    name: basename(path) || parse(path).root,
    locations: await locations(),
    entries: entries
      .filter((entry) => entry !== null)
      .sort((a, b) =>
        a.kind === b.kind
          ? a.name.localeCompare(b.name, undefined, { numeric: true })
          : a.kind === "folder"
            ? -1
            : 1
      ),
  }
}
