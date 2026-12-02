import {
  acquirePublication, checkVersion, DraftError, encodeBase64, finishPublication,
  readAssetBytes, readBody, releasePublication, renewPublication,
} from './drafts.mjs';

const API = 'https://api.github.com/repos/0x9c/0x9c.github.io';
const BLOG = 'https://blog.rom.kr';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const EXTENSIONS = new Map([
  ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/gif', 'gif'],
]);
const encoder = new TextEncoder();

function yamlValue(value) {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}

function preparePost(draft) {
  if (!UUID.test(draft.id) || draft.assets.length > 8) throw new DraftError(400, '원고나 사진 정보를 확인해 주세요.');
  if (!draft.title.trim()) throw new DraftError(400, '발행하려면 제목을 입력해 주세요.');
  const date = new Date(draft.pubDate + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.pubDate) || !Number.isFinite(date.valueOf()) ||
      date.toISOString().slice(0, 10) !== draft.pubDate) {
    throw new DraftError(400, '발행일을 입력해 주세요.');
  }
  const imageDirectory = 'public/uploads/' + draft.id;
  const urls = new Map();
  const images = draft.assets.map(asset => {
    const ext = EXTENSIONS.get(asset.type);
    if (!UUID.test(asset.id) || urls.has(asset.id) || !ext || !Number.isSafeInteger(asset.size) ||
        asset.size < 1 || asset.size > 4 * 1024 * 1024) {
      throw new DraftError(400, '첨부 사진 정보를 확인해 주세요.');
    }
    const path = imageDirectory + '/' + asset.id + '.' + ext;
    urls.set(asset.id, path.slice('public'.length));
    return { id: asset.id, size: asset.size, path };
  });
  const inline = new Set();
  const body = draft.body.replace(/draft-asset:([\w-]+)/g, (_, id) => {
    const url = urls.get(id);
    if (!url) throw new DraftError(400, '본문에서 사용하는 사진이 초안에 없습니다. 사진 링크를 확인해 주세요.');
    inline.add(id);
    return url;
  });
  const metadata = {
    title: draft.title, description: draft.description, pubDate: draft.pubDate,
    tags: draft.tags, gallery: images.filter(image => !inline.has(image.id)).map(image => urls.get(image.id)),
  };
  const frontmatter = Object.entries(metadata).map(([key, value]) => key + ': ' + yamlValue(value)).join('\n');
  return {
    path: 'src/content/blog/' + draft.id + '.md', imageDirectory, images,
    markdown: '---\n' + frontmatter + '\n---\n\n' + body + (body.endsWith('\n') ? '' : '\n'),
  };
}

async function blobHash(bytes) {
  const prefix = encoder.encode('blob ' + bytes.length + '\0');
  const gitObject = new Uint8Array(prefix.length + bytes.length);
  gitObject.set(prefix);
  gitObject.set(bytes, prefix.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', gitObject));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function github(token, path, method = 'GET', data) {
  const headers = {
    Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token,
    'User-Agent': 'zeti-blog-publisher', 'X-GitHub-Api-Version': '2022-11-28',
  };
  if (data) headers['Content-Type'] = 'application/json';
  const response = await fetch(API + path, {
    method, headers, body: data && JSON.stringify(data),
    cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return { status: response.status };
  }
  return { status: response.status, data: await response.json() };
}

function checked(result) {
  if (result.status === 401 || result.status === 403) {
    throw new DraftError(503, 'GitHub 발행 권한이나 요청 한도를 확인한 뒤 다시 시도해 주세요.');
  }
  if (!result.data) throw new DraftError(502, 'GitHub 응답을 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.');
  return result.data;
}

function sha(value) {
  if (!SHA.test(value)) throw new DraftError(502, 'GitHub에서 저장 상태를 확인할 수 없습니다.');
  return value;
}

async function snapshot(token) {
  const ref = checked(await github(token, '/git/ref/heads/main'));
  const head = sha(ref.object?.sha);
  const commit = checked(await github(token, '/git/commits/' + head));
  const tree = sha(commit.tree?.sha);
  const result = checked(await github(token, '/git/trees/' + tree + '?recursive=1'));
  if (result.truncated !== false || !Array.isArray(result.tree)) {
    throw new DraftError(503, '저장소의 파일 목록 전체를 확인할 수 없어 발행을 보류했습니다.');
  }
  return { head, tree, entries: new Map(result.tree.map(entry => [entry.path, entry])) };
}

function collision() {
  return new DraftError(409, '같은 발행 경로에 다른 파일이 있습니다. 저장소의 기존 글과 사진을 확인해 주세요.');
}

async function readPhoto(image, readBytes) {
  const bytes = await readBytes(image.id);
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== image.size) {
    throw new DraftError(500, '초안의 사진 파일을 읽을 수 없습니다.');
  }
  return bytes;
}

async function alreadyCommitted(state, post, markdownHash, readBytes) {
  const record = state.entries.get(post.path);
  const folder = state.entries.get(post.imageDirectory);
  const ownedFiles = [...state.entries.keys()].filter(path => path.startsWith(post.imageDirectory + '/'));
  for (const path of ['src', 'src/content', 'src/content/blog', 'public', 'public/uploads']) {
    const entry = state.entries.get(path);
    if (entry && entry.type !== 'tree') throw collision();
  }
  if (!record && !folder && !ownedFiles.length) return false;
  if (record?.type !== 'blob' || record.mode !== '100644' || record.sha !== markdownHash ||
      ownedFiles.length !== post.images.length || (folder && folder.type !== 'tree')) throw collision();
  for (const image of post.images) {
    const entry = state.entries.get(image.path);
    if (entry?.type !== 'blob' || entry.mode !== '100644' ||
        entry.sha !== (image.sha ?? await blobHash(await readPhoto(image, readBytes)))) throw collision();
  }
  return true;
}

async function uploadFiles(token, post, readBytes) {
  const entries = [{ path: post.path, type: 'blob', mode: '100644', content: post.markdown }];
  for (const image of post.images) {
    const bytes = await readPhoto(image, readBytes);
    const blob = checked(await github(token, '/git/blobs', 'POST', { encoding: 'base64', content: encodeBase64(bytes) }));
    image.sha = sha(blob.sha);
    entries.push({ path: image.path, type: 'blob', mode: '100644', sha: image.sha });
  }
  return entries;
}

// An uncertain PATCH may already have made the content public. The caller keeps that
// revision frozen until a retry compares every published byte with the saved snapshot.
export async function commitDraft(draft, token, readBytes, lock) {
  const post = preparePost(draft);
  const markdownHash = await blobHash(encoder.encode(post.markdown));
  let entries;
  let rejectedHead;
  for (let turn = 0; turn < 3; turn++) {
    const state = await snapshot(token);
    if (await alreadyCommitted(state, post, markdownHash, readBytes)) return;
    if (rejectedHead === state.head) {
      throw new DraftError(409, 'GitHub가 main 브랜치 갱신을 거절했습니다. 브랜치의 발행 권한을 확인해 주세요.');
    }
    if (turn === 2) break;
    entries ??= await uploadFiles(token, post, readBytes);
    const tree = checked(await github(token, '/git/trees', 'POST', { base_tree: state.tree, tree: entries }));
    const commit = checked(await github(token, '/git/commits', 'POST', {
      message: 'Publish blog post ' + draft.id, tree: sha(tree.sha), parents: [state.head],
    }));
    const commitId = sha(commit.sha);
    await lock.renew();
    const wasUncertain = lock.uncertain;
    lock.uncertain = true;
    const update = await github(token, '/git/refs/heads/main', 'PATCH', { sha: commitId, force: false });
    if (update.status === 409 || update.status === 422) {
      lock.uncertain = wasUncertain;
      rejectedHead = state.head;
      continue;
    }
    if (update.status >= 400 && update.status < 500) lock.uncertain = wasUncertain;
    if (checked(update).object?.sha !== commitId) throw new DraftError(502, 'GitHub에 발행 결과를 다시 확인해야 합니다.');
    return;
  }
  throw new DraftError(409, '저장소가 계속 바뀌고 있습니다. 잠시 후 다시 발행해 주세요.');
}

function result(data, status, headers) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Content-Type', 'application/json; charset=utf-8');
  responseHeaders.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(data), { status, headers: responseHeaders });
}

export async function publishDraft(request, env, headers, userId, id) {
  let attempt;
  const lock = {
    uncertain: false,
    renew: () => renewPublication(env.DRAFTS_DB, userId, id, attempt),
  };
  try {
    if (request.method !== 'POST') throw new DraftError(405, 'POST 요청이 필요합니다.');
    if (!UUID.test(id)) throw new DraftError(404, '초안을 찾을 수 없습니다.');
    if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw new DraftError(415, 'JSON 발행 요청이 필요합니다.');
    }
    const body = await readBody(request, 128);
    let value;
    try { value = JSON.parse(new TextDecoder().decode(body)); } catch { /* checkVersion rejects invalid input. */ }
    const version = checkVersion(value?.version);
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new DraftError(401, '관리자 로그인이 필요합니다.');
    if (!env.DRAFTS_DB) throw new DraftError(503, '초안 저장소가 아직 연결되지 않았습니다.');
    const claim = await acquirePublication(env.DRAFTS_DB, userId, id, version);
    attempt = claim.attempt;
    lock.uncertain = Boolean(claim.resumed);
    const url = BLOG + '/blog/' + id + '/';
    if (attempt) {
      if (!env.DRAFT_PUBLISH_TOKEN) throw new DraftError(503, '관리자가 GitHub 발행 자격 증명을 연결해야 합니다.');
      await commitDraft(claim.draft, env.DRAFT_PUBLISH_TOKEN,
        assetId => readAssetBytes(env.DRAFTS_DB, userId, id, assetId), lock);
      lock.uncertain = true;
      await finishPublication(env.DRAFTS_DB, userId, id, attempt, url);
    }
    return result({ id, version, status: 'published', publishedUrl: url }, 200, headers);
  } catch (error) {
    if (attempt && !lock.uncertain) {
      try { await releasePublication(env.DRAFTS_DB, userId, id, attempt); } catch { /* The lease expires. */ }
    }
    const known = error instanceof DraftError;
    return result({ error: known ? error.message : '발행을 완료하지 못했습니다. 잠시 후 같은 초안에서 다시 발행해 주세요.' },
      known ? error.status : 502, headers);
  }
}
