// Settings of an Advanced Virtual Device (app nl.qluster-it.DeviceCapabilities).
// They live in the device's store and are only reachable through a pair or repair session,
// the way the app's own screens do it.
const AVD_DRIVER = 'homey:app:nl.qluster-it.DeviceCapabilities:virtualdevice';
const TIMEOUT = 60_000;

let queue = Promise.resolve();

function failure(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

/** One session at a time: a save sends the whole set of settings. */
function inTurn(work) {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

async function withSession(api, pairsession, work) {
  const session = await api.drivers.createPairSession({ pairsession: { driverId: AVD_DRIVER, ...pairsession } });
  const emit = (event, data) => api.drivers.emitPairingEvent({ id: session.id, event, data, $timeout: TIMEOUT });

  try {
    return await work(emit, session);
  } finally {
    await api.drivers.deletePairSession({ id: session.id })
      .catch(error => console.warn('Closing the session failed:', error.message));
  }
}

async function withRepairSession(api, id, work) {
  const device = await api.devices.getDevice({ id });
  if (device.driverId !== AVD_DRIVER) {
    throw failure(400, 'This device is not an Advanced Virtual Device.');
  }

  return withSession(api, { type: 'repair', deviceId: id }, work);
}

async function load(emit) {
  const result = await emit('virtualdevicesettings_load', null);
  const settings = result?.settings;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) || !Object.keys(settings).length) {
    throw failure(502, 'The AVD app returned no settings.');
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

async function listAvds(api) {
  return Object.values(await api.devices.getDevices()).filter(device => device.driverId === AVD_DRIVER);
}

/** Adds an AVD without fields, like the app's own pairing screen; `icon` is one of the app's icons ("Folder/file.svg"). */
export function createAvd(api, { name, zone, icon }) {
  return inTurn(async () => {
    const before = await listAvds(api);
    // A second try after a timeout must not make a second device.
    if (before.some(device => device.name === name)) {
      throw failure(409, 'There already is an Advanced Virtual Device with this name.');
    }

    await withSession(api, { type: 'pair', zoneId: zone }, async (emit, session) => {
      const { defaultIcons } = await emit('virtualdeviceicons_load', null) ?? {};
      const known = Object.values(defaultIcons ?? {}).some(folder => folder.icons?.includes(icon));
      if (!known) throw failure(400, 'The AVD app has no icon with this name.');

      const device = await emit('icon_picked', { icon, name });
      if (!device?.data?.id) throw failure(502, 'The AVD app returned no device.');
      await api.drivers.createPairSessionDevice({ id: session.id, device: { ...device, name, zone }, $timeout: TIMEOUT });
    });

    const known = new Set(before.map(device => device.id));
    const created = (await listAvds(api)).find(device => !known.has(device.id) && device.name === name);
    if (!created) throw failure(502, 'The new device is not in Homey.');
    return { id: created.id, name: created.name, zone: created.zone };
  });
}
