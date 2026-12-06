// Fill to the float: open a water valve until the float switch in the tank lifts, then shut it.
// A YF-S201 flow sensor under the valve counts the water on its way in (450 pulses a litre).

const int VALVE = 4;     // D4 -> the MOSFET module's TRIG (the valve's 12 V coil)
const int FLOAT_SW = 5;  // D5: float switch to GND, LOW = full
const int FLOW = 2;      // D2: the flow sensor's pulses (an interrupt pin)

volatile unsigned long pulses = 0;
void countPulse() { pulses++; }

bool filling = false;
unsigned long lastPrint = 0, lastPulses = 0;

void setup() {
  Serial.begin(9600);
  pinMode(VALVE, OUTPUT);
  pinMode(FLOAT_SW, INPUT_PULLUP);
  pinMode(FLOW, INPUT);
  attachInterrupt(digitalPinToInterrupt(FLOW), countPulse, RISING);
  if (digitalRead(FLOAT_SW) == LOW) {
    Serial.println("the tank is full already");
  } else {
    filling = true;
    digitalWrite(VALVE, HIGH);
    Serial.println("filling: valve open");
  }
}

void loop() {
  if (filling && digitalRead(FLOAT_SW) == LOW) {
    filling = false;
    digitalWrite(VALVE, LOW);
    Serial.print("full: valve shut after ");
    Serial.print(pulses / 0.45, 0);
    Serial.println(" mL");
  }
  if (millis() - lastPrint >= 1000) {
    unsigned long p = pulses;
    float mLs = (p - lastPulses) / 0.45;  // pulses in the last second -> mL/s
    lastPulses = p;
    lastPrint = millis();
    Serial.print(filling ? "filling: " : "shut: ");
    Serial.print(mLs, 0);
    Serial.print(" mL/s, ");
    Serial.print(p / 0.45, 0);
    Serial.println(" mL in so far");
  }
}
