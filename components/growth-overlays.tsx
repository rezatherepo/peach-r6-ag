'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, BellRing, Sparkles, X } from 'lucide-react'
import { flags } from '@/lib/flags'
import { scenes } from '@/lib/data'
import { useLanguage } from '@/lib/i18n'

const tourSteps = [
  'Pick a scene or describe your own',
  'Add a photo',
  'Get your video in about two minutes',
] as const

type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

export function GrowthOverlays() {
  const pathname = usePathname()
  const { t } = useLanguage()
  const [announcement, setAnnouncement] = useState(false)
  const [tourStep, setTourStep] = useState<number | null>(null)
  const [installVisible, setInstallVisible] = useState(false)
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null)
  const [ageConfirmed, setAgeConfirmed] = useState(false)
  const [toast, setToast] = useState('')
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeTour = useCallback(() => { localStorage.setItem('peach-welcome-complete', 'yes'); setTourStep(null) }, [])

  useEffect(() => {
    setAgeConfirmed(localStorage.getItem('peach-age-confirmed') === 'yes')
    if (!localStorage.getItem('peach-flash-expiry')) localStorage.setItem('peach-flash-expiry', String(Date.now() + 48 * 60 * 60 * 1000))
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => undefined)
    const showAnnouncement = flags.inviteProgram && localStorage.getItem('peach-announcement-dismissed') !== 'yes'
    setAnnouncement(showAnnouncement)
    document.body.classList.toggle('peach-announcement-visible', showAnnouncement)
    let visits = Number(localStorage.getItem('peach-visit-count') || '0')
    if (!sessionStorage.getItem('peach-session-counted')) {
      visits += 1
      sessionStorage.setItem('peach-session-counted', 'yes')
      localStorage.setItem('peach-visit-count', String(visits))
    }
    if (visits >= 2 && localStorage.getItem('peach-welcome-complete') !== 'yes') setTourStep(0)
    if (flags.installBanner && (pathname === '/' || pathname === '/library') && visits >= 2 && localStorage.getItem('peach-welcome-complete') === 'yes' && localStorage.getItem('peach-install-dismissed') !== 'yes' && !sessionStorage.getItem('peach-install-shown') && !window.matchMedia('(display-mode: standalone)').matches) { sessionStorage.setItem('peach-install-shown', 'yes'); setInstallVisible(true) }
    const beforeInstall = (event: Event) => { event.preventDefault(); setInstallPrompt(event as InstallPromptEvent) }
    const reset = () => { localStorage.removeItem('peach-welcome-complete'); setTourStep(0) }
    const replay = () => setTourStep(0)
    const ageConfirmedEvent = () => setAgeConfirmed(true)
    const showToast = (event: Event) => { const message = (event as CustomEvent<string>).detail; if (typeof message === 'string') { setToast(message); window.setTimeout(() => setToast(''), 2200) } }
    window.addEventListener('peach-toast', showToast)
    window.addEventListener('beforeinstallprompt', beforeInstall)
    window.addEventListener('peach-reset-demo', reset)
    window.addEventListener('peach-replay-welcome', replay)
    window.addEventListener('peach-age-confirmed', ageConfirmedEvent)
    return () => { window.removeEventListener('peach-toast', showToast); window.removeEventListener('beforeinstallprompt', beforeInstall); window.removeEventListener('peach-reset-demo', reset); window.removeEventListener('peach-replay-welcome', replay); window.removeEventListener('peach-age-confirmed', ageConfirmedEvent) }
  }, [])

  useEffect(() => { if (pathname !== '/' && pathname !== '/library') setInstallVisible(false) }, [pathname])
  useEffect(() => { document.body.classList.toggle('peach-install-visible', installVisible); return () => document.body.classList.remove('peach-install-visible') }, [installVisible])

  useEffect(() => {
    if (tourStep === null) return
    const previous = document.activeElement as HTMLElement | null
    const focusable = () => dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]),a[href]')
    focusable()?.[0]?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); closeTour(); return }
      if (event.key !== 'Tab') return
      const items = [...(focusable() || [])]
      if (!items.length) return
      if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus() }
      else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0].focus() }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown); previous?.focus() }
  }, [tourStep, closeTour])

  const dismissInstall = () => { localStorage.setItem('peach-install-dismissed', 'yes'); setInstallVisible(false) }
  const install = async () => {
    if (installPrompt) { await installPrompt.prompt(); const result = await installPrompt.userChoice; if (result.outcome === 'accepted') dismissInstall(); else setInstallPrompt(null) }
    else { window.dispatchEvent(new CustomEvent('peach-toast', { detail: 'Use your browser menu to add Peach Studio to your home screen.' })); dismissInstall() }
  }

  return <>
    {announcement && <div className="fixed inset-x-0 top-0 z-[60] flex min-h-11 items-center justify-center gap-2 bg-primary px-12 py-1 text-center text-xs font-medium text-primary-foreground"><Sparkles className="hidden size-3.5 shrink-0 sm:block"/><Link href="/?category=Holiday" className="inline-flex min-h-11 items-center gap-1.5">{t('Holiday scenes are live — explore the collection')} <ArrowRight className="size-3.5 shrink-0"/></Link><button aria-label="Dismiss announcement" onClick={() => { localStorage.setItem('peach-announcement-dismissed', 'yes'); document.body.classList.remove('peach-announcement-visible'); setAnnouncement(false) }} className="absolute right-1 grid size-11 place-items-center rounded-full hover:bg-black/10"><X className="size-4"/></button></div>}
    {tourStep !== null && ageConfirmed && <div className="fixed inset-0 z-[90] grid place-items-center bg-foreground/35 px-4 py-8 backdrop-blur-sm"><div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="welcome-title" className="relative w-full max-w-md rounded-3xl border border-border bg-background p-6 shadow-2xl sm:p-8"><button type="button" aria-label="Skip tour" onClick={closeTour} className="absolute right-3 top-3 grid size-11 place-items-center rounded-full text-muted-foreground hover:bg-muted"><X className="size-4"/></button><div className="flex items-center gap-2 pr-10 text-xs font-semibold uppercase tracking-wider text-accent-foreground"><Sparkles className="size-4"/>{t('Welcome to Peach Studio')}</div><h2 id="welcome-title" className="mt-5 text-2xl font-semibold tracking-tight">{t(tourSteps[tourStep])}</h2><p className="mt-2 text-sm leading-6 text-muted-foreground">{t('A simple way to make a moment feel like yours.')}</p><div className="mt-6 flex justify-center gap-2" aria-label={`Step ${tourStep + 1} of 3`}>{tourSteps.map((_, index) => <span key={index} className={`size-2 rounded-full ${index === tourStep ? 'bg-primary' : 'bg-border'}`} />)}</div><div className="mt-7 flex items-center justify-between gap-3"><button onClick={() => tourStep === 0 ? closeTour() : setTourStep(tourStep - 1)} className="inline-flex min-h-11 items-center rounded-full px-4 py-2.5 text-sm text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring">{tourStep === 0 ? t('Skip') : t('Back')}</button>{tourStep < 2 ? <button onClick={() => setTourStep(tourStep + 1)} className="inline-flex min-h-11 items-center rounded-full bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary-hover focus-visible:ring-2 focus-visible:ring-ring">{t('Next')}</button> : <Link href={`/create/${scenes.find(scene => scene.isTryFree)?.slug ?? 'soft-focus'}`} onClick={closeTour} className="inline-flex min-h-11 items-center rounded-full bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary-hover focus-visible:ring-2 focus-visible:ring-ring">{t('Try the free scene')}</Link>}</div></div></div>}
    {toast && <div role="status" className="fixed bottom-5 left-1/2 z-[80] -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-sm text-background">{toast}</div>}
    {installVisible && flags.installBanner && <aside role="region" aria-label="Install Peach Studio" className="fixed inset-x-3 bottom-3 z-[70] mx-auto flex max-w-xl flex-col gap-2 rounded-2xl border border-border bg-background p-3 pr-11 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-xl sm:flex-row sm:items-center sm:gap-3 sm:p-4 sm:pr-12"><span className="hidden size-10 shrink-0 place-items-center rounded-xl bg-accent text-accent-foreground sm:grid"><BellRing className="size-5"/></span><p className="min-w-0 flex-1 text-xs font-medium leading-4 sm:text-sm">{t('Install Peach Studio — one tap from your home screen')}</p><div className="flex items-center justify-end gap-2 sm:shrink-0"><button onClick={dismissInstall} className="inline-flex min-h-11 items-center rounded-full px-3 py-2 text-xs text-muted-foreground">{t('Not now')}</button><button onClick={install} className="inline-flex min-h-11 items-center rounded-full bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:bg-primary-hover">{t('Install')}</button></div><button aria-label="Dismiss install prompt" onClick={dismissInstall} className="absolute right-1 top-1 grid size-11 place-items-center rounded-full text-muted-foreground"><X className="size-3.5"/></button></aside>}
  </>
}
