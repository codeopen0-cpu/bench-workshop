# Writes the gas examples (run it after changing them: python make_gas_examples.py).
# A part's pos is its own origin: for cups, hot plates and the sealed chamber that is the middle of
# their bottom. A Water part glued in a cup is placed in the cup's body frame (its middle): the cup's
# floor is at -h/2 + wall. The chamber's floor is t thick, so what stands in it goes at y = t.
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'registry', 'tools'))
from benchgen import part, bench, save, here

H = here(__file__)
T = 0.5  # the chamber's walls and floor

def fill(uid, name, cup, cup_h, wall, at_y, material, h, w, temp=20, form=None, x=0.0, z=0.0):
    """a Water part on a cup's floor (at_y: how far above the floor its bottom is)"""
    params = {"material": material, "temp": temp, "shape": "round", "w": w, "h": h, "d": w}
    if form:
        params["form"] = form
    return part(uid, 'water', name, (x, -cup_h / 2 + wall + at_y, z), parent=(cup, 'body'), params=params)

def chamber(w, h, d, burst, colour='#cfe6f5'):
    return part('box', 'chamber', 'Sealed chamber', (0, 0, 0), params={"w": w, "h": h, "d": d, "t": T, "material": "acrylic", "lid": True, "burst": burst, "color": colour})

# --- dry ice in warm water, in a sealed box: it fizzes into a fog, the pressure climbs and the lid pops
BK_H, BK_T = 8, 0.25
parts = [
    chamber(16, 14, 14, 25),
    part('beaker', 'cup', 'Beaker', (0, T + 0.02, 0), params={"dia": 8, "h": BK_H, "t": BK_T, "material": "glass", "color": "#dfe9f2"}),
    fill('water', 'Warm water', 'beaker', BK_H, BK_T, 0.02, 'water', 3.5, 7.4, temp=45),
    fill('ice', 'Dry ice', 'beaker', BK_H, BK_T, 4.2, 'co2', 1.6, 3.2, temp=-79),
]
save(H, 'dry-ice-box.bench', bench('Dry ice in a sealed box', parts, [], {}, heatTime=1))

# --- ammonia and hydrochloric acid in two dishes in a closed box: their fumes meet as white smoke
DS_H, DS_T = 1.6, 0.2
parts = [
    chamber(26, 12, 12, 40),
    part('dishA', 'cup', 'Dish (ammonia)', (-8, T + 0.02, 0), params={"dia": 6, "h": DS_H, "t": DS_T, "material": "glass", "color": "#dfe9f2"}),
    fill('nh3', 'Ammonia solution', 'dishA', DS_H, DS_T, 0.02, 'ammonia-water', 0.8, 5.2),
    part('dishB', 'cup', 'Dish (hydrochloric acid)', (8, T + 0.02, 0), params={"dia": 6, "h": DS_H, "t": DS_T, "material": "glass", "color": "#dfe9f2"}),
    fill('hcl', 'Hydrochloric acid', 'dishB', DS_H, DS_T, 0.02, 'hydrochloric', 0.8, 5.2),
]
save(H, 'ammonia-smoke.bench', bench('White smoke from two liquids', parts, [], {}, heatTime=1))

# --- iodine on a hot plate in a box: violet vapour, and crystals growing back on the cool walls
DI_H, DI_T = 1.5, 0.2
parts = [
    chamber(22, 18, 22, 60),
    part('plate', 'hotplate', 'Hot plate', (0, T + 0.1, 0), params={"set": 160, "power": 600, "hot": True, "dia": 12}),
    part('dish', 'cup', 'Dish', (0, 4.2, 0), parent=('plate', 'body'), params={"dia": 7, "h": DI_H, "t": DI_T, "material": "glass", "color": "#dfe9f2"}),
    fill('iodine', 'Iodine', 'dish', DI_H, DI_T, 0.02, 'iodine', 0.6, 5, form='powder'),
]
save(H, 'iodine-crystals.bench', bench('Iodine crystals', parts, [], {}, heatTime=30))

# --- liquid nitrogen in a thin cup: it boils on a film of its own gas, and the cold gas pours out low
LC_H, LC_T = 8, 0.15
parts = [
    part('cup', 'cup', 'Thin cup', (0, 0, 0), params={"dia": 8, "h": LC_H, "t": LC_T, "material": "acrylic", "color": "#dfe9f2"}),
    fill('ln2', 'Liquid nitrogen', 'cup', LC_H, LC_T, 0.02, 'nitrogen', 4, 7, temp=-200),
    part('block', 'block', 'Steel block', (14, 0, 0), params={"w": 6, "h": 3, "d": 6, "material": "steel", "color": "#7d8590"}),
]
save(H, 'liquid-nitrogen.bench', bench('Liquid nitrogen', parts, [], {}, heatTime=1))

# --- baking soda dropped into vinegar, in a sealed box: it fizzes, and the gauge shows the CO2
VC_H, VC_T = 10, 0.2
parts = [
    chamber(20, 22, 20, 30),
    part('cup', 'cup', 'Glass', (0, T + 0.02, 0), params={"dia": 7, "h": VC_H, "t": VC_T, "material": "glass", "color": "#dfe9f2"}),
    fill('vinegar', 'Vinegar', 'cup', VC_H, VC_T, 0.02, 'vinegar', 3, 6),
    fill('soda', 'Baking soda', 'cup', VC_H, VC_T, 6, 'bicarb', 1.5, 3, form='powder'),
]
save(H, 'baking-soda-vinegar.bench', bench('Baking soda and vinegar', parts, [], {}, heatTime=1))

# --- dry ice in warm soapy water: the fog-filled bubbles last as foam that heaps up and spills over
SB_H, SB_T = 8, 0.25
parts = [
    part('beaker', 'cup', 'Beaker', (0, 0, 0), params={"dia": 8, "h": SB_H, "t": SB_T, "material": "glass", "color": "#dfe9f2"}),
    fill('water', 'Warm water', 'beaker', SB_H, SB_T, 0.02, 'water', 3, 7.4, temp=40),
    fill('soap', 'Dish soap', 'beaker', SB_H, SB_T, 3.1, 'soap', 0.3, 3),
    fill('ice', 'Dry ice', 'beaker', SB_H, SB_T, 4.2, 'co2', 1.5, 3, temp=-79),
]
save(H, 'dry-ice-foam.bench', bench('Dry ice in soapy water', parts, [], {}, heatTime=1))
