import { PacketScanner, exchangeCommand, inspectHexLines } from './protocol.mjs';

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
const scanner = new PacketScanner();
let packetCount = 0;
let continuousSelected = false;
let projectDraft = null;
let streamActive = false;

function setStatus(message) { status.textContent = message; }
function updateWorkflow() {
  const connected = Boolean(port);
  const inclined = el('geometry').querySelector('input[value="inclined"]').checked;
  el('choose-continuous').disabled = !connected;
  el('geometry').disabled = !connected || !continuousSelected;
  for (const input of el('project-form').querySelectorAll('input')) input.disabled = !connected || !continuousSelected || !inclined;
  el('save-project').disabled = !connected || !continuousSelected || !inclined;
  el('start-stream').disabled = !connected || !projectDraft || streamActive;
  el('stop-stream').disabled = !connected || !streamActive;
  el('workflow-status').textContent = !connected ? 'Сначала подключите прибор.'
    : !continuousSelected ? 'Выберите непрерывную запись.'
    : !inclined ? 'Выберите скважину под углом.'
    : !projectDraft ? 'Заполните данные скважины.'
    : streamActive ? 'Обмен запущен. Ожидаем входящие данные.'
    : 'Данные готовы. Можно начать обмен.';
}
function setConnected(connected) {
  connectButton.disabled = connected || !window.isSecureContext || !('serial' in navigator);
  disconnectButton.disabled = !connected;
  el('baud').disabled = connected;
  updateWorkflow();
}
async function sendControl(action) {
  if (!port?.writable) throw new Error('Запись в порт недоступна');
  const writer = port.writable.getWriter();
  try { await writer.write(exchangeCommand(action)); }
  finally { writer.releaseLock(); }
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
  if (streamActive) el('stream-status').textContent = 'Входящие данные поступают.';
  const hex = Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join(' ');
  const ascii = Array.from(value, (byte) => byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : '.').join('');
  appendDisplay(el('hex'), hex + '\n');
  appendDisplay(el('ascii'), ascii + '\n');
  const packets = scanner.push(value);
  packetCount += packets.length;
  el('packets').textContent = String(packetCount);
  el('packet-errors').textContent = String(scanner.errors);
  for (const packet of packets) appendDisplay(el('packet-list'), `ID ${packet.id} · ${packet.length} байт\n`);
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
      streamActive = false;
      setConnected(false);
      setStatus('Соединение завершено');
      el('stream-status').textContent = 'Соединение завершено.';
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
  let stopFailed = false;
  if (streamActive) {
    try { await sendControl('stop'); }
    catch { stopFailed = true; }
  }
  port = null;
  streamActive = false;
  disconnectButton.disabled = true;
  setStatus('Отключение…');
  try {
    await reader?.cancel();
    await readTask;
    await activePort.close();
    setStatus(stopFailed ? 'Отключено · остановка обмена не подтверждена' : 'Отключено');
  } catch (error) {
    setStatus(`Ошибка отключения: ${error.name || 'неизвестная'}`);
  } finally {
    setConnected(false);
  }
});

el('choose-continuous').addEventListener('click', () => {
  continuousSelected = true;
  updateWorkflow();
});
el('geometry').addEventListener('change', () => {
  projectDraft = null;
  updateWorkflow();
});
el('project-form').addEventListener('input', () => {
  projectDraft = null;
  el('project-summary').textContent = 'Изменения не сохранены.';
  updateWorkflow();
});
el('project-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!port || !continuousSelected || !el('geometry').querySelector('input[value="inclined"]').checked) return;
  const name = el('hole-name').value.trim();
  const id = el('hole-id').value.trim();
  const depth = Number(el('start-depth').value);
  if (!name || !id || !Number.isFinite(depth) || depth < 0) { el('project-form').reportValidity(); return; }
  projectDraft = { name, id, depth };
  el('project-summary').textContent = `Сохранено в этой вкладке: ${name} · ${id} · ${depth} м`;
  updateWorkflow();
});
el('start-stream').addEventListener('click', async () => {
  if (!port || !projectDraft || streamActive) return;
  el('start-stream').disabled = true;
  el('stream-status').textContent = 'Отправка команды начала обмена…';
  try {
    await sendControl('start');
    streamActive = true;
    el('stream-status').textContent = 'Команда отправлена. Ожидаем ответ прибора.';
  } catch (error) {
    el('stream-status').textContent = `Не удалось начать обмен: ${error.name || error.message || 'ошибка'}`;
  }
  updateWorkflow();
});
el('stop-stream').addEventListener('click', async () => {
  if (!port || !streamActive) return;
  el('stop-stream').disabled = true;
  try {
    await sendControl('stop');
    streamActive = false;
    el('stream-status').textContent = 'Команда остановки обмена отправлена.';
  } catch (error) {
    el('stream-status').textContent = `Не удалось остановить обмен: ${error.name || error.message || 'ошибка'}`;
  }
  updateWorkflow();
});

el('clear').addEventListener('click', () => {
  totalBytes = chunks = savedBytes = 0;
  log = [];
  scanner.reset();
  packetCount = 0;
  el('bytes').textContent = '0';
  el('chunks').textContent = '0';
  el('hex').textContent = '';
  el('ascii').textContent = '';
  el('packets').textContent = '0';
  el('packet-errors').textContent = '0';
  el('packet-list').textContent = '';
  exportButton.disabled = true;
});

el('recording').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  const result = el('recording-result');
  if (file.size > 20_000_000) { result.textContent = 'Файл слишком велик (максимум 20 МБ)'; return; }
  try {
    const summary = inspectHexLines(await file.text());
    result.textContent = `Проверено: ${summary.valid} строк · ошибка контрольной суммы: ${summary.invalid} · другой формат: ${summary.other}`;
  } catch { result.textContent = 'Не удалось прочитать файл'; }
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

