# Peach Studio | Architecture and video quality lock

Audit of main at d4eef3a including 3e02f09. Scope covers Mode 1 through clean unlock.
Read-only CPU inspection of the checkout and public documentation. No pod, paid request or remote storage operation.
No prior root audit existed. This document proposes changes. The application and assets remain unchanged.

## 0. TL;DR

**Ship the three approved 5 s candidates through a real-worker gate first. Block all 8 s requests now.**
The repo contradicts the brief's uniform washout diagnosis. Solo fails 100 frames, Duo and Trio only three each.
The same misplaced adapters could explain all three. The graph proves the wiring, while causality needs a controlled replay.

|Decision|Primary lock|Fallback or stop|
|---|---|---|
|Authoring|Curated portrait plate, Wan 2.2 I2V-A14B FP8, LightX2V rank 64, four steps, PRO 6000 pod|New plate before more sampling. Undistilled Wan for hard scenes after blind win|
|Duration|121 frames at 24 fps. Qualify 193 frames with continuation-only SVI|5 s only if any 8 s gate fails. Defer 15 s|
|Identity|One ordered photo per actor, FaceFusion 3.7.1 HyperSwap 1c 256, boost 512, CUDA|1b per qualified template. Reject ambiguous slots|
|Isolation|Solo mask_crop, Duo and Trio mask_first, selector one per isolated actor|Reframe, then curated segmentation masks. Never automatic embedding routing|
|Finish|Native 720p plus Path E clean 1080p every job, same cadence|Path L for explicitly labeled standard delivery only. Retry failed clean jobs|
|Sound|Silent Beta|Editor attaches one licensed synchronized bed per approved template|
|Serving|Secure 4090 class Serverless for pilot, one job per worker|Move steady volume to warm dedicated 4090s after break-even and provider integration|
|Release|Approved immutable package and exact slot binding, verified masters before capture|409 before hold for unavailable template. Fail closed and release hold on worker failure|

### Five changes ranked by expected gain per dollar

1. Block the mapped failed Solo 8 s and enforce acceptance in resolver and worker. Zero GPU spend.
2. Replay Gate 4b unchanged except the first model branch. One Solo pair costs about $0.49 of generation [B3].
3. Recompose Trio with staggered faces, validate unique track assignment and mask ownership on every frame.
4. Fix the worker build and instrument actual CUDA sessions. Reproduce the 8 s tail before buying throughput.
5. Blind-test reverse order on Solo against Path E with both outputs timed on the same card.

**ESTIMATE budget ceilings** from §6, including provision and teardown inside paid windows.
P0 $6.50 and 135 paid minutes plus 45 local minutes. P1 $8 and 180 paid minutes. P2 $12 and 240 paid minutes.
Total optional program $26.50 and 555 paid minutes plus local work. Spend this review $0.
Paid trials are sequential proposals. Do not reserve capacity until CPU gates pass.

### Reading the evidence

Bracket keys resolve in §10. Raw observations use their recorded precision or rounding.
Every proposed threshold, setting, seed, coordinate, timebox or trial count is a **HYPOTHESIS** unless traced to a source.
Every forecast and price normalization is an **ESTIMATE** under the stated assumptions. Measure using §6.
UNKNOWN means no comparable evidence. Retail and Community scenarios come from the client brief [C].
Dollar amounts are USD. S, D and T denote Solo, Duo and Trio. Times are wall seconds unless marked minutes.

## 1. Executive diagnosis and bottleneck map

|Priority|Finding and evidence|Mechanism|Exit condition|
|---|---|---|---|
|P0|[CAT] soft-focus includes 8s despite metadata acceptance.status=fail_haze|Resolver checks duration membership but never enforces acceptance|Reject all failed or unsigned assets before queueing|
|P0|[G] both sampler pairs take 5/6. [B3] all 8 s fail contrast|Continuation weights active on a fresh latent. Short initial transient differs from persistent collapse|Paired replay, zero dips and no join flash|
|P0|[IMG] force-download arguments conflict with tagged parser. [HAND] optional PUTs|Image can fail to build. Missing output URLs can still produce successful keys|Build by digest, real GPU smoke, verify three objects|
|P0|[EVAL] nearest fixed box reused. [LOCAL] all multi-actor masks overlap|Sampled identity scores can miss disappearing or duplicated actors|Every actor uniquely accounted for, no wrong assignment|
|P1|[B3] 450.1 s Trio swap before enhancement|Most delay inside actor processes. Host, cache and execution provider confounded|Profile repeated identical fixtures before scaling|

### Reproduced on local media

All six source MP4s probe as silent H.264 720×1280 at 24/1, 121 or 193 frames, 5.041667 or 8.041667 s [LOCAL].
All 30 local file digests match the recorded Gate 4b R2 manifest. Current remote state UNKNOWN.
Gate 4 Solo 8 s is an earlier render. Its QA and timing are historical controls only.

|Clip|Seed|Generation s|Reference min sides px|Stored self min|Stored contrast min|Local contrast min|Local failures inclusive|
|---|---:|---:|---|---:|---:|---:|---|
|S5|1101|315.95|197|.8957|.9563|.9563|none|
|D5|2201|192.29|195,190|.5576|.9581|.9581|none|
|T5|3301|192.32|172,158,166|.5697|.9593|.9593|none, actor 2 waived|
|S8|1103|324.80|199|.6582|.3185|.3122|1–100|
|D8|2202|294.34|196,188|.6390|.4626|.4643|2–4|
|T8|3302|306.31|168,163,144|.5297|.5834|.5867|2–4|

Sources [META, B2, B3, LOCAL]. Small decoder differences do not change any verdict. Embeddings above are recorded.
Local contrast ratios from frame 100 to 101 jump .347→.982, .775→.991 and .802→.878 respectively.
Minimum ratios after the join are .975, .952 and .869. Inspect the jump separately even if absolute contrast passes.
Trio's lowest cosine is actor 2 at frame 0. Actor 3 is smallest but scores .5721 minimum [B3].
YuNet sees only two faces at Trio frame 120 and two on Solo frame 192. Review detector disagreements before blaming synthesis.

### Unit economics at requested rates

Each cell is **720 swap alone / both with clean**. Only the right side matches the product.
ESTIMATE gross GPU dollars, one job at a time, no network, idle, QA or retries here. Fully loaded sensitivity below.
Days show floor(86400 / seconds). Prices use unrounded seconds × hourly / 3600.
C/S headers mean Community/Secure pod. SL uses the public Serverless 4090 list equivalent [WEB].
4090 and 5090 columns are equal-time sensitivity, never measured card speedups.
PRO times combine [G2] warm Solo, [B2] Duo/Trio and enhancement, [B2] old Solo 8 s, [B3] enhancement.
D8/T8 planning swap = B2 5 s × 193/121. All 8 s enhancements borrow S8 89.93 s.
B3 stress rows substitute measured slow swaps. Only S8 B3 has measured stage times for both on the same run.

|Clip|Seconds|Clips/day|4090 C .34|4090 S .89|5090 C .69|5090 S 1.39|PRO C 1.69|PRO S 2.69|4090 SL 1.34|
|---|---|---|---|---|---|---|---|---|---|
|Solo 5|33.1/86.0|2610/1004|0.0031/0.0081|0.0082/0.0213|0.0063/0.0165|0.0128/0.0332|0.0155/0.0404|0.0247/0.0643|0.0123/0.0320|
|Duo 5|64.3/115.4|1344/748|0.0061/0.0109|0.0159/0.0285|0.0123/0.0221|0.0248/0.0446|0.0302/0.0542|0.0480/0.0862|0.0239/0.0430|
|Trio 5|91.6/142.3|943/607|0.0087/0.0134|0.0227/0.0352|0.0176/0.0273|0.0354/0.0549|0.0430/0.0668|0.0685/0.1063|0.0341/0.0529|
|Solo 8|42.5/132.4|2033/652|0.0040/0.0125|0.0105/0.0327|0.0081/0.0254|0.0164/0.0511|0.0199/0.0622|0.0317/0.0989|0.0158/0.0493|
|Duo 8|102.5/192.4|843/449|0.0097/0.0182|0.0253/0.0476|0.0196/0.0369|0.0396/0.0743|0.0481/0.0903|0.0766/0.1438|0.0381/0.0716|
|Trio 8|146.1/236.1|591/365|0.0138/0.0223|0.0361/0.0584|0.0280/0.0452|0.0564/0.0911|0.0686/0.1108|0.1092/0.1764|0.0544/0.0879|
|Solo B3 8|276.5/366.4|312/235|0.0261/0.0346|0.0684/0.0906|0.0530/0.0702|0.1068/0.1415|0.1298/0.1720|0.2066/0.2738|0.1029/0.1364|
|Duo B3 8|276.9/366.8|312/235|0.0262/0.0346|0.0685/0.0907|0.0531/0.0703|0.1069/0.1416|0.1300/0.1722|0.2069/0.2741|0.1031/0.1365|
|Trio B3 8|450.1/540.0|191/159|0.0425/0.0510|0.1113/0.1335|0.0863/0.1035|0.1738/0.2085|0.2113/0.2535|0.3363/0.4035|0.1675/0.2010|

### Fully loaded service sensitivity

ESTIMATE pod = (both seconds + 10) × rate × 1.05 / (3600 × .80) + .010.
ESTIMATE SL = (both seconds + 45) × 1.34 × 1.05 / 3600 + .010.
Assume 10 s transfer, scoring and poster, 30 s isolated cold overhead plus 5 s idle on SL.
Pod utilization 80%, 5% extra billed work, $0.010 reserve per success for template amortization, storage and other services.
These allowances are test inputs. Replace with billed totals divided by delivered jobs, including rejected attempts.
Cold downloads, long scoring or low sales can exhaust the reserve. No payment processing, labor or taxes in service margin.

|Clip|4090 C|4090 S|4090 SL|PRO S|
|---|---:|---:|---:|---:|
|Solo 5|0.0219|0.0412|0.0612|0.1042|
|Duo 5|0.0255|0.0507|0.0727|0.1330|
|Trio 5|0.0289|0.0594|0.0832|0.1593|
|Solo 8|0.0277|0.0562|0.0793|0.1497|
|Duo 8|0.0351|0.0757|0.1028|0.2085|
|Trio 8|0.0405|0.0898|0.1199|0.2513|
|Solo B3 8|0.0567|0.1321|0.1708|0.3792|
|Duo B3 8|0.0567|0.1323|0.1710|0.3796|
|Trio B3 8|0.0782|0.1885|0.2386|0.5494|

- **$0.08 target**. Warm Secure 4090 for S/D planning cases. T8 needs faster service or a qualified cheaper worker.
- Community 4090 fits modeled T8 even under stress by only $0.0018. Treat availability and suitability for user data as UNKNOWN.
- **$0.30 ceiling**. Pilot full Path E on 4090 SL across casts. Even T8 stress models $0.2386, pending real billing.
- Do not sell an unconditional $0.08 guarantee. At $0.89/h the formula permits 205.7 s for both stages before the 10 s allowance.
- Same models on a dearer GPU have no demonstrated visual advantage. Spend the premium on better plates, QA and selective repair.
- At $0.08 contribution is $0.75–1.59 or 90.4–95.2% on $0.83–1.67 retail [C]. At $0.30 it is $0.53–1.37 or 63.9–82.0%.
- Revenue/cost at $0.08 is 10.38–20.88×. At $0.30 it is 2.77–5.57×. Neither multiple is net profit.
- For any row use margin = 1 − loaded cost / retail. T8 SL stress retains 71.3–85.7%.

## 2. Tuning and quality fixes

### A1. Template model selection

Lock reproducible four-step Wan for candidate production. Buy alternative takes before buying higher precision.
Select the highest blind score that clears every gate. No measured result ranks an undistilled or hosted model above [B2].
Generation is offline. Even $2 extra per winning master adds $0.002 at 1,000 deliveries.

|Parameter|Control [G]|Challenger HYPOTHESIS|Decision metric|
|---|---|---|---|
|UNET 1/2|high/low lightx2v filenames, fp8_e4m3fn|Verified original Wan weights in BF16 on 96 GB with offload if needed|Texture, highlights, peak memory and wall|
|3/4|rank64 1022 high 2.5 low 1.0|High 1.0 alone first if haze persists|Contrast and motion amplitude|
|5/6|ModelSamplingSD3 shift 5|Separate paired tests at 3 and 7 on both branches|Anatomy and pacing|
|15/16|Euler/simple, CFG 1, 4 steps, split 2|6 split 3, 8 split 4 with same adapters as sensitivity only|Reject any loss of motion or texture|
|Base test|No clean base in tested graph|12 or 20 steps, CFG 3.5, both distilled adapters removed, clean weights|Blind winner versus four-step at same plate|
|Sampler|Euler/simple|Compare uni_pc/simple only if offered by installed sampler schema|Join stability and blind preference|
|Encoders|wan21UMT5XxlFP32_fp32, Wan2_1_VAE_fp32, wan21NSFWClipVisionH_v10|Freeze all three and node 11 center crop|No simultaneous encoder changes|

Set steps=N on both samplers, high start=0/end=k with leftover noise, low start=k/end=N with noise disabled.
Mirror on 22/23 for a deliberate two-segment test only. Shift alters the schedule, it does not select the expert.
For undistilled reference use [WAN] native 40 steps, guidance 3.5/3.5, shift 5 and boundary .900.
If porting to Comfy, derive k from the first logged normalized timestep below .900. Verify actual scaling against native.
A midpoint split on the four-step graph is an empirical control. Do not assume it reproduces native routing.
Inspect checkpoint hashes and tensor dtypes. A lightx2v filename cannot establish whether acceleration is baked in.
Changing weight_dtype alone cannot recover lost precision. Use genuine higher precision weights, default loader and verify runtime dtype.

ESTIMATE sensitivity at $2.69/h, starting with 200/310 s warm [PIPE]. Assume all time scales by evaluations.
For CFG >1 budget two evaluations per step. Decode/setup and batching break linearity. Validate one timed run before batch.
These are generation-only budgets. Unadapted continuation compatibility UNKNOWN.

|Steps and CFG|5 s seconds / $|8 s seconds / $|Decision|
|---|---|---|---|
|4 × 1|200 / .149|310 / .232|Control|
|6 × 1|300 / .224|465 / .347|Low priority|
|8 × 1|400 / .299|620 / .463|One sensitivity pair|
|12 × guided|1200 / .897|1860 / 1.390|Clean base pilot|
|20 × guided|2000 / 1.494|3100 / 2.316|Hero challenger|
|40 × guided|4000 / 2.989|6200 / 4.633|Native reference if budgeted separately|

### Model and adapter shortlist

- [WAN] A14B I2V is the production choice. Animate addresses character replacement. Neither establishes independent Trio control.
- [SVI] keep v2 PRO rank128 FP16 high/low 1.0 only for continuation, conditional on §7.
- [ALT] HunyuanVideo 1.5 is the fallback I2V research candidate. Its advertised distilled 480p result cannot qualify 720p.
- LTX-2.3 has documented audio-video and I2V workflows. LTX-2.5 superiority and claimed severe drift are UNKNOWN on these plates.
- Wan 2.5 or later hosted variants have no matched evidence here. Require identical starts, verified terms and per-actor QA.
- DaSiWa is a high/low checkpoint family, not a generic add-on. Start a separate graph without extra acceleration.
- Remix merges and custom paid training remain off. Require lineage, hash, reproducible settings and recurrent failure across scenes.
- [LORA] rzgar Wan2.2 LightX2V 4Step Uncensored motion pair high_n54vv and low_n54vv is a research candidate.
- Trial strength 1.0/1.0 replacing 3/4 adapters on verified compatible base, no extra motion LoRA. Compare on 5 s first.
- The card couples speed and motion. Quality, commercial availability, exact cost and 8 s compatibility UNKNOWN.
- Commission training only after paired failure logs isolate one repeated motion. Break-even = training quote / saved cost per accepted take.
- No hosted identity route qualified. Explicit permission and real-person-consistent use must both be confirmed in writing.
- Exclude fal, Replicate, SpicyAPI, LU and MiniMax per client screening. Exact current plans and terms UNKNOWN.
- apimodels Wan 2.2 price and latency remain client estimates $0.24–.48 and 35–75 s per 8 s. No verified fallback.
- [HOST] a separate Wan 3.0 Spicy listing quotes $0.60 for 5 s 720p. Marketing language cannot qualify the identity lane.
- Paid tool risk note. Verify deployment rights for weights including face analysis, any InSwapper or restoration model, and provider scope before billing.

### A2. Start plates

Use a commissioned or curated photographic plate with one soft key, stable exposure, visible jawlines and a clean background.
Fallback HYPOTHESIS for synthetic casting. RealVisXL SDXL, 864×1536, DPM++ 2M Karras, 30 steps, CFG 5, fixed seed 41001.
Make four candidates by incrementing seed. Keep natural pores and eye reflections. Reject clipped cheeks, merged fingers and hidden jawlines.
Downsample once to sRGB PNG 720×1280 with Lanczos, no sharpen. Measure on the actual downsampled file and authored reference.
Use no user conditioning at template time. InstantID, PuLID and FLUX plus PuLID add little unless recurring template cast is required.
If needed, isolate one synthetic actor per inpaint region and test InstantID weight .6 against no adapter. Recheck the entire ensemble.
Cost UNKNOWN until timed. Cap initial still work at 5 PRO minutes or $0.224 GPU per plate, outside generation table.

|Cast|Proposed centers in final px|Minimum side target at start|Constraint|
|---|---|---:|---|
|Solo|(360,440)|300|Allow movement within fixed crop|
|Duo|(180,440), (540,460)|270 each|Keep cheek contours apart|
|Trio|(165,350), (360,860), (555,350)|260 each|Two behind and one seated in front. Keep vertical separation|

Three 250 px faces require 750 px before margins in a single row. A 720 px straight lineup cannot achieve this without overlap.
For Trio use a triangular close portrait or relax composition to ≥160 with review. Do not upscale a small detection to claim new detail.
Measure min(width,height) at best ref ≥250 for premium, ≥160 Beta, reject <128, explicit waiver for 128–159 [PIPE].
Demand stable left/center/right median order, visible pupils, no face crossing, bbox IoU ≤.05 and no peer center inside active mask.
The larger 1.75× isolation ellipses can still intersect. Inspect the interiors after erosion before release.

### A3. Motion direction

Use cast and positions, one physical action, settling beat, camera, exposure, material detail. Preserve the approved plate's content.
5 s HYPOTHESIS. Hold for the first second, move through seconds 1–4, settle through 5. Keep mouth motion slight.
8 s HYPOTHESIS. Carry breathing across the join, stagger blinks, no camera or lighting reset around 4.2 s.
Use a locked camera first. Trial a single slow push on Solo only after crop coverage passes.
Prompt examples for the existing adult scenes follow. Match wardrobe and visible anatomy to the plate.
- Solo. Adult woman reclining on the sofa, shoulders lift gently on an inhale, eyes meet the lens, relaxed exhale, steady warm side light, continuous close portrait.
- Duo. Two adults seated close together, left actor smiles first, right actor responds with a slight nod, hands at rest, both jawlines visible, soft fixed window light.
- Trio. Three adults in a staggered portrait, center seated lower, outer actors remain apart, independent blinks and small shoulder shifts, steady camera and skin texture.
- Negative. exposure pulse, haze, cut, duplicate face, fused hands, extra limbs, smeared teeth, wax skin, sudden zoom, text.
At ordinary CFG 1 the unconditional contribution cancels. Do not rely on a negative prompt to repair washout. Verify custom guidance if enabled.

### A4. Gate 4c graph edit

Apply this RFC 6902 patch to a copy of templates/gate2/workflows/wan22_8s_svi_v2_pro.json.
Keep original shifted SVI models 5/6 for 22/23. Add separate shifted LightX2V-only models for 15/16.
Never rewire 5/6 globally. That would also strip the continuation adapters.

~~~json
[
  {"op":"test","path":"/5/inputs/model","value":["3b",0]},
  {"op":"test","path":"/6/inputs/model","value":["4b",0]},
  {"op":"test","path":"/22/inputs/model","value":["5",0]},
  {"op":"test","path":"/23/inputs/model","value":["6",0]},
  {"op":"add","path":"/51","value":{"class_type":"ModelSamplingSD3","inputs":{"model":["3",0],"shift":5.0}}},
  {"op":"add","path":"/52","value":{"class_type":"ModelSamplingSD3","inputs":{"model":["4",0],"shift":5.0}}},
  {"op":"replace","path":"/15/inputs/model","value":["51",0]},
  {"op":"replace","path":"/16/inputs/model","value":["52",0]}
]
~~~

[GEN] node 14 and 21 each request 101 frames. Node 21 anchors from 20 and takes previous samples from 16.
Motion latent count stays 1. Segment two uses seed+1. The driver drops its first frame then caps 201 potential frames at 193.
Thus output index 101 starts segment two at local index 1. Inspect 96–106 plus raw segment outputs.
If haze survives, compare raw 18 against decoded final frame statistics before changing generation.
Fallback 8 s experiment uses a single 193-frame WanImageToVideo pass with the 5 s graph and scratch duration=5, frames=193.
The driver will label that test 5s. Correct its packaging and provenance before any publication. Memory and long-motion quality UNKNOWN.
For 15 s prefer edited approved shorter shots with intentional cuts. A 361-frame continuous trial requires a new duration contract and drift QA.
No 15 s route until both 8 s joins and repeated Trio tracking are proven.

### C6. Identity and masking

|Control|Exact lock [SW]|Fallback and guard|
|---|---|---|
|Processor|face_swapper, cuda, hyperswap_1c_256, 512x512, libx264 quality 95|1b only after paired blind win|
|Mask|occlusion region, xseg_2, bisenet_resnet_34|Manual segmented mask if hand or hair crosses skin|
|Tracker|--face-tracker-score 0.30|Try .20 and .40 independently on missed detections|
|Size|No tracker-size argument in pinned parser [FF]|Record detector model and pin --face-detector-size 640x640 after matching defaults|
|Solo|mask_crop, crop_scale=2.0 on fixed ref bbox, selector one|mask_first for crop escape|
|Duo|mask_first, selector one on each isolated frame sequence|Curated masks before considering independent crops|
|Trio|mask_first, same isolation, ascending z_order|Fail ambiguous assignments. Reauthor or reject|
|Reference|No reference mode or gender filter on production path|ref_distance .3 is irrelevant here|
|Enhancer|No GFPGAN or CodeFormer|Local restoration trial only for confirmed texture defects|

[G1] same static Solo mask_first mean 1c .6983, 1b .7149, InSwapper FP16 .7330, 1a .6228, UniFace .3182.
1c crop .7029. Two-photo 1c .6463. Boost 1024 .6979. One still-like case cannot rank motion, seams or Trio.
256 is a speed challenger. 384 is invalid for 1c under [FF]. 512 remains default. Skip 1024.
Use an isolated newer FaceFusion build only after pinning and repeating the exact fixtures. [FF] lists 3.10.1.
GHOST and HifiFace require a new adapter and have UNKNOWN comparative latency and routing. Do not integrate now.
DeepFaceLab per-person training conflicts with one-photo turnaround. LivePortrait motion transfer does not solve slot assignment.
No paid swap engine has demonstrated a product-compatible win. Prefer the measured fallback 1b before a platform change.

### C7. Integration and temporal finish

- Cross-gender or different hairline. Offer matching template silhouettes and grooming. Never remap slots based on inferred gender.
- Match source yaw, neutral expression and broad key direction. Retain the target jaw occlusion, hair, ears and neck.
- Skin-tone seam HYPOTHESIS. Compare swapped skin to corresponding original skin within a landmark-aligned cheek ring.
- Exclude eyes, mouth, hair, specular pixels and masks belonging to peers. Work in Lab and use a robust median residual.
- Test 50% correction with additive L* clamped ±4 and a*/b* ±3. Smooth the correction vector with EMA α=.2 per actor.
- Feather inward over 12 native pixels. Preserve high-frequency detail and individual complexion. Never globally recolor the face.
- Require boundary ΔE76 <6 [QB target, proposed definition], lower than control, no identity regression >.02 per actor.
- Specular mismatch persists when key direction differs. Recast or relight the plate. Do not paint moving highlights frame by frame.
- Temporal stabilization applies to tracked transform and color statistics only. Skip frame averaging, global grain, sharpening and skin smoothing.
- Compare warped skin luma residuals excluding occlusion to control. Reject a higher p95 or visible edge pumping despite good cosine.
- Cost HYPOTHESIS cap +10 s = $0.0025 at .89/h. Time actual aligned correction including decoding and encoding.

### D8–10. Delivery and sound

[HAND] keep native swap → frame_enhancer real_esrgan_x2 blend 100, quality 95 → Lanczos 1080×1920.
Encode libx264 CRF 19 yuv420p +faststart, preserve audio. Generate clean before any preview watermark.
Verify the cap and High profile required by [QB] separately. The handler does not explicitly set profile or maxrate.
[APP] stores watermarked=true for preview while [HAND] copies or muxes it without a visible watermark operation.
Check the actual delivery layer. Watermark the preview derivative only if promised and verify clean is untouched.

~~~bash
ffmpeg -v error -i x2.mp4 -vf scale=1080:1920:flags=lanczos -c:v libx264 -crf 19 -pix_fmt yuv420p -movflags +faststart -c:a copy clean.mp4
ffprobe -v error -count_frames -show_entries stream=codec_name,width,height,pix_fmt,avg_frame_rate,nb_read_frames,duration,profile,bit_rate -of json clean.mp4
~~~

|Path|Evidence|Decision|
|---|---|---|
|E|[G3] 72.09–81.35 s 4090, $0.0178–.0201. [B2] 50.63–52.91 s PRO|Current measured quality choice|
|L|[G3] 2.02–2.04 s, about $.0005 at .89/h|Standard fallback with explicit labeling|
|Reverse|[G3] 2.04 + 80.90 s, $.0205 before preview, Solo .6562|Best competing experiment|
|Paid or larger SR|SeedVR2 or Topaz timing, service permission and incremental detail UNKNOWN|Offline source-only test after Path E loses blind comparison|

[G3] reverse beats E on Solo cosine by .0136. The report compares reverse against L and mixes GPUs for the baseline.
Precompute Lanczos template once. Reauthor 1080 masks, boxes and references. Swap once, then downsample preview.
A/B must include downsample, encoding and both writes. Re-evaluate at matched geometry. Do not scale a bbox twice.
[B3] Solo E Δ−.0173 leaves .0027 before the ±.02 guard. Duo and Trio 193-frame E are unmeasured.
Keep native 24 fps. 30, 48 and 60 multiply display samples by 1.25, 2 and 2.5 without correcting bad anatomy.
RIFE 48 fps on an approved template only if cadence loses blind review. Check teeth, eyes and hands at interpolated instants.
Preserve exact timestamps and duration. If interpolating before swap, budget roughly double frame work at 48, then benchmark.
Interpolation time and cost UNKNOWN. No default per-user interpolation charge.

Silent Beta adds $0. A sound editor should cut a licensed room-tone and cloth bed per accepted template after picture lock.
Fallback stays silent. MMAudio could draft foley offline. LTX joint generation risks changing picture. Paid foley quote UNKNOWN.
ESTIMATE $20 per finished bed / 1,000 uses = $.020 per clip before mux, exceeding the §1 reserve by itself.
Add this separately if approved. Use audio-only audio.mp4, AAC stereo 192k, pad to at least actual video duration.
[HAND] uses -shortest before E. A nominal 8.000 s bed can truncate 193 frames. Verify both masters and sync.
[UP] omits audio.mp4. Extend upload enumeration and [CAT] discovery or publish no audio. No user-time audio synthesis.

## 3. Failure and drift analysis

|Failure|Evidence and likely cause|Detection and regression guard|
|---|---|---|
|Sustained SVI collapse|S8 median 16.88 versus frame 0 46.8 [B3]. Adapter interaction suspected|Use max baseline, compare raw segment 18 and final concat, block any ratio <.60|
|Initial transient|D8/T8 indices 2–4. Different severity from Solo|Inspect frames 0–8 individually. Never waive or trim around the QA test|
|Join exposure jump|Independent decoding and second encode in [GEN]|Compare frame 100/101 to within-shot adjacent deltas. Reject visible jump|
|Drift|[QA] default stride 24 can miss short changes|Run stride 1, verify all identities, reject min <.50|
|Small Trio face|T8 actor 3 at 144, no author warning because floor 128|Reframe, reauthor, reject new <160 for this release|
|Hair and body mismatch|Swap preserves template silhouette|Review profile, chin and ear in real time. Recast before restoration|
|Specular seam|Lighting mismatch or premultiplied edges|Keep [SW] gray ≥245 interior and 15×15 erosion kernel, test §2 color correction|
|Wrong actor|[G1] embedding_ref 144 counter, two identities collapse|One isolated actor per pass, distinct spatial matches on every frame|
|Partial output|[SW] composite breaks on short stream, final base may retain original frames|Require exact frame parity on mask, intermediate and master. Reject uncovered slots|
|OOM|[G2] Wan reached 66,101 MiB. Concurrent models may coexist|Unload Comfy before swaps. One job, log per-process high water and fail early|
|Cold cache|[README] fresh venv 25–30 s extra. Version probe measures only CLI start|Prestage models, real warm pass and record first versus repeated timings|
|CPU fallback|[SW] requests CUDA but subprocess success proves no node placement|Profile actual inference, fail on absent CUDA kernels or silent provider downgrade|
|Unverified success|[HAND] optional PUT and nullable mean after upload|Verify bytes, dimensions, frame count and per-slot quality before publication|
|Late jobs|[APP] default poll 600 s, T8 stress plus E about 540 s|Bound queue and execution together, cancel timed-out attempts and reject late writes|

### Routing invariant

[LOCAL] overlap measured where more than one decoded mask blue channel exceeds 127.
D5/D8 overlap in 121/121 and 193/193 frames, peak 3.17%/3.26% of image. T5/T8 peak 5.74%/5.48%, also every frame.
These are support overlaps. They do not prove face corruption. [SW] composites sequentially into the next actor's input.
Test clean originals as immutable pass inputs and composite per-actor deltas once with mutually exclusive face cores.
Assign overlaps by track ownership and real occlusion order. Face size is only a rough z-order proxy [AUTH].
Use per-frame tracks and unique spatial assignment before checking identity. Never assign by target user cosine alone.
For each visible slot compare expected source cosine with every rival. HYPOTHESIS minimum lead .05, otherwise manual block.
Count missing detections, duplicate assignments, wrong actor-frames and unique frames with any error separately.
[G1] 144 is an increment per winning rival on sampled actor observations. Calling it 144 distinct bad frames out of 192 is unsupported.
[EVAL] performs this test only on Trio and skips missing detections. Zero on Duo carries no routing evidence.
Liveness drop equals 1 minus mean original-actor similarity. Flicker is adjacent sampled embedding distance, not photometric flicker.
Measure the same stride for comparisons. Handler stride 8, bakeoff normally 4, template QA 24. Do not pool these as identical metrics.

### Isolating the 8 s performance regression

|Run [B2/B3]|Total swap s|Actor subprocess s|Residual s|
|---|---:|---|---:|
|Old Solo 8|42.49|32.337|10.15|
|New Solo 8|276.5|261.724|14.78|
|New Duo 8|276.9|126.892 + 115.522|34.49|
|New Trio 8|450.1|135.320 + 128.941 + 134.767|51.07|

Same-length Solo rose 6.51×. About 229.4 of 234.0 extra seconds sit inside the subprocess. Host and clip both changed.
A single warm-up cannot explain that gap. Peak VRAM does not establish acceleration. PNG I/O alone outside the child cannot explain it.
Record asset download bytes, subprocess stderr on success, detector counts, provider assignment, utilization, clocks, CPU, iowait and disk.
Replay the same checksummed 5/8 fixtures on one host, cold then warm twice, alternate order, keep provider and thread counts fixed.
If warm 8/5 >2.0 for the same cast, profile detector, swapper, internal extraction and encoder separately. Stop scale-up.
If 5 and 8 are both slow, compare identical image digest on another host before changing models.

## 4. Cost and compute optimization

### Ranked opportunities, ESTIMATE at §1 inputs

|Order|Change|Before → after|Confidence|
|---|---|---|---|
|1|Fix performance tail on SL T8|$.2386 → .1199|Low, cause unresolved|
|2|Move steady T8 SL to busy dedicated 4090|$.1199 → .0898|Medium arithmetic, low hardware confidence|
|3|Cache and reuse actual inference sessions|30 s saved × $1.34/3600 = $.0112 per cold hit|Low, misses may be downloads or initialization|
|4|Standard L instead of E where explicitly allowed|[G3] $.0201 → .0005 incremental Solo 5|High for stage, unavailable under clean promise|
|5|Use 5090 only if faster per dollar|Secure .89/1.39 = .640 maximum relative time|Unknown until timed|

### Catalog economics

[PIPE] warm 200 and 310 s, [WEB] PRO $2.69/h. ESTIMATE 48 scenes, two attempts per approved duration.
- 48 × 5 s generation alone = 19,200 s, $14.35. One take each costs $7.17.
- 48 × 8 s generation alone = 29,760 s, $22.24. One take each costs $11.12.
- Both = 96 masters, 192 attempts, 13.6 GPU hours, $36.58. Three attempts each would cost $54.88.
- Add 600 s setup plus 60 s author/QA, 100 s swap and 90 s E per accepted master. Total $54.97 for 20.43 h.
- Add up to 48 × 5 min for synthetic plates = $10.76. Combined GPU envelope $65.73 before storage, art and audio.
- If every 8 s smoke takes 450 s instead of 100, add $12.55. Rejects needing full smoke add more.
- At 10,000 deliveries $65.73 contributes $.0066 each. At 1,000 it contributes $.0657. Replace the reserve accordingly.
- Stage release by demand. Start with three approved scenes then nine more. Do not preproduce long-tail variants before observing yield.

### Placement and capacity

Private batch PRO 6000 96 GB for templates. Use measured image environment [G2], verify workflow node inventory and hashes.
85.7 GB in 85.1 s was one transfer. A new region may be slower. Keep weights on persistent cache only if saved startup exceeds storage.
Use Secure by default. Community is an offline synthetic-candidate option when available. Never silently move user data between tiers.
Keep swap and E sequential on one GPU. Measured peaks [G2,B3] fit 24 GB individually. Concurrent disk, RAM and subprocess use remain UNKNOWN.
Cap at one job on 24, 32 and 96 GB initially. Trial two on 32/96 only if peak <80%, no OOM and higher completed jobs/$ at acceptable p95.
Do not co-schedule Wan and swap during benchmarking. Use separate queues for authoring and requests.

For a warm pod assume useful utilization .80, +10 s/job and 1.05× total work. Daily successes = 69120 / ((both+10) × 1.05).
Equal S/D/T 8 s mix about 187 s both → about 334 jobs/day, 2 GPUs for 500, 3 for 1,000 with little slack.
T8-only 236.1 s → about 267/day, 2 or 4 GPUs. Stress T8 540 s → about 120/day, 5 or 9 GPUs.
For SL isolated jobs use +45 s and the same occupancy target. Mixed 8 s ~284/day, 2 or 4 workers.
Provision from observed arrivals and queue p95. Raise caps before campaigns and require total account quota including authoring.
A dedicated pod needs a worker transport adapter. RealSwapProvider currently submits RunPod endpoint jobs [APP].

Break-even with equal busy seconds = .89/1.34 = 66.4% dedicated utilization before storage.
With isolated SL overhead compare 24 × .89 against jobs/day × (187+45) × 1.05 × 1.34/3600.
Threshold about 236 jobs/day per pod. Close bursts share idle and cold costs. Compare actual invoices weekly.
Scale down only surplus capacity. A permanently active Serverless worker needs its own quote. Avoid double-counting idle.

### Gate 5 settings and build gate

- Pilot min 0, max 2 workers, idle 5 s, FlashBoot explicitly on, execution timeout 900 s [CON,WEB].
- Cap queue delay at 120 s. Propose PIPELINE_POLL_MS=3000 and PIPELINE_MAX_POLLS=360 for 1080 s nominal.
- [APP] computes totalTimeoutSeconds 1200, queue expiry and reaper floor 1320. Measure DB and network overhead too.
- Enforce monotonic deadline and cancellation. A poll counter alone permits unbounded network and DB delay.
- Explicit TTL 1800 on every worker GET/PUT. Photos currently inherit 900 default while the smoke signs for 1800.
- Validate every signed URL before submit. Do not send raw keys as fallback in real mode. Scope retries to a unique attempt prefix.
- Persist provider job ID before retrying. Check status and reuse completed output. Queue retryLimit 3 can multiply cost.
- Report billable worker seconds, setup, idle and storage alongside handler wall cost. Override GPU_HOURLY_USD for the selected rate.
- Start with the [IMG] GHCR revision tag and deploy verified digest. A workflow definition is not evidence of a successful push.
- [FF] 3.7.1 force-download accepts download scope/providers and log level. Dockerfile passes processor and model switches there.
- Replace that command in a candidate image with the following parser-compatible probe and download. Verify model inventory and sizes.
- Full scope may be large. Prefer a checksum-pinned minimal cache after identifying all models loaded by the real smoke.
- Standardize on python3.11 for install and execution. Verify availability in base image before pip. worker/requirements.txt alone is insufficient.
- Move actual GPU session assertion to GPU startup. Standard hosted Docker builders may lack devices. Keep import and syntax checks in build.
- Require runtime cuDNN 9, CUDA 12 and onnxruntime-gpu 1.26.0, validate all model providers and a real inference profile.
- Bake detector, landmarker, parser, occluder, swapper, enhancer and buffalo_l evaluation assets. Deny cache misses during readiness check.
- [SW] starts a subprocess per actor. A warm Python parent alone cannot reuse these sessions. Trial persistent per-worker sessions with reset.
- Stress alternating unrelated actors. No previous image, embeddings or tracks may enter the next job.

~~~bash
cd /opt/facefusion
python3.11 facefusion.py force-download --help
python3.11 facefusion.py force-download --download-scope full
python3.11 facefusion.py headless-run --help
python3.11 -m pip check
~~~

## 5. Architecture lock recommendation

Keep Mode 1 template plus spatial swap. Selective local color integration is the first upgrade.
Pay for extra realism once during authoring wherever possible. User re-render remains a separate experiment.

|Path|Identity and light|Hair, head and body|Hands and Trio|Decision|
|---|---|---|---|---|
|Spatial swap|Measured likeness. Light can disagree at boundaries|Template silhouette fixed|Preserves approved hands. Independent actor passes|Lock|
|Swap plus local match|May reduce seams with small identity loss|Does not replace hair or head shape|Same routing, avoid overlap corrections|First challenger|
|Animate replacement|May integrate full head and illumination. Identity drift UNKNOWN|Potentially stronger profile continuity|Can redraw fingers. Independent Trio identity unproven|Solo lab only|
|VACE or Phantom guidance|Reference adherence UNKNOWN for this workflow|Potentially coherent motion, pose mismatch possible|No validated three-slot contract|Defer|
|Regenerate then swap|May rescue identity but compounds synthesis and swap defects|New anatomy must be checked per job|More opportunities for drift|Reject for Beta|

### Cold and warm comparison

ESTIMATE both stages, Solo / Duo / Trio seconds. Warm uses §1. Cold adds 30 s to swap and 120 s to diffusion based on [README,B2].
Cold excludes image provisioning and model transfers. Hybrid budget +10 s. Re-render proxy uses one Wan pass plus E.
This proxy is a planning comparison only. No Animate, Phantom or VACE measurements in these gates.

|Path|5 s warm → cold|8 s warm → cold|Warm GPU $ at proposed tier|Scale verdict|
|---|---|---|---|---|
|Swap 4090|86/115/142 → 116/145/172|132/192/236 → 162/222/266|.021–.035 / .033–.058|500–1,000 with §4 fleet|
|Hybrid 4090|96/125/152 → 126/155/182|142/202/246 → 172/232/276|.024–.038 / .035–.061|Mixed 8 s about 318/day/card|
|Single rerender PRO|252 → 372|400 → 520|.188 / .299|About 161/day/card at 8 s. 4 or 7 cards|
|Three serial generations PRO plus E|652 → 772|1020 → 1140|.487 / .762|About 64/day/card. 8 or 16 cards, no routing proof|
|One rerender plus Solo swap PRO|285 → 435|442 → 592|.213 / .330|About 146/day/card. 4 or 7 cards|

Use cold seconds × hourly / 3600 for cold cost. Example 520 s PRO = $.389 before storage.
For any row, 4090/5090/PRO Secure rates per 100 s are $.0247/.0386/.0747. Hardware-specific speed UNKNOWN.
At fixed weights, resolution and settings assume visual parity pending deterministic checks on all three cards.
24/32 GB cannot hold the measured Wan working set without changes. Offload or reduced precision could change speed or quality.
PRO offers capacity for full graph trials. It cannot guarantee better lighting or faces at identical settings.
A second person requiring another serial diffusion pass adds about 200/310 s before compositing under the proxy.
Switch only after paired owner preference ≥70%, mean gain ≥.5/5, zero routing errors, all §6 gates and p95 loaded cost ≤$.30.
Require at least 30 matched jobs per cast-duration, including adverse lighting, profiles and occlusions. Expand before claiming reliability.
First measure cross-host tails, actual billing, coverage, cold starts, blind preference, E damage, queue delays and failure rate.
No successful Solo result authorizes a Trio switch.

## 6. Prioritized action plan

Budgets are hard stop proposals, including abandoned trials. Dollar or elapsed limit wins, whichever comes first.
The budget applies only to future trials. This review executed CPU checks only.

|Order|Hypothesis and exact change|Hardware and maximum|Go/no-go|
|---|---|---|---|
|P0a|Reproduce local failures. Change soft-focus availableDurations to ["5s"] in candidate branch|Local 20 min, $0|All 8 s return 409 before charge. Existing 5 s resolve|
|P0b|Validate patch and contract. Inject absent PUT, missing photo, failed metadata and truncated mask|Local 25 min, $0|All invalid cases fail before success. Verify digest and CLI shape|
|P0c|Same-seed graph A/B then fresh §7 manifest|PRO 75 min, $3.50|No haze, self and coverage pass|
|P0d|Cold then warm repeats on accepted 5 s and diagnostic 8 s, time swap and E|Secure 4090 45 min, $1.50|Record timings, CUDA proof, route and delivery gates|
|P0e|Gate 5 real endpoint pilot after build and local tests|4090 SL 15 min, $1.50|One complete Solo and verified cleanup, no unverified success|
|P1a|Compare E, reverse and L on identical Solo, then Duo and Trio|4090 60 min, $2|Winner by §6 score and loaded cost|
|P1b|1c vs 1b vs InSwapper and 256 vs 512. Change one variable per pair|4090 60 min, $2|Per-actor improvement without seam or routing regression|
|P1c|Staggered plate vs old Trio, high strength 1 vs 2.5 as separate arm|PRO 60 min, $4|≥250 reference target and join pass|
|P2a|Clean base 12 then 20 steps vs distilled 4 and 8, BF16 isolated if time|PRO 120 min, $6|Promote only a blind winner|
|P2b|Matched Animate Solo against swap then optional local repair trial|PRO 120 min, $6|§5 switch rule. Insufficient sample means stay locked|

Minutes cover trials on a prepared environment. Engineering, reviewer scheduling and producing new plates are separate.
If a cap binds, preserve raw results and mark incomplete cells UNKNOWN. Never infer missing measurements.
P0d priority is identical Solo 5/8 repeats then Trio 8. Start B3 stress controls only with enough remaining time.
P0e uses one isolated worker, min=0, max=1 during smoke. No user traffic. Stop all pilot capacity at end.

### Release gate for every actor and both masters

1. [PIPE] Template cosine min ≥.50, no haze, minimum contrast ≥.60 of max(median, frame 0).
2. No missing track, no duplicate match, zero misrouted frames, complete mask and decoded output counts. Review all detector disagreements.
3. ≥160 px new reference, ≥250 premium, <128 hard reject. Grandfather only documented T5 waiver pending visual approval.
4. ArcFace mean ≥.45 per actor and scene mean ≥.52 [QB]. HYPOTHESIS p10 ≥.40 and no mean loss >.02 against control.
5. Original-actor drop ≥.30, flicker ≤.05. Compare stride 4 on both arms and stride 1 separately for continuity.
6. Clean absolute mean delta ≤.02 per actor. E wall ≤3× swap [G3]. Check downsampled SSIM ≥.90 [QB] before watermark.
7. ffprobe H.264 yuv420p, 720×1280 and 1080×1920, 24/1, 121 or 193 decoded frames. No unauthorized audio.
8. Inspect four-up before/after, frames 0–8, 96–106 and last frame, then synchronized real-time and half-speed playback.
9. Owner sees randomized A/B labels. Score identity, integration, motion, anatomy and continuity each 1–5.
10. Require average ≥4.0 and no visible identity switch, extra digit, flash or pasted edge. Require ≥.3 improvement to add routine processing.
11. Any missing score blocks automated release. Do not average a failed actor into a passing scene.
12. Keep per-cast cold/warm p50/p95, billed cost per delivered job, cache hit rate and success count. Tiny P0 cells are diagnostic only.

### Commands for a future isolated checkout

Use repo root, Bash on GPU hosts. Windows CPU commands below work in PowerShell.
The first two are basic validation. The third requires local evaluator weights. The handler test uses fake bytes and injected runners.

~~~powershell
python -B scripts/wan-batch.py --validate templates/beta/gate4b_manifest.json
python -B worker/test_faceswap_handler.py
python -B scripts/template-qa.py templates/beta/beta-trio/8s --sample-every 1 --out "$env:TEMP/trio-dense.json"
~~~

P0b implementation tests. Make resolver require explicit pass or documented waiver, backfill signed S5/D5 records first.
Reject stale metadata if package version or digest differs. Remove failed duration from map even when a separate guard exists.
Require lengths of photos, masks and metadata actors equal actor_count and IDs consecutive. Assert every required PUT and output key.
[APP] create validates photos in submitted order and stores reference_1 through reference_3. Recheck after queue read.
Orchestrator filters missing keys and derives defaults from remaining count. [SW] rejects excess photos but allows too few.
[HAND] currently swallows evaluation exceptions and can return keys without PUTs. [APP] accepts COMPLETED even with empty keys.
Guard both ends. Require HEAD and probe on staged results before final capture. Test replay without second debit or delivery.
Build a CPU-only image after §4 corrections, then run the GPU smoke in the matching digest.

~~~bash
docker build --platform linux/amd64 -f worker/Dockerfile.faceswap -t peach-g5:test .
docker run --rm --entrypoint python3.11 peach-g5:test /opt/facefusion/facefusion.py force-download --help
nvidia-smi --query-gpu=name,driver_version,memory.total,memory.used,utilization.gpu,power.draw --format=csv -l 1 > /tmp/gpu.csv &
MON=$!
export FACEFUSION_PYTHON=python3.11 FACEFUSION_DIR=/opt/facefusion
python3.11 -c 'import onnxruntime as o; print(o.__version__,o.get_available_providers()); assert "CUDAExecutionProvider" in o.get_available_providers()'
~~~

Provider listing is preliminary. Enable ORT profiling on real sessions in the candidate and inspect kernel providers.
Save the following helper as /tmp/measure.py on the trial worker. Use staged fixtures only, including the untracked photos.
The helper is diagnostic. Its existing nearest-box metrics do not replace the unique-assignment requirement.

~~~python
import json, os, sys, time
from pathlib import Path
from faceswap import swap
from bakeoff import _evaluate_clip, _save_4up_sbs
from faceswap_handler import _run_path_e_1080p
d, out = map(Path, sys.argv[1:3])
out.mkdir(parents=True, exist_ok=False)
m = json.loads((d/"metadata.json").read_text(encoding="utf-8-sig"))
n = m["actor_count"]
assert len(m["actors"]) == n
photos = [[str(Path("templates/gate1/photos")/p)] for p in
          ["man_b.jpg","woman_b.jpg","man_a.jpg"][:n]]
src, dst = d/"video.mp4", out/"swap.mp4"
r = swap(src, photos, d/"metadata.json", dst,
         variant=os.getenv("MODEL","hyperswap_1c_256"),
         pixel_boost=os.getenv("BOOST","512x512"),
         tracker_score=float(os.getenv("TRACK","0.30")))
print(r.total_ms, r.per_actor_ms, r.peak_vram_mb, flush=True)
_save_4up_sbs(src,dst,out/"grid.png",m["frame_count"])
print(json.dumps(_evaluate_clip(dst,photos,m,sample_every=4)),flush=True)
if os.getenv("FINISH","E") == "E":
    assert m["width"] == 720
    t = time.monotonic()
    clean = out/"clean.mp4"
    _run_path_e_1080p(dst,clean,out)
    print("E seconds",time.monotonic()-t,flush=True)
    for a in m["actors"]:
        a["bbox"] = [v*1.5 for v in a["bbox"]]
    print(json.dumps(_evaluate_clip(clean,photos,m,sample_every=4)))
~~~

~~~bash
set -euo pipefail
export PYTHONPATH="$PWD/worker"
R=$(mktemp -d)
S=templates/beta/beta-explicit-solo
for pass in cold warm1 warm2; do
  for dur in 5s 8s; do
    python3.11 /tmp/measure.py "$S/$dur" "$R/$pass-$dur" | tee "$R/$pass-$dur.log"
  done
done
python3.11 /tmp/measure.py templates/beta/beta-trio/8s "$R/trio"
kill "$MON"
~~~

Run each stage subject to the cap. Keep failed 8 s media isolated for timing only. Repeat with new accepted takes.
P1 operations below use the same shell and output directory. Count downsample time and both files for reverse.

~~~bash
mkdir "$R/rev"
ffmpeg -v error -i "$S/5s/video.mp4" -vf scale=1080:1920:flags=lanczos -c:v libx264 -crf 19 -pix_fmt yuv420p "$R/rev/video.mp4"
python3.11 scripts/template-author.py --video "$R/rev/video.mp4" --actors 1 --emit-masks --out "$R/rev"
time FINISH=off python3.11 /tmp/measure.py "$R/rev" "$R/reverse"
time ffmpeg -v error -i "$R/reverse/swap.mp4" -vf scale=720:1280:flags=lanczos -c:v libx264 -crf 19 "$R/preview.mp4"
time ffmpeg -v error -i "$R/warm2-5s/swap.mp4" -vf scale=1080:1920:flags=lanczos -c:v libx264 -crf 19 "$R/L.mp4"
for v in hyperswap_1b_256 inswapper_128_fp16; do
  MODEL="$v" FINISH=off python3.11 /tmp/measure.py "$S/5s" "$R/$v"
done
BOOST=256x256 FINISH=off python3.11 /tmp/measure.py "$S/5s" "$R/boost256"
~~~

P0e only, on the staging app host with isolated credentials and a paid endpoint.

~~~bash
node --conditions=react-server --import tsx .qa/runpod-swap-smoke.ts
~~~

[SMOKE] checks object existence and deletes test objects. Capture validation before cleanup in a candidate harness.
Smoke polls 200 times independently. Align with §4. Use thrown errors instead of process.exit inside try so finally can run.
P2 is conditional on verified model paths. Use §2 exact sampler edits and [WAN] replacement preprocessing for a single target.
Measure pose extraction, segmentation, diffusion and post-pass separately. No turnkey Animate adapter exists in the measured contract.

## 7. Gate 4c | One PRO 6000 pod

**Timebox 75 minutes or $3.50 including disk, whichever comes first.**
At [B2] $2.719/h, 75 min costs $3.40. Recalculate at allocation. Use external termination watchdog.
[G3] records a failed in-pod stop guard. Confirm independent termination, billing balance and an operator before starting.
No upload to live keys. No publish on timeout. Use the scratch directory only for this future experiment.

### Ready manifest

Save as /tmp/g4c-new.json. Save only the §2 RFC array as /tmp/g4c-patch.json.
Starts below are the existing controls. This batch tests motion and contrast. It does not guarantee the 250 px premium target.
If sizing fails, substitute a newly approved §2 plate in a separate trial with the same seed.

~~~json
{
  "gpu_hourly_usd": 2.69,
  "clips": [
    {
      "slug": "beta-explicit-solo",
      "duration": 8, "frames": 193, "segment_length": 101,
      "motion_latent_count": 1, "width": 720, "height": 1280,
      "seed": 1104,
      "workflow_file": "/tmp/g4c.json",
      "start_image": "templates/gate2/start/explicit-start-20261222-052228.png",
      "prompt": "Adult woman on the sofa in the original pose, relaxed close portrait. She breathes in slowly, blinks once, then eases her shoulders on the exhale. Eyes return to camera. Hands rest still. Locked camera, steady warm window light and natural skin texture throughout.",
      "negative": "haze, exposure pulse, zoom, cuts, face drift, waxy skin, warped hands, duplicate limbs, text"
    },
    {
      "slug": "beta-duo",
      "duration": 8, "frames": 193, "segment_length": 101,
      "motion_latent_count": 1, "width": 720, "height": 1280,
      "seed": 2203,
      "workflow_file": "/tmp/g4c.json",
      "start_image": "templates/gate2/start/duo-start-20261222-051729.png",
      "prompt": "Two adult women seated side by side. The left woman gives a small smile. The right woman responds with one slight nod. They breathe naturally and blink at different moments. Both faces remain visible in their original positions. Fixed camera, steady soft side light.",
      "negative": "haze, cuts, face crossing, synchronized movement, duplicate face, merged hands, exposure change, text"
    },
    {
      "slug": "beta-trio",
      "duration": 8, "frames": 193, "segment_length": 101,
      "motion_latent_count": 1, "width": 720, "height": 1280,
      "seed": 3303,
      "workflow_file": "/tmp/g4c.json",
      "start_image": "templates/gate2/start/trio-start-20261222-051809.png",
      "prompt": "Three adult women hold the seated group portrait. Left and right stay in their own positions. The center woman relaxes her shoulders slightly. Independent breathing and staggered blinks, three clear jawlines, eyes toward the lens, hands below faces. Continuous fixed shot, even warm daylight.",
      "negative": "haze, cuts, pan, zoom, extra person, identity drift, face overlap, fused fingers, exposure pulse, text"
    }
  ]
}
~~~

### Step 1 | Before billing

Stage exact checkout, untracked start PNGs and test photos, both graphs, manifests and local YuNet ONNX.
Use Comfy environment [G2] moem21s8xb or pinned equivalent. Require measured model files and custom nodes before paid sampling.
Use separate prepared Python environments for the API driver and authoring if needed. The commands assume python resolves appropriately.
The following small script applies only the four edits and four tests above and creates one-clip controls.

~~~bash
set -euo pipefail
python -B - <<'PY'
import json
from pathlib import Path
read = lambda p: json.loads(Path(p).read_text(encoding="utf-8-sig"))
old = read("templates/beta/gate4b_manifest.json")
g = read(old["clips"][0]["workflow_file"])
for op in read("/tmp/g4c-patch.json"):
    *parents, key = op["path"].strip("/").split("/")
    obj = g
    for part in parents:
        obj = obj[part]
    if op["op"] == "test":
        assert obj[key] == op["value"]
    else:
        assert (op["op"]=="add" and key not in obj) or (op["op"]=="replace" and key in obj)
        obj[key] = op["value"]
assert [g[str(i)]["inputs"]["model"][0] for i in (15,16,22,23)] == ["51","52","5","6"]
Path("/tmp/g4c.json").write_text(json.dumps(g))
for i, c in enumerate(old["clips"]):
    for arm in ["A","B"]:
        item = dict(c)
        if arm == "B":
            item["workflow_file"] = "/tmp/g4c.json"
        Path(f"/tmp/{arm}{i}.json").write_text(json.dumps(dict(old, clips=[item])))
PY
for m in /tmp/{A,B}{0,1,2}.json /tmp/g4c-new.json; do
  python -B scripts/wan-batch.py --validate "$m"
done
~~~

### Step 2 | Minutes 0–10

Set external deadline at provision. Verify GPU, disk, cache, Comfy health and every required class.
If setup exceeds 10 minutes with unresolved weights or nodes, stop and repair the image offline.
Use an empty scratch root to avoid accidental overwrites. Never change output suffixes on the real catalog.

~~~bash
nvidia-smi
df -h /tmp
curl -fsS http://127.0.0.1:8188/object_info > /tmp/nodes.json
python - <<'PY'
import json
g=json.load(open("/tmp/g4c.json"))
nodes=json.load(open("/tmp/nodes.json"))
for n in g.values():
    assert n["class_type"] in nodes, n["class_type"]
    for k in ("unet_name","lora_name","clip_name","vae_name"):
        if k in n["inputs"]:
            assert n["inputs"][k] in str(nodes[n["class_type"]]["input"]), n["inputs"][k]
PY
W=$(mktemp -d)
echo "$W"
runclip() {
  python -B scripts/wan-batch.py "/tmp/$1.json" --comfy-url http://127.0.0.1:8188 --out-root "$W/$1" --timeout 600
}
~~~

### Step 3 | Minutes 10–45

Run A0 then B0. Same seed 1103, start, negative, node lengths and segment-two seed. Only model branch differs.
Collect Comfy history, raw 18/25 names and graph digest. Distinguish a Comfy cache hit from a timed fresh run.
Use this analysis function after each clip. Keep QA output outside upload directories.

~~~bash
inspectclip() {
  d="$W/$1/$2/8s"
  ffprobe -v error -count_frames -show_streams -of json "$d/video.mp4" > "$W/$1-$2-probe.json"
  python -B scripts/template-author.py --video "$d/video.mp4" --actors "$3" --out "$d" --emit-masks > "$W/$1-$2-author.json"
  python -B scripts/template-qa.py "$d" --sample-every 24 --out "$W/$1-$2-qa.json"
}
runclip A0
inspectclip A0 beta-explicit-solo 1
runclip B0
inspectclip B0 beta-explicit-solo 1
~~~

Compare A0 and B0 JSON before continuing. If A0 is clean, mark cause unresolved and repeat paired on Duo.
If B0 still hazy, halt fresh batch. Inspect raw frame contrast and validate effective model branches.
If raw node 18 and the final clip are both hazy, next isolated change is 3 strength_model=1.0 on a private first-branch copy.
Clone 3 as 53 with strength_model=1.0 and link 51.inputs.model=["53",0]. Keep 3b attached to 3.
If raw is clean and output fails, isolate concat, colorspace and timestamps before spending on diffusion.
If self min <.50, check missing detections, pose, plate and track assignment. Reframe once separately or stay 5 s.
If first pair clears, execute the remaining pairs within budget. Six generations at 310 s take about 31 min before overhead.
If short of time, prioritize B1/B2 against archived A results and label historical comparisons lower confidence.

~~~bash
for arm in A1 B1; do
  runclip "$arm"
  inspectclip "$arm" beta-duo 2
done
for arm in A2 B2; do
  runclip "$arm"
  inspectclip "$arm" beta-trio 3
done
~~~

### Step 4 | Minutes 45–65

Only run fresh candidates if the patched control passes contrast and self for all casts and at least 20 minutes remain before teardown.
Do not confuse fresh prompt improvements with the causal test. Skip the batch if the timebox cannot fit it.
Use the following after reviewing the control reports. Nonzero QA findings do not make template-qa.py exit nonzero.

~~~bash
python - "$W" <<'PY'
import json,sys,pathlib
p=pathlib.Path(sys.argv[1])
for i in range(3):
    f, = p.glob(f"B{i}-*-qa.json")
    q=json.load(open(f))["templates"][0]
    assert q["pass"] and q["frame_count"]==193 and len(q["actors"])==i+1
PY
runclip g4c-new
inspectclip g4c-new beta-explicit-solo 1
inspectclip g4c-new beta-duo 2
inspectclip g4c-new beta-trio 3
~~~

### Step 5 | Minutes 65–75

Stop new sampling. Copy results, metadata, generated graph, original segments and billing record to private staging.
Terminate pod from independent controller. Verify no active worker or pod and account for persistent storage.
Perform dense CPU QA off pod. Move only passing assets into an empty approved staging tree after P0d and owner review.
Example below assumes W restored locally, d a selected candidate. Run separately for each duration and cast.

~~~bash
d="$W/g4c-new/beta-trio/8s"
python -B scripts/template-qa.py "$d" --sample-every 1 --out "$W/trio-dense.json"
ffmpeg -v error -i "$d/video.mp4" -frames:v 1 -q:v 2 "$d/poster.jpg"
node scripts/template-upload.mjs "$W/approved" --dry-run
~~~

Populate approved/<versioned-slug>/8s with poster, video, masks and signed-off metadata before dry-run.
Upload only that approved tree in a separate release. Verify all object hashes and range reads, then switch catalog atomically.
Retain old package version for rollback. If any cast fails, keep that duration unavailable for that cast.
No waiver for haze, failed self-similarity or identity leakage. Never replace a rejected scene with a different cast.

## 8. Unknowns and settled decisions

|UNKNOWN|Smallest useful measurement|
|---|---|
|Actual candidate quality|Matched plate, seed, environment and negative, blind owner replay under §6|
|Real commercial cost|Export provider seconds, storage, failed attempts and delivered count for each cast and duration|
|Cold p95 and capacity|Separate boot, queue, transfer, swap, E, evaluation and PUT histograms by digest and GPU|
|Routing safety|Dense annotated turns and occlusions. Report numerator and denominator for each cast separately|
|Model provenance|Save checksums, loader dtype, effective LoRAs, Comfy/custom-node commits and prompt history|
|Live storage, deployment and availability|Reconcile release manifest against HEAD and digest, quota and actual regional offer at launch|
|Hosted eligibility|Written coverage for content, identity, retention and region, then a non-user fixture and binding quote|

**Do not change** the template cache, ordered per-actor photos, Trio requirement, dual masters, unlock without re-render, pg-boss, R2 or Supabase.
Keep Mode 2 out of Beta and Mode 3 frozen. No paid service enters the critical path on unverified claims.
Do not treat an old QA waiver, a mock success, a detector count or a sampled mean as blanket release authority.

## 9. Owner decision sheet

|Decision|Recommended default|
|---|---|
|1. What is the service cost ceiling?|Target $.08, allow $.30 only for approved premium jobs including retries|
|2. Change the Mode 1 identity architecture?|Keep spatial swap and test selective local matching|
|3. Which scenes ship first?|Three current 5 s scenes after real-worker QA, then nine more by demand|
|4. Which duration gets the next budget?|Fix 8 s first. Defer 15 s|
|5. Accept the existing 158 px Trio waiver?|Only after dense tracking and owner review. No new sub-160 references|
|6. Spend on hosted generation or tools?|No subscription until matched win and verified scope|
|7. Include audio at Beta?|Silent until one licensed bed passes synchronization and margin tests|
|8. Permit Community infrastructure for user jobs?|No by default. Synthetic authoring only|
|9. Approve the next experiment ceiling?|P0 up to $6.50. Reassess before P1 and P2|
|10. When can a challenger replace the lock?|Require §5 paired evidence and all §6 release checks|

## 10. Evidence index

All paths are repo-relative. Keys identify measurements, implementation or external evidence. Trial prescriptions are hypotheses.
- [C] Client brief, retail, requested GPU scenarios, market screening and volume. No independent retail or regional Community inventory confirmation.
- [PIPE] docs/plan/TEMPLATE-PIPELINE.md, acceptance rows, duration tiers, warm generation and user cost tables.
- [QB] docs/plan/QUALITY-BAR.md, face_swap, upscale_1080p, golden test. Earlier x4plus, interpolation and restore proposals differ from measured Path E.
- [CON] docs/plan/GATE5-SERVERLESS-CONTRACT.md, v2 fields, timeouts and endpoint settings. Its 900 s execution exceeds 600 s app polling.
- [README] worker/FACESWAP-README.md, defaults and fresh-venv timing. Its photo validator TODO is stale.
- [G] templates/gate2/workflows/wan22_5s_i2v_a14b_4step.json and wan22_8s_svi_v2_pro.json, class_type and inputs 1–25 including 3b/4b.
- [GEN] scripts/wan-batch.py, validate_manifest, build_prompt_graph, _concat_svi_segments, run_batch. templates/gate2/gate2b_wan_runs.json clip, workflow_file and seed.
- [META] templates/beta/{batch_manifest,gate4b_manifest}.json clips and gpu_hourly_usd, */{5s,8s}/{metadata,run_record}.json actors, acceptance, seed, start_image, wall_s, cost_usd. Batch rate 1.69 differs from Secure runs.
- [AUTH] scripts/template-author.py, _cluster_tracks, _pick_best_ref, _emit_actor_mask_video, author_template and constants.
- [QA] scripts/template-qa.py, analyze_template and main. Actual max baseline supersedes median-only docstring.
- [UP] scripts/template-upload.mjs, discoverContractFiles, dryRun, verification and outFile. Discovery does not enforce QA.
- [G1] results/gate1/{summary.json,report.md}, mode, variant, pixel_boost, photos_per_slot, total_ms and metrics. Some timings null. Do not use low sampled VRAM as a capacity ceiling.
- [G2] results/gate2/{summary.json,report.md,wan_gen_stats.json,gate2b_wan_stats.json}, hardware, wan_generation, wall_s, peak_vram_mb and probe. 66,101 MiB = 64.55 GiB, not 66.1 GiB.
- [G3] results/gate3/{upscale.json,report.md}, path_L, E and reverse wall, actor deltas, mixed-card footnote and teardown incident.
- [B2] results/gate4/{summary.json,report.md,b2_results.json,template_qa.json}, swap.per_actor_ms, metrics_720p, path_E_1080p, templates and disk rate. Initial Solo 8 pass superseded by haze QA.
- [B3] results/gate4b/{summary.json,report.md,b3_results.json,*_qa.json,r2_manifest.json}, templates, actors.worst_frame, yunet_face_counts, haze_frame_count, swap and path_E_1080p. Root cause remains a hypothesis.
- [LOCAL] ffprobe stream fields on templates/beta/*/*/video.mp4. OpenCV BGR2GRAY per-frame population std divided by max(first,median), mask overlap §3 and local MD5 against objects[].md5. No live R2 reads.
- [SW] worker/faceswap.py, defaults, build_headless_cmd, measure_cold_startup_ms, run, swap and _composite_masked_swap.
- [EVAL] worker/bakeoff.py, _resolve_sample_every, _evaluate_clip, _save_4up_sbs and main. Counter increments inside rival loop.
- [HAND] worker/faceswap_handler.py, handle_job, _compute_arcface_mean, _mux_audio and _run_path_e_1080p. worker/test_faceswap_handler.py injected test passed locally.
- [IMG] worker/Dockerfile.faceswap, install, provider assertion and download RUN steps. worker/requirements.txt and .github/workflows/faceswap-image.yml tags and build target.
- [CAT] templates/beta/catalog_map.json mappings, lib/server/templates.ts templateMetadataSchema, resolveTemplateForScene and resolveLocalAudioPath. Local metadata takes precedence over R2.
- [APP] lib/server/renders/{create,orchestrator,crons}.ts, photo validation, role order, polling, capture and reaper. lib/server/providers/swap.ts payload, budget and COMPLETED. lib/server/queue.ts expiry, lib/storage/r2.ts and lib/env.ts TTL defaults.
- [SMOKE] .qa/runpod-swap-smoke.ts, photo, poll loop, HEAD and cleanup. Local untracked script. Live test unexecuted.
- [WEB] [RunPod list prices](https://www.runpod.io/pricing), [billing phases](https://docs.runpod.io/serverless/pricing), [endpoint settings](https://docs.runpod.io/serverless/endpoints/endpoint-configurations). Public rates are scenarios pending launch quote.
- [WAN] [Official Wan workflows](https://github.com/Wan-Video/Wan2.2), [I2V config](https://github.com/Wan-Video/Wan2.2/blob/main/wan/configs/wan_i2v_A14B.py). [SVI] [upstream project](https://github.com/vita-epfl/Stable-Video-Infinity). Neither verifies the local patch.
- [FF] Pinned [CLI](https://github.com/facefusion/facefusion/blob/3.7.1/facefusion/program.py), [boost choices](https://github.com/facefusion/facefusion/blob/3.7.1/facefusion/processors/modules/face_swapper/choices.py), [detector sizes](https://github.com/facefusion/facefusion/blob/3.7.1/facefusion/choices.py), [releases](https://github.com/facefusion/facefusion/releases).
- [ALT] [HunyuanVideo](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5), [LTX-2.3](https://github.com/Comfy-Org/docs/blob/main/tutorials/video/ltx/ltx-2-3.mdx), [DaSiWa](https://huggingface.co/darksidewalker/DaSiWa-WAN2.2-I2V).
- [LORA] [Adapter card](https://huggingface.co/rzgar/Wan2.2_LightX2V_4Step_Uncensored). [HOST] [Hosted listing](https://apimodels.app/models/wan-3.0-spicy). Vendor statements only.

END OF PEACH-TUNING-AUDIT.md
