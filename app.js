import { PacketScanner, exchangeCommand, inspectHexLines } from './protocol.mjs';
import { WebSerialTransport, ReplayTransport } from './transport.mjs';
import { validateDraft } from './workflow.mjs';

const el = (id) => document.getElementById(id);
const connectButton = el('connect');
const disconnectButton = el('disconnect');
const exportButton = el('export');
const status = el('status');
const support = el('support');
const MAX_DISPLAY = 24_000;
const MAX_LOG_BYTES = 1_000_000;

let transport = null;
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
let transportMode = null;
const BUILD = 'experimental-7';
const DEMO_STAGES = ['Соединение с зондом', 'Ожидание перед инициализацией', 'Инициализация: зонд неподвижен', 'Непрерывный поток: синтетические пакеты', 'Завершение и выгрузка: только демонстрация'];
let demoStage = -1;
const hexOf = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(' ');
function record(direction, bytes) {
  if (savedBytes >= MAX_LOG_BYTES) return;
  const kept = bytes.slice(0, MAX_LOG_BYTES - savedBytes);
  log.push(JSON.stringify({ time: new Date().toISOString(), build: BUILD, mode: transportMode, direction, hex: hexOf(kept) }));
  savedBytes += kept.length;
  exportButton.disabled = false;
}
function recordState(state) {
  log.push(JSON.stringify({ time: new Date().toISOString(), build: BUILD, mode: transportMode, state }));
  exportButton.disabled = false;
}

function setStatus(message) { status.textContent = message; }
function updateWorkflow() {
  const connected = Boolean(transport);
  const inclined = el('geometry').querySelector('input[value="inclined"]').checked;
  el('choose-continuous').disabled = !connected;
  el('geometry').disabled = !connected || !continuousSelected;
  for (const input of el('project-form').querySelectorAll('input')) input.disabled = !connected || !continuousSelected || !inclined;
  el('reference').disabled = !connected || !continuousSelected || !inclined;
  el('reference-azimuth').disabled = !connected || !continuousSelected || !inclined || el('reference').value !== 'reference';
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
  el('simulate').disabled = connected;
  disconnectButton.disabled = !connected;
  el('baud').disabled = connected;
  el('demo-workflow').hidden = transportMode !== 'synthetic' || !connected;
  updateWorkflow();
}
async function sendControl(action) {
  if (!transport) throw new Error('Нет соединения');
  const bytes = exchangeCommand(action);
  await transport.write(bytes);
  record('TX', bytes);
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
  const hex = hexOf(value);
  const ascii = Array.from(value, (byte) => byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : '.').join('');
  appendDisplay(el('hex'), hex + '\n');
  appendDisplay(el('ascii'), ascii + '\n');
  const packets = scanner.push(value);
  packetCount += packets.length;
  el('packets').textContent = String(packetCount);
  el('packet-errors').textContent = String(scanner.errors);
  for (const packet of packets) appendDisplay(el('packet-list'), `ID ${packet.id} · ${packet.length} байт\n`);
  record('RX', value);
}

async function readLoop(activeTransport) {
  try {
    await activeTransport.read(receive);
  } catch (error) {
    if (transport === activeTransport) setStatus(`Ошибка чтения: ${error.name || 'неизвестная'}`);
  } finally {
    if (transport === activeTransport) {
      transport = null;
      streamActive = false;
      recordState('connection-ended');
      setConnected(false);
      setStatus('Соединение завершено');
      el('stream-status').textContent = 'Соединение завершено.';
      try { await activeTransport.disconnect(); } catch { /* Port may already be closed. */ }
    }
  }
}

connectButton.addEventListener('click', async () => {
  if (!('serial' in navigator) || transport) return;
  connectButton.disabled = true;
  setStatus('Выбор порта…');
  const selected = new WebSerialTransport(navigator.serial);
  try {
    setStatus('Подключение…');
    await selected.connect(Number(el('baud').value));
    transport = selected;
    transportMode = 'serial';
    recordState('connected');
    setConnected(true);
    setStatus('Подключено · ожидание данных');
    readTask = readLoop(selected);
  } catch (error) {
    setStatus(error.name === 'NotFoundError' ? 'Выбор порта отменён' : `Ошибка подключения: ${error.name || 'неизвестная'}`);
    try { await selected.disconnect(); } catch { /* Already closed. */ }
    setConnected(false);
  }
});
el('simulate').addEventListener('click', async () => {
  if (transport) return;
  const selected = new ReplayTransport();
  await selected.connect();
  transport = selected;
  transportMode = 'synthetic';
  recordState('connected');
  demoStage = -1;
  el('demo-stage').textContent = 'Синтетический сценарий ещё не запущен.';
  el('demo-next').disabled = true;
  setConnected(true);
  setStatus('Симулятор · синтетические пакеты');
  readTask = readLoop(selected);
});

disconnectButton.addEventListener('click', async () => {
  if (!transport) return;
  const activeTransport = transport;
  let stopFailed = false;
  if (streamActive) {
    try { await sendControl('stop'); }
    catch { stopFailed = true; }
  }
  transport = null;
  streamActive = false;
  recordState('disconnecting');
  disconnectButton.disabled = true;
  setStatus('Отключение…');
  try {
    await activeTransport.disconnect();
    await readTask;
    recordState('disconnected');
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
el('reference').addEventListener('change', () => {
  projectDraft = null;
  el('project-summary').textContent = 'Изменения не сохранены.';
  updateWorkflow();
});
el('project-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!transport || !continuousSelected || !el('geometry').querySelector('input[value="inclined"]').checked) return;
  try {
    projectDraft = validateDraft({
      name: el('hole-name').value, id: el('hole-id').value, depth: el('start-depth').value,
      latitude: el('latitude').value, longitude: el('longitude').value,
      northing: el('northing').value, easting: el('easting').value,
      elevation: el('elevation').value, gridCorrection: el('grid-correction').value,
      reference: el('reference').value, referenceAzimuth: el('reference-azimuth').value,
      holdoff: el('holdoff').value,
    });
  } catch (error) {
    el('project-summary').textContent = error.message;
    return;
  }
  el('project-summary').textContent = `Данные сохранены только в этой вкладке. Начальная глубина: ${projectDraft.depth} м.`;
  updateWorkflow();
});
el('start-stream').addEventListener('click', async () => {
  if (!transport || !projectDraft || streamActive) return;
  el('start-stream').disabled = true;
  el('stream-status').textContent = 'Отправка команды начала обмена…';
  try {
    await sendControl('start');
    streamActive = true;
    recordState('exchange-start-sent');
    el('stream-status').textContent = 'Команда отправлена. Ожидаем ответ прибора.';
    if (transportMode === 'synthetic') {
      demoStage = 0;
      el('demo-stage').textContent = `Симуляция: ${DEMO_STAGES[demoStage]}. Показания не формируются.`;
      el('demo-next').disabled = false;
    }
  } catch (error) {
    el('stream-status').textContent = `Не удалось начать обмен: ${error.name || error.message || 'ошибка'}`;
  }
  updateWorkflow();
});
el('demo-next').addEventListener('click', () => {
  if (transportMode !== 'synthetic' || !streamActive || demoStage < 0) return;
  demoStage = Math.min(demoStage + 1, DEMO_STAGES.length - 1);
  el('demo-stage').textContent = `Симуляция: ${DEMO_STAGES[demoStage]}. Показания не формируются.`;
  el('demo-next').disabled = demoStage === DEMO_STAGES.length - 1;
});
el('stop-stream').addEventListener('click', async () => {
  if (!transport || !streamActive) return;
  el('stop-stream').disabled = true;
  try {
    await sendControl('stop');
    streamActive = false;
    recordState('exchange-stop-sent');
    el('stream-status').textContent = 'Команда остановки обмена отправлена.';
    el('demo-next').disabled = true;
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
  link.download = transportMode === 'synthetic' ? 'synthetic-serial-log.jsonl' : 'serial-log.jsonl';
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

