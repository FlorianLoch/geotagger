const photoFormats = {
  DNG: { extensions: [".dng"], sidecar: false },
  ARW: { extensions: [".arw"], sidecar: true },
  NEF: { extensions: [".nef"], sidecar: true },
  CR2: { extensions: [".cr2"], sidecar: true },
  CR3: { extensions: [".cr3"], sidecar: true },
  CRW: { extensions: [".crw"], sidecar: true },
  HEIC: { extensions: [".heic"], sidecar: false },
  JPEG: { extensions: [".jpg", ".jpeg"], sidecar: false },
}

export type PhotoFormat = keyof typeof photoFormats

const byExtension = new Map(
  (Object.keys(photoFormats) as PhotoFormat[]).flatMap((format) =>
    photoFormats[format].extensions.map((extension) => [extension, format] as const)
  )
)

export function photoFormat(extension: string): PhotoFormat | undefined {
  return byExtension.get(extension.toLowerCase())
}

export function usesSidecar(format: PhotoFormat) {
  return photoFormats[format].sidecar
}
