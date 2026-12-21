export type Scene = {
  id: string
  slug: string
  title: string
  tagline: string
  description: string
  categories: string[]
  durationSeconds: 8 | 15
  cast: 'Solo' | 'Duo' | 'Trio'
  referenceCount: 1 | 2 | 3
  requiredPlan: 'Starter' | 'Studio'
  isNew: boolean
  isTryFree: boolean
  popularity: number
  tint: { from: string; to: string; accent: string }
}

const titles = [
  ['Last light','A little golden-hour magic.','POV','Solo'],['Soft focus','A portrait, beautifully considered.','Close-up','Solo'],['After hours','The city has its own kind of light.','Night','Solo'],['Slow morning','Unhurried, and entirely yours.','Slow','Solo'],
  ['Somewhere together','A shared moment in warm light.','Standing','Duo'],['The study','Modern, minimal, unmistakably you.','Goth','Solo'],['Blue hour','A softer side of the night.','Night','Solo'],['First things','The day begins with you.','POV','Solo'],
  ['Open sky','Room to be exactly yourself.','Slow','Solo'],['In motion','A portrait that never sits still.','Intense','Solo'],['Passing through','Main character, no audition needed.','Standing','Solo'],['Coffee for two','The small rituals are the big ones.','Holiday','Duo'],
  ['The long way home','Take the scenic route.','POV','Solo'],['In good company','A little closer to the people you love.','Close-up','Duo'],['Neon quiet','A little color after the rush.','E-girl','Solo'],['Barefoot Sunday','Nothing on the calendar but this.','Slow','Solo'],
  ['Velvet evening','A softer kind of drama.','Goth','Solo'],['Golden ritual','A moment in warm light.','Holiday','Solo'],['Little wonder','The world, just a little brighter.','Close-up','Solo'],['Night bloom','Made for after dark.','Night','Solo'],
  ['A good feeling','Ease into your own story.','POV','Solo'],['Two of a kind','A moment made to share.','Standing','Duo'],['Electric heart','Let the night find you.','E-girl','Solo'],['Still here','A little pause in the rush.','Slow','Solo'],
  ['The softest scene','Light, close, and unmistakably yours.','Close-up','Solo'],['Winter glow','A little warmth for the cold days.','Holiday','Solo'],['Dark romance','A cinematic turn after sunset.','Goth','Solo'],['First snow','A bright little holiday moment.','Holiday','Duo'],
  ['City in motion','Find your rhythm in the crowd.','Intense','Solo'],['Golden company','Bring your favorite person along.','POV','Duo'],['Main character','Your close-up, your rules.','E-girl','Solo'],['At the edge','A little more night, a little less noise.','Night','Solo'],
  ['After the rain','The city looks different now.','Standing','Solo'],['Sunday feeling','Keep the whole day to yourself.','Slow','Solo'],['Close enough','The details are the whole story.','Close-up','Solo'],['Holiday at home','The best plans are the small ones.','Holiday','Trio'],
  ['Night drive','A long road and a favorite song.','Night','Solo'],['Together, always','One shared moment to keep.','Intense','Trio'],['Soft rebellion','A little color, a lot of character.','E-girl','Solo'],['Quiet confidence','A scene that makes room for you.','Standing','Solo'],
  ['Peach season','A warm little daydream.','Holiday','Solo'],['Somewhere blue','Let the evening take its time.','Goth','Solo'],['A closer look','The light finds its way in.','Close-up','Solo'],['Good company','A memory in the making.','POV','Trio'],
  ['Take your time','A slower scene for a softer day.','Slow','Solo'],['Neon daydream','A bright thought after dark.','E-girl','Solo'],['The last dance','Make a moment of the ordinary.','Intense','Duo'],['Morning, again','Another day, another little beginning.','Standing','Solo'],
]
const categoryCycle = ['POV','Solo','Duo','Trio','You in it','Close-up','Standing','Slow','Intense','Goth','E-girl','Holiday','Night']
const secondaryPool = categoryCycle.filter(item => item !== 'Solo' && item !== 'Duo' && item !== 'Trio')
export const categories = ['All','Try free','New',...categoryCycle]
export const scenes: Scene[] = titles.map(([title, tagline, tag, cast], index) => {
  const hue = (index * 31 + 18) % 360
  const durationSeconds = index % 3 === 0 || cast !== 'Solo' ? 15 : 8
  const actualCast = cast as Scene['cast']
  const isTryFree = index === 1
  const secondary = secondaryPool[index % secondaryPool.length]
  const categories = [tag]
  if (!categories.includes(secondary)) categories.push(secondary)
  return {
    id: title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,''),
    slug: title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,''),
    title, tagline, description: `${tagline} Thoughtfully framed with natural movement and an original, cinematic atmosphere.`, categories,
    durationSeconds: durationSeconds as 8 | 15, cast: actualCast, referenceCount: actualCast === 'Solo' ? 1 : actualCast === 'Duo' ? 2 : 3,
    requiredPlan: durationSeconds === 15 ? 'Studio' : 'Starter', isNew: index < 8, isTryFree,
    popularity: 100 - index, tint: { from: `hsl(${hue} 34% 65%)`, to: `hsl(${(hue + 36) % 360} 52% 82%)`, accent: `hsl(${(hue + 338) % 360} 44% 54%)` },
  }
})
export function findSceneOrNull(id: string) { return scenes.find(scene => scene.id === id || scene.slug === id) }
export function findScene(id: string) { return findSceneOrNull(id) ?? scenes[0] }
