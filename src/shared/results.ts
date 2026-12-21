export interface Failure {
  path: string
  message: string
}

export interface FileSelection<T> {
  items: T[]
  failures: Failure[]
}

export interface FileProgress {
  completed: number
  total: number
}

export interface WriteResult {
  id: string
  name: string
  status: "written" | "skipped" | "failed"
  message: string
  backup?: string
}

export interface WriteJob {
  id: string
  total: number
  done: boolean
  results: WriteResult[]
}

export function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
