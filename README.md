# Bench Workshop

A 3D workbench with real physics for building things out of parts and boards: put them together,
wire them, program them, run them, and see whether they work (and look right) before you build them
for real. Not just robots: anything with boards, motors, sensors and displays.

Like Wokwi or Tinkercad Circuits, it runs real Arduino and ESP32 sketches. Unlike them, the board
is inside a 3D build with real physics: motors have their real torque, servos stall, glue joints
break and wires have a length. It runs offline as a desktop app.

![A black powder cannon, an obstacle-avoiding rover, a propeller cart, dry ice foam and a brass foundry, each running in Bench Workshop](docs/media/hero.gif)

**[Watch the 30-second video](https://codeopen0-cpu.github.io/bench-workshop/)** ·
**[Download the latest version](https://github.com/codeopen0-cpu/bench-workshop/releases/latest)**
(Windows: `Bench Workshop_x.y.z_x64-setup.exe`; Linux: the `.deb` or the `.AppImage`). On Windows it
updates itself when a new version comes out; on Linux it tells you and opens the download page.

Windows may show a SmartScreen warning ("Windows protected your PC") because the installer is new
and not yet widely downloaded: click **More info**, then **Run anyway**.

## Try it in 2 minutes

1. Download the installer for Windows or Linux from the
   [latest release](https://github.com/codeopen0-cpu/bench-workshop/releases/latest).
2. Open it and pick an example from the **Examples...** list in the toolbar (try
   **Obstacle-avoiding rover**).
3. Press **Run** (or Space). Grab parts with the mouse while it runs, open **Program** to change the
   sketch, and press **Run** again.

No account, and no internet needed after install (only to browse add-on parts and get updates).

It's open source (MIT licence, see [LICENSE](LICENSE)): read it, change it, build your own.

## What it does

- **Build** with blocks, plates, rods, wheels, servos (from an SG90 to winch and smart servos),
  motors, steppers, batteries and boards. Click a part, then click where it goes: placing it on
  another part glues it there, and moving a part moves everything glued to it. A **grid** (toolbar,
  or G) snaps parts as you place and move them, and a part you put things on gets its own grid that
  fits it, odd sizes too. Search the parts list with Ctrl+F.
- **Your own designs:** import a 3D model (.stl) as a part (its weight from its volume and material,
  and a solid shape that keeps holes and hollows open; pieces that don't touch, like a slicer's
  "split to objects", can each be their own part, put down as they sat in the model), import a KiCad board (pins, copper and its
  3D look), or make a board in the app.
- **Run** real physics (Rapier): motors have their real torque, servos stall when the load is too
  heavy, wires have a length, pull what they're attached to and pull off their pin if stretched
  too far. Pick
  things up while it runs (WASD carries them, right-drag turns the camera), shove them with a ball
  (Shift), and change gravity. The mouse wheel flies the camera forward and back (Ctrl + wheel
  zooms).
- **Glue that can break:** every glued joint carries what its side weighs and what pushes it (a
  crash, a strong servo, the hand), worked out each step, against the glue's strength over the
  glued area (toolbar: Glue: hot glue, superglue, epoxy / screwed, or unbreakable). Past it, that
  side comes off as a piece of its own.
- **Loads** (toolbar, while running): how hard each glue joint, servo, motor, motor driver, battery
  and propeller works, of what it can take, with the most so far; find what's too weak before
  buying it. **Balance**: each build's weight, centre of mass, what it stands on and how far it can
  lean before it tips over.
- **Wire** pins together with jumper wires that hang, drape over parts and lie on the bench, with a
  plug on each end: drag a plug to pull it off its pin and push it onto another (also while it
  runs), or leave it lying loose; double-click a wire for a bend point to route it (also while it
  runs, for that run). Cables go round the real shape of imported models, not their boxes. A wire can
  be cut to length or a ready-made 10, 20 or 30 cm jumper, which glows red and shows in Check when
  it is too short to reach; wires from neighbouring pins to neighbouring pins join into a **ribbon
  cable** that lies side by side. A **breadboard** (mini, half or full) joins its holes in strips
  and rails as a real one does: plug wires into any hole, and put parts on it with their legs over
  holes (they snap to the holes) to connect them. Power, shorts, floating inputs and over-voltage are checked as it runs, and
  **Check** reads the wiring without running it, including what works on the bench but not on the
  real board: ESP32 flash and input-only pins, boot pins, ADC2 with Wi-Fi, the USB serial's pins,
  ESP8266 / S3 / C3 boot and USB pins, 5 V signals into 3.3 V pins, servos powered through the board.
- **Program** boards with Arduino-style sketches written in the app (real ESP32 and Arduino sketches
  run as they are: `#if`, structs, lambdas, `String`, `Preferences`, `ledc`...). Time in a sketch
  passes as on the chip: an I2C read takes what it takes on the wire at its clock (`Wire.setClock`),
  `delayMicroseconds` waits microseconds, so fast loops (a flight controller's 500 a second) run at
  their real speed. Or run a real
  RP2040 `.uf2` on an emulated chip (GPIO, PWM, ADC, I2C, USB serial), or write **MicroPython**:
  the real MicroPython (1.29, bundled) runs on that chip, with its `>>>` prompt in the serial monitor.
- **Wi-Fi boards** (ESP32, UNO R4 WiFi layout) join the bench's own network and serve real web pages
  on this PC (127.0.0.1 only; nothing reaches the internet).
- **Bluetooth LE** (`ArduinoBLE.h`, on the UNO R4 WiFi and ESP32s): the run panel is the phone. It
  connects, shows the board's values as they change (and its notifications) and writes the writable
  ones, so a sketch for a phone app can be tried before there's a phone or a board.
- **The UNO R4 WiFi's LED matrix** (12 x 8): `Arduino_LED_Matrix.h` pictures, its gallery and
  animations, and `ArduinoGraphics.h` text and shapes, the way the real ones draw them.
- **Sound:** an I2S speaker amp (MAX98357A) and a speaker play an ESP32's sound (`ESP_I2S.h`, or
  `driver/i2s.h`), as loud as the amp's gain and supply make it.
- **Power** that behaves like the real thing: AA, 9 V, coin cells, 18650s, LiPo packs, power banks
  and a bench supply, with their voltage curves, sag under load and brown-outs. Each shows how long
  a full charge lasts at what the run draws on average (AAs give less at a big current, as real
  ones do), and says so when you press Stop.
- **Modules** that act like the real chips: servo driver (PCA9685), motion sensor (MPU-6050), IO
  expander (MCP23017), analog inputs (ADS1115), power meter (INA226), memory (24C02).
- **Libraries**: add-on parts (displays, sensors, radios, cameras...) downloaded from the
  [library list](https://github.com/codeopen0-cpu/bench-workshop-libraries). Anyone can add one,
  straight from the app (Libraries > Publish). Their code runs sealed off, and every library is
  safety-checked.
- **Mechanics and flying:** gears that mesh by tooth count, pulleys and belts, tank tracks,
  mecanum and omni wheels, brushless motors with propellers and ESCs (the Propeller cart example: a
  knob sets the thrust that pulls a cart along the bench). The colour camera library has
  a quadcopter that follows a ball: its own flight controller sketch (ESP32-S3, MPU-6050, sonar).
  For drones and rovers there are a compass, a barometer, a laser rangefinder and an optical flow
  sensor (PMW3901) in the libraries.
- **Springs and clocks:** coil springs (compression and extension, as stiff as their wire, size and
  material make them), a mainspring you wind from the run panel, and a clock escapement (pendulum or
  balance wheel) that lets the train on half a tooth a beat, every piece of it a real shape: a
  pendulum's pallets strike the escape wheel's teeth, and a balance wheel's Swiss lever is a real
  lever with ruby pallet stones, a fork, banking pins and an impulse pin on the balance's roller,
  the hairspring setting the beat: the Spring clock example has a seconds hand. Blocks, plates and rods can be made bendy (a steel ruler, a PETG flexure, a TPU strip), and
  an imported 3D model can be a coil spring, a spiral spring or bendy, its wire and coils worked out
  from the model. Rubber bands go between any two points, and can be made cotton string, yarn or
  fishing line (slack when pushed, breaking when pulled too hard); pushed too far, things take a set
  or snap. The **Household physics lab** library has everyday things at their real sizes and
  weights for experiments: marbles, ping pong balls, a toy car, a hollow can and a solid cylinder,
  sticks, clips, washers and coins, CDs, track liners that slip or grip, a stopwatch, stands,
  frames, ramps, curved tracks, straw-sleeve axles and a cart.
- **Magnets and rolling:** neodymium disc and block magnets and a school bar magnet, as strong as
  their size and grade make them: they pull or push each other and turn to line up, and pick up
  steel (steel blocks, plates, rods and balls, and library parts marked steel), holding on until
  pulled harder than their pull. Round things slow down as they roll, by what they roll on: a marble
  rolls metres on wood, a rubber tyre needs a push to keep going, felt stops a marble in a hand's
  width.
- **Water:** a Water part fills a cup, a box or any hollow before the run, and the pouring hand
  (Water menu, or P) pours more while it runs. It flows, sloshes, puddles and pours as one smooth
  surface, weighs on what holds it and pushes what it hits, and throws spray where it hits hard (a
  stream landing in a cup, a wave slapping a wall). A Cup part (any size, see-through in
  acrylic or glass) holds it. The Cup-balancing platform example keeps a cup of water level and in
  the middle with two servos and a camera looking up through a clear plate.
- **Other liquids, metals and powders:** the Water part and the pouring hand can be oil, honey,
  mercury, molten metals (copper, zinc, tin, lead, aluminium, iron, gold, silver), sand, soda ash,
  lime, salt and more. Liquids that don't mix float on each other by density (oil on water, water on
  mercury); powders pour and heap; salt dissolves in water.
- **Heat:** a hot plate, a crucible furnace and trays or moulds. Things warm where they touch and by
  radiation, water boils into steam, metals melt and freeze. Melted metals mix into alloys by what
  is in them (copper and zinc make brass, copper and tin bronze), sand with soda ash and lime melts
  into glass, and metal poured into a mould freezes into a solid piece you can pick up (careful: the
  hand warns when it's still hot). Heat can run up to 100 times faster than real (Water menu) to see
  it sooner. Examples: Brass foundry, Boiling water, Glass from sand, Oil, water and mercury.
- **Gases:** what boils, evaporates or sublimes becomes gas that moves by how heavy it is next to
  the air (steam rises, cold nitrogen and carbon dioxide pour along the bench), mixes slowly through
  a room, and condenses back as dew or crystals on anything cold enough. The **Sealed chamber** is a
  clear box with a lid, latches and a pressure gauge: the gas in it builds up pressure (the ideal gas
  law, with the walls' temperature), and past what the latches hold the lid blows off. Coloured
  gases show (iodine's violet), and gases react where they meet (ammonia and hydrogen chloride make
  white smoke) or in a liquid (baking soda in vinegar fizzes out carbon dioxide and cools). Bubbles
  that come up faster than they burst pile up as foam that climbs out of a glass and runs down it;
  dish soap makes it last (dry ice in soapy water heaps up fog-filled foam). Some reactions happen
  where a gas or a liquid touches a solid: steam or water turns white copper sulfate blue, and
  carbon dioxide turns limewater milky with chalk. New
  materials: dry ice, liquid nitrogen (it rides a film of its own gas on a warm surface, the
  Leidenfrost effect), iodine, ammonia solution, hydrochloric acid, vinegar, baking soda and dish soap.
  Examples: Dry ice in a sealed box, White smoke from two liquids, Iodine crystals, Liquid nitrogen,
  Baking soda and vinegar, Dry ice in soapy water.
- **Pressure in any closed space, and burning:** gas shut in anywhere (a cup with a loose lid, a
  tube, a barrel behind a ball, your own imported model) builds up pressure and pushes on what holds
  it in: a lid pops off, a ball is thrown out of a barrel, and the gas blasts out after it. Only a
  piece that can move is pushed (a glued lid is part of the cup). **Black powder** (a premade
  material) burns to hot gas and smoke once something lights it; the **Igniter** (Heat parts) lights
  what is around its tip, from its Fire button, a timer, or 2.5 V or more on its pins. Example:
  Black powder cannon.
- **Parts that stay on top of each other:** a light part under a heavy one (a stack of blocks, a
  plate across two supports) no longer sinks into it slowly as the run goes on.
- **Pins:** while running, hold a piece with the hand and press X to stick a pin through it there,
  into the air: with one pin it can only turn about that point, with two only about the line
  between them (a hinge), and with three it is held still. X on a pin takes it out; X over a pinned
  piece (not holding anything) takes all its pins out.
- **Batteries that run down:** what a run uses is gone at the next run, and they lose charge on the
  shelf between sessions (NiMH fast, lithium hardly). Battery time (project settings) speeds it up to
  watch a pack go flat.
- **Boards:** Arduino Nano and Mega, ESP8266 (NodeMCU, D1 mini), ESP32, ESP32-S3 and C3, Pico and
  Pico W. ESP32s talk over ESP-NOW; a PS2 controller library is played with a game pad.
- **Sensors that see:** distance (HC-SR04), a thermal camera (AMG8833, with the Adafruit_AMG88xx
  library) that sees warm things, and a 360-degree lidar (RPLidar A1, with its RPLidar library).
- **Real boards:** upload a sketch to a real board on USB from the program editor (with the
  arduino-cli that comes with the Arduino IDE), then watch it live: what the real board prints shows
  in the same serial monitor (marked `real|`) and Plot as the bench's. **Save for Arduino IDE**: a
  sketch folder with a README of the board to pick, the libraries to install, and the wiring.
- **Courses** to test a robot on: ramps and hills, stairs, speed bumps, walls, an arena, rough
  ground, an obstacle field and line tracks.
- **Measure** with a ruler (M: it snaps to corners, edges and hole centres, and its ends stay on
  the parts as they move) and a multimeter (V). **Parts list**: what to buy, with rough prices,
  and a wiring sheet to print.
- **Control API**: your own programs (Python, test scripts) drive the bench at
  `http://127.0.0.1:7420/` (toolbar: API; this PC only): run, step, read where parts are, press
  their buttons, read serial, load benches and programs. `GET /` there lists it all.

  ```python
  import requests
  api = "http://127.0.0.1:7420"
  requests.post(f"{api}/step", json={"seconds": 2})
  print(requests.get(f"{api}/parts/chassis").json()["pos"])
  ```
- **Learn**: step-by-step lessons, each ending with what's different on a real bench.

## Questions, bugs, ideas

Open an [issue](https://github.com/codeopen0-cpu/bench-workshop/issues): there are forms for a bug
and for a part you'd like. Want to help? See [CONTRIBUTING.md](CONTRIBUTING.md).

## Building it yourself

You need [Node.js](https://nodejs.org) 20 or newer, and for the desktop app
[Rust](https://rustup.rs) and the Microsoft C++ build tools (see Tauri's
[prerequisites](https://v2.tauri.app/start/prerequisites/)).

```
npm install
npm run dev        # just the page, in a browser at http://localhost:1420
npm run app        # the desktop app, live-reloading (Tauri + Vite)
npm run check      # type-check
npm run examples   # run every example (the app's and the libraries') and compare with the last good run
```

`npm run examples` (tools/check_examples.mjs) opens every example in a hidden Edge or Chromium
window, runs each for 8 simulated seconds and writes `tools/examples-report.md`: what broke (a
program that crashed, an error, a part that fell off the bench or tipped over, a board that stopped
printing) and what changed (a part that went much farther or less far than before). Run it before a
release; `--update` keeps the run as the new good one (`tools/examples-baseline.json`).

### Your own installer

`npm run release` builds the installer (`src-tauri/target/release/bundle/nsis`). Installers are
signed so the app only accepts updates from whoever holds the signing key, which is kept private
and is not in this repository. For your own builds, make your own key:

```
npx tauri signer generate -w <a private place>/my-bench.key
```

then put its public key in `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`), point
`plugins.updater.endpoints` at your own releases, and build with the environment variables
`TAURI_SIGNING_PRIVATE_KEY=<path to your key>` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (empty if it
has none). Or set `bundle.createUpdaterArtifacts` to `false` to build without updates.

`node tools/release.mjs "what's new"` publishes a built version as a GitHub release (it uses the
`gh` CLI's login). Bump `version` in `package.json`, `src-tauri/tauri.conf.json` and
`src-tauri/Cargo.toml` before each one. Publishing the release starts the Linux build on GitHub
(`.github/workflows/linux.yml`), which adds the `.deb` and the `.AppImage` to it; it builds the
source as tagged, so put the source on GitHub before the release.

The library list lives in `registry/` (published as its own repository); see `registry/README.md`
and `registry/GUIDE.md` for making a library.

## How it's built

| Piece | What |
|---|---|
| `src/parts/catalog.ts` | the parts bin: shape, weight, colliders, joints, motors of every part |
| `src/project.ts` | the project file: parts, what each is glued to, where |
| `src/sim.ts` | physics: glued parts are merged into single rigid bodies, actuators are joint motors, wires are ropes (`src/cable.ts` draws them as floppy cables with plugs) |
| `src/glue.ts` | what each glued joint and motor carries every step (and glue giving way) |
| `src/elec/` | circuits (nets, drives, I2C), what each part does, programmable boards |
| `src/sketch/` | sketches: the Arduino-style runtime in its own thread, the C++ to JavaScript translator |
| `src/kit/` | the emulated RP2040 (rp2040js + I2C target mode + pin-level I2C), chip models, KiCad board loading |
| `src/lib/` | libraries: the format, the sealed worker their code runs in, installing, KiCad and STL import, publishing |
| `src/ui/` | windows: libraries, part maker, Check, lessons, pin graph, loads, balance, UI size |
| `src/app.ts` | the app: build and run modes, placing, the grid, grabbing, the inspector, files, undo |
| `registry/` | the library list: libraries as folders, the safety checker, the pack/check tools |
| `firmware/rp2040-demo/` | the RP2040 board's demo program (PlatformIO, arduino-pico) |
| `src-tauri/` | the desktop shell (Tauri 2): window, file dialogs, the boards' little web servers, updates |

Units throughout are centimetres, grams, seconds and radians.

## Licence

MIT: see [LICENSE](LICENSE). It uses three.js (MIT), Rapier (Apache-2.0), rp2040js (MIT), Monaco
(MIT) and Tauri (MIT / Apache-2.0); the RP2040 demo firmware is built with arduino-pico (LGPL-2.1),
whose source it is built from is in `firmware/rp2040-demo`. The bundled MicroPython firmware
(`public/firmware/micropython-rpi-pico-v1.29.0.uf2`, unchanged from micropython.org) is MIT
licensed: see `public/firmware/MICROPYTHON-LICENSE.txt`. The UNO R4 WiFi's LED matrix pictures come
from Arduino's Arduino_LED_Matrix library (MIT), and its two fonts from Arduino's ArduinoGraphics
(MPL-2.0: `src/sketch/ledmatrix-fonts.ts` stays under it); see `tools/vendor/ledmatrix`.
