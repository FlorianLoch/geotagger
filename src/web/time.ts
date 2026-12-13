import { Temporal } from "@js-temporal/polyfill";

const dateTime = new Intl.DateTimeFormat(globalThis.navigator?.languages, {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "UTC",
});

function dateTimeSpan(start: number, end: number) {
  return start === end ? dateTime.format(start) : dateTime.formatRange(start, end);
}

export function formatTime(time: number | undefined) {
  return time === undefined ? "—" : dateTime.format(time) + " UTC";
}

export function formatSpan(range: [number, number] | null) {
  return range ? dateTimeSpan(...range) + " UTC" : "No timed points";
}

function cameraTime(time: string | null) {
  // Format the camera's wall clock fields as-is, before applying any offset.
  if (!time) return undefined;
  try {
    return Temporal.PlainDateTime.from(time).toZonedDateTime("UTC").epochMilliseconds;
  } catch {
    return undefined;
  }
}

export function formatCameraTime(time: string | null) {
  const timestamp = cameraTime(time);
  return timestamp === undefined ? "Unknown" : dateTime.format(timestamp);
}

export function formatCameraSpan(range: [string, string]) {
  const start = cameraTime(range[0]);
  const end = cameraTime(range[1]);
  if (start !== undefined && end !== undefined) return dateTimeSpan(start, end);
  const available = start ?? end;
  return available === undefined ? "No valid capture timestamps" : dateTime.format(available);
}

export function correctionText(seconds: number) {
  const value = Math.abs(seconds);
  const hh = String(Math.floor(value / 3600)).padStart(2, "0");
  const mm = String(Math.floor(value / 60) % 60).padStart(2, "0");
  const ss = String(value % 60).padStart(2, "0");
  return `${seconds < 0 ? "-" : "+"}${hh}:${mm}:${ss}`;
}

export function parseCorrection(input: string) {
  const match = /^([+-]?)(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(input.trim());
  if (!match) return null;
  const [, sign, hh, mm, ss] = match;
  return (sign === "-" ? -1 : 1) * (Number(hh) * 3600 + Number(mm) * 60 + Number(ss));
}

export function bounds<T extends number | string>(values: readonly T[]): [T, T] | null {
  if (!values.length) return null;
  let start = values[0];
  let end = start;
  for (const value of values) {
    if (value < start) start = value;
    if (value > end) end = value;
  }
  return [start, end];
}
