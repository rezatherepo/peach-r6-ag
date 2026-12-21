export function starsForUsd(usd: number): number {
  if (!Number.isFinite(usd) || usd <= 0) return 0
  return Math.ceil(Math.round(usd * 100) / 2)
}
