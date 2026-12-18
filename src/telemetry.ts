import fs from "node:fs";
import type { TelemetryRecord } from "./types.js";
import { brakesPaths } from "./paths.js";

export function appendTelemetry(
  projectRoot: string,
  record: TelemetryRecord,
): void {
  const { root, usage } = brakesPaths(projectRoot);
  fs.mkdirSync(root, { recursive: true });
  fs.appendFileSync(usage, `${JSON.stringify(record)}\n`, "utf8");
}

export function readTelemetryRecords(projectRoot: string): TelemetryRecord[] {
  const { usage } = brakesPaths(projectRoot);
  if (!fs.existsSync(usage)) return [];
  const raw = fs.readFileSync(usage, "utf8");
  const records: TelemetryRecord[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed) as TelemetryRecord);
    } catch {
      // skip malformed lines
    }
  }
  return records;
}

export function writeDebugLog(
  projectRoot: string,
  message: string,
  data?: unknown,
): void {
  const { stateDir, debugLog } = brakesPaths(projectRoot);
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    const stamp = new Date().toISOString();
    const body =
      data === undefined
        ? `[${stamp}] ${message}\n`
        : `[${stamp}] ${message} ${JSON.stringify(data)}\n`;
    fs.appendFileSync(debugLog, body, "utf8");
  } catch {
    // never throw from debug logging
  }
}
