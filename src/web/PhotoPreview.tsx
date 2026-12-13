import { createSignal, onSettled, Show } from "solid-js"
import type { Photo } from "../shared/alignment"
import { dismissDialog } from "./dialog"
import { LoadingOverlay } from "./LoadingOverlay"

export function PhotoPreview(props: { photo: Photo; onClose: () => void }) {
  let dialog!: HTMLDialogElement
  const [status, setStatus] = createSignal<"loading" | "ready" | "error">("loading")
  const close = () => void dismissDialog(dialog, props.onClose)

  onSettled(() => {
    dialog.showModal()
  })

  return (
    <dialog
      class="app-dialog photo-dialog"
      ref={dialog}
      aria-labelledby="photo-preview-title"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <header class="dialog-heading">
        <h2 id="photo-preview-title" class="min-w-0 truncate" title={props.photo.name}>
          {props.photo.name}
        </h2>
        <button
          type="button"
          class="icon-button shrink-0"
          aria-label="Close preview"
          onClick={close}
        >
          ×
        </button>
      </header>
      <div class="photo-dialog-body">
        <img
          class="photo-dialog-image"
          src={`/api/preview/${props.photo.id}`}
          alt={props.photo.name}
          hidden={status() !== "ready"}
          onLoad={() => setStatus("ready")}
          onError={() => setStatus("error")}
        />
        <LoadingOverlay label={status() === "loading" ? "Loading photo preview…" : undefined} />
        <Show when={status() === "error"}>
          <p role="status" class="text-sm text-subtle">
            Preview unavailable.
          </p>
        </Show>
      </div>
    </dialog>
  )
}
