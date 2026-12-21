import { describe, expect, it } from 'vitest'
import { safeNextPath } from '@/lib/safe-next'

describe('safeNextPath (BUG-02)', () => {
  it('allows valid single-slash same-origin paths', () => {
    expect(safeNextPath('/peaches')).toBe('/peaches')
    expect(safeNextPath('/admin?x=1')).toBe('/admin?x=1')
    expect(safeNextPath('/jobs/render-4821')).toBe('/jobs/render-4821')
  })

  it('rejects protocol-relative, backslash, external schemes, encoded slashes, empty and control inputs', () => {
    const malicious = [
      '//evil.com',
      '/\\evil.com',
      '///evil.com',
      'https://evil.com',
      'http://evil.com',
      'javascript:alert(1)',
      '%2F%2Fevil.com',
      '/%2Fevil.com',
      '/admin\nevil',
      ' /peaches',
      '',
      null,
      undefined,
    ]
    for (const value of malicious) {
      expect(safeNextPath(value)).toBe('/library')
    }
  })
})
