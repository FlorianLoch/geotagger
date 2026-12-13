import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { unzipSync } from "fflate";
import type { Position } from "../shared/alignment";

const source = "https://step.esa.int/auxdata/dem/SRTMGL1";
const samples = 3601;
const tileBytes = samples * samples * 2;

export function cacheDirectory(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === "darwin") return join(home, "Library", "Caches", "Geotagger", "srtm");
  if (platform === "win32") {
    return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "Geotagger", "Cache", "srtm");
  }
  const base = env.XDG_CACHE_HOME && isAbsolute(env.XDG_CACHE_HOME) ? env.XDG_CACHE_HOME : join(home, ".cache");
  return join(base, "geotagger", "srtm");
}

function unzipTile(archive: Uint8Array, key: string) {
  const name = key + ".hgt";
  const tile = unzipSync(archive, {
    filter: (file) => file.name === name && file.originalSize === tileBytes,
  })[name];
  if (!tile || tile.byteLength !== tileBytes) throw new Error("Invalid SRTM tile");
  return new DataView(tile.buffer, tile.byteOffset, tile.byteLength);
}

async function loadTile(directory: string, key: string) {
  const filename = key + ".SRTMGL1.hgt.zip";
  const path = join(directory, filename);
  const cached = await readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (cached) {
    try {
      return unzipTile(cached, key);
    } catch {
      // Replace invalid cache entries only after the new tile has been verified.
    }
  }

  const response = await fetch(`${source}/${filename}`, { signal: AbortSignal.timeout(25_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`SRTM tile request returned HTTP ${response.status}`);
  const archive = new Uint8Array(await response.arrayBuffer());
  const tile = unzipTile(archive, key);
  await mkdir(directory, { recursive: true });
  const temp = path + "." + crypto.randomUUID();
  try {
    await writeFile(temp, archive, { flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
  return tile;
}

export class SrtmLookup {
  private latest?: { key: string; tile: Promise<DataView | null> };

  constructor(private readonly directory = join(cacheDirectory(), "srtmgl1-v3")) {}

  async elevation({ latitude, longitude }: Position): Promise<number | undefined> {
    if (latitude < -56 || latitude >= 60 || longitude < -180 || longitude > 180) return undefined;
    const south = Math.floor(latitude);
    const west = longitude === 180 ? -180 : Math.floor(longitude);
    const key = (south < 0 ? "S" : "N") + String(Math.abs(south)).padStart(2, "0") +
      (west < 0 ? "W" : "E") + String(Math.abs(west)).padStart(3, "0");
    if (this.latest?.key !== key) {
      this.latest = { key, tile: loadTile(this.directory, key) };
    }
    const tile = await this.latest.tile;
    if (!tile) return undefined;
    const row = Math.min(samples - 1, Math.round((south + 1 - latitude) * (samples - 1)));
    const column = longitude === 180 ? 0 : Math.round((longitude - west) * (samples - 1));
    const elevation = tile.getInt16((row * samples + column) * 2);
    return elevation === -32768 ? undefined : elevation;
  }
}
