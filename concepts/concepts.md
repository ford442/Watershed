# Concept Art & References

## Active Reference (Creek Canyon Prototype)

**`01_kinetic_flume.png`**:
*   **Role:** Primary visual target for the current prototype.
*   **Description:** First-person POV, sliding down a narrow, natural rock flume. Steep walls, mossy rock, rushing water.
*   **Key Elements:** Narrow channel, high verticality, sense of speed/motion.

---

## Other Concepts

**`02_waterfall_dive.png`**:
Third-person action shot from behind the character. The character is mid-air, diving off a high mossy cliff into a massive, thundering waterfall below. Vertigo inducing.

**`03_raft_journey.png`**:
Wide angle landscape shot. A turbulent, wide river winding through a majestic mountain valley at sunset. Epic scale.

## Image Generation Prompts
(These prompts were used to generate the reference images)

*   **01_kinetic_flume.png:** First-person POV, hyper-realistic video game screenshot. The player's legs are visible, clad in wet technical gear, sliding feet-first down a narrow, natural rock flume filled with rushing white water. The rock walls are tight, covered in dripping emerald moss. Motion blur on the edges. The water is churning and realistic. 8k resolution, Unreal Engine 5 render.

---

## Per-biome reference board (visual brief, phase A)

One mood frame per biome, and the fixed in-game pose whose still is judged against it.
Each pose is a `20_biome_<id>` shot in `verification/visual_smoke.mjs`: a map's start segment, a
launch hour and the runner's default look. It is captured with `pnpm test:visual-smoke:biomes` against a running `pnpm preview`. A pose
is **blessed** when the owner commits its capture as a baseline:

```bash
UPDATE_BASELINES=1 VISUAL_BIOME_POSES=1 VISUAL_ONLY=20_biome_<id> node verification/visual_smoke.mjs
```

Until then the shot reports `awaiting-blessing` instead of failing.

| Biome | Mood frame | Pose | What the still must show |
|-------|-----------|------|--------------------------|
| `canyonSummer` | `01_kinetic_flume.png` (**missing from the repo: the owner's to re-add**); `image (6).webp` for the waterfall beat | none yet (see below) | Mossy walls, dark wet rock at the waterline, tan rim; white water clumping along the banks |
| `canyonAutumn` | **none yet: the owner's choice** | none yet (see below) | Warm ochre moss, drier rim |
| `slotCanyon` | `image (4).webp` | none yet (see below) | Banded red rock, dark wet base, glowing upper walls |
| `glacier` / `glacialMelt` | `image (3).webp` | glacial start, 10:00 (and meander start for `glacier`) | Subsurface blue in the ice, sharp specular, slush in the water |
| `lumberFlume` | `image (5).webp` | lumber start, 09:00 | Wet-dark planks where the flume leaks, moss on the timbers, mist |
| `hydroDam` | **none yet: the owner's choice** | hydro start, 13:00 | Streaked, stained concrete; a release visibly wets the walls |
| `delta` | `03_raft_journey.png` (**missing from the repo**) | delta start, 18:00, raft | A long, soft, warm horizon at sunset; glassy water |
| `alpineSpring` | `image (7).webp` | none (no authored map) | Meadow banks, clear shallow water |
| `cavern` / `midnightMist` | `image (8).webp`, `image (9).webp` | none (glacial seg 1 is a cavern; mid-map) | Dark, cool walls; light shafts |

**Poses past a map's opening segment:** in the harness, `teleportToSegment` to the start
segment ends the run, and a teleport deep into a map ends in an out-of-bounds wipeout. So
summer, autumn and slot canyon, which sit mid-meander, have no stable pose yet. They need a
harness way to start a run *at* a segment, which is follow-up work.
