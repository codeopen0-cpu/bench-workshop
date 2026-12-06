// Fluids and heat: parts that move, measure and heat liquids. The app does the liquid itself (drops
// that flow, warm and boil); these parts use its "ports": points where stuff comes out or goes in,
// and where what is there is measured.

// A 12 V submersible pump: what is round its inlet goes out of its spout, by how fast it spins.
bench.device('pump', (part) => {
  const inlet = part.port('in');
  const snd = part.sound();
  let rate = 0, volts = 0;
  return {
    step(io) {
      volts = io.supply('+', '-');
      // (it starts at about 3 V; 66 mL/s at 12 V, a bit more over; backwards it barely pumps)
      const v = Math.abs(volts);
      const r = v < 3 ? 0 : Math.min(80, (66 * (v - 3)) / 9) * (volts < 0 ? 0.15 : 1);
      if (Math.abs(r - rate) > 0.5 || (r === 0) !== (rate === 0)) {
        rate = r;
        if (rate > 0) inlet.pump('out', rate);
        else inlet.stop();
      }
      // (it hums with its speed; a little more current when it's pushing water than running dry)
      if (rate > 0) snd.tone(90 + rate * 2, 0.12, 'sawtooth');
      else snd.stop();
      io.draw(v < 0.5 ? 0 : (0.12 + (inlet.level > 0.2 ? 0.23 : 0.08)) * (v / 12));
    },
    status() {
      if (Math.abs(volts) < 3) return [`off (${volts.toFixed(1)} V: it starts at about 3 V)`];
      const dry = inlet.level < 0.15;
      return [`${volts < 0 ? 'running backwards' : 'pumping'} at ${volts.toFixed(1)} V: up to ${rate.toFixed(0)} mL/s`, dry ? 'running dry: its inlet is out of the water' : `inlet: ${inlet.what || 'nothing'}, ${Math.round(inlet.level * 100)} % covered`];
    },
  };
});

// A solenoid valve on a water supply: open while its coil has 12 V (it drops out below about 6 V).
bench.device('valve', (part) => {
  const out = part.port('out');
  const snd = part.sound();
  const flow = Math.max(1, Math.min(300, Number(part.params.flow) || 40));
  const temp = Math.max(1, Math.min(95, Number(part.params.temp) || 20));
  let open = false, volts = 0, clickUntil = -1;
  return {
    step(io) {
      volts = io.supply('+', '-');
      const v = Math.abs(volts);
      // (it pulls in at about 9 V and lets go below about 6 V)
      const want = open ? v > 6 : v > 9;
      if (want !== open) {
        open = want;
        clickUntil = io.time + 0.02;
        if (open) out.emit(flow, 'water', temp);
        else out.stop();
      }
      if (io.time < clickUntil) snd.tone(open ? 160 : 120, 0.4, 'square');
      else snd.stop();
      io.draw(v < 0.5 ? 0 : v / 24); // (24 ohm coil: 0.5 A at 12 V)
    },
    status() {
      return [open ? `open: ${flow} mL/s of water at ${temp} C` : `shut (${volts.toFixed(1)} V on its coil; it opens at about 9 V)`];
    },
  };
});

// A float switch: its wires joined while the float is lifted.
bench.device('float', (part) => {
  const f = part.port('f');
  let up = false;
  return {
    step(io) {
      // (a little dead band: it doesn't chatter at the surface)
      const lv = f.level;
      if (!up && lv > 0.55) up = true;
      else if (up && lv < 0.35) up = false;
      io.connect('A', 'B', up);
    },
    status() {
      return [up ? 'float up: A and B joined (full)' : 'float down: A and B apart', `liquid round the float: ${Math.round(f.level * 100)} %${f.what ? ` (${f.what})` : ''}`];
    },
  };
});

// The red water level strip: S rises with how much of its traces are under (a conducting) liquid.
bench.device('level', (part) => {
  const spots = ['l0', 'l1', 'l2', 'l3', 'l4'].map((id) => part.port(id));
  const conducts = (what) => !!what && !/oil|glycerine/i.test(what);
  let wet = 0, vcc = 0;
  return {
    step(io) {
      vcc = io.supply('VCC', 'GND');
      if (vcc < 2.5) { io.release('S'); io.draw(0); return; }
      let s = 0;
      for (const p of spots) if (conducts(p.what)) s += Math.min(1, p.level * 1.6);
      wet = s / spots.length;
      io.drive('S', vcc * 0.68 * wet, 1);
      io.draw(0.02 * (0.2 + wet));
    },
    status() {
      if (vcc < 2.5) return ['no power'];
      return [`${Math.round(wet * 100)} % of its traces wet: S = ${(vcc * 0.68 * wet).toFixed(2)} V`];
    },
  };
});

// YF-S201: a pulse every 1/450 litre through it.
bench.device('flow', (part) => {
  const p = part.port('p');
  let phase = 0, last = -1, hz = 0, total = 0, powered = false;
  return {
    step(io) {
      powered = io.supply('VCC', 'GND') >= 4;
      const t = io.time, dt = last < 0 ? 0 : Math.min(0.05, t - last);
      last = t;
      if (!powered) { io.release('OUT'); io.draw(0); return; }
      // (it only turns for flow through it, down the tube: 450 pulses a litre)
      const mLs = Math.max(0, p.flow);
      hz = mLs * 0.45;
      total += mLs * dt;
      phase = (phase + hz * dt) % 1;
      io.drive('OUT', phase < 0.5 ? 5 : 0, 1);
      io.draw(0.01);
    },
    status() {
      if (!powered) return ['no power (red: 5 V)'];
      return [`${hz.toFixed(1)} Hz: ${(hz / 7.5).toFixed(2)} L/min`, `${Math.round(total)} mL through it so far`];
    },
  };
});

// A heater cartridge: 3.6 ohms, its heat goes into itself and what it touches.
bench.device('heater', (part) => {
  const t = part.temperature();
  let watts = 0;
  return {
    step(io) {
      const v = io.supply('+', '-');
      const w = (v * v) / 3.6;
      if (Math.abs(w - watts) > 0.2) { watts = w; part.heat(w); }
      io.draw(Math.abs(v) / 3.6);
    },
    status() {
      const lines = [`${watts.toFixed(1)} W`, `it is at ${Math.round(t.C)} C`];
      if (t.C > 650) lines.push('glowing: in air like this it burns out soon');
      return lines;
    },
  };
});

// A K-type thermocouple on an AD8495: OUT = 1.25 V + 5 mV per C, up to its supply.
bench.device('thermo', (part) => {
  const tip = part.port('tip');
  const body = part.temperature();
  let C = 20, vin = 0;
  return {
    step(io) {
      vin = io.supply('VIN', 'GND');
      // (the tip in a liquid reads the liquid; out of it, what it touches and the air reach it)
      const there = tip.temp;
      C = there !== null && tip.level > 0.1 ? there : body.C;
      if (vin < 2.7) { io.release('OUT'); io.draw(0); return; }
      io.drive('OUT', Math.max(0, Math.min(vin - 0.1, 1.25 + 0.005 * C)), 1);
      io.draw(0.0002);
    },
    status() {
      if (vin < 2.7) return ['no power (VIN 3-18 V)'];
      const top = (vin - 0.1 - 1.25) / 0.005;
      return [`tip at ${C.toFixed(1)} C: OUT = ${Math.min(vin - 0.1, 1.25 + 0.005 * C).toFixed(3)} V`, C > top ? `above ${Math.round(top)} C it can't say more on ${vin.toFixed(1)} V` : `${tip.what ? `in ${tip.what}` : 'in the air'}`];
    },
  };
});

// A D4184 MOSFET module: VIN+ goes straight to OUT+; the MOSFET joins OUT- to VIN- while TRIG is high.
bench.device('mosfet', (part) => {
  let on = false, flips = 0;
  return {
    step(io) {
      io.drive('TRIG', 0, 0); // (its pull-down: weaker than any pin)
      const want = io.level('TRIG') === 1;
      if (want !== on) { on = want; flips++; }
      io.connect('VIN+', 'OUT+', true);
      io.connect('VIN-', 'GND', true); // (the trigger's GND is the supply's -)
      io.connect('OUT-', 'VIN-', on);
    },
    status() {
      return [on ? 'on: OUT- joined to VIN- (the load runs)' : 'off: TRIG is low', `${flips} switches`];
    },
  };
});
