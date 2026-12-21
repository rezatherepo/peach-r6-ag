import { describe, expect, it } from 'vitest'
import { applyOtpKey, applyOtpPaste } from '@/lib/otp'

describe('OTP box helpers (BUG-15)', () => {
  it('fills all 6 boxes on full 6-digit paste from any box and strips non-digits', () => {
    expect(applyOtpPaste(['', '', '', '', '', ''], 2, '4 8 a 2 9 1')).toEqual({
      next: ['', '', '4', '8', '2', '9'],
      focusIndex: 5,
    })
    expect(applyOtpPaste(['', '', '', '', '', ''], 2, '4 8 a 2 9 1 7')).toEqual({
      next: ['4', '8', '2', '9', '1', '7'],
      focusIndex: 5,
    })
    expect(applyOtpPaste(['', '', '', '', '', ''], 1, '65-4321')).toEqual({
      next: ['6', '5', '4', '3', '2', '1'],
      focusIndex: 5,
    })
  })

  it('fills partial paste from focused box onward and handles Backspace and Arrow keys', () => {
    expect(applyOtpPaste(['1', '', '', '', '', ''], 1, '98')).toEqual({
      next: ['1', '9', '8', '', '', ''],
      focusIndex: 3,
    })
    expect(applyOtpKey(['1', '2', '', '', '', ''], 2, 'Backspace')).toEqual({
      next: ['1', '', '', '', '', ''],
      focusIndex: 1,
    })
    expect(applyOtpKey(['1', '2', '3', '', '', ''], 2, 'Backspace')).toEqual({
      next: ['1', '2', '', '', '', ''],
      focusIndex: 2,
    })
    expect(applyOtpKey(['1', '2', '', '', '', ''], 2, 'ArrowLeft')).toEqual({ focusIndex: 1 })
    expect(applyOtpKey(['1', '2', '', '', '', ''], 1, 'ArrowRight')).toEqual({ focusIndex: 2 })
  })
})
