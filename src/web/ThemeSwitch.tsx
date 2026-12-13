import { createEffect, createMemo, createSignal, For, onSettled } from "solid-js"
// Google Material Icons. Apache-2.0. https://github.com/google/material-design-icons
import moon from "./icons/dark_mode.svg?inline"
import sun from "./icons/light_mode.svg?inline"
import autoBrightness from "./icons/brightness_auto.svg?inline"

const options = [
  { mode: "dark", label: "Dark", icon: moon },
  { mode: "bright", label: "Bright", icon: sun },
  { mode: "auto", label: "Auto", icon: autoBrightness },
] as const

type ThemeMode = (typeof options)[number]["mode"]

export function createTheme() {
  const root = document.documentElement
  const system = window.matchMedia("(prefers-color-scheme: dark)")
  const saved = root.dataset.theme
  const [mode, setMode] = createSignal<ThemeMode>(
    saved === "dark" || saved === "bright" ? saved : "auto"
  )
  const [systemDark, setSystemDark] = createSignal(system.matches)
  const dark = createMemo(() => (mode() === "auto" ? systemDark() : mode() === "dark"))

  onSettled(() => {
    const updateSystem = () => setSystemDark(system.matches)
    system.addEventListener("change", updateSystem)
    updateSystem()
    return () => system.removeEventListener("change", updateSystem)
  })

  createEffect(dark, (value) => {
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", value ? "#101b1e" : "#f6f7f3")
  })

  function select(next: ThemeMode) {
    if (next === "auto") delete root.dataset.theme
    else root.dataset.theme = next
    setMode(next)
    try {
      localStorage.setItem("geotagger.theme", next)
    } catch {
      // The selected mode still applies for the current page.
    }
  }

  return { mode, dark, select }
}

export function ThemeSwitch(props: { mode: ThemeMode; onSelect: (mode: ThemeMode) => void }) {
  return (
    <fieldset class="theme-switch">
      <legend class="sr-only">Color theme</legend>
      <For each={options}>
        {(option) => (
          <label class="theme-option" title={option.label}>
            <input
              type="radio"
              class="sr-only"
              name="color-theme"
              value={option.mode}
              checked={props.mode === option.mode}
              onChange={() => props.onSelect(option.mode)}
            />
            <span
              class="material-icon"
              style={{ "mask-image": `url("${option.icon}")` }}
              aria-hidden="true"
            />
            <span class="theme-label">{option.label}</span>
          </label>
        )}
      </For>
    </fieldset>
  )
}
