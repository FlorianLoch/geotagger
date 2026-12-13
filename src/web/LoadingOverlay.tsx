import { Show } from "solid-js"

interface LoadingProps {
  label: string | undefined
  progress?: { completed: number; total: number }
}

export function LoadingOverlay(props: LoadingProps) {
  const width = () =>
    props.progress
      ? `${(100 * props.progress.completed) / Math.max(props.progress.total, 1)}%`
      : undefined

  return (
    <Show when={props.label}>
      <div class="loading-overlay">
        <div class="loading-card">
          <div class="loading-heading">
            <p role="status">{props.label}</p>
            <Show when={props.progress}>
              {(progress) => (
                <span>
                  {progress().completed} / {progress().total}
                </span>
              )}
            </Show>
          </div>
          <div
            class="loading-track"
            role="progressbar"
            aria-label={props.label}
            aria-valuenow={props.progress?.completed}
            aria-valuemax={props.progress?.total}
          >
            <span
              class={props.progress ? "loading-value" : "loading-pulse"}
              style={{ width: width() }}
            />
          </div>
        </div>
      </div>
    </Show>
  )
}
