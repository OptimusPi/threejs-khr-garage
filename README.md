# `threejs-khr-garage` — Kolmogorov Car Maker, Segmenter & 3D Evolution Silo

Maker workbench for authoring, segmenting, tuning, racing, evolving, and exporting `[1, 1, 1]` unit-scale SI (`+Y` up, `+Z` forward, `y = 0` `<ShapeCastWheel>` tire crown) `KHR_physics_rigid_bodies` + `OMI_vehicle_wheel` `.glb` vehicles on `@khr3/core`, `@pinkaphant/ecctrl`, `@khr3/roads`, and `@khr3/c12`.

## Source Modules

- **4-Byte (`uint32`) Car Gene & Procedural Builder** — [`./src/engine/vehicleBlueprint.ts`](./src/engine/vehicleBlueprint.ts), [`./src/engine/vehicleBuilder.ts`](./src/engine/vehicleBuilder.ts), [`./src/engine/vehicleSpecs.ts`](./src/engine/vehicleSpecs.ts), [`./src/engine/wheelMaker.ts`](./src/engine/wheelMaker.ts), [`./src/engine/massInertia.ts`](./src/engine/massInertia.ts)
- **Drive Curves, 1-Byte `CurveLUT` Tuner & KHR `.glb` Exporter** — [`./src/engine/driveCurves.ts`](./src/engine/driveCurves.ts), [`./src/engine/kolmogorovTune.ts`](./src/engine/kolmogorovTune.ts), [`./src/engine/glbExporter.ts`](./src/engine/glbExporter.ts), [`./src/components/TuneLutModal.tsx`](./src/components/TuneLutModal.tsx)
- **2D/3D Sheet-Metal CAD, Concave `.glb` Door Cutter, Shell Tracer & Mesh Segmenter** — [`./src/engine/shapeCad.ts`](./src/engine/shapeCad.ts), [`./src/engine/cadLoft.ts`](./src/engine/cadLoft.ts), [`./src/engine/doorCutter.ts`](./src/engine/doorCutter.ts) (exact concave earcut + `MeshBVH` outer-skin depth gate + `64 mm` mitered B-pillar jambs + `@khr3/core@0.3.2` 3-stage `CLICK-CLACK` door detents & striker slam impulse), [`./src/engine/shellTracer.ts`](./src/engine/shellTracer.ts), [`./src/engine/paintSegmenter.ts`](./src/engine/paintSegmenter.ts), [`./src/engine/paintVehicleRig.ts`](./src/engine/paintVehicleRig.ts), [`./src/engine/meshDecimator.ts`](./src/engine/meshDecimator.ts)
- **10-Car Full-Contact 3D Evolution Arena & Speedway** — [`./src/engine/evoCourse.ts`](./src/engine/evoCourse.ts), [`./src/engine/evoAutopilot.ts`](./src/engine/evoAutopilot.ts), [`./src/engine/evoGenetics.ts`](./src/engine/evoGenetics.ts), [`./src/engine/evoProtocol.ts`](./src/engine/evoProtocol.ts), [`./src/components/EvolutionSceneLayer.tsx`](./src/components/EvolutionSceneLayer.tsx), [`./src/worlds/speedway/SpeedwayWorld.tsx`](./src/worlds/speedway/SpeedwayWorld.tsx)
- **Cloudflare Edge Room, 3D PNG OpenGraph Renderer & Headless Sim Worker** — [`./worker/index.ts`](./worker/index.ts), [`./worker/EvolutionRoomDO.ts`](./worker/EvolutionRoomDO.ts), [`./worker/ogRenderer.ts`](./worker/ogRenderer.ts), [`./sim-worker/server.ts`](./sim-worker/server.ts), [`./wrangler.jsonc`](./wrangler.jsonc)
- **Specs & Contracts** — [`./AGENTS.md`](./AGENTS.md), [`./docs/BOX_KHR_CAR_3D_EVOLUTION_SPEC.md`](./docs/BOX_KHR_CAR_3D_EVOLUTION_SPEC.md)

## Scripts

```bash
npm install
npm run dev          # Vite workbench on http://localhost:3001
npm run lint         # tsc --noEmit (client + worker)
npm test             # Node/TSX CAD, KHR & evolution test suite
npm run build        # Production Vite bundle
npm run deploy       # Build + npx wrangler deploy (https://khr-garage.optimuspi.workers.dev)
```
