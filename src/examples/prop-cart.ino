// Propeller cart: a drone motor and propeller pull a cart along the bench.
// Press Run: the ESC arms (2 s of a low signal, as a real one needs), then the knob sets the
// throttle. Turn the knob in the run panel: more = faster; 0 = stop. Select the ESC to see the
// motor's rpm, thrust and current.
//
// Wiring (the same on a real bench):
//   LiPo + / -        -> ESC BAT+ / BAT-  (4S, 14.8 V)
//   ESC A, B, C       -> motor A, B, C    (swap two to turn it the other way)
//   board GP15        -> ESC SIG          (servo pulses: 1000 us = stop, 2000 us = full)
//   board GND         -> ESC GND          (one shared ground: needed!)
//   board 3V3 / GND   -> the knob's two ends, knob middle -> board A0
#include <Servo.h>

Servo esc;

void setup() {
  Serial.begin(115200);
  esc.attach(15);
  esc.writeMicroseconds(1000);      // low: the ESC arms
  Serial.println("arming...");
  delay(2000);
  Serial.println("armed: the knob sets the throttle");
}

void loop() {
  int knob = analogRead(A0);                 // 0 .. 4095
  int us = map(knob, 0, 4095, 1000, 1500);   // up to a quarter throttle: plenty for a light cart
  esc.writeMicroseconds(us);
  Serial.print("throttle ");
  Serial.print((us - 1000) / 10);
  Serial.println(" %");
  delay(100);
}
