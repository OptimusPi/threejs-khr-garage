import { ARCHETYPE_SPECS, type GarageMode, type VehicleArchetypeId, type VehicleLoadout } from './vehicleSpecs';
import {
  CAR_RECIPE_PRESETS,
  PICKUP_PARAMS,
  applyCarRecipe,
  formatKolmogorovGene,
  packKolmogorovGene,
  parseKolmogorovGene,
  resetBaseArchetypeLoadout,
  unpackKolmogorovGene,
  type CarRecipe,
  type ParamDef,
} from './vehicleBlueprint';
import { buildProceduralVehicle } from './vehicleBuilder';
import { exportVehicleGlb } from './glbExporter';

export interface KolmoGarageHost {
  getLoadout: () => VehicleLoadout;
  setLoadout: (patch: Partial<VehicleLoadout>) => void;
  getMode: () => GarageMode;
  setMode: (m: GarageMode) => void;
}

export interface KolmoGarageApi {
  listArchetypes(): { id: VehicleArchetypeId; label: string }[];
  getBlueprintSchema(): { params: readonly ParamDef[]; presets: string[] };
  getState(): { mode: GarageMode; gene: string; loadout: VehicleLoadout };
  getGene(): { uint32: number; hex: string };
  setGene(gene: number | string): { uint32: number; hex: string; loadout: VehicleLoadout };
  designCar(recipeOrPreset: CarRecipe | string): { gene: string; loadout: VehicleLoadout };
  setArchetype(id: VehicleArchetypeId): void;
  setMode(m: GarageMode): void;
  patchLoadout(patch: Partial<VehicleLoadout>): void;
  inspectRig(): { parts: string[]; wheels: number; thrusters: number; joints: number; massKg: number; gene: string };
  exportGlb(): Promise<{ bytes: number; valid: boolean; errors: string[] }>;
}

declare global {
  interface Window { kolmoGarage?: KolmoGarageApi }
}

export function createKolmoGarageApi(host: KolmoGarageHost): KolmoGarageApi {
  return {
    listArchetypes: () => (Object.keys(ARCHETYPE_SPECS) as VehicleArchetypeId[]).map((id) => ({ id, label: ARCHETYPE_SPECS[id].label })),
    getBlueprintSchema: () => ({ params: PICKUP_PARAMS, presets: Object.keys(CAR_RECIPE_PRESETS) }),
    getState: () => {
      const loadout = host.getLoadout();
      return { mode: host.getMode(), gene: formatKolmogorovGene(packKolmogorovGene(loadout)), loadout };
    },
    getGene: () => {
      const uint32 = packKolmogorovGene(host.getLoadout());
      return { uint32, hex: formatKolmogorovGene(uint32) };
    },
    setGene: (gene) => {
      const parsed = parseKolmogorovGene(gene);
      if (parsed === null) throw new Error(`Invalid Kolmogorov gene "${String(gene)}"`);
      const next = unpackKolmogorovGene(parsed, host.getLoadout());
      host.setLoadout(next);
      return { uint32: parsed, hex: formatKolmogorovGene(parsed), loadout: next };
    },
    designCar: (recipeOrPreset) => {
      const next = applyCarRecipe(host.getLoadout(), recipeOrPreset);
      host.setLoadout(next);
      return { gene: formatKolmogorovGene(packKolmogorovGene(next)), loadout: next };
    },
    setArchetype: (id) => {
      if (!Object.hasOwn(ARCHETYPE_SPECS, id)) throw new Error(`Unknown archetype ${id}`);
      host.setLoadout(resetBaseArchetypeLoadout(id, host.getLoadout().customShapes));
    },
    setMode: (m) => host.setMode(m),
    patchLoadout: (patch) => host.setLoadout(patch),
    inspectRig: () => {
      const loadout = host.getLoadout();
      const rig = buildProceduralVehicle(loadout);
      try {
        return {
          parts: [...rig.partsByName.keys()],
          wheels: rig.wheels.length,
          thrusters: rig.thrusters.length,
          joints: rig.joints.length,
          massKg: rig.mass.totalMassKg,
          gene: formatKolmogorovGene(packKolmogorovGene(loadout)),
        };
      } finally { rig.dispose(); }
    },
    exportGlb: async () => {
      const rig = buildProceduralVehicle(host.getLoadout());
      try {
        const { buffer, validation } = await exportVehicleGlb(rig);
        return { bytes: buffer.byteLength, valid: validation.valid, errors: validation.errors };
      } finally { rig.dispose(); }
    },
  };
}

interface ModelContextTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

export function installKolmoGarageWebMcp(host: KolmoGarageHost): () => void {
  const api = createKolmoGarageApi(host);
  window.kolmoGarage = api;
  const mc = (navigator as unknown as { modelContext?: { registerTool?: (t: ModelContextTool) => void; unregisterTool?: (name: string) => void } }).modelContext;
  const text = (v: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(v) }] });
  const tools: ModelContextTool[] = [
    { name: 'kolmo_list_archetypes', description: 'List vehicle archetypes', inputSchema: { type: 'object', properties: {} }, execute: () => text(api.listArchetypes()) },
    { name: 'kolmo_get_blueprint', description: 'Read declarative car parameter schema and preset names', inputSchema: { type: 'object', properties: {} }, execute: () => text(api.getBlueprintSchema()) },
    { name: 'kolmo_get_state', description: 'Current mode, 4-byte Kolmogorov gene, and loadout', inputSchema: { type: 'object', properties: {} }, execute: () => text(api.getState()) },
    { name: 'kolmo_design_car', description: 'Author or tune a car from a flat CarRecipe object or preset name (e.g. beige-bugatti, baja-trophy)', inputSchema: { type: 'object', properties: { preset: { type: 'string' }, recipe: { type: 'object' } } }, execute: (a) => text(api.designCar((a.preset as string | undefined) ?? (a.recipe as CarRecipe))) },
    { name: 'kolmo_set_gene', description: 'Load a car from a 4-byte uint32 Kolmogorov gene (0xXXXXXXXX)', inputSchema: { type: 'object', properties: { gene: { type: 'string' } }, required: ['gene'] }, execute: (a) => text(api.setGene(a.gene as string)) },
    { name: 'kolmo_set_archetype', description: 'Switch vehicle archetype', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, execute: (a) => { api.setArchetype(a.id as VehicleArchetypeId); return text(api.getState()); } },
    { name: 'kolmo_set_mode', description: 'Switch build | trace | paint | test | evolve', inputSchema: { type: 'object', properties: { mode: { type: 'string' } }, required: ['mode'] }, execute: (a) => { api.setMode(a.mode as GarageMode); return text({ ok: true }); } },
    { name: 'kolmo_inspect_rig', description: 'Parts, wheels, thrusters, joints, mass, and 4-byte gene', inputSchema: { type: 'object', properties: {} }, execute: () => text(api.inspectRig()) },
    { name: 'kolmo_export_glb', description: 'Export KHR glb and validate', inputSchema: { type: 'object', properties: {} }, execute: async () => text(await api.exportGlb()) },
  ];
  for (const t of tools) {
    try { mc?.registerTool?.(t); }
    catch (err) {
      if (!(err instanceof DOMException && err.name === 'InvalidStateError')) throw err;
    }
  }
  return () => {
    for (const t of tools) mc?.unregisterTool?.(t.name);
    if (window.kolmoGarage === api) delete window.kolmoGarage;
  };
}
