'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { LockKeyhole } from 'lucide-react'
import { Footer, Navbar } from '@/components/peach-ui'
import { useUser } from '@/lib/user-context'

export function SignInRequired({ title, note }: { title: string; note: string }) {
  const pathname = usePathname()
  const { hydrated } = useUser()
  if (!hydrated) {
    return (
      <main className="min-h-screen bg-background">
        <Navbar />
        <section className="mx-auto grid min-h-[60vh] max-w-xl place-items-center px-5 py-28 text-center">
          <p className="text-sm text-muted-foreground">Loading your studio…</p>
        </section>
        <Footer />
      </main>
    )
  }
  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <section className="mx-auto grid min-h-[60vh] max-w-xl place-items-center px-5 py-28 text-center">
        <div>
          <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-accent text-accent-foreground">
            <LockKeyhole className="size-5" />
          </span>
          <h1 className="mt-5 text-3xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-3 text-sm leading-6 text-muted-foreground">{note}</p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link href={`/signin?next=${encodeURIComponent(pathname)}`} className="inline-flex min-h-11 items-center rounded-full bg-primary px-5 py-3 text-sm font-medium text-primary-foreground hover:bg-primary-hover">
              Sign in
            </Link>
            <Link href="/signup" className="inline-flex min-h-11 items-center rounded-full border border-border px-5 py-3 text-sm font-medium hover:bg-muted">
              Create an account
            </Link>
          </div>
        </div>
      </section>
      <Footer />
    </main>
  )
}