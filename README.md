# Homey Device API

A small Docker service that implements the device-related Homey Web API routes and executes them through the official `homey-api` Node.js client.

It is **not** a reverse proxy. The service creates a local Homey API connection with:

```js
HomeyAPI.createLocalAPI({
  address: process.env.HOMEY_IP,
  token: process.env.HOMEY_API_KEY,
});
```

## Supported endpoints

| Method | Route | SDK operation |
|---|---|---|
| GET | `/api/manager/devices/state` | `devices.getState()` |
| GET | `/api/manager/devices/device` | `devices.getDevices()` |
| GET | `/api/manager/devices/device/:id` | `devices.getDevice()` |
| PUT | `/api/manager/devices/device/:id` | `devices.updateDevice()` |
| DELETE | `/api/manager/devices/device/:id` | `devices.deleteDevice()` |
| GET | `/api/manager/devices/device/:id/settings_obj` | `devices.getDeviceSettingsObj()` |
| PUT | `/api/manager/devices/device/:id/settings` | `devices.setDeviceSettings()` |
| GET | `/api/manager/devices/device/:id/avd` | settings of an Advanced Virtual Device |
| PUT | `/api/manager/devices/device/:id/avd` | change those settings |
| POST | `/api/manager/devices/avd` | add an Advanced Virtual Device |
| GET | `/api/manager/devices/device/:deviceId/capability/:capabilityId` | `devices.getCapabilityValue()` |
| PUT | `/api/manager/devices/device/:deviceId/capability/:capabilityId` | `devices.setCapabilityValue()` |

Device deletion is disabled unless `ALLOW_DESTRUCTIVE_OPERATIONS=true`.

Group endpoints are intentionally excluded because this service is limited to individual devices.

## Advanced Virtual Devices

The fields, options and icons of an AVD (app `nl.qluster-it.DeviceCapabilities`) are not in the device settings. The `avd` route reads and saves them through a repair session, like the app's own maintenance screen, and refuses any other device. The Homey API key needs the `homey.device` scope.

`PUT` takes `{"settings": {"button1Name": "New name"}}` and changes only those keys. It returns `before` and the new `settings`; keep `before`, and send it back with `"replace": true` to undo. Changing a field's type or icon gives it another capability id, which breaks flows that use the field. The app hides errors per field, so check the device's capabilities afterwards.

`POST /api/manager/devices/avd` takes `{"name": "…", "zone": "<zone id>", "icon": "Other/measure_humidity.svg"}` (`icon` is one of the app's own icons, as folder and file) and returns the new device's `id`. It has no fields yet: add them with `PUT`. A name that another AVD already has gives a 409.

## Start

```bash
cp .env.example .env
nano .env
docker compose up -d --build
```

Health check:

```bash
curl http://raspberry-pi-ip:3000/health
```

## Authentication

When `PROXY_API_KEY` is set, supply it to every API request:

```http
Authorization: Bearer your-proxy-api-key
```

The Homey API key is never sent by the client. It remains inside the container.

## Examples

List devices:

```bash
curl \
  -H 'Authorization: Bearer YOUR_PROXY_API_KEY' \
  http://raspberry-pi-ip:3000/api/manager/devices/device
```

Read a light state:

```bash
curl \
  -H 'Authorization: Bearer YOUR_PROXY_API_KEY' \
  http://raspberry-pi-ip:3000/api/manager/devices/device/DEVICE_ID/capability/onoff
```

Turn a light on:

```bash
curl -X PUT \
  -H 'Authorization: Bearer YOUR_PROXY_API_KEY' \
  -H 'Content-Type: application/json' \
  --data '{"value":true}' \
  http://raspberry-pi-ip:3000/api/manager/devices/device/DEVICE_ID/capability/onoff
```

Dim to 50%:

```bash
curl -X PUT \
  -H 'Authorization: Bearer YOUR_PROXY_API_KEY' \
  -H 'Content-Type: application/json' \
  --data '{"value":0.5}' \
  http://raspberry-pi-ip:3000/api/manager/devices/device/DEVICE_ID/capability/dim
```

## Companion

Use the Generic HTTP connection. For example:

- Method: `PUT`
- URL: `http://raspberry-pi-ip:3000/api/manager/devices/device/DEVICE_ID/capability/onoff`
- Header: `Authorization: Bearer YOUR_PROXY_API_KEY`
- Header: `Content-Type: application/json`
- Body: `{"value":true}`
