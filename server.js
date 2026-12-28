import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { URL } from 'node:url';
import { HomeyAPI } from 'homey-api';
import { createAvd, getAvdSettings, setAvdSettings } from './avd.js';

const port = parsePositiveInteger(process.env.PORT, 3000);
const maxBodyBytes = parsePositiveInteger(process.env.MAX_BODY_BYTES, 1_048_576);
const homeyAddress = normalizeHomeyAddress(requireEnv('HOMEY_IP'));
const homeyApiKey = requireEnv('HOMEY_API_KEY');
const proxyApiKey = process.env.PROXY_API_KEY?.trim() || null;
const allowDestructiveOperations = parseBoolean(
  process.env.ALLOW_DESTRUCTIVE_OPERATIONS,
  false,
);

let homey;
let connectingPromise;

async function getHomey() {
  if (homey) return homey;

  if (!connectingPromise) {
    connectingPromise = HomeyAPI.createLocalAPI({
      address: homeyAddress,
      token: homeyApiKey,
      debug: process.env.DEBUG_HOMEY_API === 'true'
        ? (...args) => console.debug('[homey-api]', ...args)
        : null,
    })
      .then(api => {
        homey = api;
        console.log(`Connected to Homey at ${homeyAddress}`);
        return api;
      })
      .catch(error => {
        connectingPromise = null;
        throw error;
      });
  }

  return connectingPromise;
}

const server = http.createServer(async (request, response) => {
  const startedAt = Date.now();

  try {
    const requestUrl = new URL(
      request.url ?? '/',
      `http://${request.headers.host ?? 'localhost'}`,
    );

    if (request.method === 'GET' && requestUrl.pathname === '/health') {
      return sendJson(response, 200, {
        status: 'ok',
        homeyAddress,
        connected: Boolean(homey),
        proxyAuthentication: proxyApiKey ? 'enabled' : 'disabled',
      });
    }

    if (!isAuthorized(request)) {
      response.setHeader('WWW-Authenticate', 'Bearer');
      return sendJson(response, 401, {
        error: 'Unauthorized',
        message: 'Supply PROXY_API_KEY as a Bearer token.',
      });
    }

    const api = await getHomey();
    const body = await readJsonBody(request);
    const result = await routeDeviceRequest({
      api,
      method: request.method ?? 'GET',
      pathname: requestUrl.pathname,
      body,
    });

    sendJson(response, result.statusCode, result.body);
  } catch (error) {
    const statusCode = toStatusCode(error);

    console.error({
      method: request.method,
      url: request.url,
      statusCode,
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.stack : String(error),
    });

    if (!response.headersSent) {
      sendJson(response, statusCode, {
        error: statusName(statusCode),
        message: error instanceof Error ? error.message : String(error),
      });
    } else {
      response.destroy(error instanceof Error ? error : undefined);
    }
  }
});

server.listen(port, '0.0.0.0', () => {
  console.log(`Homey device API listening on http://0.0.0.0:${port}`);
  console.log(`Homey target: ${homeyAddress}`);
  console.log('Only /api/manager/devices device endpoints are implemented.');

  if (!proxyApiKey) {
    console.warn(
      'WARNING: PROXY_API_KEY is not set. Anyone who can reach this port can control Homey devices.',
    );
  }

  getHomey().catch(error => {
    console.error('Initial Homey connection failed:', error.message);
  });
});

server.on('clientError', (error, socket) => {
  console.warn('Client error:', error.message);
  socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

async function routeDeviceRequest({ api, method, pathname, body }) {
  const segments = pathname.split('/').filter(Boolean).map(decodeURIComponent);

  // GET /api/manager/devices/state
  if (
    method === 'GET' &&
    matches(segments, ['api', 'manager', 'devices', 'state'])
  ) {
    return ok(await api.devices.getState());
  }

  // GET /api/manager/devices/device
  if (
    method === 'GET' &&
    matches(segments, ['api', 'manager', 'devices', 'device'])
  ) {
    return ok(await api.devices.getDevices());
  }

  // POST /api/manager/devices/avd
  if (
    method === 'POST' &&
    matches(segments, ['api', 'manager', 'devices', 'avd'])
  ) {
    requireObject(body, 'Request body');
    for (const key of ['name', 'zone', 'icon']) requireText(body[key], key);
    return ok(await createAvd(api, body));
  }

  // Remaining routes start with /api/manager/devices/device/:id
  if (
    segments.length >= 5 &&
    matches(segments.slice(0, 4), ['api', 'manager', 'devices', 'device'])
  ) {
    const id = segments[4];

    // GET /api/manager/devices/device/:id
    if (method === 'GET' && segments.length === 5) {
      return ok(await api.devices.getDevice({ id }));
    }

    // PUT /api/manager/devices/device/:id
    if (method === 'PUT' && segments.length === 5) {
      requireObject(body, 'Request body');
      return ok(await api.devices.updateDevice({
        id,
        device: body,
      }));
    }

    // DELETE /api/manager/devices/device/:id
    if (method === 'DELETE' && segments.length === 5) {
      assertDestructiveOperationsAllowed();
      await api.devices.deleteDevice({ id });
      return noContent();
    }

    // GET /api/manager/devices/device/:id/settings_obj
    if (
      method === 'GET' &&
      segments.length === 6 &&
      segments[5] === 'settings_obj'
    ) {
      return ok(await api.devices.getDeviceSettingsObj({ id }));
    }

    // PUT /api/manager/devices/device/:id/settings
    if (
      method === 'PUT' &&
      segments.length === 6 &&
      segments[5] === 'settings'
    ) {
      requireObject(body, 'Request body');
      const settings = Object.hasOwn(body, 'settings') ? body.settings : body;
      requireObject(settings, 'settings');

      return ok(await api.devices.setDeviceSettings({
        id,
        settings,
      }));
    }

    // GET/PUT /api/manager/devices/device/:id/avd
    if (segments.length === 6 && segments[5] === 'avd') {
      if (method === 'GET') return ok(await getAvdSettings(api, id));

      if (method === 'PUT') {
        requireObject(body, 'Request body');
        requireObject(body.settings, 'settings');
        return ok(await setAvdSettings(api, id, body.settings, body.replace === true));
      }
    }

    // GET/PUT /api/manager/devices/device/:deviceId/capability/:capabilityId
    if (
      segments.length === 7 &&
      segments[5] === 'capability'
    ) {
      const deviceId = id;
      const capabilityId = segments[6];

      if (method === 'GET') {
        return ok(await api.devices.getCapabilityValue({
          deviceId,
          capabilityId,
        }));
      }

      if (method === 'PUT') {
        requireObject(body, 'Request body');

        if (!Object.hasOwn(body, 'value')) {
          throw httpError(400, 'Request body must contain a "value" property.');
        }

        return ok(await api.devices.setCapabilityValue({
          deviceId,
          capabilityId,
          value: body.value,
          ...(body.opts !== undefined ? { opts: body.opts } : {}),
          ...(body.transactionId !== undefined
            ? { transactionId: body.transactionId }
            : {}),
        }));
      }
    }
  }

  throw httpError(
    404,
    'Unknown endpoint. This service only implements Homey device endpoints.',
  );
}

function isAuthorized(request) {
  if (!proxyApiKey) return true;

  const authorization = request.headers.authorization;
  if (typeof authorization !== 'string') return false;

  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  if (!match) return false;

  const supplied = Buffer.from(match[1]);
  const expected = Buffer.from(proxyApiKey);

  return supplied.length === expected.length &&
    timingSafeEqual(supplied, expected);
}

function readJsonBody(request) {
  if (request.method === 'GET' || request.method === 'HEAD') {
    return Promise.resolve(undefined);
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;

    request.on('data', chunk => {
      length += chunk.length;

      if (length > maxBodyBytes) {
        reject(httpError(413, `Request body exceeds ${maxBodyBytes} bytes.`));
        request.destroy();
        return;
      }

      chunks.push(chunk);
    });

    request.on('end', () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }

      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(httpError(400, 'Request body is not valid JSON.'));
      }
    });

    request.on('error', reject);
  });
}

function sendJson(response, statusCode, value) {
  response.statusCode = statusCode;

  if (statusCode === 204) {
    response.end();
    return;
  }

  const body = Buffer.from(`${JSON.stringify(value, jsonReplacer)}\n`);
  response.setHeader('content-type', 'application/json; charset=utf-8');
  response.setHeader('content-length', String(body.length));
  response.end(body);
}

function jsonReplacer(key, value) {
  if (key === 'homey' || key === 'manager') return undefined;
  if (typeof value === 'bigint') return value.toString();
  return value;
}

function ok(body) {
  return { statusCode: 200, body: body ?? null };
}

function noContent() {
  return { statusCode: 204, body: undefined };
}

function matches(actual, expected) {
  return actual.length === expected.length &&
    actual.every((value, index) => value === expected[index]);
}

function requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw httpError(400, `${label} must be a JSON object.`);
  }
}

function requireText(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw httpError(400, `${label} must be a non-empty string.`);
  }
}

function assertDestructiveOperationsAllowed() {
  if (!allowDestructiveOperations) {
    throw httpError(
      403,
      'Device deletion is disabled. Set ALLOW_DESTRUCTIVE_OPERATIONS=true to enable it.',
    );
  }
}

function normalizeHomeyAddress(value) {
  const withProtocol = /^[a-z][a-z\d+.-]*:\/\//i.test(value)
    ? value
    : `http://${value}`;

  const url = new URL(withProtocol);
  url.pathname = '/';
  url.search = '';
  url.hash = '';

  return url.origin;
}

function requireEnv(name) {
  const value = process.env[name]?.trim();

  if (!value) {
    console.error(`Missing required environment variable: ${name}`);
    process.exit(1);
  }

  return value;
}

function parsePositiveInteger(value, fallback) {
  if (value === undefined || value === '') return fallback;

  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Expected a positive integer, received: ${value}`);
  }

  return parsed;
}

function parseBoolean(value, fallback) {
  if (value === undefined || value === '') return fallback;
  if (/^(true|1|yes)$/i.test(value)) return true;
  if (/^(false|0|no)$/i.test(value)) return false;
  throw new Error(`Expected a boolean, received: ${value}`);
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function toStatusCode(error) {
  if (Number.isInteger(error?.statusCode)) return error.statusCode;
  if (Number.isInteger(error?.status)) return error.status;

  const message = String(error?.message ?? '');

  if (/not found/i.test(message)) return 404;
  if (/unauthori[sz]ed|forbidden|token/i.test(message)) return 502;
  if (/timeout|timed out/i.test(message)) return 504;

  return 502;
}

function statusName(statusCode) {
  return {
    400: 'Bad Request',
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    413: 'Payload Too Large',
    502: 'Bad Gateway',
    504: 'Gateway Timeout',
  }[statusCode] ?? 'Error';
}
