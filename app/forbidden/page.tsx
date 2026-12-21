import Link from 'next/link'
import { ShieldAlert } from 'lucide-react'
import { Footer, Navbar } from '@/components/peach-ui'

export default function ForbiddenPage() {
  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <section className="mx-auto grid min-h-[65vh] max-w-xl place-items-center px-5 py-28 text-center">
        <div>
          <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-accent text-accent-foreground">
            <ShieldAlert className="size-5" aria-hidden="true" />
          </span>
          <p className="mt-5 text-xs font-semibold uppercase tracking-[.16em] text-accent-foreground">403 · Forbidden</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">Operators only</h1>
          <p className="mt-3 text-sm leading-6 text-muted-foreground">
            This console is limited to Peach Studio operators and admins.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link
              href="/library"
              className="inline-flex min-h-11 items-center rounded-full bg-primary px-5 py-3 text-sm font-medium text-primary-foreground hover:bg-primary-hover"
            >
              Back to Library
            </Link>
            <Link
              href="/"
              className="inline-flex min-h-11 items-center rounded-full border border-border px-5 py-3 text-sm font-medium hover:bg-muted"
            >
              Back to studio
            </Link>
          </div>
        </div>
      </section>
      <Footer />
    </main>
  )
}
