// The Burn Ward's settings, cleaned. No DOM (test/speed.mjs).
export const DEFAULTS = { on: true, minutes: 3 }, LEAST = 0.5, MOST = 240;
export function cleanSettings(v) {
  const n = Number(v?.minutes);
  return { on: v?.on !== false, minutes: v?.minutes != null && Number.isFinite(n) && n > 0 ? Math.min(MOST, Math.max(LEAST, Math.round(n * 10) / 10)) : DEFAULTS.minutes };
}
