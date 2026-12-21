import { createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js"
import type { FileKind } from "../server/files"
import { api, failure, responseData } from "./api"
import { dismissDialog } from "./dialog"
import { LoadingOverlay } from "./LoadingOverlay"

type BrowseData = NonNullable<Awaited<ReturnType<typeof api.browse.get>>["data"]>
type BrowseEntry = BrowseData["entries"][number]

export interface PickerChoice {
  paths: string[]
  folders: string[]
}

interface PickerProps {
  kind: FileKind
  initialFolder?: string
  onClose: () => void
  onChoose: (choice: PickerChoice, directory: string) => void
}

function FolderConfirmation(props: { count: number; onBack: () => void; onScan: () => void }) {
  let dialog!: HTMLDialogElement
  const close = (after = props.onBack) => void dismissDialog(dialog, after)
  onSettled(() => {
    dialog.showModal()
  })

  return (
    <dialog
      class="app-dialog folder-confirmation"
      ref={dialog}
      aria-labelledby="folder-confirmation-title"
      aria-describedby="folder-confirmation-description"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <header class="dialog-heading">
        <h2 id="folder-confirmation-title">Scan selected folders?</h2>
      </header>
      <p class="folder-confirmation-description" id="folder-confirmation-description">
        Image Tagger will look for supported photos in{" "}
        {props.count === 1 ? "the selected folder" : `all ${props.count} selected folders`},
        including subfolders.
      </p>
      <footer class="picker-footer">
        <button type="button" class="small-button" onClick={() => close()}>
          Back
        </button>
        <button type="button" class="primary-button" onClick={() => close(props.onScan)}>
          Scan folders
        </button>
      </footer>
    </dialog>
  )
}

export function Picker(props: PickerProps) {
  let dialog!: HTMLDialogElement
  let request = 0
  let anchor: string | undefined
  const [folder, setFolder] = createSignal<BrowseData>()
  const [address, setAddress] = createSignal(props.initialFolder ?? "")
  const [query, setQuery] = createSignal("")
  const [selected, setSelected] = createSignal(new Map<string, BrowseEntry["kind"]>())
  const [confirmation, setConfirmation] = createSignal<PickerChoice>()
  const [pending, setPending] = createSignal(true)
  const [error, setError] = createSignal("")
  const search = createMemo(() => query().trim().toLowerCase())
  const entries = createMemo(
    () => folder()?.entries.filter((entry) => entry.name.toLowerCase().includes(search())) ?? []
  )
  const files = createMemo(() => entries().filter((entry) => entry.kind === "file"))
  const folderCount = createMemo(
    () => [...selected().values()].filter((kind) => kind === "folder").length
  )
  const defaultFiles = createMemo(() => {
    const current = folder()
    if (
      !current ||
      pending() ||
      error() ||
      selected().size ||
      current.entries.some((entry) => entry.kind === "folder")
    ) {
      return undefined
    }
    return files()
  })
  const selectionSummary = () => {
    const count = defaultFiles()?.length
    if (count !== undefined)
      return `${count} ${search() ? "matching " : ""}${count === 1 ? "file" : "files"}`
    const folders = folderCount()
    return `${selected().size} selected${folders ? ` (${folders} ${folders === 1 ? "folder" : "folders"})` : ""}`
  }

  async function navigate(path?: string) {
    const current = ++request
    setPending(true)
    setError("")
    try {
      const result = responseData(
        await api.browse.get({ query: { path: path || undefined, kind: props.kind } })
      )
      if (current !== request) return
      anchor = undefined
      setFolder(result)
      setAddress(result.path)
      setQuery("")
    } catch (problem) {
      if (current === request) setError(failure(problem))
    } finally {
      if (current === request) setPending(false)
    }
  }

  onSettled(() => {
    dialog.showModal()
    void navigate(props.initialFolder)
  })

  const close = (after = props.onClose) => void dismissDialog(dialog, after)

  function toggle(entry: BrowseEntry, checked: boolean, range: boolean) {
    const items = props.kind === "photos" ? entries() : files()
    const from = range ? items.findIndex(({ path }) => path === anchor) : -1
    const to = items.indexOf(entry)
    const selection = from < 0 ? [entry] : items.slice(Math.min(from, to), Math.max(from, to) + 1)
    if (from < 0) anchor = entry.path
    setSelected((previous) => {
      const next = new Map(previous)
      for (const { path, kind } of selection) {
        if (checked) next.set(path, kind)
        else next.delete(path)
      }
      return next
    })
  }

  function clearSelection() {
    anchor = undefined
    setSelected(new Map())
  }

  function submit(choice: PickerChoice) {
    const directory = folder()?.path ?? address()
    close(() => untrack(() => props.onChoose(choice, directory)))
  }

  function useSelection() {
    const choice: PickerChoice = {
      paths: defaultFiles()?.map((entry) => entry.path) ?? [],
      folders: [],
    }
    for (const [path, kind] of selected())
      (kind === "folder" ? choice.folders : choice.paths).push(path)
    if (choice.folders.length) setConfirmation(choice)
    else if (choice.paths.length) submit(choice)
  }

  return (
    <dialog
      class="app-dialog picker"
      ref={dialog}
      aria-labelledby="picker-title"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <header class="dialog-heading">
        <h2 id="picker-title">{props.kind === "photos" ? "Select photos" : "Select GPX tracks"}</h2>
        <button type="button" class="icon-button" aria-label="Close picker" onClick={() => close()}>
          ×
        </button>
      </header>
      <nav class="picker-locations" aria-label="Locations">
        <For each={folder()?.locations ?? []}>
          {(location) => (
            <button type="button" class="small-button" onClick={() => void navigate(location.path)}>
              {location.name}
            </button>
          )}
        </For>
      </nav>
      <form
        class="picker-path"
        onSubmit={(event) => {
          event.preventDefault()
          void navigate(address())
        }}
      >
        <button
          type="button"
          class="small-button"
          aria-label="Parent folder"
          disabled={!folder()?.parent}
          onClick={() => void navigate(folder()?.parent ?? undefined)}
        >
          ↑
        </button>
        <input
          aria-label="Folder path"
          disabled={pending()}
          value={address()}
          onInput={(event) => setAddress(event.currentTarget.value)}
        />
        <button class="small-button" type="submit" disabled={pending()}>
          Go
        </button>
      </form>
      <div class="picker-tools">
        <input
          type="search"
          aria-label="Filter this folder"
          placeholder="Filter this folder"
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
        />
        <button
          type="button"
          class="text-button"
          disabled={pending() || !files().length}
          onClick={() =>
            setSelected((previous) => {
              const next = new Map(previous)
              for (const entry of files()) next.set(entry.path, "file")
              return next
            })
          }
        >
          Select visible files
        </button>
      </div>
      <Show when={error()}>
        <p role="alert" class="warning picker-message">
          {error()}
        </p>
      </Show>
      <p class="sr-only" aria-live="polite">
        {!pending() && `${entries().length} items`}
      </p>
      <div class="picker-list">
        <div class="picker-items" inert={pending()} aria-busy={pending() ? "true" : "false"}>
          <Show when={entries().length === 0 && !pending() && !error()}>
            <p class="empty-folder">
              No matching files or folders here.
              <Show when={props.kind === "photos"}>
                <span class="mt-1 block">
                  Supported image formats are DNG (.dng), Sony ARW (.arw), Nikon NEF (.nef), Canon
                  RAW (.cr2, .cr3, .crw), HEIC (.heic), and JPEG (.jpg, .jpeg).
                </span>
              </Show>
            </p>
          </Show>
          <For each={entries()}>
            {(entry) => (
              <Show
                when={entry.kind === "folder"}
                fallback={
                  <label
                    class="picker-row file-row"
                    onClick={(event) => {
                      if (event.target instanceof HTMLInputElement) {
                        toggle(entry, event.target.checked, event.shiftKey)
                      } else if (event.shiftKey) {
                        event.preventDefault()
                        toggle(entry, !selected().has(entry.path), true)
                      }
                    }}
                  >
                    <input type="checkbox" checked={selected().has(entry.path)} />
                    <span>{entry.name}</span>
                  </label>
                }
              >
                <div class="picker-row folder-row">
                  <Show when={props.kind === "photos"}>
                    <input
                      type="checkbox"
                      aria-label={`Select folder ${entry.name}`}
                      checked={selected().has(entry.path)}
                      onClick={(event) =>
                        toggle(entry, event.currentTarget.checked, event.shiftKey)
                      }
                    />
                  </Show>
                  <button
                    type="button"
                    class="folder-open"
                    onClick={() => void navigate(entry.path)}
                  >
                    <span class="folder-glyph" aria-hidden="true" />
                    <span>{entry.name}</span>
                    <span aria-hidden="true" class="row-arrow">
                      ›
                    </span>
                  </button>
                </div>
              </Show>
            )}
          </For>
        </div>
        <LoadingOverlay label={pending() ? "Loading folder…" : undefined} />
      </div>
      <footer class="picker-footer">
        <span aria-live="polite">{selectionSummary()}</span>
        <button
          type="button"
          class="text-button"
          disabled={!selected().size}
          onClick={clearSelection}
        >
          Clear
        </button>
        <button
          type="button"
          class="primary-button"
          disabled={pending() || (!selected().size && !defaultFiles()?.length)}
          onClick={useSelection}
        >
          {defaultFiles() ? (search() ? "Use matching files" : "Use all files") : "Use selection"}
        </button>
      </footer>
      <Show when={confirmation()} keyed>
        {(choice) => (
          <FolderConfirmation
            count={choice.folders.length}
            onBack={() => setConfirmation(undefined)}
            onScan={() => {
              setConfirmation(undefined)
              submit(choice)
            }}
          />
        )}
      </Show>
    </dialog>
  )
}
