import Link from 'next/link'
import { Footer, Navbar } from '@/components/peach-ui'

export default function NotFound() {
  return (
    <main className="min-h-screen bg-background">
      <Navbar />
      <section className="mx-auto grid min-h-[60vh] max-w-xl place-items-center px-5 py-28 text-center">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.16em] text-accent-foreground">404</p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Page not found</h1>
          <p className="mt-3 text-sm leading-6 text-muted-foreground">We couldn&apos;t find that page or scene. Head back to explore the studio.</p>
          <Link href="/" className="mt-6 inline-flex min-h-11 items-center rounded-full bg-primary px-5 py-3 text-sm font-medium text-primary-foreground hover:bg-primary-hover">Back to studio</Link>
        </div>
      </section>
      <Footer />
    </main>
  )
}
