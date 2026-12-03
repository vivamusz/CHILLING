const el = (id) => document.getElementById(id);
const connectButton = el('connect');
const disconnectButton = el('disconnect');
const exportButton = el('export');
const status = el('status');
const support = el('support');
const MAX_DISPLAY = 24_000;
const MAX_LOG_BYTES = 1_000_000;

let port = null;
let reader = null;
let readTask = null;
let totalBytes = 0;
let chunks = 0;
let savedBytes = 0;
let log = [];

function setStatus(message) { status.textContent = message; }
function setConnected(connected) {
  connectButton.disabled = connected || !window.isSecureContext || !('serial' in navigator);
  disconnectButton.disabled = !connected;
  el('baud').disabled = connected;
}
function appendDisplay(target, line) {
  target.textContent = (target.textContent + line).slice(-MAX_DISPLAY);
  target.scrollTop = target.scrollHeight;
}
function receive(value) {
  if (!value?.length) return;
  totalBytes += value.length;
  chunks += 1;
  el('bytes').textContent = totalBytes.toLocaleString('ru-RU');
  el('chunks').textContent = chunks.toLocaleString('ru-RU');
  const hex = Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join(' ');
  const ascii = Array.from(value, (byte) => byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : '.').join('');
  appendDisplay(el('hex'), hex + '\n');
  appendDisplay(el('ascii'), ascii + '\n');
  if (savedBytes < MAX_LOG_BYTES) {
    const kept = value.slice(0, MAX_LOG_BYTES - savedBytes);
    log.push(Array.from(kept, (byte) => byte.toString(16).padStart(2, '0')).join(' '));
    savedBytes += kept.length;
    exportButton.disabled = false;
  }
}

async function readLoop(activePort) {
  try {
    while (activePort.readable) {
      reader = activePort.readable.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          receive(value);
        }
      } catch (error) {
        if (port === activePort) setStatus(`Ошибка чтения: ${error.name || 'неизвестная'}`);
      } finally {
        reader.releaseLock();
        reader = null;
      }
      if (port !== activePort) break;
    }
  } finally {
    if (port === activePort) {
      port = null;
      setConnected(false);
      setStatus('Соединение завершено');
      try { await activePort.close(); } catch { /* Port may already be closed. */ }
    }
  }
}

connectButton.addEventListener('click', async () => {
  if (!('serial' in navigator) || port) return;
  connectButton.disabled = true;
  setStatus('Выбор порта…');
  let selected;
  try {
    selected = await navigator.serial.requestPort();
    setStatus('Подключение…');
    await selected.open({ baudRate: Number(el('baud').value) });
    port = selected;
    setConnected(true);
    setStatus('Подключено · ожидание данных');
    readTask = readLoop(selected);
  } catch (error) {
    setStatus(error.name === 'NotFoundError' ? 'Выбор порта отменён' : `Ошибка подключения: ${error.name || 'неизвестная'}`);
    if (selected && selected !== port) try { await selected.close(); } catch { /* Already closed. */ }
    setConnected(false);
  }
});

disconnectButton.addEventListener('click', async () => {
  if (!port) return;
  const activePort = port;
  port = null;
  disconnectButton.disabled = true;
  setStatus('Отключение…');
  try {
    await reader?.cancel();
    await readTask;
    await activePort.close();
    setStatus('Отключено');
  } catch (error) {
    setStatus(`Ошибка отключения: ${error.name || 'неизвестная'}`);
  } finally {
    setConnected(false);
  }
});

el('clear').addEventListener('click', () => {
  totalBytes = chunks = savedBytes = 0;
  log = [];
  el('bytes').textContent = '0';
  el('chunks').textContent = '0';
  el('hex').textContent = '';
  el('ascii').textContent = '';
  exportButton.disabled = true;
});

exportButton.addEventListener('click', () => {
  const blob = new Blob([log.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'serial-log.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
});

if (!window.isSecureContext) {
  support.textContent = 'Для доступа к порту откройте приложение по HTTPS или через localhost.';
} else if (!('serial' in navigator)) {
  support.textContent = 'Этот браузер не предоставляет Web Serial. Подключение здесь недоступно.';
} else {
  support.textContent = 'Web Serial доступен. Выберите предварительно сопряжённый последовательный порт.';
}
setConnected(false);
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}

