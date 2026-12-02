import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { commitDraft, publishDraft } from './publish.mjs';
import { handleDrafts } from './drafts.mjs';
import { makeDatabase } from './testing/d1.mjs';

const id = '5bb84e6f-116f-40ba-a350-76de40dd2a6e';
const imageId = 'd339cfbf-67a7-45cc-9ceb-08c115354ad2';
const path = 'src/content/blog/' + id + '.md';
const imagePath = 'public/uploads/' + id + '/' + imageId + '.png';
const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const draft = {
  id, title: '테스트 "제목"', description: '설명\n---\ndraft: true', pubDate: '2026-12-01',
  tags: ['photo'], body: '본문\n\n![사진](draft-asset:' + imageId + ')',
  assets: [{ id: imageId, type: 'image/png', size: bytes.length, name: '한글 #1.png' }],
};
const api = 'https://api.github.com/repos/0x9c/0x9c.github.io';
const sha = value => createHash('sha1').update(value).digest('hex');
function blobSha(content) {
  const data = Buffer.from(content);
  return sha(Buffer.concat([Buffer.from('blob ' + data.length + '\0'), data]));
}

function fakeGit(t, options = {}) {
  let entries = new Map([['README.md', { path: 'README.md', mode: '100644', type: 'blob', sha: blobSha('Hello') }]]);
  for (const entry of options.entries ?? []) entries.set(entry.path, entry);
  const calls = [];
  const articleSources = [];
  const trees = new Map();
  const commits = new Map();
  let head, seq = 0;
  function makeTree(files) {
    const tree = sha('tree ' + seq++);
    trees.set(tree, files);
    return tree;
  }
  function makeCommit(parent, tree) {
    const commit = sha('commit ' + seq++);
    commits.set(commit, { parent, tree });
    return commit;
  }
  head = makeCommit(null, makeTree(entries));
  let interrupt = options.interrupt;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.ok(url.startsWith(api + '/'));
    assert.equal(init.headers.Authorization, 'Bearer fake-token');
    assert.equal(init.redirect, 'manual');
    const route = url.slice(api.length);
    const method = init.method;
    calls.push({ method, route });
    const data = init.body && JSON.parse(init.body);
    let value, status = 200;
    if (method === 'GET' && route === '/git/ref/heads/main') {
      value = { object: { sha: head } };
    } else if (method === 'GET' && route.startsWith('/git/commits/')) {
      value = { tree: { sha: commits.get(route.split('/').pop()).tree } };
    } else if (method === 'GET' && route.startsWith('/git/trees/')) {
      const tree = route.split('/').pop().split('?')[0];
      value = { tree: [...trees.get(tree).values()], truncated: Boolean(options.truncated) };
    } else if (method === 'POST' && route === '/git/blobs') {
      assert.equal(data.encoding, 'base64');
      value = { sha: blobSha(Buffer.from(data.content, 'base64')) };
    } else if (method === 'POST' && route === '/git/trees') {
      const files = new Map(trees.get(data.base_tree));
      for (const file of data.tree) {
        assert.equal(file.mode, '100644');
        assert.equal(file.type, 'blob');
        if (file.content !== undefined) articleSources.push(file.content);
        files.set(file.path, { ...file, sha: file.sha ?? blobSha(file.content) });
      }
      value = { sha: makeTree(files) };
    } else if (method === 'POST' && route === '/git/commits') {
      assert.equal(data.parents.length, 1);
      value = { sha: makeCommit(data.parents[0], data.tree) };
    } else if (method === 'PATCH' && route === '/git/refs/heads/main') {
      assert.equal(data.force, false);
      if (interrupt === 'race') {
        interrupt = undefined;
        const newer = new Map(entries);
        newer.set('concurrent.txt', { path: 'concurrent.txt', mode: '100644', type: 'blob', sha: blobSha('new') });
        head = makeCommit(head, makeTree(newer));
        entries = newer;
      }
      const proposed = commits.get(data.sha);
      if (proposed.parent !== head) {
        status = 422;
        value = { message: 'Reference update failed' };
      } else {
        head = data.sha;
        entries = trees.get(proposed.tree);
        if (interrupt === 'after-patch') {
          interrupt = undefined;
          throw new TypeError('network disconnected after applying the ref');
        }
        value = { object: { sha: head } };
      }
    } else {
      assert.fail('Unexpected Git request ' + method + ' ' + route);
    }
    return Response.json(value, { status });
  });
  return { calls, articleSources, entries: () => entries };
}

const lease = (uncertain = false) => ({ uncertain, renew: async () => {} });

const readBytes = async key => {
  assert.equal(key, imageId);
  return bytes;
};

test('publishes the Markdown and the original photo in one update, keeping unrelated content', async t => {
  const git = fakeGit(t);
  await commitDraft(draft, 'fake-token', readBytes, lease());
  assert.equal(git.calls.filter(c => c.method === 'PATCH').length, 1);
  assert.equal(git.entries().get(imagePath).sha, blobSha(bytes));
  assert.equal(git.entries().get('README.md').sha, blobSha('Hello'));
  const [source] = git.articleSources;
  assert.equal(git.entries().get(path).sha, blobSha(source));
  const lines = source.split('\n');
  assert.equal(JSON.parse(lines[1].slice('title: '.length)), draft.title);
  assert.equal(JSON.parse(lines[2].slice('description: '.length)), draft.description);
  assert.equal(JSON.parse(lines[3].slice('pubDate: '.length)), '2026-12-01');
  assert.deepEqual(JSON.parse(lines[5].slice('gallery: '.length)), []);
  assert.ok(source.endsWith('![사진](' + imagePath.slice(6) + ')\n'));
  assert.equal(source.includes('draft-asset:'), false);
  assert.equal(source.includes(draft.assets[0].name), false);
});

test('lists only photos not referenced in the Markdown in the public gallery', async t => {
  const git = fakeGit(t);
  await commitDraft({ ...draft, body: '사진 모음' }, 'fake-token', readBytes, lease());
  const gallery = git.articleSources[0].split('\n').find(line => line.startsWith('gallery: '));
  assert.deepEqual(JSON.parse(gallery.slice('gallery: '.length)), [imagePath.slice(6)]);
});

test('rebases on a concurrent main update without uploading the assets twice', async t => {
  const git = fakeGit(t, { interrupt: 'race' });
  await commitDraft(draft, 'fake-token', readBytes, lease());
  assert.equal(git.calls.filter(c => c.method === 'PATCH').length, 2);
  assert.equal(git.calls.filter(c => c.route === '/git/blobs').length, 1);
  assert.ok(git.entries().has('concurrent.txt'));
  assert.ok(git.entries().has(path));
});

test('reconciles an accepted PATCH when its response was lost without making a second commit', async t => {
  const git = fakeGit(t, { interrupt: 'after-patch' });
  const lock = lease();
  await assert.rejects(commitDraft(draft, 'fake-token', readBytes, lock));
  assert.equal(lock.uncertain, true);
  const firstCalls = git.calls.length;
  await commitDraft(draft, 'fake-token', readBytes, lease(true));
  assert.ok(git.calls.slice(firstCalls).every(call => call.method === 'GET'));
});

test('blocks any conflicting public article or asset path before writing Git objects', async t => {
  const git = fakeGit(t, {
    entries: [{ path: imagePath, mode: '100644', type: 'blob', sha: blobSha('another image') }],
  });
  await assert.rejects(commitDraft(draft, 'fake-token', readBytes, lease()), { status: 409 });
  assert.ok(git.calls.every(call => call.method === 'GET'));
});

test('detects a modified public asset when recovering a prior publication', async t => {
  const git = fakeGit(t);
  await commitDraft(draft, 'fake-token', readBytes, lease());
  git.entries().get(imagePath).sha = blobSha('manually edited');
  await assert.rejects(commitDraft(draft, 'fake-token', readBytes, lease(true)), { status: 409 });
  assert.equal(git.calls.filter(c => c.method === 'PATCH').length, 1);
});

test('fails closed on incomplete trees, missing inline photos, invalid dates or invalid asset IDs', async t => {
  const git = fakeGit(t, { truncated: true });
  const invalidInputs = [
    { ...draft, pubDate: '2026-02-30' },
    { ...draft, body: '![사진](draft-asset:missing)' },
    { ...draft, assets: [{ ...draft.assets[0], id: 'invalid-key' }] },
    { ...draft, title: '   ' },
  ];
  for (const invalid of invalidInputs) {
    await assert.rejects(commitDraft(invalid, 'fake-token', readBytes, lease()), { status: 400 });
  }
  assert.equal(git.calls.length, 0);
  await assert.rejects(commitDraft(draft, 'fake-token', readBytes, lease()), { status: 503 });
  assert.ok(git.calls.every(call => call.method === 'GET'));
});

test('rejects malformed publication requests before looking up drafts or using GitHub', async () => {
  const request = data => new Request('https://blog-auth.rom.kr/drafts/' + id + '/publish', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: data,
  });
  for (const [body, status] of [['{}', 400], ['{"version":-1}', 400], [' '.repeat(256), 413], ['{"version":1}', 503]]) {
    const response = await publishDraft(request(body), {}, new Headers(), 1, id);
    assert.equal(response.status, status);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(typeof (await response.json()).error, 'string');
  }
});

test('an expired attempt must regain its lease before updating main', async t => {
  const git = fakeGit(t);
  const stolen = { uncertain: false, renew: async () => { throw new Error('lease stolen'); } };
  await assert.rejects(commitDraft(draft, 'fake-token', readBytes, stolen), /lease stolen/);
  assert.equal(stolen.uncertain, false);
  assert.ok(git.calls.every(call => call.method !== 'PATCH'));
});

test('recovers a committed article after a D1 outage and keeps the source frozen until reconciliation', async t => {
  const { db, sqlite } = makeDatabase(t);
  const git = fakeGit(t);
  const env = { DRAFTS_DB: db, DRAFT_PUBLISH_TOKEN: 'fake-token' };
  const headers = new Headers({ 'Content-Type': 'application/json' });
  const request = (route, data, method = 'POST') => new Request('https://blog-auth.rom.kr' + route, {
    method, headers, body: JSON.stringify(data),
  });
  const draftPath = '/drafts/' + id;
  const publish = (owner = 1) => publishDraft(request(draftPath + '/publish', { version: 1 }), env, headers, owner, id);
  const initial = { ...draft, id, version: 0, body: '저장할 비공개 원고', assets: [] };
  const created = await handleDrafts(request('/drafts', initial), env, headers, 1);
  assert.equal(created.status, 201);
  assert.equal(git.calls.length, 0);
  assert.equal((await publish(2)).status, 404);
  assert.equal(git.calls.length, 0);

  sqlite.exec(`CREATE TRIGGER simulate_outage BEFORE UPDATE OF status ON drafts
    WHEN NEW.status = 'published' BEGIN SELECT RAISE(ABORT, 'database unavailable'); END;`);
  const interrupted = await publish();
  assert.equal(interrupted.status, 502);
  assert.equal(sqlite.prepare('SELECT status FROM drafts').get().status, 'publishing');
  assert.ok(git.entries().has(path));
  assert.equal((await publish()).status, 409);
  const edit = request(draftPath, { ...initial, version: 1, title: '다른 제목' }, 'PUT');
  assert.equal((await handleDrafts(edit, env, headers, 1)).status, 409);

  sqlite.exec('DROP TRIGGER simulate_outage');
  sqlite.prepare('UPDATE drafts SET publishLease = 0 WHERE id = ?').run(id);
  const recovered = await publish();
  assert.equal(recovered.status, 200);
  const result = await recovered.json();
  assert.equal(result.publishedUrl, 'https://blog.rom.kr/blog/' + id + '/');
  assert.equal(result.status, 'published');
  assert.equal(sqlite.prepare('SELECT status FROM drafts').get().status, 'published');
  assert.equal(git.calls.filter(call => call.method === 'PATCH').length, 1);

  delete env.DRAFT_PUBLISH_TOKEN;
  const requestsBeforeRetry = git.calls.length;
  assert.deepEqual(await (await publish()).json(), result);
  assert.equal(git.calls.length, requestsBeforeRetry);
});
