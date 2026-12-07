// Input checks for a draft kept only in the current browser tab.
export function validateDraft(input) {
  const name = String(input.name ?? '').trim();
  const id = String(input.id ?? '').trim();
  const reference = String(input.reference ?? 'northseek');
  const numeric = ['depth', 'latitude', 'longitude', 'northing', 'easting', 'elevation', 'gridCorrection', 'holdoff'];
  const values = Object.fromEntries(numeric.map((key) => [key, Number(input[key])]));
  if (!name || !id || name.length > 80 || id.length > 80) throw new RangeError('Укажите скважину и название исследования.');
  if (numeric.some((key) => input[key] === '' || input[key] == null || !Number.isFinite(values[key]))) throw new RangeError('Заполните числовые поля.');
  if (values.depth < 0 || Math.abs(values.latitude) > 90 || Math.abs(values.longitude) > 180) throw new RangeError('Проверьте глубину и координаты.');
  if (values.holdoff < 1 || values.holdoff > 60) throw new RangeError('Время ожидания: от 1 до 60 минут.');
  if (!['northseek', 'reference', 'rigaligner'].includes(reference)) throw new RangeError('Неизвестный стартовый ориентир.');
  let referenceAzimuth = null;
  if (reference === 'reference') {
    referenceAzimuth = Number(input.referenceAzimuth);
    if (input.referenceAzimuth === '' || !Number.isFinite(referenceAzimuth) || referenceAzimuth < 0 || referenceAzimuth >= 360) throw new RangeError('Введите азимут ориентира от 0 до 360°.');
  }
  return { name, id, reference, referenceAzimuth, ...values };
}
