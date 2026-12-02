import assert from 'node:assert/strict';
import test from 'node:test';
import { makeDatabase } from './testing/d1.mjs';
import { acquirePublication, finishPublication, handleDrafts, readAssetBytes, releasePublication, renewPublication } from './drafts.mjs';

const draftId = '11111111-1111-4111-8111-111111111111';
const path = '/drafts/' + draftId;
const fields = { id: draftId, version: 0, title: '', description: '', body: '비공개 원고', tags: ['Sound'], pubDate: '' };
const gif = new Uint8Array(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'));

function fixture(t) {
  const { db, sqlite } = makeDatabase(t);
  const call = (method, route, data, owner = 1) => {
    const body = data === undefined || data instanceof Uint8Array ? data : JSON.stringify(data);
    const request = new Request('https://blog-auth.rom.kr' + route, { method, body });
    return handleDrafts(request, { DRAFTS_DB: db }, new Headers(), owner);
  };
  const upload = (bytes = gif, version = 1, owner = 1) => call('POST', path + '/assets?name=photo.gif&version=' + version, bytes, owner);
  const create = (owner = 1) => call('POST', '/drafts', fields, owner);
  return { db, sqlite, call, upload, create };
}

test('private creation, update and listing use the authenticated owner and expected version', async t => {
  const { call, create } = fixture(t);
  assert.equal((await create()).status, 201);
  const first = await (await call('GET', path)).json();
  assert.equal(first.version, 1);
  assert.equal(first.body, fields.body);
  assert.equal(first.status, 'draft');
  assert.deepEqual(first.tags, fields.tags);
  assert.equal((await create()).status, 409);
  assert.equal((await call('GET', path, undefined, 2)).status, 404);
  assert.deepEqual(await (await call('GET', '/drafts', undefined, 2)).json(), { drafts: [] });
  assert.equal((await call('PUT', path, { ...fields, version: 1 }, 2)).status, 404);
  assert.equal((await create(2)).status, 201);
  const updated = await call('PUT', path, { ...fields, title: '회의 메모', version: 1 });
  assert.equal((await updated.json()).version, 2);
  assert.equal((await call('PUT', path, { ...fields, version: 1 })).status, 409);
  const list = await (await call('GET', '/drafts')).json();
  assert.equal(list.drafts[0].title, '회의 메모');
  assert.equal(list.drafts[0].body, undefined);
  assert.equal((await (await call('GET', path, undefined, 2)).json()).title, '');
});

test('invalid dates, oversized fields and absent identity fail before a write', async t => {
  const { call } = fixture(t);
  assert.equal((await call('POST', '/drafts', fields, 0)).status, 401);
  assert.equal((await call('POST', '/drafts', { ...fields, id: '../other' })).status, 400);
  assert.equal((await call('POST', '/drafts', { ...fields, pubDate: '2025-02-29' })).status, 400);
  assert.equal((await call('POST', '/drafts', { ...fields, body: '가'.repeat(90_000) })).status, 400);
  assert.equal((await call('POST', '/drafts', { ...fields, tags: [3] })).status, 400);
  assert.equal((await call('POST', '/drafts', { ...fields, pubDate: '2024-02-29' })).status, 201);
});

test('private images round-trip in chunks, respect versions, and delete their stored data', async t => {
  const { db, sqlite, call, upload, create } = fixture(t);
  await create();
  const bytes = new Uint8Array(512 * 1024);
  bytes.set(gif);
  bytes[bytes.length - 1] = 201;
  assert.equal((await upload(bytes, 1, 2)).status, 404);
  const added = await upload(bytes);
  assert.equal(added.status, 201);
  const asset = await added.json();
  assert.equal(asset.type, 'image/gif');
  assert.equal(asset.version, 2);
  assert.equal(asset.size, bytes.length);
  assert.equal((await upload(bytes)).status, 409);
  assert.deepEqual((await (await call('GET', path)).json()).assets.map(item => item.id), [asset.id]);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM draft_asset_chunks').get().n, 3);
  const url = path + '/assets/' + asset.id;
  assert.equal((await call('GET', url, undefined, 2)).status, 404);
  await assert.rejects(readAssetBytes(db, 2, draftId, asset.id), { status: 404 });
  const result = await call('GET', url);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(result.headers.get('content-type'), 'image/gif');
  assert.deepEqual(new Uint8Array(await result.arrayBuffer()), bytes);
  assert.equal((await call('DELETE', url + '?version=1')).status, 409);
  assert.equal((await (await call('DELETE', url + '?version=2')).json()).version, 3);
  assert.equal((await call('GET', url)).status, 404);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM draft_asset_chunks').get().n, 0);
  assert.equal((await call('DELETE', url + '?version=3')).status, 404);
  assert.equal((await (await call('GET', path)).json()).version, 3);
});

test('only the owner can delete a current unpublished draft, including its private photos', async t => {
  const { db, sqlite, call, create, upload } = fixture(t);
  await create();
  await create(2);
  await upload();
  await upload(gif, 1, 2);
  assert.equal((await call('DELETE', path + '?version=2', undefined, 3)).status, 404);
  assert.equal((await call('DELETE', path + '?version=1')).status, 409);
  const first = await acquirePublication(db, 1, draftId, 2);
  assert.equal((await call('DELETE', path + '?version=2')).status, 409);
  await releasePublication(db, 1, draftId, first.attempt);
  assert.equal((await call('DELETE', path + '?version=2')).status, 204);
  assert.equal((await call('GET', path)).status, 404);
  assert.equal((await call('DELETE', path + '?version=2')).status, 404);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM draft_assets').get().n, 1);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM draft_asset_chunks').get().n, 1);
  const second = await acquirePublication(db, 2, draftId, 2);
  await finishPublication(db, 2, draftId, second.attempt, 'https://blog.rom.kr/blog/example/');
  assert.equal((await call('DELETE', path + '?version=2', undefined, 2)).status, 409);
  assert.equal((await (await call('GET', path, undefined, 2)).json()).assets.length, 1);
});

test('image upload validates signatures, body size and per-draft count', async t => {
  const { upload, create } = fixture(t);
  await create();
  assert.equal((await upload(new TextEncoder().encode('<svg/>'))).status, 415);
  assert.equal((await upload(new Uint8Array(4 * 1024 * 1024 + 1))).status, 413);
  for (let version = 1; version <= 8; version++) assert.equal((await upload(gif, version)).status, 201);
  assert.equal((await upload(gif, 9)).status, 413);
});

test('a failed chunk insert rolls back the attachment and revision together', async t => {
  const { sqlite, create, upload, call } = fixture(t);
  await create();
  sqlite.exec(`CREATE TRIGGER fail_chunk BEFORE INSERT ON draft_asset_chunks WHEN NEW.part = 1 BEGIN
    SELECT RAISE(ABORT, 'simulate quota failure'); END;`);
  const bytes = new Uint8Array(300_000);
  bytes.set(gif);
  assert.equal((await upload(bytes)).status, 503);
  const draft = await (await call('GET', path)).json();
  assert.equal(draft.version, 1);
  assert.deepEqual(draft.assets, []);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM draft_asset_chunks').get().n, 0);
});

test('publication locks a single revision including attachments and recovers an abandoned attempt', async t => {
  const { db, sqlite, call, create, upload } = fixture(t);
  await create();
  const attached = await (await upload()).json();
  await assert.rejects(acquirePublication(db, 2, draftId, 2), { status: 404 });
  await assert.rejects(acquirePublication(db, 1, draftId, 1), { status: 409 });
  const original = await acquirePublication(db, 1, draftId, 2);
  assert.equal(original.resumed, false);
  assert.equal(original.draft.status, 'publishing');
  assert.equal(original.draft.assets[0].id, attached.id);
  assert.equal((await call('PUT', path, { ...fields, version: 2 })).status, 409);
  assert.equal((await upload(gif, 2)).status, 409);
  assert.equal((await call('DELETE', path + '/assets/' + attached.id + '?version=2')).status, 409);
  await assert.rejects(acquirePublication(db, 1, draftId, 2), { status: 409 });
  sqlite.prepare('UPDATE drafts SET publishLease = 0 WHERE ownerId = ? AND id = ?').run(1, draftId);
  const retry = await acquirePublication(db, 1, draftId, 2);
  assert.equal(retry.resumed, true);
  assert.notEqual(original.attempt, retry.attempt);
  await assert.rejects(renewPublication(db, 1, draftId, original.attempt), { status: 409 });
  await renewPublication(db, 1, draftId, retry.attempt);
  const url = 'https://blog.rom.kr/posts/example/';
  await assert.rejects(finishPublication(db, 1, draftId, original.attempt, url), { status: 409 });
  await releasePublication(db, 1, draftId, original.attempt);
  assert.equal((await (await call('GET', path)).json()).status, 'publishing');
  const published = await finishPublication(db, 1, draftId, retry.attempt, url);
  assert.equal(published.publishedUrl, url);
  assert.equal(published.version, 2);
  assert.equal((await finishPublication(db, 1, draftId, retry.attempt, url)).status, 'published');
  assert.equal((await acquirePublication(db, 1, draftId, 2)).attempt, null);
});

test('a definitive pre-publication failure can release its own lock and continue editing', async t => {
  const { db, create, call } = fixture(t);
  await create();
  const { attempt } = await acquirePublication(db, 1, draftId, 1);
  await releasePublication(db, 1, draftId, attempt);
  const saved = await call('PUT', path, { ...fields, version: 1, title: '수정' });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).version, 2);
});
