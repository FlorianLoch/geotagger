import { createMemo, createSignal, For, Show } from "solid-js"
import {
  mapPosition,
  matchLabel,
  type Alignment,
  type Match,
  type Photo,
  type Track,
} from "../shared/alignment"
import type { Failure, FileSelection, WriteJob } from "../shared/results"
import type { FileKind } from "../server/files"
import type { batchProgress } from "../server/lightroom"
import { photoDragType } from "./PhotoMap"
import { PhotoPreview } from "./PhotoPreview"
import placeIcon from "./icons/place.svg?inline"
import addLocationIcon from "./icons/add_location_alt.svg?inline"
import undoIcon from "./icons/undo.svg?inline"
import { bounds, correctionText, formatCameraSpan, formatSpan } from "./time"

type TimeRange = [number, number] | null

const timezones = ["UTC", ...Intl.supportedValuesOf("timeZone")]

function pathName(path: string) {
  return path.split(/[\\/]/).at(-1)
}

function Failures(props: { items: Failure[] }) {
  return (
    <Show when={props.items.length}>
      <details class="warning failure-list" open>
        <summary>{props.items.length} could not be opened</summary>
        <ul>
          <For each={props.items}>
            {(item) => (
              <li>
                <b>{pathName(item.path)}</b> {item.message}
              </li>
            )}
          </For>
        </ul>
      </details>
    </Show>
  )
}

interface SelectionProps {
  kind: FileKind
  photos: FileSelection<Photo>
  tracks: FileSelection<Track>
  cameraRange: [string, string] | null
  catalogName?: string
  onBrowse: (kind: FileKind) => void
}

export function SelectionStep(props: SelectionProps) {
  const [preview, setPreview] = createSignal<Photo>()
  const isPhotos = () => props.kind === "photos"
  const label = () => (isPhotos() ? "photos" : "GPX tracks")
  const selection = () => (isPhotos() ? props.photos : props.tracks)

  return (
    <>
      <h2>Select {label()}</h2>
      <p class="step-help">
        {isPhotos()
          ? "Choose the photos you want to geotag."
          : "Choose GPX recordings or continue to place photos manually."}
      </p>
      <Show when={props.catalogName && !isPhotos()}>
        <p class="step-help">Photos selected in {props.catalogName}</p>
        <Failures items={props.photos.failures} />
      </Show>
      <button type="button" class="selection-button" onClick={() => props.onBrowse(props.kind)}>
        <span class="folder-glyph" aria-hidden="true" />
        <span>
          {selection().items.length ? "Change" : "Browse"} {label()}
        </span>
        <span aria-hidden="true">›</span>
      </button>
      <Failures items={selection().failures} />
      <Show when={props.cameraRange || (isPhotos() && props.photos.items.length)}>
        <div class="range-block">
          <h3>Camera time span</h3>
          <p>{props.cameraRange ? formatCameraSpan(props.cameraRange) : "No capture timestamps"}</p>
        </div>
      </Show>
      <Show when={isPhotos() && props.photos.items.length}>
        <ul class="file-list photo-list">
          <For each={props.photos.items}>
            {(photo) => (
              <li>
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={`Preview ${photo.name}`}
                  onClick={() => setPreview(photo)}
                >
                  <span>{photo.name}</span>
                  <small>
                    {photo.gps ? "GPS · " : ""}
                    {photo.format}
                  </small>
                </button>
              </li>
            )}
          </For>
        </ul>
        <Show when={preview()} keyed>
          {(photo) => <PhotoPreview photo={photo} onClose={() => setPreview(undefined)} />}
        </Show>
      </Show>
      <Show when={!isPhotos()}>
        <For each={props.tracks.items}>
          {(track) => (
            <div class="range-block">
              <h3>{track.name}</h3>
              <p>{formatSpan(track.range)}</p>
            </div>
          )}
        </For>
      </Show>
    </>
  )
}

function TimelineBar(props: { label: string; range: TimeRange; extent: TimeRange; color: string }) {
  const bar = createMemo(() => {
    if (!props.range || !props.extent) return undefined
    const [start, end] = props.range
    const [from, to] = props.extent
    const width = Math.max(to - from, 1)
    return {
      left: `${(100 * (start - from)) / width}%`,
      width: `${(100 * (end - start)) / width}%`,
    }
  })
  return (
    <div class="timeline-row">
      <span>{props.label}</span>
      <div class="timeline-bar" title={formatSpan(props.range)}>
        <Show when={bar()}>{(style) => <i class={props.color} style={style()} />}</Show>
      </div>
    </div>
  )
}

function Timeline(props: { photos: TimeRange; tracks: TimeRange }) {
  const extent = createMemo(() => bounds([...(props.photos ?? []), ...(props.tracks ?? [])]))
  return (
    <div class="timeline" aria-label="Capture and GPX time spans">
      <TimelineBar label="Photos" range={props.photos} extent={extent()} color="time-photos" />
      <TimelineBar label="GPX" range={props.tracks} extent={extent()} color="time-gpx" />
      <dl class="time-details">
        <dt>Photos</dt>
        <dd>{props.photos ? formatSpan(props.photos) : "No resolved capture times"}</dd>
        <dt>GPX</dt>
        <dd>{formatSpan(props.tracks)}</dd>
      </dl>
    </div>
  )
}

interface AlignmentProps {
  settings: Alignment
  offsetInput: string
  validCorrection: boolean
  photoRange: TimeRange
  trackRange: TimeRange
  matched: number
  kept: number
  matches: Match[]
  selected: string | null
  manualPhoto?: string
  onSettings: (settings: Partial<Alignment>) => void
  onOffsetText: (text: string) => void
  onOffset: (seconds: number) => void
  onLocate: (id: string) => void
  onPlace: (photos: Photo[]) => void
  onRestore: (id: string) => void
}

export function AlignmentStep(props: AlignmentProps) {
  const sliderLimit = () => Math.max(900, Math.abs(props.settings.correction))
  const [preview, setPreview] = createSignal<Photo>()
  const [unmatchedOnly, setUnmatchedOnly] = createSignal(false)
  const [grid, setGrid] = createSignal(false)
  const [checked, setChecked] = createSignal<ReadonlySet<string>>(new Set())
  let anchor: string | undefined
  const unmatched = createMemo(() => {
    const groups = new Map<string, Match[]>()
    for (const match of props.matches) {
      if (match.status === "matched" || match.status === "existing") continue
      const reason = matchLabel(match)
      const group = groups.get(reason)
      if (group) group.push(match)
      else groups.set(reason, [match])
    }
    return groups
  })
  const shown = createMemo(() =>
    unmatchedOnly() ? [...unmatched().values()].flat() : props.matches
  )
  const selectedPhotos = createMemo(() =>
    shown().flatMap(({ photo }) => (checked().has(photo.id) ? [photo] : []))
  )

  function clearSelection() {
    anchor = undefined
    setChecked(new Set<string>())
  }

  function togglePhoto(id: string, selected: boolean, range: boolean) {
    const items = shown()
    const from = range ? items.findIndex(({ photo }) => photo.id === anchor) : -1
    const to = items.findIndex(({ photo }) => photo.id === id)
    if (to < 0) return
    const ids =
      from < 0
        ? [id]
        : items.slice(Math.min(from, to), Math.max(from, to) + 1).map(({ photo }) => photo.id)
    if (from < 0) anchor = id
    const next = new Set(checked())
    for (const id of ids) {
      if (selected) next.add(id)
      else next.delete(id)
    }
    setChecked(next)
  }

  function placementSelection(photo: Photo) {
    return checked().has(photo.id)
      ? [photo, ...selectedPhotos().filter(({ id }) => id !== photo.id)]
      : [photo]
  }

  function startDrag(event: DragEvent, photo: Photo) {
    if (!event.dataTransfer) return
    event.dataTransfer.setData(
      photoDragType,
      placementSelection(photo)
        .map(({ id }) => id)
        .join("\n")
    )
    event.dataTransfer.effectAllowed = "move"
  }

  function PhotoCheckbox(item: { photo: Photo }) {
    return (
      <input
        type="checkbox"
        aria-label={`Select ${item.photo.name}`}
        checked={checked().has(item.photo.id)}
        onClick={(event) => togglePhoto(item.photo.id, event.currentTarget.checked, event.shiftKey)}
      />
    )
  }

  function SetLocationButton(item: { photo: Photo }) {
    return (
      <button
        type="button"
        class="locate-photo set-location"
        aria-pressed={props.manualPhoto === item.photo.id ? "true" : "false"}
        aria-label={`Set location for ${item.photo.name}`}
        title="Set location on map"
        onClick={() => props.onPlace(placementSelection(item.photo))}
      >
        <span
          class="material-icon"
          style={{ "mask-image": `url("${addLocationIcon}")` }}
          aria-hidden="true"
        />
      </button>
    )
  }

  function openPreview(event: MouseEvent, photo: Photo) {
    if (event.shiftKey) togglePhoto(photo.id, true, true)
    else setPreview(photo)
  }

  function MatchGrid(list: { matches: Match[]; grouped?: boolean }) {
    return (
      <ul class="match-grid">
        <For each={list.matches}>
          {(match) => {
            const [missing, setMissing] = createSignal(false)
            return (
              <li
                class="photo-tile"
                draggable="true"
                title="Drag onto the map"
                onDragStart={(event) => startDrag(event, match.photo)}
              >
                <PhotoCheckbox photo={match.photo} />
                <SetLocationButton photo={match.photo} />
                <button
                  type="button"
                  class="preview-photo"
                  aria-haspopup="dialog"
                  aria-label={`Preview ${match.photo.name}, ${matchLabel(match)}`}
                  onClick={(event) => openPreview(event, match.photo)}
                >
                  <div class="tile-preview">
                    <Show when={!missing()} fallback={<span>Preview unavailable</span>}>
                      <img
                        src={`/api/preview/${match.photo.id}`}
                        alt=""
                        draggable="false"
                        loading="lazy"
                        decoding="async"
                        onError={() => setMissing(true)}
                      />
                    </Show>
                  </div>
                  <span class="tile-name" title={match.photo.name}>
                    {match.photo.name}
                  </span>
                  <Show when={!list.grouped}>
                    <small title={matchLabel(match)}>{matchLabel(match)}</small>
                  </Show>
                </button>
              </li>
            )
          }}
        </For>
      </ul>
    )
  }

  function MatchList(list: { matches: Match[]; grouped?: boolean }) {
    return (
      <ul class="file-list match-list">
        <For each={list.matches}>
          {(match) => (
            <li
              draggable="true"
              title="Drag onto the map"
              onDragStart={(event) => startDrag(event, match.photo)}
            >
              <PhotoCheckbox photo={match.photo} />
              <Show
                when={match.status === "removed"}
                fallback={
                  <button
                    type="button"
                    class="locate-photo"
                    disabled={!mapPosition(match)}
                    aria-current={props.selected === match.photo.id ? "location" : undefined}
                    aria-label={`Show on map ${match.photo.name}`}
                    title={mapPosition(match) ? "Show on map" : "No map location"}
                    onClick={() => props.onLocate(match.photo.id)}
                  >
                    <span
                      class="material-icon"
                      style={{ "mask-image": `url("${placeIcon}")` }}
                      aria-hidden="true"
                    />
                  </button>
                }
              >
                <button
                  type="button"
                  class="locate-photo"
                  aria-label={`Restore marker for ${match.photo.name}`}
                  title="Restore marker"
                  onClick={() => props.onRestore(match.photo.id)}
                >
                  <span
                    class="material-icon"
                    style={{ "mask-image": `url("${undoIcon}")` }}
                    aria-hidden="true"
                  />
                </button>
              </Show>
              <SetLocationButton photo={match.photo} />
              <button
                type="button"
                class="preview-photo"
                aria-haspopup="dialog"
                aria-label={`Preview ${match.photo.name}, ${matchLabel(match)}`}
                onClick={(event) => openPreview(event, match.photo)}
              >
                <span>{match.photo.name}</span>
                <Show when={!list.grouped}>
                  <small>{matchLabel(match)}</small>
                </Show>
              </button>
            </li>
          )}
        </For>
      </ul>
    )
  }

  return (
    <>
      <h2>Align camera time</h2>
      <p class="step-help">Adjust the clock until the photo dots line up with the track.</p>
      <div class="control-group">
        <label for="zone">Camera timezone</label>
        <input
          id="zone"
          list="timezones"
          placeholder="Asia/Bangkok or +07:00"
          value={props.settings.zone}
          onInput={(event) => props.onSettings({ zone: event.currentTarget.value })}
        />
        <datalist id="timezones">
          <For each={timezones}>{(zone) => <option value={zone} />}</For>
        </datalist>
        <label class="checkbox-row">
          <input
            type="checkbox"
            checked={props.settings.useEmbeddedOffset}
            onChange={(event) =>
              props.onSettings({ useEmbeddedOffset: event.currentTarget.checked })
            }
          />
          Use each photo’s embedded timezone when present
        </label>
      </div>
      <div class="control-group">
        <div class="offset-heading">
          <label for="offset-entry">Clock correction</label>
          <input
            id="offset-entry"
            aria-invalid={props.validCorrection ? "false" : "true"}
            value={props.offsetInput}
            onInput={(event) => props.onOffsetText(event.currentTarget.value)}
            onBlur={() => {
              if (props.validCorrection)
                props.onOffsetText(correctionText(props.settings.correction))
            }}
          />
        </div>
        <input
          type="range"
          aria-label="Clock correction slider"
          min={-sliderLimit()}
          max={sliderLimit()}
          value={props.settings.correction}
          step="1"
          onInput={(event) => props.onOffset(event.currentTarget.valueAsNumber)}
        />
        <div class="offset-hint">
          <span>{props.validCorrection ? "Positive moves photos later" : "Use ±HH:MM:SS"}</span>
          <button type="button" class="text-button" onClick={() => props.onOffset(0)}>
            Reset
          </button>
        </div>
      </div>
      <Timeline photos={props.photoRange} tracks={props.trackRange} />
      <div class="control-group settings">
        <label class="checkbox-row">
          <input
            type="checkbox"
            checked={props.settings.interpolateGaps}
            onChange={(event) => props.onSettings({ interpolateGaps: event.currentTarget.checked })}
          />{" "}
          Interpolate between segments in the same GPX file
        </label>
        <label class="checkbox-row">
          <input
            type="checkbox"
            checked={props.settings.overwrite}
            onChange={(event) => props.onSettings({ overwrite: event.currentTarget.checked })}
          />{" "}
          Replace existing GPS
        </label>
        <label class="checkbox-row">
          <input
            type="checkbox"
            checked={props.settings.elevation}
            onChange={(event) => props.onSettings({ elevation: event.currentTarget.checked })}
          />{" "}
          Include elevation
        </label>
        <Show when={props.settings.elevation}>
          <label class="checkbox-row nested">
            <input
              type="checkbox"
              checked={props.settings.useSrtm}
              onChange={(event) => props.onSettings({ useSrtm: event.currentTarget.checked })}
            />{" "}
            Use SRTM elevation
          </label>
          <Show when={props.settings.useSrtm}>
            <label class="checkbox-row ml-12">
              <input
                type="checkbox"
                checked={props.settings.preferSrtm}
                onChange={(event) => props.onSettings({ preferSrtm: event.currentTarget.checked })}
              />{" "}
              Prefer SRTM over GPX elevation
            </label>
          </Show>
        </Show>
      </div>
      <div class="match-summary" aria-live="polite">
        <b>{props.matched} matched</b>
        <span>
          {props.kept} kept · {props.matches.length - props.matched - props.kept} unmatched
        </span>
      </div>
      <div class="match-tools">
        <label class="checkbox-row">
          <input
            type="checkbox"
            checked={unmatchedOnly()}
            onChange={(event) => {
              setUnmatchedOnly(event.currentTarget.checked)
              clearSelection()
            }}
          />{" "}
          Show only unmatched
        </label>
        <div class="view-switch" role="group" aria-label="Alignment view">
          <button
            type="button"
            class="small-button"
            aria-pressed={grid() ? "false" : "true"}
            onClick={() => setGrid(false)}
          >
            List
          </button>
          <button
            type="button"
            class="small-button"
            aria-pressed={grid() ? "true" : "false"}
            onClick={() => setGrid(true)}
          >
            Grid
          </button>
        </div>
      </div>
      <div>
        <Show when={selectedPhotos().length > 0}>
          <div class="match-selection">
            <span aria-live="polite">{selectedPhotos().length} selected</span>
            <button type="button" class="text-button" onClick={clearSelection}>
              Clear
            </button>
          </div>
        </Show>
        <Show
          when={unmatchedOnly()}
          fallback={
            <Show when={grid()} fallback={<MatchList matches={props.matches} />}>
              <MatchGrid matches={props.matches} />
            </Show>
          }
        >
          <Show when={unmatched().size} fallback={<p class="muted mt-3">No unmatched photos.</p>}>
            <div class="unmatched-groups">
              <For each={[...unmatched().keys()]}>
                {(reason) => (
                  <Show
                    when={grid()}
                    fallback={
                      <details open>
                        <summary>
                          {reason} <span>{unmatched().get(reason)?.length}</span>
                        </summary>
                        <MatchList matches={unmatched().get(reason) ?? []} grouped />
                      </details>
                    }
                  >
                    <section>
                      <h3>
                        {reason} <span>{unmatched().get(reason)?.length}</span>
                      </h3>
                      <MatchGrid matches={unmatched().get(reason) ?? []} grouped />
                    </section>
                  </Show>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </div>
      <Show when={preview()} keyed>
        {(photo) => <PhotoPreview photo={photo} onClose={() => setPreview(undefined)} />}
      </Show>
    </>
  )
}

export function WriteStep(props: {
  job: WriteJob | null
  matched: number
  total: number
  useSrtm: boolean
  preferSrtm: boolean
  removeBackups: boolean
  onRemoveBackups: (remove: boolean) => void
  catalogName?: string
  destination: "files" | "lightroom"
  onDestination: (destination: "files" | "lightroom") => void
  batch?: ReturnType<typeof batchProgress>
  onDiscard: () => void
}) {
  const finished = () => props.job?.done === true
  const [copy, setCopy] = createSignal<{ id: string; error: boolean }>()
  const copyResult = () => (copy()?.id === props.batch?.id ? copy() : undefined)

  async function copyBatchCode() {
    const id = props.batch?.id
    if (!id) return
    try {
      await navigator.clipboard.writeText(id)
      setCopy({ id, error: false })
    } catch {
      setCopy({ id, error: true })
    }
  }
  const groups = createMemo(() => {
    if (!finished()) return []
    const results = props.job?.results ?? []
    return (["failed", "written", "skipped"] as const)
      .map((status) => ({ status, items: results.filter((result) => result.status === status) }))
      .filter((group) => group.items.length > 0)
  })

  return (
    <>
      <h2 aria-live="polite">{finished() ? "Write results" : "Write GPS metadata"}</h2>
      <Show when={!props.job && !props.batch}>
        <Show
          when={props.catalogName}
          fallback={
            <div class="control-group">
              <label for="destination">Destination</label>
              <select
                id="destination"
                value={props.destination}
                onChange={(event) =>
                  props.onDestination(
                    event.currentTarget.value === "lightroom" ? "lightroom" : "files"
                  )
                }
              >
                <option value="files">Photo files</option>
                <option value="lightroom">Lightroom Classic catalog</option>
              </select>
            </div>
          }
        >
          <p class="step-help">Lightroom catalog · {props.catalogName}</p>
        </Show>
        <p class="step-help">
          {props.destination === "lightroom"
            ? "Review and confirm the batch in Lightroom. Lightroom checks existing GPS before applying."
            : "DNG, HEIC, and JPEG use embedded metadata. Other RAW formats use XMP sidecars."}
        </p>
        <div class="match-summary">
          <b>{props.matched} ready to write</b>
          <span>{props.total - props.matched} will be skipped</span>
        </div>
        <Show when={props.useSrtm}>
          <p class="muted">
            {props.preferSrtm
              ? "Writes use SRTM elevation where available and fall back to GPX elevation."
              : "Writes use SRTM elevation when GPX elevation is missing."}
          </p>
        </Show>
        <Show when={props.destination === "files"}>
          <label class="checkbox-row mt-4">
            <input
              type="checkbox"
              checked={props.removeBackups}
              onChange={(event) => props.onRemoveBackups(event.currentTarget.checked)}
            />{" "}
            Remove new _original backups after successful writes
          </label>
        </Show>
      </Show>
      <Show when={props.batch?.phase === "ready"}>
        <div class="match-summary">
          <b>{props.batch?.ready} ready for Lightroom</b>
        </div>
        <p class="step-help mt-4">Open Lightroom to review and confirm the update.</p>
        <div class="control-group">
          <label for="lightroom-code">Batch code</label>
          <div class="batch-code">
            <input
              id="lightroom-code"
              readonly
              value={props.batch?.id}
              onFocus={(event) => event.currentTarget.select()}
            />
            <button
              type="button"
              class="small-button"
              aria-label="Copy batch code"
              onClick={() => void copyBatchCode()}
            >
              Copy
            </button>
          </div>
          <div role="status">
            <Show when={copyResult()}>
              {(result) => (
                <p class="muted">
                  {result().error
                    ? "Copy failed. Select and copy the code from the field."
                    : "Copied to clipboard."}
                </p>
              )}
            </Show>
          </div>
        </div>
        <p class="step-help">
          You can also paste this code into Library → Plug-in Extras → Apply Image Tagger batch.
        </p>
        <button type="button" class="small-button" onClick={() => props.onDiscard()}>
          Discard batch
        </button>
      </Show>
      <Show when={props.batch?.phase === "applying"}>
        <p class="step-help" role="status">
          Lightroom is applying the GPS updates.
        </p>
      </Show>
      <Show when={finished()}>
        <div class="result-groups">
          <For each={groups()}>
            {(group) => (
              <details class={`result-group ${group.status}`}>
                <summary>
                  {group.status} <span>{group.items.length}</span>
                </summary>
                <ul class="results-list">
                  <For each={group.items}>
                    {(result) => (
                      <li>
                        <strong>{result.name}</strong>
                        <p>{result.message}</p>
                        <Show when={result.backup}>
                          {(path) => <p title={path()}>Backup · {pathName(path())}</p>}
                        </Show>
                      </li>
                    )}
                  </For>
                </ul>
              </details>
            )}
          </For>
        </div>
      </Show>
    </>
  )
}
