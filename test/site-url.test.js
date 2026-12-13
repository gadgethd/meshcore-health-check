import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(TEST_DIR, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-health-check-site-url-test-'));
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
process.env.SITE_URL = 'https://mesh.example.org/check/';
process.env.EMBEDDED_BASE_PATH = '/tools/health-check';
process.env.TEST_CHANNEL_SECRET = '0123456789abcdef0123456789abcdef';

const serverModule = await import(
  `${pathToFileURL(path.join(REPO_DIR, 'server.js')).href}?site-url-test=${Date.now()}`
);

const {
  flushScheduledWrites,
  resetTestState,
  server,
} = serverModule;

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

test('SITE_URL is used for generated absolute share URLs', async () => {
  const createResponse = await fetch(`${baseUrl}/api/sessions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      host: 'mesh-health-check:3090',
    },
    body: '{}',
  });

  assert.equal(createResponse.status, 201);
  const created = await createResponse.json();
  assert.equal(created.sharePath, `/share/${created.id}`);
  assert.equal(created.shareUrl, `https://mesh.example.org/check/share/${created.id}`);
});

test('SITE_URL is used for server-rendered public metadata', async () => {
  const response = await fetch(`${baseUrl}/share/example-session`, {
    headers: {
      host: 'mesh-health-check:3090',
    },
  });

  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<meta property="og:url" content="https:\/\/mesh\.example\.org\/check\/share\/example-session">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/mesh\.example\.org\/check\/logo\.png">/);
});


test('the mounted dashboard retains its assets, frame policy and share links', async () => {
  const mount = '/tools/health-check';
  const standalone = await fetch(`${baseUrl}/app`);
  assert.equal(standalone.headers.get('x-frame-options'), 'DENY');
  assert.match(standalone.headers.get('content-security-policy'), /frame-ancestors 'none'/);

  const mounted = await fetch(baseUrl + mount + '/', { redirect: 'manual' });
  assert.equal(mounted.headers.get('location'), mount + '/app');
  const app = await fetch(baseUrl + mount + '/app');
  assert.equal(app.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(app.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.match(await app.text(), /src="\/tools\/health-check\/app\.js\?v=/);

  for (const asset of ['/app.js', '/app-path.js', '/vendor/leaflet/leaflet.js', '/styles.css']) {
    assert.equal((await fetch(baseUrl + mount + asset)).status, 200, asset);
  }
  const bootstrap = await fetch(baseUrl + mount + '/api/bootstrap');
  assert.equal((await bootstrap.json()).websocket.path, mount + '/ws');
  assert.match(bootstrap.headers.get('set-cookie'), /Path=\/tools\/health-check\/ws/);

  const session = await (await fetch(baseUrl + mount + '/api/sessions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })).json();
  assert.equal(session.shareUrl, baseUrl + mount + '/share/' + session.id);
  const share = await fetch(session.shareUrl);
  assert.equal(share.status, 200);
  assert.match(await share.text(), /href="\/tools\/health-check\/app"/);
});

test('one earlier check does not restrict the next network-wide check', async () => {
  const { buildGroupTextEnvelope } = await import('./support/build-meshcore-fixture.js');
  const api = baseUrl + '/tools/health-check/api';
  const send = (id, code) => {
    const packet = buildGroupTextEnvelope({
      secretHex: process.env.TEST_CHANNEL_SECRET, sender: 'Test', message: code,
      timestamp: Math.floor(Date.now() / 1000),
    });
    serverModule.ingestMqttMessage('meshcore/TEST/' + id + '/packets', Buffer.from(JSON.stringify(packet)));
  };
  const a = 'A'.repeat(64), b = 'B'.repeat(64), c = 'C'.repeat(64);
  send(a, 'Previous check');
  serverModule.ingestMqttMessage('meshcore/TEST/' + b + '/status', Buffer.from('{"name":"Second station"}'));
  const snapshot = await (await fetch(api + '/bootstrap')).json();
  assert.deepEqual(snapshot.topObserverKeys, [a]);
  assert.deepEqual(snapshot.defaultObserverKeys, [a, b]);
  const create = async keys => (await fetch(api + '/sessions', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({expectedObserverKeys: keys}),
  })).json();
  const session = await create([]);
  assert.equal(session.allowlistEnabled, false);
  send(c, session.code);
  const result = await (await fetch(api + '/sessions/' + session.id)).json();
  assert.equal(result.receipts[0].observerKey, c);
  const selected = await create([a]);
  assert.equal(selected.allowlistEnabled, true);
  assert.equal(selected.expectedObservers.length, 1);
});
