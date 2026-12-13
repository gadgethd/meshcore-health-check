import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createRequire } from 'node:module';

import { buildGroupTextEnvelope } from './support/build-meshcore-fixture.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(TEST_DIR, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-health-check-test-'));
const observerFile = path.join(tempDir, 'observer.json');
const observerActivityFile = path.join(tempDir, 'observer-activity.json');
const resultsFile = path.join(tempDir, 'session-results.json');
fs.writeFileSync(observerFile, '{}\n', 'utf8');
fs.writeFileSync(observerActivityFile, '{\n  "version": 1,\n  "observers": {}\n}\n', 'utf8');
fs.writeFileSync(resultsFile, '{\n  "version": 1,\n  "sessions": []\n}\n', 'utf8');

process.env.MESH_HEALTH_DISABLE_RUNTIME = 'true';
process.env.TURNSTILE_ENABLED = 'false';
process.env.LOG_LEVEL = 'info';
process.env.OBSERVERS_FILE = observerFile;
process.env.OBSERVER_ACTIVITY_FILE = observerActivityFile;
process.env.RESULTS_FILE = resultsFile;
process.env.APP_TITLE = 'MeshCore Observer Coverage';
process.env.APP_EYEBROW = 'MeshCore Observer Coverage';
process.env.APP_DESCRIPTION = 'Generate a test code, send it to the configured channel, and watch observer coverage build in real time.';
process.env.DASH_BROKER_HOST = 'mqtt.example.test:443';
process.env.CORESCOPE_URL = 'https://analyzer.example.test';
process.env.CARTO_BASEMAP_KEY = 'test-carto-key';
process.env.EXTERNAL_LINK_URL = 'javascript:alert(1)';
process.env.TEST_CHANNEL_NAME = 'health-check';
process.env.TEST_CHANNEL_SECRET = 'E6D973AAC5101145AD3A3F3A0B3D52EB';
process.env.OBSERVER_RETENTION_SECONDS = '14400';
process.env.OBSERVER_HASH_DISPLAY_BYTES = '1';

const FAKE_WORCESTER_OBSERVER_KEY = 'DEC0DE0000000000000000000000000000000000000000000000000000000001';
const FAKE_WORCESTER_ADVERT_HEX = 'feedfacecafebeef';
const require = createRequire(import.meta.url);
const { MeshCorePacketDecoder } = require('@michaelhart/meshcore-decoder');
const originalDecodeMeshCorePacket = MeshCorePacketDecoder.decode;
MeshCorePacketDecoder.decode = function decodeWithSyntheticAdvert(hex, options) {
  if (String(hex || '').toLowerCase() === FAKE_WORCESTER_ADVERT_HEX) {
    return {
      messageHash: 'FA1ECAFE',
      routeType: 1,
      payloadType: 4,
      pathLength: 0,
      pathHashSize: 1,
      path: [],
      payload: {
        decoded: {
          type: 4,
          isValid: true,
          publicKey: FAKE_WORCESTER_OBSERVER_KEY,
          appData: {
            hasLocation: true,
            hasName: true,
            location: { latitude: 42.2626, longitude: -71.8023 },
            name: 'Worcester Test Observer',
          },
        },
      },
      isValid: true,
    };
  }
  return originalDecodeMeshCorePacket.call(this, hex, options);
};

const serverModule = await import(
  `${pathToFileURL(path.join(REPO_DIR, 'server.js')).href}?test=${Date.now()}`
);

const {
  flushScheduledWrites,
  ingestMqttMessage,
  server,
  resetTestState,
} = serverModule;
const packetFixture = JSON.parse(
  fs.readFileSync(path.join(TEST_DIR, 'fixtures/grouptext-message.json'), 'utf8'),
);

test('geolocation policy permits only this origin', async () => {
  const response = await fetch(`${baseUrl}/app`);
  assert.match(response.headers.get('permissions-policy'), /geolocation=\(self\)/);
});

let baseUrl = '';

before(async () => {
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

beforeEach(() => {
  resetTestState();
});

after(async () => {
  await flushScheduledWrites();
  await new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('GET /api/bootstrap returns site and channel configuration', async () => {
  const response = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(response.status, 200);

  const payload = await response.json();
  assert.equal(payload.site.title, 'MeshCore Observer Coverage');
  assert.equal(payload.site.version, '1.4.3');
  assert.equal(payload.site.coreScopeUrl, 'https://analyzer.example.test');
  assert.equal(payload.site.externalLinkUrl, '');
  assert.equal(payload.testChannel.name, 'health-check');
  assert.equal(payload.testChannel.hash, '99');
  assert.equal(payload.turnstile.enabled, false);
  assert.equal(payload.mqtt.broker, 'mqtt.example.test:443');
  assert.equal(payload.results.retentionSeconds, 604800);
  assert.equal(payload.observerStats.hashDisplayBytes, 1);
  assert.equal(payload.observerStats.nearbyDefaultRadius, 100);
  assert.equal(payload.map.cartoBasemapKey, 'test-carto-key');
  assert.equal(payload.map.darkBasemapAvailable, true);
});

test('GET /app includes server-rendered social meta tags', async () => {
  const response = await fetch(`${baseUrl}/app`, {
    redirect: 'manual',
  });
  assert.equal(response.status, 200);

  const html = await response.text();
  assert.match(html, /<meta property="og:title" content="MeshCore Observer Coverage">/);
  assert.match(html, /<meta property="og:image" content="http:\/\/127\.0\.0\.1:\d+\/logo\.png">/);
  assert.match(html, /<meta name="twitter:title" content="MeshCore Observer Coverage">/);
  assert.match(html, /src="\/app\.js\?v=1\.4\.3"/);
  assert.match(html, /href="\/styles\.css\?v=1\.4\.3"/);
  assert.match(response.headers.get('content-security-policy'), /img-src 'self' data: blob:/);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
});

test('GET /manifest.webmanifest returns installable app metadata', async () => {
  const response = await fetch(`${baseUrl}/manifest.webmanifest`);
  assert.equal(response.status, 200);

  const payload = await response.json();
  assert.equal(payload.name, 'Mesh Reach');
  assert.equal(payload.short_name, 'Mesh Reach');
  assert.equal(payload.display, 'standalone');
  assert.equal(payload.start_url, '/');
  assert.equal(payload.icons[0].src, '/logo.png');
});

test('unknown APIs and missing assets return 404 instead of the app shell', async () => {
  const apiResponse = await fetch(`${baseUrl}/api/does-not-exist`, {
    headers: { accept: 'application/json' },
  });
  assert.equal(apiResponse.status, 404);
  assert.deepEqual(await apiResponse.json(), { error: 'not_found' });

  const assetResponse = await fetch(`${baseUrl}/missing-dashboard.js`);
  assert.equal(assetResponse.status, 404);
  assert.match(assetResponse.headers.get('content-type') || '', /^text\/plain/);
  assert.equal(await assetResponse.text(), 'Not found');
});

test('GET /share/:sessionId returns the dashboard shell', async () => {
  const response = await fetch(`${baseUrl}/share/example-session`, {
    redirect: 'manual',
  });
  assert.equal(response.status, 200);

  const html = await response.text();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(html, /Shared MeshCore coverage result/);
  assert.match(html, /Start your own check/);
  assert.match(html, /src="\/app\.js\?v=1\.4\.3"/);
});

test('invalid tile URLs return an uncached 404 instead of the dashboard shell', async () => {
  const response = await fetch(`${baseUrl}/tiles/osm/20/0/0.png`);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(await response.text(), '');
});

test('tile requests remain rate limited even for invalid coordinates', async () => {
  for (let count = 0; count < 600; count += 1) {
    const response = await fetch(`${baseUrl}/tiles/invalid`);
    assert.equal(response.status, 404);
  }
  const limited = await fetch(`${baseUrl}/tiles/invalid`);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('cache-control'), 'no-store');
});

test('POST /api/sessions creates a session and GET returns it', async () => {
  const createResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: '{}',
  });

  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();
  assert.match(created.code, /^MHC-[0-9A-F]{6}$/);
  assert.equal(created.status, 'waiting');
  assert.equal(created.maxUses, 3);
  assert.match(created.sharePath, new RegExp(`^/share/${created.id}$`));
  assert.equal(created.shareUrl, `${baseUrl}/share/${created.id}`);
  assert.ok(created.resultExpiresAt >= created.createdAt + 604799000);

  const sessionResponse = await fetch(`${baseUrl}/api/sessions/${created.id}`);
  assert.equal(sessionResponse.status, 200);
  assert.equal(sessionResponse.headers.get('cache-control'), 'no-store');

  const session = await sessionResponse.json();
  assert.equal(session.id, created.id);
  assert.equal(session.code, created.code);
  assert.equal(session.channelHash, '');
  assert.equal(session.shareUrl, `${baseUrl}/share/${created.id}`);
});

test('GET /api/sessions batches tracked session reads', async () => {
  const createResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();

  const response = await fetch(
    `${baseUrl}/api/sessions?ids=${encodeURIComponent(`${created.id},missing-session`)}`,
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.sessions.length, 2);
  assert.equal(payload.sessions[0].session.id, created.id);
  assert.equal(payload.sessions[1].missing, true);
});

test('created sessions are persisted in the results file', async () => {
  const createResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: '{}',
  });

  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();

  await new Promise((resolve) => setTimeout(resolve, 300));

  const stored = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));
  assert.equal(stored.version, 1);
  assert.ok(Array.isArray(stored.sessions));
  const session = stored.sessions.find((entry) => entry.id === created.id);
  assert.equal(session?.code, created.code);
  assert.equal(session?.status, 'waiting');
});

test('rapid session updates leave one complete atomic results document', async () => {
  const createResponses = await Promise.all(
    Array.from({ length: 12 }, () => fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })),
  );
  assert.equal(createResponses.every((response) => response.status === 201), true);
  const created = await Promise.all(createResponses.map((response) => response.json()));

  await flushScheduledWrites();

  const stored = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));
  assert.equal(stored.version, 1);
  assert.deepEqual(
    new Set(stored.sessions.map((session) => session.id)),
    new Set(created.map((session) => session.id)),
  );
  assert.deepEqual(
    fs.readdirSync(tempDir).filter((name) => name.startsWith('session-results.json.') && name.endsWith('.tmp')),
    [],
  );
});

test('a newer results flush waits behind an in-flight atomic rename', async () => {
  const originalRename = fs.promises.rename;
  let releaseFirstRename = null;
  let signalFirstRename = null;
  let heldFirstRename = false;
  const firstRenameStarted = new Promise((resolve) => {
    signalFirstRename = resolve;
  });
  const firstRenameGate = new Promise((resolve) => {
    releaseFirstRename = resolve;
  });

  fs.promises.rename = async (sourcePath, targetPath) => {
    if (targetPath === resultsFile && !heldFirstRename) {
      heldFirstRename = true;
      signalFirstRename();
      await firstRenameGate;
    }
    return originalRename(sourcePath, targetPath);
  };

  try {
    const firstResponse = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(firstResponse.status, 201);
    const firstSession = await firstResponse.json();

    await Promise.race([
      firstRenameStarted,
      new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error('scheduled results rename did not start')), 2000);
      }),
    ]);

    const secondResponse = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(secondResponse.status, 201);
    const secondSession = await secondResponse.json();

    const flushPromise = flushScheduledWrites();
    releaseFirstRename();
    await flushPromise;

    const stored = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));
    assert.deepEqual(
      new Set(stored.sessions.map((session) => session.id)),
      new Set([firstSession.id, secondSession.id]),
    );
  } finally {
    releaseFirstRename();
    fs.promises.rename = originalRename;
    await flushScheduledWrites();
  }
});

test('POST /api/verify-turnstile returns disabled when turnstile is off', async () => {
  const response = await fetch(`${baseUrl}/api/verify-turnstile`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({ token: 'dummy-token' }),
  });

  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.deepEqual(payload, {
    success: false,
    error: 'turnstile_not_enabled',
  });
});

test('fixture packet ingest matches a session and records observer receipts', async () => {
  const createResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: '{}',
  });

  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();

  const message = packetFixture.messageTemplate.replace('{code}', created.code);
  const envelope = buildGroupTextEnvelope({
    secretHex: process.env.TEST_CHANNEL_SECRET,
    sender: packetFixture.sender,
    message,
    messageHash: packetFixture.messageHash,
    timestamp: packetFixture.timestamp,
    path: packetFixture.path,
  });

  for (const observerKey of packetFixture.observerKeys) {
    ingestMqttMessage(
      `meshcore/BOS/${observerKey}/packets`,
      Buffer.from(JSON.stringify(envelope)),
    );
  }

  const sessionResponse = await fetch(`${baseUrl}/api/sessions/${created.id}`);
  assert.equal(sessionResponse.status, 200);

  const session = await sessionResponse.json();
  assert.equal(session.messageHash, envelope.hash);
  assert.equal(session.sender, packetFixture.sender);
  assert.equal(session.messageBody, message);
  assert.equal(session.channelHash, '99');
  assert.equal(session.observedCount, 2);
  assert.equal(session.receipts.length, 2);
  assert.equal(session.receipts[0].messageHash, envelope.hash);
});

test('MQTT validation rejects malformed payloads and non-public-key topics before activity', async () => {
  const observerKey = 'ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789';
  ingestMqttMessage(
    'meshcore/BOS/ABCD/status',
    Buffer.from(JSON.stringify({ name: 'Invalid Key' })),
  );
  ingestMqttMessage(
    `meshcore/BOS/${observerKey}/status`,
    Buffer.from('{malformed-json'),
  );
  ingestMqttMessage(
    `meshcore/BOS/${observerKey}/packets`,
    Buffer.alloc(64 * 1024 + 1, 0x41),
  );

  const response = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(
    payload.observerDirectory.some((observer) => observer.key === observerKey),
    false,
  );
});

test('receipt matching rejects a wrapper hash that differs from the decoded packet hash', async () => {
  const observerKey = packetFixture.observerKeys[0];
  const createResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();
  const envelope = buildGroupTextEnvelope({
    secretHex: process.env.TEST_CHANNEL_SECRET,
    sender: packetFixture.sender,
    message: `mismatched wrapper ${created.code}`,
    messageHash: '0000000000000000',
    timestamp: packetFixture.timestamp,
  });
  envelope.hash = 'DEADBEEF';

  ingestMqttMessage(
    `meshcore/BOS/${observerKey}/packets`,
    Buffer.from(JSON.stringify(envelope)),
  );

  const sessionResponse = await fetch(`${baseUrl}/api/sessions/${created.id}`);
  assert.equal(sessionResponse.status, 200);
  const session = await sessionResponse.json();
  assert.equal(session.status, 'waiting');
  assert.equal(session.observedCount, 0);
  assert.equal(session.receipts.length, 0);
});

test('firmware hashes verify across routes and share receipts with decoder clients', async () => {
  const response = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(response.status, 201);
  const created = await response.json();
  const options = {
    secretHex: process.env.TEST_CHANNEL_SECRET,
    sender: packetFixture.sender,
    message: `mixed observers ${created.code}`,
    timestamp: packetFixture.timestamp,
  };
  const direct = buildGroupTextEnvelope(options);
  const forwarded = buildGroupTextEnvelope({ ...options, path: ['ABCDEF', '012345'] });
  const hash = createHash('sha256').update('05' + direct.raw.slice(4), 'hex').digest('hex').slice(0, 16);
  const ingest = (index, data) => ingestMqttMessage(
    `meshcore/BOS/${packetFixture.observerKeys[index]}/packets`,
    Buffer.from(JSON.stringify(data)),
  );
  const result = async () => (await fetch(`${baseUrl}/api/sessions/${created.id}`)).json();
  ingest(0, { ...direct, hash: '0000000000000000' });
  assert.equal((await result()).observedCount, 0);
  ingest(0, { ...forwarded, hash });
  ingest(0, { ...direct, hash });
  ingest(1, direct);
  const session = await result();
  assert.equal(session.messageHash, direct.hash);
  assert.equal(session.observedCount, 2);
});

test('fixture packet ingest matches sessions for 3-byte path hashes', async () => {
  const createResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: '{}',
  });

  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();

  const message = `multibyte path ${created.code}`;
  const envelope = buildGroupTextEnvelope({
    secretHex: process.env.TEST_CHANNEL_SECRET,
    sender: 'Packet Tester',
    message,
    messageHash: 'AB12CD34EF56AB78',
    timestamp: 1760000000,
    path: ['3FA002', '860CCA', 'E0EED9'],
  });

  ingestMqttMessage(
    'meshcore/BOS/AF07FC2005E04D08DDA921E64985E62201BF974AE0B0E35084B804229ED11A2B/packets',
    Buffer.from(JSON.stringify(envelope)),
  );

  const sessionResponse = await fetch(`${baseUrl}/api/sessions/${created.id}`);
  assert.equal(sessionResponse.status, 200);

  const session = await sessionResponse.json();
  assert.equal(session.messageHash, envelope.hash);
  assert.equal(session.sender, 'Packet Tester');
  assert.equal(session.messageBody, message);
  assert.equal(session.repeaterCount, 3);
  assert.deepEqual(session.receipts[0].path.slice(0, 3), ['3FA002', '860CCA', 'E0EED9']);
  assert.equal(session.receipts[0].path.at(-1), 'AF07FC');
});

test('packet path distance is estimated from located observer hops', async () => {
  const pathObservers = [
    {
      key: '3FA0020000000000000000000000000000000000000000000000000000000000',
      name: 'Path Hop One',
      lat: 1,
      lon: 0,
    },
    {
      key: '860CCA0000000000000000000000000000000000000000000000000000000000',
      name: 'Path Hop Two',
      lat: 1,
      lon: 1,
    },
    {
      key: 'E0EED90000000000000000000000000000000000000000000000000000000000',
      name: 'Path Hop Three',
      lat: 1,
      lon: 2,
    },
    {
      key: 'AF07FC2005E04D08DDA921E64985E62201BF974AE0B0E35084B804229ED11A2B',
      name: 'Terminal Observer',
      lat: 1,
      lon: 3,
    },
  ];

  for (const observer of pathObservers) {
    ingestMqttMessage(
      `meshcore/BOS/${observer.key}/status`,
      Buffer.from(JSON.stringify({
        name: observer.name,
        location: {
          latitude: observer.lat,
          longitude: observer.lon,
        },
      })),
    );
  }

  const createResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: '{}',
  });

  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();

  const message = `distance path ${created.code}`;
  const envelope = buildGroupTextEnvelope({
    secretHex: process.env.TEST_CHANNEL_SECRET,
    sender: 'Distance Tester',
    message,
    messageHash: '8899AABBCCDDEEFF',
    timestamp: 1760000050,
    path: ['3FA002', '860CCA', 'E0EED9'],
  });

  ingestMqttMessage(
    `meshcore/BOS/${pathObservers[3].key}/packets`,
    Buffer.from(JSON.stringify(envelope)),
  );

  const sessionResponse = await fetch(`${baseUrl}/api/sessions/${created.id}`);
  assert.equal(sessionResponse.status, 200);

  const session = await sessionResponse.json();
  const receipt = session.receipts[0];
  assert.equal(session.distanceUnit, 'mi');
  assert.equal(receipt.pathDistanceSegments.length, 3);
  assert.equal(receipt.pathDistanceSegments[0].fromLabel, 'Path Hop One');
  assert.equal(receipt.pathDistanceSegments[0].toLabel, 'Path Hop Two');
  assert.match(receipt.pathDistanceText, / mi$/);
  assert.equal(receipt.displayDistanceSource, 'path');
  assert.equal(receipt.displayDistanceText, receipt.pathDistanceText);
  assert.match(session.longestPacketDistanceText, / mi$/);
  assert.equal(session.longestPacketDistance, receipt.pathDistance);
  assert.ok(receipt.pathDistance > 200);
  assert.ok(receipt.pathDistance < 210);
});

test('packet path distance estimates across unknown or unlocated path hops', async () => {
  const locatedObservers = [
    {
      key: '3FA0020000000000000000000000000000000000000000000000000000000000',
      name: 'Gap Anchor One',
      lat: 1,
      lon: 0,
    },
    {
      key: 'AF07FC2005E04D08DDA921E64985E62201BF974AE0B0E35084B804229ED11A2B',
      name: 'Gap Anchor Two',
      lat: 1,
      lon: 3,
    },
  ];

  for (const observer of locatedObservers) {
    ingestMqttMessage(
      `meshcore/BOS/${observer.key}/status`,
      Buffer.from(JSON.stringify({
        name: observer.name,
        location: {
          latitude: observer.lat,
          longitude: observer.lon,
        },
      })),
    );
  }

  const createResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: '{}',
  });

  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();

  const message = `gap distance ${created.code}`;
  const envelope = buildGroupTextEnvelope({
    secretHex: process.env.TEST_CHANNEL_SECRET,
    sender: 'Gap Tester',
    message,
    messageHash: '8877665544332211',
    timestamp: 1760000055,
    path: ['3FA002', 'AAAAAA', 'BBBBBB'],
  });

  ingestMqttMessage(
    `meshcore/BOS/${locatedObservers[1].key}/packets`,
    Buffer.from(JSON.stringify(envelope)),
  );

  const sessionResponse = await fetch(`${baseUrl}/api/sessions/${created.id}`);
  assert.equal(sessionResponse.status, 200);

  const session = await sessionResponse.json();
  const receipt = session.receipts[0];
  assert.equal(receipt.pathDistanceSegments.length, 1);
  assert.equal(receipt.pathDistanceSegments[0].estimated, true);
  assert.equal(receipt.pathDistanceSegments[0].skippedHopCount, 2);
  assert.match(receipt.pathDistanceText, / mi$/);
  assert.ok(receipt.pathDistance > 200);
  assert.ok(receipt.pathDistance < 210);
});

test('longest packet distance falls back to observer span when path hops are unknown', async () => {
  const observerKeys = [
    '1111111111111111111111111111111111111111111111111111111111111111',
    '2222222222222222222222222222222222222222222222222222222222222222',
  ];

  ingestMqttMessage(
    `meshcore/BOS/${observerKeys[0]}/status`,
    Buffer.from(JSON.stringify({
      name: 'Span Observer One',
      location: {
        latitude: 1,
        longitude: 0,
      },
    })),
  );
  ingestMqttMessage(
    `meshcore/BOS/${observerKeys[1]}/status`,
    Buffer.from(JSON.stringify({
      name: 'Span Observer Two',
      location: {
        latitude: 1,
        longitude: 3,
      },
    })),
  );

  const createResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: '{}',
  });

  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();

  for (const [index, observerKey] of observerKeys.entries()) {
    const envelope = buildGroupTextEnvelope({
      secretHex: process.env.TEST_CHANNEL_SECRET,
      sender: 'Span Tester',
      message: `span fallback ${created.code}`,
      messageHash: '9988AABBCCDDEEFF',
      timestamp: 1760000060 + index,
      path: ['AAAA', 'BBBB', observerKey.slice(0, 4)],
    });

    ingestMqttMessage(
      `meshcore/BOS/${observerKey}/packets`,
      Buffer.from(JSON.stringify(envelope)),
    );
  }

  const sessionResponse = await fetch(`${baseUrl}/api/sessions/${created.id}`);
  assert.equal(sessionResponse.status, 200);

  const session = await sessionResponse.json();
  assert.equal(session.longestPacketDistanceSource, 'observer-span');
  assert.equal(session.longestPacketDistancePair.fromLabel, 'Span Observer One');
  assert.equal(session.longestPacketDistancePair.toLabel, 'Span Observer Two');
  assert.equal(session.receipts[0].displayDistanceSource, 'observer-span');
  assert.match(session.receipts[0].displayDistanceText, / mi$/);
  assert.match(session.receipts[0].displayDistanceLabel, /^farthest observer:/);
  assert.match(session.longestPacketDistanceText, / mi$/);
  assert.ok(session.longestPacketDistance > 200);
  assert.ok(session.longestPacketDistance < 210);
});

test('fixture packet ingest matches sessions for 2-byte path hashes', async () => {
  const createResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: '{}',
  });

  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();

  const message = `two byte path ${created.code}`;
  const envelope = buildGroupTextEnvelope({
    secretHex: process.env.TEST_CHANNEL_SECRET,
    sender: 'Packet Tester',
    message,
    messageHash: '11223344AABBCCDD',
    timestamp: 1760000100,
    path: ['3FA0', '860C', 'E0EE'],
  });

  ingestMqttMessage(
    'meshcore/BOS/AF07FC2005E04D08DDA921E64985E62201BF974AE0B0E35084B804229ED11A2B/packets',
    Buffer.from(JSON.stringify(envelope)),
  );

  const sessionResponse = await fetch(`${baseUrl}/api/sessions/${created.id}`);
  assert.equal(sessionResponse.status, 200);

  const session = await sessionResponse.json();
  assert.equal(session.messageHash, envelope.hash);
  assert.equal(session.sender, 'Packet Tester');
  assert.equal(session.messageBody, message);
  assert.equal(session.repeaterCount, 3);
  assert.deepEqual(session.receipts[0].path.slice(0, 3), ['3FA0', '860C', 'E0EE']);
  assert.equal(session.receipts[0].path.at(-1), 'AF07');
});

test('packet activity is persisted for dynamic observer ranking', async () => {
  const observerKey = 'AF07FC2005E04D08DDA921E64985E62201BF974AE0B0E35084B804229ED11A2B';
  const envelope = buildGroupTextEnvelope({
    secretHex: process.env.TEST_CHANNEL_SECRET,
    sender: 'Activity Tester',
    message: 'activity sample',
    messageHash: '9988776655443322',
    timestamp: 1760000200,
  });

  ingestMqttMessage(
    `meshcore/BOS/${observerKey}/packets`,
    Buffer.from(JSON.stringify(envelope)),
  );
  await flushScheduledWrites();

  const stored = JSON.parse(fs.readFileSync(observerActivityFile, 'utf8'));
  const dayKey = new Date().toISOString().slice(0, 10);
  assert.equal(stored.version, 1);
  assert.equal(stored.observers?.[observerKey]?.days?.[dayKey], 1);
  assert.ok(Number(stored.observers?.[observerKey]?.lastPacketAt) > 0);
});

test('observer metadata learns and exposes saved coordinates from mqtt', async () => {
  const observerKey = 'AF07FC2005E04D08DDA921E64985E62201BF974AE0B0E35084B804229ED11A2B';

  ingestMqttMessage(
    `meshcore/BOS/${observerKey}/status`,
    Buffer.from(JSON.stringify({
      name: 'Observer with Coordinates',
      location: {
        latitude: 42.3601,
        longitude: -71.0589,
      },
    })),
  );

  const response = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(response.status, 200);
  const payload = await response.json();
  const observer = payload.observerDirectory.find((entry) => entry.key === observerKey);

  assert.equal(observer?.name, 'Observer with Coordinates');
  assert.equal(observer?.lat, 42.3601);
  assert.equal(observer?.lon, -71.0589);
  assert.equal(observer?.hasLocation, true);
});

test('observer status metadata falls back to origin for observer name', async () => {
  const observerKey = 'ABCDEF11223344556677889900AABBCCDDEEFF00112233445566778899AABBCC';

  ingestMqttMessage(
    `meshcore/BOS/${observerKey}/status`,
    Buffer.from(JSON.stringify({
      origin: 'BUR-FOX-HILL',
      location: {
        latitude: 42.3601,
        longitude: -71.0589,
      },
    })),
  );

  const response = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(response.status, 200);
  const payload = await response.json();
  const observer = payload.observerDirectory.find((entry) => entry.key === observerKey);

  assert.equal(observer?.name, 'BUR-FOX-HILL');
  assert.equal(observer?.lat, 42.3601);
  assert.equal(observer?.lon, -71.0589);
});

test('observer metadata does not rename other observers through origin_id or origin fields', async () => {
  const observerKey = '11223344556677889900AABBCCDDEEFF00112233445566778899AABBCCDDEEFF';
  const otherKey = 'FFEEDDCCBBAA0099887766554433221100FFEEDDCCBBAA009988776655443322';

  ingestMqttMessage(
    `meshcore/BOS/${otherKey}/status`,
    Buffer.from(JSON.stringify({
      name: 'Known Observer Name',
    })),
  );

  ingestMqttMessage(
    `meshcore/BOS/${observerKey}/status`,
    Buffer.from(JSON.stringify({
      origin_id: otherKey,
      origin: 'BUR-FOX-HILL',
      location: {
        latitude: 42.3601,
        longitude: -71.0589,
      },
    })),
  );

  const response = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(response.status, 200);
  const payload = await response.json();
  const observer = payload.observerDirectory.find((entry) => entry.key === observerKey);
  const otherObserver = payload.observerDirectory.find((entry) => entry.key === otherKey);

  assert.equal(observer, undefined);
  assert.equal(otherObserver?.name, 'Known Observer Name');
});

test('observer metadata learns names and coordinates from decoded mesh packets', async () => {
  const observerKey = FAKE_WORCESTER_OBSERVER_KEY;

  ingestMqttMessage(
    `meshcore/BOS/${observerKey}/status`,
    Buffer.from(JSON.stringify({
      name: 'Saved Observer Name',
    })),
  );

  ingestMqttMessage(
    `meshcore/BOS/${observerKey}/packets`,
    Buffer.from(FAKE_WORCESTER_ADVERT_HEX),
  );

  const response = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(response.status, 200);
  const payload = await response.json();
  const observer = payload.observerDirectory.find((entry) => entry.key === observerKey);

  assert.equal(observer?.name, 'Worcester Test Observer');
  assert.equal(observer?.lat, 42.2626);
  assert.equal(observer?.lon, -71.8023);
  assert.equal(observer?.hasLocation, true);
});

test('decoded mesh packet metadata does not attach other nodes to the mqtt observer topic', async () => {
  const observerKey = 'ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789';

  ingestMqttMessage(
    `meshcore/BOS/${observerKey}/packets`,
    Buffer.from(FAKE_WORCESTER_ADVERT_HEX),
  );

  const response = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(response.status, 200);
  const payload = await response.json();
  const observer = payload.observerDirectory.find((entry) => entry.key === observerKey);

  assert.equal(observer, undefined);

  ingestMqttMessage(
    `meshcore/BOS/${FAKE_WORCESTER_OBSERVER_KEY}/status`,
    Buffer.from(JSON.stringify({ origin_id: FAKE_WORCESTER_OBSERVER_KEY })),
  );

  const refreshedResponse = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(refreshedResponse.status, 200);
  const refreshedPayload = await refreshedResponse.json();
  const decodedObserver = refreshedPayload.observerDirectory.find(
    (entry) => entry.key === FAKE_WORCESTER_OBSERVER_KEY,
  );
  assert.equal(decodedObserver?.name, 'Worcester Test Observer');
  assert.equal(decodedObserver?.lat, 42.2626);
  assert.equal(decodedObserver?.lon, -71.8023);
});

test('observer directory excludes observers older than the retention window', async () => {
  const observerKey = 'AF07FC2005E04D08DDA921E64985E62201BF974AE0B0E35084B804229ED11A2B';
  const realNow = Date.now;
  const baseNow = realNow();

  Date.now = () => baseNow;
  try {
    ingestMqttMessage(
      `meshcore/BOS/${observerKey}/status`,
      Buffer.from(JSON.stringify({
        name: 'Stale Observer',
        location: {
          latitude: 42.3601,
          longitude: -71.0589,
        },
      })),
    );
  } finally {
    Date.now = realNow;
  }

  Date.now = () => baseNow + 14401 * 1000;
  try {
    const response = await fetch(`${baseUrl}/api/bootstrap`);
    assert.equal(response.status, 200);
    const payload = await response.json();
    const observer = payload.observerDirectory.find((entry) => entry.key === observerKey);

    assert.equal(observer, undefined);
  } finally {
    Date.now = realNow;
  }
});

test('same active message with a later hash alias does not reset receipts or uses', async () => {
  const firstObserverKey = 'AF07FC2005E04D08DDA921E64985E62201BF974AE0B0E35084B804229ED11A2B';
  const secondObserverKey = 'C689DF3FEB9A7A5EF05E9642C75ABB8C10DF13D974F196027AA7945BEA996FA4';

  const createResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: '{}',
  });

  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();

  const message = `alias test ${created.code}`;
  const firstEnvelope = buildGroupTextEnvelope({
    secretHex: process.env.TEST_CHANNEL_SECRET,
    sender: 'Alias Tester',
    message,
    messageHash: '438DD45E5436A421',
    timestamp: 1762000000,
    path: ['11'],
  });
  const aliasEnvelope = buildGroupTextEnvelope({
    secretHex: process.env.TEST_CHANNEL_SECRET,
    sender: 'Alias Tester',
    message,
    messageHash: '438dd45e5436a421-variant',
    timestamp: 1762000000,
    path: ['22'],
  });

  ingestMqttMessage(
    `meshcore/BOS/${firstObserverKey}/packets`,
    Buffer.from(JSON.stringify(firstEnvelope)),
  );
  ingestMqttMessage(
    `meshcore/BOS/${secondObserverKey}/packets`,
    Buffer.from(JSON.stringify(aliasEnvelope)),
  );

  const sessionResponse = await fetch(`${baseUrl}/api/sessions/${created.id}`);
  assert.equal(sessionResponse.status, 200);

  const session = await sessionResponse.json();
  assert.equal(session.useCount, 1);
  assert.equal(session.status, 'active');
  assert.equal(session.messageHash, firstEnvelope.hash);
  assert.equal(session.observedCount, 2);
  assert.equal(session.receipts.length, 2);
});

test('session allow list limits scoring and receipts to selected observers', async () => {
  const selectedObserverKey = 'AF07FC2005E04D08DDA921E64985E62201BF974AE0B0E35084B804229ED11A2B';
  const excludedObserverKey = 'C689DF3FEB9A7A5EF05E9642C75ABB8C10DF13D974F196027AA7945BEA996FA4';

  ingestMqttMessage(
    `meshcore/BOS/${selectedObserverKey}/status`,
    Buffer.from(JSON.stringify({ name: 'Selected Observer' })),
  );
  ingestMqttMessage(
    `meshcore/BOS/${excludedObserverKey}/status`,
    Buffer.from(JSON.stringify({ name: 'Excluded Observer' })),
  );

  const createResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      expectedObserverKeys: [selectedObserverKey],
    }),
  });

  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();
  assert.equal(created.allowlistEnabled, true);
  assert.equal(created.expectedObservers.length, 1);
  assert.equal(created.expectedObservers[0].key, selectedObserverKey);

  const message = `allow list ${created.code}`;
  const selectedEnvelope = buildGroupTextEnvelope({
    secretHex: process.env.TEST_CHANNEL_SECRET,
    sender: 'Allowlist Tester',
    message,
    messageHash: 'A1B2C3D4E5F60708',
    timestamp: 1761000000,
  });
  const excludedEnvelope = buildGroupTextEnvelope({
    secretHex: process.env.TEST_CHANNEL_SECRET,
    sender: 'Allowlist Tester',
    message,
    messageHash: 'A1B2C3D4E5F60708',
    timestamp: 1761000000,
  });

  ingestMqttMessage(
    `meshcore/BOS/${selectedObserverKey}/packets`,
    Buffer.from(JSON.stringify(selectedEnvelope)),
  );
  ingestMqttMessage(
    `meshcore/BOS/${excludedObserverKey}/packets`,
    Buffer.from(JSON.stringify(excludedEnvelope)),
  );

  const sessionResponse = await fetch(`${baseUrl}/api/sessions/${created.id}`);
  assert.equal(sessionResponse.status, 200);
  const session = await sessionResponse.json();
  assert.equal(session.observedCount, 1);
  assert.equal(session.expectedCount, 1);
  assert.equal(session.healthPercent, 100);
  assert.equal(session.receipts.length, 1);
  assert.equal(session.receipts[0].observerKey, selectedObserverKey);
});

test('retained profiles do not activate observers and retained packets cannot score a check', async () => {
  const key = 'B7'.repeat(32);
  const topic = `meshcore/BOS/${key}`;
  const snapshot = async () => (await fetch(`${baseUrl}/api/bootstrap`)).json();
  const status = Buffer.from(JSON.stringify({ name: 'Stored observer', lat: 54, lon: -1 }));
  ingestMqttMessage(`${topic}/status`, status, { retain: true });
  ingestMqttMessage(`${topic}/internal`, status, { retain: true });
  const before = await snapshot();
  assert.ok(!before.activeObservers.some(entry => entry.key === key));
  assert.ok(!before.defaultObserverKeys.includes(key));

  const session = await (await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })).json();
  const message = Buffer.from(JSON.stringify(buildGroupTextEnvelope({
    secretHex: process.env.TEST_CHANNEL_SECRET,
    sender: packetFixture.sender,
    message: session.code,
    timestamp: packetFixture.timestamp,
  })));
  const result = async () => (await fetch(`${baseUrl}/api/sessions/${session.id}`)).json();
  ingestMqttMessage(`${topic}/packets`, message, { retain: true });
  assert.equal((await result()).receipts.length, 0);
  assert.ok(!(await snapshot()).activeObservers.some(entry => entry.key === key));

  ingestMqttMessage(`${topic}/packets`, message, { retain: false });
  const observer = (await snapshot()).activeObservers.find(entry => entry.key === key);
  assert.equal(observer?.name, 'Stored observer');
  assert.equal(observer?.lat, 54);
  assert.equal(observer?.packetCount, 1);
  assert.equal((await result()).receipts.length, 1);
});
