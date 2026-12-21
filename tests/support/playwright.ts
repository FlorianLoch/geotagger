const host = "127.0.0.1"

export function appServer(port: number) {
  const externalURL = process.env.PLAYWRIGHT_BASE_URL
  const baseURL = externalURL ?? "http://" + host + ":" + port
  const server = {
    name: "GPS Recorder - Image Tagger",
    command: "bun run build && bun run start --no-open",
    env: { GEOTAGGER_PORT: String(port) },
    url: baseURL,
    timeout: 60_000,
    gracefulShutdown: { signal: "SIGTERM" as const, timeout: 5000 },
  }
  return { baseURL, webServer: externalURL ? [] : [server] }
}

export const screenshotSettings = {
  animations: "disabled" as const,
  scale: "css" as const,
  maxDiffPixels: 0,
}

export const browserOptions = {
  chromium: {
    launchOptions: {
      args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
  },
  firefox: { launchOptions: { firefoxUserPrefs: { "webgl.force-enabled": true } } },
  webkit: {},
}
