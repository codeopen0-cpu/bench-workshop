# Writes cup-balancer.bench (run it after changing the layout or the sketch: python make_cup_balancer.py)
# Parts are laid out by where they should be in the world; each is stored relative to the body it is
# glued to, as the bench keeps them.
import json, math, os
here = os.path.dirname(os.path.abspath(__file__))

def qmul(a, b):
    ax, ay, az, aw = a; bx, by, bz, bw = b
    return (aw*bx + ax*bw + ay*bz - az*by, aw*by - ax*bz + ay*bw + az*bx, aw*bz + ax*by - ay*bx + az*bw, aw*bw - ax*bx - ay*by - az*bz)
def qinv(q): return (-q[0], -q[1], -q[2], q[3])
def qrot(q, v):
    p = qmul(qmul(q, (v[0], v[1], v[2], 0)), qinv(q))
    return (p[0], p[1], p[2])
def qaxis(ax, deg):
    h = math.radians(deg) / 2
    return (ax[0]*math.sin(h), ax[1]*math.sin(h), ax[2]*math.sin(h), math.cos(h))
I = (0, 0, 0, 1)
add = lambda a, b: tuple(x + y for x, y in zip(a, b))
sub = lambda a, b: tuple(x - y for x, y in zip(a, b))

parts, world, bodyframe = [], {}, {}

def place(uid, type_, name, pos, rot=I, parent=None, params=None, pinned=False, bodies=None):
    """pos/rot: where the part's own origin is in the world. bodies: {name: (pos, rot)} in the part's frame."""
    world[uid] = (pos, rot)
    bodyframe[uid] = bodies or {}
    rel_p, rel_q, par = pos, rot, None
    if parent:
        pu, pb = parent
        ppos, prot = world[pu]
        bpos, brot = bodyframe[pu][pb]
        # the parent body in the world
        wpos = add(ppos, qrot(prot, bpos)); wrot = qmul(prot, brot)
        rel_q = qmul(qinv(wrot), rot)
        rel_p = qrot(qinv(wrot), sub(pos, wpos))
        par = {"uid": pu, "body": pb}
    p = {"uid": uid, "type": type_, "name": name, "params": params or {}, "parent": par,
         "pos": [round(v, 4) for v in rel_p], "rot": [round(v, 6) for v in rel_q]}
    if pinned: p["pinned"] = True
    parts.append(p)

def block(uid, name, lo, hi, parent, material='wood', color='#c98a4b', type_='block'):
    """a block filling the world box lo..hi (not turned)"""
    w, h, d = (hi[0]-lo[0], hi[1]-lo[1], hi[2]-lo[2])
    place(uid, type_, name, ((lo[0]+hi[0])/2, lo[1], (lo[2]+hi[2])/2), I, parent,
          {"w": round(w, 3), "h": round(h, 3), "d": round(d, 3), "material": material, "flex": "rigid", "color": color},
          bodies={"body": ((0, h/2, 0), I)})

def block_on(uid, name, lo, hi, out, parent, material='wood', color='#c98a4b', type_='block'):
    """a block filling the world box lo..hi, its base (where it is glued) on the side facing away
    from `out` (+x, -x, +z...): turned so its own +y points `out`"""
    ax = 'xyz'.index(out[1]); sgn = 1 if out[0] == '+' else -1
    size = [hi[i] - lo[i] for i in range(3)]
    c = [(lo[i] + hi[i]) / 2 for i in range(3)]
    base = list(c); base[ax] = lo[ax] if sgn > 0 else hi[ax]
    if ax == 0: q = qaxis((0, 0, 1), -90 * sgn); w, h, d = size[1], size[0], size[2]
    elif ax == 2: q = qaxis((1, 0, 0), 90 * sgn); w, h, d = size[0], size[2], size[1]
    else: q = I if sgn > 0 else qaxis((1, 0, 0), 180); w, h, d = size
    place(uid, type_, name, tuple(base), q, parent,
          {"w": round(w, 3), "h": round(h, 3), "d": round(d, 3), "material": material, "flex": "rigid", "color": color},
          bodies={"body": ((0, h/2, 0), I)})

# the MG996R: its horn's middle, in its own frame (case bottom at the origin, shaft up +y)
MG_SHAFT_X, MG_TOP = 1.0, 3.78 + 0.5
MG_HORN_T = max(0.15, 1.97 * 0.12)
MG_BODIES = {"case": ((0, 0, 0), I), "horn": ((MG_SHAFT_X, MG_TOP + MG_HORN_T/2, 0), I)}

# base and the post servo A stands out from
AX = -14.5                       # the post's face servo A is fixed to
XH = AX + MG_TOP + MG_HORN_T     # servo A's horn face
place('base', 'block', 'Base', (0, 0, 0), I, None, {"w": 40, "h": 1, "d": 40, "material": "wood", "flex": "rigid", "color": "#c98a4b"}, pinned=True, bodies={"body": ((0, 0.5, 0), I)})
block('post', 'Post', (AX - 3, 1, -1.5), (AX, 15, 1.5), ('base', 'body'))
# servo A: on the post's side, shaft along +x at y = 13 (tilts about the left-right axis)
SA = qaxis((0, 0, 1), -90)
place('servoA', 'servo-mg996r', 'Servo A (tilts front / back)', (AX, 14, 0), SA, ('post', 'body'), {"start": 0}, bodies=MG_BODIES)
# the bracket on its horn, round behind the plate to servo B
# (screwed to the whole horn: over its hub and its arm, which points down)
block_on('arm1', 'Bracket', (XH, 10.3, -14.0), (XH + 0.6, 13.8, 0.8), '+x', ('servoA', 'horn'), 'aluminium', '#b0b6c2')
block_on('arm2', 'Bracket 2', (XH + 0.6, 11.4, -14.0), (2.0, 14.0, -12.78), '+x', ('arm1', 'body'), 'aluminium', '#b0b6c2')
# servo B: on the bracket, shaft along +z through x = 0, y = 13 (tilts about the front-back axis)
SB = qaxis((1, 0, 0), 90)
place('servoB', 'servo-mg996r', 'Servo B (tilts left / right)', (-1, 13, -12.78), SB, ('arm2', 'body'), {"start": 0}, bodies=MG_BODIES)
# its horn holds the clear plate by an arm under the plate's back edge
# (over the horn's hub and its arm, which points to +x)
ZH = -12.78 + MG_TOP + MG_HORN_T
block_on('arm3', 'Plate arm', (-1, 12.2, ZH), (2.8, 14.8, -6.6), '+z', ('servoB', 'horn'), 'aluminium', '#b0b6c2')
block('plate', 'Clear plate', (-8, 14.8, -8), (8, 15.2, 8), ('arm3', 'body'), 'acrylic', '#dff3ff', 'plate')
# the camera under it, looking up through it (its lens is its +x: turned to point up)
block('stand', 'Camera stand', (-1.2, 1, -1.6), (1.8, 2.05, 1.6), ('base', 'body'), 'wood', '#8a5a2b')
CQ = qaxis((0, 0, 1), 90)
eye = (0, 3.6, 0)
place('camera', 'color-camera/blobcam', 'Camera (looks up)', sub(eye, qrot(CQ, (1.05, 1.6, 0))), CQ, ('stand', 'body'), {"addr": "84"}, bodies={})
# the cup (free: not glued) and the water in it
place('cup', 'cup', 'Red cup', (0, 15.2, 0), I, None, {"dia": 7, "h": 8, "t": 0.25, "material": "plastic", "color": "#e01c1c"}, bodies={"body": ((0, 4, 0), I)})
place('water', 'water', 'Water', (0, 15.45, 0), I, ('cup', 'body'), {"shape": "round", "w": 6, "h": 4, "d": 6}, bodies={"body": ((0, 2, 0), I)})
# the board and the servos' battery
place('board', 'maker-board', 'Board', (-8, 1, 13), I, ('base', 'body'), {"usb": True}, bodies={"body": ((0, 0, 0), I)})
place('battery', 'battery-4aa', 'Servo battery (4x AA)', (8, 1, 13), I, ('base', 'body'), {"count": "4", "cells": "alkaline", "charge": 100}, bodies={"body": ((0, 0, 0), I)})

R, K, O, Y, B, G = '#e04848', '#2b2d33', '#f08c2a', '#e8c547', '#4a90e2', '#3cb371'
pairs = [
    ('battery.+', 'servoA.V+', R), ('battery.-', 'servoA.GND', K),
    ('battery.+', 'servoB.V+', R), ('battery.-', 'servoB.GND', K),
    ('battery.-', 'board.GND2', K),
    ('board.GP15', 'servoA.SIG', O), ('board.GP14', 'servoB.SIG', O),
    ('board.3V3', 'camera.VCC', R), ('board.GND', 'camera.GND', K),
    ('board.SDA', 'camera.SDA', B), ('board.SCL', 'camera.SCL', Y),
]
wires = []
for i, (a, b, c) in enumerate(pairs):
    au, ap = a.split('.', 1); bu, bp = b.split('.', 1)
    wires.append({"id": f"w{i+1}", "a": {"uid": au, "pin": ap}, "b": {"uid": bu, "pin": bp}, "color": c})

proj = {
    "format": "bench-workshop", "version": 1, "name": "Cup-balancing platform",
    "libraries": [{"id": "color-camera", "name": "Colour-tracking camera", "version": "1.0.0"}],
    "parts": parts, "wires": wires,
    "programs": {"board": {"lang": "arduino", "source": "@cup-balancer.ino"}},
    "boards": [],
}
with open(os.path.join(here, 'cup-balancer.bench'), 'w', encoding='utf-8') as f:
    json.dump(proj, f, indent=1)
print('wrote cup-balancer.bench:', len(parts), 'parts,', len(wires), 'wires')
