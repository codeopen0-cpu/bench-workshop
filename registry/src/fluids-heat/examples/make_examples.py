import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'tools'))
from benchgen import *
H = here(__file__)
LIB = [{"id": "fluids-heat", "name": "Fluids and heat", "version": "1.0.0"}]
DOWN = (0, 0, -0.7071068, 0.7071068)  # turned so its +x points down

# --- thermostat: a steel cup of water, a heater cartridge on its floor, a thermocouple probe dipped in
parts = [
    part('board', 'maker-board', 'Board', (-14, 0, 6), params={"usb": True}),
    part('psu', 'bench-supply', 'Supply (12 V)', (-14, 0, -10), params={"volts": 12, "amps": 5}),
    part('fet', 'fluids-heat/mosfet', 'Heater switch', (-6, 0, -4)),
    part('cup', 'cup', 'Cup', (0, 0, 0), params={"dia": 7, "h": 8, "t": 0.25, "material": "steel", "color": "#b8bcc4"}),
    part('water', 'water', 'Water', (-0.4, -2.9, 0), parent=('cup', 'body'), params={"material": "water", "temp": 20, "shape": "round", "w": 4.8, "h": 5.5, "d": 4.8}),
    part('heater', 'fluids-heat/heater40', 'Heater', (0.5, -3.75, -1.5), parent=('cup', 'body')),
    part('probe', 'fluids-heat/thermo', 'Thermocouple', (2.3, 14.3, 0), DOWN, pinned=True),
]
ws = wires([
    ('psu.+', 'fet.VIN+', R), ('psu.-', 'fet.VIN-', K),
    ('fet.OUT+', 'heater.+', R, 30), ('fet.OUT-', 'heater.-', K, 30),
    ('board.GP15', 'fet.TRIG', Y), ('board.GND', 'fet.GND', K),
    ('board.3V3', 'probe.VIN', R, 40), ('board.GND2', 'probe.GND', K, 40), ('board.A0', 'probe.OUT', G, 40),
])
save(H, 'thermostat.bench', bench('Thermostat: hold water at 60 C', parts, ws, {"board": source(H, 'thermostat.ino')}, libraries=LIB, heatTime=30))

# --- fill: a valve over a flow sensor over a tank with a float switch in it
parts = [
    part('nano', 'arduino-nano', 'Board', (-14, 0, 6), params={"usb": True}),
    part('psu', 'bench-supply', 'Supply (12 V)', (-14, 0, -10), params={"volts": 12, "amps": 2}),
    part('fet', 'fluids-heat/mosfet', 'Valve switch', (-6, 0, -4)),
    part('tank', 'cup', 'Tank', (0, 0, 0), params={"dia": 9, "h": 8, "t": 0.3, "material": "plastic", "color": "#9fc7e8"}),
    part('float', 'fluids-heat/float', 'Float switch', (2.5, 3.0, 0), pinned=True),
    part('flow', 'fluids-heat/flow', 'Flow sensor', (0, 11, 0), pinned=True),
    part('valve', 'fluids-heat/valve12', 'Water valve', (0, 18.2, 0), pinned=True, params={"flow": 30, "temp": 20}),
]
ws = wires([
    ('psu.+', 'fet.VIN+', R), ('psu.-', 'fet.VIN-', K),
    ('fet.OUT+', 'valve.+', R, 40), ('fet.OUT-', 'valve.-', K, 40),
    ('nano.D4', 'fet.TRIG', Y), ('nano.GND', 'fet.GND', K),
    ('nano.D5', 'float.A', B, 30), ('nano.GND2', 'float.B', K, 30),
    ('nano.5V', 'flow.VCC', R, 30), ('nano.GND', 'flow.GND', K, 30), ('nano.D2', 'flow.OUT', Y, 30),
])
save(H, 'fill.bench', bench('Fill to the float', parts, ws, {"nano": source(H, 'fill.ino')}, libraries=LIB))
