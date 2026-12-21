import { createEffect, createSignal, onSettled, Show } from "solid-js"

export function BackendDialog() {
  let dialog!: HTMLDialogElement
  const [available, setAvailable] = createSignal(true)
  const [restarted, setRestarted] = createSignal(false)

  onSettled(() => {
    let active = true
    let instanceId: string | null = null
    let timer: ReturnType<typeof setTimeout>

    async function check() {
      const response = await fetch("/api/health", {
        cache: "no-store",
        signal: AbortSignal.timeout(2000),
      }).catch(() => undefined)

      if (!active) return
      const current = response?.status === 204 ? response.headers.get("X-Geotagger-Instance") : null
      if (current) {
        if (instanceId && current !== instanceId) setRestarted(true)
        instanceId = current
      }
      setAvailable(current !== null)
      timer = setTimeout(() => void check(), 3000)
    }

    void check()
    return () => {
      active = false
      clearTimeout(timer)
    }
  })

  createEffect(
    () => !available() || restarted(),
    (open) => {
      if (open) dialog.showModal()
      else dialog.close()
    }
  )

  function startSession() {
    history.replaceState(history.state, "", location.pathname + location.search)
    location.reload()
  }

  return (
    <dialog
      class="app-dialog backend-dialog"
      ref={dialog}
      aria-labelledby="backend-dialog-title"
      aria-describedby="backend-dialog-description"
      onCancel={(event) => event.preventDefault()}
    >
      <header class="dialog-heading">
        <h2 id="backend-dialog-title">{restarted() ? "Session ended" : "Backend unavailable"}</h2>
      </header>
      <p id="backend-dialog-description" aria-live="polite">
        <Show
          when={restarted()}
          fallback="Waiting for the backend to reconnect. If it restarted, your session is gone."
        >
          The backend restarted and your session is gone.{" "}
          {available()
            ? "Start a new session to continue."
            : "Waiting for the backend to reconnect."}
        </Show>
      </p>
      <Show when={restarted()}>
        <footer>
          <button
            type="button"
            class="primary-button"
            disabled={!available()}
            onClick={startSession}
          >
            Start a new session
          </button>
        </footer>
      </Show>
    </dialog>
  )
}
