import { treaty } from "@elysia/eden";
import type { App } from "../server/index";

export const api = treaty<App>(window.location.origin).api;

export function failure(error: unknown) {
  if (error && typeof error === "object" && "value" in error) {
    const value = error.value;
    if (typeof value === "string") return value;
    if (value && typeof value === "object" && "message" in value) return String(value.message);
  }
  return error instanceof Error ? error.message : "The local server could not complete the request.";
}

export function responseData<T>({ data, error }: { data: T | null; error: unknown }): T {
  if (data === null) throw new Error(failure(error));
  return data;
}
