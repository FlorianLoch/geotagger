# Test photo fixtures

These synthetic TIFF-based DNG and ARW files contain an 8 × 8 sample array and an embedded JPEG made from a gradient and polygons.
They contain fixed capture times, a +07:00 camera offset, and no existing GPS.
They exercise ExifTool metadata reads, writes, and preview extraction.
The Playwright tests write to temporary copies of these files.

`phone.heic` encodes the same synthetic `preview.jpg` image and has the capture time and camera offset of `Pier.dng`.
