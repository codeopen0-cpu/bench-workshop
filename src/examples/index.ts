// Example projects shipped with the app (Examples menu). A program source "@file" is filled in from
// the file of that name here (so sketches stay readable as files).
import obstacleIno from './obstacle-rover.ino?raw';
import espSwitchIno from './esp32-web-switch.ino?raw';
import espSwitch from './esp32-web-switch.bench?raw';
import wifiRoverIno from './wifi-rover.ino?raw';
import wifiRover from './wifi-rover.bench?raw';
import obstacle from './obstacle-rover.bench?raw';
import rover from './rover.bench?raw';
import rp2040Modules from './rp2040-modules.bench?raw';
import servoArm from './servo-arm.bench?raw';
import servoArmIno from './servo-arm.ino?raw';
import mpyServo from './micropython-servo.bench?raw';
import mpyServoPy from './micropython-servo.py?raw';
import r4Matrix from './r4-led-matrix.bench?raw';
import r4MatrixIno from './r4-led-matrix.ino?raw';
import bleFace from './ble-face.bench?raw';
import bleFaceIno from './ble-face.ino?raw';
import i2sSpeaker from './i2s-speaker.bench?raw';
import i2sSpeakerIno from './i2s-speaker.ino?raw';
import springClock from './spring-clock.bench?raw';
import springyThings from './springy-things.bench?raw';
import mechanicalClock from './mechanical-clock.bench?raw';
import cupBalancer from './cup-balancer.bench?raw';
import cupBalancerIno from './cup-balancer.ino?raw';
import brassFoundry from './brass-foundry.bench?raw';
import kettle from './kettle.bench?raw';
import liquidLayers from './liquid-layers.bench?raw';
import glassFurnace from './glass-furnace.bench?raw';
import dryIceBox from './dry-ice-box.bench?raw';
import ammoniaSmoke from './ammonia-smoke.bench?raw';
import iodineCrystals from './iodine-crystals.bench?raw';
import liquidNitrogen from './liquid-nitrogen.bench?raw';
import bakingSoda from './baking-soda-vinegar.bench?raw';
import dryIceFoam from './dry-ice-foam.bench?raw';
import cannon from './cannon.bench?raw';
import propCart from './prop-cart.bench?raw';
import propCartIno from './prop-cart.ino?raw';

const FILES: Record<string, string> = {
  'obstacle-rover.ino': obstacleIno, 'esp32-web-switch.ino': espSwitchIno, 'wifi-rover.ino': wifiRoverIno, 'servo-arm.ino': servoArmIno, 'micropython-servo.py': mpyServoPy,
  'r4-led-matrix.ino': r4MatrixIno, 'ble-face.ino': bleFaceIno, 'i2s-speaker.ino': i2sSpeakerIno, 'cup-balancer.ino': cupBalancerIno, 'prop-cart.ino': propCartIno,
};

function withFiles(text: string) {
  const p = JSON.parse(text);
  for (const prog of Object.values<any>(p.programs ?? {}))
    if (typeof prog.source === 'string' && prog.source.startsWith('@')) prog.source = FILES[prog.source.slice(1)] ?? '';
  return JSON.stringify(p);
}

export const EXAMPLES: { name: string; description: string; text: string }[] = [
  { name: 'Obstacle-avoiding rover', description: 'An Arduino sketch drives two motors through a DRV8833 and steers away from the wall using an HC-SR04. Press Run.', text: withFiles(obstacle) },
  { name: 'Two-wheel rover', description: 'Two gear motors, wheels, a ball caster. Run it and drive the motors by hand (one is mirrored: opposite power = straight).', text: rover },
  { name: 'RP2040 and I2C modules', description: 'A real RP2040 program (.uf2) on an emulated chip: it scans its I2C bus, reads the motion sensor and swings the servo through the servo driver. Press Run and open its serial monitor (Program).', text: rp2040Modules },
  { name: 'Wi-Fi remote-control rover', description: 'A two-wheel car driven from a web page: an ESP32 and an L298N motor driver. Press Run, then select the ESP32 in the run panel and press "Open its web page". The sketch lists every wire.', text: withFiles(wifiRover) },
  { name: 'ESP32 web switch', description: 'An ESP32 joins the bench Wi-Fi and serves a web page that switches its LED and shows its knob. Press Run, then select the ESP32 in the run panel and press "Open its web page".', text: withFiles(espSwitch) },
  { name: 'MicroPython servo and button', description: 'Real MicroPython on the emulated RP2040: a button steps a servo through 0, 90 and 180 degrees. Press Run, click the button, and open the Pico\'s program (Program) to see the Python and its serial (with a live >>> prompt when it ends).', text: withFiles(mpyServo) },
  { name: 'Servo arm', description: 'A servo on a stand lifting a steel weight, steered by a knob through a board. Press Run and drag the knob slider in the run panel. Make the weight bigger (or swap in the small SG90) and see when the servo stalls.', text: withFiles(servoArm) },
  { name: 'UNO R4 LED matrix', description: 'The UNO R4 WiFi\'s own 12 x 8 LED matrix: a heart from its gallery, a picture drawn in the sketch, an animation and scrolling text (Arduino_LED_Matrix.h and ArduinoGraphics.h, as on the real board). Press Run.', text: withFiles(r4Matrix) },
  { name: 'Bluetooth face (UNO R4)', description: 'A phone sets the board\'s face over Bluetooth LE (ArduinoBLE). Press Run, then in the run panel "Phone: connect" and write Mood 0, 1 or 2, or send a Message to scroll. The same sketch works with a real phone app (nRF Connect, LightBlue).', text: withFiles(bleFace) },
  { name: 'ESP32 speaker (I2S)', description: 'An ESP32 plays a little tune through a MAX98357A amp and a speaker (ESP_I2S.h). Press Run with the toolbar\'s sound on. The amp\'s status shows how loud it is and the current it takes.', text: withFiles(i2sSpeaker) },
  { name: 'Spring clock', description: 'A wound mainspring drives the escape wheel; a 24.8 cm pendulum lets it on half a tooth each swing, so its seconds hand steps once a second. Press Run. Select the mainspring in the run panel to wind it (or let it down and watch the clock stop); the escapement\'s status shows the beat.', text: springClock },
  { name: 'Springs, bands and bendy things', description: 'A weight bouncing on a rubber band, another on a coil spring, and a steel ruler bending under a weight at its tip, each as stiff as its material and size make it. Press Run and watch them settle; the coil spring\'s status shows its length and force. Grab the weights with the hand to pull them about, or pull the band past 8 times its length and it snaps.', text: springyThings },
  { name: 'Mechanical clock (4-day)', description: 'A whole clock movement, wound for about three and a half days: a mainspring barrel (its hour hand turns once in 12 hours) drives the minute arbor (once an hour), the third arbor, and the 60-tooth escape wheel (its seconds hand turns once a minute), let on half a tooth each swing of a 24.8 cm pendulum. Press Run. The mainspring\'s status shows how many turns are left; below about one turn the push is too weak and it stops.', text: mechanicalClock },
  { name: 'Cup-balancing platform (water)', description: 'A clear plate on two servos keeps a red cup of water level and in the middle: a colour camera under the plate sees the cup through it. Press Run, then push the cup off the middle with the hand and watch the plate nudge it back (a cup slides rather than rolls, so it goes in small steps, and the water sloshes). The pouring hand in the Water menu (P) pours more in while it runs.', text: withFiles(cupBalancer) },
  { name: 'Brass foundry (heat)', description: 'Copper and zinc powder in a clay-graphite crucible, in a furnace already at 1150 C. Press Run: the zinc melts first, the copper dissolves into it, and in a few seconds it is all liquid brass (the Water menu (P) lists what there is and how hot). Then grab the crucible with the hand, carry it over the steel mould and tip it to pour; wait for the brass to freeze through, and pick up your ingot. Heat runs 30x faster than real on this bench (Water menu: Heat flows). Leave it too long and the zinc boils away, as it does.', text: brassFoundry },
  { name: 'Boiling water (heat)', description: 'A steel pot of water on a hot plate at 400 C. Press Run: the water at the bottom gets to 100 C first and boils into steam, and the pot boils dry in about six minutes (36 seconds here: heat runs 10x faster on this bench). Turn on Heat view in the Water menu (P) to see how hot each drop is.', text: kettle },
  { name: 'Oil, water and mercury', description: 'A glass with cooking oil at the bottom, water on it and mercury on top, the wrong way up. Press Run: the heavy mercury sinks through, the light oil rises, and in a couple of seconds they lie in order of how dense they are. They stay apart. Pour in more with the hand (Water menu, P: pick what it pours).', text: liquidLayers },
  { name: 'Glass from sand (heat)', description: 'Sand, soda ash and lime in a crucible in a furnace at 1400 C. Press Run: the soda ash melts and the sand and lime dissolve into it, making soda-lime glass, the stuff of bottles and windows (the Water menu, P, shows it changing). Grab the crucible with the hand and pour the glass into the mould. Heat runs 30x faster on this bench.', text: glassFurnace },
  { name: 'Dry ice in a sealed box (gas)', description: 'A lump of dry ice falls into warm water inside a clear box with its lid latched shut. Press Run: it fizzes into a cold fog, the carbon dioxide fills the box, the gauge climbs, and at 25 kPa over the air outside the latches give and the lid pops off. Select the box in the run panel to read its pressure.', text: dryIceBox },
  { name: 'White smoke from two liquids (gas)', description: 'Strong ammonia in one dish and hydrochloric acid in the other, in a closed box. Neither fume can be seen, but where they meet in the air they make ammonium chloride: a white smoke that hangs in the middle and settles as a white dust on the walls. Press Run and watch the middle of the box.', text: ammoniaSmoke },
  { name: 'Iodine crystals (heat, gas)', description: 'Dark iodine in a dish on a hot plate, in a clear box. Press Run: violet vapour comes off it long before it melts, fills the box, and grows back into dark crystals on the cool walls and lid. Heat runs 30x faster here.', text: iodineCrystals },
  { name: 'Liquid nitrogen (gas)', description: 'A thin cup of liquid nitrogen at -196 C. Press Run: on the warm cup it rides a film of its own gas and boils gently; once the cup is cold it boils hard. Its gas is cold and heavy and pours out over the rim in a low fog. Grab the cup with the hand and pour it on the steel block.', text: liquidNitrogen },
  { name: 'Baking soda and vinegar (gas)', description: 'A spoon of baking soda drops into vinegar, in a sealed box. Press Run: it fizzes as the acid turns it into sodium acetate, water and carbon dioxide; the bubbles come up faster than they burst, so a foam climbs out of the glass and runs down it, and collapses in a few seconds. The gauge shows the gas filling the box (about 2 g of it, from 5 percent vinegar). Water menu (P) lists what there is.', text: bakingSoda },
  { name: 'Dry ice in soapy water (gas)', description: 'A lump of dry ice dropped into warm water with a squirt of dish soap. Press Run: the soap makes its bubbles last, so they heap up as a foam full of cold fog, spill over the rim and pile round the glass for most of a minute. Without the soap (delete it), the same bubbles burst at the top.', text: dryIceFoam },
  { name: 'Black powder cannon (gas, burning)', description: 'A steel barrel on a fixed stand with a pinch of black powder at its closed end, an igniter in the powder and a steel ball on top. Press Run: the igniter fires after 2 s (or press its Fire button). The powder burns to hot gas, which is shut in behind the ball and throws it out at about 40 m/s, then blows out after it as white smoke. The ball knocks over the tower. Any closed space works the same way: gas shut in a box or a cup with a lid pushes on what holds it in.', text: cannon },
  { name: 'Propeller cart (thruster)', description: 'A drone motor with a 5 inch propeller pulls a cart on four ball casters: a 4S LiPo powers an ESC, and a board sends it servo pulses set by a knob. Press Run: the ESC arms (2 s of a low signal, as a real one needs), then the cart sets off towards the wall. Turn the knob in the run panel for more thrust (0 stops it); select the ESC or the motor to see its rpm, thrust and current. Move the battery off to one side and the cart turns: the pull no longer goes through its middle.', text: withFiles(propCart) },
];
