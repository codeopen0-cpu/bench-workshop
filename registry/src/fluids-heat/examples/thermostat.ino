// Thermostat: hold a cup of water at 60 C.
// A K-type thermocouple on an AD8495 reads the water (OUT = 1.25 V + 5 mV per C) and a MOSFET
// module switches a 40 W heater cartridge in the cup from a 12 V supply.
// (The bench's heat runs 30x faster than real, so it warms in a minute instead of half an hour:
// Water menu, "Heat flows".)

const int HEATER = 15;     // GP15 -> the MOSFET module's TRIG
const float SET_C = 60.0;  // what to hold
const float BAND = 1.0;    // on below 59 C, off above 61 C

bool heating = false;
unsigned long lastPrint = 0;

float readC() {
  // average a few readings: the ADC is a little noisy
  long sum = 0;
  for (int i = 0; i < 8; i++) sum += analogRead(A0);
  float volts = (sum / 8.0) * 3.3 / 4095.0;  // (this board reads 0-4095 for 0-3.3 V)
  return (volts - 1.25) / 0.005;
}

void setup() {
  Serial.begin(115200);
  pinMode(HEATER, OUTPUT);
  digitalWrite(HEATER, LOW);
  Serial.println("thermostat: holding the water at 60 C");
}

void loop() {
  float c = readC();
  if (!heating && c < SET_C - BAND) {
    heating = true;
    digitalWrite(HEATER, HIGH);
  } else if (heating && c > SET_C + BAND) {
    heating = false;
    digitalWrite(HEATER, LOW);
  }
  if (millis() - lastPrint >= 1000) {
    lastPrint = millis();
    Serial.print("water ");
    Serial.print(c, 1);
    Serial.print(" C, heater ");
    Serial.println(heating ? "ON" : "off");
  }
  delay(50);
}
