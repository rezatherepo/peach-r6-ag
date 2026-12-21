'use client'
import { useEffect } from 'react'
import { ContentPage } from '@/components/peach-ui'
const slugify = (question: string) => question.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const answers = [
 ['How are my photos used?','Photos are used to prepare the personalized render you request. This demo describes the intended experience; it does not upload images to a rendering service.'],
 ['What photos can I upload?','Only upload clear photos of adults who have explicitly given you permission to use them. You must be 18 or older to use Peach Studio.'],
 ['How long does a render take?','Most renders are expected to finish in about two minutes. Render times vary with demand and scene complexity.'],
 ['What formats do you support?','Use a clear JPG, PNG, or WebP image. Finished videos are MP4 with original audio.'],
 ['What are Peaches?','Peaches are the demo balance used to show scene prices. An 8-second 720p preview is 200 Peaches; clean 1080p costs 400.'],
 ['What if a render fails?','Failed renders should return the Peaches charged for that render. In this demo, the progress and dashboard screens illustrate that flow.'],
 ['Can I delete my photos and renders?','You can remove a selected photo before starting a render. The full deletion controls are part of the planned product experience, not connected in this demo.'],
 ['Do I need permission from everyone pictured?','Yes. Everyone in a photo must be an adult and must have given permission for their likeness to be used. Do not upload someone else’s photo without consent.'],
]
export default function FAQPage(){
 useEffect(()=>{
  const openHash=()=>{
   const id=window.location.hash.slice(1)
   if(!id)return
   const el=document.getElementById(id)
   if(el instanceof HTMLDetailsElement){el.open=true;el.scrollIntoView({behavior:'smooth',block:'start'})}
  }
  openHash()
  window.addEventListener('hashchange',openHash)
  return()=>window.removeEventListener('hashchange',openHash)
 },[])
 return <ContentPage title="Frequently asked questions" eyebrow="Help & safety"><div className="flex flex-col gap-2">{answers.map(([question,answer])=>{const id=slugify(question);return <details key={id} id={id} className="group scroll-mt-24 border-b border-border py-2"><summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 py-2 font-medium text-foreground">{question}<span aria-hidden="true" className="text-xl text-muted-foreground transition group-open:rotate-45">+</span></summary><p className="mt-2 pb-2 pr-8">{answer}</p></details>})}</div></ContentPage>
}
