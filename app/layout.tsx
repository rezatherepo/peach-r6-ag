import { MotionConfig } from 'framer-motion'
import { Geist, Geist_Mono } from 'next/font/google'
import type { Metadata, Viewport } from 'next'
import './globals.css'
import { UserProvider } from '@/lib/user-context'
import { RendersProvider } from '@/lib/renders-context'
import { PhotosProvider } from '@/lib/photos-context'
import { LanguageProvider } from '@/lib/i18n'
import { AgeGate } from '@/components/peach-ui'
import { GrowthOverlays } from '@/components/growth-overlays'
import { ConsentedAnalytics } from '@/components/consented-analytics'

const geist = Geist({ subsets: ['latin'], variable: '--font-geist-sans' })
const geistMono = Geist_Mono({ subsets: ['latin'], variable: '--font-geist-mono' })

export const metadata: Metadata = {
  title: 'Peach Studio — Your face. Your scene.',
  description: 'Turn one photo into a studio-quality personalized video. Choose a scene, make it yours, and get your video in about two minutes.',
  generator: 'v0.app',
  icons: { icon: '/icon.svg', apple: '/apple-icon.png' },
  manifest: '/manifest.webmanifest',
}

export const viewport: Viewport = {
  colorScheme: 'light',
  themeColor: '#FF8A65',
  width: 'device-width',
  initialScale: 1,
  userScalable: true,
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="bg-background" data-scroll-behavior="smooth">
      <body className={`${geist.variable} ${geistMono.variable} antialiased`}>
        <LanguageProvider>
          <UserProvider>
          <RendersProvider>
            <PhotosProvider>
              <MotionConfig reducedMotion="user">
                {children}
              </MotionConfig>
              <AgeGate />
              <GrowthOverlays />
            </PhotosProvider>
          </RendersProvider>
          </UserProvider>
        </LanguageProvider>
        <ConsentedAnalytics />
      </body>
    </html>
  )
}
