const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const imageLimit = 4 * 1024 * 1024;
const maxImages = 8;
const chunkSize = 192 * 1024;
const leaseMs = 120_000;
const encoder = new TextEncoder();

export class DraftError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function missing() {
  return new DraftError(404, '초안 또는 첨부 사진을 찾을 수 없습니다.');
}

function conflict() {
  return new DraftError(409, '초안의 저장 상태가 바뀌었습니다. 최신 초안을 다시 열어 주세요.');
}

function checkEditable(draft, version) {
  if (!draft) throw missing();
  if (draft.version !== version || draft.status !== 'draft') throw conflict();
}

export async function readBody(request, limit) {
  const tooLarge = () => new DraftError(413, '파일 또는 원고의 용량 제한을 초과했습니다.');
  if (Number(request.headers.get('Content-Length')) > limit) throw tooLarge();
  if (!request.body) throw new DraftError(400, '요청 내용이 비어 있습니다.');
  const reader = request.body.getReader();
  const parts = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        throw tooLarge();
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

export function checkVersion(version, minimum = 1) {
  if (!Number.isSafeInteger(version) || version < minimum) {
    throw new DraftError(400, '초안 버전이 올바르지 않습니다.');
  }
  return version;
}

async function readFields(request) {
  const bytes = await readBody(request, 2 * 1024 * 1024);
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new DraftError(400, '초안 데이터를 읽을 수 없습니다.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new DraftError(400, '초안 형식이 올바르지 않습니다.');
  const { title, description, body, tags, pubDate, version } = value;
  if (typeof title !== 'string' || title.length > 250 || typeof description !== 'string' || description.length > 2000) {
    throw new DraftError(400, '제목은 250자, 설명은 2,000자까지 입력할 수 있습니다.');
  }
  if (typeof body !== 'string' || encoder.encode(body).length > 256 * 1024) {
    throw new DraftError(400, '본문은 256 KiB까지 입력할 수 있습니다.');
  }
  if (!Array.isArray(tags) || tags.length > 20 || tags.some(tag => typeof tag !== 'string' || !tag.trim() || tag.length > 64)) {
    throw new DraftError(400, '태그는 64자 이내로 최대 20개까지 입력할 수 있습니다.');
  }
  if (typeof pubDate !== 'string' || (pubDate !== '' && (!/^\d{4}-\d{2}-\d{2}$/.test(pubDate)
    || !Number.isFinite(Date.parse(pubDate)) || new Date(pubDate).toISOString().slice(0, 10) !== pubDate))) {
    throw new DraftError(400, '발행일은 연도-월-일 형식의 날짜로 입력해 주세요.');
  }
  checkVersion(version, 0);
  return { id: value.id, version, fields: [title, description, body, JSON.stringify(tags), pubDate] };
}

// A batch keeps the revision, fields and attachment list in the same D1 snapshot.
function detailStatements(db, ownerId, id) {
  return [
    db.prepare(`SELECT id, title, description, body, tags, pubDate, version, updatedAt, status, publishedUrl
      FROM drafts WHERE ownerId = ? AND id = ?`).bind(ownerId, id),
    db.prepare(`SELECT id, name, type, size FROM draft_assets
      WHERE ownerId = ? AND draftId = ? ORDER BY rowid`).bind(ownerId, id),
  ];
}

function unpackDetail(draftRows, assetRows) {
  const row = draftRows.results[0];
  if (!row) throw missing();
  const { tags, publishedUrl, ...fields } = row;
  return { ...fields, tags: JSON.parse(tags), assets: assetRows.results, ...(publishedUrl && { publishedUrl }) };
}

async function saveDraft(request, db, ownerId, pathId) {
  const { id: dataId, version, fields } = await readFields(request);
  const id = pathId ?? dataId;
  if (typeof id !== 'string' || !uuid.test(id) || (dataId !== undefined && dataId !== id)) {
    throw new DraftError(400, '초안 식별자가 올바르지 않습니다.');
  }
  const now = new Date().toISOString();
  let write;
  if (pathId) {
    checkVersion(version);
    write = db.prepare(`UPDATE drafts SET title = ?, description = ?, body = ?, tags = ?, pubDate = ?,
      updatedAt = ?, version = version + 1 WHERE ownerId = ? AND id = ? AND version = ? AND status = 'draft'`)
      .bind(...fields, now, ownerId, id, version);
  } else {
    if (version !== 0) throw conflict();
    write = db.prepare(`INSERT INTO drafts (ownerId, id, title, description, body, tags, pubDate, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ownerId, id) DO NOTHING`).bind(ownerId, id, ...fields, now);
  }
  const [saved, draftRows, assets] = await db.batch([write, ...detailStatements(db, ownerId, id)]);
  const draft = unpackDetail(draftRows, assets);
  if (!saved.meta.changes) throw conflict();
  return draft;
}

function imageType(bytes) {
  const starts = (offset, values) => values.every((value, i) => bytes[offset + i] === value);
  const textAt = (offset, text) => starts(offset, encoder.encode(text));
  if (bytes.length >= 24 && starts(0, [137, 80, 78, 71, 13, 10, 26, 10]) && textAt(12, 'IHDR')) return 'image/png';
  if (bytes.length >= 4 && starts(0, [255, 216, 255])) return 'image/jpeg';
  if (bytes.length >= 13 && (textAt(0, 'GIF87a') || textAt(0, 'GIF89a'))) return 'image/gif';
  if (textAt(0, 'RIFF') && textAt(8, 'WEBP') && ['VP8 ', 'VP8L', 'VP8X'].some(chunk => textAt(12, chunk))) return 'image/webp';
  throw new DraftError(415, 'PNG, JPEG, GIF, WebP 사진을 올려 주세요.');
}

export function encodeBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let encoded = '';
  // Each intermediate slice ends on a complete base64 quantum.
  for (let i = 0; i < bytes.length; i += 24576) encoded += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)));
  return encoded;
}

function revisionStatement(db, ownerId, id) {
  return db.prepare('SELECT version, updatedAt, status FROM drafts WHERE ownerId = ? AND id = ?').bind(ownerId, id);
}

async function deleteDraft(db, ownerId, id, version) {
  const [deleted, revision] = await db.batch([
    db.prepare(`DELETE FROM drafts WHERE ownerId = ? AND id = ? AND version = ? AND status = 'draft'`)
      .bind(ownerId, id, version),
    revisionStatement(db, ownerId, id),
  ]);
  if (!deleted.meta.changes) {
    if (!revision.results.length) throw missing();
    throw conflict();
  }
}

async function addAsset(request, db, ownerId, id, params, version) {
  const name = params.get('name');
  if (!name?.trim() || name.length > 255 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new DraftError(400, '파일 이름이 올바르지 않습니다.');
  }
  const bytes = await readBody(request, imageLimit);
  const asset = { id: crypto.randomUUID(), name, type: imageType(bytes), size: bytes.length };
  const now = new Date().toISOString();
  // The conditional insert and its SQL trigger claim exactly one new revision.
  const statements = [db.prepare(`INSERT INTO draft_assets (id, ownerId, draftId, name, type, size, addedAt)
    SELECT ?, d.ownerId, d.id, ?, ?, ?, ? FROM drafts d
    WHERE d.ownerId = ? AND d.id = ? AND d.version = ? AND d.status = 'draft'
    AND (SELECT count(*) FROM draft_assets WHERE ownerId = d.ownerId AND draftId = d.id) < ?`)
    .bind(asset.id, asset.name, asset.type, asset.size, now, ownerId, id, version, maxImages)];
  // Each encoded chunk fits in a D1 row. Store text to avoid returning large JS number arrays for SQL blobs.
  for (let start = 0; start < bytes.length; start += chunkSize) {
    statements.push(db.prepare(`INSERT INTO draft_asset_chunks (assetId, part, data)
      SELECT id, ?, ? FROM draft_assets WHERE id = ? AND ownerId = ? AND draftId = ?`)
      .bind(start / chunkSize, encodeBase64(bytes.subarray(start, start + chunkSize)), asset.id, ownerId, id));
  }
  statements.push(revisionStatement(db, ownerId, id));
  const results = await db.batch(statements);
  const draft = results.at(-1).results[0];
  if (!results[0].meta.changes) {
    checkEditable(draft, version);
    throw new DraftError(413, '사진은 초안 한 편에 최대 8개까지 첨부할 수 있습니다.');
  }
  return { ...asset, version: draft.version, updatedAt: draft.updatedAt };
}

async function readAsset(db, ownerId, id, assetId) {
  const [metadata, chunks] = await db.batch([
    db.prepare('SELECT type, size FROM draft_assets WHERE ownerId = ? AND draftId = ? AND id = ?')
      .bind(ownerId, id, assetId),
    db.prepare(`SELECT c.data FROM draft_asset_chunks c JOIN draft_assets a ON a.id = c.assetId
      WHERE a.ownerId = ? AND a.draftId = ? AND a.id = ? ORDER BY c.part`).bind(ownerId, id, assetId),
  ]);
  const asset = metadata.results[0];
  if (!asset) throw missing();
  const bytes = new Uint8Array(asset.size);
  let offset = 0;
  for (const { data } of chunks.results) {
    if (typeof Uint8Array.fromBase64 === 'function') {
      const part = Uint8Array.fromBase64(data);
      bytes.set(part, offset);
      offset += part.length;
    } else {
      const binary = atob(data);
      for (let i = 0; i < binary.length; i++) bytes[offset++] = binary.charCodeAt(i);
    }
  }
  if (offset !== asset.size) throw new Error('Incomplete stored image');
  return { type: asset.type, bytes };
}

export async function readAssetBytes(db, ownerId, id, assetId) {
  return (await readAsset(db, ownerId, id, assetId)).bytes;
}

async function removeAsset(db, ownerId, id, assetId, version) {
  const [removed, revision] = await db.batch([
    db.prepare(`DELETE FROM draft_assets WHERE ownerId = ? AND draftId = ? AND id = ? AND EXISTS (
      SELECT 1 FROM drafts WHERE ownerId = ? AND id = ? AND version = ? AND status = 'draft')`)
      .bind(ownerId, id, assetId, ownerId, id, version),
    revisionStatement(db, ownerId, id),
  ]);
  const draft = revision.results[0];
  if (!removed.meta.changes) {
    checkEditable(draft, version);
    throw missing();
  }
  return { version: draft.version, updatedAt: draft.updatedAt };
}

export async function acquirePublication(db, ownerId, id, version) {
  checkVersion(version);
  const attempt = crypto.randomUUID();
  const now = Date.now();
  const [before, claimed, draftRows, assets] = await db.batch([
    revisionStatement(db, ownerId, id),
    db.prepare(`UPDATE drafts SET status = 'publishing', publishAttempt = ?, publishLease = ?
      WHERE ownerId = ? AND id = ? AND version = ? AND
      (status = 'draft' OR (status = 'publishing' AND publishLease <= ?))`)
      .bind(attempt, now + leaseMs, ownerId, id, version, now),
    ...detailStatements(db, ownerId, id),
  ]);
  const draft = unpackDetail(draftRows, assets);
  if (draft.version !== version) throw conflict();
  if (draft.status === 'published') return { draft, attempt: null, resumed: false };
  if (!claimed.meta.changes) throw new DraftError(409, '이 초안을 발행하고 있습니다. 잠시 후 다시 확인해 주세요.');
  return { draft, attempt, resumed: before.results[0].status === 'publishing' };
}

export async function renewPublication(db, ownerId, id, attempt) {
  const result = await db.prepare(`UPDATE drafts SET publishLease = ?
    WHERE ownerId = ? AND id = ? AND status = 'publishing' AND publishAttempt = ?`)
    .bind(Date.now() + leaseMs, ownerId, id, attempt).run();
  if (!result.meta.changes) throw conflict();
}

export async function finishPublication(db, ownerId, id, attempt, url) {
  const [finished, draftRows, assets] = await db.batch([
    db.prepare(`UPDATE drafts SET status = 'published', publishedUrl = ?, updatedAt = ?,
      publishAttempt = NULL, publishLease = NULL
      WHERE ownerId = ? AND id = ? AND status = 'publishing' AND publishAttempt = ?`)
      .bind(url, new Date().toISOString(), ownerId, id, attempt),
    ...detailStatements(db, ownerId, id),
  ]);
  const draft = unpackDetail(draftRows, assets);
  if (!finished.meta.changes && !(draft.status === 'published' && draft.publishedUrl === url)) throw conflict();
  return draft;
}

export async function releasePublication(db, ownerId, id, attempt) {
  await db.prepare(`UPDATE drafts SET status = 'draft', publishAttempt = NULL, publishLease = NULL
    WHERE ownerId = ? AND id = ? AND status = 'publishing' AND publishAttempt = ?`).bind(ownerId, id, attempt).run();
}

async function routeDraft(request, db, headers, ownerId) {
  const { pathname, searchParams } = new URL(request.url);
  const route = /^\/drafts(?:\/([^/]+)(?:\/(assets)(?:\/([^/]+))?)?)?\/?$/.exec(pathname);
  if (!route) throw missing();
  const [, id, assets, assetId] = route;
  if ((id && !uuid.test(id)) || (assetId && !uuid.test(assetId))) throw missing();
  const { method } = request;
  if (!id && method === 'GET') {
    const { results } = await db.prepare(`SELECT id, title, updatedAt, version, status, publishedUrl
      FROM drafts WHERE ownerId = ? ORDER BY updatedAt DESC, id`).bind(ownerId).all();
    return Response.json({ drafts: results }, { headers });
  }
  if ((!id && method === 'POST') || (id && !assets && method === 'PUT')) {
    return Response.json(await saveDraft(request, db, ownerId, id), { status: id ? 200 : 201, headers });
  }
  if (id && !assets && method === 'GET') {
    const [draft, attached] = await db.batch(detailStatements(db, ownerId, id));
    return Response.json(unpackDetail(draft, attached), { headers });
  }
  if (id && !assets && method === 'DELETE') {
    const version = checkVersion(Number(searchParams.get('version')));
    await deleteDraft(db, ownerId, id, version);
    return new Response(null, { status: 204, headers });
  }
  if (assets && assetId && method === 'GET') {
    const { type, bytes } = await readAsset(db, ownerId, id, assetId);
    headers.set('Content-Type', type);
    return new Response(bytes, { headers });
  }
  if (assets && ((!assetId && method === 'POST') || (assetId && method === 'DELETE'))) {
    const version = checkVersion(Number(searchParams.get('version')));
    if (assetId) return Response.json(await removeAsset(db, ownerId, id, assetId, version), { headers });
    return Response.json(await addAsset(request, db, ownerId, id, searchParams, version), { status: 201, headers });
  }
  throw new DraftError(405, '이 요청 방식은 지원하지 않습니다.');
}

// Called only after the auth Worker validates the GitHub session and request origin.
export async function handleDrafts(request, env, headers, ownerId) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Cache-Control', 'private, no-store');
  responseHeaders.set('X-Content-Type-Options', 'nosniff');
  try {
    if (!Number.isSafeInteger(ownerId) || ownerId <= 0) throw new DraftError(401, '관리자 로그인이 필요합니다.');
    if (!env.DRAFTS_DB) throw new DraftError(503, '초안 저장소가 아직 연결되지 않았습니다.');
    return await routeDraft(request, env.DRAFTS_DB, responseHeaders, ownerId);
  } catch (error) {
    const known = error instanceof DraftError;
    return Response.json({ error: known ? error.message : '초안 저장소에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.' },
      { status: known ? error.status : 503, headers: responseHeaders });
  }
}
