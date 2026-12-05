// Cup-balancing platform: keeps a cup of water level and in the middle of a clear plate.
// A colour camera under the plate looks up through it and finds the red cup; two servos tilt the
// plate (servo A front / back, servo B left / right). While the cup is in the middle the plate is
// held level. Push the cup off the middle with the hand (or pour water in from one side with the
// pouring hand in the Water menu) and the plate tilts to slide it back, then levels out again.
//
// A cup is not a ball: it does not roll, it slides, and only once the plate is steeper than its
// grip (about 12 degrees on polished acrylic); once sliding, a little less keeps it going. So the
// plate inches it back:
//   - the cup sits still off the middle: tip a little further each moment until it starts to slide
//   - the moment it slides towards the middle: ease off to just under its grip, and it glides a
//     little way and stops (from much further off, a little more tilt lets it glide further)
//   - it slides away from the middle (pushed): tip against it
//   - it is in the middle: level
//
// Wiring (the same on a real bench):
//   board GP15 -> servo A signal, GP14 -> servo B signal (orange)
//   battery +  -> both servos' V+ (red); battery - -> both servos' GND and board GND2 (one ground)
//   board 3V3 / GND / SDA / SCL -> the camera's VCC / GND / SDA / SCL
#include <Servo.h>
#include <BlobCam.h>

Servo servoA;   // tilts the plate front / back
Servo servoB;   // tilts it left / right
BlobCam cam;

const int LEVEL_A = 90, LEVEL_B = 90;  // the servo positions that hold the plate level
const float MAX_TILT = 16;             // degrees, either way
const float SLEW = 80;                 // the fastest the plate turns (degrees a second)
const float CREEP = 6;                 // how fast the tilt grows while the cup sits still (deg/s)
const float GLIDE = 5;                 // the tilt it eases to once the cup slides (under its grip)
const float GLIDE_FAR = 3;             // and up to this much more when it is far off
// tipping the plate leans the cup, and from below a leaning cup looks as if it moved: about 1.5
// camera steps per degree. While the plate turns, that much of the motion seen is not the cup's.
const float LEAN = 1.5;
const int CENTRE = 18;                 // this near the middle (camera steps) is the middle
const float MOVING = 40;               // faster than this (camera steps a second) it is sliding
// which way each servo has to turn to slide the cup towards the middle (from the camera's view)
const int SIGN_A = -1, SIGN_B = 1;

float lastX = 0, lastY = 0;            // where the camera saw it last time (steps off the middle)
float vx = 0, vy = 0;                  // how fast it moves (steps a second)
float pushA = 0, pushB = 0;            // the nudge so far
float tiltA = 0, tiltB = 0;            // the tilt asked for last time
float turnA = 0, turnB = 0;            // how fast it was turning (degrees a second)
unsigned long lastT = 0;

// the tilt to ask for, one axis: e = how far off (steps), v = how fast (steps a second),
// push = the tilt it has crept up to so far. Gives the new tilt; the caller keeps it as the push.
float steer(float e, float v, float push, float dt) {
  float toward = e > 0 ? 1 : -1;       // the way that slides it back
  if (abs(e) <= CENTRE && abs(v) < MOVING) return push - push * constrain(dt / 0.3, 0.0, 1.0);
  if (abs(v) >= MOVING && abs(e) <= 2 * CENTRE) return 0;   // sliding in the middle: level stops it
  if (abs(v) >= MOVING && e * v < 0) {
    // gliding back: just under its grip (a bit more from far off, so it doesn't stop short)
    float far = constrain((abs(e) - CENTRE) / 60.0, 0.0, 1.0);
    return toward * (GLIDE + GLIDE_FAR * far);
  }
  if (abs(v) >= MOVING) return toward * GLIDE;      // going the wrong way: against it
  // sitting still off the middle: creep up from where it is
  float t = push * toward < GLIDE ? toward * GLIDE : push + toward * CREEP * dt;
  return constrain(t, -MAX_TILT, MAX_TILT);
}

void setup() {
  Serial.begin(115200);
  servoA.attach(15);
  servoB.attach(14);
  servoA.write(LEVEL_A);
  servoB.write(LEVEL_B);
  if (!cam.begin()) Serial.println("no camera on I2C: check its wires");
  cam.setColor(224, 28, 28);           // the red cup
  Serial.println("keeping the cup level and in the middle");
}

void loop() {
  unsigned long now = millis();
  float dt = (now - lastT) / 1000.0;
  if (dt <= 0 || dt > 0.5) dt = 0.03;
  lastT = now;
  if (cam.read() && cam.found) {
    // where the cup is (the camera is turned a quarter: its x runs front / back, which servo A
    // tips; its y runs left / right, which servo B tips). From below, a cup on a tipped plate looks
    // to be about where it sits on the plate: what counts.
    float ex = cam.x - 128.0, ey = cam.y - 128.0;
    // how fast it moves across the picture (smoothed: the picture is coarse)
    vx += ((ex - lastX) / dt - LEAN * turnA - vx) * 0.3;
    vy += ((ey - lastY) / dt - LEAN * turnB - vy) * 0.3;
    lastX = ex; lastY = ey;
    pushA = steer(ex, vx, pushA, dt);
    pushB = steer(ey, vy, pushB, dt);
    float wantA = pushA, wantB = pushB;
    // turn towards it smoothly: a sudden jerk throws the water about (and the cup with it)
    float step = SLEW * dt;
    float wasA = tiltA, wasB = tiltB;
    tiltA += constrain(wantA - tiltA, -step, step);
    tiltB += constrain(wantB - tiltB, -step, step);
    turnA = (tiltA - wasA) / dt;
    turnB = (tiltB - wasB) / dt;
    servoA.write(LEVEL_A + SIGN_A * tiltA);
    servoB.write(LEVEL_B + SIGN_B * tiltB);
    static int n = 0;
    if (++n % 10 == 0) {
      Serial.print("cup at "); Serial.print((int)ex); Serial.print(", "); Serial.print((int)ey);
      Serial.print("  tilt "); Serial.print(tiltA, 1); Serial.print(" / "); Serial.println(tiltB, 1);
    }
  } else {
    // no cup in view: hold the plate level
    pushA = 0; pushB = 0;
    tiltA = 0; tiltB = 0;
    servoA.write(LEVEL_A);
    servoB.write(LEVEL_B);
  }
  delay(30);
}
