# GPS Recorder - Image Tagger

GPS Recorder - Image Tagger matches photo capture times against local GPX recordings.
It supports DNG, Sony ARW, Nikon NEF, Canon CR2, CR3 and CRW, HEIC, and JPEG (`.jpg` and `.jpeg`).
The app runs on the computer that holds the files.

![Camera clock correction and proposed photo locations along the walk around the Temple of Poseidon at Cape Sounion](docs/screenshots/alignment.webp)

## Screenshots

The map zooms in on Cape Sounion, where all four photos match the full day’s GPX recording.
Image Tagger uses the camera’s UTC+03:00 offset to match local capture times to the track’s UTC timestamps.
Click a screenshot to enlarge it.

| Select the GPX track                                                                                     | Check the photo matches                                                                                                 |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| [![Camera time span and full GPX recording](docs/screenshots/tracks.webp)](docs/screenshots/tracks.webp) | [![Four matched photos of the temple and coastline](docs/screenshots/grid.webp)](docs/screenshots/grid.webp)            |
| **Review the proposed writes**                                                                           | **Inspect the results**                                                                                                 |
| [![All four photos ready to write](docs/screenshots/review.webp)](docs/screenshots/review.webp)          | [![EXIF and XMP coordinates verified for all four JPEGs](docs/screenshots/results.webp)](docs/screenshots/results.webp) |

## Run locally

```sh
bun install
bun run dev
```

The development server opens [Image Tagger](http://127.0.0.1:5173) in your browser.
For a production build, run `bun run build` and `bun run start`.
Pass `--no-open` to either startup command to open the URL yourself.
The app and the Vite development server listen on `127.0.0.1` only.

## Tag photos

1. Browse for photos and, optionally, GPX files in the app.
   Use the location shortcuts or enter an absolute folder path.
2. Check the camera timezone and adjust the signed clock correction until the dots align with the GPX track.
   A positive correction moves a photo later along the track.
   Enable gap interpolation to estimate positions between consecutive segments of a single GPX file.
   Drag a photo from either alignment view onto the map and use the crosshair to aim the drop.
   Use the checkboxes or Shift-click to select a range, then drag any checked photo to give the whole selection the same location.
   You can also use the **Set location on map** icon to place a photo or the checked group.
   Use the trash icon in a photo’s map popover to clear a manual placement or skip a GPS or GPX marker.
   Use **Restore marker** in the list to bring back a skipped marker.
3. Review the proposed changes and write GPS.
   Each file gets a write, skip, or failure result.

Image Tagger keeps existing GPS by default.
DNG, HEIC, and JPEG coordinates are written to embedded EXIF and XMP.
Sony, Nikon, and Canon RAW coordinates go into a same-name XMP sidecar, with other sidecar metadata preserved.
Image Tagger verifies the staged metadata and retains an adjacent `_original` backup when replacing an image or existing sidecar.
The write review can remove backups created by that batch after each successful write.
Lightroom Classic can read the disk metadata on import or through **Metadata → Read Metadata From File** for photos already in its catalog.

## Lightroom Classic plug-in

1. In Lightroom Classic, open **File → Plug-in Manager → Add** and select the [Image Tagger plug-in](lightroom/Geotagger.lrplugin).
2. Run `bun run build` and `bun run start --no-open` from the project folder.
   The plug-in uses port `4179` by default.
   If you use `bun run dev --no-open`, set port `5173` under **Library → Plug-in Extras → Image Tagger connection…**.
3. In Lightroom Classic, select the photos and choose **Library → Plug-in Extras → Geotag selected photos**.
   Image Tagger opens in your browser with the selection loaded and reports any originals it cannot access.
4. Align the photos, choose **Review writes → Prepare Lightroom batch**, and click **Open in Lightroom**.
   Confirm the updates in Lightroom Classic and follow the progress bar as the plug-in writes and verifies the locations.
   If the browser link does not reach the plug-in, copy the batch code and paste it into **Library → Plug-in Extras → Apply Image Tagger batch**.

The handoff stays on `127.0.0.1` while Image Tagger is running.
For a selection from Lightroom, the plug-in verifies the source catalog and finds each photo by its Lightroom ID.
If you started in Image Tagger, choose **Lightroom Classic catalog** in the write review to find the photos by their full paths in the open catalog.
Lightroom Classic applies the GPS and reports the result back to Image Tagger.
Lightroom Classic’s own metadata settings determine whether the catalog updates also reach files or sidecars.

The plug-in bundles [dkjson 2.11](https://dkolf.de/dkjson-lua/) under its MIT license.

## Elevation

Enable **Include elevation** to write altitude from the track where available.
Enable **Use SRTM elevation** to fill missing elevation from cached or downloaded [SRTMGL1 tiles from ESA](https://step.esa.int/auxdata/dem/SRTMGL1/).
Enable **Prefer SRTM over GPX elevation** to use SRTM first when writing photo metadata and fall back to GPX if SRTM is unavailable.
SRTM values are terrain estimates.

| Platform | Tile cache                                                                                        |
| -------- | ------------------------------------------------------------------------------------------------- |
| macOS    | `~/Library/Caches/Geotagger/srtm/srtmgl1-v3/`                                                     |
| Linux    | `$XDG_CACHE_HOME/geotagger/srtm/srtmgl1-v3/`, defaulting to `~/.cache/geotagger/srtm/srtmgl1-v3/` |
| Windows  | `%LOCALAPPDATA%\Geotagger\Cache\srtm\srtmgl1-v3\`                                                 |

OpenFreeMap supplies the basemap.
Photos, GPX parsing, and metadata writes stay on the local computer.

## Checks

```sh
bun run verify
```

Run `bun run format` to apply Prettier and `bun run lint:fix` to apply ESLint's automatic fixes.

## Browser tests

```sh
bun run test:e2e:install
bun run test:e2e
```

Playwright builds and serves Image Tagger on loopback with browser auto-open disabled.
Functional tests use the production API and temporary copies of synthetic DNG, ARW, HEIC, and JPEG files.
The Lightroom handoff test supplies the catalog response over the local API.

## Visual regression tests

```sh
bun run test:visual
bun run test:visual:update
bun run test:visual --project=webkit-phone --grep alignment
```

The visual suite follows the flf website setup with Chromium, Firefox, and WebKit in the pinned Playwright Linux ARM64 image.
It covers a 390 × 844 phone and a 1280 × 800 desktop.
Docker is the default container runtime.
Set `VISUAL_CONTAINER_RUNTIME=podman` to use Podman, or `VISUAL_NPM_REGISTRY` to change the browser server's package registry.

The suite uses fixed photo, GPX, and result data and a local test map style.
Normal runs compare the WebP baselines in `tests/visual/snapshots/`.
Use `test:visual:update` to regenerate them after intentional UI changes.
The HTML report and screenshot diffs are written to `test-results/visual/`.
