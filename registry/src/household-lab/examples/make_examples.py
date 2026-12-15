# Writes the household lab's example benches (run: python make_examples.py).
import math, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'tools'))
from benchgen import part, bench, here, save

L = 'household-lab/'
D = here(__file__)


def qz(deg):  # turned about z
    a = math.radians(deg) / 2
    return (0, 0, round(math.sin(a), 7), round(math.cos(a), 7))


def qmul(a, b):
    ax, ay, az, aw = a; bx, by, bz, bw = b
    return (round(aw * bx + ax * bw + ay * bz - az * by, 7), round(aw * by - ax * bz + ay * bw + az * bx, 7),
            round(aw * bz + ax * by - ay * bx + az * bw, 7), round(aw * bw - ax * bx - ay * by - az * bz, 7))


def on_slope(base, deg, x, y, z=0):
    """a point on something tilted `deg` about z at `base`: its local (x, y, z) in the world"""
    a = math.radians(deg)
    return (round(base[0] + x * math.cos(a) - y * math.sin(a), 4), round(base[1] + x * math.sin(a) + y * math.cos(a), 4), round(base[2] + z, 4))


def band(id_, a, b, rest, kind=None):
    x = {"id": id_, "a": {"uid": a[0], "body": a[1], "at": list(a[2])}, "b": {"uid": b[0], "body": b[1], "at": list(b[2])}, "rest": rest, "width": 1.5, "thick": 0.8}
    if kind: x["kind"] = kind
    return x


# 1. a pendulum: a 50 g weight on 30 cm of cotton string from the frame's hook, let go 10 degrees out
hook = (0, 40.3, 0)
L0, a0 = 30, math.radians(10)
eye = (hook[0] + L0 * math.sin(a0), hook[1] - L0 * math.cos(a0))
h50 = 50 / 8.5 / math.pi
save(D, 'pendulum.bench', bench("Pendulum and stopwatch", [
    part("frame", L + "pendulum-frame", "Pendulum frame", (0, 0, 0), pinned=True),
    part("bob", L + "pendulum-weight-50", "Weight 50 g", (round(eye[0], 3), round(eye[1] - h50 - 0.6, 3), 0)),
    part("watch", L + "stopwatch", "Stopwatch", (24, 0, 8)),
], [], {}, bands=[band("line", ("frame", "body", hook), ("bob", "body", (0, round(h50 + 0.6, 3), 0)), L0, "string")]))

# 2. three ramps at 22 degrees lined with wax paper, foil and felt, a wooden block at the top of each
deg = 22
parts = []
for i, (lid, nm) in enumerate([("liner-wax-paper", "Wax paper"), ("liner-foil", "Foil"), ("liner-felt", "Felt")]):
    z = i * 12
    base = (0, 30 * math.sin(math.radians(deg)) + 0.6, z)
    parts.append(part(f"ramp{i}", L + "straight-ramp", f"Ramp ({nm})", base, rot=qz(deg), pinned=True))
    parts.append(part(f"liner{i}", L + lid, nm, (0, 0.3, 0), parent=(f"ramp{i}", "body")))
    t = 0.15 if lid == "liner-felt" else 0.04
    parts.append(part(f"block{i}", "block", f"Block on {nm.lower()}", on_slope(base, deg, 14, 0.3 + t + 0.01), rot=qz(deg),
                      params={"w": 4, "h": 2, "d": 4, "material": "wood", "flex": "rigid", "color": "#c98a4b"}))
save(D, 'liners.bench', bench("Track liners: what slides farthest", parts, [], {}))

# 3. a hollow can and a solid cylinder side by side at the top of a 12 degree plank
deg = 12
plank = (0, 40 * math.sin(math.radians(deg)) + 0.6, 0)
across = qmul(qz(deg), (0, round(math.sin(math.pi / 4), 7), 0, round(math.cos(math.pi / 4), 7)))  # (their axes across the slope)
save(D, 'rolling-race.bench', bench("Rolling race: hollow can vs solid cylinder", [
    part("plank", "plate", "Plank", plank, rot=qz(deg), pinned=True, params={"w": 80, "h": 1, "d": 30, "material": "wood", "flex": "rigid", "color": "#d8b07a"}),
    part("can", L + "hollow-can", "Empty can", on_slope(plank, deg, 30, 1.02, -7), rot=across),
    part("cyl", L + "wooden-cylinder", "Wooden cylinder", on_slope(plank, deg, 30, 1.02, 7), rot=across),
    # (a wall of two support blocks on their sides at the bottom: they stop there)
    part("stop1", L + "support-block", "Stop", (-48, 0, -10), rot=(0, 0.7071068, 0, 0.7071068), pinned=True),
    part("stop2", L + "support-block", "Stop", (-48, 0, 10), rot=(0, 0.7071068, 0, 0.7071068), pinned=True),
], [], {}))

# 4. two quarter-circle tracks back to back make a half-pipe; a marble and a ping pong ball let go high up
R = 30
def on_curve(th_deg, r, z, mirror=False):
    th = math.radians(th_deg)
    x = R * math.sin(th) - math.sin(th) * r
    y = R - R * math.cos(th) + math.cos(th) * r - r  # (the ball's origin is its bottom)
    return (round(-x if mirror else x, 3), round(y, 3), z)
save(D, 'curved-track.bench', bench("Marbles on the curved track", [
    part("track1", L + "curved-track", "Curved track", (0, 0, 0), pinned=True),
    part("track2", L + "curved-track", "Curved track (back)", (0, 0, 0), rot=(0, 1, 0, 0), pinned=True),
    part("marble", L + "marble", "Marble", on_curve(60, 0.8, 1.6)),
    part("ball", L + "ping-pong-ball", "Ping pong ball", on_curve(45, 2.0, -1.0, mirror=True)),
], [], {}))

# 5. the spinning disc with a washer at each quarter of its rim
top = 6.8 + 0.06
save(D, 'spinning-disc.bench', bench("Spinning disc with washers", [
    part("stand", L + "spinning-disc", "Spinning disc", (0, 0, 0), pinned=True),
] + [part(f"w{i}", L + "washer", f"Washer {i + 1}", (round(4.6 * math.cos(i * math.pi / 2), 3), top, round(4.6 * math.sin(i * math.pi / 2), 3)), parent=("stand", "disc")) for i in range(4)], [], {}))

# 7. "perpetual motion" (almost): the 100 g weight on 32 cm of fishing line, let go 30 degrees out
#    through the frame (along z, between the uprights), tilted along its line so it doesn't wobble
L7, a7 = 32, math.radians(30)
h100 = 100 / 8.5 / math.pi
top7 = h100 + 0.6  # (the line's end on the weight, above its origin)
eye7 = (0, hook[1] - L7 * math.cos(a7), L7 * math.sin(a7))
bob7 = (0, round(eye7[1] - top7 * math.cos(a7), 3), round(eye7[2] + top7 * math.sin(a7), 3))
tilt7 = (round(math.sin(-a7 / 2), 7), 0, 0, round(math.cos(-a7 / 2), 7))
save(D, 'perpetual.bench', bench("Perpetual motion (almost)", [
    part("frame", L + "pendulum-frame", "Pendulum frame", (0, 0, 0), pinned=True),
    part("bob", L + "pendulum-weight-100", "Weight 100 g", bob7, rot=tilt7),
    part("watch", L + "stopwatch", "Stopwatch", (24, 0, 8)),
], [], {}, bands=[band("line", ("frame", "body", hook), ("bob", "body", (0, round(top7, 3), 0)), L7, "fishing")]))

# 6. a block magnet with steel and not-steel things around it
save(D, 'magnet.bench', bench("Magnet: what it picks up", [
    part("mag", "magnet-block", "Block magnet", (0, 0, 0), params={"w": 2, "d": 1, "t": 0.5, "grade": "N42", "north": "out"}),
    part("clip", L + "paper-clip", "Paper clip", (2.4, 0, 0)),
    part("washer", L + "washer", "Washer", (-2.6, 0, 0)),
    part("nut", L + "hex-nut", "Nut", (0, 0, 1.8)),
    part("lid", L + "jar-lid", "Jar lid", (0, 0, -5)),
    part("coins", L + "coin-stack", "Quarters", (0, 0, 3.2)),
], [], {}))
