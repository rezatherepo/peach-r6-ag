import { NextResponse, type NextRequest } from 'next/server'
import { isSupabaseMode } from '@/lib/supabase/mode'
import { createRouteHandlerSupabaseClient } from '@/lib/supabase/route'
import { exportMeData } from '@/lib/server/me-service'

export async function GET(request: NextRequest) {
  if (!isSupabaseMode()) {
    return NextResponse.json({ error: 'Supabase Auth is not configured' }, { status: 503 })
  }

  const { supabase, applyCookies } = createRouteHandlerSupabaseClient(request)
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return applyCookies(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
  }

  const result = await exportMeData({ supabase, userId: user.id })
  if (result.status !== 200) {
    return applyCookies(NextResponse.json({ error: result.error }, { status: result.status }))
  }

  return applyCookies(
    new NextResponse(JSON.stringify(result.payload, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="peach-studio-data.json"',
        'Cache-Control': 'no-store',
      },
    }),
  )
}
