import type { HookResponse } from "./types.js";

/** Always-safe Cursor hook response. */
export const EMPTY_RESPONSE: HookResponse = {};

export function writeHookResponse(response: HookResponse): void {
  try {
    process.stdout.write(`${JSON.stringify(response)}\n`);
  } catch {
    process.stdout.write("{}\n");
  }
}

export function failOpen(): void {
  writeHookResponse(EMPTY_RESPONSE);
}
