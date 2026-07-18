const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const connectButton = $('#connectButton');
const statusChip = $('#statusChip');
const statusText = $('#statusText');
const supportText = $('#supportText');
const commandDisplay = $('#commandDisplay');
const helpDialog = $('#helpDialog');
const serialLog = $('#serialLog');
const commandInput = $('#commandInput');

const SPP_UUID = '00001101-0000-1000-8000-00805f9b34fb';
const serialSupported = 'serial' in navigator;

let mode = 'serial';
let port = null;
let writer = null;
let reader = null;
let readTask = null;
let sendChain = Promise.resolve();
let activeDriveButton = null;

// 방향/서보 버튼 UI는 두 모드에서 공통으로 사용합니다.
// 시리얼 모드에서는 아래에 학습용 로그와 직접 명령 입력창을 추가로 표시합니다.
const remotePanel = $('#remotePanel');
const serialPanel = $('#serialPanel');
serialPanel.before(remotePanel);
remotePanel.hidden = false;

supportText.textContent = serialSupported
  ? 'Web Serial 사용 가능 · 9600 baud'
  : '이 브라우저는 Web Serial을 지원하지 않습니다';

if (!serialSupported) connectButton.textContent = '사용 안내';

function appendLog(kind, message) {
  const line = document.createElement('p');
  line.className = `log-${kind}`;
  const prefix = kind === 'send' ? 'TX' : kind === 'receive' ? 'RX' : 'SYSTEM';
  line.textContent = `[${prefix}] ${message}`;
  serialLog.appendChild(line);
  serialLog.scrollTop = serialLog.scrollHeight;
}

function setConnectionState(connected, message) {
  statusChip.dataset.state = connected ? 'online' : 'offline';
  statusText.textContent = message;
  connectButton.textContent = connected
    ? '연결 해제'
    : mode === 'serial' ? 'USB 연결' : 'HC-05 연결';
}

async function selectPort() {
  if (mode === 'bluetooth') {
    try {
      return await navigator.serial.requestPort({
        filters: [{ bluetoothServiceClassId: SPP_UUID }]
      });
    } catch (error) {
      // 일부 구현은 Bluetooth 필터를 아직 받지 않으므로 일반 선택기로 재시도합니다.
      if (error.name === 'TypeError') return navigator.serial.requestPort();
      throw error;
    }
  }
  return navigator.serial.requestPort();
}

async function connectSerial() {
  if (!serialSupported) {
    helpDialog.showModal();
    return;
  }

  if (port) {
    await disconnectSerial();
    return;
  }

  try {
    port = await selectPort();
    await port.open({ baudRate: 9600 });
    writer = port.writable.getWriter();
    readTask = readSerial();

    const info = port.getInfo();
    const isBluetooth = Boolean(info.bluetoothServiceClassId);
    if (mode === 'serial' && isBluetooth) {
      appendLog('system', 'Bluetooth 포트가 선택되었습니다. USB Arduino 포트를 권장합니다.');
    }

    const label = mode === 'serial' ? 'USB SERIAL 연결됨' : 'HC-05 연결됨';
    setConnectionState(true, label);
    appendLog('system', `${label} / 9600 baud`);
    await sendCommand('S', false);
    if (mode === 'bluetooth') await sendCommand(`P${$('#speedRange').value}`, false);
  } catch (error) {
    console.error(error);
    port = null;
    writer = null;
    const noSelection = error.name === 'NotFoundError' || error.message?.includes('No port selected');
    const openFailed = error.message?.includes('Failed to open serial port');

    if (noSelection) {
      setConnectionState(false, '장치를 선택하지 않음');
      if (mode === 'serial') appendLog('system', '장치 선택이 취소되었습니다. Arduino USB 포트를 선택하세요.');
    } else if (openFailed) {
      setConnectionState(false, '포트 사용 중');
      if (mode === 'serial') {
        appendLog('system', '포트를 열 수 없습니다. Arduino IDE 시리얼 모니터와 다른 제어 탭을 닫은 뒤 USB를 다시 연결하세요.');
      }
    } else {
      setConnectionState(false, '연결 실패');
      if (mode === 'serial') appendLog('system', `연결 실패: ${error.message}`);
    }
  }
}

async function readSerial() {
  const decoder = new TextDecoder();
  let pending = '';

  try {
    while (port?.readable) {
      const localReader = port.readable.getReader();
      reader = localReader;
      try {
        while (true) {
          const { value, done } = await localReader.read();
          if (done) break;
          pending += decoder.decode(value, { stream: true });
          const lines = pending.split(/\r?\n/);
          pending = lines.pop() ?? '';
          lines.filter(Boolean).forEach((line) => appendLog('receive', line));
        }
      } finally {
        try { localReader.releaseLock(); } catch (_) {}
        if (reader === localReader) reader = null;
      }
      break;
    }
  } catch (error) {
    if (error.name !== 'NetworkError' && error.name !== 'AbortError') {
      appendLog('system', `수신 오류: ${error.message}`);
    }
  }
}

async function disconnectSerial() {
  emergencyStop();
  try {
    await sendChain;
    if (reader) await reader.cancel();
    if (readTask) await readTask;
    readTask = null;
    if (writer) {
      writer.releaseLock();
      writer = null;
    }
    if (port) await port.close();
  } catch (error) {
    console.warn(error);
  } finally {
    reader = null;
    writer = null;
    port = null;
    setConnectionState(false, '연결 안 됨');
    if (mode === 'serial') appendLog('system', '연결이 해제되었습니다.');
  }
}

function sendCommand(command, showInLog = mode === 'serial') {
  const normalized = String(command).trim().toUpperCase();
  if (!writer || !normalized) return Promise.resolve(false);

  if (showInLog) appendLog('send', normalized);
  const bytes = new TextEncoder().encode(`${normalized}\n`);
  sendChain = sendChain
    .then(() => writer?.write(bytes))
    .then(() => true)
    .catch((error) => {
      console.error(error);
      setConnectionState(false, '연결 끊김');
      appendLog('system', `전송 오류: ${error.message}`);
      return false;
    });
  return sendChain;
}

function safeStop() {
  sendCommand('S', mode === 'serial');
  commandDisplay.textContent = 'STOP';
  activeDriveButton?.classList.remove('is-active');
  activeDriveButton = null;
}

function emergencyStop() {
  safeStop();
  sendCommand('Z', mode === 'serial');
  $$('.servo-jog-key.is-active').forEach((button) => button.classList.remove('is-active'));
}

function startDrive(button) {
  activeDriveButton?.classList.remove('is-active');
  activeDriveButton = button;
  button.classList.add('is-active');
  commandDisplay.textContent = button.dataset.label;
  sendCommand(button.dataset.command, mode === 'serial');
}

async function changeMode(nextMode) {
  if (nextMode === mode) return;
  if (port) await disconnectSerial();
  mode = nextMode;

  $$('.mode-button').forEach((button) => {
    button.classList.toggle('is-selected', button.dataset.mode === mode);
  });
  serialPanel.hidden = mode !== 'serial';
  remotePanel.hidden = false;
  $('#connectionTitle').textContent = mode === 'serial'
    ? 'ARDUINO / USB SERIAL'
    : 'HC-05 / BLUETOOTH SPP';
  supportText.textContent = mode === 'serial'
    ? 'USB 케이블 · 9600 baud'
    : '먼저 휴대폰 설정에서 페어링 · 9600 baud';
  setConnectionState(false, '연결 안 됨');
}

connectButton.addEventListener('click', connectSerial);
$('#closeDialog').addEventListener('click', () => helpDialog.close());
$$('.mode-button').forEach((button) => {
  button.addEventListener('click', () => changeMode(button.dataset.mode));
});

$('#clearLog').addEventListener('click', () => {
  serialLog.innerHTML = '';
  appendLog('system', '로그를 지웠습니다.');
});

$$('[data-example]').forEach((button) => {
  button.addEventListener('click', () => {
    commandInput.value = button.dataset.example;
    commandInput.focus();
  });
});

$('#commandForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const command = commandInput.value.trim().toUpperCase();
  if (!command) return;

  const valid = /^(F|B|L|R|S|Z|P(?:1\d\d|200)|[XYT](?:(?:\d|[1-9]\d|1[0-7]\d|180)|CW|CCW|S))$/.test(command);
  if (!valid) {
    appendLog('system', `지원하지 않는 명령: ${command}`);
    return;
  }
  if (!writer) {
    appendLog('system', '먼저 Arduino USB 포트를 연결하세요.');
    return;
  }
  sendCommand(command, true);
  commandInput.value = '';
  commandInput.focus();
});

$$('.drive-key:not(.servo-jog-key)').forEach((button) => {
  button.addEventListener('contextmenu', (event) => event.preventDefault());
  button.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    button.setPointerCapture?.(event.pointerId);
    if (button.dataset.command === 'S') safeStop();
    else startDrive(button);
  });

  const release = (event) => {
    event.preventDefault();
    safeStop();
  };
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  button.addEventListener('lostpointercapture', safeStop);
});

function bindRange(rangeSelector, outputSelector, prefix, suffix = '') {
  const range = $(rangeSelector);
  const output = $(outputSelector);
  let timer = null;

  range.addEventListener('input', () => {
    output.textContent = `${range.value}${suffix}`;
    clearTimeout(timer);
    timer = setTimeout(() => sendCommand(`${prefix}${Number(range.value)}`, mode === 'serial'), 45);
  });
}

bindRange('#speedRange', '#speedValue', 'P');
bindRange('#servoX', '#servoXValue', 'X', '°');
bindRange('#servoY', '#servoYValue', 'Y', '°');
bindRange('#servoT', '#servoTValue', 'T', '°');

$('#centerServos').addEventListener('click', () => {
  $('#servoX').value = 90;
  $('#servoY').value = 90;
  $('#servoT').value = 90;
  $('#servoXValue').textContent = '90°';
  $('#servoYValue').textContent = '90°';
  $('#servoTValue').textContent = '90°';
  sendCommand('X90', mode === 'serial');
  sendCommand('Y90', mode === 'serial');
  sendCommand('T90', mode === 'serial');
});

$('#stopServos').addEventListener('click', () => {
  sendCommand('Z', mode === 'serial');
});

$$('.angle-presets button').forEach((button) => {
  button.addEventListener('click', () => {
    const axis = button.closest('.angle-presets').dataset.axis;
    const angle = Number(button.dataset.angle);
    const range = axis === 'X' ? $('#servoX') : axis === 'Y' ? $('#servoY') : $('#servoT');
    const output = axis === 'X' ? $('#servoXValue') : axis === 'Y' ? $('#servoYValue') : $('#servoTValue');
    range.value = angle;
    output.textContent = `${angle}°`;
    sendCommand(`${axis}${angle}`, mode === 'serial');
  });
});

$$('.servo-jog-key').forEach((button) => {
  button.addEventListener('contextmenu', (event) => event.preventDefault());
  button.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    button.setPointerCapture?.(event.pointerId);
    button.classList.add('is-active');
    const axis = button.dataset.axis;
    sendCommand(`${axis}${button.dataset.jog}`, mode === 'serial');
  });

  const stopJog = (event) => {
    event?.preventDefault();
    button.classList.remove('is-active');
    const axis = button.dataset.axis;
    sendCommand(`${axis}S`, mode === 'serial');
  };
  button.addEventListener('pointerup', stopJog);
  button.addEventListener('pointercancel', stopJog);
  button.addEventListener('lostpointercapture', stopJog);
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) emergencyStop();
});
window.addEventListener('blur', emergencyStop);

if (serialSupported) {
  navigator.serial.addEventListener('disconnect', () => {
    writer = null;
    reader = null;
    port = null;
    setConnectionState(false, '장치 분리됨');
    if (mode === 'serial') appendLog('system', '장치가 분리되었습니다.');
  });
}

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
    // 개발 중 이전 UI가 남지 않도록 localhost 캐시를 자동 정리합니다.
    navigator.serviceWorker.getRegistrations()
      .then((registrations) => Promise.all(registrations.map((registration) => registration.unregister())))
      .catch(console.warn);
    if ('caches' in window) {
      caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key)))).catch(console.warn);
    }
  } else {
    navigator.serviceWorker.register('./sw.js').catch(console.warn);
  }
}
