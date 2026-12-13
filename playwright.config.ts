import { defineConfig, devices } from "@playwright/test"
import { appServer, browserOptions } from "./tests/support/playwright"

const pixel = devices["Pixel 7"]
const { baseURL, webServer } = appServer(4319)

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: "./test-results/e2e",
  forbidOnly: Boolean(process.env.CI),
  // The production server accepts one metadata write batch at a time.
  workers: 1,
  use: {
    baseURL,
    locale: "de-DE",
    timezoneId: "Europe/Berlin",
    reducedMotion: "reduce",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium-desktop", use: { ...devices["Desktop Chrome"], ...browserOptions.chromium } },
    { name: "chromium-mobile", use: { ...pixel, ...browserOptions.chromium } },
    { name: "firefox-desktop", use: { ...devices["Desktop Firefox"], ...browserOptions.firefox } },
    {
      name: "firefox-mobile",
      use: {
        ...devices["Desktop Firefox"],
        ...browserOptions.firefox,
        viewport: pixel.viewport,
        screen: pixel.viewport,
        deviceScaleFactor: pixel.deviceScaleFactor,
        hasTouch: pixel.hasTouch,
      },
    },
    { name: "webkit-desktop", use: devices["Desktop Safari"] },
    { name: "webkit-mobile", use: devices["iPhone 15"] },
  ],
  webServer,
})
