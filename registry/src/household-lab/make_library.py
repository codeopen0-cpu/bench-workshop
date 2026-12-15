# Writes library.json for the household physics lab (run: python make_library.py). Everyday things for
# physics experiments at real sizes and weights: boxes and tubes, rolling things, sticks, clips,
# weights (the steel ones magnetic), discs, surfaces that grip or slip, a stopwatch, and the stands, ramps and tracks to build
# with. (Strings, yarn and fishing line are the app's bands: select a part, Rubber band..., then
# choose what it is made of. Rubber bands, springs, axles, wheels and the ruler are built in.)
import json, math, os
H = os.path.dirname(os.path.abspath(__file__))

CARD, KRAFT, WOOD, STEEL, BRASS, GLASS = '#c9a26b', '#b88a55', '#c98a4b', '#9aa3ad', '#c9a227', '#9ad1e6'


def box(w, h, d, at, color, rot=None, **kw):
    it = {"box": [round(w, 4), round(h, 4), round(d, 4)], "at": [round(x, 4) for x in at], "color": color}
    if rot: it["rot"] = [round(x, 3) for x in rot]
    it.update(kw)
    return it


def cyl(r, h, at, color, rot=None, **kw):
    it = {"cyl": [round(r, 4), round(h, 4)], "at": [round(x, 4) for x in at], "color": color}
    if rot: it["rot"] = [round(x, 3) for x in rot]
    it.update(kw)
    return it


def tube_x(R, wall, L, n, color, y0=0.0, **kw):
    """a hollow tube lying along X (its bottom on y = y0): n slats round it, so it's hollow inside
    (a marble rolls through it) and turns like a ring, not a solid rod"""
    out = []
    w = 2 * math.pi * R / n * 1.08
    for i in range(n):
        a = 2 * math.pi * i / n
        out.append(box(L, wall, w, [0, y0 + R + (R - wall / 2) * math.cos(a), (R - wall / 2) * math.sin(a)], color, rot=[math.degrees(a), 0, 0], **kw))
    return out


def part(id_, name, desc, mass, shape, color, **kw):
    p = {"id": id_, "name": name, "description": desc, "swatch": color, "mass": round(mass, 2), "shape": shape}
    p.update(kw)
    return p


def wheel_moving(id_, at, r, w, mass, color, grip=1.0, axis=(0, 0, 1), friction=0.0005):
    """a free wheel turning about `axis` (z: across a car)"""
    rot = [90, 0, 0] if axis == (0, 0, 1) else [0, 0, 90]
    return {"id": id_, "mass": max(0.5, mass),
            "shape": [cyl(r, w, at, color, rot=rot, grip=grip), cyl(r * 0.45, w * 1.04, at, '#d9d9d9', rot=rot, collide=False)],
            "joint": {"type": "turn", "at": list(at), "axis": list(axis), "motor": "free", "torque": friction}}


parts = []

# ------------------------------------------------------------------------------------ boxes and tubes
def open_box(W, Hh, D, t, color):
    return [box(W, t, D, [0, t / 2, 0], color),
            box(W, Hh, t, [0, Hh / 2, D / 2 - t / 2], color), box(W, Hh, t, [0, Hh / 2, -D / 2 + t / 2], color),
            box(t, Hh, D - 2 * t, [W / 2 - t / 2, Hh / 2, 0], color), box(t, Hh, D - 2 * t, [-W / 2 + t / 2, Hh / 2, 0], color)]

parts.append(part("shoebox", "Shoebox (open)", "An open shoebox, 33 x 12 x 20 cm of thin card (200 g): a bin to catch things, a crash wall, a stand to raise something, or turned over, a table. Its walls are solid; its inside is open.", 200, open_box(33, 12, 20, 0.3, KRAFT), KRAFT))
parts.append(part("shoebox-lid", "Shoebox lid", "A shoebox lid, 34 x 3 x 21 cm (70 g): a tray with low walls. A track to roll things along, a cart's body (glue axles in straw sleeves under it), or a box to catch marbles.", 70, open_box(34, 3, 21, 0.25, KRAFT), KRAFT))
parts.append(part("cereal-box", "Cereal box (empty)", "An empty cereal box, 19 x 29 x 7 cm (60 g): light and tall, so it tips easily. Good for domino falls, crash tests and cutting into ramps (or use Card stock).", 60, [box(19, 29, 7, [0, 14.5, 0], '#e3b23c'), box(15, 9, 0.02, [0, 17, 3.51], '#c0392b', collide=False)], '#e3b23c'))
parts.append(part("card-stock", "Card stock sheet", "A letter-size sheet of card stock, 21.6 x 27.9 cm, 0.3 mm (15 g). Lay it on a ramp to compare surfaces (it's a little slippery: grip 0.5), or glue it up as a wall.", 15, [box(21.6, 0.04, 27.9, [0, 0.02, 0], '#f4f1e8', grip=0.5)], '#f4f1e8'))
parts.append(part("paper-towel-tube", "Paper towel tube", "An empty paper towel tube, 4.4 cm across and 26 cm long (8 g), lying down. It's hollow: a marble rolls through it (a tunnel, a chute), and it rolls itself like the hollow can.", 8, tube_x(2.2, 0.12, 26, 20, '#b48a5a'), '#b48a5a'))
parts.append(part("cardboard-circle", "Cardboard circle (10 cm)", "A disc cut from a cereal box or corrugated card, 10 cm across (4 g): a wheel (glue it on an axle in a straw sleeve), a spinning disc, a pulley.", 4, [cyl(5, 0.3, [0, 0.15, 0], CARD)], CARD))

# ------------------------------------------------------------------------------------ rolling things
parts.append(part("marble", "Marble", "A glass marble, 1.6 cm (5 g): heavy for its size, rolls far, clacks off things (bounce 0.6).", 5, [{"sphere": 0.8, "at": [0, 0.8, 0], "color": '#3a9ad9', "grip": 0.4, "bounce": 0.6, "roll": 0.001}], '#3a9ad9'))
parts.append(part("ping-pong-ball", "Ping pong ball", "A ping pong ball, 4 cm (2.7 g): light, bouncy (0.85), easily stopped by air and bumps. (The simulation turns it as a solid ball; a real one is a thin shell and rolls a little slower down a slope.)", 2.7, [{"sphere": 2, "at": [0, 2, 0], "color": '#f7f3e9', "grip": 0.6, "bounce": 0.85}], '#f7f3e9'))
# (a die-cast car's wheels turn on thin steel pins: about 0.1 x its load x the pin's 0.5 mm radius)
car_wheels = [wheel_moving(f"w{i}", [x, 0.55, z], 0.55, 0.45, 0.6, '#222', friction=0.00005) for i, (x, z) in enumerate([(2.3, 1.75), (2.3, -1.75), (-2.3, 1.75), (-2.3, -1.75)])]
parts.append(part("toy-car", "Toy car (die-cast)", "A die-cast toy car, 7.5 cm long (35 g), on four free wheels: roll it down a ramp, along a track, into things. Its wheels turn on thin axles with very little friction, as real ones do.", 34,
                  [box(7.2, 1.3, 3.0, [0, 1.25, 0], '#d63031'), box(3.6, 1.0, 2.7, [-0.4, 2.35, 0], '#d63031'), box(3.4, 0.7, 2.75, [-0.4, 2.35, 0], '#a9d6ea', collide=False)], '#d63031', moving=car_wheels))
parts.append(part("hollow-can", "Empty can (hollow)", "An empty food can with its ends on, 6.6 cm across and 10 cm long (50 g), lying on its side. Race it down a slope against the solid wooden cylinder: the hollow one is slower, whatever they weigh.", 50,
                  # (it rolls on its two rims, round discs; its thin wall just inside them, 22 flats that never
                  #  touch the ground, carries most of its weight, out at the edge as a real can's)
                  tube_x(3.22, 0.06, 9.8, 22, '#b8bcc2', y0=0.08) + [cyl(3.3, 0.1, [4.95, 3.3, 0], '#a9adb3', rot=[0, 0, 90]), cyl(3.3, 0.1, [-4.95, 3.3, 0], '#a9adb3', rot=[0, 0, 90])], '#b8bcc2'))
parts.append(part("wooden-cylinder", "Wooden cylinder (solid)", "A solid wooden cylinder the same size as the empty can (6.6 x 10 cm, 205 g), on its side. It rolls down a slope faster than the can: a solid one has its weight near the middle.", 205, [cyl(3.3, 10, [0, 3.3, 0], WOOD, rot=[0, 0, 90])], WOOD))

# ------------------------------------------------------------------------------------ sticks
def stick(id_, name, desc, r, L, mass, color, grip=None):
    kw = {"grip": grip} if grip is not None else {}
    return part(id_, name, desc, mass, [cyl(r, L, [0, r, 0], color, rot=[0, 0, 90], **kw)], color)

parts.append(stick("pencil", "Pencil", "A wooden pencil, 19 cm (6 g), lying along X. A lever on a pivot, a roller, an axle, a pointer.", 0.37, 19, 6, '#f1c40f'))
parts.append(stick("skewer", "Wooden skewer", "A bamboo skewer, 30 cm x 3 mm (1.5 g): an axle (in a drinking straw it turns freely), a light beam, a pointer.", 0.15, 30, 1.5, '#e0c48c'))
parts.append(stick("dowel-6", "Dowel, 6 mm", "A wooden dowel, 30 cm x 6 mm (5 g): a stiffer axle or post.", 0.3, 30, 5, WOOD))
parts.append(stick("dowel-12", "Dowel, 12 mm", "A wooden dowel, 30 cm x 12 mm (20 g): an upright, a lever, a roller.", 0.6, 30, 20, WOOD))
parts.append(stick("straw", "Drinking straw", "A plastic drinking straw, 20 cm x 6 mm (0.5 g): a sleeve for a skewer axle (see Axle in a straw sleeve), a light tube, a blow-dart for ping pong balls.", 0.3, 20, 0.5, '#e74c3c', grip=0.4))

# ------------------------------------------------------------------------------------ clips
parts.append(part("binder-clip", "Binder clip (medium)", "A medium binder clip, 3.2 cm (7 g): clamps card to a stand, holds a string, adds a little weight.", 7,
                  [box(3.2, 1.0, 1.6, [0, 0.5, 0], '#1e1e1e', iron=True), box(0.08, 2.2, 1.4, [1.3, 1.6, 0], '#c0c4c8', rot=[0, 0, -25], collide=False), box(0.08, 2.2, 1.4, [-1.3, 1.6, 0], '#c0c4c8', rot=[0, 0, 25], collide=False)], '#1e1e1e'))
parts.append(part("paper-clip", "Paper clip", "A steel paper clip, 3.3 cm (0.5 g): a tiny weight, a hook for a string, a pointer.", 0.5,
                  [box(3.3, 0.08, 0.9, [0, 0.04, 0], '#c0c4c8', grip=0.4, iron=True)], '#c0c4c8'))
parts.append(part("clothespin", "Clothespin", "A wooden clothespin, 7.2 cm (5 g): clips a string to a stand, holds a card upright, a small block.", 5,
                  [box(7.2, 0.45, 1.0, [0, 0.225, 0], WOOD), box(7.2, 0.45, 1.0, [0, 0.75, 0], WOOD), box(1.2, 0.12, 1.02, [0.6, 0.5, 0], '#b0b4b8', collide=False)], WOOD))

# ------------------------------------------------------------------------------------ weights
parts.append(part("washer", "Steel washer (1 in)", "A 1 inch steel fender washer (7 g): stack them as weights, glue them to a spinning disc's rim to change how hard it is to spin, hang them on a string.", 7,
                  [cyl(1.27, 0.15, [0, 0.075, 0], STEEL, iron=True), cyl(0.42, 0.16, [0, 0.075, 0], '#2b2d33', collide=False)], STEEL))
parts.append(part("hex-nut", "Hex nut (M10)", "A steel M10 nut (11 g): a small heavy weight, a pendulum bob, a counterweight.", 11,
                  [cyl(0.95, 0.8, [0, 0.4, 0], STEEL, iron=True), cyl(0.5, 0.82, [0, 0.4, 0], '#2b2d33', collide=False)], STEEL))
parts.append(part("coin-stack", "Coins taped together (5 quarters)", "Five US quarters taped into a stack (28 g): a handy known weight (each is 5.67 g).", 28.35,
                  [cyl(1.21, 0.875, [0, 0.4375, 0], '#c7cbd1'), cyl(1.215, 0.3, [0, 0.44, 0], '#e8d9a6', collide=False)], '#c7cbd1'))
for g in (20, 50, 100):
    h = g / 8.5 / (math.pi * 1.0 ** 2)
    parts.append(part(f"pendulum-weight-{g}", f"Pendulum weight ({g} g)", f"A {g} g brass weight with an eye on top for a string (a pendulum's bob, a hanging load). Hang it with a string: select the hook, Rubber band..., click the hook then the eye, and choose Cotton string or Fishing line. The eye is at its top centre.", g,
                      [cyl(1.0, h, [0, h / 2, 0], BRASS), box(0.12, 0.6, 0.7, [0, h + 0.3, 0], '#8a6d1a', collide=False)], BRASS))

# ------------------------------------------------------------------------------------ discs
parts.append(part("cd", "CD", "A compact disc, 12 cm across (16 g): a spinning disc (see the Spinning disc stand), a wheel, a smooth platform.", 16,
                  [cyl(6, 0.12, [0, 0.06, 0], '#dfe6ee', grip=0.4), cyl(0.75, 0.13, [0, 0.06, 0], '#5d6d7e', collide=False), cyl(2.2, 0.125, [0, 0.06, 0], '#b8c4d0', collide=False)], '#dfe6ee'))
lid = [cyl(3.5, 0.1, [0, 0.95, 0], '#7f8c8d', iron=True)]
for i in range(20):  # (20 flats round its rim: on its edge it rolls from any slope over about 9 degrees)
    a = 2 * math.pi * i / 20
    lid.append(box(0.08, 1.0, 2 * math.pi * 3.5 / 20 * 1.08, [3.46 * math.cos(a), 0.5, 3.46 * math.sin(a)], '#7f8c8d', rot=[0, -math.degrees(a), 0], iron=True))
parts.append(part("jar-lid", "Jar lid", "A metal jar lid, 7 cm across and 1 cm deep (15 g), lying top up: a wheel with its weight at the rim (glue it on an axle on its edge), a dish, a spinning top's body.", 15, lid, '#7f8c8d'))

# ------------------------------------------------------------------------------------ surfaces
def liner(id_, name, desc, grip, color, t, mass, roll):
    # roll: its rolling resistance (a marble on felt sinks in a little and stops soon)
    return part(id_, name, desc, mass, [box(40, t, 6, [0, t / 2, 0], color, grip=grip, roll=roll)], color)

parts.append(liner("liner-wax-paper", "Track liner: wax paper", "A 40 x 6 cm strip of wax paper to lay in a ramp or track (grip 0.1): things slide on it almost freely. Compare it with the felt and foil strips. Smooth for rolling too (rolling resistance 0.003).", 0.1, '#f2efe4', 0.04, 2, 0.003))
parts.append(liner("liner-foil", "Track liner: aluminium foil", "A 40 x 6 cm strip of kitchen foil (grip 0.35): smooth and slippery, but less than wax paper (rolling resistance 0.004).", 0.35, '#d5d8dc', 0.04, 3, 0.004))
parts.append(liner("liner-masking-tape", "Track liner: masking tape", "A 40 x 6 cm strip of masking tape, sticky side down (grip 0.8): papery and a little grippy (rolling resistance 0.01: a marble slows on it).", 0.8, '#efe3b8', 0.04, 3, 0.01))
parts.append(liner("liner-felt", "Track liner: felt", "A 40 x 6 cm strip of craft felt (grip 1.0): soft and grippy: sliding things stop quickly, it soaks up bounces, and a marble rolling onto it stops within a hand's width (rolling resistance 0.08).", 1.0, '#2e86c1', 0.15, 8, 0.08))

# ------------------------------------------------------------------------------------ tools
parts.append(part("stopwatch", "Stopwatch", "A stopwatch that counts the simulation's own time (so it's right however fast the bench runs). Its buttons are in the run panel: Start/Stop, Lap (keeps the time and goes on: time ten swings of a pendulum) and Reset. Its status lists the laps. (The ruler is the toolbar's Ruler.)", 60,
                  [box(5, 1.4, 6.5, [0, 0.7, 0], '#2c3e50'), cyl(0.45, 0.4, [0, 0.7, -3.4], '#bdc3c7', rot=[90, 0, 0]),
                   {"screen": {"id": "lcd", "size": [4.2, 1.6], "px": [8, 1], "mode": "text", "on": "#1b1b1b", "bg": "#a9c3a1"}, "at": [0, 1.41, 0.9]}],
                  '#2c3e50', device="stopwatch",
                  controls=[{"id": "go", "kind": "button", "label": "Start / Stop"}, {"id": "lap", "kind": "button", "label": "Lap"}, {"id": "reset", "kind": "button", "label": "Reset"}]))

# ------------------------------------------------------------------------------------ bases, frames, supports, hooks
parts.append(part("base-board", "Base board (plywood)", "A plywood board, 30 x 30 cm, 1.2 cm thick (700 g): a base to build on, or a wide ramp (prop one end up on support blocks).", 700, [box(30, 1.2, 30, [0, 0.6, 0], '#d8b07a')], '#d8b07a'))
parts.append(part("support-block", "Support block (2x4 offcut)", "A 20 cm offcut of a 2x4 (8.9 x 3.8 cm, 340 g): stack them to prop up a ramp at the height you want, or as a solid stop.", 340, [box(20, 3.8, 8.9, [0, 1.9, 0], '#e2c290')], '#e2c290'))
parts.append(part("pendulum-frame", "Pendulum frame", "A wooden frame: a base 30 x 20 cm, two uprights 40 cm tall and a crossbar with a hook in the middle underneath (900 g). Hang a weight from the hook on a string (Rubber band..., then make it a Cotton string or Fishing line). Pin it to the bench so it doesn't walk.", 900,
                  [box(30, 1.5, 20, [0, 0.75, 0], WOOD), box(2, 40, 2, [-13, 21.5, 0], WOOD), box(2, 40, 2, [13, 21.5, 0], WOOD), box(28, 2, 2, [0, 42.5, 0], WOOD),
                   box(0.25, 1.2, 0.25, [0, 40.9, 0], '#7f8c8d', collide=False), box(0.8, 0.25, 0.25, [0.3, 40.4, 0], '#7f8c8d', collide=False)], WOOD))
parts.append(part("ring-stand", "Support stand", "A lab-style stand: a heavy base (15 x 10 cm), a 40 cm upright and a 15 cm arm at the top with a hook at its end (650 g). For hanging a pendulum or a spring, holding a ramp's top end, or clipping a card to.", 650,
                  [box(15, 1.2, 10, [0, 0.6, 0], '#34495e'), cyl(0.6, 40, [-5, 21.2, 0], '#bdc3c7'), cyl(0.5, 15, [2, 40.5, 0], '#bdc3c7', rot=[0, 0, 90]), box(0.25, 1.2, 0.25, [9.2, 39.4, 0], '#7f8c8d', collide=False)], '#34495e'))
parts.append(part("cup-hook", "Cup hook", "A small screw-in cup hook (3 g): glue it to a frame, a box or a board, and tie a string to it (Rubber band..., from the hook's tip).", 3,
                  [cyl(0.25, 0.3, [0, 0.15, 0], '#d4ac0d', iron=True), cyl(0.07, 1.2, [0, 0.9, 0], '#d4ac0d', collide=False), box(0.6, 0.12, 0.12, [0.25, 1.5, 0], '#d4ac0d', collide=False), cyl(0.07, 0.4, [0.55, 1.35, 0], '#d4ac0d', collide=False)], '#d4ac0d'))
parts.append(part("anchor", "Anchor weight", "A heavy steel block with an eye on top (5 x 3 x 5 cm, 600 g): an anchor point that stays put, to tie strings and bands to, or a heavy load.", 600,
                  [box(5, 3, 5, [0, 1.5, 0], '#5d6d7e', iron=True), box(0.25, 1.0, 1.0, [0, 3.5, 0], '#7f8c8d', collide=False)], '#5d6d7e'))

# ------------------------------------------------------------------------------------ ramps and tracks
def rails(L, W, t, rh, at_y, color):
    return [box(L, rh, t, [0, at_y + rh / 2, W / 2 + t / 2], color), box(L, rh, t, [0, at_y + rh / 2, -W / 2 - t / 2], color)]

parts.append(part("straight-ramp", "Straight ramp (60 cm)", "A straight card track, 60 cm long and 6 cm wide inside, with 1.5 cm side rails (60 g). Prop one end on support blocks or a stand, or tilt it with the turn arrows and pin it. Lay a track liner in it to change its surface.", 60,
                  [box(60, 0.3, 6.6, [0, 0.15, 0], CARD)] + rails(60, 6, 0.3, 1.5, 0.3, KRAFT), CARD))

def curved_vertical(R=30, n=8, W=6):
    out = []
    for i in range(n):
        th0, th1 = math.radians(90) * i / n, math.radians(90) * (i + 1) / n
        th = (th0 + th1) / 2
        L = R * (th1 - th0) * 1.04
        px, py = R * math.sin(th), R - R * math.cos(th)
        nx, ny = -math.sin(th), math.cos(th)  # (towards the curve's centre: the side things roll on)
        deg = math.degrees(th)
        out.append(box(L, 0.3, W + 0.6, [px - nx * 0.15, py - ny * 0.15, 0], CARD, rot=[0, 0, deg]))
        for z in (W / 2 + 0.15, -W / 2 - 0.15):
            out.append(box(L, 1.5, 0.3, [px + nx * 0.75, py + ny * 0.75, z], KRAFT, rot=[0, 0, deg]))
    return out

parts.append(part("curved-track", "Curved track (quarter circle)", "A card track bent into a quarter circle of 30 cm radius, 6 cm wide with rails (90 g): flat at its start (x = 0), curving up to vertical at x = 30. Turn it round to drop things down it from the top, or roll a marble up it and watch it come back.", 90, curved_vertical(), CARD))

def curved_flat(R=20, n=8, W=6):
    out = []
    for i in range(n):
        th0, th1 = math.radians(90) * i / n, math.radians(90) * (i + 1) / n
        th = (th0 + th1) / 2
        L = R * (th1 - th0) * 1.04
        px, pz = R * math.sin(th), R - R * math.cos(th)
        nx, nz = -math.sin(th), math.cos(th)
        deg = -math.degrees(th)
        out.append(box(L, 0.3, W + 0.6, [px, 0.15, pz], CARD, rot=[0, deg, 0]))
        for s in (W / 2 + 0.15, -W / 2 - 0.15):
            out.append(box(L * (1 - s / R), 1.5, 0.3, [px + nx * s, 1.05, pz + nz * s], KRAFT, rot=[0, deg, 0]))  # (the inner rail is shorter)
    return out

parts.append(part("curved-track-turn", "Curved track (90 degree turn)", "A flat card track turning a quarter circle of 20 cm radius, 6 cm wide with rails (70 g): from heading along +x at its start to +z at its end. Put it after a ramp: a fast marble climbs the outside rail.", 70, curved_flat(), CARD))

# ------------------------------------------------------------------------------------ axles, sleeves, wheels, spinning disc
parts.append(part("straw-axle", "Axle in a straw sleeve", "A wooden skewer (the axle, 12 cm) turning freely inside a 8 cm piece of drinking straw (the sleeve), across z. Glue the straw to a cart or a stand, and wheels (cardboard circles, CDs, jar lids, bottle caps) on the skewer's ends: it turns with only the straw's light rub.", 2,
                  [cyl(0.32, 8, [0, 0.32, 0], '#e74c3c', rot=[90, 0, 0])], '#e74c3c',
                  moving=[{"id": "axle", "mass": 0.6, "shape": [cyl(0.15, 12, [0, 0.32, 0], '#e0c48c', rot=[90, 0, 0])],
                           "joint": {"type": "turn", "at": [0, 0.32, 0], "axis": [0, 0, 1], "motor": "free", "torque": 0.002}}]))
cart_wheels = [wheel_moving(f"w{i}", [x, 1.5, z], 1.5, 1.2, 2, '#ecf0f1', grip=0.8, friction=0.002) for i, (x, z) in enumerate([(12, 11.4), (12, -11.4), (-12, 11.4), (-12, -11.4)])]
parts.append(part("cardboard-cart", "Cardboard cart", "A shoebox lid on four bottle-cap wheels (3 cm), each on a skewer axle in a straw sleeve (90 g): a cart to roll down ramps, load with weights, or crash. Glue things into it.", 85,
                  [box(34, 0.25, 21, [0, 1.6, 0], KRAFT), box(34, 3, 0.25, [0, 3.0, 10.4], KRAFT), box(34, 3, 0.25, [0, 3.0, -10.4], KRAFT), box(0.25, 3, 21, [16.9, 3.0, 0], KRAFT), box(0.25, 3, 21, [-16.9, 3.0, 0], KRAFT),
                   cyl(0.32, 22, [12, 1.5, 0], '#e74c3c', rot=[90, 0, 0], collide=False), cyl(0.32, 22, [-12, 1.5, 0], '#e74c3c', rot=[90, 0, 0], collide=False)], KRAFT, moving=cart_wheels))
parts.append(part("spinning-disc", "Spinning disc stand", "A CD spinning flat on a skewer in a straw sleeve, on a wooden base (the disc 16 g). Grab its edge and fling it round; glue washers, nuts or coins on it (at the rim they make it much harder to start and stop than at the middle) and compare.", 120,
                  [box(10, 1.5, 10, [0, 0.75, 0], WOOD), cyl(0.35, 5, [0, 4, 0], '#e74c3c')], WOOD,
                  moving=[{"id": "disc", "mass": 16, "shape": [cyl(6, 0.12, [0, 6.8, 0], '#dfe6ee', grip=0.4), cyl(2.2, 0.125, [0, 6.8, 0], '#b8c4d0', collide=False), cyl(0.15, 3, [0, 6.0, 0], '#e0c48c', collide=False)],
                           "joint": {"type": "turn", "at": [0, 6.5, 0], "axis": [0, 1, 0], "motor": "free", "torque": 0.002}}]))

lib = {
    "format": "bench-library", "formatVersion": 1,
    "id": "household-lab", "name": "Household physics lab", "version": "1.1.0", "author": "Bench Workshop", "owner": "codeopen0-cpu",
    "description": "Everyday things for physics experiments, at their real sizes and weights: boxes and tubes, marbles, ping pong balls, a toy car, a hollow can and a solid cylinder, sticks, clips, washers, nuts and coins, pendulum weights, CDs and jar lids, track liners that slip or grip (wax paper, foil, tape, felt), a stopwatch, and the stands, frames, ramps, curved tracks, straw-sleeve axles and carts to build with. Strings are the app's own: select a part, Rubber band..., then make it Cotton string, Yarn or Fishing line. The steel things (paper and binder clips, washers, nuts, the jar lid, the cup hook and the anchor) are magnetic: the app's magnets (Magnets, in the parts list) pick them up.",
    "category": "Physics lab", "needsApp": "0.17.8", "code": "device.js",
    "parts": parts,
    "examples": [
        {"name": "Pendulum and stopwatch", "description": "A 50 g weight on a 30 cm cotton string, swinging from the frame's hook. Press Run, then time 10 swings with the stopwatch (Start, then Lap at each return). A pendulum's swing depends on its length, not its weight: swap the bob and see.", "file": "examples/pendulum.bench"},
        {"name": "Track liners: what slides farthest", "description": "Three ramps at the same slope, lined with wax paper, foil and felt, each with the same wooden block at the top. Press Run: one slides off, one creeps, one stays.", "file": "examples/liners.bench"},
        {"name": "Rolling race: hollow can vs solid cylinder", "description": "The same size, different insides, side by side at the top of a slope. Press Run: the solid one wins, as it always does, whatever they weigh.", "file": "examples/rolling-race.bench"},
        {"name": "Marbles on the curved track", "description": "A marble and a ping pong ball let go high on a quarter-circle track: they roll down, across, and back up the other way. Press Run.", "file": "examples/curved-track.bench"},
        {"name": "Magnet: what it picks up", "description": "A neodymium block magnet with a paper clip, a washer, a nut, a jar lid and a stack of quarters around it. Press Run: the steel things snap to it; the coins (copper and nickel) don't. Then pick the magnet up with the hand and see what comes along.", "file": "examples/magnet.bench"},
        {"name": "Spinning disc with washers", "description": "A CD on a spinning stand with four washers glued at its rim. Press Run and fling it round by its edge with the hand; then move the washers to the middle and try again.", "file": "examples/spinning-disc.bench"},
        {"name": "Perpetual motion (almost)", "description": "Nothing drives it: a 100 g weight on 32 cm of fishing line, let go 30 degrees out through the frame. Only the air slows it: half its swing goes in about 8 minutes, then less and less as it slows (drag grows with speed), and it is still swinging 3 degrees after an hour. Start the stopwatch and see how long you can wait.", "file": "examples/perpetual.bench"},
    ],
}
with open(os.path.join(H, 'library.json'), 'w', encoding='utf-8') as f:
    json.dump(lib, f, indent=1)
print(f"wrote library.json: {len(parts)} parts")
