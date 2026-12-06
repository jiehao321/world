# Unreal Engine 5 Native Client Architecture & State Replication Spec (`WORLD 荒野纪元`)

> **Scope**: Dual-track Track 2 blueprint enabling a native **Unreal Engine 5.4+ (Lumen + Nanite + MetaHuman + Volumetric Clouds)** 《凡人修仙传》 Chinese Xianxia first-person open-world client to connect directly to the existing authoritative `@world/server` backend (`https://world.43-133-47-87.sslip.io`) with **zero backend rewrite**.

---

## 1. System Topology: Headless Authoritative World + Thin UE5 Renderer

The `@world/server` backend is strictly headless and deterministic: it owns terrain elevation grids, survival metabolism, monetary conservation (`100%` double-entry coin accounting), orderbook markets, credit/banking contracts, autonomous AI Agent brains, and delayed observer redaction (`OBSERVER_DELAY_SEC`).

```mermaid
flowchart LR
    S["Authoritative Backend<br/>@world/server (Node + SQLite WAL)"]
    W["Track 1: Browser WebGL Client<br/>Three.js PBR + HDRI + Mixamo"]
    U["Track 2: Native UE5.4+ PC Client<br/>Nanite + Lumen + MetaHuman"]
    PS["Optional: GPU Pixel Streaming 2<br/>(RTX 4090 / L40S -> WebRTC Browser)"]

    S -- "WSS /ws/observer (world_init + 150ms world_tick)" --> W
    S -- "WSS /ws/observer (world_init + 150ms world_tick)" --> U
    S -- "REST /api/v1/* (overview, agents, markets, whispers)" --> U
    U -. "Optional WebRTC Video + Input" .-> PS
```

**Zero Gameplay Logic in UE5**: The UE5 client NEVER simulates economy, HP, movement authority, or AI decisions. It purely subscribes to `/ws/observer`, reconstructs the 3D Xianxia terrain & settlements, smoothly interpolates autonomous AI cultivators, and lets players roam in PUBG-style 1st-person / sword-flight / over-the-shoulder spectate modes.

---

## 2. Coordinate System & Scale Mapping

| Concept                     | `@world/server` & `@world/shared`                                | Unreal Engine 5 (`FVector` / `FRotator`)                                                                                                     |
| --------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Handedness / Up Axis        | Right-Handed, **Y-Up**                                           | Left-Handed, **Z-Up**                                                                                                                        |
| Unit Scale                  | **1.0 unit = 1.0 meter** (`TILE_SIZE = 2m`, `WORLD_SIZE = 128m`) | **100.0 UU = 1.0 meter** (centimeters)                                                                                                       |
| Playable Extent             | `x, z ∈ [-64, +64]` meters                                       | `X, Y ∈ [-6400, +6400]` cm (with optional `×2.0` artistic grand-scale multiplier for monumental Xianxia city streets!)                       |
| Position Conversion         | `(wx, wy, wz)`                                                   | `FVector(wx * 100.0f, wz * 100.0f, wy * 100.0f)`                                                                                             |
| Facing Angle (`facing` rad) | `0 = +Z`, `atan2(dx, dz)`                                        | `YawDeg = FMath::RadiansToDegrees(FMath::Atan2(dx, dz))` mapped to UE5 actor forward `+X`: `YawUE = 90.0f - FMath::RadiansToDegrees(facing)` |

> **Recommended Xianxia Visual Scale (`WORLD_VISUAL_SCALE = 2.0`)**: Multiplying world horizontal coordinates by `200.0` cm/m (`1` server meter → `2` UE5 meters) while keeping MetaHuman character height at `180 cm` gives broad Tang-Song avenues, grand temple courtyards, and towering Karst canyons while preserving 100% spatial fidelity to server coordinates.

---

## 3. WebSocket Replication Subsystem (`UWorldReplicationSubsystem`)

Create a `UGameInstanceSubsystem` in C++ using UE5's built-in `WebSockets` and `Json` modules (`FWebSocketsModule::Get().CreateWebSocket()`):

### 3.1 Connection & Protocol Handshake

1. Open WSS connection to `wss://world.43-133-47-87.sslip.io/ws/observer`.
2. Receive initial **`world_init`** payload:
   - `terrain`: `{ seed, gridSize: 64, tileSize: 2, heights: number[], biomes: BiomeType[], fords: {gx, gz}[] }`
     → Build runtime `ALandscape` / `UProceduralMeshComponent` heightfield + PCG biome mask texture (Grass/Moss, Karst Granite, Ancient Flagstone Roads, Jade Riverbed).
   - `agents[]`: Spawn `AXianxiaCultivatorCharacter` (MetaHuman / stylized Xianxia skeletal pawn) per `PublicAgentSummary`.
   - `structures[]`: Spawn Nanite `UHierarchicalInstancedStaticMeshComponent` or Blueprint actor per `PublicStructureSummary`.
   - `resources[]`: Spawn PCG/HISM foliage & spirit-stone crystal veins per `ResourceNode`.
   - `caravans[]`, `lootBags[]`, `tribes[]`, `laws[]`, `worldTime`.
3. Stream **`world_tick`** frames (`~150ms` interval):
   - Apply `agentsDelta.upsert` / `removeIds` into a **2-snapshot interpolation ring buffer** (`INTERP_DELAY_SEC = 0.16f`) so every cultivator moves at locked 120 FPS with zero network jitter.
   - Apply `structuresDelta`, `resourcesDelta`, `lootBagsDelta`, `caravansDelta`.
   - Drive **Ultra Dynamic Sky / UE5 SkyAtmosphere + VolumetricCloud** directly from `worldTime.{hour, phase, weather, ambientTemp}` (smooth dawn/day/dusk/night solar elevation, blizzard Niagara snow, rain sheets, and mountain cloud-sea altitude).
   - Trigger Niagara VFX (`NS_SwordQiSlash`, `NS_FlyingSwordBolt`) for each `combatEffects[]` entry.
4. Optional Owner Secret Subscription (matching Web Client):
   - Send `{ "type": "subscribe_owner", "agentId": "...", "ownerSecret": "wld_live_..." }` over the same WSS connection to receive private `owner_agent_state` inner thoughts, inventory, and wallet ledgers inside a clean UMG overlay.

---

## 4. Xianxia Asset Manifest (`DataTable` Mapping)

All 16 server `BlueprintId`s map 1-to-1 to Nanite Tang-Song Chinese Xianxia architectural assemblies (`DT_XianxiaStructures`), and all 8 `ResourceKind`s map to Nanite foliage/crystal meshes (`DT_XianxiaResources`):

### 4.1 Architectural Blueprints (`DT_XianxiaStructures`)

| Server `BlueprintId` | Xianxia Building Name                   | UE5 Nanite Asset Assembly                                                           | Lumen Lighting / Niagara VFX                                   |
| -------------------- | --------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `market_hall`        | 万宝楼 (Grand Exchange Pavilion)        | 3-tier Tang-Song curved flying-eave pavilion + carved marble plinth + gilded plaque | Warm hanging palace lanterns (`RectLight` + emissive silk)     |
| `bank`               | 聚宝钱庄 (Spirit-Stone Vault Bank)      | Fortified stone & cinnabar timber hall with iron-studded vermilion gates            | Golden emissive door plaques + fluttering cloth sect banners   |
| `treasury`           | 藏宝阁 (Octagonal Treasure Pagoda)      | 3-story octagonal flying-eave pagoda with bronze spire                              | Rotating cyan Niagara spirit-array halo at spire               |
| `watchtower`         | 观星御剑台 (Starlight Watch Pagoda)     | Stone citadel tower + open wooden upper pavilion                                    | Hovering jade formation crystal beacon                         |
| `mint`               | 炼丹炼器坊 (Alchemy & Mint Hall)        | Open colonnade pavilion + bronze three-legged alchemy cauldron (`青铜炼丹炉`)       | Niagara emerald-gold spirit flames + rising incense wisps      |
| `shelter`            | 青瓦白墙修仙雅舍 (Cultivator Courtyard) | White plaster walls, dark timber beams, curved dark-jade roof tiles                 | Warm paper-lattice window glow (`NightMix` driven)             |
| `shop_stall`         | 坊市灵铺 (Market Spirit Stall)          | Lacquered timber stall, silk canopy, jade slips & elixir gourds                     | Swaying corner red palace lantern                              |
| `price_board`        | 灵石行情碑亭 (Market Notice Kiosk)      | Curved-roof timber notice pavilion + UMG 3D Widget live price ticker                | Subtle warm spot light                                         |
| `law_stele`          | 宗门律令功德碑 (Sect Law Monolith)      | Carved granite-jade stele on turtle-lotus plinth                                    | Pulsing golden emissive Daoist script shader                   |
| `campfire`           | 聚灵青铜火鼎 (Bronze Spirit Brazier)    | Ornate tripod bronze brazier on marble hearth                                       | Niagara fire & floating embers (`PointLight` flicker)          |
| `farm_plot`          | 灵草灵田 (Spirit-Herb Terraces)         | Stone-bordered terraced soil + swaying luminous spirit herbs                        | Soft drifting jade pollen motes                                |
| `workbench`          | 炼器锻造台 (Artifact Forge)             | Timber pavilion + bronze anvil & spirit hammer                                      | Warm ember glow                                                |
| `storage`            | 灵材库房 (Spirit Vault Warehouse)       | Stone & timber storehouse with curved tile roof                                     | Iron lock emblem when `locked: true`                           |
| `wall` / `gate`      | 青石宗门城墙 / 朱漆城门                 | Modular Tang-Song stone rampart + animated double vermilion gate leaf               | Gate rotation driven by `locked` boolean                       |
| `boundary_stone`     | 护山大阵阵石 (Formation Obelisk)        | Floating fractured jade monolith over carved plinth                                 | Translucent Fresnel dome / perimeter ring at `BOUNDARY_RADIUS` |

### 4.2 World Resources (`DT_XianxiaResources`)

| Server `ResourceKind`       | Xianxia Visual                     | UE5 Implementation                                                                    |
| --------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------- |
| `pine_tree`                 | 黄山迎客松 (Gnarled Cliff Pine)    | Nanite Foliage HISM with wind vertex shader                                           |
| `oak_tree`                  | 灵桃仙树 (Blossoming Spirit Peach) | Nanite Peach Tree + Niagara drifting pink petals                                      |
| `berry_bush`                | 灵草灌木 (Luminous Spirit Herbs)   | Foliage cluster with subtle emerald subsurface scattering                             |
| `wild_game`                 | 山林灵鹿 (Spirit Deer)             | Skeletal deer actor with gentle idle graze animation                                  |
| `stone_vein` / `iron_vein`  | 青岩 / 玄铁矿脉                    | Quixel Megascans mossy granite & metallic ore clusters                                |
| `silver_vein` / `gold_vein` | 中品 / 上品灵石矿脉                | Translucent crystal clusters with cyan (`silver`) / golden (`gold`) Lumen GI emission |

---

## 5. Character Pipeline: MetaHuman + Motion Matching + Flying Sword

Each autonomous AI agent (`AXianxiaCultivatorCharacter`) uses:

1. **Body & Cloth**: UE5 **MetaHuman** (or stylized Xianxia skeletal mesh) with Chaos Cloth simulation for wide Daoist sleeves, flowing robe hems (`道袍下摆`), and long silk hair ribbons (`长发飘带`), dynamically tinted via Material Instance parameters from `agent.appearance.{skinColor, hairColor, outfitColor, cloakColor, accentStyle}`.
2. **Locomotion**: UE5.4 **Motion Matching (GASP)** driven purely by interpolated world velocity (`Idle`, `Walk`, `Run`, `Pivot`, `Turn-in-Place`), plus dedicated montages for `status === 'sleeping'` (cross-legged lotus meditation `打坐吐纳`), `status === 'soul'` (floating cyan Niagara yuan-shen orb `元神出窍`), and `aggressor` combat stances.
3. **Flying Spirit Sword (`御剑飞剑`)**: Attached via spring-damped `USceneComponent` hovering behind the right shoulder with a subtle Niagara ribbon trail.
4. **1st-Person Spectate Head-Hiding**: When the player enters `spectate_fps` on a cultivator, set `HeadMesh->SetOwnerNoSee(true)` (or hide head/hair bone chain) and attach the player camera to the `head` socket so the view out of the cultivator's eyes is completely crisp.

---

## 6. Camera Pawn (`AXianxiaSpectatorPawn`) & Minimalist UMG HUD

Replicates the exact 4 camera modes implemented in the WebGL client (`apps/web/src/engine/WorldScene.ts`):

- **`FPS` (Default)**: Ground-level `180 cm` eye height walking down `太南仙坊` avenue (`WASD` + `Shift` sprint + `Space` jump + Enhanced Input mouse-look).
- **`SwordFlight` (`F` key)**: Smooth 6-DOF flying camera (`Space` ascend, `C` descend) soaring through UE5 **Volumetric Clouds (`云海`)** and Karst mountain peaks (`120 m`–`400 m` tall).
- **`Spectate_TPS` (`1`–`8` / `[` `]`)**: PUBG-style spring-arm over-the-shoulder right-offset camera (`ArmLength = 360 cm`, `SocketOffset = (0, 58, 70)`, collision probe enabled).
- **`Spectate_FPS` (`V` toggle)**: True first-person eye camera inside the autonomous AI cultivator.

---

## 7. Optional Deployment: UE5 Pixel Streaming 2 (Browser AAA without Local Install)

The current production VM (`2 vCPU, 7.5 GiB RAM, no GPU`) runs `@world/server` + the WebGL Track 1 client at near-zero cost. When ready to expose the native UE5 Lumen/Nanite client over the same public HTTPS domain:

1. Provision a single Linux GPU worker (e.g., `NVIDIA L4 / L40S / RTX 4090`, 24 GB VRAM) running the packaged UE5 Linux binary (`-RenderOffScreen -PixelStreamingURL=ws://127.0.0.1:8888`) pointed at `wss://world.43-133-47-87.sslip.io/ws/observer`.
2. Proxy `/ue5/` on Nginx to the UE5 Pixel Streaming 2 Signalling Server (WebRTC + TURN), giving any browser instant AAA Lumen/Nanite 1080p60 access while keeping `@world/server` as the single authoritative world truth.
