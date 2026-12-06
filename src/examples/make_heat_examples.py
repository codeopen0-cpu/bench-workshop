# Writes the heat and liquids examples (run it after changing them: python make_heat_examples.py).
# A part's pos is its own origin: for cups, trays, hot plates and furnaces that is the middle of their
# bottom. A Water part glued in a cup is placed in the cup's body frame (its middle): the cup's floor
# is at -h/2 + wall.
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'registry', 'tools'))
from benchgen import part, bench, save, here

H = here(__file__)

def fill(uid, name, cup, cup_h, wall, at_y, material, h, w, temp=20, form=None, x=0.0, z=0.0):
    """a Water part on a cup's floor (at_y: how far above the floor its bottom is)"""
    params = {"material": material, "temp": temp, "shape": "round", "w": w, "h": h, "d": w}
    if form:
        params["form"] = form
    return part(uid, 'water', name, (x, -cup_h / 2 + wall + at_y, z), parent=(cup, 'body'), params=params)

# --- brass foundry: copper and zinc powder in a crucible in a hot furnace, and a steel ingot mould
CRU_H, CRU_T = 10, 0.5
FLOOR = 3  # the furnace's floor
parts = [
    part('furnace', 'furnace', 'Furnace', (0, 0, 0), params={"set": 1150, "power": 3000, "hot": True, "r": 6, "depth": 14}),
    part('crucible', 'cup', 'Crucible', (0, FLOOR + 0.02, 0), params={"dia": 9, "h": CRU_H, "t": CRU_T, "material": "graphite", "color": "#3a3a3a"}),
    # 65 g of copper to 35 g of zinc makes yellow brass (by the powders' bulk densities, 4.5 and 3.5)
    fill('cu', 'Copper powder', 'crucible', CRU_H, CRU_T, 0.02, 'copper', 1.6, 7.2, form='powder'),
    fill('zn', 'Zinc powder', 'crucible', CRU_H, CRU_T, 1.65, 'zinc', 1.1, 7.2, form='powder'),
    part('mould', 'tray', 'Ingot mould', (18, 0, 0), params={"w": 10, "d": 4, "h": 3, "t": 0.5, "material": "steel", "color": "#7d8590"}),
]
save(H, 'brass-foundry.bench', bench('Brass foundry', parts, [], {}, heatTime=30))

# --- kettle: a steel pot of water on a hot plate
POT_H, POT_T = 9, 0.3
parts = [
    part('plate', 'hotplate', 'Hot plate', (0, 0, 0), params={"set": 400, "power": 1500, "hot": True, "dia": 15}),
    part('pot', 'cup', 'Pot', (0, 7.2, 0), params={"dia": 11, "h": POT_H, "t": POT_T, "material": "steel", "color": "#b8bcc4"}),
    fill('water', 'Water', 'pot', POT_H, POT_T, 0.02, 'water', 3.2, 9.8),
]
save(H, 'kettle.bench', bench('Boiling water', parts, [], {}, heatTime=10))

# --- layers: mercury and water poured in on top of oil, in a glass; they sort themselves out
GL_H, GL_T = 13, 0.25
parts = [
    part('glass', 'cup', 'Glass', (0, 0, 0), params={"dia": 7, "h": GL_H, "t": GL_T, "material": "glass", "color": "#dfe9f2"}),
    fill('oil', 'Cooking oil', 'glass', GL_H, GL_T, 0.02, 'oil', 2.8, 6.2),
    fill('water', 'Water', 'glass', GL_H, GL_T, 3.0, 'water', 2.8, 6.2),
    fill('hg', 'Mercury', 'glass', GL_H, GL_T, 6.0, 'mercury', 0.8, 6.2),
]
save(H, 'liquid-layers.bench', bench('Oil, water and mercury', parts, [], {}))

# --- glass: sand, soda ash and lime in a crucible in a furnace at 1400 C
parts = [
    part('furnace', 'furnace', 'Furnace', (0, 0, 0), params={"set": 1400, "power": 5000, "hot": True, "r": 6, "depth": 14}),
    part('crucible', 'cup', 'Crucible', (0, FLOOR + 0.02, 0), params={"dia": 9, "h": CRU_H, "t": CRU_T, "material": "graphite", "color": "#3a3a3a"}),
    fill('sand', 'Sand', 'crucible', CRU_H, CRU_T, 0.02, 'sand', 1.8, 7, form='powder'),
    fill('soda', 'Soda ash', 'crucible', CRU_H, CRU_T, 1.9, 'soda', 0.6, 7, form='powder'),
    fill('lime', 'Lime', 'crucible', CRU_H, CRU_T, 2.6, 'lime', 0.3, 7, form='powder'),
    part('mould', 'tray', 'Mould', (18, 0, 0), params={"w": 8, "d": 8, "h": 2, "t": 0.5, "material": "steel", "color": "#7d8590"}),
]
save(H, 'glass-furnace.bench', bench('Glass from sand', parts, [], {}, heatTime=30))
