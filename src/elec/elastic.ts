// The run panel's side of the elastic parts (parts/elastic.ts, elastic.ts): a mainspring's Wind
// buttons and what it holds, a coil spring's length and force, an escapement's beat.
import type { PartView } from '../views';
import type { Circuit, Device } from './circuit';
import type { DeviceMaker } from './devices';

const TAU = 2 * Math.PI;

function mainspringDevice(v: PartView): Device {
  const uid = v.inst.uid;
  let c: Circuit | null = null;
  const springs = () => c?.sim.elastic.springsOf(uid) ?? [];
  const press = (turns: number) => (down: boolean) => {
    if (!down || !c) return;
    if (turns) c.sim.elastic.wind(uid, turns);
    else c.sim.elastic.letDown(uid);
  };
  return {
    view: v,
    drive(cc) { c = cc; },
    controls: () => [
      { kind: 'button', label: 'Wind 1/2 turn', press: press(0.5) },
      { kind: 'button', label: 'Wind 2 turns', press: press(2) },
      { kind: 'button', label: 'Let down', press: press(0) },
    ],
    status: () => {
      const st = springs()[0];
      if (!c || !st) return ['not running'];
      if (st.broken) return ['broken'];
      const r = c.sim.elastic.reading(st);
      const up = (st.wind - st.total) / TAU;
      const max = st.def.maxWind ? st.def.maxWind / TAU : 0;
      return [
        `${up.toFixed(2)} turns wound${max ? ` of ${max.toFixed(1)}` : ''}`,
        `${Math.abs(r.force * 1000).toFixed(1)} N*mm (${((Math.abs(r.force) * 1e7) / 9.81e5).toFixed(3)} kg*cm)`,
        `${r.energy.toFixed(1)} mJ stored`,
        `${st.def.info ? 'hub' : 'barrel'} turned ${(st.total / TAU).toFixed(2)} turns`,
        ...(st.def.info ?? []),
      ];
    },
  };
}

function coilSpringDevice(v: PartView): Device {
  const uid = v.inst.uid;
  let c: Circuit | null = null;
  return {
    view: v,
    drive(cc) { c = cc; },
    status: () => {
      const st = c?.sim.elastic.springsOf(uid)[0];
      if (!c || !st) return ['not running'];
      if (st.broken) return ['snapped'];
      const r = c.sim.elastic.reading(st);
      const L0 = st.def.restLen !== undefined ? st.def.restLen * 10 : Number(v.inst.params.length ?? 30);
      return [`${(L0 + st.total * 10).toFixed(1)} mm long`, `${Math.abs(r.force).toFixed(2)} N ${r.disp < 0 ? 'pushing' : 'pulling'}`, ...(st.setTold ? ['took a set'] : []), ...(st.def.info ?? [])];
    },
  };
}

/** an imported 3D model set to be a spring: the coil spring's or the mainspring's panel */
export function modelSpringDevice(v: PartView): Device | null {
  const e = v.inst.params.elastic;
  if (e === 'coil') return coilSpringDevice(v);
  if (e === 'spiral') return mainspringDevice(v);
  return null;
}

function escapementDevice(v: PartView): Device {
  const uid = v.inst.uid;
  let c: Circuit | null = null;
  return {
    view: v,
    drive(cc) { c = cc; },
    status: () => {
      const r = c?.sim.elastic.escReading(uid);
      if (!r) return ['not running'];
      return [r.bpm ? `ticking: ${r.bpm.toFixed(1)} beats a minute` : r.beats > 1 ? 'stopped' : 'starting', `swing ${r.swing.toFixed(1)} deg`];
    },
  };
}

export const ELASTIC_DEVICES: Record<string, DeviceMaker> = {
  mainspring: (v) => mainspringDevice(v),
  'coil-spring': (v) => coilSpringDevice(v),
  escapement: (v) => escapementDevice(v),
};
