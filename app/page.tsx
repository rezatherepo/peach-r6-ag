'use client'

import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Check, ChevronDown, Clapperboard, CloudUpload, ShieldCheck, WandSparkles } from 'lucide-react'
import { Navbar, Footer, PeachCheckbox, SceneCard, SectionHeading, PeachIcon } from '@/components/peach-ui'
import { categories, scenes } from '@/lib/data'
import catalogMap from '@/templates/beta/catalog_map.json'
import { useUser } from '@/lib/user-context'
import { useLanguage } from '@/lib/i18n'

const steps = [
 { icon: CloudUpload, title:'Upload a photo', text:'A clear, front-facing photo is all we need. No photo shoot, no setup.' },
 { icon: Clapperboard, title:'Choose your scene', text:'Find a look that feels like you, from soft morning light to city after dark.' },
 { icon: WandSparkles, title:'Get your video', text:'We match your face, render your clip, and keep it ready in your studio.' },
]
const INITIAL_BETA_META: Record<string,{hasTemplate:boolean;duration?:number}> = (() => {
 const mappings = catalogMap.mappings as Record<string, { defaultDuration?: string } | undefined>
 const out: Record<string, { hasTemplate: boolean; duration?: number }> = {}
 for (const scene of scenes) {
  const m = mappings[scene.slug]
  out[scene.slug] = m ? { hasTemplate: true, duration: m.defaultDuration ? Number(m.defaultDuration.replace('s', '')) : 5 } : { hasTemplate: false }
 }
 return out
})()

export default function Home() {
 const [category,setCategory]=useState('All')
 const [length,setLength]=useState('All')
 const [cast,setCast]=useState('All')
 const [sort,setSort]=useState('Popular')
 const [onlyIncluded,setOnlyIncluded]=useState(false)
 const [limit,setLimit]=useState(12)
 const [galleryReady,setGalleryReady]=useState(false)
 const [annual,setAnnual]=useState(false)
 const {mode,plan,planTier}=useUser();const {t}=useLanguage()
 const [liveMeta,setLiveMeta]=useState<Record<string,{hasTemplate:boolean;duration?:number}>>(()=>mode==='supabase'?INITIAL_BETA_META:{})
 const isStarter=mode==='supabase'?(planTier==='free'||planTier==='starter'):plan==='Starter'
 useEffect(()=>{
  const timer=window.setTimeout(()=>{
   setGalleryReady(true)
   if(new URLSearchParams(window.location.search).get('category')==='Holiday')setCategory('Holiday')
  },350)
  return()=>window.clearTimeout(timer)
 },[])
 useEffect(()=>{
  if(mode!=='supabase')return
  let active=true
  void fetch('/api/scenes?limit=48').then(r=>r.ok?r.json():null).then((data:{items?:Array<{slug:string;hasTemplate?:boolean;defaultDuration?:'5s'|'8s'|null}>}|null)=>{
   if(!active||!data?.items)return
   const map:Record<string,{hasTemplate:boolean;duration?:number}>={}
   for(const item of data.items){
    map[item.slug]={
     hasTemplate:Boolean(item.hasTemplate),
     duration:item.defaultDuration?Number(item.defaultDuration.replace('s','')):undefined,
    }
   }
   setLiveMeta(map)
  }).catch(()=>undefined)
  return()=>{active=false}
 },[mode])
 const filtered=useMemo(()=>{
  const result=scenes.filter(scene=>{
   const matchCategory=category==='All'||(category==='New'?scene.isNew:category==='Try free'?scene.isTryFree:scene.categories.includes(category)||scene.cast===category)
   const matchLength=length==='All'||scene.durationSeconds===Number(length)
   const matchCast=cast==='All'||scene.cast===cast
   const matchPlan=!onlyIncluded||!isStarter||scene.requiredPlan==='Starter'
   return matchCategory&&matchLength&&matchCast&&matchPlan
  })
  return result.sort((a,b)=>sort==='Popular'?b.popularity-a.popularity:sort==='Newest'?Number(b.isNew)-Number(a.isNew):((a.durationSeconds===8?200:400)-(b.durationSeconds===8?200:400)))
 },[category,length,cast,sort,onlyIncluded,isStarter])
 return <main className="min-h-screen bg-background"><Navbar/>
  <section className="relative overflow-hidden pb-14 pt-28 md:pb-20 md:pt-36"><div className="mx-auto grid max-w-[1280px] items-center gap-12 px-5 md:grid-cols-[1fr_.9fr] md:px-8"><div className="relative z-10"><div className="mb-6 inline-flex items-center gap-2 rounded-full border border-border bg-background/80 px-3 py-1.5 text-xs text-muted-foreground"><span className="size-1.5 rounded-full bg-primary"/>{t('A little more you, in every frame')}</div><h1 className="max-w-[640px] text-[clamp(3.4rem,8.5vw,6.6rem)] font-semibold leading-[.92] tracking-[-.075em] text-balance">{t('Your face.')}<br/><span className="text-primary">{t('Your scene.')}</span></h1><p className="mt-7 max-w-[480px] text-base leading-7 text-muted-foreground md:text-lg md:leading-8">{t('Upload a photo, pick a template, and get a studio-quality personalized video in about two minutes.')}</p><div className="mt-8 flex flex-wrap items-center gap-3"><a href="#scenes" className="inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-5 py-3 text-sm font-medium text-primary-foreground shadow-sm transition hover:-translate-y-0.5 hover:bg-primary-hover">{t('Browse scenes')}<ArrowRight className="size-4"/></a><a href="#how-it-works" className="inline-flex min-h-11 items-center rounded-full border border-border bg-background/70 px-5 py-3 text-sm font-medium transition hover:bg-muted">{t('See how it works')}</a></div><div className="mt-8 flex items-center gap-2 text-xs text-muted-foreground"><ShieldCheck className="size-4 text-primary"/>{t('Private by design · Only consenting adults')}</div></div><div className="grid grid-cols-2 gap-3 md:gap-4">{scenes.slice(0,4).map((scene,index)=><Link key={scene.id} href={`/scenes/${scene.slug}`} className={`relative aspect-[.88] overflow-hidden rounded-[24px] border border-border/60 bg-gradient-to-br p-3 shadow-sm transition hover:-translate-y-1 ${index===1?'mt-8':''}`} style={{backgroundImage:`linear-gradient(145deg,${scene.tint.from},${scene.tint.to} 58%,${scene.tint.accent})`}}><span className="absolute inset-0 bg-[radial-gradient(ellipse_at_70%_20%,rgba(255,255,255,.4),transparent_50%)]"/><span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/65 to-transparent"/><span className="absolute inset-x-3 bottom-3 text-sm font-medium text-white drop-shadow">{scene.title}</span></Link>)}</div></div></section>
  <section id="scenes" className="scroll-mt-20 bg-secondary py-16 md:py-24"><div className="mx-auto max-w-[1280px] px-5 md:px-8"><SectionHeading eyebrow={t('The scene library')} title={t('Find your kind of moment')} note={t('Every scene is made to feel like a real moment, not a filter. Pick the one that feels right.')}/><div className="mb-5 flex flex-col gap-4"><div role="tablist" aria-label="Scene categories" className="flex flex-wrap gap-2">{categories.map((item,index)=><button role="tab" aria-selected={category===item} key={item} onClick={()=>{setCategory(item);setLimit(12)}} className={`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full px-4 py-2 text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${category===item?'bg-primary text-primary-foreground':index===1||index===2?'border border-primary/25 bg-accent text-accent-foreground':'border border-border bg-background text-muted-foreground hover:text-foreground'}`}>{t(item)}</button>)}</div><div className="flex flex-wrap items-center justify-between gap-3"><div className="flex flex-wrap gap-2"><Filter label={t('Length')} value={length} options={['All','8','15']} set={v=>{setLength(v);setLimit(12)}} t={t}/><Filter label={t('Cast')} value={cast} options={['All','Solo','Duo','Trio']} set={v=>{setCast(v);setLimit(12)}} t={t}/></div><div className="flex flex-wrap items-center gap-3"><label className="inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-full border border-border bg-background pr-3.5 text-xs text-muted-foreground"><PeachCheckbox checked={onlyIncluded} onChange={e=>{setOnlyIncluded(e.target.checked);setLimit(12)}}/><span>{t('Only what my plan includes')}</span></label><div className="relative inline-flex min-h-11 items-center gap-2 rounded-full border border-border bg-background px-3.5 text-xs text-muted-foreground focus-within:ring-2 focus-within:ring-ring"><span className="whitespace-nowrap leading-none">{t('Sort by')}</span><span className="inline-flex items-center gap-1 whitespace-nowrap font-medium leading-none text-foreground">{t(sort)}<ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true"/></span><select id="sort-scenes" aria-label="Sort scenes" value={sort} onChange={e=>{setSort(e.target.value);setLimit(12)}} className="absolute inset-0 size-full cursor-pointer opacity-0"><option value="Popular">{t('Popular')}</option><option value="Newest">{t('Newest')}</option><option value="Price low to high">{t('Price low to high')}</option></select></div></div></div></div><Link href="/create/freeform" className="mb-5 flex min-h-11 items-center justify-between gap-4 rounded-2xl border border-border bg-background px-5 py-4 text-sm font-medium transition hover:border-primary hover:bg-accent"><span>{t("Can't find the right scene? Describe your own with Freeform")}</span><ArrowRight className="size-4 shrink-0"/></Link><p className="mb-4 text-xs text-muted-foreground">{t('Showing')} {Math.min(limit,filtered.length)} {t('of')} {filtered.length===scenes.length?48:filtered.length}</p>{!galleryReady?<div aria-label="Loading scenes" className="grid grid-cols-1 gap-x-5 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">{Array.from({length:8},(_,i)=><div key={i} className="animate-pulse"><div className="aspect-video rounded-[20px] bg-muted"/><div className="mt-4 h-4 w-2/3 rounded bg-muted"/><div className="mt-2 h-3 w-1/2 rounded bg-muted"/></div>)}</div>:filtered.length?<div className="grid grid-cols-1 gap-x-5 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">{filtered.slice(0,limit).map((scene,index)=><SceneCard key={scene.id} scene={scene} index={index} hasTemplate={liveMeta[scene.slug]?.hasTemplate} durationOverride={liveMeta[scene.slug]?.duration}/>)}</div>:<div className="rounded-3xl border border-dashed border-border bg-background px-6 py-14 text-center"><h3 className="font-medium">{t('No scenes match those filters.')}</h3><p className="mt-2 text-sm text-muted-foreground">{t('Try widening your search to find your next moment.')}</p><button onClick={()=>{setCategory('All');setLength('All');setCast('All');setOnlyIncluded(false)}} className="mt-5 inline-flex min-h-11 items-center rounded-full border border-border px-4 py-2 text-sm hover:bg-muted">{t('Clear filters')}</button></div>}{filtered.length>limit&&<div className="mt-9 text-center"><button onClick={()=>setLimit(n=>n+12)} className="inline-flex min-h-11 items-center rounded-full border border-border bg-background px-5 py-3 text-sm font-medium hover:bg-muted">{t('Load more scenes')}</button></div>}</div></section>
  <section id="how-it-works" className="scroll-mt-20 py-20 md:py-28"><div className="mx-auto max-w-[1280px] px-5 md:px-8"><SectionHeading eyebrow={t('Simple by design')} title={t('From photo to personal in three steps')}/><div className="grid gap-10 md:grid-cols-3 md:gap-7">{steps.map((step,i)=><div key={step.title} className="relative border-t border-border pt-6"><span className="mb-6 grid size-11 place-items-center rounded-2xl bg-accent text-primary"><step.icon className="size-5"/></span><span className="absolute right-0 top-5 text-xs text-muted-foreground">0{i+1}</span><h3 className="text-lg font-medium tracking-tight">{t(step.title)}</h3><p className="mt-2 max-w-xs text-sm leading-6 text-muted-foreground">{t(step.text)}</p></div>)}</div></div></section>
  <section id="pricing" className="scroll-mt-20 bg-secondary py-20 md:py-28"><div className="mx-auto max-w-[1280px] px-5 md:px-8"><SectionHeading eyebrow={t('Clear and simple')} title={t('Peaches for your next idea')} note={t('Start with a preview, then find the rhythm that works for you.')}/><div className="mb-5 flex items-center justify-end"><button aria-pressed={annual} onClick={()=>setAnnual(!annual)} className="rounded-full border border-border p-1 text-xs"><span className={`inline-flex min-h-11 items-center rounded-full px-3 py-2 ${!annual?'bg-primary text-primary-foreground':''}`}>{t('Monthly')}</span><span className={`inline-flex min-h-11 items-center rounded-full px-3 py-2 ${annual?'bg-primary text-primary-foreground':''}`}>{t('Annual · −20%')}</span></button></div><div className="grid gap-4 md:grid-cols-3"><Plan name="Starter" cost={annual?`$95.90 / ${t('year')}`:`$9.99 / ${t('month')}`} peachCount={`1,200 ${t('Peaches / month')}`} desc={t('A good place to start exploring.')} features={[t('Every scene'),t('8-second watermarked previews'),t('One free trial')]} cta={t('See plan')}/><Plan name="Studio" cost={annual?`$287.90 / ${t('year')}`:`$29.99 / ${t('month')}`} peachCount={`6,000 ${t('Peaches / month')}`} desc={t('For the moments worth making.')} features={[t('Clean 1080p and 15-second scenes'),t('Priority queue')]} cta={t('See plan')}/><Plan name="Pro" cost={annual?`$479.90 / ${t('year')}`:`$49.99 / ${t('month')}`} peachCount={`12,000 ${t('Peaches / month')}`} desc={t('For the scenes you can’t wait to try.')} features={[t('Everything in Studio'),t('Early access to new scenes')]} cta={t('See plan')}/></div><Link href="/peaches" className="mt-6 inline-flex min-h-11 items-center text-sm underline">{t('See everything on the Peaches page →')}</Link></div></section>
  <section className="px-5 py-16 md:px-8"><div className="mx-auto flex max-w-[1280px] flex-col items-start justify-between gap-6 rounded-[28px] bg-dark-band px-7 py-9 text-dark-band-foreground md:flex-row md:items-center md:px-12 md:py-12"><div><span className="text-xs font-medium uppercase tracking-[.14em] text-gold">{t('Your next favorite frame')}</span><h2 className="mt-3 text-3xl font-semibold tracking-[-.04em] text-balance md:text-4xl">{t('A photo is all it takes.')}</h2></div><a href="#scenes" className="inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-5 py-3 text-sm font-medium text-primary-foreground transition hover:bg-primary-hover">{t('Choose a scene')}<ArrowRight className="size-4"/></a></div></section><Footer/></main>
}
function Filter({label,value,options,set,t}:{label:string;value:string;options:string[];set:(v:string)=>void;t:(k:string)=>string}) { return <div className="flex items-center gap-1 rounded-full border border-border bg-background p-1"><span className="px-2 text-xs text-muted-foreground">{label}</span>{options.map(o=><button key={o} aria-pressed={value===o} onClick={()=>set(o)} className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-full px-3.5 py-1.5 text-xs transition ${value===o?'bg-accent font-medium text-accent-foreground':'text-muted-foreground hover:text-foreground'}`}>{o==='All'||isNaN(Number(o))?t(o):`${o}s`}</button>)}</div> }
function Plan({name,cost,peachCount,desc,features,cta}:{name:string;cost:string;peachCount:string;desc:string;features:string[];cta:string}) { return <div className="flex flex-col rounded-[24px] border border-border bg-background p-6 md:p-7"><span className="text-sm font-medium">{name}</span><p className="mt-2 text-sm text-muted-foreground">{desc}</p><p className="mt-7 text-3xl font-semibold tracking-[-.05em]">{cost}</p><p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground"><PeachIcon className="size-4"/>{peachCount}</p><Link href="/peaches" className="mt-7 inline-flex min-h-11 items-center justify-center rounded-full bg-primary px-4 py-3 text-center text-sm font-medium text-primary-foreground hover:bg-primary-hover">{cta}</Link><ul className="mt-6 flex flex-col gap-3 border-t border-border pt-5 text-sm text-muted-foreground">{features.map(feature=><li key={feature} className="flex items-center gap-2"><Check className="size-4 text-primary"/>{feature}</li>)}</ul></div> }
