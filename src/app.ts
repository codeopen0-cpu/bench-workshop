// Bench Workshop: the app. Build mode (place, glue, move, edit parts) and run mode (physics, motors,
// push things around with the mouse). The project (project.ts) is the single source of truth: the 3D
// view is rebuilt from it after every change, and a run never changes it.
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { Circuit, type Device } from './elec/circuit';
import { DEVICE_MAKERS, type DeviceHooks } from './elec/devices';
import { EXAMPLES } from './examples';
import { openText, saveText } from './files';
import { Dock } from './ui/dock';
import { LibrariesWindow } from './ui/libraries';
import { importKicad, importModel, makePart } from './ui/partmaker';
import { applyUiScale, autoUiScale, setUiScale, uiScaleSetting, watchUiScale } from './ui/uiscale';
import { PadInput } from './ui/gamepad';
import { Instruments } from './ui/instruments';
import { openSheets } from './ui/sheets';
import { ControlApi } from './net/api';
import { WebView } from './ui/webview';
import { CheckWindow } from './ui/checkwin';
import { Tutorial } from './ui/tutorial';
import { checkCircuit } from './elec/check';
import { BenchNetwork, DEFAULT_WIFI } from './net/wifi';
import { fetchRegistry, installed, installFromRegistry, librariesUsed, missingTypes, onLibrariesChanged } from './lib/store';
import { cameraHook } from './lib/runtime';
import { benchAudio } from './lib/sound';
import { snapToHoles } from './parts/breadboard';
import { addPinMarkers, bendWorld, jumperShort, pinDef, pinFacing, pinWorld, removePinMarkers, WIRE_COLORS, WireLayer, wireReach } from './wiring';
import { PLUG_L } from './cable';
import { CATEGORIES, PART_BY_ID, PARTS } from './parts/catalog';
import { materialChoices } from './parts/heat';
import type { PartType, Q4, V3 } from './parts/types';
import { JUMPER_LENGTHS, newProject, newUid, parentFirst, plugged, subtree, uniqueName, validate, wireLengthFor, type Band, type PartInst, type PinRef, type Project, type Wire } from './project';
import { Sim, STEP } from './sim';
import { BAND_KINDS, bandK, bandLook, bandMesh, placeBand } from './elastic';
import { afterShelf, chemistryOf } from './parts/power';
import { DEFAULT_GLUE, findBonds, GlueCheck, GLUES } from './glue';
import { LoadsPanel, LoadWatch } from './ui/loads';
import { BalanceView } from './ui/balance';
import { Stage } from './stage';
import { HandModel } from './hand';
import { PinGraph } from './ui/pingraph';
import { disposeView, makeView, setHighlight, viewMeshes, type PartView } from './views';

type Mode = 'build' | 'run' | 'paused';
const AUTOSAVE_KEY = 'bench-workshop.autosave';
// (assigning a string to `style` sets its cssText, as in HTML)
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: (Node | string)[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) (e as any)[k] = v;
  for (const c of kids) e.append(c);
  return e;
};

export class App {
  stage: Stage;
  project: Project = newProject();
  views = new Map<string, PartView>();
  mode: Mode = 'build';
  selected: string | null = null;
  placing: { type: PartType; ghost: PartView; spin: number; valid: boolean; hit: ReturnType<Stage['pick']> } | null = null;
  gluing: string | null = null; // picking what the selected part gets glued to
  belting: string | null = null; // picking the pulley the selected one gets a belt to
  /** stretching a rubber band: picking its first end, then its second */
  banding: { from: Band['a'] | null } | null = null;
  /** a game pad / the keyboard playing a PS2 controller library's receiver */
  private pad = new PadInput();
  /** the control API: the bench driven by programs on this PC (toolbar: API) */
  api = new ControlApi({
    mode: () => this.mode,
    time: () => this.sim?.time ?? 0,
    project: () => this.project,
    run: () => this.run(),
    stop: () => this.stop(),
    pause: () => this.pause(),
    advance: (s) => this.advance(s),
    bodies: (uid) => {
      const out: { name: string; rb: any }[] = [];
      for (const [k, g] of ((this.sim as any)?.byKey ?? new Map()) as Map<string, any>) if (k.startsWith(uid + '/')) out.push({ name: k.slice(uid.length + 1), rb: (g as any).rb });
      return out;
    },
    pose: (uid) => {
      const v = this.views.get(uid);
      if (!v) return null;
      v.root.updateWorldMatrix(true, false);
      const p = new THREE.Vector3(), q = new THREE.Quaternion();
      v.root.matrixWorld.decompose(p, q, new THREE.Vector3());
      const r3 = (x: number) => Math.round(x * 1000) / 1000;
      return { pos: [r3(p.x), r3(p.y), r3(p.z)], rot: [r3(q.x), r3(q.y), r3(q.z), r3(q.w)] };
    },
    device: (uid) => this.circuit?.devices.find((d) => d.view.inst.uid === uid) as any,
    pinVolts: (uid) => {
      const v = this.views.get(uid);
      const out: Record<string, number | null> = {};
      for (const pin of v?.build.pins ?? []) out[pin.id] = this.circuit ? Math.round(this.circuit.avg(uid, pin.id) * 1000) / 1000 : null;
      return out;
    },
    serialText: (uid) => this.dock.serialText(uid),
    load: (json) => {
      const { project, problems } = validate(json);
      if (project) { this.stop(); this.load(project, null); }
      return problems;
    },
    setProgram: (uid, source, lang) => {
      this.project.programs[uid] = { lang: lang as any, source };
      this.dirty = true;
      this.dock.projectChanged();
    },
    isBoard: (uid) => !!PART_BY_ID.get(this.instOf(uid)?.type ?? '')?.programmable,
    log: (m, l) => this.log(m, l),
  });
  async toggleApi() {
    try {
      if (this.api.on) await this.api.stopApi();
      else {
        const url = await this.api.start();
        this.hint(`Control API: ${url}  (GET / there lists what it does; programs on this PC only)`);
      }
      try { localStorage.setItem('bench.api', this.api.on ? '1' : '0'); } catch { /* not kept */ }
    } catch (e: any) {
      this.log(`control API: could not open port 7420 (${e?.message ?? e}): is another copy using it?`, 'bad');
    }
    this.refreshAll();
  }
  /** weight and balance on the bench (made when first used) */
  private _balance: BalanceView | null = null;
  get balance() {
    if (!this._balance) this._balance = new BalanceView({ stage: this.stage, views: () => this.views, hint: (t) => this.hint(t) });
    return this._balance;
  }
  /** the ruler and the multimeter (made when first used) */
  private _ins: Instruments | null = null;
  get ins() {
    if (!this._ins) {
      this._ins = new Instruments({
        stage: this.stage,
        pinAt: (ev) => this.pinAt(ev),
        pinWorld: (ref, out) => !!pinWorld(this.views, ref, out),
        circuit: () => this.circuit,
        pinLabel: (ref) => this.pinLabel(ref),
        hint: (t) => this.hint(t),
        pickRoots: () => [this.mode === 'build' ? this.stage.partsRoot : this.stage.runRoot],
        shapesOf: (uid, body) => this.views.get(uid)?.build.bodies.find((b) => b.name === body)?.colliders ?? [],
      });
      this._ins.onChange = () => this.refreshAll();
    }
    return this._ins;
  }
  sim: Sim | null = null;
  circuit: Circuit | null = null;
  wiring = false; // wire mode: click pin, then pin
  wireStart: PinRef | null = null;
  selectedWire: string | null = null;
  wires = new WireLayer();
  /** the wires as they are in this run (plugs pulled off and pushed on elsewhere): a copy of the
   *  project's, dropped at Stop */
  runWires: Wire[] | null = null;
  /** a plug (or a bend point) being pulled about by the mouse */
  private plugDrag: { wireId: string; end?: 'a' | 'b'; bend?: number; from: THREE.Vector3; plane: THREE.Plane; pulled: boolean; loose: boolean; sx: number; sy: number } | null = null;
  dock: Dock;
  net: BenchNetwork | null = null;
  webView = new WebView();
  tutorial = new Tutorial({
    project: () => this.project,
    mode: () => this.mode,
    status: (uid) => this.circuit?.devices.find((d) => d.view.inst.uid === uid)?.status?.() ?? [],
    newBench: () => this.newBench(),
    setProgram: (uid, source) => {
      this.snapshot();
      this.project.programs[uid] = { lang: 'arduino', source };
      this.changed(false);
    },
    openProgram: (uid) => this.openProgram(uid),
    checkOpened: () => this.checker.opened,
  });
  checker = new CheckWindow(
    () => checkCircuit(this.project, this.views, new Set(PARTS.filter((p) => p.programmable).map((p) => p.id))),
    (uids) => {
      if (this.mode !== 'build') return;
      this.select(uids[0] ?? null);
      const roots = uids.map((u) => this.views.get(u)?.root).filter((r): r is THREE.Group => !!r);
      if (roots.length) this.stage.frame(roots);
    },
  );
  libraries = new LibrariesWindow({
    project: () => this.project,
    log: (m, l) => this.log(m, l),
    openProject: async (raw: any) => {
      await this.ensureLibraries(raw);
      const { project, problems } = validate(JSON.parse(JSON.stringify(raw)));
      if (!project) return this.log(`couldn't open it: ${problems.join('; ')}`, 'bad');
      this.load(project, null);
      for (const p of problems) this.log(p, 'warn');
    },
    makers: [
      { label: 'Import KiCad board...', title: 'Make a part from a KiCad board (.kicad_pcb, and its 3D export if you have it)', run: () => importKicad(this.partHost) },
      { label: 'Import 3D model (.stl)...', title: 'Bring in your own design (.stl from CAD or a slicer) as a part: see how it looks and works on the bench', run: () => importModel(this.partHost) },
      { label: 'Make a part...', title: 'Make a board here: size, colour, header rows, a microcontroller', run: () => makePart(this.partHost) },
    ],
  });
  private partHost = {
    project: () => this.project,
    log: (m: string, l?: 'info' | 'warn' | 'bad') => this.log(m, l),
    place: (typeId: string) => {
      const t = PART_BY_ID.get(typeId);
      if (t) this.startPlacing(t);
    },
    // (a model's separate pieces: on the bench where the view looks, each where it sat in the model;
    //  ones that sat higher up start in the air, as they were, and fall when it runs)
    placeGroup: (items: { typeId: string; at: V3; size?: V3 }[]) => {
      // where the view looks, unless that's on top of what's already on the bench: then beside it
      const c = this.stage.orbit.target.clone().setY(0);
      const half = (i: number) => Math.max(...items.map((x) => Math.abs(x.at[i]) + (x.size?.[i] ?? 0) / 2));
      const hx = half(0), hz = half(2);
      const there = new THREE.Box3();
      for (const v of this.views.values()) there.expandByObject(v.root);
      if (!there.isEmpty() && c.x + hx > there.min.x && c.x - hx < there.max.x && c.z + hz > there.min.z && c.z - hz < there.max.z) c.x = there.max.x + hx + 3;
      const uids = items.filter((x) => PART_BY_ID.has(x.typeId)).map((x) => {
        // (named as the piece, "Clock 3", not "Clock 3 1", unless that's taken)
        const nm = PART_BY_ID.get(x.typeId)!.name;
        return this.placeAt(x.typeId, [c.x + x.at[0], x.at[1], c.z + x.at[2]], [0, 1, 0], { name: this.project.parts.some((p) => p.name === nm) ? uniqueName(this.project, nm) : nm });
      });
      console.info(`[model] placed ${uids.length} pieces round ${c.x.toFixed(1)}, ${c.z.toFixed(1)}`);
      if (uids.length) this.select(uids[0]);
    },
  };
  private pressed: Device | null = null;
  private rubber: THREE.Line;
  speed = 1;
  filePath: string | null = null;
  dirty = false;
  private undo: string[] = [];
  private redo: string[] = [];
  private acc = 0;
  private last = performance.now();
  private grabLine: THREE.Line;
  /** the grab ball (run mode): how it looks; how high it lifts what it holds / the pushing ball rides */
  private hand = new HandModel();
  pinGraph!: PinGraph;
  loads!: LoadsPanel;
  loadWatch = new LoadWatch();
  private pushLift = 0;
  private lastPointer: PointerEvent | null = null;
  /** what the mouse moves a held thing across: a plane facing the camera through where it was taken,
   *  fixed for the whole drag (re-taking it through the thing as it lags made it creep towards you) */
  private grabPlane: THREE.Plane | null = null;
  private pointerDown: { x: number; y: number; button: number } | null = null;
  private dom = {
    toolbar: document.getElementById('toolbar')!,
    catalog: document.getElementById('catalog')!,
    inspector: document.getElementById('inspector')!,
    status: document.getElementById('status')!,
    viewport: document.getElementById('viewport')!,
  };
  private hintEl = el('div', { className: 'hint' });
  private toastHost = el('div', { className: 'toast-host' });
  private statusEls = { mode: el('span', { className: 'mode-pill mode-build', textContent: 'BUILD' }), parts: el('span'), time: el('span'), log: el('span', { id: 'log' }) };
  private readouts: (() => void)[] = [];
  private controlsRedraw = 0;
  /** a run changed parts' settings (batteries' charge): saved once it stops */
  private paramsTouched = false;
  /** Batteries lose charge on the shelf: from when the project was last changed until now. */
  private shelfTime(p: Project) {
    const at = p.savedAt ? Date.parse(p.savedAt) : NaN;
    if (!Number.isFinite(at)) return '';
    const days = (Date.now() - at) / 86400000;
    if (days < 0.02) return '';
    const lost: string[] = [];
    for (const inst of p.parts) {
      const ch = chemistryOf(inst.type, inst.params);
      if (!ch) continue;
      const before = Number(inst.params.charge ?? PART_BY_ID.get(inst.type)?.defaults.charge ?? 100);
      const after = afterShelf(ch, before, days);
      if (before - after < 0.05) continue;
      inst.params.charge = Math.round(after * 10) / 10;
      lost.push(`${inst.name} ${before.toFixed(1)} -> ${inst.params.charge} %`);
    }
    if (!lost.length) return '';
    const span = days < 1 ? `${Math.round(days * 24)} hours` : `${Math.round(days)} days`;
    console.info(`[battery] ${span} on the shelf: ${lost.join(', ')}`);
    return `batteries lost charge sitting for ${span}: ${lost.join(', ')}`;
  }
  private fps = 0;

  constructor(private R: typeof RAPIER_NS) {
    this.stage = new Stage(this.dom.viewport);
    // cameras on library parts: render the bench from where the camera is, as small pictures
    {
      const rt = new THREE.WebGLRenderTarget(4, 4);
      rt.texture.colorSpace = THREE.SRGBColorSpace; // (the same colours as on screen)
      const cam = new THREE.PerspectiveCamera();
      const pos = new THREE.Vector3(), q = new THREE.Quaternion(), look = new THREE.Vector3(), up = new THREE.Vector3();
      // a close-up sensor (a line sensor, a colour sensor) shines its own LED at what it looks at:
      // a light at the camera, on only while it takes its picture (always in the scene, so adding it
      // doesn't make every material rebuild)
      const ownLed = new THREE.PointLight(0xffffff, 0, 0, 2);
      this.stage.scene.add(ownLed);
      cameraHook.render = (marker, def) => {
        const [w, h] = def.px;
        if (rt.width !== w || rt.height !== h) rt.setSize(w, h);
        marker.updateWorldMatrix(true, false);
        pos.setFromMatrixPosition(marker.matrixWorld);
        marker.getWorldQuaternion(q);
        look.set(...(def.look ?? [1, 0, 0])).normalize().applyQuaternion(q);
        up.set(0, 1, 0).applyQuaternion(q);
        cam.fov = def.fov ?? 60;
        cam.aspect = w / h;
        cam.near = 0.2;
        cam.far = def.range ?? 500;
        cam.updateProjectionMatrix();
        cam.position.copy(pos);
        cam.up.copy(up);
        cam.lookAt(pos.clone().add(look));
        const r = this.stage.renderer;
        const prev = r.getRenderTarget();
        const close = (def.range ?? 500) <= 20;
        if (close) {
          ownLed.position.copy(pos);
          ownLed.intensity = 1.2; // (a dim LED: white paper looks white, black tape stays dark)
        }
        r.setRenderTarget(rt);
        r.render(this.stage.scene, cam);
        r.setRenderTarget(prev);
        ownLed.intensity = 0;
        const raw = new Uint8Array(w * h * 4);
        r.readRenderTargetPixels(rt, 0, 0, w, h, raw);
        const out = new Uint8Array(w * h * 4); // (GL rows start at the bottom: turn it the right way up)
        for (let y = 0; y < h; y++) out.set(raw.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
        return out;
      };
    }
    this.dom.viewport.append(this.hintEl, this.toastHost);
    this.grabLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0xffd25a }));
    this.grabLine.visible = false;
    this.stage.overlay.add(this.grabLine);
    this.stage.overlay.add(this.hand.root);
    this.pinGraph = new PinGraph(this.dom.viewport, () => this.views);
    this.loads = new LoadsPanel({
      viewport: this.dom.viewport,
      sim: () => this.sim,
      circuit: () => this.circuit,
      glue: () => this.glueCheck,
      select: (uid) => this.select(uid),
      log: (m, l) => this.log(m, l),
    }, this.loadWatch);
    this.rubber = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineDashedMaterial({ color: 0xffd25a, dashSize: 0.3, gapSize: 0.2 }));
    this.rubber.visible = false;
    this.stage.overlay.add(this.rubber);
    this.stage.scene.add(this.wires.group);
    this.dock = new Dock(this.dom.viewport, {
      program: (uid) => this.project.programs[uid],
      setProgram: (uid, p) => {
        this.project.programs[uid] = p;
        this.dirty = true;
        try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(this.project)); } catch { /* no autosave */ }
      },
      boardName: (uid) => this.nameOf(uid),
      canLoadFirmware: (uid) => PART_BY_ID.get(this.instOf(uid)?.type ?? '')?.programmable === 'rp2040',
      loadFirmware: (uid) => this.loadFirmware(uid),
      sendSerial: (uid, text) => {
        this.circuit?.devices.find((d) => d.view.inst.uid === uid)?.sendSerial?.(text);
        // (watching the real board too: it gets what's typed as well)
        void import('./ui/realboard').then((m) => m.realLinks.get(uid)?.mon.send(text.endsWith('\n') ? text : `${text}\n`).catch(() => {}));
      },
      saveForIde: (uid) => {
        let issues: import('./elec/check').Issue[] = [];
        try { issues = this.checker.check().now; } catch { /* (the check is extra) */ }
        void import('./ui/arduinoexport').then((m) => m.saveForIde(this.project, this.views, uid, issues, (msg, l) => this.log(msg, l))).catch((e) => this.log(`couldn't save it: ${(e as Error).message}`, 'bad'));
      },
      realBoard: (uid) => {
        const inst = this.instOf(uid);
        const prog = this.project.programs[uid];
        if (!inst) return;
        void import('./ui/realboard').then((m) => m.openRealBoard({
          board: { uid, type: inst.type, name: inst.name, source: prog?.source ?? '', lang: prog?.lang ?? 'arduino' },
          log: (msg, l) => this.log(msg, l),
          serial: (text) => this.dock.appendRealSerial(uid, text),
        }));
      },
    });
    this.stage.gizmo.addEventListener('mouseDown', () => {
      this.snapshot();
      const v = this.selected ? this.views.get(this.selected) : null;
      if (!v) return;
      this.placePivot(v);
      v.root.updateWorldMatrix(true, false);
      const inv = this.pivot.matrixWorld.clone().invert();
      this.pivotDrag = inv.clone().multiply(v.root.matrixWorld);
      // every selected part that moves itself (not glued onto another selected one) keeps its place
      // from the handle, so the lot moves and turns as one
      this.dragRel.clear();
      for (const uid of this.movers()) {
        const mv = this.views.get(uid);
        if (!mv) continue;
        mv.root.updateWorldMatrix(true, false);
        this.dragRel.set(uid, inv.clone().multiply(mv.root.matrixWorld));
      }
    });
    this.stage.gizmo.addEventListener('mouseUp', () => {
      this.pivotDrag = null;
      this.dragRel.clear();
      const v = this.selected ? this.views.get(this.selected) : null;
      if (v) this.placePivot(v);
    });
    this.stage.gizmo.addEventListener('objectChange', () => this.gizmoMoved());

    this.buildToolbar();
    this.buildCatalog();
    onLibrariesChanged(() => {
      this.buildCatalog();
      this.refreshAll();
    });
    this.dom.status.append(this.statusEls.mode, this.statusEls.parts, this.statusEls.time, this.statusEls.log);
    this.bindInput();

    const saved = (() => { try { return localStorage.getItem(AUTOSAVE_KEY); } catch { return null; } })();
    if (saved) {
      const { project, problems } = validate(JSON.parse(saved));
      if (project && project.parts.length) {
        const shelf = this.shelfTime(project);
        this.project = project;
        this.log(`your last bench is back (${project.parts.length} parts)` + (problems.length ? `; ${problems.join('; ')}` : '') + (shelf ? `; ${shelf}` : ''));
      }
    }
    this.rebuild();
    this.refreshAll();
    requestAnimationFrame((t) => this.frame(t));
    this.log('ready: pick a part on the left, then click on the bench to place it');
  }

  // ------------------------------------------------------------------------------------ messages
  log(msg: string, level: 'info' | 'warn' | 'bad' = 'info') {
    this.statusEls.log.textContent = msg;
    this.statusEls.log.className = level === 'info' ? '' : level;
    console[level === 'info' ? 'log' : 'warn'](`[bench] ${msg}`);
    if (level !== 'info') this.toast(msg, level);
  }
  toast(msg: string, level: 'info' | 'warn' | 'bad' = 'info') {
    const t = el('div', { className: `toast ${level === 'info' ? '' : level}`, textContent: msg });
    this.toastHost.append(t);
    setTimeout(() => t.remove(), level === 'info' ? 3500 : 8000);
  }

  // ------------------------------------------------------------------------------------ project <-> view
  rebuild() {
    for (const v of this.views.values()) disposeView(v);
    this.views.clear();
    this.stage.gizmo.detach();
    for (const inst of parentFirst(this.project.parts)) {
      const v = makeView(inst);
      const parentObj = inst.parent ? this.views.get(inst.parent.uid)?.bodies.get(inst.parent.body) : null;
      if (inst.parent && !parentObj) inst.parent = null; // its body no longer exists (part type changed)
      (parentObj ?? this.stage.partsRoot).add(v.root);
      v.root.position.set(...inst.pos);
      v.root.quaternion.set(...inst.rot);
      this.views.set(inst.uid, v);
    }
    if (this.selected && !this.views.has(this.selected)) this.selected = null;
    for (const u of [...this.multi]) if (!this.views.has(u)) this.multi.delete(u);
    if (!this.selected && this.multi.size) {
      this.selected = [...this.multi][0];
      this.multi.delete(this.selected);
    }
    if (this.selectedWire && !this.project.wires.some((w) => w.id === this.selectedWire)) this.selectedWire = null;
    // wires saved before wires had a length: as long as they are now, plus the usual slack
    for (const w of this.project.wires)
      if (!w.length) {
        const pa = pinWorld(this.views, w.a), pb = pinWorld(this.views, w.b);
        if (pa && pb) w.length = wireLengthFor(pa.distanceTo(pb));
      }
    this.applySelection();
  }

  /** Pin markers: on every part while wiring, on the selected part otherwise, none while running. */
  private refreshMarkers() {
    for (const v of this.views.values()) {
      const show = this.mode === 'build' && (this.wiring || v.inst.uid === this.selected);
      if (show && v.build.pins?.length) addPinMarkers(v);
      else removePinMarkers(v);
    }
  }

  /** Wire two pins (from code, or the Wire tool). Returns the wire's id, or null if it's not allowed. */
  connect(a: PinRef, b: PinRef, color?: string) {
    const va = this.views.get(a.uid), vb = this.views.get(b.uid);
    if (!va || !vb || !pinDef(va, a.pin) || !pinDef(vb, b.pin)) throw new Error(`no such pin: ${a.uid}/${a.pin} or ${b.uid}/${b.pin}`);
    if (a.uid === b.uid && a.pin === b.pin) return null;
    const same = (x: PinRef, y: PinRef) => x.uid === y.uid && x.pin === y.pin;
    if (this.project.wires.some((w) => (same(w.a, a) && same(w.b, b)) || (same(w.a, b) && same(w.b, a)))) return null;
    this.snapshot();
    const id = newUid();
    const length = wireLengthFor(pinWorld(this.views, a)!.distanceTo(pinWorld(this.views, b)!));
    this.project.wires.push({ id, a, b, color: color ?? WIRE_COLORS[this.project.wires.length % WIRE_COLORS.length], length });
    this.changed(false);
    this.log(`wired ${this.nameOf(a.uid)} ${a.pin} to ${this.nameOf(b.uid)} ${b.pin} (${length} cm of wire)`);
    return id;
  }
  deleteWire(id: string) {
    this.snapshot();
    this.project.wires = this.project.wires.filter((w) => w.id !== id);
    if (this.selectedWire === id) this.selectedWire = null;
    this.changed(false);
    this.log('wire removed');
  }
  toggleWiring(on = !this.wiring) {
    if (this.mode !== 'build') this.stop();
    this.cancelPlacing();
    this.wiring = on;
    this.wireStart = null;
    this.rubber.visible = false;
    this.refreshMarkers();
    this.refreshAll();
  }
  async loadFirmware(uid: string) {
    const { openBinary } = await import('./files');
    const f = await openBinary(['uf2']);
    if (!f) return;
    const prog = this.project.programs[uid] ?? { lang: 'js', source: '' };
    let b64 = '';
    const bytes = f.bytes;
    for (let i = 0; i < bytes.length; i += 0x8000) b64 += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    this.project.programs[uid] = { ...prog, firmware: btoa(b64), firmwareName: f.name.split(/[\\/]/).pop() };
    this.dirty = true;
    this.dock.refreshFirmwareNote();
    this.log(`${this.nameOf(uid)} will run ${f.name.split(/[\\/]/).pop()} (${Math.round(bytes.length / 1024)} KB)`);
  }

  private snapshot() {
    this.undo.push(JSON.stringify(this.project));
    if (this.undo.length > 200) this.undo.shift();
    this.redo = [];
  }
  private changed(rebuild = true) {
    this.dirty = true;
    this.project.savedAt = new Date().toISOString(); // (batteries' shelf time counts from here)
    if (rebuild) this.rebuild();
    this.refreshAll();
    try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(this.project)); } catch { /* storage off: no autosave */ }
  }
  undoStep(back: boolean) {
    if (this.mode !== 'build') return;
    const from = back ? this.undo : this.redo, to = back ? this.redo : this.undo;
    const s = from.pop();
    if (!s) return;
    this.dock.flush();
    to.push(JSON.stringify(this.project));
    this.project = JSON.parse(s);
    this.dock.projectChanged();
    this.changed();
    this.log(back ? 'undone' : 'redone');
  }

  /** World matrix of something that hangs off part `uid` (or the bench). */
  private worldOf(inst: PartInst) {
    return this.views.get(inst.uid)!.root.matrixWorld.clone();
  }
  /** Set a part's pose (and parent) so that it lands at world matrix `m`. */
  private setWorld(inst: PartInst, m: THREE.Matrix4, parent: { uid: string; body: string } | null) {
    let local = m.clone();
    if (parent) {
      const pb = this.views.get(parent.uid)!.bodies.get(parent.body)!;
      pb.updateWorldMatrix(true, false);
      local = pb.matrixWorld.clone().invert().multiply(m);
    }
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    local.decompose(p, q, s);
    inst.parent = parent;
    inst.pos = p.toArray() as V3;
    inst.rot = q.toArray() as Q4;
  }

  // ------------------------------------------------------------------------------------ building
  startPlacing(type: PartType) {
    if (this.mode !== 'build') this.stop();
    this.cancelPlacing();
    const inst: PartInst = { uid: 'ghost', type: type.id, name: type.name, params: { ...type.defaults }, parent: null, pos: [0, 0, 0], rot: [0, 0, 0, 1] };
    const ghost = makeView(inst);
    for (const m of viewMeshes(ghost)) {
      for (const mat of (Array.isArray(m.material) ? m.material : [m.material]) as THREE.MeshStandardMaterial[]) {
        mat.transparent = true;
        mat.opacity = 0.55;
        mat.depthWrite = false;
      }
      m.userData.ghost = true;
      m.castShadow = false;
    }
    ghost.root.visible = false;
    this.stage.overlay.add(ghost.root);
    this.placing = { type, ghost, spin: 0, valid: false, hit: null };
    this.select(null);
    this.refreshAll();
  }
  cancelPlacing() {
    this.gridDots.visible = false;
    if (!this.placing) return;
    disposeView(this.placing.ghost);
    this.placing = null;
    this.refreshAll();
  }
  private placingPose(hit: NonNullable<ReturnType<Stage['pick']>>, spin: number, snap = false, type?: PartType, params?: Record<string, any>) {
    const n = hit.normal.clone();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
    q.premultiply(new THREE.Quaternion().setFromAxisAngle(n, spin));
    const p = hit.point.clone();
    if (type?.upright) {
      // (it stands upright whatever it's put on: turned only about the vertical; under something, it
      //  hangs below with its top against the face)
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), spin);
      if (n.y < -0.5) p.y -= type.upright({ ...type.defaults, ...(params ?? {}) });
    }
    if (hit.ground) {
      p.y = 0;
      if (snap && this.grid.snap) {
        p.x = this.snapTo(p.x);
        p.z = this.snapTo(p.z);
      }
    } else if (snap && this.grid.snap && hit.object?.userData?.uid) {
      p.copy(this.snapOnPart(hit.object.userData.uid, hit.object.userData.body, p, n));
    }
    return new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1));
  }

  // ------------------------------------------------------------------------------------ the grid
  /** snapping while building: on/off, the step (cm), and whether a part you put things on gets a grid
   *  of its own that fits it (each side divided evenly, so its edges and middle are on it) */
  grid = (() => {
    const d = { snap: true, size: 0.5, fit: true };
    try { return { ...d, ...JSON.parse(localStorage.getItem('bench.grid') ?? '{}') }; } catch { return d; }
  })() as { snap: boolean; size: number; fit: boolean };
  setGrid(change: Partial<App['grid']>) {
    Object.assign(this.grid, change);
    try { localStorage.setItem('bench.grid', JSON.stringify(this.grid)); } catch { /* not remembered */ }
    this.stage.gizmo.setRotationSnap(this.grid.snap ? THREE.MathUtils.degToRad(5) : null);
    this.gridDots.visible = false;
    this.showGridState?.();
    console.info(`[grid] snap ${this.grid.snap ? `on, ${this.grid.size} cm` : 'off'}, parts' own grids ${this.grid.fit ? 'on' : 'off'}`);
  }
  private showGridState: (() => void) | null = null;
  private snapTo(x: number, step = this.grid.size) {
    return Math.round(x / step) * step;
  }
  /** A body's box in its own frame (its own pieces only: not the parts glued onto it). */
  private bodyBox(uid: string, body: string) {
    const o = this.views.get(uid)?.bodies.get(body);
    const box = new THREE.Box3();
    if (!o) return box;
    o.updateWorldMatrix(true, true);
    const inv = o.matrixWorld.clone().invert();
    const m = new THREE.Matrix4(), b = new THREE.Box3();
    o.traverse((x) => {
      const mesh = x as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.uid !== uid || (mesh.userData.body && mesh.userData.body !== body) || !mesh.visible) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      b.copy(mesh.geometry.boundingBox!).applyMatrix4(m.multiplyMatrices(inv, mesh.matrixWorld));
      box.union(b);
    });
    return box;
  }
  /** The grid on one side of a body: for each of the side's two directions, where its lines start and
   *  how far apart they are. Its own grid fits the side (an even number of steps edge to edge, about
   *  the grid size, so both edges and the middle are on it); without, the plain grid from its centre. */
  private faceGrid(box: THREE.Box3, axis: number) {
    const out: { axis: number; lo: number; hi: number; start: number; step: number }[] = [];
    for (const a of [0, 1, 2]) {
      if (a === axis) continue;
      const lo = box.min.getComponent(a), hi = box.max.getComponent(a), w = hi - lo;
      if (this.grid.fit && w > 1e-6) {
        const n = Math.max(2, 2 * Math.round(w / (2 * this.grid.size)));
        out.push({ axis: a, lo, hi, start: lo, step: w / n });
      } else out.push({ axis: a, lo, hi, start: 0, step: this.grid.size });
    }
    return out;
  }
  /** A point on a part, moved to the nearest point of that part's grid (on a flat side; on a slanted or
   *  curved one it stays where it is). In and out: world coordinates. */
  private snapOnPart(uid: string, body: string, world: THREE.Vector3, normal: THREE.Vector3) {
    const o = this.views.get(uid)?.bodies.get(body);
    if (!o) return world.clone();
    const box = this.bodyBox(uid, body);
    if (box.isEmpty()) return world.clone();
    o.updateWorldMatrix(true, false);
    const local = o.worldToLocal(world.clone());
    const ln = normal.clone().transformDirection(o.matrixWorld.clone().invert());
    const axis = [0, 1, 2].reduce((b, a) => (Math.abs(ln.getComponent(a)) > Math.abs(ln.getComponent(b)) ? a : b), 0);
    if (Math.abs(ln.getComponent(axis)) < 0.95) return world.clone();
    for (const g of this.faceGrid(box, axis)) {
      const v = g.start + Math.round((local.getComponent(g.axis) - g.start) / g.step) * g.step;
      local.setComponent(g.axis, Math.min(g.hi, Math.max(g.lo, v)));
    }
    this.showGridDots(uid, body, box, axis, Math.sign(ln.getComponent(axis)));
    return o.localToWorld(local);
  }
  /** dots showing the grid of the side you're putting something on (or moving something along) */
  private gridDots = (() => {
    const p = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0x7fd4ff, size: 4, sizeAttenuation: false, depthTest: false, transparent: true, opacity: 0.85 }));
    p.visible = false;
    p.renderOrder = 10;
    p.matrixAutoUpdate = false;
    return p;
  })();
  private gridDotsKey = '';
  private showGridDots(uid: string, body: string, box: THREE.Box3, axis: number, side: number) {
    const o = this.views.get(uid)!.bodies.get(body)!;
    if (!this.gridDots.parent) this.stage.overlay.add(this.gridDots);
    const key = `${uid}/${body}/${axis}/${side}/${this.grid.size}/${this.grid.fit}`;
    if (key !== this.gridDotsKey) {
      this.gridDotsKey = key;
      const [g1, g2] = this.faceGrid(box, axis);
      const ticks = (g: (typeof g1)) => {
        const t: number[] = [];
        const first = g.start + Math.ceil((g.lo - g.start) / g.step - 1e-6) * g.step;
        for (let v = first; v <= g.hi + 1e-6 && t.length < 400; v += g.step) t.push(v);
        return t;
      };
      const a = ticks(g1), b = ticks(g2);
      const pts: number[] = [];
      const h = side > 0 ? box.max.getComponent(axis) : box.min.getComponent(axis);
      const v = new THREE.Vector3();
      for (const x of a) for (const y of b) {
        if (pts.length > 3 * 6000) break;
        v.setComponent(axis, h + side * 0.01);
        v.setComponent(g1.axis, x);
        v.setComponent(g2.axis, y);
        pts.push(v.x, v.y, v.z);
      }
      this.gridDots.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      this.gridDots.geometry.computeBoundingSphere();
    }
    o.updateWorldMatrix(true, false);
    this.gridDots.matrix.copy(o.matrixWorld);
    this.gridDots.matrixWorldNeedsUpdate = true;
    this.gridDots.visible = true;
  }
  /** A part (or the ghost of one being put down) on a breadboard: moved the least that puts its
   *  pins over holes. False if it isn't on one, or has no pins. */
  private fitInHoles(v: PartView, boardUid: string | undefined) {
    const board = boardUid ? this.views.get(boardUid) : undefined;
    if (!board || board.inst.type !== 'breadboard' || !v.build.pins?.length) return false;
    v.root.updateWorldMatrix(true, true);
    const pins = v.build.pins.map((d) => new THREE.Vector3(...d.pos).applyMatrix4(v.bodies.get(d.body)!.matrixWorld));
    const at = new THREE.Vector3().setFromMatrixPosition(v.root.matrixWorld);
    const to = snapToHoles(board, at, pins);
    if (!to) return false;
    // (the root's own frame: its parent's, which is the world for a ghost, the board's body for a part)
    v.root.parent?.updateWorldMatrix(true, false);
    if (v.root.parent) v.root.parent.worldToLocal(to);
    v.root.position.copy(to);
    v.root.updateMatrixWorld(true);
    return true;
  }
  /** A part moved with the arrows: onto the grid (the bench's, or its own grid on the part it's glued
   *  to, along the side it sits on). */
  private snapMoved(v: PartView) {
    if (!this.grid.snap) return;
    const r = v.root;
    const par = v.inst.parent;
    if (par && this.fitInHoles(v, par.uid)) return; // (on a breadboard: legs into holes)
    if (!par) {
      r.position.x = this.snapTo(r.position.x);
      r.position.z = this.snapTo(r.position.z);
      r.position.y = Math.round(r.position.y * 10) / 10; // (up and down: to the millimetre)
      return;
    }
    const box = this.bodyBox(par.uid, par.body);
    if (box.isEmpty()) return;
    // the side it sits on: its own "up" (the way it was put on), in the parent body's frame
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(r.quaternion);
    const axis = [0, 1, 2].reduce((b, a) => (Math.abs(up.getComponent(a)) > Math.abs(up.getComponent(b)) ? a : b), 0);
    for (const g of this.faceGrid(box, axis)) {
      const val = g.start + Math.round((r.position.getComponent(g.axis) - g.start) / g.step) * g.step;
      r.position.setComponent(g.axis, val);
    }
    r.position.setComponent(axis, Math.round(r.position.getComponent(axis) * 100) / 100);
    if (Math.abs(up.getComponent(axis)) > 0.95) this.showGridDots(par.uid, par.body, box, axis, Math.sign(up.getComponent(axis)));
  }
  private placingMove(ev: PointerEvent) {
    const pl = this.placing!;
    const hit = this.stage.pick(ev, [this.stage.partsRoot]);
    pl.hit = hit;
    pl.valid = !!hit;
    pl.ghost.root.visible = !!hit;
    if (!hit) return;
    if (hit.ground || !this.grid.snap) this.gridDots.visible = false;
    const m = this.placingPose(hit, pl.spin, true, pl.type);
    m.decompose(pl.ghost.root.position, pl.ghost.root.quaternion, pl.ghost.root.scale);
    const onto = hit.ground ? 'the bench' : this.project.parts.find((p) => p.uid === hit.object.userData.uid)?.name;
    const inHoles = !hit.ground && this.fitInHoles(pl.ghost, hit.object.userData.uid);
    this.hint(`Click to put ${pl.type.name} on ${onto}${hit.ground ? '' : inHoles ? ' (its legs go in the holes under them)' : ' (it gets glued to it)'}  ·  R turn  ·  Shift-click keeps placing  ·  Esc stop`);
  }
  private placingClick(ev: PointerEvent) {
    const pl = this.placing!;
    this.placingMove(ev);
    if (!pl.valid || !pl.hit) return;
    this.snapshot();
    const inst: PartInst = {
      uid: newUid(), type: pl.type.id, name: uniqueName(this.project, pl.type.name), params: { ...pl.type.defaults },
      parent: null, pos: [0, 0, 0], rot: [0, 0, 0, 1],
    };
    const parent = pl.hit.ground ? null : { uid: pl.hit.object.userData.uid as string, body: pl.hit.object.userData.body as string };
    if (pl.type.fixed && !parent) inst.pinned = true; // (a course put on the bench stays put)
    // (where the ghost is: on a breadboard, moved so its legs are in holes)
    pl.ghost.root.updateMatrix();
    this.setWorld(inst, pl.ghost.root.matrix.clone(), parent);
    this.gridDots.visible = false;
    this.project.parts.push(inst);
    this.changed();
    this.log(`${inst.name} placed${parent ? ` on ${this.nameOf(parent.uid)}` : ''}`);
    if (!ev.shiftKey) {
      this.cancelPlacing();
      this.select(inst.uid);
    }
  }

  /** Place a part from code (examples, tests): its mounting face on `point`, facing along `normal`,
   *  turned `spin` rad about it, glued to `onto` (or loose). Returns the new part's uid. */
  placeAt(typeId: string, point: V3, normal: V3, opts: { spin?: number; along?: V3; onto?: { uid: string; body: string } | null; params?: Record<string, any>; name?: string; pinned?: boolean } = {}) {
    if (opts.along) {
      // turn about the normal so the part's own X axis (its length, for blocks) points `along`
      const n = new THREE.Vector3(...normal).normalize();
      const x0 = new THREE.Vector3(1, 0, 0).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), n));
      const want = new THREE.Vector3(...opts.along).projectOnPlane(n).normalize();
      opts = { ...opts, spin: Math.atan2(x0.clone().cross(want).dot(n), x0.dot(want)) };
    }
    const type = PART_BY_ID.get(typeId);
    if (!type) throw new Error(`no part type ${typeId}`);
    const inst: PartInst = {
      uid: newUid(), type: typeId, name: opts.name ?? uniqueName(this.project, type.name), params: { ...type.defaults, ...(opts.params ?? {}) },
      parent: null, pos: [0, 0, 0], rot: [0, 0, 0, 1], pinned: opts.pinned ?? (type.fixed && !opts.onto ? true : undefined),
    };
    const hit = { point: new THREE.Vector3(...point), normal: new THREE.Vector3(...normal).normalize(), object: null as any, ground: false };
    this.setWorld(inst, this.placingPose(hit, opts.spin ?? 0, false, type, inst.params), opts.onto ?? null);
    this.project.parts.push(inst);
    this.changed();
    return inst.uid;
  }
  /** World position and +Y direction of a part's body (for placing things on it from code). */
  bodyFrame(uid: string, body: string) {
    const o = this.views.get(uid)!.bodies.get(body)!;
    o.updateWorldMatrix(true, false);
    const p = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
    const q = new THREE.Quaternion().setFromRotationMatrix(o.matrixWorld);
    return { pos: p, quat: q, up: new THREE.Vector3(0, 1, 0).applyQuaternion(q) };
  }

  select(uid: string | null) {
    this.selected = uid;
    this.multi.clear();
    this.gluing = null;
    this.belting = null;
    if (uid) this.selectedWire = null;
    this.applySelection();
    this.refreshAll();
  }

  // ------------------------------------------------------------------------------------ several at once
  /** more selected parts besides the main one (Ctrl+click, or Ctrl+drag a box): the arrows, R, Del,
   *  Ctrl+D and the pin/glue buttons act on them all; the main one shows its settings */
  multi = new Set<string>();
  /** every selected part, the main one first */
  selectedAll(): string[] {
    const out = this.selected ? [this.selected] : [];
    for (const u of this.multi) if (u !== this.selected && this.views.has(u)) out.push(u);
    return out;
  }
  /** the selected parts that move themselves: not glued (somewhere down) onto another selected one */
  movers(): string[] {
    const all = new Set(this.selectedAll());
    return [...all].filter((uid) => {
      for (let p = this.instOf(uid)?.parent; p; p = this.instOf(p.uid)?.parent) if (all.has(p.uid)) return false;
      return true;
    });
  }
  /** Ctrl+click: add a part to the selection, or take it out (the next one becomes the main one) */
  toggleSelect(uid: string) {
    if (uid === this.selected) {
      const next = [...this.multi].find((u) => u !== uid) ?? null;
      this.selected = next;
      if (next) this.multi.delete(next);
    } else if (this.multi.has(uid)) this.multi.delete(uid);
    else if (!this.selected) this.selected = uid;
    else this.multi.add(uid);
    this.gluing = null;
    this.belting = null;
    this.selectedWire = null;
    this.applySelection();
    this.refreshAll();
    console.info(`[select] ${this.selectedAll().length} selected: ${this.selectedAll().map((u) => this.nameOf(u)).join(', ')}`);
  }
  /** Add these to the selection (a box drawn with Ctrl+drag) */
  selectMore(uids: string[]) {
    for (const u of uids) {
      if (!this.selected) this.selected = u;
      else if (u !== this.selected) this.multi.add(u);
    }
    this.applySelection();
    this.refreshAll();
    console.info(`[select] box: ${uids.length} parts, ${this.selectedAll().length} selected now`);
  }

  /** a selection box being drawn (Ctrl+drag): where it began, and its outline on screen */
  private marquee: { x: number; y: number; box: HTMLDivElement } | null = null;
  private startMarquee(ev: PointerEvent) {
    const box = el('div', { style: `position:fixed;left:${ev.clientX}px;top:${ev.clientY}px;width:0;height:0;border:1px dashed #4f9cff;background:rgba(79,156,255,0.12);pointer-events:none;z-index:50` }) as HTMLDivElement;
    document.body.append(box);
    this.marquee = { x: ev.clientX, y: ev.clientY, box };
    this.stage.orbit.enabled = false; // (the camera stays put while the box is drawn)
  }
  private moveMarquee(ev: PointerEvent) {
    const m = this.marquee!;
    Object.assign(m.box.style, { left: `${Math.min(m.x, ev.clientX)}px`, top: `${Math.min(m.y, ev.clientY)}px`, width: `${Math.abs(ev.clientX - m.x)}px`, height: `${Math.abs(ev.clientY - m.y)}px` });
  }
  /** The box is done: every part whose middle is inside it joins the selection. False if it was too
   *  small to be a box (a Ctrl+click, handled as one). */
  private endMarquee(ev: PointerEvent) {
    const m = this.marquee!;
    this.marquee = null;
    m.box.remove();
    this.stage.orbit.enabled = true;
    const x0 = Math.min(m.x, ev.clientX), x1 = Math.max(m.x, ev.clientX), y0 = Math.min(m.y, ev.clientY), y1 = Math.max(m.y, ev.clientY);
    if (x1 - x0 < 5 && y1 - y0 < 5) return false;
    const rect = this.stage.renderer.domElement.getBoundingClientRect();
    const cam = this.stage.camera;
    const inside: string[] = [];
    for (const v of this.views.values()) {
      const p = this.pivotPoint(v, 'centre').project(cam);
      if (p.z > 1) continue; // (behind the camera)
      const sx = rect.left + ((p.x + 1) / 2) * rect.width, sy = rect.top + ((1 - p.y) / 2) * rect.height;
      if (sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) inside.push(v.inst.uid);
    }
    if (inside.length) this.selectMore(inside);
    else this.log('no parts in that box');
    return true;
  }

  /** run mode: pieces marked with Ctrl+click (key "uid/body": the point it was marked at, in that body) */
  runMarks = new Map<string, { uid: string; body: string; local: V3 }>();
  private toggleMark(hit: { object: THREE.Object3D; point: THREE.Vector3 } | null) {
    if (!hit) {
      if (this.runMarks.size) this.clearMarks();
      return;
    }
    const uid = hit.object.userData.uid as string, body = (hit.object.userData.body as string) ?? 'body';
    const obj = this.views.get(uid)?.bodies.get(body);
    if (!uid || !obj || this.sim?.poseOf(uid, body)?.fixed !== false) {
      this.log(`${uid ? this.nameOf(uid) : 'that'} is fixed in place: only loose pieces can be carried`, 'warn');
      return;
    }
    const key = `${uid}/${body}`;
    if (this.runMarks.has(key)) this.runMarks.delete(key);
    else this.runMarks.set(key, { uid, body, local: obj.worldToLocal(hit.point.clone()).toArray() as V3 });
    this.showMarks();
    const n = this.runMarks.size;
    this.hint(n ? `${n} piece${n > 1 ? 's' : ''} marked (orange): drag one of them to carry them all  ·  Ctrl+click another to add it, or a marked one to take it out  ·  Ctrl+click empty space or Esc to clear` : 'No pieces marked');
  }
  clearMarks() {
    this.runMarks.clear();
    this.showMarks();
  }
  private showMarks() {
    const marked = new Set([...this.runMarks.values()].map((m) => m.uid));
    for (const v of this.views.values()) setHighlight(v, marked.has(v.inst.uid), 0xff9f1c);
  }

  private applySelection() {
    const all = new Set(this.selectedAll());
    for (const v of this.views.values()) setHighlight(v, all.has(v.inst.uid));
    const v = this.selected ? this.views.get(this.selected) : null;
    if (v && this.mode === 'build' && !this.wiring) {
      this.placePivot(v);
      this.stage.gizmo.attach(this.pivot);
    } else this.stage.gizmo.detach();
    this.refreshMarkers();
  }

  // ------------------------------------------------------------------------------------ the pivot
  /** where the move / turn arrows sit on the selected part: its centre (default), its centre of mass,
   *  or its base (where it's glued on). The arrows move this handle; the part follows it. */
  pivotMode: 'centre' | 'mass' | 'base' = (() => {
    try { const m = localStorage.getItem('bench.pivot'); return m === 'mass' || m === 'base' ? m : 'centre'; } catch { return 'centre'; }
  })();
  setPivotMode(m: App['pivotMode']) {
    this.pivotMode = m;
    try { localStorage.setItem('bench.pivot', m); } catch { /* not remembered */ }
    this.showGridState?.();
    const v = this.selected ? this.views.get(this.selected) : null;
    if (v) this.placePivot(v);
    console.info(`[pivot] move and turn about the part's ${m === 'mass' ? 'centre of mass' : m}`);
  }
  pivot = new THREE.Object3D();
  /** the handle's place when a drag began, and the part's (relative to it) */
  private pivotDrag: THREE.Matrix4 | null = null;
  /** A part's own pieces (not what's glued on it): their middle, or their middle weighted by weight. */
  pivotPoint(v: PartView, mode = this.pivotMode) {
    v.root.updateWorldMatrix(true, true);
    if (mode === 'base') return new THREE.Vector3().setFromMatrixPosition(v.root.matrixWorld);
    const all = new THREE.Box3(), b = new THREE.Box3();
    const byBody = new Map<string, THREE.Box3>();
    v.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || m.userData.uid !== v.inst.uid || !m.visible || m.userData.ghost) return;
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      b.copy(m.geometry.boundingBox!).applyMatrix4(m.matrixWorld);
      all.union(b);
      const name = m.userData.body ?? 'body';
      if (!byBody.has(name)) byBody.set(name, new THREE.Box3());
      byBody.get(name)!.union(b);
    });
    if (all.isEmpty()) return new THREE.Vector3().setFromMatrixPosition(v.root.matrixWorld);
    if (mode === 'centre') return all.getCenter(new THREE.Vector3());
    // centre of mass: each body's middle, weighted by its weight
    const c = new THREE.Vector3();
    let total = 0;
    for (const bd of v.build.bodies) {
      const box = byBody.get(bd.name);
      if (!box || box.isEmpty()) continue;
      c.addScaledVector(box.getCenter(new THREE.Vector3()), bd.mass);
      total += bd.mass;
    }
    return total > 0 ? c.divideScalar(total) : all.getCenter(new THREE.Vector3());
  }
  /** Put the handle on the part's pivot, turned as the part is (its arrows along the part's own axes). */
  placePivot(v: PartView) {
    if (!this.pivot.parent) this.stage.overlay.add(this.pivot);
    this.pivot.position.copy(this.pivotPoint(v));
    v.root.getWorldQuaternion(this.pivot.quaternion);
    this.pivot.scale.set(1, 1, 1);
    this.pivot.updateMatrixWorld(true);
  }
  /** each selected part's place from the handle when a drag began (several selected: they all follow) */
  private dragRel = new Map<string, THREE.Matrix4>();
  /** Put a part where a world matrix says (in its parent's frame: glued parts stay glued). */
  private setRootWorld(v: PartView, world: THREE.Matrix4) {
    const parent = v.root.parent!;
    parent.updateWorldMatrix(true, false);
    const local = parent.matrixWorld.clone().invert().multiply(world);
    local.decompose(v.root.position, v.root.quaternion, new THREE.Vector3());
    v.root.updateMatrixWorld(true);
  }
  /** The handle moved: the part goes with it, keeping where it was relative to it. */
  private followPivot(v: PartView) {
    if (!this.pivotDrag) return;
    this.pivot.updateMatrixWorld(true);
    this.setRootWorld(v, this.pivot.matrixWorld.clone().multiply(this.pivotDrag));
  }
  private gizmoMoved() {
    const v = this.selected ? this.views.get(this.selected) : null;
    if (!v) return;
    const group = this.stage.gizmo.dragging && this.dragRel.size > 1;
    if (group) {
      // several parts: each follows the handle; the main one (or the first that moves itself) snaps to
      // the grid, and the others move the same way, so they keep their places from each other
      this.pivot.updateMatrixWorld(true);
      for (const [uid, rel] of this.dragRel) {
        const mv = this.views.get(uid);
        if (mv) this.setRootWorld(mv, this.pivot.matrixWorld.clone().multiply(rel));
      }
      const lead = this.views.get(this.dragRel.has(v.inst.uid) ? v.inst.uid : [...this.dragRel.keys()][0])!;
      if (this.stage.gizmo.mode === 'translate') {
        const before = lead.root.getWorldPosition(new THREE.Vector3());
        this.snapMoved(lead);
        lead.root.updateMatrixWorld(true);
        const by = lead.root.getWorldPosition(new THREE.Vector3()).sub(before);
        if (by.lengthSq() > 1e-12)
          for (const uid of this.dragRel.keys()) {
            const mv = this.views.get(uid);
            if (!mv || mv === lead) continue;
            mv.root.updateWorldMatrix(true, false);
            this.setRootWorld(mv, new THREE.Matrix4().makeTranslation(by.x, by.y, by.z).multiply(mv.root.matrixWorld));
          }
      }
      for (const uid of this.dragRel.keys()) {
        const mv = this.views.get(uid);
        if (!mv) continue;
        this.stretchWires(uid);
        mv.inst.pos = mv.root.position.toArray() as V3;
        mv.inst.rot = mv.root.quaternion.toArray() as Q4;
      }
    } else {
      if (this.stage.gizmo.dragging && this.pivotDrag) this.followPivot(v);
      if (this.stage.gizmo.dragging && this.stage.gizmo.mode === 'translate') this.snapMoved(v);
      this.stretchWires(v.inst.uid);
      v.inst.pos = v.root.position.toArray() as V3;
      v.inst.rot = v.root.quaternion.toArray() as Q4;
    }
    if (!this.stage.gizmo.dragging) this.placePivot(v); // (moved another way: R, undo...)
    this.dirty = true;
    try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(this.project)); } catch { /* no autosave */ }
    this.refreshReadouts();
  }
  /** R with several selected: they all turn a quarter about the vertical, round the main one's middle */
  turnSelected(angle = Math.PI / 2) {
    const v = this.selected ? this.views.get(this.selected) : null;
    if (!v || this.mode !== 'build') return;
    this.snapshot();
    const c = this.pivotPoint(v);
    const m = new THREE.Matrix4().makeTranslation(c.x, c.y, c.z)
      .multiply(new THREE.Matrix4().makeRotationY(angle))
      .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
    for (const uid of this.movers()) {
      const mv = this.views.get(uid);
      if (!mv) continue;
      mv.root.updateWorldMatrix(true, false);
      this.setRootWorld(mv, m.clone().multiply(mv.root.matrixWorld));
      this.stretchWires(uid);
      mv.inst.pos = mv.root.position.toArray() as V3;
      mv.inst.rot = mv.root.quaternion.toArray() as Q4;
    }
    this.placePivot(v);
    this.changed(false);
  }

  /** Wires don't stretch: moving a part drags along the loose parts its tight wires lead to (and
   *  theirs, down the chain). A part fixed to the bench holds, and then the part being moved stops. */
  /** While building, the wires of a part being dragged follow it: longer as it moves away, shorter
   *  again as it comes back (always the distance plus a little slack), and nothing else moves. Wires
   *  of parts not being moved keep the length they have. (While running, wires keep their length.) */
  stretchWires(moved: string) {
    const inMoved = subtree(this.project.parts, moved); // the part and everything glued to it
    for (const w of this.project.wires) {
      if (!inMoved.has(w.a.uid) && !inMoved.has(w.b.uid)) continue;
      if (inMoved.has(w.a.uid) && inMoved.has(w.b.uid)) continue; // both ends move together
      // (a ready-made jumper keeps its length: it turns red when it can't reach)
      if (w.jumper) continue;
      const path = this.wirePathLength(w);
      if (path !== null) w.length = wireLengthFor(path);
    }
  }

  /** (the old behaviour: tight wires drag the loose parts at their other ends; kept for scripts) */
  pullWires(moved: string) {
    const inst = (uid: string) => this.project.parts.find((p) => p.uid === uid);
    const topOf = (uid: string) => {
      let p = inst(uid);
      while (p?.parent) p = inst(p.parent.uid);
      return p;
    };
    const mover = topOf(moved);
    if (!mover) return;
    const done = new Set<string>([mover.uid]);
    const pa = new THREE.Vector3(), pb = new THREE.Vector3(), d = new THREE.Vector3();
    const shift = (p: PartInst, by: THREE.Vector3) => {
      const v = this.views.get(p.uid)!;
      v.root.position.add(by);
      v.root.updateMatrixWorld(true);
      p.pos = v.root.position.toArray() as V3;
    };
    let held = false;
    for (let pass = 0; pass < 12; pass++) {
      let changed = false;
      for (const w of this.project.wires) {
        if (!w.length || !pinWorld(this.views, w.a, pa) || !pinWorld(this.views, w.b, pb)) continue;
        const dist = pa.distanceTo(pb);
        if (dist <= w.length + 0.01) continue;
        const ta = topOf(w.a.uid), tb = topOf(w.b.uid);
        if (!ta || !tb || ta === tb) continue;
        const aIn = done.has(ta.uid), bIn = done.has(tb.uid);
        if (aIn === bIn) continue; // neither reached yet (a later pass), or both already placed
        const follower = aIn ? tb : ta;
        d.subVectors(aIn ? pa : pb, aIn ? pb : pa).multiplyScalar((dist - w.length) / dist);
        if (follower.pinned) {
          // it can't come along: the part being moved stops at the wire's length instead
          shift(mover, d.negate());
          held = true;
          continue;
        }
        const fy = this.views.get(follower.uid)!.root.position.y;
        if (d.y < 0) d.y = Math.max(d.y, -Math.max(0, fy - 0.01)); // not into the bench
        shift(follower, d);
        done.add(follower.uid);
        changed = true;
      }
      if (!changed) break;
    }
    if (done.size > 1 || held) console.info(`[bench] moving ${mover.name}: ${done.size - 1} part(s) pulled along by wires${held ? ', held back by a wire to a fixed part' : ''}`);
  }

  /** Delete the selected part, or all the selected parts. */
  deleteSelected() {
    const uids = this.selectedAll();
    if (!uids.length || this.mode !== 'build') return;
    this.snapshot();
    const names: string[] = [];
    for (const gone of uids) {
      if (!this.project.parts.some((p) => p.uid === gone)) continue;
      for (const p of this.project.parts) if (p.parent?.uid === gone) this.setWorld(p, this.worldOf(p), null); // loose, same place
      names.push(this.nameOf(gone));
      this.project.parts = this.project.parts.filter((p) => p.uid !== gone);
      this.project.wires = this.project.wires.filter((w) => w.a.uid !== gone && w.b.uid !== gone);
      for (const w of this.project.wires) // (bend points clipped to it stay where they are, in the air)
        if (w.bends) w.bends = w.bends.map((b) => (b.uid === gone ? { p: bendWorld(this.views, b).toArray() as V3 } : b));
      if (this.project.belts) this.project.belts = this.project.belts.filter((b) => b.a !== gone && b.b !== gone);
      if (this.project.bands) this.project.bands = this.project.bands.filter((b) => b.a.uid !== gone && b.b.uid !== gone);
      delete this.project.programs[gone];
    }
    this.selected = null;
    this.multi.clear();
    this.changed();
    this.log(`${names.length > 1 ? `${names.length} parts (${names.join(', ')})` : names[0]} removed (anything glued to ${names.length > 1 ? 'them' : 'it'} stays where it was, loose)`);
  }
  /** Copy the selected part (with what's glued on it), or all the selected parts, as they sit: the
   *  copies keep their places from each other, a little to the side, and become the selection. */
  duplicateSelected() {
    const roots = this.movers();
    if (!roots.length || this.mode !== 'build') return;
    this.snapshot();
    const ids = new Set<string>();
    for (const r of roots) for (const id of subtree(this.project.parts, r)) ids.add(id);
    const map = new Map<string, string>();
    for (const id of ids) map.set(id, newUid());
    const copies: PartInst[] = [];
    const rootSet = new Set(roots);
    for (const p of this.project.parts)
      if (ids.has(p.uid)) {
        const c: PartInst = JSON.parse(JSON.stringify(p));
        c.uid = map.get(p.uid)!;
        c.name = uniqueName({ ...this.project, parts: [...this.project.parts, ...copies] }, PART_BY_ID.get(p.type)!.name);
        if (c.parent && map.has(c.parent.uid)) c.parent = { ...c.parent, uid: map.get(c.parent.uid)! };
        if (this.project.programs[p.uid]) this.project.programs[c.uid] = JSON.parse(JSON.stringify(this.project.programs[p.uid]));
        if (rootSet.has(p.uid)) {
          const m = this.worldOf(p).premultiply(new THREE.Matrix4().makeTranslation(3, 0, 3));
          this.project.parts.push(c); // temporarily, so setWorld can see the parent view
          this.setWorld(c, m, null);
          this.project.parts.pop();
        }
        copies.push(c);
      }
    this.project.parts.push(...copies);
    for (const w of [...this.project.wires]) // wires between copied parts are copied too
      if (map.has(w.a.uid) && map.has(w.b.uid))
        this.project.wires.push({ ...JSON.parse(JSON.stringify(w)), id: newUid(), a: { ...w.a, uid: map.get(w.a.uid)! }, b: { ...w.b, uid: map.get(w.b.uid)! },
          ...(w.bends ? { bends: w.bends.map((b) => (b.uid && map.has(b.uid) ? { uid: map.get(b.uid)!, p: [...b.p] as V3 } : { ...b, p: [...b.p] as V3 })) } : {}) });
    for (const b of [...(this.project.bands ?? [])]) // (and rubber bands and strings between them)
      if (map.has(b.a.uid) && map.has(b.b.uid))
        this.project.bands!.push({ ...JSON.parse(JSON.stringify(b)), id: newUid(), a: { ...b.a, uid: map.get(b.a.uid)! }, b: { ...b.b, uid: map.get(b.b.uid)! } });
    this.changed();
    const main = this.selected && map.has(this.selected) ? map.get(this.selected)! : map.get(roots[0])!;
    this.select(main);
    if (roots.length > 1) this.selectMore(roots.map((r) => map.get(r)!).filter((u) => u !== main));
    this.log(`duplicated (${copies.length} part${copies.length > 1 ? 's' : ''})`);
  }
  unglueSelected() {
    const inst = this.instOf(this.selected);
    if (!inst?.parent) return;
    this.snapshot();
    this.setWorld(inst, this.worldOf(inst), null);
    this.changed();
    this.log(`${inst.name} is loose now`);
  }
  /** a part's pulley (or gear) that a belt can go round: its mechanical description */
  private beltWheel(uid: string) {
    const v = this.views.get(uid);
    return v?.build.mech?.find((m) => m.kind === 'pulley' || m.kind === 'gear') ?? null;
  }
  addBelt(a: string, b: string) {
    if (!this.beltWheel(a) || !this.beltWheel(b)) {
      this.log(`a belt goes between two pulleys: ${this.nameOf(b)} isn't one`, 'warn');
      this.refreshInspector();
      return null;
    }
    if ((this.project.belts ?? []).some((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a))) {
      this.log(`${this.nameOf(a)} and ${this.nameOf(b)} already have a belt`, 'warn');
      return null;
    }
    this.snapshot();
    const belt = { id: newUid(), a, b };
    (this.project.belts ??= []).push(belt);
    this.changed();
    const ra = this.beltWheel(a)!.radius, rb = this.beltWheel(b)!.radius;
    this.log(`belt from ${this.nameOf(a)} to ${this.nameOf(b)}: ${this.nameOf(b)} turns ${(ra / rb).toFixed(2)}x as fast, the same way`);
    return belt.id;
  }
  removeBelt(id: string) {
    this.snapshot();
    this.project.belts = (this.project.belts ?? []).filter((x) => x.id !== id);
    this.changed();
  }
  /** A rubber band between two points on parts (in their bodies' frames): unstretched a little shorter
   *  than the gap, so it holds itself on. */
  addBand(a: Band['a'], b: Band['a']) {
    const pa = this.bandEnd(a), pb = this.bandEnd(b);
    if (!pa || !pb) return null;
    const d = pa.distanceTo(pb);
    if (d < 0.3) {
      this.log('a rubber band needs its two ends apart', 'warn');
      return null;
    }
    this.snapshot();
    const band: Band = { id: newUid(), a, b, rest: Math.max(0.5, Math.round(d * 0.85 * 10) / 10), width: 1.5, thick: 0.8, color: '#c8553d' };
    (this.project.bands ??= []).push(band);
    this.changed();
    this.log(`rubber band from ${this.nameOf(a.uid)} to ${this.nameOf(b.uid)}: ${band.rest} cm unstretched, ${d.toFixed(1)} cm on (${(bandK(band) / 1e5).toFixed(2)} N per cm it stretches)`);
    return band.id;
  }
  removeBand(id: string) {
    this.snapshot();
    this.project.bands = (this.project.bands ?? []).filter((x) => x.id !== id);
    this.changed();
  }
  /** a band's end, where it is now (built or running) */
  private bandEnd(e: Band['a']) {
    const o = this.views.get(e.uid)?.bodies.get(e.body);
    if (!o) return null;
    o.updateWorldMatrix(true, false);
    return new THREE.Vector3(...e.at).applyMatrix4(o.matrixWorld);
  }
  private bandGroup = new THREE.Group();
  private bandMeshes = new Map<string, THREE.Mesh>();
  private drawBands() {
    if (!this.bandGroup.parent) this.stage.overlay.add(this.bandGroup);
    const live = new Set<string>();
    for (const b of this.project.bands ?? []) {
      const pa = this.bandEnd(b.a), pb = this.bandEnd(b.b);
      if (!pa || !pb) continue;
      live.add(b.id);
      let m = this.bandMeshes.get(b.id);
      if (!m) {
        m = bandMesh(b.color);
        m.userData.bandId = b.id;
        this.bandGroup.add(m);
        this.bandMeshes.set(b.id, m);
      }
      const st = this.sim?.elastic.bandState(b.id);
      m.visible = !st?.broken;
      const lk = bandLook(b);
      placeBand(m, pa, pb, lk.w, lk.t, b.kind && b.kind !== 'rubber' ? 0 : Math.max(0, (pa.distanceTo(pb) - b.rest) / b.rest));
      (m.material as THREE.MeshStandardMaterial).color.set(b.color ?? BAND_KINDS[b.kind ?? 'rubber']?.color ?? '#c8553d');
    }
    for (const [id, m] of this.bandMeshes) if (!live.has(id)) {
      m.geometry.dispose();
      this.bandGroup.remove(m);
      this.bandMeshes.delete(id);
    }
  }
  /** belts drawn round their pulleys, wherever the pulleys are now (built or running) */
  private beltGroup = new THREE.Group();
  private beltMeshes = new Map<string, { mesh: THREE.Mesh; key: string }>();
  private drawBelts() {
    if (!this.beltGroup.parent) this.stage.overlay.add(this.beltGroup);
    const live = new Set<string>();
    for (const bt of this.project.belts ?? []) {
      const pa = this.beltPose(bt.a), pb = this.beltPose(bt.b);
      if (!pa || !pb) continue;
      live.add(bt.id);
      const key = [...pa.c.toArray(), ...pb.c.toArray(), ...pa.n.toArray()].map((x) => x.toFixed(3)).join(',');
      let m = this.beltMeshes.get(bt.id);
      if (m && m.key === key) continue;
      const pts = beltPath(pa.c, pa.r, pb.c, pb.r, pa.n);
      const geo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true, 'catmullrom', 0), pts.length * 2, 0.08, 6, true);
      if (!m) {
        const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: bt.color ?? '#202226', roughness: 0.8 }));
        this.beltGroup.add(mesh);
        m = { mesh, key };
        this.beltMeshes.set(bt.id, m);
      } else {
        m.mesh.geometry.dispose();
        m.mesh.geometry = geo;
        m.key = key;
      }
    }
    for (const [id, m] of this.beltMeshes) if (!live.has(id)) {
      m.mesh.geometry.dispose();
      this.beltGroup.remove(m.mesh);
      this.beltMeshes.delete(id);
    }
  }
  private beltPose(uid: string) {
    const v = this.views.get(uid), d = this.beltWheel(uid);
    const o = d && v?.bodies.get(d.body);
    if (!d || !o) return null;
    o.updateWorldMatrix(true, false);
    return { c: new THREE.Vector3(...d.at).applyMatrix4(o.matrixWorld), n: new THREE.Vector3(...d.axis).transformDirection(o.matrixWorld).normalize(), r: d.radius };
  }
  private glueTo(targetUid: string, body: string) {
    const inst = this.instOf(this.gluing)!;
    this.gluing = null;
    if (subtree(this.project.parts, inst.uid).has(targetUid)) {
      this.log(`can't glue ${inst.name} to ${this.nameOf(targetUid)}: that one is already glued onto ${inst.name}`, 'warn');
      this.refreshInspector();
      return;
    }
    this.snapshot();
    this.setWorld(inst, this.worldOf(inst), { uid: targetUid, body });
    this.changed();
    this.log(`${inst.name} glued to ${this.nameOf(targetUid)} (${body})`);
  }

  // ------------------------------------------------------------------------------------ running
  run() {
    if (this.mode === 'paused') {
      this.mode = 'run';
      this.refreshAll();
      return;
    }
    if (this.mode === 'run') return;
    benchAudio.unlock(); // (a click: sound may start now)
    // a quick look at the wiring first: say if something is broken (it still runs: seeing it fail is useful too)
    try {
      const { now } = this.checker.check();
      const broken = now.filter((i) => i.level === 'fault');
      if (broken.length) this.log(`Check found ${broken.length} broken thing${broken.length > 1 ? 's' : ''} in the wiring (press Check): ${broken[0].what}`, 'bad');
    } catch (e) {
      console.warn('[check] failed:', e);
    }
    this.cancelPlacing();
    this.wiring = false;
    this.wireStart = null;
    this.rubber.visible = false;
    this.mode = 'run'; // (markers off before the bodies move)
    this.refreshMarkers();
    this.stage.gizmo.detach();
    for (const v of this.views.values()) setHighlight(v, false);
    this.runMarks.clear();
    try {
      const all = parentFirst(this.project.parts).map((p) => this.views.get(p.uid)!);
      // (water parts aren't solid: they become drops when the run starts, fluid.ts)
      const waterParts = all.filter((v) => v.build.water);
      const views = all.filter((v) => !v.build.water);
      const bonds = findBonds(views); // (where each glued part sits: before the bodies move to the run scene)
      this.sim = new Sim(this.R, views, this.stage.runRoot, (m, l) => this.log(m, l), this.project.belts ?? [], this.project.bands ?? [], { size: this.water.size, cap: this.water.cap, blocks: waterParts, heatSpeed: this.project.heatTime ?? 1 });
      this.sim.fluid.heatView = this.water.heatView;
      this.sim.glue = this.glueCheck = new GlueCheck(this.sim, bonds, this.project.glue ?? DEFAULT_GLUE, (m, l) => this.log(m, l));
      this.glueCheck.watching = () => this.loads.open;
      if ((this.project.gravity ?? 1) !== 1) this.sim.setGravity(this.project.gravity ?? 1);
      this.runWires = JSON.parse(JSON.stringify(this.project.wires)) as Wire[];
      for (const w of this.runWires) if (plugged(w)) this.ropeFor(w);
      if (this.sim.ropes) console.info(`[bench] ${this.sim.ropes} wires hold their length between moving pieces (they snap past ${Sim.WIRE_BREAK_N} N)`);
      this.sim.onWireSnap = (id, n, end) => {
        const w = this.runWires?.find((x) => x.id === id);
        if (!w) return;
        this.unplug(w, end, `pulled with ${n.toFixed(1)} N`);
        this.log(`a wire was pulled off its pin: ${this.pinLabel(w[end])} (${n.toFixed(1)} N). Drag its plug back onto a pin, or press Stop; give it more length (select it) if it needs to reach further.`, 'warn');
      };
      this.net = new BenchNetwork(this.project.wifi ?? DEFAULT_WIFI, (m, l) => this.log(m, l));
      const hooks: DeviceHooks = {
        net: this.net,
        serial: (uid, text) => this.dock.appendSerial(uid, text),
        log: (m, l) => this.log(m, l),
        program: (uid) => this.project.programs[uid],
        error: (uid, line, msg) => this.dock.markError(uid, line, msg),
        paramsChanged: () => { this.paramsTouched = true; },
        ignite: (uid, why) => { this.sim?.ignite(uid, why); },
        // (a board's Bluetooth phone buttons come and go: the run panel is drawn again, a moment later)
        controlsChanged: () => {
          if (this.controlsRedraw) return;
          this.controlsRedraw = window.setTimeout(() => {
            this.controlsRedraw = 0;
            if (this.mode !== 'build' && this.sim) this.refreshInspector();
          }, 30);
        },
      };
      const devices = views.map((v) => DEVICE_MAKERS[v.inst.type]?.(v, hooks, this.project) ?? null).filter((d): d is Device => !!d);
      for (const d of devices) if (PART_BY_ID.get(d.view.inst.type)?.programmable) this.dock.appendSerial(d.view.inst.uid, '\n--- run started ---\n');
      this.circuit = new Circuit(this.project, views, devices, this.sim, (m, l) => this.log(m, l));
      this.circuit.wiresNow = this.runWires;
      this.circuit.build();
      this.wires.freeEnds = true;
      this.wires.wakeAll();
      this.pinGraph.restart();
      this.loadWatch.reset();
    } catch (e) {
      this.log(`couldn't start: ${(e as Error).message}`, 'bad');
      console.error(e);
      this.circuit?.dispose();
      this.circuit = null;
      this.sim?.dispose();
      this.sim = null;
      this.runWires = null;
      this.wires.freeEnds = false;
      this.stage.runRoot.clear();
      this.mode = 'build';
      this.rebuild();
      return;
    }
    this.mode = 'run';
    this.acc = 0;
    this.refreshAll();
  }
  /** Run the simulation forward `seconds` (for tests and scripts), letting program threads keep up. */
  async advance(seconds: number) {
    if (!this.sim) this.run();
    const steps = Math.round(seconds / STEP);
    for (let i = 0; i < steps; i++) {
      this.circuit?.step(STEP);
      this.sim!.step();
      if (this.circuit) this.pinGraph.sample(this.circuit);
      // the scene follows the bodies every frame's worth (1/60 s), as it does live: cameras (line
      // sensors, colour trackers) look from where their part is now, not where the call started
      if (i % 4 === 3) this.sim!.sync();
      if (i % 2 === 1) await new Promise((r) => setTimeout(r, 0));
    }
    this.sim!.sync();
  }
  /** Run every example for a while and report what happened (tools/check_examples.mjs). */
  async checkExamples(opts: import('./dev/examplecheck').CheckOptions = {}) {
    const m = await import('./dev/examplecheck');
    return m.checkExamples(this, opts);
  }
  pause() {
    if (this.mode === 'run') this.mode = 'paused';
    else if (this.mode === 'paused') this.mode = 'run';
    this.refreshAll();
  }
  stop() {
    if (this.mode === 'build') return;
    this.runMarks.clear();
    this.glueCheck = null;
    this.circuit?.dispose();
    this.circuit = null;
    benchAudio.clear();
    this.net?.dispose(); // (boards' web servers close: their pages stop answering)
    this.net = null;
    this.webView.stopped();
    this.pressed = null;
    this.pourActive = false;
    this.sim?.dispose();
    this.sim = null;
    // (the wires as they were built: plugs pulled off in the run are back on)
    this.runWires = null;
    this.wires.freeEnds = false;
    this.wires.drag = null;
    this.plugDrag = null;
    this.wires.wakeAll();
    this.stage.runRoot.clear();
    this.grabLine.visible = false;
    this.hand.hide();
    this.mode = 'build';
    this.rebuild(); // everything back where it was built
    this.refreshAll();
    this.log('stopped: back to building (positions as built)');
    if (this.paramsTouched) {
      // (batteries keep the charge they ran down to: saved with the project)
      this.paramsTouched = false;
      this.changed(false);
    }
  }

  /** most time a frame spends on physics steps (ms): the rest of a ~30 fps frame is for drawing */
  static STEP_BUDGET_MS = 14;
  /** sim seconds per real second, as it really runs (the speed asked for, unless the PC can't) */
  realRate = 1;
  private lastBehindLog = 0;
  private frame(t: number) {
    const dt = Math.min(0.1, (t - this.last) / 1000);
    this.last = t;
    this.fps = this.fps * 0.95 + (dt > 0 ? 1 / dt : 60) * 0.05;
    if (this.sim && this.mode === 'run') {
      // a game pad or the keyboard playing a PS2 controller's receiver, if one is on the bench
      if (this.circuit) this.pad.update(this.circuit.devices);
      this.acc += dt * this.speed;
      // As many physics steps as the time since the last frame needs, but no more than fit in a
      // frame's budget: on a slow PC the physics then runs in slow motion and the picture stays
      // smooth. (Before, every frame caught up on all the steps it owed, up to 40: each frame took
      // longer, so the next owed more, and a slow PC sank to about 10 frames a second.)
      const t0 = performance.now();
      let n = 0;
      while (this.acc >= STEP && n < 40) {
        this.circuit?.step(STEP);
        this.sim.step();
        if (this.circuit) this.pinGraph.sample(this.circuit);
        this.acc -= STEP;
        n++;
        if (performance.now() - t0 > App.STEP_BUDGET_MS) break;
      }
      if (this.acc >= STEP) this.acc = Math.min(this.acc, STEP); // (what it couldn't do is let go)
      // how fast the physics really runs against the clock (smoothed over about a second)
      if (dt > 0) this.realRate += ((n * STEP) / dt - this.realRate) * Math.min(1, dt);
      if (this.realRate < this.speed * 0.9 && t - this.lastBehindLog > 10000) {
        this.lastBehindLog = t;
        const ms = performance.now() - t0;
        console.info(`[speed] the physics runs at ${this.realRate.toFixed(2)}x of the ${this.speed}x asked: ${n} steps in ${ms.toFixed(1)} ms this frame (${n ? ((ms / n) * 1000).toFixed(0) : '?'} us a step), ${Math.round(this.fps)} fps`);
      }
      this.moveHeld(dt);
      this.sim.sync();
      const gp = this.sim.grabPoint();
      if (gp) {
        const pos = this.grabLine.geometry.attributes.position as THREE.BufferAttribute;
        pos.setXYZ(0, gp.x, gp.y, gp.z);
        pos.needsUpdate = true;
        this.hand.place(gp, this.stage.camera);
      }
    }
    // the camera never rolls, whatever turned it
    if (this.stage.camera.up.y !== 1) this.stage.camera.up.set(0, 1, 0);
    this.wires.sync(this.wiresNow(), this.views, this.selectedWire, dt);
    if (Math.floor(t / 200) !== Math.floor((t - dt * 1000) / 200)) this.refreshReadouts();
    if (this.project.belts?.length || this.beltMeshes.size) this.drawBelts();
    if (this.project.bands?.length || this.bandMeshes.size) this.drawBands();
    this._ins?.update();
    this._balance?.update();
    this.stage.render();
    requestAnimationFrame((x) => this.frame(x));
  }

  // ------------------------------------------------------------------------------------ wiring
  /** The pin nearest the mouse on screen (within 14 px), if any. */
  private pinAt(ev: { clientX: number; clientY: number }) {
    const r = this.stage.renderer.domElement.getBoundingClientRect();
    let best: { ref: PinRef; d: number; depth: number } | null = null;
    const p = new THREE.Vector3();
    for (const v of this.views.values())
      for (const pd of v.build.pins ?? []) {
        const body = v.bodies.get(pd.body)!;
        p.set(...pd.pos).applyMatrix4(body.matrixWorld).project(this.stage.camera);
        if (p.z > 1) continue;
        const x = (p.x * 0.5 + 0.5) * r.width + r.left, y = (-p.y * 0.5 + 0.5) * r.height + r.top;
        const d = Math.hypot(x - ev.clientX, y - ev.clientY);
        if (d < 14 && (!best || d < best.d - 2 || (Math.abs(d - best.d) <= 2 && p.z < best.depth))) best = { ref: { uid: v.inst.uid, pin: pd.id }, d, depth: p.z };
      }
    return best?.ref ?? null;
  }
  private pinLabel(ref: PinRef) {
    const v = this.views.get(ref.uid)!;
    const d = pinDef(v, ref.pin)!;
    return `${v.inst.name}: ${d.label ?? d.id}`;
  }
  private wiringMove(ev: PointerEvent) {
    const pin = this.pinAt(ev);
    const pos = this.rubber.geometry.attributes.position as THREE.BufferAttribute;
    if (this.wireStart) {
      const a = this.views.get(this.wireStart.uid)!;
      const ad = pinDef(a, this.wireStart.pin)!;
      const pa = new THREE.Vector3(...ad.pos).applyMatrix4(a.bodies.get(ad.body)!.matrixWorld);
      let pb: THREE.Vector3 | null = null;
      if (pin) {
        const b = this.views.get(pin.uid)!;
        const bd = pinDef(b, pin.pin)!;
        pb = new THREE.Vector3(...bd.pos).applyMatrix4(b.bodies.get(bd.body)!.matrixWorld);
      } else pb = this.stage.pointOnViewPlane(ev, pa);
      if (pb) {
        pos.setXYZ(0, pa.x, pa.y, pa.z);
        pos.setXYZ(1, pb.x, pb.y, pb.z);
        pos.needsUpdate = true;
        this.rubber.computeLineDistances();
        this.rubber.visible = true;
      }
    }
    this.hint(pin
      ? `${this.pinLabel(pin)}  ·  click to ${this.wireStart ? 'connect' : 'start a wire'}`
      : this.wireStart ? `From ${this.pinLabel(this.wireStart)}: click the pin to wire it to  ·  Esc cancel` : 'Wire tool: click a pin, then another pin  ·  C or Esc to leave');
  }
  private wiringClick(ev: PointerEvent) {
    const pin = this.pinAt(ev);
    if (!pin) {
      if (this.wireStart) { this.wireStart = null; this.rubber.visible = false; }
      else { // clicking a wire while wiring selects it (to delete)
        const hit = this.stage.pick(ev, [this.wires.group], false);
        if (hit?.object.userData.wireId) {
          this.selectedWire = hit.object.userData.wireId;
          this.refreshInspector();
        }
      }
      return;
    }
    if (!this.wireStart) {
      this.wireStart = pin;
      return;
    }
    const id = this.connect(this.wireStart, pin);
    this.wireStart = null;
    this.rubber.visible = false;
    if (id) this.selectedWire = id;
    this.refreshAll();
  }

  // ------------------------------------------------------------------------------------ plugs
  /** the wires as they are now: in a run its own copy (plugs come off and go on elsewhere), else the project's */
  wiresNow() {
    return this.runWires ?? this.project.wires;
  }
  /** how far a wire goes now: end to end through its bend points (cm); null if an end's part is gone */
  wirePathLength(w: Wire): number | null {
    return wireReach(this.views, w);
  }
  /** a run's rope for a wire with both plugs on (it holds its length between the pieces it joins) */
  private ropeFor(w: Wire) {
    if (!this.sim) return;
    const va = this.views.get(w.a.uid), vb = this.views.get(w.b.uid);
    const da = va && pinDef(va, w.a.pin), db = vb && pinDef(vb, w.b.pin);
    const pa = pinWorld(this.views, w.a), pb = pinWorld(this.views, w.b);
    if (da && db && pa && pb) this.sim.addWire(w.id, { uid: w.a.uid, body: da.body }, pa, { uid: w.b.uid, body: db.body }, pb, w.length ?? wireLengthFor(pa.distanceTo(pb)));
  }
  /** Take a wire's plug off its pin: the end lies loose where it is (running, it falls). */
  private unplug(w: Wire, end: 'a' | 'b', why: string) {
    if (w.loose?.[end]) return;
    const at = this.wires.endAt(w.id, end) ?? pinWorld(this.views, w[end]) ?? new THREE.Vector3(0, 1, 0);
    w.loose = { ...w.loose, [end]: at.toArray().map((x) => Math.round(x * 1000) / 1000) as V3 };
    if (this.sim && this.runWires) {
      const had = this.sim.removeWire(w.id);
      if (this.circuit) this.circuit.dirty = true;
      console.info(`[wire] ${w.id}: ${end} end off ${w[end].uid}/${w[end].pin} (${why}); ${had ? 'its rope is gone' : 'it had no rope (same piece)'}; the circuit is redone without it`);
    } else console.info(`[wire] ${w.id}: ${end} end off ${w[end].uid}/${w[end].pin} (${why}), lies at (${w.loose[end]!.join(', ')})`);
  }
  /** Push a wire's plug onto a pin. */
  private plugIn(w: Wire, end: 'a' | 'b', pin: PinRef) {
    w[end] = { uid: pin.uid, pin: pin.pin };
    if (w.loose) {
      delete w.loose[end];
      if (!w.loose.a && !w.loose.b) delete w.loose;
    }
    const on = plugged(w);
    if (this.sim && this.runWires) {
      if (on) this.ropeFor(w);
      if (this.circuit) this.circuit.dirty = true;
    } else if (on) {
      // (building: a wire too short for where it now goes is given the length it needs)
      const path = this.wirePathLength(w);
      if (w.jumper && path !== null && path > (w.length ?? 0)) this.log(`that ${w.jumper} cm jumper is ${(path - (w.length ?? 0)).toFixed(1)} cm too short to reach there: use a longer one`, 'warn');
      else if (path !== null && path > (w.length ?? 0)) {
        w.length = wireLengthFor(path);
        this.log(`that wire needed to be longer to reach: it is ${w.length} cm now`);
      }
    }
    const other = end === 'a' ? 'b' : 'a';
    this.log(`plug pushed onto ${this.pinLabel(pin)}${on ? `: it connects to ${this.pinLabel(w[other])}` : ' (its other end is still loose)'}`);
    console.info(`[wire] ${w.id}: ${end} end on ${pin.uid}/${pin.pin}; ${on ? 'both ends on, it carries current' : 'other end loose'}${this.sim ? ', circuit redone' : ''}`);
  }
  /** the plug or bend point (of the selected wire) nearest the mouse on screen, within 12 px */
  private plugAt(ev: { clientX: number; clientY: number }) {
    const r = this.stage.renderer.domElement.getBoundingClientRect();
    let best: { wireId: string; end?: 'a' | 'b'; bend?: number; at: THREE.Vector3; d: number } | null = null;
    const p = new THREE.Vector3();
    const consider = (o: THREE.Object3D, wireId: string, end?: 'a' | 'b', bend?: number) => {
      if (!o.visible || !o.parent) return;
      p.copy(o.position).project(this.stage.camera);
      if (p.z > 1) return;
      const x = (p.x * 0.5 + 0.5) * r.width + r.left, y = (-p.y * 0.5 + 0.5) * r.height + r.top;
      const d = Math.hypot(x - ev.clientX, y - ev.clientY) - (bend !== undefined ? 3 : 0);
      if (d < 12 && (!best || d < best.d)) best = { wireId, end, bend, at: o.position.clone(), d };
    };
    for (const [id, c] of this.wires.cables) {
      consider(c.plugs[0], id, 'a');
      consider(c.plugs[1], id, 'b');
    }
    for (const h of this.wires.handles) if (h.visible) consider(h, h.userData.wireId, undefined, h.userData.bend);
    return best as { wireId: string; end?: 'a' | 'b'; bend?: number; at: THREE.Vector3; d: number } | null;
  }
  private startPlugDrag(got: { wireId: string; end?: 'a' | 'b'; bend?: number; at: THREE.Vector3 }, ev: PointerEvent) {
    const w = this.wiresNow().find((x) => x.id === got.wireId);
    if (!w) return false;
    if (got.bend !== undefined && this.mode !== 'build') return false;
    const n = new THREE.Vector3();
    this.stage.camera.getWorldDirection(n);
    this.plugDrag = { wireId: got.wireId, end: got.end, bend: got.bend, from: got.at.clone(), plane: new THREE.Plane().setFromNormalAndCoplanarPoint(n, got.at), pulled: false, loose: !!(got.end && w.loose?.[got.end]), sx: ev.clientX, sy: ev.clientY };
    this.stage.orbit.enabled = false;
    if (got.end) this.hint(this.plugDrag.loose ? 'Carry the plug onto a pin to push it on' : `${this.pinLabel(w[got.end])}: pull to take the plug off`);
    return true;
  }
  /** how far (cm) a plug must be pulled before it comes off its pin */
  static PLUG_PULL_CM = 0.8;
  private movePlugDrag(ev: PointerEvent) {
    const g = this.plugDrag!;
    const w = this.wiresNow().find((x) => x.id === g.wireId);
    const target = this.stage.rayAt(ev).intersectPlane(g.plane, new THREE.Vector3());
    if (!w || !target) return;
    if (!g.pulled) {
      const need = g.end && !g.loose ? App.PLUG_PULL_CM : 0;
      if (Math.hypot(ev.clientX - g.sx, ev.clientY - g.sy) < 5 || target.distanceTo(g.from) < need) return;
      g.pulled = true;
      if (this.mode === 'build') this.snapshot();
      if (g.end) {
        if (!g.loose) this.unplug(w, g.end, 'pulled by hand');
        this.wires.drag = { wireId: w.id, end: g.end, at: target.clone() };
        for (const v of this.views.values()) if (v.build.pins?.length) addPinMarkers(v); // (every pin, to push it onto)
      }
    }
    target.y = Math.max(0.2, target.y);
    if (g.end) {
      const pin = this.pinAt(ev);
      const pw = pin && pinWorld(this.views, pin), f = pin && pinFacing(this.views, pin);
      if (pin && pw && f) {
        this.wires.drag!.at.copy(pw).addScaledVector(f, PLUG_L);
        this.hint(`${this.pinLabel(pin)}: let go to push the plug on`);
      } else {
        this.wires.drag!.at.copy(target);
        this.hint(this.mode === 'build' ? 'Carrying the plug: let go over a pin to push it on, anywhere else to leave it lying there' : 'Carrying the plug: let go over a pin to push it on, anywhere else to drop it');
      }
    } else if (g.bend !== undefined && w.bends?.[g.bend]) {
      // a bend point: onto the part under the mouse (it rides on it), or in the air where it is
      const hit = this.stage.pick(ev, [this.stage.partsRoot], true);
      const uid = hit?.object.userData.uid as string | undefined;
      const v = uid ? this.views.get(uid) : undefined;
      const at = hit ? hit.point.clone().addScaledVector(hit.normal ?? new THREE.Vector3(0, 1, 0), 0.15) : target;
      at.y = Math.max(0.15, at.y);
      const body = v?.bodies.get(v.mountBody);
      if (v && body) {
        body.updateWorldMatrix(true, false);
        w.bends[g.bend] = { uid: v.inst.uid, p: body.worldToLocal(at).toArray().map((x) => Math.round(x * 1000) / 1000) as V3 };
      } else w.bends[g.bend] = { p: at.toArray().map((x) => Math.round(x * 1000) / 1000) as V3 };
      this.hint(v ? `Bend point on ${v.inst.name}: let go to clip it there` : 'Bend point in the air: let go to leave it there  ·  double-click it to take it out');
    }
  }
  /** let go of a plug or bend point; false if it was only a click (no pull) */
  private endPlugDrag(ev: PointerEvent) {
    const g = this.plugDrag!;
    this.plugDrag = null;
    this.stage.orbit.enabled = true;
    if (!g.pulled) return false;
    const w = this.wiresNow().find((x) => x.id === g.wireId);
    if (w && g.end) {
      const at = this.wires.drag?.at.clone() ?? g.from.clone();
      this.wires.drag = null;
      const pin = this.pinAt(ev);
      if (pin) this.plugIn(w, g.end, pin);
      else {
        // building: it lies on whatever is under the mouse; running: it drops from the hand
        if (this.mode === 'build') {
          const hit = this.stage.pick(ev, [this.stage.partsRoot], true);
          if (hit) at.copy(hit.point).addScaledVector(hit.normal ?? new THREE.Vector3(0, 1, 0), 0.13);
        }
        w.loose = { ...w.loose, [g.end]: at.toArray().map((x) => Math.round(x * 1000) / 1000) as V3 };
        this.log(`a wire's plug is loose (it was on ${this.pinLabel(w[g.end])}): drag it onto a pin to push it on`);
        console.info(`[wire] ${w.id}: ${g.end} end left loose at (${w.loose[g.end]!.join(', ')})`);
      }
      this.refreshMarkers();
    } else if (w && g.bend !== undefined) console.info(`[wire] ${w.id}: bend point ${g.bend} now ${w.bends?.[g.bend]?.uid ? `on ${w.bends[g.bend].uid}` : 'in the air'} at (${w.bends?.[g.bend]?.p.join(', ')})`);
    if (this.mode === 'build') this.changed(false);
    else this.refreshInspector();
    this.hint('');
    return true;
  }
  /** Double-click on a wire: a bend point there (clipped to the part it lies on, or held in the air). */
  private addBend(id: string, point: THREE.Vector3, ev: MouseEvent) {
    const w = this.wiresNow().find((x) => x.id === id), c = this.wires.cables.get(id);
    if (!w || !c) return;
    const running = this.mode !== 'build' && !!this.runWires;
    // (where it goes in the cable's order: after the holds before the nearest point of the chain)
    let near = 0, bestD = Infinity;
    const p = new THREE.Vector3();
    for (let i = 0; i < c.n; i++) {
      const d = c.at(i, p).distanceToSquared(point);
      if (d < bestD) { bestD = d; near = i; }
    }
    let k = 0;
    for (let j = 1; j < c.holdAt.length - 1; j++) if (c.holdAt[j] < near) k = j;
    const under = this.stage.pick(ev, [running ? this.stage.runRoot : this.stage.partsRoot], false);
    let o: THREE.Object3D | null = under ? under.object : null;
    while (o && o.userData.uid === undefined) o = o.parent;
    const uid = under && under.point.distanceTo(point) < 1 ? (o?.userData.uid as string | undefined) : undefined;
    const v = uid ? this.views.get(uid) : undefined, body = v?.bodies.get(v.mountBody);
    if (!running) this.snapshot();
    let bend: NonNullable<Wire['bends']>[number];
    if (v && body) {
      body.updateWorldMatrix(true, false);
      bend = { uid: v.inst.uid, p: body.worldToLocal(point.clone()).toArray().map((x) => Math.round(x * 1000) / 1000) as V3 };
    } else bend = { p: point.toArray().map((x) => Math.round(x * 1000) / 1000) as V3 };
    (w.bends ??= []).splice(k, 0, bend);
    this.selectedWire = id;
    this.selected = null;
    if (running) {
      this.refreshInspector();
      console.info(`[wire] ${id}: bend point added in the run${v ? ` on ${v.inst.name}` : ' in the air'}; ${w.bends.length} now (gone when the run stops)`);
    } else this.changed(false);
    this.log(`bend point added${v ? ` (clipped to ${v.inst.name})` : ' (held in the air)'}${running ? ' for this run' : ''}: drag it to route the wire, double-click it to take it out`);
  }
  private removeBend(id: string, i: number) {
    const w = this.wiresNow().find((x) => x.id === id);
    if (!w?.bends?.[i]) return;
    const running = this.mode !== 'build' && !!this.runWires;
    if (!running) this.snapshot();
    w.bends.splice(i, 1);
    if (!w.bends.length) delete w.bends;
    if (running) {
      this.refreshInspector();
      console.info(`[wire] ${id}: bend point ${i} taken out in the run; ${w.bends?.length ?? 0} left`);
    } else this.changed(false);
    this.log('bend point taken out');
  }

  // ------------------------------------------------------------------------------------ the hand
  /** X while running: holding something, pin it in the air at the point held (or take out the pin
   *  there); not holding, over a pinned piece, take all its pins out. */
  private pinKey() {
    const sim = this.sim!;
    if (this.grabLine.visible) {
      const rb = sim.heldBody();
      const before = rb ? sim.pinCount(rb) : 0;
      const n = sim.pinHeld();
      if (n < 0) { this.hint('That can not be pinned'); return; }
      if (n > before || (n === before && n === 3)) {
        const what = n === 1 ? 'it can only turn about that point; grab it somewhere else to swing it, X there adds a second pin (a hinge)'
          : n === 2 ? 'a hinge: it only turns about the line through the two pins; a third pin off that line holds it still'
          : 'three pins: it is held still (X on a pin takes it out)';
        this.log(`pinned (${n}): ${what}`);
        this.hint(`Pinned (${n}): ${what}`);
        // (the point held can't move now: the hand lets go so the next grab can swing it)
        if (this.lastPointer) this.releaseGrab(this.lastPointer);
      } else {
        this.log(`pin taken out: ${n} left`);
        this.hint(n ? `Pin taken out: ${n} left` : 'Pin taken out: it moves freely');
      }
      return;
    }
    const ev = this.lastPointer;
    if (!ev) return;
    const hit = this.stage.pick(ev, [this.stage.runRoot], false);
    let o: THREE.Object3D | null = hit ? hit.object : null;
    while (o && !o.userData.isBody && !o.userData.clump) o = o.parent;
    const piece = o?.userData.clump as { rb: RAPIER_NS.RigidBody } | undefined;
    const rb = piece ? piece.rb : o ? sim.bodyOf(o) : null;
    const n = rb ? sim.unpin(rb) : 0;
    this.hint(n ? `Took out ${n} pin${n > 1 ? 's' : ''}: it moves freely` : 'X: hold a piece and press X to pin it at that point; X over a pinned piece takes its pins out');
  }
  /** Let go of what the grab holds. */
  private releaseGrab(ev: { clientX: number; clientY: number }) {
    this.sim?.grabEnd();
    this.grabLine.visible = false;
    this.grabPlane = null;
    this.stage.orbit.enabled = true;
    this.hand.setPose('open');
    this.handHover(ev);
  }
  /** Turn the camera round its target by a mouse movement (pixels): left-right about the vertical,
   *  up-down within limits. It never rolls: "up" stays straight up. The plane a held thing moves on
   *  turns to face the camera again, through where it is held now (so it doesn't jump). */
  private turnCamera(dx: number, dy: number) {
    const cam = this.stage.camera, o = this.stage.orbit;
    const off = cam.position.clone().sub(o.target);
    const sph = new THREE.Spherical().setFromVector3(off);
    sph.theta -= dx * 0.006;
    sph.phi = Math.max(0.08, Math.min(o.maxPolarAngle, sph.phi - dy * 0.006));
    cam.position.copy(o.target).add(new THREE.Vector3().setFromSpherical(sph));
    cam.up.set(0, 1, 0);
    cam.lookAt(o.target);
    const t = this.sim?.grabTarget();
    if (t) {
      const n = new THREE.Vector3();
      cam.getWorldDirection(n);
      this.grabPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, t);
    }
  }
  /** Each frame while holding something: WASD move the camera (as it faces), R / F up and down, and
   *  what it holds comes along, staying where it is in front of the camera. Shift is faster. */
  private moveHeld(dt: number) {
    if (!this.sim || !this.grabLine.visible || !this.keysDown.size) return;
    const k = this.keysDown;
    const fwd = new THREE.Vector3();
    this.stage.camera.getWorldDirection(fwd);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) return;
    fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0));
    const move = new THREE.Vector3()
      .addScaledVector(fwd, (k.has('w') ? 1 : 0) - (k.has('s') ? 1 : 0))
      .addScaledVector(right, (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0))
      .addScaledVector(new THREE.Vector3(0, 1, 0), (k.has('r') ? 1 : 0) - (k.has('f') ? 1 : 0));
    if (move.lengthSq() < 1e-6) return;
    const speed = k.has('shift') ? 80 : 25; // cm/s
    move.normalize().multiplyScalar(speed * dt);
    const t = this.sim.grabTarget();
    if (!t) return;
    // the camera (and the point it turns round) moves; the held point moves with it, so it stays the
    // same distance in front of the camera (it can't go under the bench: then it just rests there)
    const cam = this.stage.camera, o = this.stage.orbit;
    cam.position.add(move);
    o.target.add(move);
    t.add(move);
    t.y = Math.max(0.3, t.y);
    this.sim.grabMove(t);
    this.grabPlane?.translate(move);
    const pos = this.grabLine.geometry.attributes.position as THREE.BufferAttribute;
    pos.setXYZ(1, t.x, t.y, t.z);
    pos.needsUpdate = true;
  }

  // ------------------------------------------------------------------------------------ water
  /** the water settings (remembered): pouring from the hand on or off, how fast, the drops' size and
   *  how many there can be */
  water = (() => {
    const d = { pour: false, rate: 60, size: 0.6, cap: 4000, material: 'water', temp: 20, form: 'auto' as 'auto' | 'powder', heatView: false };
    try { Object.assign(d, JSON.parse(localStorage.getItem('bench.water') ?? '{}'), { pour: false }); } catch { /* (defaults) */ }
    return d;
  })();
  private pourActive = false;
  private showWater: (() => void) | null = null;
  private saveWater() {
    const { rate, size, cap, material, temp, form, heatView } = this.water;
    localStorage.setItem('bench.water', JSON.stringify({ rate, size, cap, material, temp, form, heatView }));
    if (this.sim) {
      this.sim.heat.speed = this.project.heatTime ?? 1;
      this.sim.fluid.heatView = heatView;
      this.sim.fluid.pourAs(this.pourWhat());
    }
    this.showWater?.();
  }
  /** what the pouring hand pours: a material, how hot, and (a solid) as a powder or as it comes */
  private pourWhat() {
    return { material: this.water.material, temp: this.water.temp, form: this.water.form };
  }
  setPour(on: boolean) {
    this.water.pour = on;
    if (!on && this.pourActive) { this.pourActive = false; this.sim?.fluid.pour(null); this.stage.orbit.enabled = true; }
    this.showWater?.();
    this.hint(on ? `Pouring hand: hold the left button where you want water (${this.water.rate} mL a second, from 10 cm above)${this.sim ? '' : '. Press Run first'}  ·  P: back to the grabbing hand` : 'Grabbing hand');
    if (this.sim && this.lastPointer && this.mode !== 'build') this.handHover(this.lastPointer, false);
  }
  /** where the pouring hand is: 10 cm above what the mouse points at (or the bench) */
  private pourSource(ev: { clientX: number; clientY: number }) {
    const hit = this.stage.pick(ev, [this.stage.runRoot], false);
    let at = hit?.point ?? null;
    if (!at) {
      const ray = this.stage.rayAt(ev);
      at = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
      if (!at || at.distanceTo(ray.origin) > 3000) return null;
    }
    return at.clone().add(new THREE.Vector3(0, 10, 0));
  }

  // ------------------------------------------------------------------------------------ the hand (hover)
  /** Run mode, nothing held: the faint ball on what the mouse points at (something it can take), or,
   *  with Shift, the solid ball rolling along the bench (shoving things; the wheel raises it). */
  private handHover(ev: { clientX: number; clientY: number; shiftKey?: boolean }, shift = !!ev.shiftKey) {
    if (!this.sim) return;
    if (shift) {
      const y = 1.2 + this.pushLift;
      const ray = this.stage.rayAt(ev);
      const at = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), new THREE.Vector3());
      if (!at || at.distanceTo(ray.origin) > 2000) return;
      this.hand.setPose('flat');
      this.hand.place(at, this.stage.camera);
      this.sim.handPush(at);
      this.hint(`Pushing with the ball: move the mouse to shove things${this.pushLift ? ` (${this.pushLift.toFixed(1)} cm up)` : ''}, wheel raises / lowers it, let go of Shift to stop`);
      return;
    }
    this.sim.handPush(null);
    if (this.water.pour) {
      // pouring: the hand is the blue ball above where the mouse points; hold the button to pour
      const src = this.pourSource(ev);
      if (src) {
        this.hand.setPose('pour');
        this.hand.place(src, this.stage.camera);
        this.stage.renderer.domElement.style.cursor = 'crosshair';
        if (this.pourActive) this.sim.fluid.pour(src, this.water.rate, this.pourWhat());
      } else this.hand.hide();
      return;
    }
    const hit = this.stage.pick(ev, [this.stage.runRoot], false);
    let o: THREE.Object3D | null = hit?.object ?? null;
    while (o && !o.userData.isBody) o = o.parent;
    const uid = hit?.object.userData.uid as string | undefined;
    const loose = !!(o && uid && this.sim.poseOf(uid, (hit!.object.userData.body as string) ?? 'body')?.fixed === false);
    if (hit && loose) {
      this.hand.setPose('open');
      this.hand.place(hit.point, this.stage.camera);
      this.stage.renderer.domElement.style.cursor = 'grab';
    } else {
      this.hand.hide();
      this.stage.renderer.domElement.style.cursor = '';
    }
  }

  // ------------------------------------------------------------------------------------ input
  private bindInput() {
    const c = this.stage.renderer.domElement;
    c.addEventListener('pointerdown', (ev) => {
      this.pointerDown = { x: ev.clientX, y: ev.clientY, button: ev.button };
      this.lastPointer = ev;
      // building, Ctrl (or Shift) + drag: a box to select every part in it (not on the move arrows)
      if (this.mode === 'build' && ev.button === 0 && (ev.ctrlKey || ev.shiftKey) && !this.placing && !this.wiring && !this.gluing && !this.banding && !this.belting && !this._ins?.mode && !(this.stage.gizmo as any).axis) {
        this.startMarquee(ev);
        return;
      }
      if (this.mode !== 'build' && ev.button === 0 && this._ins?.mode) { this._ins.click(ev); return; }
      // a wire's plug (pull it off its pin, carry it, push it onto another) or a bend point
      if (ev.button === 0 && !ev.ctrlKey && !ev.shiftKey && !this.placing && !this.wiring && !this.gluing && !this.banding && !this.belting && !this._ins?.mode
        && !(this.mode !== 'build' && this.water.pour) && !(this.stage.gizmo as any).axis) {
        const got = this.plugAt(ev);
        if (got && this.startPlugDrag(got, ev)) {
          c.setPointerCapture(ev.pointerId);
          return;
        }
      }
      if (this.mode !== 'build' && ev.button === 0 && this.sim) {
        if (this.water.pour && !ev.ctrlKey) {
          const src = this.pourSource(ev);
          if (src) {
            this.pourActive = true;
            this.sim.fluid.pour(src, this.water.rate, this.pourWhat());
            this.stage.orbit.enabled = false;
            this.hand.setPose('pour');
            this.hand.place(src, this.stage.camera);
            this.hint(`Pouring ${this.water.rate} mL a second: move the mouse to aim, let go to stop  ·  P: back to the grabbing hand`);
            c.setPointerCapture(ev.pointerId);
            console.info(`[fluid] pouring from (${src.x.toFixed(1)}, ${src.y.toFixed(1)}, ${src.z.toFixed(1)}) at ${this.water.rate} mL/s`);
          }
          return;
        }
        const hit = this.stage.pick(ev, [this.stage.runRoot], false);
        if (ev.ctrlKey) {
          // Ctrl+click: mark a piece (or unmark it); dragging any marked piece carries them all
          this.toggleMark(hit);
          return;
        }
        const dev = hit && this.circuit?.devices.find((d) => d.view.inst.uid === hit.object.userData.uid && d.press);
        if (dev && this.circuit) { // a button: press it (released on mouse up)
          dev.press!(true);
          this.pressed = dev;
          this.circuit.dirty = true;
          this.stage.orbit.enabled = false;
          return;
        }
        if (hit) {
          let o: THREE.Object3D | null = hit.object;
          while (o && !o.userData.isBody && !o.userData.clump) o = o.parent;
          // (a solid piece the liquid froze into, or a part's body: held the same way after this)
          const piece = o?.userData.clump as { rb: RAPIER_NS.RigidBody; name: string } | undefined;
          if (piece ? this.sim.grabPiece(piece.rb, hit.point, piece.name) : o && this.sim.grabStart(o, hit.point)) {
            if (piece) {
              const t = this.sim.fluid.clumps.tempOfBody(piece.rb);
              if (t > 60) this.log(`hand: ${piece.name} is at ${Math.round(t)} C. In real life use tongs and gloves.`, 'warn');
            }
            this.stage.orbit.enabled = false;
            const n = new THREE.Vector3();
            this.stage.camera.getWorldDirection(n);
            this.grabPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, hit.point);
            this.hand.setPose('grip');
            this.hand.place(hit.point, this.stage.camera);
            // a marked piece: the other marked ones come too, each by the point it was marked at
            const key = `${hit.object.userData.uid}/${(hit.object.userData.body as string) ?? 'body'}`;
            let more = 0;
            if (this.runMarks.has(key)) {
              const items: { obj: THREE.Object3D; point: THREE.Vector3 }[] = [];
              for (const [k, m] of this.runMarks) {
                if (k === key) continue;
                const obj = this.views.get(m.uid)?.bodies.get(m.body);
                if (obj) items.push({ obj, point: obj.localToWorld(new THREE.Vector3(...m.local)) });
              }
              more = this.sim.grabAlso(items);
            }
            this.hint(`Holding ${more ? `${more + 1} pieces` : 'it'} (grip ${Math.round(this.sim.grip * 100)} %): mouse moves ${more ? 'them' : 'it'}; W A S D / R F move the camera and ${more ? 'they come' : 'it comes'} along (Shift: faster), right-drag turns the camera, Q / E turn ${more ? 'them' : 'it'}, wheel or Up / Down arrows = grip, X pins it where you hold it, let go to drop`);
            this.grabLine.visible = true;
            const pos = this.grabLine.geometry.attributes.position as THREE.BufferAttribute;
            pos.setXYZ(1, hit.point.x, hit.point.y, hit.point.z);
            pos.needsUpdate = true;
            c.setPointerCapture(ev.pointerId);
          }
        }
      }
    });
    c.addEventListener('pointermove', (ev) => {
      if (this.marquee) {
        this.moveMarquee(ev);
        return;
      }
      if (this.plugDrag) {
        this.lastPointer = ev;
        this.movePlugDrag(ev);
        return;
      }
      if (this.placing) this.placingMove(ev);
      if (this.wiring) this.wiringMove(ev);
      const prevPointer = this.lastPointer;
      this.lastPointer = ev;
      if (this.sim && this.mode !== 'build' && !this.grabLine.visible) this.handHover(ev);
      if (this.sim && this.grabLine.visible && !(ev.buttons & 1)) {
        // (the left button came up while the right was down: no pointerup for that, so let go here)
        this.releaseGrab(ev);
        return;
      }
      if (this.sim && this.grabLine.visible && ev.buttons & 2) {
        // holding something, right button down: turn the camera round (it stays level), and the held
        // thing goes with the mouse: under the pointer, as far from the camera as it was
        if (!prevPointer) return;
        const held = this.sim.grabTarget();
        const dist = held ? this.stage.camera.position.distanceTo(held) : 0;
        this.turnCamera(ev.clientX - prevPointer.clientX, ev.clientY - prevPointer.clientY);
        if (held && dist > 0) {
          const ray = this.stage.rayAt(ev);
          const target = ray.origin.clone().addScaledVector(ray.direction, dist);
          target.y = Math.max(0.3, target.y);
          this.sim.grabMove(target);
          const n = new THREE.Vector3();
          this.stage.camera.getWorldDirection(n);
          this.grabPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, target);
          const pos = this.grabLine.geometry.attributes.position as THREE.BufferAttribute;
          pos.setXYZ(1, target.x, target.y, target.z);
          pos.needsUpdate = true;
        }
        return;
      }
      if (this.sim && this.grabLine.visible) {
        const ray = this.stage.rayAt(ev);
        const target = this.grabPlane ? ray.intersectPlane(this.grabPlane, new THREE.Vector3()) : null;
        if (target && target.distanceTo(ray.origin) < 5000) {
          target.y = Math.max(0.3, target.y);
          this.sim.grabMove(target);
          const pos = this.grabLine.geometry.attributes.position as THREE.BufferAttribute;
          pos.setXYZ(1, target.x, target.y, target.z);
          pos.needsUpdate = true;
        }
      }
    });
    c.addEventListener('pointerup', (ev) => {
      const d = this.pointerDown;
      this.pointerDown = null;
      if (this.plugDrag && this.endPlugDrag(ev)) return;
      if (this.pourActive) {
        this.pourActive = false;
        this.sim?.fluid.pour(null);
        this.stage.orbit.enabled = true;
        if (this.sim) console.info(`[fluid] stopped pouring: ${this.sim.fluid.n} drops (${Math.round(this.sim.fluid.volume)} mL) in all`);
        return;
      }
      if (this.pressed) {
        this.pressed.press!(false);
        this.pressed = null;
        if (this.circuit) this.circuit.dirty = true;
        this.stage.orbit.enabled = true;
        return;
      }
      if (this.sim && this.grabLine.visible) {
        if (ev.button === 2) return; // (the right button up: still holding with the left)
        this.releaseGrab(ev);
        return;
      }
      if (this.marquee && this.endMarquee(ev)) return; // (a box drawn: else it was a Ctrl+click)
      if (!d || d.button !== 0 || Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 5) return; // that was a camera drag
      if (this.mode === 'build' && this._ins?.mode) { this._ins.click(ev); return; }
      if (this.mode !== 'build') return;
      if ((this.stage.gizmo as any).dragging) return;
      if (this.placing) return this.placingClick(ev);
      if (this.wiring) return this.wiringClick(ev);
      const hit = this.stage.pick(ev, [this.stage.partsRoot, this.wires.group], false);
      if (hit?.object.userData.wireId && !this.gluing) {
        this.selected = null;
        this.selectedWire = hit.object.userData.wireId;
        this.applySelection();
        this.refreshInspector();
        return;
      }
      if (this.selectedWire) this.selectedWire = null;
      if (this.banding) {
        // a rubber band's ends: a point on a part each (in that part's body's frame)
        const uid = hit?.object.userData.uid as string | undefined, body = (hit?.object.userData.body as string | undefined) ?? 'body';
        const o = uid ? this.views.get(uid)?.bodies.get(body) : undefined;
        if (!hit || !uid || !o) {
          this.banding = null;
          this.refreshAll();
          return;
        }
        o.updateWorldMatrix(true, false);
        const at = o.worldToLocal(hit.point.clone()).toArray().map((x) => Math.round(x * 1000) / 1000) as V3;
        if (!this.banding.from) {
          this.banding.from = { uid, body, at };
          this.refreshAll();
          return;
        }
        const from = this.banding.from;
        this.banding = null;
        this.addBand(from, { uid, body, at });
        this.refreshAll();
        return;
      }
      if (this.belting) {
        const from = this.belting;
        this.belting = null;
        if (hit && hit.object.userData.uid !== from) this.addBelt(from, hit.object.userData.uid);
        else this.refreshInspector();
        return;
      }
      if (this.gluing) {
        if (hit && hit.object.userData.uid !== this.gluing) this.glueTo(hit.object.userData.uid, hit.object.userData.body);
        else {
          this.gluing = null;
          this.refreshInspector();
        }
        return;
      }
      if ((ev.ctrlKey || ev.shiftKey) && hit) return this.toggleSelect(hit.object.userData.uid as string);
      if ((ev.ctrlKey || ev.shiftKey) && !hit) return; // (keeps what's selected)
      this.select(hit ? (hit.object.userData.uid as string) : null);
    });
    c.addEventListener('wheel', (ev) => {
      if (!this.sim || this.mode === 'build') return;
      const notch = Math.sign(ev.deltaY) * Math.min(3, Math.max(1, Math.abs(ev.deltaY) / 100));
      if (this.grabLine.visible) {
        // the wheel sets how hard the grab pulls (the camera doesn't zoom meanwhile; nothing moves)
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const g = this.sim.setGrip(this.sim.grip * Math.pow(1.25, -notch));
        this.hint(`Grip: ${Math.round(g * 100)} % (${Math.round(g * 60)} N)${g <= 0.05 ? ' (gentlest)' : ''}  ·  wheel up = firmer, down = gentler  ·  Q / E turn it  ·  let go to drop it`);
      } else if (ev.shiftKey) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        this.pushLift = Math.max(0, Math.min(40, this.pushLift - notch * 0.8));
        this.handHover(ev as unknown as PointerEvent);
      }
    }, { capture: true, passive: false });
    window.addEventListener('keyup', (ev) => this.keysDown.delete(ev.key.toLowerCase()));
    window.addEventListener('blur', () => this.keysDown.clear());
    c.addEventListener('contextmenu', (ev) => { if (this.mode !== 'build') ev.preventDefault(); });
    window.addEventListener('keyup', (ev) => {
      if (ev.key === 'Shift' && this.sim && this.mode !== 'build' && !this.grabLine.visible) {
        this.sim.handPush(null);
        if (this.lastPointer) this.handHover(this.lastPointer, false);
      }
    });
    c.addEventListener('pointerleave', () => {
      if (this.sim && !this.grabLine.visible) {
        this.sim.handPush(null);
        this.hand.hide();
      }
    });
    c.addEventListener('dblclick', (ev) => {
      // double-click a wire to put a bend point there; double-click a bend point to take it out
      // (building, or running: then only for this run)
      const running = this.mode !== 'build' && !!this.sim;
      const partsRoot = running ? this.stage.runRoot : this.stage.partsRoot;
      if ((this.mode === 'build' || running) && !this.wiring && !this.placing) {
        const got = this.plugAt(ev);
        if (got?.bend !== undefined) return this.removeBend(got.wireId, got.bend);
        const hit = this.stage.pick(ev, [partsRoot, this.wires.group], false);
        const ud = hit?.object.userData;
        if (hit && ud?.wireId && ud.plug === undefined && ud.bend === undefined) return this.addBend(ud.wireId, hit.point, ev);
      }
      // a part: the camera looks at it (running, the part under the mouse, where it is now)
      let v = this.selected ? this.views.get(this.selected) : null;
      if (running) {
        const hit = this.stage.pick(ev, [partsRoot], false);
        let o: THREE.Object3D | null = hit ? hit.object : null;
        while (o && !o.userData.isBody) o = o.parent;
        const under = o?.userData.uid ? this.views.get(o.userData.uid as string) : null;
        if (under) v = under;
        if (v) {
          this.stage.frame([...v.bodies.values()]);
          console.info(`[view] run: camera framed on ${v.inst.name}${under ? ' (double-clicked)' : ' (selected)'}`);
          return;
        }
      }
      if (v) this.stage.frame([v.root]);
    });
    window.addEventListener('keydown', (ev) => {
      const tag = (ev.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const k = ev.key.toLowerCase();
      if (this.mode === 'run' && !ev.ctrlKey && this.pad.claims(ev.key)) return; // (a PS2 pad is being played)
      if ((ev.ctrlKey || ev.metaKey) && k === 'f' && this.catSearch && !document.querySelector('.modal')) {
        ev.preventDefault(); // Ctrl+F: search the parts list
        this.catSearch.focus();
        this.catSearch.select();
        return;
      }
      if (this.sim && this.grabLine.visible && !ev.ctrlKey && ['w', 'a', 's', 'd', 'r', 'f', 'shift'].includes(k)) {
        // holding something: these move it (see moveHeld), and nothing else
        this.keysDown.add(k);
        ev.preventDefault();
        return;
      }
      if (this.sim && this.grabLine.visible && (k === 'arrowup' || k === 'arrowdown')) {
        // the grip with the keys too (a trackpad has no wheel to spare while it holds the button):
        // up = firmer, down = gentler, a quarter each press, as a wheel notch
        ev.preventDefault();
        const g = this.sim.setGrip(this.sim.grip * (k === 'arrowup' ? 1.25 : 1 / 1.25));
        this.hint(`Grip: ${Math.round(g * 100)} % (${Math.round(g * 60)} N)${g <= 0.05 ? ' (gentlest)' : ''}  ·  Up / Down arrow (or the wheel) = firmer / gentler  ·  Q / E turn it  ·  let go to drop it`);
        return;
      }
      if (this.sim && this.mode !== 'build' && k === 'x' && !ev.ctrlKey) {
        ev.preventDefault();
        this.pinKey();
        return;
      }
      if (this.sim && this.grabLine.visible && (k === 'q' || k === 'e') && !ev.ctrlKey) {
        this.sim.grabTurn(k === 'q' ? 15 : -15);
        return;
      }
      if (ev.key === 'Shift' && this.sim && this.mode !== 'build' && !this.grabLine.visible && this.lastPointer) {
        this.handHover(this.lastPointer, true);
        return;
      }
      if (ev.ctrlKey && k === 's') { ev.preventDefault(); this.save(); }
      else if (ev.ctrlKey && k === 'o') { ev.preventDefault(); this.open(); }
      else if (ev.ctrlKey && k === 'z') { ev.preventDefault(); this.undoStep(true); }
      else if (ev.ctrlKey && k === 'y') { ev.preventDefault(); this.undoStep(false); }
      else if (ev.ctrlKey && k === 'd') { ev.preventDefault(); this.duplicateSelected(); }
      else if (k === ' ') { ev.preventDefault(); this.mode === 'build' ? this.run() : this.pause(); }
      else if (k === 'escape') {
        if (this._ins?.mode) this._ins.setMode(this._ins.mode);
        else if (this.placing) this.cancelPlacing();
        else if (this.wireStart) { this.wireStart = null; this.rubber.visible = false; this.refreshAll(); }
        else if (this.wiring) this.toggleWiring(false);
        else if (this.mode !== 'build' && this.runMarks.size) { this.clearMarks(); this.hint('Marks cleared'); }
        else if (this.mode !== 'build') this.stop();
        else { this.selectedWire = null; this.select(null); }
      }
      else if (k === 'delete' || k === 'backspace') { if (this.selectedWire && this.mode === 'build') this.deleteWire(this.selectedWire); else this.deleteSelected(); }
      else if (k === 'p' && !ev.ctrlKey) this.setPour(!this.water.pour);
      else if (k === 'c' && !ev.ctrlKey) this.toggleWiring();
      else if (k === 'm' && !ev.ctrlKey) this.ins.setMode('ruler');
      else if (k === 'v' && !ev.ctrlKey) this.ins.setMode('meter');
      else if (k === 'r') {
        if (this.placing) { this.placing.spin += Math.PI / 2; this.refreshAll(); }
        else if (this.selected && this.mode === 'build' && this.movers().length > 1) this.turnSelected();
        else if (this.selected && this.mode === 'build') {
          const v = this.views.get(this.selected)!;
          this.snapshot();
          v.root.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2));
          this.gizmoMoved();
        }
      } else if (k === 'g' && !ev.ctrlKey) {
        this.setGrid({ snap: !this.grid.snap });
        this.log(`snap to grid: ${this.grid.snap ? 'on' : 'off'}`);
      } else if (k === 'w') this.stage.gizmo.setMode('translate');
      else if (k === 'e') this.stage.gizmo.setMode('rotate');
      else if (k === 'f') {
        const sel: THREE.Object3D[] = [];
        for (const u of this.selectedAll()) { const r = this.views.get(u)?.root; if (r) sel.push(r); }
        this.stage.frame(sel.length ? sel : [this.stage.partsRoot]);
      }
    });
    // (moving: snapped by snapMoved, to the bench's grid or the part's own; turning: 5 degree steps)
    this.stage.gizmo.setTranslationSnap(null);
    this.stage.gizmo.setRotationSnap(this.grid.snap ? THREE.MathUtils.degToRad(5) : null);
    this.stage.gizmo.addEventListener('dragging-changed', (e: any) => { if (!e.value) this.gridDots.visible = false; });
  }

  // ------------------------------------------------------------------------------------ files
  async save() {
    this.project.libraries = librariesUsed(this.project); // whoever opens it learns what to install
    const text = JSON.stringify(this.project, null, 1);
    try {
      const path = await saveText(`${this.project.name || 'bench'}.bench`, text);
      if (!path) return;
      this.filePath = path;
      this.dirty = false;
      this.refreshAll();
      this.log(`saved ${path}`);
    } catch (e) {
      this.log(`couldn't save: ${(e as Error).message}`, 'bad');
    }
  }
  async open() {
    try {
      const f = await openText();
      if (!f) return;
      const raw = JSON.parse(f.text);
      await this.ensureLibraries(raw);
      const { project, problems } = validate(raw);
      if (!project) return this.log(`couldn't open ${f.name}: ${problems.join('; ')}`, 'bad');
      this.load(project, f.name);
      for (const p of problems) this.log(p, 'warn');
    } catch (e) {
      this.log(`couldn't open: ${(e as Error).message}`, 'bad');
    }
  }
  /** A project with parts from libraries that aren't installed: offer to get them from the library list. */
  async ensureLibraries(raw: any) {
    const missing = missingTypes(raw);
    if (!missing.length) return;
    const ids = [...new Set(missing.filter((t) => t.includes('/')).map((t) => t.split('/')[0]))].filter((id) => !installed.has(id));
    const named = (raw.libraries ?? []).filter((l: any) => ids.includes(l?.id)).map((l: any) => `${l.name ?? l.id} ${l.version ?? ''}`.trim());
    if (!ids.length) return;
    const list = (named.length ? named : ids).join('\n');
    if (!confirm(`This project uses parts from libraries you don't have:\n\n${list}\n\nGet them from the library list now? (Without them, those parts are left out.)`)) return;
    try {
      const list = await fetchRegistry();
      for (const id of ids) {
        const e = list.find((x) => x.id === id);
        if (!e) {
          this.log(`library ${id} isn't on the library list: ask whoever made the project for its .benchlib file`, 'warn');
          continue;
        }
        const r = await installFromRegistry(e);
        this.log(r.message, r.ok ? 'info' : 'warn');
      }
    } catch (e) {
      this.log(`couldn't get the library list: ${(e as Error).message}`, 'warn');
    }
  }

  load(project: Project, from: string | null) {
    this.stop();
    this.dock.flush(); // (typing in the program editor belongs to the old project)
    this.snapshot();
    const shelf = this.shelfTime(project);
    this.project = project;
    this.filePath = from;
    this.selected = null;
    this.dock.projectChanged();
    this.changed();
    this.showRoom();
    this.showGravity();
    this.dirty = false;
    this.stage.frame([this.stage.partsRoot]);
    this.log(`opened ${project.name} (${project.parts.length} parts)` + (shelf ? `; ${shelf}` : ''));
  }
  newBench() {
    this.stop();
    this.dock.flush();
    this.snapshot();
    this.project = newProject();
    this.filePath = null;
    this.selected = null;
    this.dock.projectChanged();
    this.changed();
    this.showRoom();
    this.showGravity();
    this.log('new, empty bench (Ctrl+Z brings the old one back)');
  }

  // ------------------------------------------------------------------------------------ UI
  private nameOf(uid: string) {
    return this.project.parts.find((p) => p.uid === uid)?.name ?? '?';
  }
  private instOf(uid: string | null) {
    return uid ? this.project.parts.find((p) => p.uid === uid) ?? null : null;
  }
  private hint(text: string) {
    this.hintEl.textContent = text;
    this.hintEl.style.display = text ? '' : 'none';
  }

  private toolbarButtons: Record<string, HTMLButtonElement> = {};
  private showRoom = () => {};
  private showGravity = () => {};
  /** keys held down now (lower case): WASD / R F move the camera, carrying what the grab holds */
  private keysDown = new Set<string>();
  /** the glue check while running (glue.ts) */
  glueCheck: GlueCheck | null = null;
  private buildToolbar() {
    const b = (key: string, label: string, title: string, fn: () => void, cls = '') => {
      const x = el('button', { textContent: label, title, className: cls, onclick: fn });
      this.toolbarButtons[key] = x;
      return x;
    };
    const gravity = el('select', { title: 'Gravity: real Earth gravity, or less (things fall slower and float more)' }) as HTMLSelectElement;
    const GRAVS: [number, string][] = [[1, 'Gravity: Earth'], [0.38, 'Gravity: Mars'], [0.165, 'Gravity: Moon'], [0.05, 'Gravity: floaty']];
    for (const [g, label] of GRAVS) gravity.append(el('option', { value: String(g), textContent: label }));
    gravity.onchange = () => {
      const g = Number(gravity.value);
      this.project.gravity = g === 1 ? undefined : g;
      this.dirty = true;
      this.sim?.setGravity(g);
      this.log(`${gravity.selectedOptions[0].textContent}${g === 1 ? ' (real)' : ` (${Math.round(g * 100)} % of Earth's)`}`);
    };
    gravity.style.cssText = 'background:var(--panel-2);color:var(--text);border:1px solid var(--line);border-radius:5px;padding:4px';
    this.showGravity = () => { gravity.value = String(this.project.gravity ?? 1); if (!gravity.value) gravity.value = '1'; };
    const glue = el('select', { title: 'How strong the glue is: glued parts come apart when they are pulled, bent or twisted harder than it holds (a crash, a strong servo, the hand)' }) as HTMLSelectElement;
    for (const [id, g] of Object.entries(GLUES)) glue.append(el('option', { value: id, textContent: `Glue: ${g.name}`, title: g.note }));
    glue.onchange = () => {
      this.project.glue = glue.value === DEFAULT_GLUE ? undefined : glue.value;
      this.dirty = true;
      this.glueCheck?.setGlue(glue.value);
      const g = GLUES[glue.value];
      this.log(`Glue: ${g.name}${isFinite(g.mpa) ? ` (${g.mpa} MPa: ${g.note})` : ` (${g.note})`}`);
    };
    glue.style.cssText = gravity.style.cssText;
    const showGlue = () => { glue.value = this.project.glue ?? DEFAULT_GLUE; };
    const prevShow = this.showGravity;
    this.showGravity = () => { prevShow(); showGlue(); };
    const speed = el('select', { title: 'Simulation speed' }) as HTMLSelectElement;
    for (const s of [0.1, 0.25, 0.5, 1, 2]) speed.append(el('option', { value: String(s), textContent: `${s}x`, selected: s === 1 }));
    speed.onchange = () => (this.speed = Number(speed.value));
    speed.style.cssText = 'background:var(--panel-2);color:var(--text);border:1px solid var(--line);border-radius:5px;padding:4px';
    const examples = el('select', { title: 'Open an example project' }) as HTMLSelectElement;
    examples.style.cssText = speed.style.cssText;
    examples.append(el('option', { value: '', textContent: 'Examples...' }));
    // library parts' sounds (buzzers...): on or off, remembered
    const roomBtn = el('button', { title: 'How bright the room is: light sensors see it (lit LEDs and screens still glow in the dark)' }) as HTMLButtonElement;
    const ROOMS: [number, string][] = [[1, 'Room: lit'], [0.35, 'Room: dim'], [0, 'Room: dark']];
    this.showRoom = () => {
      const r = this.project.room ?? 1;
      this.stage.setRoomLight(r);
      roomBtn.textContent = (ROOMS.find(([v]) => Math.abs(v - r) < 0.01) ?? [r, `Room: ${Math.round(r * 100)}%`])[1];
    };
    roomBtn.onclick = () => {
      const i = ROOMS.findIndex(([v]) => Math.abs(v - (this.project.room ?? 1)) < 0.01);
      const next = ROOMS[(i + 1) % ROOMS.length][0];
      this.project.room = next === 1 ? undefined : next;
      this.dirty = true;
      this.showRoom();
      this.log(`room light: ${ROOMS[(i + 1) % ROOMS.length][1].slice(6)}`);
    };
    queueMicrotask(() => this.showRoom());
    const soundBtn = el('button', { title: 'Sounds from parts (buzzers, speakers): on / off' }) as HTMLButtonElement;
    const showSound = () => {
      soundBtn.textContent = benchAudio.muted ? 'Sound: off' : 'Sound: on';
      soundBtn.classList.toggle('active', !benchAudio.muted);
    };
    soundBtn.onclick = () => { benchAudio.unlock(); benchAudio.setMuted(!benchAudio.muted); };
    benchAudio.onChange = showSound;
    showSound();
    EXAMPLES.forEach((x, i) => examples.append(el('option', { value: String(i), textContent: x.name, title: x.description })));
    examples.onchange = async () => {
      const x = EXAMPLES[Number(examples.value)];
      examples.value = '';
      if (!x) return;
      const raw = JSON.parse(x.text);
      await this.ensureLibraries(raw);
      const { project, problems } = validate(raw);
      if (project) {
        this.load(project, null);
        this.toast(x.description);
      }
      for (const p of problems) this.log(p, 'warn');
    };
    // water: pour from the hand, how fast, the drops' size, take it all away
    const waterWrap = el('div', { className: 'tb-menu' });
    const waterBtn = el('button', { title: 'Water: pour it from the hand while running (P), and how it is worked out' }) as HTMLButtonElement;
    const pourBox = el('input', { type: 'checkbox' }) as HTMLInputElement;
    const rateSel = el('select', { className: 'tb-select' }) as HTMLSelectElement;
    for (const r of [10, 30, 60, 150, 400]) rateSel.append(el('option', { value: String(r), textContent: `${r} mL a second` }));
    const sizeSelW = el('select', { className: 'tb-select' }) as HTMLSelectElement;
    for (const [v, label] of [[0.4, '4 mm (fine, slow)'], [0.6, '6 mm'], [0.8, '8 mm'], [1, '1 cm (coarse, fast)']] as [number, string][])
      sizeSelW.append(el('option', { value: String(v), textContent: label }));
    const capSel = el('select', { className: 'tb-select' }) as HTMLSelectElement;
    for (const v of [1000, 2000, 4000, 8000, 16000]) capSel.append(el('option', { value: String(v), textContent: `${v} drops` }));
    const matSel = el('select', { className: 'tb-select' }) as HTMLSelectElement;
    const fillMats = () => {
      matSel.replaceChildren(...materialChoices.map((m) => el('option', { value: m.value, textContent: m.label.split(':')[0], title: m.label })));
      matSel.value = this.water.material;
    };
    fillMats();
    const tempIn = el('input', { type: 'number', min: '-200', max: '2500', step: '10', className: 'tb-select', style: 'width:6em' }) as HTMLInputElement;
    const formSel = el('select', { className: 'tb-select' }) as HTMLSelectElement;
    for (const [v, label] of [['auto', 'as it is at that temperature'], ['powder', 'as a powder (a solid, ground)']]) formSel.append(el('option', { value: v, textContent: label }));
    const heatSel = el('select', { className: 'tb-select' }) as HTMLSelectElement;
    for (const v of [1, 10, 30, 100]) heatSel.append(el('option', { value: String(v), textContent: v === 1 ? 'real time' : `${v}x faster` }));
    const heatViewBox = el('input', { type: 'checkbox' }) as HTMLInputElement;
    const heatNote = el('div', { className: 'tb-note', style: 'white-space:pre-line' });
    const waterNote = el('div', { className: 'tb-note', style: 'white-space:pre-line' });
    const clearBtn = el('button', { textContent: 'Take all the water away', onclick: () => { this.sim?.fluid.clear(); this.showWater?.(); } }) as HTMLButtonElement;
    const waterPop = el('div', { className: 'tb-pop', hidden: true },
      el('label', { className: 'tb-row' }, pourBox, el('span', { textContent: 'Pour from the hand (P)' })),
      el('label', { className: 'tb-row' }, el('span', { textContent: 'It pours' }), rateSel),
      el('label', { className: 'tb-row' }, el('span', { textContent: 'What' }), matSel),
      el('label', { className: 'tb-row' }, el('span', { textContent: 'At (C)' }), tempIn),
      el('label', { className: 'tb-row' }, el('span', { textContent: 'Comes out' }), formSel),
      el('label', { className: 'tb-row' }, el('span', { textContent: 'Heat flows' }), heatSel),
      el('label', { className: 'tb-row' }, heatViewBox, el('span', { textContent: 'Heat view: colour by temperature' })),
      el('label', { className: 'tb-row' }, el('span', { textContent: 'Drop size' }), sizeSelW),
      el('label', { className: 'tb-row' }, el('span', { textContent: 'At most' }), capSel),
      el('div', { className: 'tb-row' }, clearBtn),
      waterNote,
      heatNote,
      el('div', { className: 'tb-note', textContent: 'Anything poured is drops: water, oil, honey, molten metal, sand. Hot things melt, boil and mix: copper and zinc melted together are brass; sand with soda ash and lime melts into glass. Poured into a mould, it freezes into a solid piece you can pick up. A furnace takes minutes to melt metal: set Heat flows faster to wait less. Water is drops that keep their spacing, flow and fall; parts push it and it pushes back (its weight in a cup, a jet\'s shove). Put water in before the run with the Water part (Structure). Smaller drops look finer but cost more: drop size and the most drops count from the next Run.' }));
    this.showWater = () => {
      const f = this.sim?.fluid;
      waterBtn.textContent = this.water.pour ? 'Water: pouring hand' : f && f.n ? `Water: ${Math.round(f.volume)} mL` : 'Water';
      waterBtn.classList.toggle('active', this.water.pour);
      pourBox.checked = this.water.pour;
      rateSel.value = String(this.water.rate);
      sizeSelW.value = String(this.water.size);
      capSel.value = String(this.water.cap);
      if (matSel.options.length !== materialChoices.length) fillMats();
      if (document.activeElement !== matSel) matSel.value = this.water.material;
      if (document.activeElement !== tempIn) tempIn.value = String(this.water.temp);
      formSel.value = this.water.form;
      heatSel.value = String(this.project.heatTime ?? 1);
      heatViewBox.checked = this.water.heatView;
      let live = 'Not running.';
      if (f) {
        live = `Now: ${f.n} drops, ${Math.round(f.volume)} mL of liquid (drops ${f.size} cm, at most ${f.cap})`;
        for (const r of f.summary().slice(0, 6)) live += `\n${r.label}, ${r.as}: ${r.grams < 10 ? r.grams.toFixed(1) : Math.round(r.grams)} g, ${Math.round(r.tMin)}${Math.round(r.tMax) !== Math.round(r.tMin) ? `..${Math.round(r.tMax)}` : ''} C`;
        for (const c of f.clumps.describe().slice(0, 4)) live += `\nsolid ${c}`;
      }
      if (waterNote.textContent !== live) waterNote.textContent = live;
      const hot = this.sim ? this.sim.heat.readings().filter((r) => Math.abs(r.T - 20) >= 1).sort((a, b) => b.T - a.T).slice(0, 5) : [];
      const ht = [...hot.map((r) => `${r.name}: ${Math.round(r.T)} C${r.power !== null ? ` (heater ${Math.round(r.power)} W)` : ''}`),
        ...(this.sim ? this.sim.chamberReadings().map((c) => `${c.name}: ${c.kPa.toFixed(1)} kPa, ${c.sealed ? 'shut' : 'open'}`) : [])].join('\n');
      if (heatNote.textContent !== ht) heatNote.textContent = ht;
      clearBtn.disabled = !f || !f.n;
    };
    pourBox.onchange = () => this.setPour(pourBox.checked);
    rateSel.onchange = () => { this.water.rate = Number(rateSel.value); this.saveWater(); };
    matSel.onchange = () => { this.water.material = matSel.value; this.saveWater(); };
    tempIn.onchange = () => { const t = Number(tempIn.value); if (isFinite(t)) this.water.temp = Math.max(-200, Math.min(2500, t)); this.saveWater(); };
    formSel.onchange = () => { this.water.form = formSel.value === 'powder' ? 'powder' : 'auto'; this.saveWater(); };
    heatSel.onchange = () => { this.snapshot(); const x = Number(heatSel.value); this.project.heatTime = x > 1 ? x : undefined; this.changed(false); this.saveWater(); this.log(`heat: flows ${x === 1 ? 'in real time' : `${x}x faster than real`} on this bench (saved with it; the physics doesn't change: only how fast things warm and cool)`); };
    heatViewBox.onchange = () => { this.water.heatView = heatViewBox.checked; this.saveWater(); };
    sizeSelW.onchange = () => { this.water.size = Number(sizeSelW.value); this.saveWater(); if (this.sim) this.log('water: the new drop size counts from the next Run'); };
    capSel.onchange = () => { this.water.cap = Number(capSel.value); this.saveWater(); if (this.sim) this.log('water: the most drops counts from the next Run'); };
    waterBtn.onclick = (e) => {
      e.stopPropagation();
      waterPop.hidden = !waterPop.hidden;
      this.showWater?.();
      const r = waterBtn.getBoundingClientRect();
      waterPop.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - waterPop.offsetWidth - 8))}px`;
      waterPop.style.top = `${r.bottom + 6}px`;
    };
    waterPop.onclick = (e) => e.stopPropagation();
    document.addEventListener('click', () => (waterPop.hidden = true));
    waterWrap.append(waterBtn, waterPop);
    queueMicrotask(() => this.showWater?.());
    // the grid: a button that opens a small panel (snap on/off and its step, parts' own grids)
    const gridWrap = el('div', { className: 'tb-menu' });
    const gridBtn = el('button', { title: 'Snap to a grid while placing and moving parts (G turns it on or off)' }) as HTMLButtonElement;
    const snapBox = el('input', { type: 'checkbox' }) as HTMLInputElement;
    const fitBox = el('input', { type: 'checkbox' }) as HTMLInputElement;
    const sizeSel = el('select', { className: 'tb-select' }) as HTMLSelectElement;
    for (const [v, label] of [[0.1, '1 mm'], [0.25, '2.5 mm'], [0.254, '0.1 inch (headers)'], [0.5, '5 mm'], [1, '1 cm'], [2, '2 cm'], [5, '5 cm']] as [number, string][])
      sizeSel.append(el('option', { value: String(v), textContent: label }));
    const pivotSel = el('select', { className: 'tb-select', title: 'Where the move and turn arrows sit on the selected part' },
      el('option', { value: 'centre', textContent: 'its centre' }),
      el('option', { value: 'mass', textContent: 'its centre of mass' }),
      el('option', { value: 'base', textContent: 'its base (where it is glued)' })) as HTMLSelectElement;
    pivotSel.onchange = () => this.setPivotMode(pivotSel.value as App['pivotMode']);
    const pop = el('div', { className: 'tb-pop', hidden: true },
      el('label', { className: 'tb-row' }, snapBox, el('span', { textContent: 'Snap to grid' }), sizeSel),
      el('label', { className: 'tb-row' }, fitBox, el('span', { textContent: 'Parts get their own grid' })),
      el('label', { className: 'tb-row' }, el('span', { textContent: 'Move and turn about' }), pivotSel),
      el('div', { className: 'tb-note', textContent: "A part's own grid fits it: its sides are divided evenly, so odd sizes still have their edges and middle on the grid. Blue dots show it while you place or move something on the part. G turns snapping on and off." }));
    this.showGridState = () => {
      gridBtn.textContent = this.grid.snap ? `Grid: ${sizeSel.querySelector<HTMLOptionElement>(`option[value="${this.grid.size}"]`)?.textContent ?? `${this.grid.size} cm`}` : 'Grid: off';
      gridBtn.classList.toggle('active', this.grid.snap);
      snapBox.checked = this.grid.snap;
      fitBox.checked = this.grid.fit;
      fitBox.disabled = !this.grid.snap;
      sizeSel.value = String(this.grid.size);
      pivotSel.value = this.pivotMode;
      sizeSel.disabled = !this.grid.snap;
    };
    snapBox.onchange = () => this.setGrid({ snap: snapBox.checked });
    fitBox.onchange = () => this.setGrid({ fit: fitBox.checked });
    sizeSel.onchange = () => this.setGrid({ size: Number(sizeSel.value) });
    gridBtn.onclick = (e) => {
      e.stopPropagation();
      pop.hidden = !pop.hidden;
      // (it floats over everything, under its button: the toolbar scrolls when the window is narrow)
      const r = gridBtn.getBoundingClientRect();
      pop.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8))}px`;
      pop.style.top = `${r.bottom + 6}px`;
    };
    pop.onclick = (e) => e.stopPropagation();
    document.addEventListener('click', () => (pop.hidden = true));
    gridWrap.append(gridBtn, pop);
    queueMicrotask(() => this.showGridState?.());
    // how big the buttons and text are: follows Windows' scaling and the screen, or chosen
    const uiSel = el('select', { className: 'tb-select', title: 'How big the buttons and text are. Auto follows your display settings and screen size.' }) as HTMLSelectElement;
    const showUi = () => {
      uiSel.replaceChildren(el('option', { value: 'auto', textContent: `UI: auto (${Math.round(autoUiScale() * 100)} %)` }),
        ...[0.75, 0.85, 1, 1.15, 1.25, 1.5, 1.75, 2].map((f) => el('option', { value: String(f), textContent: `UI: ${Math.round(f * 100)} %` })));
      uiSel.value = uiScaleSetting();
    };
    uiSel.onchange = async () => { await setUiScale(uiSel.value); showUi(); };
    showUi();
    applyUiScale().then(showUi);
    watchUiScale(showUi);
    this.dom.toolbar.append(
      el('div', { className: 'brand', innerHTML: 'Bench <span>Workshop</span>' }),
      b('new', 'New', 'New, empty bench', () => this.newBench()),
      b('open', 'Open', 'Open a project (Ctrl+O)', () => this.open()),
      b('save', 'Save', 'Save the project (Ctrl+S)', () => this.save()),
      examples,
      b('libraries', 'Libraries', 'Add-on parts (displays, sensors, boards...): browse, install, make your own', () => this.libraries.open()),
      el('div', { className: 'sep' }),
      b('undo', 'Undo', 'Ctrl+Z', () => this.undoStep(true)),
      b('redo', 'Redo', 'Ctrl+Y', () => this.undoStep(false)),
      el('div', { className: 'sep' }),
      b('wire', 'Wire', 'Wire tool (C): click a pin, then another pin', () => this.toggleWiring()),
      b('program', 'Program', 'Edit the selected board\'s program, and see its serial monitor', () => this.openProgram()),
      b('ruler', 'Ruler', 'Measure the distance between two points (M)', () => this.ins.setMode('ruler')),
      b('balance', 'Balance', 'Weight and balance: each build\'s weight, its centre of mass, what it stands on and how far it can lean before it tips over (live while running)', () => { const on = this.balance.toggle(); this.toolbarButtons.balance?.classList.toggle('active', on); }),
      b('meter', 'Meter', 'A multimeter: click a pin for its volts, a second pin for the volts between them; live while running (V)', () => this.ins.setMode('meter')),
      b('api', 'API', 'Control API: let your own programs (Python, scripts) drive the bench at http://127.0.0.1:7420/ (this PC only)', () => void this.toggleApi()),
      b('sheets', 'Parts list', 'What to buy (with rough prices) and a wiring sheet, to build it for real', () => openSheets({ project: () => this.project, views: () => this.views, typeOf: (id) => PART_BY_ID.get(id), stage: this.stage, log: (m, l) => this.log(m, l) })),
      b('check', 'Check', 'Check the wiring for mistakes (shorts, reversed or too-high supplies, missing power...) without running', () => this.checker.open()),
      el('div', { className: 'sep' }),
      b('run', 'Run', 'Start the physics (Space)', () => this.run(), 'primary'),
      b('pause', 'Pause', 'Pause / carry on (Space)', () => this.pause()),
      b('stop', 'Stop', 'Back to building; everything returns to where you built it (Esc)', () => this.stop(), 'danger'),
      speed,
      gravity,
      glue,
      waterWrap,
      soundBtn,
      roomBtn,
      b('pingraph', 'Pin graph', 'Graph pins\' voltages over time while running (a logic analyzer)', () => this.pinGraph.toggle()),
      b('loads', 'Loads', 'While running: how hard each glue joint, servo, motor, driver, battery and propeller works, of what it can take (find what is too weak before buying it)', () => this.loads.toggle()),
      el('div', { className: 'sep' }),
      gridWrap,
      el('div', { className: 'spacer' }),
      uiSel,
      b('learn', 'Learn', 'Lessons: wiring and programming, step by step, with what changes on a real bench', () => this.tutorial.open(), 'primary'),
      b('help', 'Help', 'How to use the bench', () => this.showHelp()),
    );
  }
  /** the parts list's search box (kept across rebuilds, so installing a library keeps what you typed) */
  private catSearch: HTMLInputElement | null = null;
  /** Show only the parts whose name, description, category or kind has every word typed. */
  private filterCatalog() {
    const words = (this.catSearch?.value ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const g of this.dom.catalog.querySelectorAll<HTMLElement>('.cat-group')) {
      let any = false;
      for (const item of g.querySelectorAll<HTMLElement>('.cat-item')) {
        const hay = item.dataset.search ?? '';
        const ok = words.every((w) => hay.includes(w));
        item.hidden = !ok;
        if (ok) { any = true; if (item.dataset.type) shown++; }
      }
      g.hidden = !any;
    }
    const none = this.dom.catalog.querySelector<HTMLElement>('.cat-none');
    if (none) {
      none.hidden = !words.length || shown > 0;
      none.textContent = `No parts match "${this.catSearch!.value.trim()}". Libraries has more parts to add.`;
    }
  }
  private buildCatalog() {
    if (!this.catSearch) {
      const s = el('input', { type: 'search', className: 'cat-search', placeholder: 'Search parts  (Ctrl+F)', title: 'Type part of a name or what it does: servo, oled, distance, i2c... Esc clears' }) as HTMLInputElement;
      s.oninput = () => this.filterCatalog();
      s.onkeydown = (e) => {
        if (e.key === 'Escape') { s.value = ''; this.filterCatalog(); s.blur(); }
        if (e.key === 'Enter') { // Enter picks the first part showing, ready to place
          const first = [...this.dom.catalog.querySelectorAll<HTMLElement>('.cat-item[data-type]')].find((i) => !i.hidden);
          if (first) { first.click(); s.blur(); }
        }
      };
      this.catSearch = s;
    }
    this.dom.catalog.replaceChildren(this.catSearch, el('div', { className: 'cat-none', hidden: true }));
    const extra = [...new Set(PARTS.map((p) => p.category))].filter((c) => !CATEGORIES.includes(c)).sort();
    for (const cat of [...CATEGORIES.slice(0, -1), ...extra, CATEGORIES[CATEGORIES.length - 1]]) {
      const items = PARTS.filter((p) => p.category === cat);
      const mine = cat === 'My boards'; // always shown: it's where you add your own
      if (!items.length && !mine) continue;
      const g = el('div', { className: 'cat-group' }, el('h3', { textContent: cat }));
      if (mine) {
        const action = (label: string, title: string, run: () => void) => {
          const a = el('div', { className: 'cat-item cat-action', title, onclick: run }, el('span', { className: 'cat-swatch cat-plus', textContent: '+' }), el('span', { className: 'cat-name', textContent: label }));
          a.dataset.search = `${label} ${title} ${cat}`.toLowerCase();
          return a;
        };
        g.append(
          action('Import 3D model (.stl)...', 'Bring in your own design (.stl from CAD or a slicer): see how it looks and works on the bench', () => importModel(this.partHost)),
          action('Import KiCad board...', 'Make a part from your KiCad board (.kicad_pcb), with its 3D look if you export a .glb', () => importKicad(this.partHost)),
          action('Make a part...', 'Make a board here: size, colour, header rows, optionally a microcontroller that runs sketches', () => makePart(this.partHost)),
        );
      }
      for (const p of items) {
        const item = el('div', { className: 'cat-item', title: p.description, onclick: () => (this.placing?.type === p ? this.cancelPlacing() : this.startPlacing(p)) },
          el('span', { className: 'cat-swatch', style: `background:${p.swatch}` }),
          el('span', { className: 'cat-name', textContent: p.name }));
        item.dataset.type = p.id;
        item.dataset.search = `${p.name} ${p.description ?? ''} ${p.category} ${p.id.replace(/[/_-]/g, ' ')}`.toLowerCase();
        g.append(item);
      }
      this.dom.catalog.append(g);
    }
    this.filterCatalog();
  }

  refreshAll() {
    const m = this.mode;
    const pill = this.statusEls.mode;
    pill.textContent = m === 'build' ? 'BUILD' : m === 'run' ? 'RUNNING' : 'PAUSED';
    pill.className = `mode-pill mode-${m === 'paused' ? 'pause' : m}`;
    this.toolbarButtons.run.disabled = m === 'run';
    this.toolbarButtons.pause.disabled = m === 'build';
    this.toolbarButtons.stop.disabled = m === 'build';
    this.toolbarButtons.undo.disabled = m !== 'build' || !this.undo.length;
    this.toolbarButtons.redo.disabled = m !== 'build' || !this.redo.length;
    this.toolbarButtons.pause.textContent = m === 'paused' ? 'Carry on' : 'Pause';
    benchAudio.setPaused(m !== 'run');
    this.toolbarButtons.wire.classList.toggle('active', this.wiring);
    this.toolbarButtons.ruler?.classList.toggle('active', this._ins?.mode === 'ruler');
    this.toolbarButtons.api?.classList.toggle('active', this.api.on);
    this.toolbarButtons.meter?.classList.toggle('active', this._ins?.mode === 'meter');
    this.toolbarButtons.program.disabled = !this.programmableSelected();
    for (const item of this.dom.catalog.querySelectorAll<HTMLElement>('.cat-item')) item.classList.toggle('placing', !!item.dataset.type && this.placing?.type.id === item.dataset.type);
    this.statusEls.parts.textContent = `${this.project.parts.length} parts`;
    document.title = `Bench Workshop - ${this.project.name}${this.dirty ? ' *' : ''}`;
    if (this.placing) this.hint(`Click on the bench or a part to put ${this.placing.type.name} there  ·  R turn  ·  Shift-click keeps placing  ·  Esc stop`);
    else if (this.gluing) this.hint(`Click the part to glue ${this.nameOf(this.gluing)} to  ·  click empty space to cancel`);
    else if (this.belting) this.hint(`Click the pulley the belt from ${this.nameOf(this.belting)} goes to  ·  click empty space to cancel`);
    else if (this.banding) this.hint(this.banding.from ? `Click where the rubber band from ${this.nameOf(this.banding.from.uid)} stretches to  ·  click empty space to cancel` : 'Click where the rubber band starts (on any part)  ·  click empty space to cancel');
    else if (this.wiring) this.hint(this.wireStart ? `From ${this.pinLabel(this.wireStart)}: click the pin to wire it to  ·  Esc cancel` : 'Wire tool: click a pin, then another pin  ·  C or Esc to leave');
    else if (m !== 'build') this.hint('Drag a part to push it  ·  click a button to press it  ·  the panel on the right shows what each part is doing  ·  Esc back to building');
    else if (!this.project.parts.length) this.hint('Pick a part on the left, then click on the bench to place it  ·  or open one of the Examples');
    else this.hint('');
    this.refreshInspector();
  }

  private refreshReadouts() {
    for (const f of this.readouts) f();
    this.showWater?.();
    // (the physics can't keep up with the speed asked for: say how fast it really runs)
    const behind = this.sim && this.mode === 'run' && this.realRate < this.speed * 0.9;
    if (this.sim) this.statusEls.time.textContent = `t = ${this.sim.time.toFixed(2)} s  ·  ${Math.round(this.fps)} fps${behind ? `  ·  slow motion: ${this.realRate.toFixed(2)}x (this PC can't run it any faster)` : ''}`;
    else this.statusEls.time.textContent = `${Math.round(this.fps)} fps`;
  }

  private programmableSelected() {
    const inst = this.instOf(this.selected);
    return !!inst && !!PART_BY_ID.get(inst.type)?.programmable;
  }
  openProgram(uid = this.selected) {
    if (!uid || !PART_BY_ID.get(this.instOf(uid)?.type ?? '')?.programmable) return this.log('select a board that can be programmed first', 'warn');
    this.dock.open(uid);
  }

  /** The wires that would go into a ribbon with this one: plugged wires whose ends sit next to
   *  (within 0.6 cm of) the ends of a wire already in, one end by each end, found outward from it. */
  private ribbonMates(w: Wire): Wire[] {
    const ends = (x: Wire) => [pinWorld(this.views, x.a), pinWorld(this.views, x.b)];
    const free = this.project.wires.filter((x) => plugged(x) && !x.ribbon && ends(x).every(Boolean));
    if (!free.includes(w)) return [w];
    const out = [w];
    for (let i = 0; i < out.length; i++) {
      const [a, b] = ends(out[i]) as THREE.Vector3[];
      for (const x of free) {
        if (out.includes(x)) continue;
        const [c, d] = ends(x) as THREE.Vector3[];
        const near = (p: THREE.Vector3, q: THREE.Vector3) => p.distanceTo(q) < 0.6;
        if ((near(a, c) && near(b, d)) || (near(a, d) && near(b, c))) out.push(x);
      }
    }
    return out.slice(0, 40);
  }

  private wireInspector(box: HTMLElement, id: string) {
    const w = this.wiresNow().find((x) => x.id === id);
    if (!w) return;
    const end = (e: 'a' | 'b') => (w.loose?.[e] ? `(loose, was on ${this.pinLabel(w[e])})` : this.pinLabel(w[e]));
    box.append(el('div', { className: 'insp-title', textContent: 'Wire' }),
      el('div', { className: 'insp-sub', textContent: `${end('a')}  →  ${end('b')}` }),
      el('div', { className: 'insp-sub', textContent: plugged(w) ? 'Drag a plug to pull it off its pin and push it onto another.' : 'Not connected: drag the loose plug onto a pin to push it on.' }));
    if (this.mode === 'build') {
      const n = w.bends?.length ?? 0;
      box.append(el('div', { className: 'insp-sub', textContent: n ? `${n} bend point${n > 1 ? 's' : ''}: drag to route it, double-click one to take it out` : 'Double-click the wire to add a bend point (to route it round things).' }));
      const row = el('div', { className: 'row' });
      if (n) row.append(el('button', { textContent: 'Straighten', title: 'take out every bend point', onclick: () => { this.snapshot(); delete w.bends; this.changed(false); this.log('wire straightened: no bend points'); } }));
      if (w.loose) row.append(el('button', { textContent: 'Plug back in', title: 'push the loose plug back onto the pin it was on', onclick: () => {
        this.snapshot();
        for (const e of ['a', 'b'] as const) if (w.loose?.[e]) this.plugIn(w, e, w[e]);
        this.changed(false);
      } }));
      if (row.childElementCount) box.append(row);
    }
    const color = el('input', { type: 'color', value: w.color, onchange: (e: Event) => { this.snapshot(); w.color = (e.target as HTMLInputElement).value; this.changed(false); } });
    box.append(el('div', { className: 'field' }, el('label', { textContent: 'Colour' }), color));
    const pa = pinWorld(this.views, w.a), pb = pinWorld(this.views, w.b);
    const minLen = pa && pb ? Math.ceil(pa.distanceTo(pb) * 2) / 2 : 0.5;
    const building = this.mode === 'build';
    // (what a change of kind or length goes to: the whole ribbon, which is all one length)
    const group = () => (w.ribbon ? this.project.wires.filter((x) => x.ribbon === w.ribbon) : [w]);
    const kind = el('select', { disabled: !building, onchange: (e: Event) => {
      const v = Number((e.target as HTMLSelectElement).value);
      this.snapshot();
      for (const x of group()) {
        if (v) { x.jumper = v; x.length = v; } else delete x.jumper;
      }
      const short = group().map((x) => jumperShort(this.views, x)).reduce((a, b) => Math.max(a, b), 0);
      this.log(v ? `${group().length > 1 ? `the ribbon's ${group().length} wires are` : 'the wire is'} a ready-made ${v} cm jumper now${short ? `: ${short.toFixed(1)} cm too short to reach (it shows red)` : ''}` : 'the wire is cut to length now: it follows its parts when they move', short ? 'warn' : undefined);
      this.changed(false);
    } },
      el('option', { value: '0', textContent: 'Cut to length', selected: !w.jumper }),
      ...JUMPER_LENGTHS.map((l) => el('option', { value: String(l), textContent: `Ready-made ${l} cm jumper`, selected: w.jumper === l })));
    box.append(el('div', { className: 'field' }, el('label', { textContent: 'Wire' }), kind));
    const len = el('input', {
      type: 'number', min: String(minLen), step: '0.5', value: String(w.length ?? minLen), disabled: !building || !!w.jumper,
      onchange: (e: Event) => {
        const n = Number((e.target as HTMLInputElement).value);
        if (!(n > 0)) return;
        this.snapshot();
        for (const x of group()) x.length = Math.max(minLen, n);
        if (n < minLen) this.log(`a wire can't be shorter than the distance between its pins (${minLen} cm): move them closer first`, 'warn');
        this.changed(false);
      },
    });
    box.append(el('div', { className: 'field' }, el('label', { textContent: 'Length (cm)' }), len));
    const short = jumperShort(this.views, w);
    if (short) box.append(el('div', { className: 'note warn', textContent: `Too short: this ${w.jumper} cm jumper needs ${short.toFixed(1)} cm more to reach. Pick a longer one, or move the parts closer.` }));
    // ribbon cables: wires side by side, joined along their length
    const mates = w.ribbon ? group() : this.ribbonMates(w);
    if (w.ribbon) {
      box.append(el('div', { className: 'insp-sub', textContent: `In a ribbon of ${mates.length} wires: they lie side by side, and peel apart near the plugs.` }));
      if (building) box.append(el('div', { className: 'row' }, el('button', { textContent: 'Split the ribbon', title: 'separate wires again', onclick: () => {
        this.snapshot();
        for (const x of mates) delete x.ribbon;
        this.changed(false);
        this.log(`ribbon split: ${mates.length} separate wires`);
        console.info(`[wire] ribbon ${w.ribbon} split into ${mates.length} wires`);
      } })));
    } else if (building && mates.length > 1)
      box.append(el('div', { className: 'row' }, el('button', { textContent: `Make a ribbon (${mates.length} wires)`, title: 'join this wire with the wires beside it (from pins next to its pins, to pins next to its other pins) into one ribbon cable', onclick: () => {
        this.snapshot();
        const id = newUid();
        const L = Math.max(...mates.map((x) => x.length ?? 10));
        const J = mates.find((x) => x.jumper)?.jumper;
        for (const x of mates) {
          x.ribbon = id;
          x.length = J ?? L;
          if (J) x.jumper = J;
        }
        this.changed(false);
        this.log(`made a ribbon of ${mates.length} wires, ${J ?? L} cm`);
        console.info(`[wire] ribbon ${id}: ${mates.length} wires joined, all ${J ?? L} cm`);
      } })));
    box.append(el('div', { className: 'row' }, el('button', { textContent: 'Delete wire', className: 'danger', disabled: this.mode !== 'build', onclick: () => this.deleteWire(id) })));
  }

  /** Several parts selected: what can be done to them all (the main one's own settings follow). */
  private groupBox(box: HTMLElement, main: PartInst, all: string[]) {
    const insts = all.map((u) => this.instOf(u)).filter((p): p is PartInst => !!p);
    const pinned = insts.filter((p) => p.pinned).length;
    const g = el('div', { className: 'box' },
      el('div', { className: 'insp-title', textContent: `${insts.length} parts selected` }),
      el('div', { className: 'note', textContent: `${insts.map((p) => p.name).join(', ')}. The arrows move and turn them all, R turns them a quarter, Ctrl+D copies them, Del removes them. Ctrl+click adds or takes one out; Ctrl+drag a box to add more. Below: ${main.name}'s own settings.` }));
    const setPinned = (on: boolean) => {
      this.snapshot();
      for (const p of insts) if (!p.parent) p.pinned = on || undefined;
      this.changed(false);
      this.log(`${on ? 'pinned' : 'unpinned'} ${insts.filter((p) => !p.parent).length} parts`);
      this.refreshAll();
    };
    // glue them all onto the main one, where they are now (not the ones it is itself glued onto)
    const glueAll = () => {
      this.snapshot();
      const mainView = this.views.get(main.uid);
      const body = mainView?.bodies.has('body') ? 'body' : [...(mainView?.bodies.keys() ?? [])][0];
      const above = new Set<string>();
      for (let p: PartInst['parent'] | undefined = main.parent; p; p = this.instOf(p.uid)?.parent) above.add(p.uid);
      let n = 0;
      for (const uid of this.movers()) {
        if (uid === main.uid || above.has(uid) || !body) continue;
        const p = this.instOf(uid)!;
        this.setWorld(p, this.worldOf(p), { uid: main.uid, body });
        p.pinned = undefined;
        n++;
      }
      this.changed();
      this.log(`glued ${n} part${n === 1 ? '' : 's'} onto ${main.name}, where they were: moving it moves them`);
    };
    g.append(
      el('div', { className: 'row' },
        el('button', { textContent: 'Copy them (Ctrl+D)', onclick: () => this.duplicateSelected() }),
        el('button', { textContent: 'Remove them', className: 'danger', onclick: () => this.deleteSelected() })),
      el('div', { className: 'row' },
        el('button', { textContent: pinned === insts.length ? 'Unpin them' : 'Pin them', title: 'Fix them all to the bench (or let them go)', onclick: () => setPinned(pinned !== insts.length) }),
        el('button', { textContent: `Glue them onto ${main.name}`, title: 'Glue every other selected part onto this one, where it is now: then they move as one', onclick: glueAll })),
      el('div', { className: 'row' }, el('button', { textContent: `Just ${main.name}`, title: 'Select only this one', onclick: () => this.select(main.uid) })),
    );
    box.append(g);
  }

  refreshInspector() {
    const box = this.dom.inspector;
    box.replaceChildren();
    this.readouts = [];
    if (this.mode !== 'build' && this.sim) return this.runInspector(box);
    if (this.selectedWire) return this.wireInspector(box, this.selectedWire);
    const inst = this.instOf(this.selected);
    if (!inst) {
      box.append(
        el('div', { className: 'insp-title', textContent: this.project.name }),
        el('div', { className: 'insp-sub', textContent: 'Nothing selected. Click a part to edit it.' }),
      );
      const nameField = el('input', { type: 'text', value: this.project.name, onchange: (e: Event) => { this.snapshot(); this.project.name = (e.target as HTMLInputElement).value || 'Untitled'; this.changed(false); } });
      box.append(el('div', { className: 'field' }, el('label', { textContent: 'Project name' }), nameField));
      // the bench's Wi-Fi (what WiFi.begin(name, password) must match)
      const wifi = this.project.wifi ?? DEFAULT_WIFI;
      const setWifi = (k: 'ssid' | 'pass') => (e: Event) => {
        this.snapshot();
        this.project.wifi = { ...wifi, [k]: (e.target as HTMLInputElement).value };
        this.changed(false);
      };
      box.append(
        el('div', { className: 'field' }, el('label', { textContent: 'Bench Wi-Fi name' }), el('input', { type: 'text', value: wifi.ssid, maxLength: 32, onchange: setWifi('ssid') })),
        el('div', { className: 'field' }, el('label', { textContent: 'Bench Wi-Fi password' }), el('input', { type: 'text', value: wifi.pass, maxLength: 63, onchange: setWifi('pass') })),
        el('div', { className: 'note', textContent: 'Boards with Wi-Fi (ESP32) join this network: WiFi.begin("name", "password") must match. Their web pages open from the run panel.' }),
      );
      // batteries: as fast as real life, or sped up to watch them run down
      const bt = this.project.batteryTime ?? 1;
      const btSel = el('select', { onchange: (e: Event) => { this.snapshot(); const x = Number((e.target as HTMLSelectElement).value); this.project.batteryTime = x > 1 ? x : undefined; this.changed(false); } }) as HTMLSelectElement;
      for (const [x, label] of [[1, 'Real time'], [60, '60x: an hour a minute'], [600, '600x: 10 hours a minute'], [3600, '3600x: an hour a second']] as [number, string][])
        btSel.append(el('option', { value: String(x), textContent: label, selected: x === bt }));
      box.append(el('div', { className: 'field' }, el('label', { textContent: 'Battery time' }), btSel),
        el('div', { className: 'note', textContent: 'Batteries drain as the parts use them and keep what they have left for the next run (set a battery\'s charge back to 100 for fresh ones). They also lose a little sitting on the shelf, by their kind: NiMH most. Speed the battery time up to watch one run down.' }));
      box.append(el('div', { className: 'note', innerHTML:
        'Parts glue to whatever you place them on. Moving a part moves everything glued to it.<br><br>' +
        '<span class="kbd">W</span> move &nbsp;<span class="kbd">E</span> rotate &nbsp;<span class="kbd">R</span> turn 90° &nbsp;<span class="kbd">F</span> zoom to it<br>' +
        '<span class="kbd">Del</span> remove &nbsp;<span class="kbd">Ctrl+D</span> duplicate &nbsp;<span class="kbd">Space</span> run<br>' +
        '<span class="kbd">Ctrl+click</span> select several &nbsp;<span class="kbd">Ctrl+drag</span> a box round them<br>' +
        'Running: <span class="kbd">Ctrl+click</span> pieces to mark them, then drag one to carry them all' }));
      return;
    }
    const all = this.selectedAll();
    if (all.length > 1) this.groupBox(box, inst, all);
    const type = PART_BY_ID.get(inst.type)!;
    box.append(el('div', { className: 'insp-title', textContent: inst.name }), el('div', { className: 'insp-sub', textContent: type.description }));
    const field = (label: string, input: HTMLElement) => box.append(el('div', { className: 'field' }, el('label', { textContent: label }), input));
    field('Name', el('input', { type: 'text', value: inst.name, onchange: (e: Event) => { this.snapshot(); inst.name = (e.target as HTMLInputElement).value || type.name; this.changed(); } }));
    for (const p of type.params) {
      const val = inst.params[p.key] ?? type.defaults[p.key];
      const set = (v: any) => { this.snapshot(); inst.params[p.key] = v; this.changed(); };
      let input: HTMLElement;
      if (p.kind === 'select') {
        const s = el('select', { onchange: (e: Event) => set((e.target as HTMLSelectElement).value) });
        for (const o of p.options!) s.append(el('option', { value: o.value, textContent: o.label, selected: o.value === val }));
        input = s;
      } else if (p.kind === 'color') input = el('input', { type: 'color', value: val, onchange: (e: Event) => set((e.target as HTMLInputElement).value) });
      else if (p.kind === 'bool') input = el('input', { type: 'checkbox', checked: !!val, onchange: (e: Event) => set((e.target as HTMLInputElement).checked) });
      else input = el('input', { type: 'number', value: String(val), min: String(p.min ?? ''), max: String(p.max ?? ''), step: String(p.step ?? 'any'),
        onchange: (e: Event) => { const v = Number((e.target as HTMLInputElement).value); if (Number.isFinite(v)) set(Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, v))); } });
      field(p.label + (p.unit ? ` (${p.unit})` : ''), input);
    }
    const mass = type.build({ ...type.defaults, ...inst.params }).bodies.reduce((s, b) => s + b.mass, 0);
    box.append(el('div', { className: 'note', textContent: `Weight: ${mass < 1000 ? mass.toFixed(1) + ' g' : (mass / 1000).toFixed(2) + ' kg'}` }));

    const glue = el('div', { className: 'box' });
    if (inst.parent) glue.append(el('div', { innerHTML: `Glued to <b>${this.nameOf(inst.parent.uid)}</b> (${inst.parent.body})` }));
    else glue.append(el('div', { textContent: 'Loose on the bench (not glued to anything).' }));
    const pin = el('input', { type: 'checkbox', checked: !!inst.pinned, onchange: (e: Event) => { this.snapshot(); inst.pinned = (e.target as HTMLInputElement).checked; this.changed(false); } });
    glue.append(el('label', { style: 'display:flex;gap:6px;align-items:center;margin-top:6px' }, pin, 'Pinned to the bench (never moves)'));
    glue.append(el('div', { className: 'row' },
      el('button', { textContent: this.gluing ? 'Click a part...' : 'Glue to...', className: this.gluing ? 'active' : '', onclick: () => { this.gluing = this.gluing ? null : inst.uid; this.refreshAll(); } }),
      el('button', { textContent: 'Unglue', disabled: !inst.parent, onclick: () => this.unglueSelected() })));
    box.append(glue);
    if (this.beltWheel(inst.uid)) {
      const belts = (this.project.belts ?? []).filter((b) => b.a === inst.uid || b.b === inst.uid);
      const bx = el('div', { className: 'box' }, el('div', { textContent: belts.length ? 'Belts:' : 'No belt yet.' }));
      for (const b of belts) {
        const other = b.a === inst.uid ? b.b : b.a;
        bx.append(el('div', { className: 'row' }, el('span', { textContent: `to ${this.nameOf(other)}`, style: 'flex:1' }), el('button', { textContent: 'Remove', onclick: () => this.removeBelt(b.id) })));
      }
      bx.append(el('div', { className: 'row' }, el('button', { textContent: this.belting ? 'Click a pulley...' : 'Belt to...', className: this.belting ? 'active' : '', title: 'Put a belt from this pulley round another one: they turn together', onclick: () => { this.belting = this.belting ? null : inst.uid; this.gluing = null; this.refreshAll(); } })));
      box.append(bx);
    }
    {
      // rubber bands on this part: each pulls its two ends together (elastic.ts)
      const bands = (this.project.bands ?? []).filter((b) => b.a.uid === inst.uid || b.b.uid === inst.uid);
      const bx = el('div', { className: 'box' });
      if (bands.length) bx.append(el('div', { textContent: 'Rubber bands and strings:' }));
      for (const b of bands) {
        const other = b.a.uid === inst.uid ? b.b.uid : b.a.uid;
        const rest = el('input', { type: 'number', min: '0.5', max: '200', step: '0.1', value: String(b.rest), title: 'unstretched length, cm (shorter = pulls harder; a string is slack when its ends are closer than this)', style: 'width:64px',
          onchange: (e: Event) => { const x = Number((e.target as HTMLInputElement).value); if (x > 0) { this.snapshot(); b.rest = x; this.changed(false); } } });
        // what it is: a rubber band, or a string, yarn or fishing line (a pendulum's line). Turned into
        // a string it is made as long as it is now, just taut
        const kind = el('select', { title: 'What it is: a rubber band stretches a lot; a string, yarn or fishing line hardly at all (it goes slack, and breaks if pulled too hard)',
          onchange: (e: Event) => {
            const k = (e.target as HTMLSelectElement).value;
            this.snapshot();
            const wasRubber = !b.kind || b.kind === 'rubber';
            b.kind = k === 'rubber' ? undefined : k;
            b.color = undefined;
            if (wasRubber && b.kind) {
              const pa = this.bandEnd(b.a), pb = this.bandEnd(b.b);
              if (pa && pb) b.rest = Math.max(0.5, Math.round(pa.distanceTo(pb) * 10) / 10);
            }
            this.log(`${this.nameOf(inst.uid)}: the band is now ${BAND_KINDS[k].label.toLowerCase()}, ${b.rest} cm long`);
            this.changed(false);
            this.refreshAll();
          } }, ...Object.entries(BAND_KINDS).map(([v, k]) => el('option', { value: v, textContent: k.label, selected: (b.kind ?? 'rubber') === v })));
        bx.append(el('div', { className: 'row' }, el('span', { textContent: `to ${other === inst.uid ? 'itself' : this.nameOf(other)}`, style: 'flex:1' }), kind),
          el('div', { className: 'row' }, el('span', { textContent: 'unstretched', style: 'flex:1' }), rest, el('span', { textContent: 'cm' }),
            el('button', { textContent: 'Remove', onclick: () => this.removeBand(b.id) })));
      }
      bx.append(el('div', { className: 'row' }, el('button', { textContent: this.banding ? 'Click two points...' : 'Rubber band...', className: this.banding ? 'active' : '', title: 'Stretch a rubber band between two points: click where it starts, then where it goes. It pulls them together, harder the more it stretches; past 8x its length it snaps. Then choose it to be a string, yarn or fishing line instead (a pendulum\'s line).',
        onclick: () => { this.banding = this.banding ? null : { from: null }; this.gluing = null; this.belting = null; this.refreshAll(); } })));
      box.append(bx);
    }
    const pos = el('div', { className: 'note' });
    this.readouts.push(() => {
      const v = this.views.get(inst.uid);
      if (!v) return;
      const p = new THREE.Vector3().setFromMatrixPosition(v.root.matrixWorld);
      pos.textContent = `Position: ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)} cm`;
    });
    box.append(pos);
    if (type.programmable) {
      const prog = this.project.programs[inst.uid];
      box.append(el('div', { className: 'box' },
        el('div', { innerHTML: `<b>Program</b>: ${prog ? (prog.firmware ? `firmware ${prog.firmwareName ?? ''}` : `${prog.lang === 'arduino' ? 'Arduino C++' : 'JavaScript'}, ${prog.source.split('\n').length} lines`) : 'none yet'}` }),
        el('div', { className: 'row' }, el('button', { textContent: 'Edit program...', className: 'primary', onclick: () => this.openProgram(inst.uid) }))));
    }
    const mine = this.project.wires.filter((w) => w.a.uid === inst.uid || w.b.uid === inst.uid);
    if (type.build({ ...type.defaults, ...inst.params }).pins?.length) {
      const wl = el('div', { className: 'box' }, el('div', { innerHTML: `<b>Wires</b> (${mine.length})${mine.length ? '' : ': none. Press Wire (C) and click pins to connect.'}` }));
      for (const w of mine) {
        const [me, other] = w.a.uid === inst.uid ? [w.a, w.b] : [w.b, w.a];
        wl.append(el('div', { style: 'display:flex;align-items:center;gap:6px;margin-top:4px' },
          el('span', { className: 'cat-swatch', style: `background:${w.color}` }),
          el('span', { style: 'flex:1', textContent: `${me.pin} → ${this.nameOf(other.uid)} ${other.pin}` }),
          el('button', { textContent: '×', title: 'Remove this wire', onclick: () => this.deleteWire(w.id) })));
      }
      box.append(wl);
    }
    box.append(el('div', { className: 'row' },
      el('button', { textContent: 'Duplicate', onclick: () => this.duplicateSelected() }),
      el('button', { textContent: 'Delete', className: 'danger', onclick: () => this.deleteSelected() })));
    this.refreshReadouts();
  }

  private runInspector(box: HTMLElement) {
    const sim = this.sim!;
    box.append(el('div', { className: 'insp-title', textContent: 'Running' }),
      el('div', { className: 'insp-sub', textContent: 'What every part is doing. Servos and motors without wires can be driven by hand here.' }));
    // sealed boxes: their pressure and what gas is in them
    for (const [j, c0] of sim.chamberReadings().entries()) {
      const card = el('div', { className: 'box' }, el('b', { textContent: c0.name }));
      const lines = el('div', { className: 'status-line', style: 'white-space:pre-line' });
      card.append(lines);
      box.append(card);
      this.readouts.push(() => {
        const c = sim.chamberReadings()[j];
        if (!c) return;
        const gas = c.grams.filter(([, g]) => g >= 0.005).map(([l, g]) => `${l} ${g < 1 ? g.toFixed(2) : g.toFixed(1)} g`).join(', ');
        const txt = `${c.sealed ? 'Shut' : 'Open'}: ${c.kPa.toFixed(1)} kPa (${(c.kPa / 101.325).toFixed(2)} atm)${c.sealed ? `, gas at ${Math.round(c.gasT)} C` : ''}\n${c.burst > 0 ? (c.latched ? `Latches hold up to ${c.burst} kPa over the air` : 'Latches gave way') : 'No latches: the lid only rests on it'}${gas ? `\nIn it: ${gas}` : ''}`;
        if (lines.textContent !== txt) lines.textContent = txt;
      });
    }
    for (const d of this.circuit?.devices ?? []) {
      if (!d.status && !d.controls) continue;
      const card = el('div', { className: 'box' });
      const head = el('div', {}, el('b', { textContent: d.view.inst.name }));
      card.append(head);
      if (PART_BY_ID.get(d.view.inst.type)?.programmable)
        head.append(' ', el('button', { textContent: 'Serial / program', onclick: () => this.openProgram(d.view.inst.uid) }));
      // a board on Wi-Fi with a web server: its page, in the app's browser (or yours)
      const uid = d.view.inst.uid;
      const web = el('button', { className: 'primary', textContent: 'Open its web page', style: 'display:none', onclick: () => {
        const i = this.net?.info(uid);
        if (i?.server) this.webView.open(d.view.inst.name, i.ip, i.server.url);
      } }) as HTMLButtonElement;
      head.append(' ', web);
      this.readouts.push(() => (web.style.display = this.net?.info(uid)?.server ? '' : 'none'));
      const lines = el('div', { className: 'status-line' });
      card.append(lines);
      this.readouts.push(() => (lines.textContent = (d.status?.() ?? []).join('  ·  ')));
      let keys: HTMLElement | null = null; // (buttons in a row share one block: a keypad's keys)
      for (const ctl of d.controls?.() ?? []) {
        if (ctl.kind === 'button') {
          if (!keys) card.append((keys = el('div', { className: 'ctl-keys' })));
          const b = el('button', { textContent: ctl.label, className: 'ctl-key' }) as HTMLButtonElement;
          if (ctl.cols) b.style.flexBasis = `calc(${100 / ctl.cols}% - 4px)`;
          let down = false;
          const set = (on: boolean) => {
            if (on === down) return;
            down = on;
            b.classList.toggle('down', on);
            ctl.press(on);
          };
          b.onpointerdown = (e) => { b.setPointerCapture(e.pointerId); set(true); };
          b.onpointerup = () => set(false);
          b.onpointercancel = () => set(false);
          keys.append(b);
          continue;
        }
        keys = null;
        if (ctl.kind === 'switch') {
          card.append(el('div', { className: 'field' }, el('label', { textContent: ctl.label }),
            el('input', { type: 'checkbox', checked: ctl.get(), onchange: (e: Event) => ctl.set((e.target as HTMLInputElement).checked) })));
        } else if (ctl.kind === 'text') {
          const box = el('input', { type: 'text', placeholder: ctl.label }) as HTMLInputElement;
          const send = () => { ctl.send(box.value); box.value = ''; };
          box.onkeydown = (e) => { if (e.key === 'Enter') send(); e.stopPropagation(); };
          card.append(el('div', { className: 'row' }, box, el('button', { textContent: 'Send', onclick: send })));
        } else {
          card.append(el('div', { className: 'field' }, el('label', { textContent: ctl.label }),
            el('input', { type: 'range', min: String(ctl.min), max: String(ctl.max), step: String(ctl.step), value: String(ctl.get()), oninput: (e: Event) => ctl.set(Number((e.target as HTMLInputElement).value)) })));
        }
      }
      box.append(card);
    }
    for (const a of sim.actuators) {
      if (a.electrical || (this.circuit && ['GND', 'V+', 'SIG', 'M+', 'M-'].some((p) => this.circuit!.wired(a.view.inst.uid, p)))) continue; // wired: its device drives it
      const servo = a.spec.kind === 'servo';
      const card = el('div', { className: 'box' });
      card.append(el('div', { innerHTML: `<b>${a.view.inst.name}</b>` }));
      const val = el('span');
      const slider = el('input', { type: 'range', min: servo ? '-90' : '-100', max: servo ? '90' : '100', step: '1',
        value: String(servo ? Math.round((a.target * 180) / Math.PI) : Math.round(a.target * 100)),
        oninput: (e: Event) => sim.command(a.id, Number((e.target as HTMLInputElement).value)) });
      card.append(el('div', { className: 'field' }, el('label', { textContent: servo ? 'Angle (deg)' : 'Power (%)' }), slider));
      card.append(val);
      this.readouts.push(() => {
        const deg = Math.round((a.angle * 180) / Math.PI);
        const rpm = Math.round((a.speed * 60) / (2 * Math.PI));
        val.className = a.stallReported ? 'warn' : 'note';
        val.textContent = servo
          ? `at ${deg} deg (asked ${Math.round((a.target * 180) / Math.PI)})${a.stallReported ? ' - stalled' : ''}`
          : `${rpm} rpm`;
      });
      box.append(card);
    }
    for (const w of sim.warnings) box.append(el('div', { className: 'note warn', textContent: w }));
    this.refreshReadouts();
  }

  private showHelp() {
    this.toast('Left: parts. Click one, then click where it goes (on the bench or on another part: it gets glued there). ' +
      'Wire (C): click a pin, then another. Program: write the selected board\'s code. ' +
      'Finding a part: type in the search box at the top of the parts list (Ctrl+F; Enter picks the first one). The Libraries window has its own search. ' +
      'Mechanics: gears mesh when their teeth meet (by tooth count); pulleys turn together through a belt (select one, Belt to...); an Axle (free) holds gears and pulleys (its "Turns" setting makes it a ratchet: one way only); a Tank track has its own motor; mecanum and omni wheels drive any way. ' +
      'Springs: a Coil spring squeezes or stretches and pushes back; a Mainspring drives a gear train (select it while running to wind it); an Escapement lets a clock\'s train on one beat at a time (see the Spring clock example). A Block, Plate or Rod set to "Bends" springs back, and an imported 3D model can be a coil spring, spiral spring or bendy (its "Elastic" setting). Rubber band: select a part, Rubber band..., then click the two points; in the part\'s settings it can be made a Cotton string, Yarn or Fishing line instead (a pendulum\'s line: it goes slack, and breaks if pulled too hard). Pushed past what they take, things take a set or snap. The Household physics lab library (Libraries) has everyday things for experiments: marbles, a toy car, cans, sticks, clips, washers, CDs, track liners that slip or grip, a stopwatch, stands, ramps and curved tracks. Swung too far, the anchor of a pendulum comes off the teeth of the escape wheel and the train runs free. ' +
      'Magnets (parts list): disc, block and bar magnets pull or push each other (north to south pulls) and pick up steel (anything set to steel, and library parts marked steel); pulled harder than their pull, they let go. Round things slow as they roll, by what they roll on. ' +
      'ESP32s talk to each other with ESP-NOW (esp_now.h, by MAC address), and BluetoothSerial shows in the serial monitor marked [BT]. ' +
      'Bluetooth LE (ArduinoBLE.h, UNO R4 WiFi and ESP32s): the run panel is a phone: "Phone: connect", see the values, write the writable ones. The UNO R4 WiFi\'s 12 x 8 LED matrix shows what Arduino_LED_Matrix.h / ArduinoGraphics.h draw. A Speaker amp (MAX98357A) plays an ESP32\'s I2S sound (ESP_I2S.h or driver/i2s.h) through a Speaker. Batteries show how long a full charge lasts at the run\'s average draw (and say so when you press Stop); what a run uses stays used, and they lose a little on the shelf between sessions (set a battery\'s Charge to 100 for a fresh one; project settings > Battery time runs them down faster). A PS2 controller (library) is played with a game pad plugged into this PC, or the keyboard (arrows, 1-4, Q / E, Enter, I J K L). ' +
      'Flying: a Brushless motor + propeller on an ESC (servo signal from a board: 1000 us to arm, up to 2000 for full thrust); wired straight it turns clockwise, two phase wires swapped counter-clockwise, to suit its propeller. ' +
      'The move / turn arrows sit at the centre of the selected part (Grid menu: or its centre of mass, or its base). ' +
      'API (toolbar): your own programs drive the bench at http://127.0.0.1:7420/ (run, step, positions, buttons, serial; GET / there lists it all; this PC only, never web pages). ' +
      'MicroPython: an RP2040 board runs the real MicroPython: choose MicroPython in its program editor and write Python (machine.Pin, PWM, ADC, I2C, time); when the program ends, its >>> prompt is yours in the serial box. ' +
      'Sensors: a Thermal camera (AMG8833, 8 x 8 temperatures; Adafruit_AMG88xx) sees Warm objects; a Lidar (RPLidar A1; the RPLidar library on a serial port) measures all the way round. ' +
      'Courses (parts list): a ramp or hill, stairs, speed bumps, walls, an arena, rough ground, an obstacle field and line tracks to test a robot on; they are fixed in place on the bench. ' +
      'Ruler (M): click two points for the distance. Meter (V): a multimeter: click a pin (red probe), then another (black); it reads live while running. Parts list: what to buy with rough prices, and a wiring sheet to copy, save or print. ' +
      'Your own designs: My boards > Import 3D model (.stl) makes a part of it (its look, its weight, and a solid shape that keeps holes and hollows open); pieces of it that don\'t touch (gears, a lid, a clock\'s hands) can each become their own part, put down as they sat in the model. ' +
      'Grid (toolbar, G): parts snap to it when placed or moved; a part you put things on gets its own grid that fits it (odd sizes too), shown as blue dots. UI (toolbar): how big the buttons and text are; auto follows your display settings and screen. ' +
      'Your own boards: My boards (bottom of the parts list) > Import KiCad board or Make a part. Libraries: add-on parts to download. ' +
      'Drag with the left mouse to turn the view, right to slide, wheel to move forward and back the way you look (Ctrl + wheel: zoom).Run starts everything; while running, drag a part to pick it up and carry it (while holding: W A S D and R / F move the camera and what you hold comes along, right-drag turns the camera, Q / E turn it, the wheel sets the grip, X pins it in the air at the point you hold (1 pin: it turns about it; 2: a hinge; 3: held still; X on a pin again takes it out); let go to drop or throw it); hold Shift to shove things with a small ball. Click buttons to press them. Pin graph shows pins over time; Plot in a serial monitor graphs printed numbers.', 'info');
  }
}

/** The loop of a belt round two pulleys (centres ca, cb, radii ra, rb, axle n): round the far side of
 *  each, joined by the two straight runs that touch both. */
function beltPath(ca: THREE.Vector3, ra: number, cb: THREE.Vector3, rb: number, n: THREE.Vector3) {
  const d = cb.clone().sub(ca);
  d.addScaledVector(n, -d.dot(n)); // (in the first pulley's plane)
  const L = Math.max(1e-3, d.length());
  const u = d.divideScalar(L), w = n.clone().cross(u).normalize();
  const s = Math.max(-0.99, Math.min(0.99, (ra - rb) / L));
  const phi = Math.asin(s);
  const pts: THREE.Vector3[] = [];
  const at = (c: THREE.Vector3, r: number, a: number) => c.clone().addScaledVector(u, r * Math.cos(a)).addScaledVector(w, r * Math.sin(a));
  // where the straight runs touch: at angle pi/2 - phi on one side, -(pi/2 - phi) on the other
  const t1 = Math.PI / 2 - phi, t2 = -(Math.PI / 2 - phi);
  const N = 20;
  for (let i = 0; i <= N; i++) pts.push(at(ca, ra, t1 + ((2 * Math.PI - (t1 - t2)) * i) / N)); // round the back of A
  for (let i = 0; i <= N; i++) pts.push(at(cb, rb, t2 + ((t1 - t2) * i) / N)); // round the front of B
  return pts;
}
