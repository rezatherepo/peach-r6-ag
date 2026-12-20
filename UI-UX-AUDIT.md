# Peach Studio — UI/UX Audit Report

**Target App:** Peach Studio (`peach-studio-round-6-fixes.zip`, Next.js 16.4.6 App Router, Tailwind v4, shadcn/Base UI)  
**Audit Method:** Live local runtime at `http://localhost:3110` via headless Chrome across all 20 valid routes (Desktop `1280×900` and Mobile `390×844` @ 2× DPR touch), first-visit overlay states, interactive popovers/menus, signed-out states, live DOM geometry/contrast measurement, and source code inspection.  
**Screenshot Evidence Directory:** `.shots/` (`C:\Users\Laptop Ache\OpenUncensored\peach-r6-ag\.shots\`)

---

## Executive Measurement Summary (Live DOM Audit on `/`)

| Audit Metric | Age Gate Active (`1280×900`) | Home Desktop (`1280×900`) | Home Mobile (`390×844`) |
| --- | --- | --- | --- |
| Total visible interactive elements | 96 | 89 | 87 |
| Interactive targets `< 44px` (width or height) | **59** (61.5%) | **53** (59.6%) | **51** (58.6%) |
| Interactive targets `< 24px` (WCAG 2.2 AA fail) | **25** | **23** | **20** |
| Total visible text nodes | 223 | 214 | 208 |
| Text elements `< 12px` | **34** (`17` @ `10px`, `17` @ `11px`) | **34** (`17` @ `10px`, `17` @ `11px`) | **34** (`17` @ `10px`, `17` @ `11px`) |
| WCAG 2.1 AA contrast failures (solid backgrounds) | **125** | **119** | **116** |
| Gradient-backed text nodes (`linear-gradient`) | 16 | 16 | 16 |
| Horizontal overflow (`scrollWidth > innerWidth`) | No (`1280`) | No (`1280`) | No (`390` across all 20 routes) |

### Key Measured WCAG Contrast Failures (Exact Luminance Ratios)
- `#ffffff` on `#ff8a65` (Announcement bar in `GrowthOverlays`): **2.31:1** (requires 4.5:1 — **FAIL**).
- `#ffffff` on `#e88969` (Every primary CTA button across `/`, `/scenes/[slug]`, `/create/*`, `/peaches`, `/signin`, `/signup`, `AgeGate`, tour, install): **2.56:1** (requires 4.5:1 — **FAIL**, 7 instances on `/`).
- `#ffffff` on `#d97858` (Primary CTA hover state): **3.10:1** (requires 4.5:1 — **FAIL**).
- `#ffffff` on `bg-muted-foreground/40` (`#c9c7c6` over `#ffffff` card — disabled CTA on `/create/*`): **1.68:1** (**FAIL**).
- `#bd684b` on `#fafaf8` (`Create` metadata line `Close-up · Solo · 8 seconds` at `12px`): **3.83:1** (**FAIL**; large hero headline `"Your scene."` passes large-text 3:1).
- `#b65f42` on `#f5f3ef` (Section eyebrows `THE SCENE LIBRARY`, `CLEAR AND SIMPLE` at `11px`): **4.03:1** (**FAIL**); on `#fafaf8` (`SIMPLE BY DESIGN` at `11px`): **4.27:1** (**FAIL**).
- `#77736f` (`--muted-foreground`) on `#f5f3ef` (27 elements in `#scenes` & `#pricing` bands): **4.24:1** (**FAIL**).
- `#77736f` (`--muted-foreground`) on `#fafaf8` (68 elements on desktop `/`, 65 on mobile `/`): **4.499:1** (rounds to `4.50`, mathematically short of `4.5:1`).
- `#ffffff` badges (`15s`, `8s`, `2 photos`) using `bg-black/20` over pastel `VideoPlaceholder` gradients (14 elements on `/`): flagged at **1.11:1** against the underlying `#f5f3ef` band fallback and visually low-contrast over bright mint/lime gradients.

### Codebase Tokenization Audit (Raw Hexes vs. Semantic Tokens)
`app/globals.css` defines `--primary: #171614` (ink black), `--muted-foreground: #77736f`, `--accent: #fff0e9`, `--accent-foreground: #9a5238`, and `--ring: #ff8a65`. However, the UI almost completely bypasses `--primary` in favor of hardcoded coral/salmon hexes while simultaneously styling structural CTAs and toggles with `bg-foreground`:

| Hardcoded Color / Class | Occurrences (`app/`, `components/`, `lib/`) | Role Collision |
| --- | --- | --- |
| `#e88969` | **40** | Primary CTA fill, active borders, checkboxes, range slider, links |
| `#fff0e9` | **9** | Soft pills, step icon wells, filter active background, badges |
| `#d97858` | **8** | Primary CTA hover fill |
| `#bd684b` | **8** | Hero `"Your scene."`, checkmarks, shield icons, step metadata |
| `#b65f42` | **6** | Eyebrow labels across sections and modals |
| `#ff8a65` (+ `#ff8a6540` & `#FF8A65`) | **5** + 1 CSS + 2 config (`layout.tsx`, `manifest.webmanifest`) | Brand mark, announcement bar, `--ring`, `::selection`, `themeColor` |
| `#9b5842` | **5** | Active filter pill text, category badges, invite icon |
| `#fff6f1` / `#fff5f0` / `#fff8f4` / `#fff9f6` | **3 / 2 / 1 / 1** | Selected option fill, unread notice highlight, flash card, hover fill |
| `bg-foreground` | **26** across 15 lines (`app/` + `components/`) | Used as button/toggle fill (`Manage plan`, `Monthly/Annual`, `Connect`, `Save`, `Library` filters, `Video/Photo`, toasts) |
| `bg-primary` | **8** (only inside `components/ui/*` primitives) | Renders `#171614` ink on `Progress` bar while buttons render `#e88969` salmon |

---

## Top 5 UI/UX Sections to Fix (Ranked by Conversion & Trust Impact)

### 1. Brand Color Tokenization, Primary CTA Contrast & Dual-Primary Collision
- **Routes:** Global (every route — most damaging on `/` Hero & Pricing, `/peaches` Balance & Checkout, `/create/[sceneId]`, `/create/freeform`, `/signin`, `/signup`, `AgeGate`, `GrowthOverlays`)
- **Files & Line Refs:**
  - `app/globals.css#L35-L70`
  - `app/layout.tsx#L24-L30` and `public/manifest.webmanifest#L9`
  - `components/peach-ui.tsx#L13-L49`
  - `components/growth-overlays.tsx#L80-L85`
  - `app/page.tsx#L39-L46`
  - `app/peaches/page.tsx#L13`
  - `app/create/[sceneId]/page.tsx#L24`
  - `app/create/freeform/page.tsx#L28`
- **What's Wrong (Observed Evidence):**
  1. **Every primary conversion button fails WCAG AA:** White text on `#e88969` measures **2.56:1** across `Browse scenes`, `I'm 18 or older — Enter studio`, `See plan`, `Create with this scene`, `Generate video`, `Pay $29.99`, and `Send sign-in code` (`desktop-home.png`, `00-age-gate-desktop.png`, `state-peaches-checkout-desktop.png`, `desktop-signin.png`). The announcement banner (`#fff` on `#ff8a65`) drops even lower to **2.31:1** (`02-announcement-install-desktop.png`).
  2. **Competing dual-primary hierarchy on the same screens:** On `/peaches` (`desktop-peaches.png`, `mobile-peaches.png`), `Claim` (`#e88969`), `Manage plan` (`bg-foreground` `#171614`), `Monthly/Annual` (`bg-foreground`), and `Switch to Studio` (outline) compete visually inside the first fold — making the black ink `Manage plan` button look stronger and more credible than the salmon `Claim` and `Pay $29.99` CTAs. The same clash repeats on `/account` (`Connect` & `Save` in `bg-foreground` vs coral checkboxes), `/create/freeform` (`Video/Photo` in `bg-foreground` vs `#e88969` `Generate`), and `/jobs/render-4820` (`bg-primary` `#171614` progress bar alongside an unstyled OS-blue `#0075ff` checkbox).
  3. **Token bypass and broken secondary-surface legibility:** Hardcoding `#e88969` 40 times leaves `--primary` unused outside `components/ui/*`. Meanwhile `--muted-foreground` (`#77736f`) fails WCAG AA across all 27 text elements in the `#f5f3ef` sections (**4.24:1**), and `#b65f42` eyebrows fail on both `#fafaf8` (**4.27:1**) and `#f5f3ef` (**4.03:1**).
  4. **Unstyled Tailwind v4 `border` utility bug in Checkout:** In `app/peaches/page.tsx#L13`, the card inputs (`Name on card`, `Card number`, `MM / YY`, `CVC`) use `border` without `border-border`, which defaults in Tailwind v4 to `currentColor` (`#171614`), creating jarring pitch-black input outlines (`state-peaches-checkout-desktop.png`) inconsistent with the rest of the app.
- **Concrete Fixes:**
  - Replace all hardcoded `#e88969`/`#d97858`/`#ff8a65`/`#bd684b`/`#b65f42`/`#fff0e9`/`#9b5842` values with semantic CSS tokens (`--primary`, `--primary-hover`, `--primary-foreground`, `--accent`, `--accent-foreground`) achieving **≥ 4.5:1** for both button labels and text links (see `PALETTES.md` — recommended **Velvet Rouge** `#9E2A3B` at **7.27:1**).
  - Restrict `bg-primary text-primary-foreground` to **one primary action per screen/card**; convert secondary buttons (`Manage plan`, `Connect`, `Save`) and segmented controls (`Monthly/Annual`, `Video/Photo`, `Library` tabs) to `outline` or `card + subtle border` states instead of `bg-foreground`.
  - Deepen `--muted-foreground` so body/caption contrast exceeds **5.0:1** on both `--background` and secondary section surfaces.
  - Add explicit `border-border` and `focus-visible:ring-2 focus-visible:ring-ring` to all checkout inputs and update `viewport.themeColor` (`app/layout.tsx#L26`) and `manifest.webmanifest#L9`.

---

### 2. Hero Collage, Scene Cards & Mobile Filter Stack (`/` Explore, `/scenes/[slug]`, `/library`)
- **Routes:** `/` (Hero 2×2 collage + `#scenes`), `/scenes/[slug]`, `/library`
- **Files & Line Refs:**
  - `app/page.tsx#L39-L40` and `app/page.tsx#L45`
  - `components/peach-ui.tsx#L42-L47`
  - `lib/data.ts#L34-L48`
- **What's Wrong (Observed Evidence):**
  1. **Washed-out pastel gradient cards instead of real portrait/video posters:** Every scene preview in the Hero (`Last light`, `Soft focus`, `After hours`, `Slow morning`) and all 48 cards in `#scenes` (`desktop-home.png`, `mobile-home.png`, `desktop-scenes-soft-focus.png`, `desktop-library.png`) render CSS gradients (`hsl(..., 34–52%, 65–82%)` in `lib/data.ts#L47`) with white text (`After hours`, `Slow morning`, `Soft focus`) directly over bright mint-green, lemon, and blush tones with only a faint `from-black/25` overlay. This looks like a placeholder wireframe rather than a credible 18+ video studio.
  2. **Clipped category rail on desktop & 4-row filter bloat on mobile:** In `desktop-home.png`, the 16 horizontal `role="tab"` categories overflow right at the viewport edge, slicing `"Night"` in half (`"Ni"`) with no fade mask or scroll affordance. On mobile (`390×844`, `mobile-home.png`), the category bar, stacked `Length` (`All`, `8s`, `15s`) + `Cast` (`All`, `Solo`, `Duo`, `Trio`) pills, `Only what my plan includes` checkbox, `Sort by`, and Freeform banner consume nearly an entire screen height before showing a single scene card.
  3. **Badge clutter, sub-12px copy & hover-only CTA:** A single `SceneCard` (`peach-ui.tsx#L46`) overlays up to **5 badges** (`NEW`, `Try free`, `15s`, `Close-up`, `2 photos`) plus `Studio` lock metadata (`10px`–`11px`). In the `/` DOM audit, **34 text nodes** are `< 12px` (`17` @ `10px`, `17` @ `11px`), and the `"Create with this scene →"` CTA (`peach-ui.tsx#L46`) is `opacity-0 group-hover:opacity-100`, making it completely invisible on touch mobile (`state-scene-filters-mobile.png`).
  4. **Pricing cards lack hierarchy and current-plan awareness:** In `#pricing` (`desktop-home.png`, `app/page.tsx#L46`), all three tiers (`Starter`, `Studio`, `Pro`) render identical `#e88969` `"See plan"` buttons, even for signed-in Starter users, with zero visual emphasis on the recommended `Studio` tier.
- **Concrete Fixes:**
  - Replace bare pastel `linear-gradient` cards with real editorial portrait/video stills backed by a deliberate bottom scrim (`linear-gradient(to top, rgba(16,12,14,0.85) 0%, rgba(16,12,14,0.3) 45%, transparent 100%)`) so white titles and duration chips pass `>= 4.5:1`.
  - On mobile (`< 768px`), keep primary category tabs scrollable with an edge fade and collapse `Length`, `Cast`, `Plan included`, and `Sort` into a single `"Filters"` trigger button with an active-count badge that opens a clean drawer/sheet; on desktop, add scroll arrow controls + gradient fade on the category rail.
  - Enforce `>= 12px` (`text-xs`) minimum across all badges, eyebrows, and filter labels, cap thumbnail overlays to 2 badges max (status/free top-left, duration bottom-right), and move category/cast tags into the card footer.
  - Highlight the recommended `Studio` plan card (`border-primary`) with a single primary CTA while keeping `Starter` / `Pro` as subordinate `outline` buttons (`Current plan` badge when already active).

---

### 3. Checkout, Balance & Render Truthfulness Anti-Patterns (`/peaches`, `/library`, `/jobs/[id]`)
- **Routes:** `/peaches` (Promo banner, Balance card, Checkout modal), `/library`, `/jobs/[id]`
- **Files & Line Refs:**
  - `app/peaches/page.tsx#L13`
  - `app/library/page.tsx#L9`
  - `app/jobs/[id]/page.tsx#L14`
  - `lib/renders-context.tsx#L9-L15`
- **What's Wrong (Observed Evidence):**
  1. **Fake urgency timer & "demo/mock" wording inside billing UI:** On `/peaches` (`desktop-peaches.png`, `mobile-peaches.png`), `"100 bonus Peaches · offer ends in 47:59:44"` starts a synthetic 48-hour countdown seeded from `Date.now()` on first load. Clicking `"Switch to Studio"` opens a modal (`state-peaches-checkout-desktop.png`) whose eyebrow reads `"SECURE DEMO CHECKOUT"` and whose footer reads `"Mock checkout — no payment is processed."` right under `"Pay $29.99"`, alongside placeholder-only card fields and a tiny unpadded `×` close button (`px-3 py-1`).
  2. **Contradictory refund copy between `/library` and `/jobs/[id]`:** In `desktop-library.png` and `mobile-library.png`, the failed render `The study` (`render-4819`) displays `"200 Peaches returned"` because `app/library/page.tsx#L9` renders `{r.peachesCost} Peaches returned` for **every** `status === 'failed'` render without checking `r.refunded`. Yet `lib/renders-context.tsx#L12` seeds `render-4819` with `refunded: false`, so opening `/jobs/render-4819` (`desktop-jobs-render-4819-failed.png`) says `"This render stopped / Please try again."` with **no refund mention**!
  3. **Broken `blocked` state renders a paid `"Unlock clean 1080p"` upsell:** Clicking `Blue hour` (`render-4817`, `status: 'blocked'`) opens `/jobs/render-4817`, where `app/jobs/[id]/page.tsx#L14` only branches on `!render`, `failed`, and `processing` — falling straight into the `"ready"` UI (`"Blue hour is ready. Unlock clean 1080p — 400 Peaches"`).
  4. **Confusing balance & allowance math:** On `desktop-peaches.png`, the balance card says `Available Peaches: 1,260` and `Monthly plan allowance: 1,200 of 1,200 left`, while `Recent activity` directly below lists `+1,200`, `-400`, `-400`, `-200`, `-400`, `-200`, `+1,200` (because `Starter plan` is hardcoded as a static `<p>` row AND also present in `u.ledger`, while seeded renders are dated before `cycleStart`).
- **Concrete Fixes:**
  - Remove the fake 48-hour ticking countdown (`peach-flash-expiry`) and replace `"Secure demo checkout"` / `"Mock checkout"` copy with clean, consistent billing/sandbox terminology and proper `<label htmlFor>` + `autoComplete` attributes on payment inputs (plus a `44×44px` close button).
  - Fix `app/library/page.tsx#L9` to display `"200 Peaches returned"` **only** when `r.refunded === true` (and show `"Refund pending · contact support"` or auto-refund status when `false`), matching `/jobs/[id]`.
  - Add an explicit `render.status === 'blocked'` branch in `app/jobs/[id]/page.tsx#L14` explaining the moderation hold with links to `/safety`, `/support`, and delete/refund status — never an `"Unlock clean 1080p"` checkout button.
  - Deduplicate the static `Starter plan — 1,200 Peaches` row from `Recent activity` in `app/peaches/page.tsx#L13` and reconcile `usedThisMonth` cleanly with the visible ledger.

---

### 4. Broken Signed-Out Auth Boundaries, Publicly Exposed Admin & Duplicate Mobile Nav
- **Routes:** Mobile Hamburger Menu (`/`), Desktop Footer (`/`), `/library`, `/account`, `/peaches`, `/signin`, `/signup`, `/admin`
- **Files & Line Refs:**
  - `components/peach-ui.tsx#L16-L29`
  - `app/library/page.tsx#L9`
  - `app/account/page.tsx#L9`
  - `app/peaches/page.tsx#L13`
  - `app/[auth]/page.tsx#L8`
- **What's Wrong (Observed Evidence):**
  1. **Private user PII, photos, and renders stay visible when signed out:** As verified in `signedout-desktop-library.png`, `signedout-desktop-account.png`, `signedout-desktop-peaches.png`, `signedout-mobile-library.png`, and `signedout-mobile-peaches.png`, signing out switches the header to `Sign in / Get started`, yet `/library` still exposes Alex's private renders, `/account` still displays `Alex`, `alex@example.com`, `Saved photos` (`Portrait one`, `Portrait two`, `Portrait three`), `Export my data`, and `Delete account`, and `/peaches` still displays `1,260 Available Peaches`, `Cancel renewal`, and `Recent activity`!
  2. **Signed-in users visiting `/signin` or `/signup` see the login form with prefilled name:** In `desktop-signin.png` and `desktop-signup.png`, an authenticated user (`1,260 Peaches`, avatar `A`) is still shown `"Welcome back."` / `"Create your studio."` with `"Alex"` prefilled.
  3. **Duplicate links inside Mobile Menu & Footer + exposed Operator Console:** In `state-mobile-menu-open.png`, opening the mobile drawer when signed in concatenates `links` and `account` (`components/peach-ui.tsx#L20-L23`), listing **`Library` twice and `Peaches` twice** in one flat list. Furthermore, `Operator console` (`/admin`) sits in the regular user profile dropdown (`state-account-menu-open.png`), mobile menu, and public `Footer` (`Your studio -> Operator console`), while `Footer` also duplicates `FAQ` under both `Explore` and `Help & safety` (`peach-ui.tsx#L28`).
  4. **Native browser `window.confirm` / `window.prompt` in `/account`:** Adding/removing photos triggers raw OS `confirm()` dialogs, and `"Delete account"` uses `prompt('Type DELETE to confirm account removal')` (`app/account/page.tsx#L9`), eroding the polished boutique experience.
- **Concrete Fixes:**
  - Gate `/library`, `/account`, and user-specific sections of `/peaches` behind `signedIn` — rendering a clean signed-out prompt with `"Sign in to view your private library"` (`?next=...`) and redirecting signed-in users away from `/signin` and `/signup`.
  - Deduplicate the mobile navigation menu (`peach-ui.tsx#L23`) into clear groups (`Studio`: Explore, Library, Peaches; `Account`: Account, Invite; `Session`: Replay tour, Sign out), remove duplicate `FAQ` from `Footer`, and move `Operator console` (`/admin`) out of public footer/customer navigation.
  - Replace `window.confirm` and `window.prompt` in `app/account/page.tsx#L9` with focus-trapped in-app confirmation modals matching `useFocusTrap`.

---

### 5. Creation Flow Friction, Dead Disabled CTAs, Misaligned Slider & Stacked First-Visit Overlays
- **Routes:** `/create/soft-focus`, `/create/freeform`, `/jobs/render-4820`, `/` First-Visit Overlays (`AgeGate` + Tour + Announcement + Install)
- **Files & Line Refs:**
  - `app/create/[sceneId]/page.tsx#L20-L24`
  - `app/create/freeform/page.tsx#L21-L28`
  - `components/photo-picker.tsx#L11-L21`
  - `app/jobs/[id]/page.tsx#L14`
  - `components/peach-ui.tsx#L32-L40`
  - `components/growth-overlays.tsx#L33-L85`
- **What's Wrong (Observed Evidence):**
  1. **Dead disabled CTAs with 1.68:1 contrast & hidden saved portraits:** On `/create/soft-focus` (`desktop-create-soft-focus.png`, `mobile-create-soft-focus.png`) and `/create/freeform` (`desktop-create-freeform.png`), the primary CTA (`Create free preview` / `Generate video`) loads as an unresponsive gray pill (`disabled:bg-muted-foreground/40` -> `#ffffff` on `#c9c7c6` = **1.68:1**) with **zero inline explanation** of why it is disabled (the required adult-permission consent checkbox doesn't even exist in the DOM until a photo is chosen!). Meanwhile `PhotoPicker` (`photo-picker.tsx#L11`) defaults to `"Upload"` even when 3 verified portraits already exist under `"Saved photos"`, and on mobile `/create/freeform` (`mobile-create-freeform.png`), `order-2` pushes the Estimate & Generate CTA to the very bottom beneath 5 stacked cards.
  2. **Physically misaligned slider ticks & OS-blue default checkbox:** In `desktop-create-freeform.png` and `mobile-create-freeform.png`, the `Length` range slider (`min=5, max=30`) places `5s`, `8s 🔒`, `15s`, `30s` using `flex justify-between` (`0%`, `33%`, `66%`, `100%`) instead of their true mathematical positions (`0%`, `12%`, `40%`, `100%`). Thus at `8s`, the thumb sits far to the left of the `8s 🔒` label! On `/jobs/render-4820` (`desktop-jobs-render-4820-processing.png`), `"Email me when it's ready"` uses a raw unstyled `<input type="checkbox">` that renders Chrome/Windows default blue (`#0075ff`) directly below a `#171614` `Progress` bar.
  3. **Two sequential blocking modals + competing top/bottom bars on mobile:** On visit 1 (`00-age-gate-desktop.png` -> `01-tour-step-1-desktop.png`), clearing the `AgeGate` (`bg-[#f3b69d]/35` peach haze, `Escape` disabled) immediately triggers a second blocking 3-step Welcome Tour modal (`Escape` also blocked, `Skip` only on step 1). On visit 2 (`02-announcement-install-mobile.png`), the `#ff8a65` announcement bar shifts the fixed navbar down (`top: 42px`) while a floating bottom install banner covers mobile hero cards with a `24×24px` dismiss button (`size-6`).
- **Concrete Fixes:**
  - Keep `"Create free preview"` / `"Generate"` visually legible (`opacity-50` on tokenized `--primary` or enabled with inline validation focus) and add a persistent checklist/helper directly above the button (`"1. Choose or upload a photo · 2. Confirm adult permission"`).
  - Default `PhotoPicker` to `"Saved photos"` whenever consented photos exist, and add a sticky mobile summary/CTA footer bar on `/create/*` so users don't scroll past 5 cards to see price or generate.
  - Position Freeform length ticks proportionally (`12%` for `8s`, `40%` for `15s`) or replace the continuous range with discrete segmented chips (`5s · 8s · 15s · 30s`), and apply `accent-primary` consistently to all checkboxes (`jobs/[id]`, `PhotoPicker`, `/account`, `/`).
  - Remove the auto-popping blocking tour after `AgeGate` (make it an inline dismissible card or opt-in link), enrich `AgeGate` with clear privacy/encryption reassurance, and ensure mobile never stacks top announcement + bottom install banners simultaneously over hero content.

---

## Honorable Mentions (Outside Top 5)
1. **Systemic `< 44px` touch targets on `/`:** `53/89` desktop and `51/87` mobile interactive elements fall under `44px` (`23` desktop / `20` mobile under `24px`, including `13×13px` checkboxes, `20px`-tall nav/footer links, `28px` filter pills, and `36×36px` header icon buttons).
2. **Sub-12px micro-typography across cards & eyebrows:** `34` text elements on `/` measure `10px` (`17` items) or `11px` (`17` items), plus `10px` status pills on `/account` (`Adult · permission confirmed`).
3. **Auth OTP ergonomics & notification routing:** `/signin` & `/signup` 6-digit boxes (`app/[auth]/page.tsx#L8`) slice 1 digit per input without multi-digit paste or auto-advance focus, while `/notifications` (`app/notifications/page.tsx#L10`) keeps an empty `"Earlier"` heading visible (`desktop-notifications.png`) and routes all non-`render_ready` notices to `/peaches`.
4. **Placeholder-only inputs & missing form labels:** Checkout card fields (`app/peaches/page.tsx#L13`) rely solely on placeholders (`aria-label` only, no visible `<label>` or `autoComplete`), and `/support` / `/report` expose prototype disclaimers (`"not connected to a live service"`) inside core help flows.
5. **Admin mobile table usability:** `/admin` (`mobile-admin.png`) forces `min-w-[900px]` (`Jobs`) and `min-w-[640px]` (`Events`) horizontal table scrolling at `390px` while displaying unauthenticated mock metrics (`24,000 Peaches issued`).
