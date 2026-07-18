#include <AFMotor.h>
#include <Servo.h>
#include <SoftwareSerial.h>

// 모터 배치
AF_DCMotor rightFront(1);  // M1: 우측 전방
AF_DCMotor leftFront(2);   // M2: 좌측 전방
AF_DCMotor leftRear(3);    // M3: 좌측 후방
AF_DCMotor rightRear(4);   // M4: 우측 후방

// HC-05 단방향 수신: HC-05 TXD -> A0
// A2는 SoftwareSerial에 필요한 미사용 TX 핀으로 HC-05에는 연결하지 않습니다.
// A1은 세 번째 서보의 신호핀으로 사용합니다.
SoftwareSerial bluetooth(A0, A2); // Arduino RX, 미사용 TX

const bool RF_REVERSED = false;
const bool LF_REVERSED = false;
const bool LR_REVERSED = false;
const bool RR_REVERSED = false;

const uint8_t DIR_FORWARD = 1;
const uint8_t DIR_BACKWARD = 2;
const uint8_t START_SPEED = 220;
const unsigned long START_TIME = 150;

uint8_t driveSpeed = 150;
String usbLine;
String btLine;

/*
 * 360도 연속회전 서보를 가상 각도로 제어합니다.
 * 실제 위치 센서가 없으므로 전원을 켤 때 물리적 위치를 90도로 맞춰야 합니다.
 *
 * CW_SIGNAL      : 90보다 작을수록 시계방향으로 빠르게 회전
 * CCW_SIGNAL     : 90보다 클수록 반시계방향으로 빠르게 회전
 * DEGREES_PER_SEC: 해당 신호에서 1초 동안 실제 회전하는 각도
 *
 * 실제 움직임을 측정해 각 서보의 DEGREES_PER_SEC 값을 보정하세요.
 */
class TimedAngleServo {
public:
  TimedAngleServo(
    uint8_t pin,
    uint8_t stopSignal,
    uint8_t cwSignal,
    uint8_t ccwSignal,
    float degreesPerSecond
  ) : pin(pin), stopSignal(stopSignal), cwSignal(cwSignal),
      ccwSignal(ccwSignal), degreesPerSecond(degreesPerSecond) {}

  void begin(float assumedAngle = 90.0f) {
    servo.attach(pin);
    currentAngle = constrain(assumedAngle, 0.0f, 180.0f);
    targetAngle = currentAngle;
    servo.write(stopSignal);
  }

  void moveTo(float requestedAngle) {
    update();
    manualMode = 0;

    requestedAngle = constrain(requestedAngle, 0.0f, 180.0f);
    float difference = requestedAngle - currentAngle;

    if (abs(difference) < 0.5f) {
      currentAngle = requestedAngle;
      targetAngle = requestedAngle;
      servo.write(stopSignal);
      moving = false;
      return;
    }

    startAngle = currentAngle;
    targetAngle = requestedAngle;
    startTime = millis();
    moveDuration = (unsigned long)(abs(difference) / degreesPerSecond * 1000.0f);
    if (moveDuration < 20) moveDuration = 20;

    // 가상 각도가 증가하면 반시계방향, 감소하면 시계방향
    servo.write(difference > 0 ? ccwSignal : cwSignal);
    moving = true;
  }

  // 버튼을 누르고 있는 동안 계속 시계방향 회전
  void runClockwise() {
    update();
    moving = false;
    manualMode = -1;
    manualUpdateTime = millis();
    servo.write(cwSignal);
  }

  // 버튼을 누르고 있는 동안 계속 반시계방향 회전
  void runCounterClockwise() {
    update();
    moving = false;
    manualMode = 1;
    manualUpdateTime = millis();
    servo.write(ccwSignal);
  }

  void update() {
    if (manualMode != 0) {
      unsigned long now = millis();
      unsigned long elapsed = now - manualUpdateTime;
      currentAngle += manualMode * degreesPerSecond * ((float)elapsed / 1000.0f);
      currentAngle = constrain(currentAngle, 0.0f, 180.0f);
      targetAngle = currentAngle;
      manualUpdateTime = now;
      return;
    }

    if (!moving) return;

    unsigned long elapsed = millis() - startTime;
    if (elapsed >= moveDuration) {
      servo.write(stopSignal);
      currentAngle = targetAngle;
      moving = false;
      return;
    }

    float progress = (float)elapsed / (float)moveDuration;
    currentAngle = startAngle + (targetAngle - startAngle) * progress;
  }

  void stop() {
    update();
    servo.write(stopSignal);
    targetAngle = currentAngle;
    moving = false;
    manualMode = 0;
  }

private:
  Servo servo;
  uint8_t pin;
  uint8_t stopSignal;
  uint8_t cwSignal;
  uint8_t ccwSignal;
  float degreesPerSecond;
  float currentAngle = 90.0f;
  float startAngle = 90.0f;
  float targetAngle = 90.0f;
  unsigned long startTime = 0;
  unsigned long moveDuration = 0;
  bool moving = false;
  int8_t manualMode = 0; // -1: 시계방향, 1: 반시계방향
  unsigned long manualUpdateTime = 0;
};

// 보정값: 실제 회전량을 측정해서 마지막 숫자를 조정하세요.
TimedAngleServo servo1(9, 90, 60, 120, 180.0f);  // D9
TimedAngleServo servo2(10, 90, 60, 120, 180.0f); // D10
TimedAngleServo servo3(A1, 90, 60, 120, 180.0f); // A1

void setAllSpeed(uint8_t value) {
  rightFront.setSpeed(value);
  leftFront.setSpeed(value);
  leftRear.setSpeed(value);
  rightRear.setSpeed(value);
}

void runMotor(AF_DCMotor &motor, uint8_t direction, bool reversed) {
  if (direction == DIR_FORWARD) {
    motor.run(reversed ? BACKWARD : FORWARD);
  } else {
    motor.run(reversed ? FORWARD : BACKWARD);
  }
}

void drive(uint8_t leftDirection, uint8_t rightDirection) {
  setAllSpeed(START_SPEED);
  runMotor(leftFront, leftDirection, LF_REVERSED);
  runMotor(leftRear, leftDirection, LR_REVERSED);
  runMotor(rightFront, rightDirection, RF_REVERSED);
  runMotor(rightRear, rightDirection, RR_REVERSED);
  delay(START_TIME);
  setAllSpeed(driveSpeed);
}

void stopMotors() {
  rightFront.run(RELEASE);
  leftFront.run(RELEASE);
  leftRear.run(RELEASE);
  rightRear.run(RELEASE);
}

void executeCommand(String command) {
  command.trim();
  if (command.length() == 0) return;

  char type = command.charAt(0);
  if (type >= 'a' && type <= 'z') type -= 32;

  switch (type) {
    case 'F': drive(DIR_FORWARD, DIR_FORWARD); break;
    case 'B': drive(DIR_BACKWARD, DIR_BACKWARD); break;
    case 'L': drive(DIR_BACKWARD, DIR_FORWARD); break;
    case 'R': drive(DIR_FORWARD, DIR_BACKWARD); break;
    case 'S': stopMotors(); break;
    case 'P':
      driveSpeed = constrain(command.substring(1).toInt(), 100, 200);
      setAllSpeed(driveSpeed);
      break;
    case 'X':
      if (command == "XCW") servo1.runClockwise();
      else if (command == "XCCW") servo1.runCounterClockwise();
      else if (command == "XS") servo1.stop();
      else servo1.moveTo(constrain(command.substring(1).toInt(), 0, 180));
      break;
    case 'Y':
      if (command == "YCW") servo2.runClockwise();
      else if (command == "YCCW") servo2.runCounterClockwise();
      else if (command == "YS") servo2.stop();
      else servo2.moveTo(constrain(command.substring(1).toInt(), 0, 180));
      break;
    case 'T':
      if (command == "TCW") servo3.runClockwise();
      else if (command == "TCCW") servo3.runCounterClockwise();
      else if (command == "TS") servo3.stop();
      else servo3.moveTo(constrain(command.substring(1).toInt(), 0, 180));
      break;
    case 'Z': servo1.stop(); servo2.stop(); servo3.stop(); break;
  }
}

void readCommands(Stream &port, String &buffer) {
  while (port.available()) {
    char c = port.read();
    if (c == '\n') {
      executeCommand(buffer);
      buffer = "";
    } else if (c != '\r' && buffer.length() < 20) {
      buffer += c;
    }
  }
}

void setup() {
  Serial.begin(9600);
  bluetooth.begin(9600);

  servo1.begin(90);
  servo2.begin(90);
  servo3.begin(90);

  setAllSpeed(driveSpeed);
  stopMotors();

  Serial.println(F("Robot ready: F/B/L/R/S, P100-200, X/Y/T angle, X/Y/T CW/CCW/S, Z"));
}

void loop() {
  readCommands(Serial, usbLine);
  readCommands(bluetooth, btLine);
  servo1.update();
  servo2.update();
  servo3.update();
}
