const escapeXml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function downloadRenderPoster(id: string, title: string) {
  const safeTitle = escapeXml(title || 'Peach Studio render')
  const safeId = escapeXml(id)
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">',
    '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#FBF8F6"/><stop offset="55%" stop-color="#F8E6E9"/><stop offset="100%" stop-color="#F3ECEA"/></linearGradient></defs>',
    '<rect width="1280" height="720" fill="url(#bg)"/>',
    '<rect x="64" y="64" width="1152" height="592" rx="32" fill="#FFFFFF" stroke="#E8DDDA" stroke-width="2"/>',
    '<text x="112" y="148" font-family="system-ui, -apple-system, sans-serif" font-size="22" font-weight="600" fill="#9E2A3B">Peach Studio preview</text>',
    `<text x="112" y="340" font-family="system-ui, -apple-system, sans-serif" font-size="56" font-weight="700" fill="#1A1113">${safeTitle}</text>`,
    `<text x="112" y="400" font-family="system-ui, -apple-system, sans-serif" font-size="24" fill="#695C5F">Render ${safeId}</text>`,
    '</svg>',
  ].join('')
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `peach-${id}-poster.svg`
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
