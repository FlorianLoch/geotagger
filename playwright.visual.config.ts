import { defineConfig } from "@playwright/test"
import playwrightPackage from "@playwright/test/package.json" with { type: "json" }
import { appServer, screenshotSettings } from "./tests/support/playwright"

const browsers = ["chromium", "firefox", "webkit"] as const
const sizes = [
  { name: "phone", width: 390, height: 844, hasTouch: true },
  { name: "laptop", width: 1280, height: 800, hasTouch: false },
]
const { baseURL, webServer } = appServer(4320)
const browserAddress = "127.0.0.1:4333"
const container = process.env.VISUAL_CONTAINER_RUNTIME === "podman" ? "podman" : "docker"
const playwrightVersion = playwrightPackage.version

export default defineConfig({
  testDir: "./tests/visual",
  outputDir: "./test-results/visual/results",
  snapshotPathTemplate: "{testDir}/snapshots/{projectName}/{arg}{ext}",
  reporter: [["list"], ["html", { open: "never", outputFolder: "test-results/visual/report" }]],
  forbidOnly: true,
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  use: {
    baseURL,
    connectOptions: {
      wsEndpoint: "ws://" + browserAddress + "/",
      exposeNetwork: new URL(baseURL).host,
    },
    locale: "de-DE",
    timezoneId: "Europe/Berlin",
    colorScheme: "dark",
    reducedMotion: "reduce",
    trace: "retain-on-failure",
  },
  expect: {
    timeout: 15_000,
    toHaveScreenshot: screenshotSettings,
  },
  projects: browsers.flatMap((browserName) =>
    sizes.map(({ name, width, height, hasTouch }) => ({
      name: browserName + "-" + name,
      use: { browserName, hasTouch, viewport: { width, height } },
    }))
  ),
  webServer: [
    ...webServer,
    {
      name: "Playwright server",
      command: [
        container + " run --rm --init --platform linux/arm64 --shm-size=1g",
        "--publish " + browserAddress + ":3000",
        "--user pwuser --workdir /home/pwuser --env npm_config_registry",
        "mcr.microsoft.com/playwright:v" + playwrightVersion + "-noble",
        "npx --yes playwright@" + playwrightVersion + " run-server --port 3000 --host 0.0.0.0",
      ].join(" "),
      env: {
        npm_config_registry: process.env.VISUAL_NPM_REGISTRY ?? "https://registry.yarnpkg.com",
      },
      wait: { stdout: /Listening on ws:/ },
      gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
      timeout: 120_000,
    },
  ],
})
