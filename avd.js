// Settings of an Advanced Virtual Device (app nl.qluster-it.DeviceCapabilities).
// They live in the device's store and are only reachable through a repair session,
// the way the app's own maintenance screen does it.
const AVD_DRIVER = 'homey:app:nl.qluster-it.DeviceCapabilities:virtualdevice';
const TIMEOUT = 60_000;

let queue = Promise.resolve();

/** One session at a time: a save sends the whole set of settings. */
function inTurn(work) {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

async function withRepairSession(api, id, work) {
  const device = await api.devices.getDevice({ id });
  if (device.driverId !== AVD_DRIVER) {
    throw Object.assign(new Error('This device is not an Advanced Virtual Device.'), { statusCode: 400 });
  }

  const session = await api.drivers.createPairSession({
    pairsession: { type: 'repair', driverId: AVD_DRIVER, deviceId: id },
  });
  const emit = (event, data) => api.drivers.emitPairingEvent({ id: session.id, event, data, $timeout: TIMEOUT });

  try {
    return await work(emit);
  } finally {
    await api.drivers.deletePairSession({ id: session.id })
      .catch(error => console.warn('Closing the repair session failed:', error.message));
  }
}

async function load(emit) {
  const result = await emit('virtualdevicesettings_load', null);
  const settings = result?.settings;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) || !Object.keys(settings).length) {
    throw Object.assign(new Error('The AVD app returned no settings.'), { statusCode: 502 });
  }
  return settings;
}

export function getAvdSettings(api, id) {
  return inTurn(() => withRepairSession(api, id, async emit => ({ settings: await load(emit) })));
}

/** Changes only the given keys; `replace` puts back a complete set, such as an earlier `before`. */
export function setAvdSettings(api, id, settings, replace = false) {
  return inTurn(() => withRepairSession(api, id, async emit => {
    const before = await load(emit);
    await emit('virtualdevicesettings_save', replace ? settings : { ...before, ...settings });
    return { before, settings: await load(emit) };
  }));
}
