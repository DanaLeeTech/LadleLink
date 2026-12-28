# Thermomix model specs for LadleLink

Researched 18 Dec 2026. Official Vorwerk / Thermomix sources first (instruction manuals, Vorwerk support/help centre, Vorwerk press information, Cookidoo AU), then reputable secondary sources. Every value lists its source. **UNVERIFIED** means no official source confirmed it; the seed JSON keeps that flag and the app must not present it as fact.

Machine-readable seeds: \`thermomix-profiles.json\` (model profiles) and \`techniques.json\` (technique library).

## Sources

| Key | Source | Type |
| --- | --- | --- |
| TM31 manual | Operation Manual TM31 (2007), pp. 15, 30–34, via ManualShelf / ManualsLib copies: https://www.manualshelf.com/manual/thermomix/tm31/operation-manual-english/page-15.html , https://www.manualslib.com/manual/802697/Vorwerk-Thermomix-Tm-31.html?page=30 (…page=31, 32, 33, 34) | Official manual (third-party copy) |
| TM5 manual (AU) | https://cdn.shopify.com/s/files/1/0082/8152/2236/files/Australian-Instruction-Manual-TM5-V4.pdf | Official manual (Australian) |
| TM6 manual (AU/NZ) | https://cdn.shopify.com/s/files/1/0082/8152/2236/files/TM6_digital_manual_MAU_-Australian-and-Chinese.pdf | Official manual (Australian) |
| TM6 temps | https://globalsupport.vorwerk.com/hc/en-us/articles/360005277840-What-are-the-different-temperature-settings-for-the-TM6 | Vorwerk help |
| TM6 high temp manual | https://support-france.vorwerk.com/hc/en-us/articles/17380599117340-Why-are-high-temperatures-not-available-for-manual-cooking-on-my-Thermomix-TM6 | Vorwerk help |
| TM6 High Temperature mode | https://cookidoo.ch/foundation/en/pages/tm6-modes-explained-high-temperature | Cookidoo (official) |
| TM6 modes | https://support-gb.vorwerk.com/hc/en-gb/articles/18203352163868-What-modes-are-available-on-the-Thermomix-TM6 , https://cookidoo.com.au/foundation/en-AU/pages/tm6-modes-explained | Vorwerk help / Cookidoo AU |
| TM6 Slow Cook / Fermentation | https://cookidoo.com.au/foundation/en-AU/pages/tm6-modes-explained-slow-cook , https://cookidoo.com.au/foundation/en-AU/pages/tm6-modes-explained-fermentation | Cookidoo AU |
| TM7 press info | https://www.vorwerk.com/de/de/c/dam-home/newsroom/downloads/thermomix/hintergrundinformation_thermomix-zahlen-daten-fakten.pdf | Vorwerk press (Feb 2025) |
| TM7 specs | https://service.thermomix.com/hc/en-us/articles/45021284196499-What-are-the-technical-specifications-of-the-new-Thermomix-TM7 | Vorwerk US support |
| TM7 modes | https://globalsupport.vorwerk.com/hc/en-us/articles/18508467938972-What-modes-are-available-on-the-new-Thermomix-TM7 | Vorwerk help |
| TM7 speed | https://globalsupport.vorwerk.com/hc/en-us/articles/22072688552604-What-is-the-speed-range-and-maximum-speed-of-the-TM7 | Vorwerk help |
| TM7 temps | https://globalsupport.vorwerk.com/hc/en-us/articles/22782044570780-Questions-about-TM7-Temperatures-and-Heating | Vorwerk help |
| TM7 functions | https://globalsupport.vorwerk.com/hc/en-us/articles/22779771378076-What-to-know-about-functionalities-and-modes-of-TM7 | Vorwerk help |
| TM7 Varoma | https://support-gb.vorwerk.com/hc/en-gb/articles/18964979813916-All-about-the-TM7-Varoma | Vorwerk UK help |
| RPM table | https://support-espana.vorwerk.com/hc/es/articles/18066885662748 | Vorwerk Spain help |
| TM5 Varoma | https://support-france.vorwerk.com/hc/en-us/articles/17380588219932-Why-is-my-Thermomix-TM5-not-reaching-120-C-or-the-Varoma-temperature | Vorwerk help |
| Blend/Turbo | https://cookidoo.com.au/foundation/en-AU/articles/blend-and-turbo-mode | Cookidoo AU |
| Cheat sheet | https://cdn.shopify.com/s/files/1/2522/7200/files/TM_Speed_And_Temp_Cheat_Sheet.pdf?v=1636093977 | Secondary (TM Essentials AU) |
| Bec's Table | https://becs-table.com.au/thermomix-evolution-tm5-tm6-and-tm7/ | Secondary (AU) |

Not reachable during research: the iFixit copies of the manuals and support.vorwerk.com returned bot-check pages, and the TM7 manual PDF link could not be extracted. TM7 values therefore come from Vorwerk press/help pages, not the TM7 manual.

## TM31

| Item | Value | Status | Source |
| --- | --- | --- | --- |
| Bowl max capacity | 2.0 L | verified | TM31 manual p. 15 |
| Temperature | Buttons 37, 50, 60, 70, 80, 90, 100 °C + Varoma | verified | TM31 manual p. 30 |
| Varoma | Setting; can exceed 100 °C depending on ingredients; steaming and sautéing | verified | TM31 manual pp. 30, 32 |
| Above 120 °C | No | verified | TM31 manual p. 30 |
| Speeds | Gentle stir (40 rpm), 1–10, Turbo 10,200 rpm | verified | TM31 manual pp. 32–33, RPM table |
| Reverse | Yes, any speed | verified | TM31 manual p. 34 |
| Turbo | Held button; selector at 5 or above; not in dough mode | verified | TM31 manual p. 33 |
| Modes | Dough, Turbo | verified | TM31 manual pp. 33–34 |
| Dough mode | Only below 60 °C; heating blocked | verified | TM31 manual p. 34 |
| Hot contents | Soft start above 60 °C; no Turbo/abrupt speed-up on hot food not heated in the bowl | verified | TM31 manual pp. 31, 33 |
| Soft heating | Speeds 2 and 3 | verified | TM31 manual p. 31 |
| Half speeds | — | UNVERIFIED | — |
| Timer increments | — | UNVERIFIED | — |
| Butterfly whisk max speed | — | UNVERIFIED | — |

## TM5

| Item | Value | Status | Source |
| --- | --- | --- | --- |
| Bowl max capacity | 2.2 L | verified | TM5 manual (AU), Technical data |
| Temperature | 37 °C to 120 °C; 120 °C recommended for sautéing | verified | TM5 manual (AU) |
| Temperature steps | — | UNVERIFIED | not listed in manual text |
| Varoma | Setting for steaming/reducing; up to 120 °C depending on ingredients | verified | TM5 manual (AU), TM5 Varoma help |
| Speeds | Gentle stir (40 rpm), 1–3 stirring, 4–10 mixing/blending, Turbo 10,700 rpm (0.5/1/2 s) | verified | TM5 manual (AU), RPM table |
| Reverse | Yes, any speed | verified | TM5 manual (AU) |
| Modes | Turbo, Dough (later Cook-Key updates added modes — which is UNVERIFIED) | verified | TM5 manual (AU) |
| Hot contents | Only low speeds (gentle stir–6) above 60 °C or Varoma; heating off above speed 6; Turbo off above 60 °C | verified | TM5 manual (AU) |
| Dough mode | Only below 60 °C; heating, Turbo, reverse off | verified | TM5 manual (AU) |
| Butterfly whisk | Do not exceed speed 4 | verified | TM5 manual (AU) |
| Timer | Up to 99 min; 1 s / 10 s / 30 s / 60 s increments by range | verified | TM5 manual (AU) |
| Half speeds | — | UNVERIFIED | — |

## TM6

| Item | Value | Status | Source |
| --- | --- | --- | --- |
| Bowl max capacity | 2.2 L | verified | TM6 manual (AU/NZ), Technical data |
| Temperature | 37 °C lowest; 120 °C for sautéing; Varoma highest manual setting | verified | TM6 temps, TM6 high temp manual |
| High temperature | Up to 160 °C in High Temperature mode, only inside Guided Cooking, not manual cooking | verified | TM6 temps, TM6 high temp manual, TM6 High Temperature mode |
| Temperature steps | — | UNVERIFIED | not listed in manual text |
| Speeds | Gentle stir (0.5, 40 rpm), 1–10, Turbo 10,700 rpm | verified | TM6 manual (AU/NZ), RPM table |
| Reverse | Yes, any speed | verified | TM6 manual (AU/NZ) |
| Modes | Warm-up, Thicken, Rice cooker, Egg boiler, Fermentation, Sous-vide, Slow cook, Blend, Dough, Turbo, Pre-clean, Kettle, Peeler, High temperature, Steaming, Sugar stages (+ slicing/grating/spiralizing with accessories) | verified | TM6 modes, Cookidoo AU modes |
| Slow cook | 1–8 h, 37–98 °C, up to 800 g meat | verified | TM6 Slow Cook |
| Fermentation | Up to 12 h, 37–70 °C | verified | TM6 Fermentation |
| Hot contents | No Turbo for hot food/liquid over 60 °C; heating off above speed 6; low speeds (to 6) in Varoma mode | verified | TM6 manual (AU/NZ) |
| Butterfly whisk | Do not exceed speed 4 | verified | TM6 manual (AU/NZ) |
| Half speeds | — | UNVERIFIED | gentle stir labelled 0.5 only |
| Timer increments | — | UNVERIFIED | — |

## TM7

| Item | Value | Status | Source |
| --- | --- | --- | --- |
| Bowl max capacity | 2.2 L (one blog says 2.1 L; official used) | verified | TM7 press info, TM7 specs |
| Temperature | 37 °C to 120 °C; up to 160 °C "via a mode" | verified | TM7 press info, TM7 temps |
| 160 °C in manual cooking | — | UNVERIFIED | press says via a mode; advisor blog says Browning is manual on TM7 |
| Temperature steps | — | UNVERIFIED | — |
| Browning | Up to 160 °C, two browning types | verified | TM7 press info, TM7 modes |
| Open Cooking | Up to 100 °C, no blade rotation, lid off | verified | TM7 modes |
| Varoma | Used via Steaming mode (not a temperature above 120 °C); steaming max speed 5; Varoma set 6.8 L with tray | verified | TM7 Varoma, TM7 specs |
| Speeds | 40 to 10,700 rpm; speed 10 = 10,200; same settings as before; Turbo 10,700 | verified | TM7 press info, TM7 speed |
| Half speeds | Probably (Vorwerk mentions speed 6.5) | UNVERIFIED | TM7 temps |
| Reverse | Yes | verified | TM7 press info, TM7 functions |
| Modes | Manual, Open Cooking, Browning, Steaming, Dough, Blend, Egg boiler, Kettle, Thicken, Rice cooker, Slow cook, Sous-vide, Fermentation, Warm up, Turbo, Pre-clean (+ accessory modes, Sugar stages guided only) | verified | TM7 modes |
| Hot contents | No heating from speed 6.5 to 10; Turbo disabled above 60 °C; speed increases delayed above 60 °C | verified | TM7 temps, TM7 functions, TM7 speed |
| Dough mode | Only below 60 °C; no heating | verified | TM7 functions |
| Butterfly whisk max speed | — | UNVERIFIED | — |
| Timer increments | — | UNVERIFIED | — |

## Implications for conversion

- Manual-cooking ceiling: TM31 = 100 °C + Varoma; TM5, TM6, TM7 = 120 °C. 160 °C is mode-bound (TM6 Guided Cooking only; TM7 Browning mode). Default: never emit >120 °C; offer Browning only as a flagged mode step on TM7.
- Speeds above 6 cannot heat (TM5/TM6 "higher than 6"; TM7 "from speed 6.5"). Above 60 °C keep speeds low (≤6) and never Turbo.
- Dough mode only below 60 °C.
- Bowl capacity: 2.0 L (TM31), 2.2 L (TM5/TM6/TM7) — flag recipes whose total volume likely exceeds it.

## Technique library basis

\`techniques.json\` seeds 27 techniques. A few settings are stated by official sources (Turbo pulses, dough mode, reverse/gentle stir, Varoma steaming, Slow cook and Fermentation ranges). Most speed/time pairings are **typical** Thermomix practice, taken from the TM Essentials AU cheat sheet and common recipe usage; \`whip_cream\` (speed 3.5) is **UNVERIFIED**. Dana should review the library against her own Thermomix once it arrives.
