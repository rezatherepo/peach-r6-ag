'use client'
import Link from 'next/link'
import { notFound,useParams,useRouter,useSearchParams } from 'next/navigation'
import { useEffect,useRef,useState } from 'react'
import { Brand,Navbar } from '@/components/peach-ui'
import { useUser } from '@/lib/user-context'
import { track } from '@/lib/analytics'
import { safeNextPath } from '@/lib/safe-next'
import { applyOtpKey, applyOtpPaste } from '@/lib/otp'
import { useLanguage } from '@/lib/i18n'
export default function AuthPage(){
  const {auth}=useParams<{auth:string}>()
  const signup=auth==='signup'
  const router=useRouter()
  const query=useSearchParams()
  const {name:storedName,signedIn,hydrated,signIn}=useUser()
  const {t}=useLanguage()
  const [step,setStep]=useState(false)
  const [email,setEmail]=useState('')
  const [name,setName]=useState('')
  const [password,setPassword]=useState('')
  const [digits,setDigits]=useState<string[]>(['','','','','',''])
  const [resend,setResend]=useState(30)
  const [toast,setToast]=useState('')
  const boxRefs=useRef<(HTMLInputElement|null)[]>([])
  useEffect(()=>{if(hydrated&&signedIn)router.replace(safeNextPath(query.get('next')))},[hydrated,signedIn,router,query])
  useEffect(()=>{if(!step||resend<=0)return;const timer=setTimeout(()=>setResend(resend-1),1000);return()=>clearTimeout(timer)},[step,resend])
  const code=digits.join('')
  const completeLogin=()=>{
    const cleanName=name.trim()
    track(signup?'signup':'signin')
    signIn({...(signup||cleanName?{name:cleanName||'Alex'}:{}),...(email?{email}:{})})
    const greetName=signup?(cleanName||'Alex'):(cleanName||storedName||'friend')
    sessionStorage.setItem('peach-welcome-toast',`Welcome back, ${greetName}.`)
    router.push(safeNextPath(query.get('next')))
  }
  const finish=()=>{if(!/^\d{6}$/.test(code)){setToast(t('Enter the 6-digit code we sent you'));return}completeLogin()}
  if(auth!=='signup'&&auth!=='signin')notFound()
  if(hydrated&&signedIn)return null
  return <main className="min-h-screen bg-background"><Navbar/><section className="grid min-h-[90vh] place-items-center px-4 py-24"><div className="w-full max-w-md rounded-3xl border border-border bg-card p-6 shadow-sm sm:p-9"><Brand/><h1 className="mt-8 text-3xl font-semibold tracking-tight">{signup?t('Create your studio.'):t('Welcome back.')}</h1><p className="mt-2 text-sm text-muted-foreground">{signup?t('A little more you, in a scene worth remembering.'):t('Pick up right where you left off.')}</p>{!step?<><div className="mt-6 grid gap-3"><button onClick={completeLogin} className="min-h-11 w-full rounded-full border border-border py-3 text-sm font-medium hover:bg-muted">{t('Continue with Google')}</button><button onClick={()=>{setToast(t('Telegram confirmation sent'));completeLogin()}} className="min-h-11 w-full rounded-full border border-border py-3 text-sm font-medium hover:bg-muted">{t('Continue with Telegram')}</button><p className="text-center text-xs text-muted-foreground">{t("We'll send the confirmation to your Telegram.")}</p></div><div className="my-5 flex items-center gap-3 text-xs text-muted-foreground"><span className="h-px flex-1 bg-border"/>{t('or')}<span className="h-px flex-1 bg-border"/></div><form onSubmit={e=>{e.preventDefault();setStep(true)}} className="flex flex-col gap-3">{signup&&<label className="text-sm">{t('First name')}<input required value={name} onChange={e=>setName(e.target.value)} className="mt-1 min-h-11 w-full rounded-xl border border-border bg-background px-3 py-3"/></label>}<label className="text-sm">{t('Email')}<input type="email" required value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com" className="mt-1 min-h-11 w-full rounded-xl border border-border bg-background px-3 py-3"/></label>{signup&&<label className="text-sm">{t('Password')}<input type="password" required minLength={8} value={password} onChange={e=>setPassword(e.target.value)} className="mt-1 min-h-11 w-full rounded-xl border border-border bg-background px-3 py-3"/></label>}<button className="min-h-11 rounded-full bg-primary py-3 text-sm font-semibold text-primary-foreground hover:bg-primary-hover">{t('Send sign-in code')}</button></form>{signup&&<p className="mt-3 text-center text-xs text-muted-foreground">{t('One free 8-second preview included.')}</p>}</>:<div className="mt-7 flex flex-col gap-4"><p className="text-sm">{t('We sent a 6-digit code to')} {email}.</p><fieldset><legend className="text-sm">{t('6-digit code')}</legend><div className="mt-2 grid grid-cols-6 gap-2">{digits.map((digit,i)=><input key={i} ref={el=>{boxRefs.current[i]=el}} aria-label={`Code digit ${i+1}`} inputMode="numeric" value={digit} onFocus={e=>e.currentTarget.select()} onChange={e=>{const cleaned=e.target.value.replace(/\D/g,'');if(!cleaned){setDigits(current=>current.map((d,j)=>j===i?'':d));return}if(cleaned.length>1){const pasted=applyOtpPaste(digits,i,cleaned);setDigits(pasted.next);boxRefs.current[pasted.focusIndex]?.focus();return}setDigits(current=>current.map((d,j)=>j===i?cleaned:d));if(i<5)boxRefs.current[i+1]?.focus()}} onKeyDown={e=>{if(e.key!=='Backspace'&&e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;e.preventDefault();const res=applyOtpKey(digits,i,e.key);if(res.next)setDigits(res.next);boxRefs.current[res.focusIndex]?.focus()}} onPaste={e=>{const raw=e.clipboardData.getData('text');if(!raw.replace(/\D/g,''))return;e.preventDefault();const pasted=applyOtpPaste(digits,i,raw);setDigits(pasted.next);boxRefs.current[pasted.focusIndex]?.focus()}} className="h-12 w-full rounded-xl border border-border bg-background text-center font-mono text-xl"/>)}</div></fieldset><button onClick={finish} className="min-h-11 rounded-full bg-primary py-3 text-sm font-semibold text-primary-foreground hover:bg-primary-hover">{t('Verify')}</button><div className="flex justify-between text-xs"><button onClick={()=>setStep(false)} className="inline-flex min-h-11 items-center underline">{t('Use a different email')}</button><button disabled={resend>0} onClick={()=>{setResend(30);setToast(t('A new code is on its way'))}} className="inline-flex min-h-11 items-center underline disabled:no-underline disabled:opacity-50">{resend>0?`${t('Resend code in')} ${resend}s`:t('Resend code')}</button></div></div>}<p className="mt-7 text-center text-xs leading-5 text-muted-foreground">{t("By continuing you confirm you're 18 or older.")} <Link className="inline-flex min-h-11 items-center px-1 underline" href="/terms">{t('Terms')}</Link> · <Link className="inline-flex min-h-11 items-center px-1 underline" href="/privacy">{t('Privacy')}</Link></p><p className="mt-2 text-center text-sm text-muted-foreground">{signup?`${t('Already have an account?')} `:`${t('New to Peach Studio?')} `}<Link className="inline-flex min-h-11 items-center px-1 font-medium text-foreground underline" href={signup?'/signin':'/signup'}>{signup?t('Sign in'):t('Create an account')}</Link></p></div></section>{toast&&<div role="status" className="fixed bottom-5 left-1/2 -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-sm text-background">{toast}</div>}</main>}
