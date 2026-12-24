import { NextResponse } from 'next/server'
import { getCheckoutCapabilities } from '@/lib/server/payments/config'
import { isSupabaseMode } from '@/lib/supabase/mode'

export async function GET() {
  if (!isSupabaseMode()) {
    return NextResponse.json(
      {
        mode: 'demo',
        checkoutEnabled: false,
        starsEnabled: false,
        cryptoEnabled: false,
        cryptoCurrencies: [],
      },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  }

  return NextResponse.json(
    {
      mode: 'supabase',
      ...getCheckoutCapabilities(),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
