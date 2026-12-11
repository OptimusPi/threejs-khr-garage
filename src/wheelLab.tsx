import { useMemo, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { buildMonsterTireGroup, DEFAULT_MONSTER_TIRE, monsterTireTriangleCount, TIRE_PRESETS, type LugStyle, type MonsterTireSpec } from './engine/monsterTire';

/** Dev-only Wheel Lab: open /wheel-lab.html on the Vite dev server. */
function Tire({ spec, x, side }: { spec: MonsterTireSpec; x: number; side: 1 | -1 }) {
  const group = useMemo(() => buildMonsterTireGroup(spec, side, side > 0 ? 'Tire_L' : 'Tire_R'), [spec, side]);
  return <primitive object={group} position={[x, spec.radius * 1.1, 0]} />;
}

const SLIDERS: [keyof MonsterTireSpec, string, number, number, number][] = [
  ['sides', 'Sides', 6, 24, 1],
  ['lugs', 'Lug pairs', 0, 24, 1],
  ['lugHeight', 'Lug height', 0, 0.25, 0.01],
  ['lugSkew', 'Lug skew', -0.6, 0.6, 0.02],
];

function WheelLab() {
  const [spec, setSpec] = useState<MonsterTireSpec>(DEFAULT_MONSTER_TIRE);
  const tris = monsterTireTriangleCount(spec);
  return (
    <div style={{ position: 'fixed', inset: 0, background: '#1d1f24', color: '#eee', fontFamily: 'system-ui' }}>
      <Canvas camera={{ position: [2.2, 1.2, 2.2], fov: 40 }} shadows>
        <ambientLight intensity={0.5} />
        <directionalLight position={[3, 5, 2]} intensity={2} castShadow />
        <Tire spec={spec} x={0.45} side={1} />
        <Tire spec={spec} x={-0.45} side={-1} />
        <mesh rotation-x={-Math.PI / 2} receiveShadow>
          <planeGeometry args={[8, 8]} />
          <meshStandardMaterial color="#2b2e35" />
        </mesh>
        <OrbitControls target={[0, spec.radius, 0]} />
      </Canvas>
      <div style={{ position: 'absolute', top: 12, left: 12, background: '#0008', padding: 12, borderRadius: 8, width: 240 }}>
        <b>Wheel Lab: monster tire</b>
        <div style={{ margin: '6px 0 10px' }}>{tris} tris per tire · {tris * 4} for four</div>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 }}>
          {Object.keys(TIRE_PRESETS).map((k) => (
            <button key={k} onClick={() => setSpec(TIRE_PRESETS[k])}>{k}</button>
          ))}
        </div>
        <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
          Lug style{' '}
          <select value={spec.lugStyle ?? 'block'} onChange={(e) => setSpec({ ...spec, lugStyle: e.target.value as LugStyle })}>
            <option value="split">split (20 / pair)</option>
            <option value="block">block (16 / chevron)</option>
            <option value="notch">notch (14)</option>
            <option value="tractor">tractor (12)</option>
            <option value="ramp">ramp (8)</option>
          </select>
        </label>
        {SLIDERS.map(([key, label, min, max, step]) => (
          <label key={key} style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
            {label}: {spec[key] as number}
            <input type="range" min={min} max={max} step={step} value={spec[key] as number} style={{ width: '100%' }}
              onChange={(e) => setSpec({ ...spec, [key]: Number(e.target.value) })} />
          </label>
        ))}
        <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
          <input type="checkbox" checked={spec.twist ?? false} onChange={(e) => setSpec({ ...spec, twist: e.target.checked })} /> antiprism twist (free zigzag)
        </label>
        <label style={{ fontSize: 13 }}>
          <input type="checkbox" checked={spec.openInboard} onChange={(e) => setSpec({ ...spec, openInboard: e.target.checked })} /> open inboard (−{Math.round(spec.sides)} tris)
        </label>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(<WheelLab />);
