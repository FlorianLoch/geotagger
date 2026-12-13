import { createEffect, createSignal, onSettled, Show, untrack } from "solid-js"
import {
  AttributionControl,
  LngLatBounds,
  Map,
  NavigationControl,
  Popup,
  ScaleControl,
  setWorkerUrl,
  type GeoJSONSource,
  type LngLat,
  type StyleSpecification,
} from "maplibre-gl"
import type { FeatureCollection, LineString, Point } from "geojson"
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"
import "maplibre-gl/dist/maplibre-gl.css"
import { mapPosition, type Match, type Photo, type Position, type Track } from "../shared/alignment"
import deleteIcon from "./icons/delete_outline.svg?inline"
import { formatCameraTime, formatTime } from "./time"

setWorkerUrl(workerUrl)
const basemap = "https://tiles.openfreemap.org/styles"
export const photoDragType = "application/x-geotagger-photo"

function blankStyle(container: HTMLElement): StyleSpecification {
  const ground = getComputedStyle(container).getPropertyValue("--color-map-ground").trim()
  return {
    version: 8,
    sources: {},
    layers: [{ id: "background", type: "background", paint: { "background-color": ground } }],
  }
}

interface MapProps {
  tracks: Track[]
  matches: Match[]
  selected: string | null
  focus?: { id: string }
  onSelect: (id: string | null) => void
  dark: boolean
  placementPhotos: Photo[]
  hasManualLocation: boolean
  onSetLocation: (ids: string[], position: Position | undefined) => void
  onCancelPlacement: () => void
  canEdit: boolean
  onRemoveMarker: (id: string) => void
}

function trackLines(tracks: Track[]): FeatureCollection<LineString> {
  const features: FeatureCollection<LineString>["features"] = []
  const addLine = (coordinates: number[][]) => {
    if (coordinates.length > 1)
      features.push({
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates },
      })
  }
  for (const track of tracks)
    for (const segment of track.segments) {
      let coordinates: number[][] = []
      for (const point of segment) {
        if (point) coordinates.push([point.longitude, point.latitude])
        else {
          addLine(coordinates)
          coordinates = []
        }
      }
      addLine(coordinates)
    }
  return { type: "FeatureCollection", features }
}

function photoDots(matches: Match[]): FeatureCollection<Point> {
  return {
    type: "FeatureCollection",
    features: matches.flatMap((match) => {
      const position = mapPosition(match)
      return position
        ? [
            {
              type: "Feature",
              properties: {
                id: match.photo.id,
                status: match.status === "matched" ? "proposed" : "existing",
              },
              geometry: { type: "Point", coordinates: [position.longitude, position.latitude] },
            },
          ]
        : []
    }),
  }
}

function addLayers(map: Map) {
  if (map.getSource("gpx")) return
  const styles = getComputedStyle(map.getContainer())
  const color = (token: string) => styles.getPropertyValue(`--color-${token}`).trim()
  map.addSource("gpx", { type: "geojson", data: trackLines([]) })
  map.addSource("photos", { type: "geojson", data: photoDots([]) })
  map.addLayer({
    id: "gpx-halo",
    type: "line",
    source: "gpx",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": color("surface"), "line-width": 7, "line-opacity": 0.88 },
  })
  map.addLayer({
    id: "gpx-track",
    type: "line",
    source: "gpx",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": color("track"), "line-width": 4 },
  })
  map.addLayer({
    id: "photo-dots",
    type: "circle",
    source: "photos",
    paint: {
      "circle-color": [
        "match",
        ["get", "status"],
        "existing",
        color("existing"),
        color("proposed"),
      ],
      "circle-radius": 7,
      "circle-stroke-width": 2,
      "circle-stroke-color": color("surface"),
    },
  })
}

function photoCard(match: Match, removeMarker: () => void) {
  const panel = document.createElement("section")
  panel.className = "photo-popup"
  const image = document.createElement("img")
  image.src = `/api/preview/${match.photo.id}`
  image.alt = `Preview of ${match.photo.name}`
  image.addEventListener(
    "error",
    () => {
      const missing = document.createElement("p")
      missing.className = "no-preview"
      missing.textContent = "Embedded preview unavailable"
      image.replaceWith(missing)
    },
    { once: true }
  )
  const heading = document.createElement("div")
  heading.className = "photo-popup-heading"
  const title = document.createElement("strong")
  const remove = document.createElement("button")
  remove.type = "button"
  remove.className = "remove-marker"
  const icon = document.createElement("span")
  icon.className = "material-icon"
  icon.style.maskImage = `url("${deleteIcon}")`
  icon.setAttribute("aria-hidden", "true")
  remove.append(icon)
  remove.addEventListener("click", removeMarker)
  heading.append(title, remove)
  const details = document.createElement("table")
  details.setAttribute("aria-label", "Photo times and elevation")
  const rows = details.createTBody()
  panel.append(image, heading, details)

  function update(current: Match, canEdit: boolean) {
    remove.hidden = !canEdit
    const action =
      current.status === "matched" && current.source === "manual"
        ? "Clear manual location"
        : "Remove marker"
    remove.title = action
    remove.setAttribute("aria-label", `${action} for ${current.photo.name}`)
    title.textContent = current.photo.name
    const values = [
      ["Camera", formatCameraTime(current.photo.captured)],
      ["Corrected UTC", formatTime(current.time)],
    ]
    const elevation = mapPosition(current)?.elevation
    if (elevation !== undefined) {
      const label =
        current.status !== "matched"
          ? "Saved elevation"
          : current.source === "gap"
            ? "GPX elevation (estimated)"
            : "GPX elevation"
      values.push([label, `${Math.round(elevation)} m`])
    }
    rows.replaceChildren()
    for (const [label, value] of values) {
      const row = rows.insertRow()
      const term = document.createElement("th")
      term.scope = "row"
      term.textContent = label
      row.append(term)
      row.insertCell().textContent = value
    }
  }

  return { panel, update }
}

export function PhotoMap(props: MapProps) {
  let container!: HTMLDivElement
  let legend!: HTMLDivElement
  let openPhoto: { id: string; popup: Popup; content: ReturnType<typeof photoCard> } | undefined
  let lastTracks: Track[] | undefined
  const [map, setMap] = createSignal<Map>()
  const [styleRevision, setStyleRevision] = createSignal(0)
  const [problem, setProblem] = createSignal("")
  const [dropPoint, setDropPoint] = createSignal<[number, number]>()
  const placementIds = () => props.placementPhotos.map(({ id }) => id)
  const placing = () => props.placementPhotos.length > 0

  function clearSelection() {
    props.onSelect(null)
  }

  function removePopup() {
    openPhoto?.popup.off("close", clearSelection).remove()
    openPhoto = undefined
  }

  function placeAt(ids: string[], point: LngLat) {
    const { lat, lng } = point.wrap()
    props.onSetLocation(ids, { latitude: lat, longitude: lng })
  }

  function dragPoint(event: DragEvent): [number, number] {
    const { left, top } = container.getBoundingClientRect()
    return [event.clientX - left, event.clientY - top]
  }

  function clearDropMarker() {
    setDropPoint(undefined)
  }

  function acceptDrag(event: DragEvent) {
    if (
      !props.canEdit ||
      event.target !== map()?.getCanvas() ||
      !event.dataTransfer?.types.includes(photoDragType)
    ) {
      clearDropMarker()
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = "move"
    setDropPoint(dragPoint(event))
  }

  function dropPhotos(event: DragEvent) {
    clearDropMarker()
    const instance = map()
    if (!props.canEdit || !instance || event.target !== instance.getCanvas()) return
    const data = event.dataTransfer?.getData(photoDragType)
    if (!data) return
    event.preventDefault()
    const known = new Set(props.matches.map(({ photo }) => photo.id))
    const ids = [...new Set(data.split("\n"))].filter((id) => known.has(id))
    if (ids.length) placeAt(ids, instance.unproject(dragPoint(event)))
  }

  onSettled(() => {
    let instance: Map
    try {
      instance = new Map({
        container,
        style: blankStyle(container),
        center: [12, 35],
        zoom: 1.55,
        attributionControl: false,
        maxPitch: 0,
        renderWorldCopies: false,
      })
    } catch {
      setProblem("The map requires WebGL support.")
      return
    }
    instance.addControl(new NavigationControl({ showCompass: false }), "top-right")
    instance.addControl(new ScaleControl({ unit: "metric" }), "bottom-left")
    instance.addControl(new AttributionControl({ compact: true }), "bottom-right")
    instance.addControl({ onAdd: () => legend, onRemove: () => legend.remove() }, "bottom-right")
    instance.on("style.load", () => {
      addLayers(instance)
      setStyleRevision((value) => value + 1)
    })
    instance.on("click", (event) =>
      untrack(() => {
        if (placing()) {
          placeAt(placementIds(), event.lngLat)
          return
        }
        if (!instance.getLayer("photo-dots")) return
        const id: unknown = instance.queryRenderedFeatures(event.point, {
          layers: ["photo-dots"],
        })[0]?.properties?.id
        if (typeof id === "string") props.onSelect(id)
      })
    )
    instance.on("mouseenter", "photo-dots", () => {
      if (!untrack(placing)) instance.getCanvas().style.cursor = "pointer"
    })
    instance.on("mouseleave", "photo-dots", () => {
      if (!untrack(placing)) instance.getCanvas().style.cursor = ""
    })
    function cancelWithEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && placing() && !document.querySelector("dialog[open]"))
        props.onCancelPlacement()
    }
    window.addEventListener("keydown", cancelWithEscape)
    window.addEventListener("dragend", clearDropMarker)
    setMap(instance)

    return () => {
      window.removeEventListener("keydown", cancelWithEscape)
      window.removeEventListener("dragend", clearDropMarker)
      removePopup()
      instance.remove()
    }
  })

  createEffect(
    () => [map(), props.dark] as const,
    ([instance, dark]) => {
      if (!instance) return
      const controller = new AbortController()
      void fetch(`${basemap}/${dark ? "dark" : "liberty"}`, { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error("Basemap unavailable")
          const style = await response.json()
          if (controller.signal.aborted) return
          instance.setStyle(style, { diff: false })
          setProblem("")
        })
        .catch(() => {
          if (controller.signal.aborted) return
          instance.setStyle(blankStyle(container), { diff: false })
          setProblem("OpenFreeMap unavailable. Tracks and photo positions are still shown.")
        })
      return () => controller.abort()
    }
  )

  createEffect(
    () => ({ instance: map(), revision: styleRevision(), tracks: props.tracks }),
    ({ instance, tracks }) => {
      if (!instance) return
      instance.getSource<GeoJSONSource>("gpx")?.setData(trackLines(tracks))
      if (tracks !== lastTracks && tracks.length) {
        const bounds = new LngLatBounds()
        for (const track of tracks)
          for (const segment of track.segments)
            for (const point of segment) {
              if (point) bounds.extend([point.longitude, point.latitude])
            }
        if (!bounds.isEmpty())
          instance.fitBounds(bounds, { padding: 60, maxZoom: 16, duration: 500 })
      }
      lastTracks = tracks
    }
  )

  createEffect(
    () => ({ instance: map(), revision: styleRevision(), matches: props.matches }),
    ({ instance, matches }) => {
      instance?.getSource<GeoJSONSource>("photos")?.setData(photoDots(matches))
    }
  )

  createEffect(
    () => ({
      instance: map(),
      matches: props.matches,
      selected: props.selected,
      canEdit: props.canEdit,
    }),
    ({ instance, matches, selected, canEdit }) => {
      if (!instance) return
      const match = selected ? matches.find((item) => item.photo.id === selected) : undefined
      const position = match && mapPosition(match)
      if (!match || !position) {
        removePopup()
        return
      }

      const coordinates: [number, number] = [position.longitude, position.latitude]
      if (openPhoto?.id !== match.photo.id) {
        removePopup()
        const content = photoCard(match, () => {
          if (props.canEdit) props.onRemoveMarker(match.photo.id)
        })
        const popup = new Popup({ closeOnClick: false, offset: 13, maxWidth: "286px" })
          .setDOMContent(content.panel)
          .setLngLat(coordinates)
          .addTo(instance)
        popup.on("close", clearSelection)
        openPhoto = { id: match.photo.id, popup, content }
      } else {
        openPhoto.popup.setLngLat(coordinates)
      }
      openPhoto.content.update(match, canEdit)
    }
  )

  createEffect(
    () => [map(), placing()] as const,
    ([instance, placing]) => {
      if (instance) instance.getCanvas().style.cursor = placing ? "crosshair" : ""
    }
  )

  createEffect(
    () => [map(), props.focus] as const,
    ([instance, focus]) => {
      if (!instance || !focus) return
      instance.getContainer().scrollIntoView({
        block: "nearest",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      })
      const match = props.matches.find((item) => item.photo.id === focus.id)
      const position = match && mapPosition(match)
      if (position) {
        instance.easeTo({
          center: [position.longitude, position.latitude],
          zoom: Math.max(instance.getZoom(), 14),
          duration: 450,
        })
      }
    }
  )

  return (
    <section class="map-frame" aria-label="GPX and photo map">
      <div
        class="map-canvas"
        ref={container}
        onDragOver={acceptDrag}
        onDrop={dropPhotos}
        onDragLeave={(event) => {
          if (event.relatedTarget !== map()?.getCanvas()) clearDropMarker()
        }}
      />
      <Show when={dropPoint()}>
        {(point) => (
          <div
            class="map-drop-marker"
            style={{ left: `${point()[0]}px`, top: `${point()[1]}px` }}
            aria-hidden="true"
          />
        )}
      </Show>
      <Show when={problem()}>
        <p class="map-warning" role="status">
          {problem()}
        </p>
      </Show>
      <Show when={placing()}>
        <div class="map-placement" aria-label="Manual map location">
          <p role="status">
            Choose a location on the map for{" "}
            <strong>
              {props.placementPhotos.length === 1
                ? props.placementPhotos[0].name
                : props.placementPhotos.length + " photos"}
            </strong>
            .
          </p>
          <div class="map-placement-actions">
            <button
              type="button"
              class="small-button"
              disabled={!map()}
              onClick={() => {
                const center = map()?.getCenter()
                if (center) placeAt(placementIds(), center)
              }}
            >
              Use map center
            </button>
            <Show when={props.hasManualLocation}>
              <button
                type="button"
                class="text-button"
                onClick={() => props.onSetLocation(placementIds(), undefined)}
              >
                Clear manual location
              </button>
            </Show>
            <button type="button" class="text-button" onClick={() => props.onCancelPlacement()}>
              Cancel
            </button>
          </div>
        </div>
      </Show>
      <div class="maplibregl-ctrl map-key" ref={legend} hidden={!map()} aria-label="Map legend">
        <span>
          <i class="legend-track" />
          GPX track
        </span>
        <span>
          <i class="legend-match" />
          Proposed
        </span>
        <span>
          <i class="legend-existing" />
          Existing GPS
        </span>
      </div>
    </section>
  )
}
