import { render } from "@solidjs/web"
import { createEffect, createMemo, createSignal, createStore, For, onSettled, Show } from "solid-js"
import {
  indexTracks,
  matchCaptures,
  resolveCaptures,
  type Alignment,
  type ManualLocations,
  type Photo,
  type Position,
  type Track,
} from "../shared/alignment"
import type { FileProgress, FileSelection, WriteJob } from "../shared/results"
import type { FileKind } from "../server/files"
import type { batchProgress } from "../server/lightroom"
import { api, failure, responseData } from "./api"
import { BackendDialog } from "./BackendDialog"
import { dismissDialog } from "./dialog"
import { LoadingOverlay } from "./LoadingOverlay"
import { PhotoMap } from "./PhotoMap"
import { Picker, type PickerChoice } from "./Picker"
import { createTheme, ThemeSwitch } from "./ThemeSwitch"
import { bounds, correctionText, parseCorrection } from "./time"
import { AlignmentStep, SelectionStep, WriteStep } from "./WorkflowPanels"
import "@fontsource-variable/nunito"
import "./style.css"

type CatalogBatch = ReturnType<typeof batchProgress>
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const steps = ["Photos", "GPX tracks", "Alignment", "Write GPS"]

function TrackConfirmation(props: {
  onClose: () => void
  onBrowse: () => void
  onContinue: () => void
}) {
  let dialog!: HTMLDialogElement
  const close = (after = props.onClose) => void dismissDialog(dialog, after)
  onSettled(() => {
    dialog.showModal()
  })

  return (
    <dialog
      class="app-dialog track-confirmation"
      ref={dialog}
      aria-labelledby="track-confirmation-title"
      aria-describedby="track-confirmation-description"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <header class="dialog-heading">
        <h2 id="track-confirmation-title">Continue without GPX tracks?</h2>
      </header>
      <p class="track-confirmation-description" id="track-confirmation-description">
        Choose at least one GPX track to match photos by capture time. If you skip this step, you
        can place photos manually on the map.
      </p>
      <footer class="picker-footer flex-wrap">
        <button type="button" class="small-button" onClick={() => close(props.onContinue)}>
          Continue without GPX
        </button>
        <button
          type="button"
          class="primary-button"
          autofocus
          onClick={() => close(props.onBrowse)}
        >
          Choose GPX tracks
        </button>
      </footer>
    </dialog>
  )
}

function AppView() {
  const theme = createTheme()
  const [step, setStep] = createSignal(0)
  const [picker, setPicker] = createSignal<FileKind | null>(null)
  const [confirmWithoutTracks, setConfirmWithoutTracks] = createSignal(false)
  const [photoSelection, setPhotos] = createSignal<FileSelection<Photo>>({
    items: [],
    failures: [],
  })
  const [trackSelection, setTracks] = createSignal<FileSelection<Track>>({
    items: [],
    failures: [],
  })
  const photos = () => photoSelection().items
  const tracks = () => trackSelection().items
  const [selected, setSelected] = createSignal<string | null>(null)
  const [mapFocus, setMapFocus] = createSignal<{ id: string }>()
  const [placementPhotos, setPlacementPhotos] = createSignal<Photo[]>([])
  const [manual, setManual] = createSignal<ManualLocations>({})
  const [excluded, setExcluded] = createSignal<ReadonlySet<string>>(new Set())
  const [removeBackups, setRemoveBackups] = createSignal(false)
  const [loading, setLoading] = createSignal<FileKind | "folders">()
  const [photoProgress, setPhotoProgress] = createSignal<FileProgress>()
  const [writing, setWriting] = createSignal(false)
  const [error, setError] = createSignal("")
  const [alignment, setAlignment] = createStore<Alignment>({
    zone: "",
    useEmbeddedOffset: true,
    correction: 0,
    overwrite: false,
    interpolateGaps: false,
    elevation: false,
    useSrtm: false,
    preferSrtm: false,
  })
  const [offsetInput, setOffsetInput] = createSignal("+00:00:00")
  const [job, setJob] = createSignal<WriteJob | null>(null)
  const [catalogName, setCatalogName] = createSignal<string>()
  const [destination, setDestination] = createSignal<"files" | "lightroom">("files")
  const [batch, setBatch] = createSignal<CatalogBatch>()
  const working = () => !!loading() || writing() || batch()?.phase === "preparing"
  const activeBatch = () => batch()?.done === false
  const loadingLabel = () => {
    if (loading() === "folders" && !photoProgress()) return "Scanning selected folders…"
    if (loading() === "photos" || loading() === "folders") return "Reading photo metadata…"
    if (loading() === "tracks") return "Reading GPX tracks…"
    if (batch()?.phase === "preparing" || (writing() && destination() === "lightroom"))
      return "Preparing Lightroom batch…"
    if (writing()) return "Writing GPS…"
  }
  const loadingProgress = () => {
    if (loading()) return photoProgress()
    const catalog = batch()
    if (catalog?.phase === "preparing") return { completed: catalog.prepared, total: catalog.total }
    const current = job()
    if (writing() && current) return { completed: current.results.length, total: current.total }
  }
  const folders: Partial<Record<FileKind, string>> = {}

  const index = createMemo(() => indexTracks(tracks()))
  const captures = createMemo(() => {
    const selected =
      destination() === "lightroom" && !catalogName()
        ? photos().map((photo) => ({ ...photo, gps: null }))
        : photos()
    return resolveCaptures(selected, {
      zone: alignment.zone.trim(),
      useEmbeddedOffset: alignment.useEmbeddedOffset,
    })
  })
  const matches = createMemo(() =>
    matchCaptures(captures(), index(), alignment, manual(), excluded())
  )
  const taggedCount = createMemo(
    () => matches().filter((match) => match.status === "matched").length
  )
  const existingCount = createMemo(
    () => matches().filter((match) => match.status === "existing").length
  )
  const trackRange = createMemo(() => bounds(tracks().flatMap((track) => track.range ?? [])))
  const photoRange = createMemo(() =>
    bounds(matches().flatMap((match) => (match.time === undefined ? [] : [match.time])))
  )
  const cameraRange = createMemo(() =>
    bounds(photos().flatMap((photo) => (photo.captured ? [photo.captured] : [])))
  )
  const canGo = (target: number) => target === 0 || photos().length > 0
  const validCorrection = () => parseCorrection(offsetInput()) !== null

  function update(partial: Partial<Alignment>) {
    setAlignment((draft) => {
      Object.assign(draft, partial)
    })
  }

  function go(target: number, confirmed = false) {
    if (canGo(target) && !working()) {
      if (target === 2 && step() < 2 && !tracks().length && !confirmed) {
        setConfirmWithoutTracks(true)
        return
      }
      setStep(target)
      if (target !== 2) setPlacementPhotos([])
      setError("")
    }
  }

  function setOffset(seconds: number) {
    update({ correction: seconds })
    setOffsetInput(correctionText(seconds))
  }

  function setLocation(ids: string[], position: Position | undefined) {
    setManual((current) => {
      const next = { ...current }
      for (const id of ids) {
        if (position) next[id] = position
        else delete next[id]
      }
      return next
    })
    if (position) restoreMarkers(ids)
    setPlacementPhotos([])
    setSelected(position ? (ids[0] ?? null) : null)
  }

  function removeMarker(id: string) {
    if (manual()[id]) {
      setLocation([id], undefined)
      return
    }
    setExcluded((current) => new Set(current).add(id))
    setSelected(null)
  }

  function restoreMarkers(ids: string[]) {
    if (!ids.some((id) => excluded().has(id))) return
    setExcluded((current) => {
      const next = new Set(current)
      for (const id of ids) next.delete(id)
      return next
    })
  }

  function updatePhotos(items: Photo[]) {
    const updated = new Map(items.map((photo) => [photo.id, photo]))
    setPhotos((previous) => ({
      ...previous,
      items: previous.items.map((photo) => updated.get(photo.id) ?? photo),
    }))
  }

  async function readPhotos<T extends FileSelection<Photo>>(
    poll: () => Promise<{
      data: { progress: FileProgress | null; selection: T | null } | null
      error: unknown
      status: number
    }>
  ) {
    let failedPolls = 0
    for (;;) {
      const response = await poll().catch((error: unknown) => {
        if (!(error instanceof TypeError)) throw error
        return { data: null, error, status: 0 }
      })
      if ((response.status === 0 || response.status >= 500) && failedPolls < 3) {
        failedPolls++
        await wait(1000)
        continue
      }
      const { progress, selection } = responseData(response)
      if (selection) return selection
      failedPolls = 0
      setPhotoProgress(progress ?? undefined)
      await wait(300)
    }
  }

  onSettled(() => {
    const code = new URLSearchParams(location.hash.slice(1)).get("lightroom-selection")
    if (!code) return
    void (async () => {
      setLoading("photos")
      try {
        const selection = await readPhotos(() => api.lightroom.selections({ code }).open.post())
        setPhotos(selection)
        if (selection.items.length) {
          setCatalogName(selection.catalogName)
          setDestination("lightroom")
          setStep(1)
        } else {
          setError(
            "No accessible photos in supported formats were found in the Lightroom selection."
          )
        }
        history.replaceState(null, "", location.pathname + location.search)
      } catch (problem) {
        setError(failure(problem))
      } finally {
        setLoading(undefined)
        setPhotoProgress(undefined)
      }
    })()
  })

  createEffect(
    () => (batch()?.done ? undefined : batch()?.id),
    (id) => {
      if (!id) return
      let watching = true
      void (async () => {
        let failures = 0
        while (watching) {
          try {
            await wait(500)
            if (!watching) return
            const response = await api.lightroom.batches({ id }).get()
            if (!watching) return
            if (response.error?.status === 404) {
              setError(failure(response.error))
              setBatch(undefined)
              return
            }
            const current = responseData(response)
            failures = 0
            setBatch(current)
            if (current.done) {
              setJob(current)
              updatePhotos(current.photos)
              return
            }
          } catch {
            if (!watching) return
            failures++
            if (failures === 3) {
              setError(
                "Image Tagger lost its connection. Check Lightroom before preparing another batch."
              )
              setBatch(undefined)
              return
            }
          }
        }
      })()
      return () => {
        watching = false
      }
    }
  )

  async function discardBatch() {
    const current = batch()
    if (current?.phase !== "ready") return
    setError("")
    try {
      responseData(await api.lightroom.batches({ id: current.id }).discard.post())
      setBatch(undefined)
    } catch (problem) {
      setError(failure(problem))
    }
  }

  async function load(kind: FileKind, choice: PickerChoice, directory: string) {
    folders[kind] = directory
    setPicker(null)
    setLoading(kind === "photos" && choice.folders?.length ? "folders" : kind)
    setJob(null)
    setSelected(null)
    setMapFocus(undefined)
    setError("")
    try {
      if (kind === "photos") {
        const { id } = responseData(await api.photos.post(choice))
        const photos = await readPhotos(() => api.photos({ id }).get())
        setPhotos(photos)
        setCatalogName(undefined)
        setDestination("files")
        setBatch(undefined)
        setManual({})
        setExcluded(new Set<string>())
        if (!photos.items.length && !photos.failures.length)
          setError("No photos in supported formats were found in the selection.")
      } else setTracks(responseData(await api.tracks.post({ paths: choice.paths })))
    } catch (problem) {
      setError(failure(problem))
    } finally {
      setLoading(undefined)
      setPhotoProgress(undefined)
    }
  }

  async function write() {
    if (working() || activeBatch() || !validCorrection() || !taggedCount()) return
    setWriting(true)
    setError("")
    setJob(null)
    const selection = {
      photos: photos().map((photo) => photo.id),
      tracks: tracks().map((track) => track.id),
      alignment: { ...alignment, zone: alignment.zone.trim() },
      manual: manual(),
      excluded: [...excluded()],
    }
    try {
      if (destination() === "lightroom") {
        const queued = responseData(await api.lightroom.batches.post(selection))
        setBatch(queued)
        if (queued.done) setJob(queued)
        return
      }
      const queued = responseData(
        await api.write.post({ ...selection, removeBackups: removeBackups() })
      )
      let current
      do {
        if (current) await wait(300)
        current = responseData(await api.write({ id: queued.id }).get())
        setJob(current)
      } while (!current.done)
      updatePhotos(current.photos)
    } catch (problem) {
      setError(failure(problem))
    } finally {
      setWriting(false)
    }
  }

  return (
    <main class="app">
      <header class="app-header">
        <div class="brand">
          <span class="brand-icon" aria-hidden="true">
            <i />
          </span>
          <h1>GPS Recorder - Image Tagger</h1>
        </div>
        <div class="header-tools">
          <div class="header-counts" aria-label="Current selection">
            <span>
              {photos().length} {photos().length === 1 ? "photo" : "photos"}
            </span>
            <span>
              {tracks().length} {tracks().length === 1 ? "track file" : "track files"}
            </span>
          </div>
          <ThemeSwitch mode={theme.mode()} onSelect={theme.select} />
        </div>
      </header>

      <div class="workspace">
        <aside class="workflow" aria-label="Geotagging steps">
          <div class="workflow-content" inert={working()} aria-busy={working() ? "true" : "false"}>
            <nav class="step-nav" aria-label="Steps">
              <For each={steps}>
                {(label, number) => (
                  <button
                    type="button"
                    aria-current={step() === number() ? "step" : undefined}
                    disabled={!canGo(number()) || working()}
                    class={{ "step-active": step() === number() }}
                    onClick={() => go(number())}
                  >
                    <span>{number() + 1}</span>
                    {label}
                  </button>
                )}
              </For>
            </nav>
            <div class="step-body">
              <Show when={error()}>
                <p role="alert" class="warning">
                  {error()}
                </p>
              </Show>
              <Show when={step() < 2}>
                <SelectionStep
                  kind={step() === 0 ? "photos" : "tracks"}
                  photos={photoSelection()}
                  tracks={trackSelection()}
                  cameraRange={cameraRange()}
                  catalogName={catalogName()}
                  onBrowse={setPicker}
                />
              </Show>
              <Show when={step() === 2}>
                <AlignmentStep
                  settings={alignment}
                  onSettings={update}
                  offsetInput={offsetInput()}
                  validCorrection={validCorrection()}
                  onOffsetText={(value) => {
                    setOffsetInput(value)
                    const seconds = parseCorrection(value)
                    if (seconds !== null) update({ correction: seconds })
                  }}
                  onOffset={setOffset}
                  photoRange={photoRange()}
                  trackRange={trackRange()}
                  matched={taggedCount()}
                  kept={existingCount()}
                  matches={matches()}
                  selected={selected()}
                  manualPhoto={placementPhotos()[0]?.id}
                  onRestore={(id) => restoreMarkers([id])}
                  onLocate={(id) => {
                    setPlacementPhotos([])
                    setSelected(id)
                    setMapFocus({ id })
                  }}
                  onPlace={(photos) => {
                    setSelected(null)
                    setPlacementPhotos(photos)
                    if (photos[0]) setMapFocus({ id: photos[0].id })
                  }}
                />
              </Show>
              <Show when={step() === 3}>
                <WriteStep
                  job={job()}
                  matched={taggedCount()}
                  total={photos().length}
                  useSrtm={alignment.elevation && alignment.useSrtm}
                  preferSrtm={alignment.preferSrtm}
                  removeBackups={removeBackups()}
                  onRemoveBackups={setRemoveBackups}
                  catalogName={catalogName()}
                  destination={destination()}
                  onDestination={setDestination}
                  batch={batch()}
                  onDiscard={() => void discardBatch()}
                />
              </Show>
            </div>

            <footer class="step-footer">
              <Show when={step() > 0}>
                <button
                  class="small-button back-button"
                  type="button"
                  disabled={working()}
                  onClick={() => go(step() - 1)}
                >
                  Back
                </button>
              </Show>
              <Show
                when={step() < 3}
                fallback={
                  <Show
                    when={batch()?.phase === "ready"}
                    fallback={
                      <Show
                        when={destination() === "lightroom" && job()?.done}
                        fallback={
                          <button
                            class="primary-button"
                            type="button"
                            disabled={
                              working() || activeBatch() || !taggedCount() || !validCorrection()
                            }
                            onClick={() => void write()}
                          >
                            {destination() === "lightroom"
                              ? "Prepare Lightroom batch"
                              : writing()
                                ? "Writing…"
                                : job()?.done
                                  ? "Write again"
                                  : "Write GPS"}
                          </button>
                        }
                      >
                        <button
                          class="primary-button"
                          type="button"
                          onClick={() => {
                            setBatch(undefined)
                            setJob(null)
                          }}
                        >
                          Review another batch
                        </button>
                      </Show>
                    }
                  >
                    <a
                      class="primary-button"
                      href={
                        "lightroom://app.geotagger.lightroom/apply?port=" +
                        (location.port || "80") +
                        "&code=" +
                        batch()?.id
                      }
                    >
                      Open in Lightroom
                    </a>
                  </Show>
                }
              >
                <button
                  class="primary-button"
                  type="button"
                  disabled={!canGo(step() + 1) || working() || (step() === 2 && !validCorrection())}
                  onClick={() => go(step() + 1)}
                >
                  {["Continue to tracks", "Continue to alignment", "Review writes"][step()]}{" "}
                  <span aria-hidden="true">→</span>
                </button>
              </Show>
            </footer>
          </div>
          <LoadingOverlay label={loadingLabel()} progress={loadingProgress()} />
        </aside>

        <PhotoMap
          tracks={tracks()}
          matches={matches()}
          selected={selected()}
          focus={mapFocus()}
          onSelect={setSelected}
          dark={theme.dark()}
          placementPhotos={placementPhotos()}
          canEdit={step() === 2 && !working()}
          onRemoveMarker={removeMarker}
          hasManualLocation={
            placementPhotos().length === 1 && Boolean(manual()[placementPhotos()[0].id])
          }
          onSetLocation={setLocation}
          onCancelPlacement={() => setPlacementPhotos([])}
        />
      </div>

      <Show when={confirmWithoutTracks()}>
        <TrackConfirmation
          onClose={() => setConfirmWithoutTracks(false)}
          onBrowse={() => {
            setConfirmWithoutTracks(false)
            go(1)
            setPicker("tracks")
          }}
          onContinue={() => {
            setConfirmWithoutTracks(false)
            go(2, true)
          }}
        />
      </Show>
      <Show when={picker()} keyed>
        {(kind) => (
          <Picker
            kind={kind}
            initialFolder={folders[kind] ?? folders.photos}
            onClose={() => setPicker(null)}
            onChoose={(choice, directory) => void load(kind, choice, directory)}
          />
        )}
      </Show>
      <BackendDialog />
    </main>
  )
}

render(() => <AppView />, document.getElementById("app")!)
