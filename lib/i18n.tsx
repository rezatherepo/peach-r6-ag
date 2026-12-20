'use client'

import { createContext, useContext, useEffect, useMemo, useState } from 'react'

type Language = 'English' | 'Español' | 'Deutsch' | 'Français'
type CopyKey = string
const translations: Record<Language, Record<string, string>> = {
  English: {},
  Español: {
    Explore: 'Explorar', Library: 'Biblioteca', Peaches: 'Melocotones', Pricing: 'Precios', Account: 'Cuenta',
    'Sign in': 'Iniciar sesión', 'Get started': 'Empezar', Notifications: 'Notificaciones', 'Mark all as read': 'Marcar todo como leído', 'View all': 'Ver todo',
    'Invite a friend': 'Invita a un amigo', 'Operator console': 'Consola de operador', 'Replay welcome tour': 'Repetir bienvenida', 'Reset demo data': 'Restablecer demo', 'Sign out': 'Cerrar sesión',
    Scenes: 'Escenas', 'How it works': 'Cómo funciona', Freeform: 'Modo libre', FAQ: 'Preguntas frecuentes', 'Peaches & plans': 'Peaches y planes', Support: 'Soporte', 'Report a problem': 'Informar de un problema', Safety: 'Seguridad', Terms: 'Términos', Privacy: 'Privacidad',
    'Help & safety': 'Ayuda y seguridad', 'Your studio': 'Tu estudio', Legal: 'Legal', Language: 'Idioma', 'Browse scenes': 'Ver escenas', 'See how it works': 'Cómo funciona', 'Find your kind of moment': 'Encuentra tu momento', 'Your face.': 'Tu rostro.', 'Your scene.': 'Tu escena.', 'Choose a scene': 'Elige una escena', 'Upload a photo, pick a template, and get a studio-quality personalized video in about two minutes.': 'Sube una foto, elige una plantilla y recibe un video personalizado de calidad de estudio en unos dos minutos.', 'A little more you, in every frame': 'Un poco más de ti en cada imagen', 'Private by design · Only consenting adults': 'Privado por diseño · Solo adultos que consienten', 'A little more you, in a scene worth remembering.': 'Un poco más de ti en una escena para recordar.'
  },
  Deutsch: {
    Explore: 'Entdecken', Library: 'Bibliothek', Peaches: 'Peaches', Pricing: 'Preise', Account: 'Konto',
    'Sign in': 'Anmelden', 'Get started': 'Loslegen', Notifications: 'Benachrichtigungen', 'Mark all as read': 'Alle als gelesen markieren', 'View all': 'Alle ansehen',
    'Invite a friend': 'Freunde einladen', 'Operator console': 'Operator-Konsole', 'Replay welcome tour': 'Willkommenstour wiederholen', 'Reset demo data': 'Demodaten zurücksetzen', 'Sign out': 'Abmelden',
    Scenes: 'Szenen', 'How it works': 'So funktioniert’s', Freeform: 'Freier Modus', FAQ: 'FAQ', 'Peaches & plans': 'Peaches & Tarife', Support: 'Support', 'Report a problem': 'Problem melden', Safety: 'Sicherheit', Terms: 'Nutzungsbedingungen', Privacy: 'Datenschutz',
    'Help & safety': 'Hilfe & Sicherheit', 'Your studio': 'Dein Studio', Legal: 'Rechtliches', Language: 'Sprache', 'Browse scenes': 'Szenen ansehen', 'See how it works': 'So funktioniert’s', 'Find your kind of moment': 'Finde deinen Moment', 'Your face.': 'Dein Gesicht.', 'Your scene.': 'Deine Szene.', 'Choose a scene': 'Szene auswählen', 'Upload a photo, pick a template, and get a studio-quality personalized video in about two minutes.': 'Lade ein Foto hoch, wähle eine Vorlage und erhalte in etwa zwei Minuten ein personalisiertes Video in Studioqualität.', 'A little more you, in every frame': 'Ein bisschen mehr du in jedem Bild', 'Private by design · Only consenting adults': 'Privat gestaltet · Nur einvernehmliche Erwachsene', 'A little more you, in a scene worth remembering.': 'Ein bisschen mehr du in einer Szene, die bleibt.'
  },
  Français: {
    Explore: 'Explorer', Library: 'Bibliothèque', Peaches: 'Peaches', Pricing: 'Tarifs', Account: 'Compte',
    'Sign in': 'Se connecter', 'Get started': 'Commencer', Notifications: 'Notifications', 'Mark all as read': 'Tout marquer comme lu', 'View all': 'Tout voir',
    'Invite a friend': 'Inviter un ami', 'Operator console': 'Console opérateur', 'Replay welcome tour': 'Revoir la visite', 'Reset demo data': 'Réinitialiser la démo', 'Sign out': 'Se déconnecter',
    Scenes: 'Scènes', 'How it works': 'Comment ça marche', Freeform: 'Mode libre', FAQ: 'FAQ', 'Peaches & plans': 'Peaches et offres', Support: 'Assistance', 'Report a problem': 'Signaler un problème', Safety: 'Sécurité', Terms: 'Conditions', Privacy: 'Confidentialité',
    'Help & safety': 'Aide et sécurité', 'Your studio': 'Votre studio', Legal: 'Mentions légales', Language: 'Langue', 'Browse scenes': 'Voir les scènes', 'See how it works': 'Comment ça marche', 'Find your kind of moment': 'Trouvez votre moment', 'Your face.': 'Votre visage.', 'Your scene.': 'Votre scène.', 'Choose a scene': 'Choisir une scène', 'Upload a photo, pick a template, and get a studio-quality personalized video in about two minutes.': 'Ajoutez une photo, choisissez un modèle et obtenez une vidéo personnalisée de qualité studio en environ deux minutes.', 'A little more you, in every frame': 'Un peu plus de vous dans chaque image', 'Private by design · Only consenting adults': 'Privé par conception · Réservé aux adultes consentants', 'A little more you, in a scene worth remembering.': 'Un peu plus de vous dans une scène mémorable.'
  },
}
type LanguageContextValue = { language: Language; setLanguage: (language: Language) => void; t: (key: CopyKey) => string }
const LanguageContext = createContext<LanguageContextValue | null>(null)
export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [language, setLanguageState] = useState<Language>('English')
  useEffect(() => { const saved = localStorage.getItem('peach-language'); if (saved && saved in translations) setLanguageState(saved as Language) }, [])
  useEffect(() => { document.documentElement.lang = language === 'Español' ? 'es' : language === 'Deutsch' ? 'de' : language === 'Français' ? 'fr' : 'en' }, [language])
  const setLanguage = (next: Language) => { setLanguageState(next); localStorage.setItem('peach-language', next) }
  const value = useMemo(() => ({ language, setLanguage, t: (key: CopyKey) => translations[language][key] || key }), [language])
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>
}
export function useLanguage() { const value = useContext(LanguageContext); if (!value) throw new Error('useLanguage must be used within LanguageProvider'); return value }
export const languages: Language[] = ['English', 'Español', 'Deutsch', 'Français']
