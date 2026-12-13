import { expect, type Locator, type Page } from "@playwright/test"
import { fileURLToPath } from "node:url"
import type { StyleSpecification } from "maplibre-gl"

export const fixtures = fileURLToPath(new URL("../fixtures/", import.meta.url))

export async function stubBasemap(page: Page) {
  await page.route("https://tiles.openfreemap.org/styles/*", async (route) => {
    const dark = route.request().url().endsWith("/dark")
    const style: StyleSpecification = {
      version: 8,
      sources: {},
      layers: [
        {
          id: "background",
          type: "background",
          paint: { "background-color": dark ? "#1d2c31" : "#eef1e8" },
        },
      ],
    }
    await route.fulfill({ json: style, headers: { "Access-Control-Allow-Origin": "*" } })
  })
}

export async function visitFolder(picker: Locator, folder: string) {
  await picker.getByLabel("Folder path").fill(folder)
  await picker.getByRole("button", { name: "Go", exact: true }).click()
  await expect(picker.locator(".picker-items")).toHaveAttribute("aria-busy", "false")
}

export async function chooseFiles(page: Page, kind: "photos" | "GPX tracks", folder?: string) {
  await page.getByRole("button", { name: "Browse " + kind, exact: true }).click()
  const picker = page.getByRole("dialog", { name: "Select " + kind, exact: true })
  if (folder) await visitFolder(picker, folder)
  await picker.getByRole("button", { name: "Use all files", exact: true }).click()
  await expect(picker).toBeHidden()
}

export async function goToAlignment(page: Page, photos?: string, tracks?: string) {
  await chooseFiles(page, "photos", photos)
  await page.getByRole("button", { name: "Continue to tracks" }).click()
  await chooseFiles(page, "GPX tracks", tracks)
  await page.getByRole("button", { name: "Continue to alignment" }).click()
  await expect(page.getByRole("heading", { name: "Align camera time" })).toBeVisible()
}
