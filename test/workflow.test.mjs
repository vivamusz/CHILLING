import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDraft } from '../workflow.mjs';

const valid = {
  name: 'Demo', id: 'Test-1', depth: '0', latitude: '0', longitude: '0',
  northing: '0', easting: '0', elevation: '0', gridCorrection: '0',
  reference: 'northseek', referenceAzimuth: '', holdoff: '1',
};

test('survey draft accepts zero coordinates and stays a plain local value', () => {
  assert.deepEqual(validateDraft(valid), {
    name: 'Demo', id: 'Test-1', depth: 0, latitude: 0, longitude: 0,
    northing: 0, easting: 0, elevation: 0, gridCorrection: 0,
    reference: 'northseek', referenceAzimuth: null, holdoff: 1,
  });
});

test('survey draft rejects missing values and invalid ranges', () => {
  for (const override of [
    { latitude: '' }, { latitude: '91' }, { longitude: '-181' },
    { depth: '-1' }, { holdoff: '0' }, { reference: 'unknown' },
    { reference: 'reference', referenceAzimuth: '' },
    { reference: 'reference', referenceAzimuth: '360' },
  ]) assert.throws(() => validateDraft({ ...valid, ...override }), RangeError);
  assert.equal(validateDraft({ ...valid, reference: 'reference', referenceAzimuth: '45' }).referenceAzimuth, 45);
});
