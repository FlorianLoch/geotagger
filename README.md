# Geotagger

Geotagger matches the capture times of DNG and Sony ARW photographs against local GPX recordings.
The app runs on the computer that holds the files.

## Run locally

```sh
bun install
bun run dev
```

The development server opens [Geotagger](http://127.0.0.1:5173) in your browser.
For a production build, run `bun run build` and `bun run start`.
Pass `--no-open` to either startup command to open the URL yourself.
The app and the Vite development server listen on `127.0.0.1` only.

## Tag photos

1. Browse for photos and, optionally, GPX files in the app.
   Use the location shortcuts or enter an absolute folder path.
2. Check the camera timezone and adjust the signed clock correction until the dots align with the GPX track.
   A positive correction moves a photo later along the track.
   Enable gap interpolation to estimate positions between consecutive segments of a single GPX file.
   Use **Set location on map** beside a photo to place it manually.
   You can also drag a photo from the Alignment list onto the map.
   To skip a photo, remove its marker from the map popover and use **Restore marker** in the list to bring it back.
3. Review the proposed changes and write GPS.
   Each file gets a write, skip, or failure result.

Geotagger keeps existing GPS by default.
DNG coordinates are written to embedded EXIF and XMP.
Sony ARW coordinates go into a same-name XMP sidecar, with other sidecar metadata preserved.
Geotagger verifies the staged metadata and retains an adjacent `_original` backup when replacing a DNG or existing sidecar.
The write review can remove backups created by that batch after each successful write.
Lightroom Classic can read the disk metadata on import or through **Metadata → Read Metadata From File** for photos already in its catalog.

## Elevation

Enable **Include elevation** to write altitude from the track where available.
Enable **Use SRTM elevation** to fill missing elevation from cached or downloaded [SRTMGL1 tiles from ESA](https://step.esa.int/auxdata/dem/SRTMGL1/).
Enable **Prefer SRTM over GPX elevation** to use SRTM first when writing photo metadata and fall back to GPX if SRTM is unavailable.
SRTM values are terrain estimates.

| Platform | Tile cache |
|---|---|
| macOS | `~/Library/Caches/Geotagger/srtm/srtmgl1-v3/` |
| Linux | `$XDG_CACHE_HOME/geotagger/srtm/srtmgl1-v3/`, defaulting to `~/.cache/geotagger/srtm/srtmgl1-v3/` |
| Windows | `%LOCALAPPDATA%\Geotagger\Cache\srtm\srtmgl1-v3\` |

OpenFreeMap supplies the basemap.
Photos, GPX parsing, and metadata writes stay on the local computer.

## Checks

```sh
bun test
bun run check
bun run build
```
