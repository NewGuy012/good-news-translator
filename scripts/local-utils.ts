export function formatIdleDuration(seconds: number): string {
  return seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`;
}

export const parseEnvFlag = (raw: string | undefined): boolean =>
  /^(?:1|true)$/i.test(raw?.trim() ?? "");
