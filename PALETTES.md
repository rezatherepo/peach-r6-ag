# Peach Studio — 7 Sensual & Trustworthy Color Palettes

**Design Intent:** Reposition Peach Studio away from pastel AI-startup coral (`#e88969` / `#ff8a65`) and generic `#171614` vs `#e88969` dual-primary clashes toward an **intimate, expensive, editorial velvet-lounge** identity—unmistakably adult, discreet, and financially credible.

**Visual Swatch Sheet:**
- Interactive HTML sheet: `.shots/palettes.html` (`C:\Users\Laptop Ache\OpenUncensored\peach-r6-ag\.shots\palettes.html`)
- Rendered screenshot: `.shots/palettes.png` (`C:\Users\Laptop Ache\OpenUncensored\peach-r6-ag\.shots\palettes.png`)

---

## Baseline Failure Callout (Current Theme)

| Pair | Current Hexes | Measured WCAG Ratio | Requirement | Status |
| --- | --- | --- | --- | --- |
| Primary CTA text vs fill | `#FFFFFF` on `#E88969` | **2.56:1** | ≥ 4.5:1 | **FAIL** |
| Announcement bar text vs fill | `#FFFFFF` on `#FF8A65` | **2.31:1** | ≥ 4.5:1 | **FAIL** |
| Muted text vs secondary section | `#77736F` on `#F5F3EF` | **4.24:1** | ≥ 4.5:1 | **FAIL** |
| Muted text vs page background | `#77736F` on `#FAFAF8` | **4.499:1** | ≥ 4.5:1 | **FAIL** |
| Eyebrow ink vs secondary section | `#B65F42` on `#F5F3EF` | **4.03:1** | ≥ 4.5:1 | **FAIL** |
| Dual-primary collision | `--primary: #171614` vs hardcoded `#E88969` (×40) & `bg-foreground` (×26) | — | Single brand primary | **FAIL** |

---

## Palette Overview & Top Picks

| # | Name | Vibe & Trust Rationale | Primary Hex | CTA Ratio (`fg/pri`) | Link Ratio (`pri/bg`) | Muted (`muted/bg`) | Ink (`ink/bg`) | Best Use |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **1** | **Velvet Rouge** *(Pick #1 Light)* | Warm gallery linen + deep velvet-wine crimson & antique champagne gold — boudoir poise with editorial trust. | `#9E2A3B` | **7.27:1** | **6.97:1** | **6.02:1** | **17.52:1** | **Default Light Mode** |
| **2** | **Rosewood & Silk** | Silk alabaster + dusty rosewood-mahogany & burnished bronze — warm skin-flattering intimacy without fruit clichés. | `#8F3648` | **7.42:1** | **7.06:1** | **6.13:1** | **17.07:1** | Light creator/portrait mood |
| **3** | **Midnight Plum** | Cool porcelain + aubergine-plum & champagne brass — moody, nocturnal editorial distinction. | `#6D2C5E` | **9.54:1** | **9.15:1** | **6.16:1** | **17.65:1** | Light evening collections |
| **4** | **Burgundy Editorial** | Crisp ivory + vintage Bordeaux wine — fashion-house authority and maximum billing confidence. | `#7D1E2E` | **9.87:1** | **9.61:1** | **6.28:1** | **17.80:1** | High-trust / checkout focus |
| **5** | **Smoked Amber** | Cashmere cream + roasted cognac-amber — private whiskey-lounge warmth with zero coral overlap. | `#854316` | **7.35:1** | **6.99:1** | **6.17:1** | **17.04:1** | Light lounge / VIP drops |
| **6** | **Jade Lounge** | Pearl ivory + deep emerald-jade & antique gold — private members-club composure, zero red clichés. | `#185A4A` | **7.89:1** | **7.70:1** | **5.95:1** | **16.94:1** | Discreet non-red alternative |
| **7** | **Noir Champagne** *(Pick #1 Dark)* | Velvet-obsidian + smoked plum surfaces, luminous rose-champagne CTAs & gold — opulent after-hours mode. | `#E09EA8` | **8.71:1** | **8.78:1** | **8.39:1** | **16.79:1** | **Default Dark / After Hours** |

---

## Detailed Palettes & WCAG 2.1 Contrast Verification

### 1. Velvet Rouge *(Recommended Default Light Mode)*
**Vibe:** Warm gallery linen meets deep velvet-wine crimson and antique champagne gold — intimate, expensive, and unmistakably adult without sacrificing crisp checkout trust.  
**Best Use:** Default site-wide light mode.

| Role | Token | Hex | Description |
| --- | --- | --- | --- |
| Background | `--background` | `#FBF8F6` | Warm silk-linen canvas |
| Card / Surface | `--card` | `#FFFFFF` | Crisp elevated card surface |
| Secondary Surface | `--secondary` / `--muted` | `#F3ECEA` | Subtle warm taupe-rose section tint |
| Foreground (Ink) | `--foreground` | `#1A1113` | Deep espresso-noir ink |
| Muted Text | `--muted-foreground` | `#695C5F` | Smoked plum-taupe body & captions |
| Primary (CTA) | `--primary` | `#9E2A3B` | Velvet rouge crimson CTA & link accent |
| Primary Foreground | `--primary-foreground` | `#FFFDFC` | Warm porcelain white button label |
| Primary Hover | `--primary-hover` | `#84202F` | Deepened wine press/hover state |
| Accent Soft | `--accent` | `#F8E6E9` | Soft rosewater pill & badge fill |
| Accent Ink | `--accent-foreground` | `#872231` | High-contrast rouge eyebrow & badge text |
| Gold Accent | `--gold` | `#A88246` | Antique champagne gold (decorative/sparkles/icons) |
| Border | `--border` | `#E8DDDA` | Warm linen hairline divider |
| Input | `--input` | `#E2D4D0` | Defined form input border |
| Ring / Focus | `--ring` | `#9E2A3B` | Accessible focus outline |
| Destructive | `--destructive` | `#B42318` | Semantic error & delete action crimson |
| Dark Band | `--dark-band` | `#231317` | Velvet-noir bottom CTA band |

**WCAG Contrast Math (Velvet Rouge):**
| Check | Pair | Ratio | Threshold | Result |
| --- | --- | --- | --- | --- |
| `primary-foreground` vs `primary` | `#FFFDFC` on `#9E2A3B` | **7.27:1** | ≥ 4.5:1 | Pass (AAA) |
| `primary-foreground` vs `primary-hover` | `#FFFDFC` on `#84202F` | **9.29:1** | ≥ 4.5:1 | Pass (AAA) |
| `primary` vs `background` | `#9E2A3B` on `#FBF8F6` | **6.97:1** | ≥ 4.5:1 | Pass |
| `primary` vs `card` | `#9E2A3B` on `#FFFFFF` | **7.37:1** | ≥ 4.5:1 | Pass (AAA) |
| `muted-foreground` vs `background` | `#695C5F` on `#FBF8F6` | **6.02:1** | ≥ 4.5:1 | Pass |
| `muted-foreground` vs `secondary` | `#695C5F` on `#F3ECEA` | **5.46:1** | ≥ 4.5:1 | Pass |
| `accent-ink` vs `background` | `#872231` on `#FBF8F6` | **8.62:1** | ≥ 4.5:1 | Pass (AAA) |
| `accent-ink` vs `accent-soft` | `#872231` on `#F8E6E9` | **7.59:1** | ≥ 4.5:1 | Pass (AAA) |
| `ink` vs `background` | `#1A1113` on `#FBF8F6` | **17.52:1** | ≥ 12:1 | Pass |
| `destructive` vs `background` | `#B42318` on `#FBF8F6` | **6.22:1** | ≥ 4.5:1 | Pass |
| `gold` vs `background` / `card` | `#A88246` on `#FBF8F6` / `#FFF` | **3.34:1 / 3.53:1** | ≥ 3:1 UI only | **Decorative / ≥3:1 Icon & Sparkle only** (pair price numbers with `--foreground`) |
| Light text vs `dark-band` | `#FFFDFC` on `#231317` | **17.59:1** | ≥ 4.5:1 | Pass (AAA) |

---

### 2. Rosewood & Silk *(Light — Warm Boudoir Editorial)*
**Vibe:** Soft silk-alabaster with dusty rosewood-mahogany and burnished bronze — sensual, tactile warmth tailored to portraiture without feeling sugary or peachy.  
**Best Use:** Light editorial mode emphasizing warmth and portrait intimacy.

| Role | Hex | Description |
| --- | --- | --- |
| `background` / `card` / `secondary` | `#FAF7F5` / `#FFFFFF` / `#F2EBE8` | Silk alabaster, pure card, warm rose-stone band |
| `foreground` / `muted-foreground` | `#1C1315` / `#685A5D` | Cocoa-noir ink & warm taupe-plum secondary copy |
| `primary` / `primary-foreground` / `primary-hover` | `#8F3648` / `#FFFDFC` / `#772A3A` | Rosewood-mahogany CTA with porcelain label |
| `accent-soft` / `accent-ink` | `#F6E6E9` / `#7B2C3C` | Petal-veil pill fill & deep rosewood eyebrow ink |
| `gold` | `#9E7440` | Burnished bronze-gold (**Decorative / ≥3:1 UI & large display only**) |
| `border` / `input` / `ring` | `#E6DCD8` / `#DFD2CE` / `#8F3648` | Warm stone borders & rosewood focus ring |
| `destructive` / `dark-band` | `#B42318` / `#241518` | Semantic error crimson & deep mahogany footer band |

**WCAG Contrast Math (Rosewood & Silk):**
| Check | Ratio | Status |
| --- | --- | --- |
| `primary-foreground` vs `primary` / `primary-hover` | **7.42:1** / **9.51:1** | Pass (AAA) |
| `primary` vs `background` / `card` | **7.06:1** / **7.53:1** | Pass (AAA) |
| `muted-foreground` vs `background` / `secondary` | **6.13:1** / **5.55:1** | Pass |
| `accent-ink` vs `background` / `accent-soft` | **8.68:1** / **7.68:1** | Pass (AAA) |
| `ink` vs `background` | **17.07:1** | Pass (≥ 12:1) |
| `destructive` vs `background` | **6.16:1** | Pass |
| `gold` vs `background` / `card` | **3.92:1 / 4.18:1** | **Decorative / Large ≥ 3:1 only** (below 4.5:1 small text) |
| Light text vs `dark-band` | **17.32:1** | Pass (AAA) |

---

### 3. Midnight Plum *(Light — Moody Atelier)*
**Vibe:** Porcelain parchment anchored by velvety aubergine-plum and warm brass — seductive evening allure even in daylight, separating Peach Studio from generic wellness apps.  
**Best Use:** Light theme for curated night/boudoir collections or seasonal editorial refreshes.

| Role | Hex | Description |
| --- | --- | --- |
| `background` / `card` / `secondary` | `#FAF8FA` / `#FFFFFF` / `#F2ECF3` | Cool porcelain canvas & muted plum-mist sections |
| `foreground` / `muted-foreground` | `#181018` / `#665A68` | Plum-black ink & dusty amethyst-grey secondary text |
| `primary` / `primary-foreground` / `primary-hover` | `#6D2C5E` / `#FFFDFD` / `#58214B` | Deep aubergine-plum CTA & crisp porcelain label |
| `accent-soft` / `accent-ink` | `#F3E7F2` / `#5F2451` | Orchid-mist badge fill & dark plum eyebrow text |
| `gold` | `#A57E46` | Champagne brass (**Decorative / ≥3:1 UI & sparkles only**) |
| `border` / `input` / `ring` | `#E5DCE6` / `#DDD0DF` / `#6D2C5E` | Cool plum-tinted borders & focus ring |
| `destructive` / `dark-band` | `#B42318` / `#1F121D` | Semantic error crimson & deep aubergine dark band |

**WCAG Contrast Math (Midnight Plum):**
| Check | Ratio | Status |
| --- | --- | --- |
| `primary-foreground` vs `primary` / `primary-hover` | **9.54:1** / **11.95:1** | Pass (AAA) |
| `primary` vs `background` / `card` | **9.15:1** / **9.67:1** | Pass (AAA) |
| `muted-foreground` vs `background` / `secondary` | **6.16:1** / **5.60:1** | Pass |
| `accent-ink` vs `background` / `accent-soft` | **10.70:1** / **9.43:1** | Pass (AAA) |
| `ink` vs `background` | **17.65:1** | Pass (≥ 12:1) |
| `destructive` vs `background` | **6.22:1** | Pass |
| `gold` vs `background` / `card` | **3.50:1 / 3.70:1** | **Decorative / ≥3:1 UI only** |
| Light text vs `dark-band` | **17.81:1** | Pass (AAA) |

---

### 4. Burgundy Editorial *(Light — High-Trust Luxury)*
**Vibe:** Gallery ivory paired with vintage Bordeaux wine and brushed gold — delivers luxury fashion-house authority and maximum confidence around billing and 18+ privacy.  
**Best Use:** Light mode optimized for conversion, subscriptions, and payment credibility.

| Role | Hex | Description |
| --- | --- | --- |
| `background` / `card` / `secondary` | `#FCFAF7` / `#FFFFFF` / `#F3EEE9` | Gallery ivory canvas & parchment section band |
| `foreground` / `muted-foreground` | `#171213` / `#655B5D` | Charcoal-bordeaux ink & warm slate-taupe body |
| `primary` / `primary-foreground` / `primary-hover` | `#7D1E2E` / `#FFFDFC` / `#651523` | Deep Bordeaux wine CTA & ivory button text |
| `accent-soft` / `accent-ink` | `#F7E6E9` / `#6E1927` | Soft claret pill fill & vintage wine eyebrow ink |
| `gold` | `#9C783C` | Brushed vintage gold (**Decorative / ≥3:1 UI & large display only**) |
| `border` / `input` / `ring` | `#E7DFD8` / `#DFD5CC` / `#7D1E2E` | Warm limestone borders & Bordeaux focus ring |
| `destructive` / `dark-band` | `#B42318` / `#1E1114` | Semantic error crimson & deep wine-noir dark band |

**WCAG Contrast Math (Burgundy Editorial):**
| Check | Ratio | Status |
| --- | --- | --- |
| `primary-foreground` vs `primary` / `primary-hover` | **9.87:1** / **12.29:1** | Pass (AAA) |
| `primary` vs `background` / `card` | **9.61:1** / **10.01:1** | Pass (AAA) |
| `muted-foreground` vs `background` / `secondary` | **6.28:1** / **5.68:1** | Pass |
| `accent-ink` vs `background` / `accent-soft` | **11.01:1** / **9.53:1** | Pass (AAA) |
| `ink` vs `background` | **17.80:1** | Pass (≥ 12:1) |
| `destructive` vs `background` | **6.31:1** | Pass |
| `gold` vs `background` / `card` | **3.90:1 / 4.07:1** | **Decorative / ≥3:1 UI only** |
| Light text vs `dark-band` | **18.08:1** | Pass (AAA) |

---

### 5. Smoked Amber *(Light — Warm Velvet Lounge)*
**Vibe:** Warm cashmere cream paired with roasted cognac-amber and espresso ink — evocative speakeasy lounge richness with zero peach/coral similarity.  
**Best Use:** Light mode for warm golden-hour branding or VIP seasonal promos.

| Role | Hex | Description |
| --- | --- | --- |
| `background` / `card` / `secondary` | `#FAF7F2` / `#FFFFFF` / `#F2ECE2` | Cashmere cream canvas & warm sand sections |
| `foreground` / `muted-foreground` | `#1B140F` / `#665B52` | Dark espresso ink & smoked umber body text |
| `primary` / `primary-foreground` / `primary-hover` | `#854316` / `#FFFDF9` / `#6D3510` | Roasted cognac-amber CTA & warm cream text |
| `accent-soft` / `accent-ink` | `#F6EADF` / `#743912` | Honeyed linen badge fill & deep cognac eyebrow ink |
| `gold` | `#9E7328` | Honey champagne gold (**Decorative / ≥3:1 UI & large display only**) |
| `border` / `input` / `ring` | `#E6DDD0` / `#DDD2C2` / `#854316` | Sand-linen borders & cognac focus ring |
| `destructive` / `dark-band` | `#B42318` / `#241810` | Semantic error crimson & roasted espresso dark band |

**WCAG Contrast Math (Smoked Amber):**
| Check | Ratio | Status |
| --- | --- | --- |
| `primary-foreground` vs `primary` / `primary-hover` | **7.35:1** / **9.54:1** | Pass (AAA) |
| `primary` vs `background` / `card` | **6.99:1** / **7.47:1** | Pass (AAA) |
| `muted-foreground` vs `background` / `secondary` | **6.17:1** / **5.61:1** | Pass |
| `accent-ink` vs `background` / `accent-soft` | **8.41:1** / **7.60:1** | Pass (AAA) |
| `ink` vs `background` | **17.04:1** | Pass (≥ 12:1) |
| `destructive` vs `background` | **6.15:1** | Pass |
| `gold` vs `background` / `card` | **3.98:1 / 4.25:1** | **Decorative / ≥3:1 UI only** |
| Light text vs `dark-band` | **17.07:1** | Pass (AAA) |

---

### 6. Jade Lounge *(Light — Private Members Club)*
**Vibe:** Pearl-ivory canvas paired with deep emerald-jade and antique gold — composed, discreet, and anti-cliché luxury for users who want zero red/pink tropes.  
**Best Use:** Light non-red alternative or discreet daytime studio theme.

| Role | Hex | Description |
| --- | --- | --- |
| `background` / `card` / `secondary` | `#F8FAF8` / `#FFFFFF` / `#ECF2EE` | Pearl-ivory canvas & pale celadon section band |
| `foreground` / `muted-foreground` | `#101A17` / `#54645F` | Deep forest-obsidian ink & sage-slate muted text |
| `primary` / `primary-foreground` / `primary-hover` | `#185A4A` / `#FAFDFB` / `#11473A` | Deep emerald-jade CTA & pearl-white button text |
| `accent-soft` / `accent-ink` | `#E3F0EB` / `#134C3E` | Celadon mist pill fill & deep jade eyebrow ink |
| `gold` | `#A37F42` | Antique champagne gold (**Decorative / ≥3:1 UI & sparkles only**) |
| `border` / `input` / `ring` | `#DAE4DF` / `#CEDBD4` / `#185A4A` | Soft celadon borders & emerald focus ring |
| `destructive` / `dark-band` | `#B42318` / `#10211C` | Semantic error crimson & deep velvet-emerald band |

**WCAG Contrast Math (Jade Lounge):**
| Check | Ratio | Status |
| --- | --- | --- |
| `primary-foreground` vs `primary` / `primary-hover` | **7.89:1** / **10.33:1** | Pass (AAA) |
| `primary` vs `background` / `card` | **7.70:1** / **8.08:1** | Pass (AAA) |
| `muted-foreground` vs `background` / `secondary` | **5.95:1** / **5.50:1** | Pass |
| `accent-ink` vs `background` / `accent-soft` | **9.40:1** / **8.41:1** | Pass (AAA) |
| `ink` vs `background` | **16.94:1** | Pass (≥ 12:1) |
| `destructive` vs `background` | **6.27:1** | Pass |
| `gold` vs `background` / `card` | **3.53:1 / 3.70:1** | **Decorative / ≥3:1 UI only** |
| Light text vs `dark-band` | **16.48:1** | Pass (AAA) |

---

### 7. Noir Champagne *(Recommended Dark "After Hours" Mode)*
**Vibe:** Velvet-obsidian canvas (`#120E11`), smoked plum-charcoal cards (`#1C161A`), luminous rose-champagne CTAs (`#E09EA8` with `#160E12` obsidian ink), and champagne gold (`#D8B679`) — intimate, decadent, and discreet for evening sessions. Pairs seamlessly as the dark counterpart to **Velvet Rouge**.  
**Best Use:** Default dark mode / "After Hours" theme toggle.

| Role | Token | Hex | Description |
| --- | --- | --- | --- |
| Background | `--background` | `#120E11` | Deep velvet-obsidian canvas (not `#000000`) |
| Card / Surface | `--card` | `#1C161A` | Smoked plum-charcoal card surface |
| Secondary Surface | `--secondary` / `--muted` | `#261E23` | Lifted velvet-plum surface for pills & sections |
| Foreground (Ink) | `--foreground` | `#F5EFEA` | Warm silk-ivory primary text |
| Muted Text | `--muted-foreground` | `#B6A8AE` | Cashmere-ash secondary text & captions |
| Primary (CTA) | `--primary` | `#E09EA8` | Luminous rose-champagne CTA & link accent |
| Primary Foreground | `--primary-foreground` | `#160E12` | Deep obsidian-plum label on luminous CTA |
| Primary Hover | `--primary-hover` | `#EBB3BC` | Brightened silk-champagne hover state |
| Accent Soft | `--accent` | `#331F28` | Deep merlot-plum pill & badge background |
| Accent Ink | `--accent-foreground` | `#F0BAC4` | Soft rose-silk eyebrow & pill text |
| Gold Accent | `--gold` | `#D8B679` | Champagne gold (**Text-safe ≥ 4.5:1 AND decorative**) |
| Border | `--border` | `#33282E` | Subtle plum-charcoal hairline border |
| Input | `--input` | `#3B2E35` | Clear input boundary on dark cards |
| Ring / Focus | `--ring` | `#E09EA8` | High-visibility luminous rose-champagne ring |
| Destructive | `--destructive` | `#F07167` | Coral-crimson alert legible on dark surfaces |
| Dark Band | `--dark-band` | `#22171D` | Elevated velvet-wine spotlight callout surface |

**WCAG Contrast Math (Noir Champagne):**
| Check | Pair | Ratio | Threshold | Result |
| --- | --- | --- | --- | --- |
| `primary-foreground` vs `primary` | `#160E12` on `#E09EA8` | **8.71:1** | ≥ 4.5:1 | Pass (AAA) |
| `primary-foreground` vs `primary-hover` | `#160E12` on `#EBB3BC` | **10.59:1** | ≥ 4.5:1 | Pass (AAA) |
| `primary` vs `background` | `#E09EA8` on `#120E11` | **8.78:1** | ≥ 4.5:1 | Pass (AAA) |
| `primary` vs `card` | `#E09EA8` on `#1C161A` | **8.16:1** | ≥ 4.5:1 | Pass (AAA) |
| `muted-foreground` vs `background` | `#B6A8AE` on `#120E11` | **8.39:1** | ≥ 4.5:1 | Pass (AAA) |
| `muted-foreground` vs `secondary` | `#B6A8AE` on `#261E23` | **7.12:1** | ≥ 4.5:1 | Pass (AAA) |
| `accent-ink` vs `background` | `#F0BAC4` on `#120E11` | **11.42:1** | ≥ 4.5:1 | Pass (AAA) |
| `accent-ink` vs `accent-soft` | `#F0BAC4` on `#331F28` | **9.16:1** | ≥ 4.5:1 | Pass (AAA) |
| `ink` vs `background` | `#F5EFEA` on `#120E11` | **16.79:1** | ≥ 12:1 | Pass |
| `gold` vs `background` / `card` | `#D8B679` on `#120E11` / `#1C161A` | **9.93:1 / 9.23:1** | ≥ 4.5:1 | **Text-safe (AAA) + Decorative** |
| `destructive` vs `background` | `#F07167` on `#120E11` | **6.62:1** | ≥ 4.5:1 | Pass |
| `ink` vs `dark-band` | `#F5EFEA` on `#22171D` | **15.24:1** | ≥ 4.5:1 | Pass (AAA) |

---

## Final Recommendation & Exact `app/globals.css` Blocks

- **#1 Recommended Default Light:** **Velvet Rouge** (`#9E2A3B` primary on `#FBF8F6`)
- **#1 Recommended Dark ("After Hours"):** **Noir Champagne** (`#E09EA8` primary + `#D8B679` champagne gold on `#120E11`)

### Exact `app/globals.css` (Default Light `:root` + Dark `.dark` Mode)

```css
@import 'tailwindcss';
@import 'tw-animate-css';
@import 'shadcn/tailwind.css';

@custom-variant dark (&:is(.dark *));

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-card: var(--card);
  --color-card-foreground: var(--card-foreground);
  --color-popover: var(--popover);
  --color-popover-foreground: var(--popover-foreground);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-primary-hover: var(--primary-hover);
  --color-secondary: var(--secondary);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-accent: var(--accent);
  --color-accent-foreground: var(--accent-foreground);
  --color-gold: var(--gold);
  --color-dark-band: var(--dark-band);
  --color-dark-band-foreground: var(--dark-band-foreground);
  --color-destructive: var(--destructive);
  --color-destructive-foreground: var(--destructive-foreground);
  --color-success: var(--success);
  --color-success-soft: var(--success-soft);
  --color-success-foreground: var(--success-foreground);
  --color-warning: var(--warning);
  --color-warning-soft: var(--warning-soft);
  --color-info: var(--info);
  --color-info-soft: var(--info-soft);
  --color-border: var(--border);
  --color-input: var(--input);
  --color-ring: var(--ring);
  --font-sans: var(--font-geist-sans);
  --font-mono: var(--font-geist-mono);
  --radius-sm: calc(var(--radius) * .6);
  --radius-md: calc(var(--radius) * .8);
  --radius-lg: var(--radius);
  --radius-xl: calc(var(--radius) * 1.4);
  --radius-2xl: calc(var(--radius) * 1.8);
}

/* Default Light: 1. Velvet Rouge */
:root {
  color-scheme: light;
  --background: #FBF8F6;
  --foreground: #1A1113;
  --card: #FFFFFF;
  --card-foreground: #1A1113;
  --popover: #FFFFFF;
  --popover-foreground: #1A1113;
  --primary: #9E2A3B;
  --primary-foreground: #FFFDFC;
  --primary-hover: #84202F;
  --secondary: #F3ECEA;
  --secondary-foreground: #2A1D20;
  --muted: #F3ECEA;
  --muted-foreground: #695C5F;
  --accent: #F8E6E9;
  --accent-foreground: #872231;
  --gold: #A88246;
  --dark-band: #231317;
  --dark-band-foreground: #FFFDFC;
  --destructive: #B42318;
  --destructive-foreground: #FFFDFC;
  --success: #246B49;
  --success-soft: #E8F3ED;
  --success-foreground: #1A4E35;
  --warning: #9A5B13;
  --warning-soft: #FBF1E3;
  --info: #2C5282;
  --info-soft: #EAF1FA;
  --border: #E8DDDA;
  --input: #E2D4D0;
  --ring: #9E2A3B;
  --radius: .8rem;
}

/* Dark "After Hours" Mode: 7. Noir Champagne */
.dark {
  color-scheme: dark;
  --background: #120E11;
  --foreground: #F5EFEA;
  --card: #1C161A;
  --card-foreground: #F5EFEA;
  --popover: #1C161A;
  --popover-foreground: #F5EFEA;
  --primary: #E09EA8;
  --primary-foreground: #160E12;
  --primary-hover: #EBB3BC;
  --secondary: #261E23;
  --secondary-foreground: #EFE5E8;
  --muted: #261E23;
  --muted-foreground: #B6A8AE;
  --accent: #331F28;
  --accent-foreground: #F0BAC4;
  --gold: #D8B679;
  --dark-band: #22171D;
  --dark-band-foreground: #F5EFEA;
  --destructive: #F07167;
  --destructive-foreground: #160E12;
  --success: #68C494;
  --success-soft: #172B21;
  --success-foreground: #9FE0BE;
  --warning: #E5B567;
  --warning-soft: #2D2313;
  --info: #7EB3E6;
  --info-soft: #162433;
  --border: #33282E;
  --input: #3B2E35;
  --ring: #E09EA8;
}

/* Standalone Dark :root block (if shipping After Hours as default dark root) */
/* :root { ... copy .dark tokens above ... } */

* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  *, *::before, *::after { animation-duration: .01ms !important; animation-iteration-count: 1 !important; scroll-behavior: auto !important; transition-duration: .01ms !important; }
}
body { @apply bg-background text-foreground font-sans antialiased; }
body.peach-announcement-visible header { top: 36px; }
body.peach-install-visible { padding-bottom: 7rem; }
@media (max-width: 640px) { body.peach-announcement-visible header { top: 42px; } }
button, a, summary, select { -webkit-tap-highlight-color: transparent; }
::selection { background: color-mix(in srgb, var(--primary) 24%, transparent); color: var(--foreground); }
:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
```

*(Note: to use Noir Champagne as a standalone dark `:root` theme rather than `.dark`, swap the `:root` block with the `.dark` variables above and update `viewport.colorScheme` in `app/layout.tsx` to `'dark'` and `themeColor` to `'#120E11'` or `'#9E2A3B'` for Velvet Rouge.)*

---

## Sed-Style Hardcoded Hex → Semantic Token Mapping Table

| Old Hardcoded Pattern | Count Found | New Semantic Token / Class | Scope & Notes |
| --- | --- | --- | --- |
| `bg-[#e88969]` | 40 (`#e88969` total) | `bg-primary text-primary-foreground` | Primary CTAs, Try free badge, unread dots, progress fill |
| `border-[#e88969]` / `hover:border-[#e88969]` | (part of 40) | `border-primary` / `hover:border-primary` | Active quality cards, top-up packs, Freeform banner |
| `accent-[#e88969]` | (part of 40) | `accent-primary` | Checkboxes and length range slider (also add to `/jobs/[id]`) |
| `hover:bg-[#d97858]` | 8 | `hover:bg-primary-hover` | Hover state for primary CTAs |
| `text-[#bd684b]` | 8 | `text-primary` | Hero `"Your scene."`, checkmarks, shield icons, Create metadata |
| `text-[#b65f42]` | 6 | `text-accent-foreground` | Section eyebrows (`SectionHeading`, `ContentPage`, tour header, `/peaches`, `/invite`) |
| `bg-[#ff8a65]` / `#ff8a65` | 5 (+1 `::selection`, +2 metadata) | `bg-primary text-primary-foreground` (or `bg-dark-band text-dark-band-foreground` for announcement) | Brand dot, announcement bar, `--ring`, `themeColor` |
| `bg-[#fff0e9]` / `bg-[#fff5f0]` / `bg-[#fff6f1]` / `bg-[#fff8f4]` / `bg-[#fff9f6]` | 9 + 2 + 3 + 1 + 1 | `bg-accent` | Soft pills, step icons, active filters, selected option surface, unread notice tint |
| `text-[#9b5842]` / `text-[#9c563f]` / `text-[#87523f]` / `text-[#a85c41]` / `text-[#a8583f]` / `text-[#7d5240]` | 5 + 1 + 2 + 1 + 1 + 2 | `text-accent-foreground` (or `text-primary` for links) | Pill/badge labels, AgeGate `18+`, avatar initials, `Open render →` |
| `bg-[#eed8cb]` / `bg-[#f3b69d]/35` / `border-[#e7b3a0]` / `border-[#e5ad9a]` / `border-[#f0c6b5]` | 2 + 1 + 1 + 1 + 1 | `bg-accent` / `bg-foreground/45` / `border-primary/25` | Avatar fill, AgeGate backdrop, promo & badge borders |
| `bg-[#ed8f70]` | 2 | `bg-primary` | Notification bell unread indicator & unread list dot |
| `text-[#f3b39a]` | 1 | `text-gold` (or `text-primary`) | Eyebrow inside dark CTA band |
| `bg-[#282321]` | 1 | `bg-dark-band text-dark-band-foreground` | Homepage bottom dark CTA band |
| `bg-[#f5f3ef]` / `bg-[#f8f6f2]` | 2 + 1 | `bg-secondary` / `bg-muted` | Alternating homepage bands & Create privacy callout |
| `bg-[#edf4ec]` / `bg-[#edf3ea]` / `text-[#526b4e]` / `text-[#65836a]` / `text-[#738e72]` | 1 + 1 + 1 + 1 + 1 | `bg-success-soft text-success-foreground` / `text-success` | `"Clean 1080p unlocked"`, invite status, face-detected & admin status check |
| `bg-foreground text-background` (non-toast buttons) | 26 (15 lines) | `variant="outline"` (`border-border bg-card text-foreground`) or `bg-accent text-accent-foreground` for active tabs | Segmented toggles (`Monthly/Annual`, `Video/Photo`), `Manage plan`, `Connect`, `Library` filter tabs; keep `bg-foreground` for toasts only |
| `text-[#77736f]` (`--muted-foreground`) | Token | `text-muted-foreground` (`#695C5F` light / `#B6A8AE` dark) | Raises contrast from failing `4.24–4.50:1` to `5.46–8.39:1` |
