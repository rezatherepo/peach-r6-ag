'use client'

import { Analytics } from '@vercel/analytics/next'
import { useEffect, useState } from 'react'

export function ConsentedAnalytics() {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    const read = () => {
      try {
        const value = JSON.parse(localStorage.getItem('peach-account-preferences-v1') || '[true,false,true]')
        setEnabled(!Array.isArray(value) || value[2] !== false)
      } catch { setEnabled(true) }
    }
    read()
    window.addEventListener('peach-analytics-preference-changed', read)
    return () => window.removeEventListener('peach-analytics-preference-changed', read)
  }, [])
  return enabled && process.env.NODE_ENV === 'production' ? <Analytics /> : null
}
