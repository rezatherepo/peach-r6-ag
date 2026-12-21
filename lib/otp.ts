export function applyOtpPaste(digits: string[], startIndex: number, text: string): { next: string[]; focusIndex: number } {
  const cleaned = text.replace(/\D/g, '').slice(0, 6)
  if (!cleaned) return { next: digits, focusIndex: startIndex }
  if (cleaned.length === 6) {
    return { next: Array.from({ length: 6 }, (_, i) => cleaned[i] || ''), focusIndex: 5 }
  }
  const next = [...digits]
  for (let offset = 0; offset < cleaned.length && startIndex + offset < 6; offset++) {
    next[startIndex + offset] = cleaned[offset]
  }
  return { next, focusIndex: Math.min(5, startIndex + cleaned.length) }
}

export function applyOtpKey(digits: string[], index: number, key: string): { next?: string[]; focusIndex: number } {
  if (key === 'Backspace') {
    const next = [...digits]
    if (next[index]) {
      next[index] = ''
      return { next, focusIndex: index }
    }
    if (index > 0) {
      next[index - 1] = ''
      return { next, focusIndex: index - 1 }
    }
    return { focusIndex: 0 }
  }
  if (key === 'ArrowLeft') return { focusIndex: Math.max(0, index - 1) }
  if (key === 'ArrowRight') return { focusIndex: Math.min(5, index + 1) }
  return { focusIndex: index }
}
