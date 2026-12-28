import test from 'node:test';
import assert from 'node:assert/strict';
import { createAvd, getAvdSettings, setAvdSettings } from './avd.js';

const DRIVER = 'homey:app:nl.qluster-it.DeviceCapabilities:virtualdevice';

function fakeHomey({ driverId = DRIVER, settings = { cls: 'other', button1Name: 'A' }, failSave = false } = {}) {
  const state = { settings, open: 0, most: 0, events: [] };
  return {
    state,
    devices: { getDevice: async () => ({ driverId }) },
    drivers: {
      createPairSession: async () => {
        state.open += 1;
        state.most = Math.max(state.most, state.open);
        return { id: 's' };
      },
      deletePairSession: async () => { state.open -= 1; },
      emitPairingEvent: async ({ event, data }) => {
        state.events.push(event);
        if (event === 'virtualdevicesettings_load') return { settings: state.settings };
        if (failSave) throw new Error('no');
        state.settings = data;
        return data;
      },
    },
  };
}

test('reads the settings and closes the session', async () => {
  const api = fakeHomey();
  assert.deepEqual(await getAvdSettings(api, 'x'), { settings: { cls: 'other', button1Name: 'A' } });
  assert.equal(api.state.open, 0);
});

test('changes only the given keys and returns what was there', async () => {
  const api = fakeHomey();
  assert.deepEqual(await setAvdSettings(api, 'x', { button1Name: 'B' }), {
    before: { cls: 'other', button1Name: 'A' },
    settings: { cls: 'other', button1Name: 'B' },
  });
});

test('replace puts back a complete set', async () => {
  const api = fakeHomey({ settings: { cls: 'other', button1Name: 'A', text1Name: 'new' } });
  const { settings } = await setAvdSettings(api, 'x', { cls: 'other', button1Name: 'A' }, true);
  assert.deepEqual(settings, { cls: 'other', button1Name: 'A' });
});

test('refuses other devices without opening a session', async () => {
  const api = fakeHomey({ driverId: 'homey:app:x:lamp' });
  await assert.rejects(setAvdSettings(api, 'x', {}), { statusCode: 400 });
  assert.equal(api.state.most, 0);
});

test('never saves when the settings could not be read', async () => {
  const api = fakeHomey({ settings: {} });
  await assert.rejects(setAvdSettings(api, 'x', { button1Name: 'B' }), { statusCode: 502 });
  assert.deepEqual(api.state.events, ['virtualdevicesettings_load']);
});

test('closes the session after a failed save, and takes turns', async () => {
  const api = fakeHomey({ failSave: true });
  await assert.rejects(setAvdSettings(api, 'x', { button1Name: 'B' }));
  assert.equal(api.state.open, 0);
  await Promise.all([getAvdSettings(api, 'x'), getAvdSettings(api, 'x')]);
  assert.equal(api.state.most, 1);
});

function fakePairing() {
  const api = fakeHomey();
  const devices = { a: { id: 'a', name: 'Old', driverId: DRIVER, zone: 'z' } };
  api.devices.getDevices = async () => devices;
  api.drivers.emitPairingEvent = async ({ event, data }) => event === 'virtualdeviceicons_load'
    ? { defaultIcons: { Other: { icons: ['Other/drop.svg'] } } }
    : { name: data.name, data: { id: 'DeviceCapabilityVirtualDevice_2' }, icon: 'path.svg' };
  api.drivers.createPairSessionDevice = async ({ device }) => {
    devices.b = { id: 'b', driverId: DRIVER, ...device };
  };
  return { api, devices };
}

test('creates a device with a name, zone and icon', async () => {
  const { api, devices } = fakePairing();
  assert.deepEqual(await createAvd(api, { name: 'New', zone: 'z', icon: 'Other/drop.svg' }), { id: 'b', name: 'New', zone: 'z' });
  assert.equal(devices.b.icon, 'path.svg');
  assert.equal(api.state.open, 0);
});

test('creates nothing with a name that exists or an unknown icon', async () => {
  const { api, devices } = fakePairing();
  await assert.rejects(createAvd(api, { name: 'Old', zone: 'z', icon: 'Other/drop.svg' }), { statusCode: 409 });
  await assert.rejects(createAvd(api, { name: 'New', zone: 'z', icon: 'x.svg' }), { statusCode: 400 });
  assert.deepEqual(Object.keys(devices), ['a']);
  assert.equal(api.state.open, 0);
});
