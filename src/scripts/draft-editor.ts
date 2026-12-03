import { authOrigin, postEditorUrl } from '../utils/admin';
import { mountDraftPreview } from './draft-preview';

interface Manuscript {
  title: string;
  description: string;
  pubDate: string;
  tags: string[];
  body: string;
}
interface Asset { id: string; name: string; type: string; size: number }
interface Photo { id: string; name: string; url: string }
interface DraftSummary {
  id: string;
  version: number;
  status: 'draft' | 'publishing' | 'published';
  updatedAt: string;
  title: string;
}
interface Draft extends DraftSummary, Manuscript { assets: Asset[]; publishedUrl?: string }
type Session = { admin?: boolean; userId?: number; expiresAt?: number; draftsReady?: boolean; publishReady?: boolean };
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const dateLabel = new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const stateLabel = { draft: '초안', publishing: '발행 확인 중', published: '발행됨' };
const fields = byId<HTMLFieldSetElement>('fields');
const titleInput = byId<HTMLInputElement>('title');
const descriptionInput = byId<HTMLTextAreaElement>('description');
const bodyInput = byId<HTMLTextAreaElement>('body');
const dateInput = byId<HTMLInputElement>('pub-date');
const tagInputs = Array.from(fields.querySelectorAll<HTMLInputElement>('input[name=tag]'));
const uploadInput = byId<HTMLInputElement>('upload');
const gate = byId('gate');
const workspace = byId('workspace');
const status = byId('status');
const login = byId<HTMLAnchorElement>('login');
const previewView = byId('preview-view');

let draft: Draft;
let saved = '';
let drafts: DraftSummary[] = [];
let photos: Photo[] = [];
let checking: Promise<void> | undefined;
let saving: Promise<void> | undefined;
let busy = false;
let conflict = false;
let previewing = false;
let user: number | undefined;
let epoch = 0;
let verified = false;
let publishReady = false;
let initialized = false;
let expiryTimer: number | undefined;
let saveTimer: number | undefined;

function message(text: string, error = false) {
  status.textContent = text;
  status.toggleAttribute('data-error', error);
}
function values(): Manuscript {
  return {
    title: titleInput.value, description: descriptionInput.value, pubDate: dateInput.value,
    tags: [...tagInputs.filter(input => input.checked).map(input => input.value),
      ...(draft?.tags ?? []).filter(tag => !tagInputs.some(input => input.value.toLowerCase() === tag.toLowerCase()))],
    body: bodyInput.value,
  };
}
function dirty() { return !!draft && JSON.stringify(values()) !== saved; }
function clearPhotos() { photos.forEach(photo => URL.revokeObjectURL(photo.url)); photos = []; }
function newDraft(): Draft {
  const now = new Date();
  const localDay = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return { id: crypto.randomUUID(), version: 0, updatedAt: '', status: 'draft', title: '', description: '', pubDate: localDay, tags: [], body: '', assets: [] };
}
function showEditor() {
  previewing = false;
  previewView.replaceChildren();
  previewView.hidden = true;
  byId('edit-view').hidden = false;
  byId('write').setAttribute('aria-pressed', 'true');
  byId('preview').setAttribute('aria-pressed', 'false');
}
function updateControls() {
  const editable = draft?.status === 'draft';
  fields.disabled = busy || !editable;
  byId<HTMLButtonElement>('new-draft').disabled = busy;
  byId<HTMLButtonElement>('save').disabled = busy || !editable || conflict;
  const discard = byId<HTMLButtonElement>('delete');
  discard.hidden = !editable || !draft?.version;
  discard.disabled = busy || conflict;
  const publish = byId<HTMLButtonElement>('publish');
  publish.disabled = busy || conflict || !publishReady || draft?.status === 'published';
  publish.textContent = draft?.status === 'publishing' ? '발행 다시 확인' : '발행';
  byId('publish-config').hidden = publishReady;
  byId('recovery').hidden = !conflict;
  for (const id of ['write','preview','reload']) byId<HTMLButtonElement>(id).disabled = busy;
  byId<HTMLButtonElement>('retry').disabled = !!checking;
  for (const item of byId('draft-list').querySelectorAll('button')) item.disabled = busy;
  const post = byId<HTMLAnchorElement>('published-post');
  const editDate = byId<HTMLAnchorElement>('edit-published-date');
  post.hidden = true;
  editDate.hidden = true;
  byId('date-label').textContent = draft?.status === 'published' ? '발행 당시 작성일' : '작성일';
  if (draft?.status === 'published' && draft.publishedUrl) {
    const expected = 'https://blog.rom.kr/blog/' + draft.id + '/';
    if (draft.publishedUrl === expected) {
      post.href = expected;
      post.hidden = false;
      editDate.href = postEditorUrl('src/content/blog/' + draft.id + '.md');
      editDate.hidden = false;
    }
  }
}
function renderList() {
  const list = byId('draft-list');
  list.replaceChildren();
  for (const item of drafts) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-current', String(item.id === draft?.id));
    button.disabled = busy;
    const name = document.createElement('span');
    name.textContent = item.title || '제목 없는 글';
    const meta = document.createElement('small');
    meta.textContent = stateLabel[item.status] + ' · ' + dateLabel.format(new Date(item.updatedAt));
    button.append(name, meta);
    button.onclick = () => void act(async () => { await leaveDraft(); await openDraft(item.id); });
    li.append(button);
    list.append(li);
  }
  byId('empty-list').hidden = !!drafts.length;
}
function remember(item: DraftSummary) {
  const { id, title, updatedAt, version, status } = item;
  drafts = [{ id, title, updatedAt, version, status }, ...drafts.filter(other => other.id !== id)]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  renderList();
}
function setDraft(next: Draft) {
  clearTimeout(saveTimer);
  clearPhotos();
  showEditor();
  draft = next;
  titleInput.value = next.title;
  descriptionInput.value = next.description;
  dateInput.value = next.pubDate;
  bodyInput.value = next.body;
  for (const tag of tagInputs) tag.checked = next.tags.some(value => value.toLowerCase() === tag.value.toLowerCase());
  saved = JSON.stringify(values());
  conflict = false;
  uploadInput.value = '';
  renderAssets();
  renderList();
  updateControls();
  if (next.status === 'publishing') message('발행 결과를 확인하고 있습니다. 잠시 후 발행 다시 확인을 눌러 주세요.');
  else if (next.status === 'published') message('발행한 원고입니다. 배포가 끝나면 글 주소가 열립니다.');
  else message(next.version ? '저장됨 · ' + dateLabel.format(new Date(next.updatedAt)) : '새 초안');
}
function lock(text: string) {
  verified = false;
  clearTimeout(saveTimer);
  clearTimeout(expiryTimer);
  workspace.hidden = true;
  gate.hidden = false;
  byId('gate-message').textContent = text;
  byId('gate-actions').hidden = false;
  login.target = initialized ? '_blank' : '_self';
  login.rel = 'noopener noreferrer';
  login.textContent = initialized ? '새 탭에서 다시 로그인' : 'GitHub로 로그인';
}
function forget() {
  epoch++;
  user = undefined;
  initialized = false;
  drafts = [];
  setDraft(newDraft());
}
class ApiError extends Error {
  constructor(readonly status: number, text: string) { super(text); }
}
async function request(path: string, options: RequestInit = {}): Promise<Response> {
  const generation = epoch;
  if (!verified) throw new Error('로그인을 다시 확인해 주세요.');
  const headers = new Headers(options.headers);
  headers.set('X-Draft-Owner', String(user));
  const response = await fetch(authOrigin + path, {
    ...options, headers, credentials: 'include', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(45000),
  });
  if (generation !== epoch) throw new Error('계정이 변경되었습니다.');
  if (response.status === 401 || response.status === 403) lock('로그인 확인이 필요합니다. 다시 로그인한 뒤 이 탭으로 돌아오면 원고를 이어 쓸 수 있습니다.');
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new ApiError(response.status, result.error || '요청을 처리하지 못했습니다.');
  }
  return response;
}
async function readJson<T>(pending: Promise<Response>): Promise<T> {
  const generation = epoch;
  const data = await (await pending).json();
  if (generation !== epoch) throw new Error('계정이 변경되었습니다.');
  return data;
}
async function json<T>(path: string, method = 'GET', data?: unknown): Promise<T> {
  const options: RequestInit = { method };
  if (data !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data);
  }
  return readJson<T>(request(path, options));
}
function draftPath() { return '/drafts/' + encodeURIComponent(draft.id); }
function report(error: unknown) {
  if (error instanceof ApiError && error.status === 409) {
    conflict = true;
    message('저장된 원고가 바뀌었습니다. 현재 입력을 내려받거나 저장된 원고를 다시 열어 주세요.', true);
  } else {
    message(error instanceof ApiError ? error.message : error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError')
      ? '서버에 연결하지 못했습니다. 현재 입력은 이 탭에 있습니다. 연결 후 다시 시도해 주세요.'
      : error instanceof Error ? error.message : '처리하지 못했습니다. 다시 시도해 주세요.', true);
  }
  updateControls();
}
async function act(work: () => Promise<void>) {
  if (!verified || busy) return;
  busy = true;
  updateControls();
  try { await work(); }
  catch (error) { report(error); }
  finally { busy = false; updateControls(); }
}
async function writeChanges(force: boolean) {
  if (conflict) throw new Error('다른 탭의 변경 사항을 먼저 확인해 주세요.');
  if (draft.status !== 'draft') return;
  while (dirty() || (force && !draft.version)) {
    force = false;
    const submitted = values();
    const snapshot = JSON.stringify(submitted);
    const target = draft.id;
    let next: Draft;
    try {
      next = await json<Draft>(draft.version ? draftPath() : '/drafts', draft.version ? 'PUT' : 'POST',
        { id: target, version: draft.version, ...submitted });
    } catch (error) {
      // An interrupted response can hide a successful write. Adopt only the exact submitted revision.
      if (!verified || (error instanceof ApiError && error.status !== 409 && error.status < 500)) throw error;
      const stored = await json<Draft>('/drafts/' + encodeURIComponent(target)).catch(() => undefined);
      if (!stored || stored.version !== draft.version + 1 || stored.status !== 'draft'
        || stored.title !== submitted.title || stored.description !== submitted.description
        || stored.body !== submitted.body || stored.pubDate !== submitted.pubDate
        || JSON.stringify(stored.tags) !== JSON.stringify(submitted.tags)) throw error;
      next = stored;
    }
    if (target !== draft.id) return;
    draft = next;
    saved = snapshot;
    remember(next);
    updateControls();
  }
  if (draft.version) message('저장됨 · ' + dateLabel.format(new Date(draft.updatedAt)));
}
async function save(force = false) {
  clearTimeout(saveTimer);
  if (!verified) throw new Error('다시 로그인한 뒤 저장해 주세요.');
  if (saving) { await saving; }
  if (!dirty() && (!force || draft.version)) return;
  if (!saving) saving = writeChanges(force).finally(() => { saving = undefined; });
  await saving;
}
function scheduleSave() {
  clearTimeout(saveTimer);
  if (!verified || conflict || draft.status !== 'draft' || !dirty()) return;
  message('저장 중…');
  saveTimer = window.setTimeout(() => { void save().catch(report); }, 1000);
}
async function leaveDraft() {
  if (conflict) {
    if (!window.confirm('이 탭의 입력을 버리고 다른 원고를 여시겠습니까?')) throw new Error('현재 원고를 계속 편집합니다.');
    return;
  }
  await save();
}
async function deleteDraft() {
  if (!draft.version || draft.status !== 'draft' || conflict) return;
  if (!window.confirm('이 초안과 첨부한 사진을 삭제할까요? 현재 입력도 함께 삭제되며 복구할 수 없습니다.')) return;
  clearTimeout(saveTimer);
  if (saving) await saving;
  await request(draftPath() + '?version=' + draft.version, { method: 'DELETE' });
  drafts = drafts.filter(item => item.id !== draft.id);
  setDraft(newDraft());
  message('초안과 첨부한 사진을 삭제했습니다.');
}
async function openDraft(id: string) {
  const next = await json<Draft>('/drafts/' + encodeURIComponent(id));
  setDraft(next);
  await loadPhotos();
}
function renderAssets() {
  const list = byId('asset-list');
  list.replaceChildren();
  for (const asset of draft.assets) {
    const row = document.createElement('li');
    const photo = photos.find(item => item.id === asset.id);
    if (photo) {
      const thumb = document.createElement('img');
      thumb.src = photo.url; thumb.alt = '';
      row.append(thumb);
    }
    const name = document.createElement('span');
    name.textContent = asset.name;
    row.append(name);
    if (draft.status === 'draft') {
      const insert = document.createElement('button');
      insert.type = 'button'; insert.textContent = '본문에 넣기';
      insert.onclick = () => {
        const alt = asset.name.replace(/[\[\]\\\r\n]/g, ' ');
        bodyInput.setRangeText('![' + alt + '](draft-asset:' + asset.id + ')', bodyInput.selectionStart, bodyInput.selectionEnd, 'end');
        bodyInput.focus();
        scheduleSave();
      };
      const remove = document.createElement('button');
      remove.type = 'button'; remove.textContent = '첨부 삭제';
      remove.onclick = () => void act(async () => {
        if (conflict) throw new Error('저장된 원고를 다시 연 뒤 사진을 변경해 주세요.');
        if (bodyInput.value.includes('draft-asset:' + asset.id)) throw new Error('본문에서 이 사진의 링크를 지운 후 첨부를 삭제해 주세요.');
        if (!window.confirm('첨부한 ' + asset.name + ' 사진을 삭제할까요?')) return;
        await save();
        const result = await json<{version:number;updatedAt:string}>(draftPath() + '/assets/' + asset.id + '?version=' + draft.version, 'DELETE');
        Object.assign(draft, result);
        draft.assets = draft.assets.filter(item => item.id !== asset.id);
        if (photo) URL.revokeObjectURL(photo.url);
        photos = photos.filter(item => item.id !== asset.id);
        renderAssets(); remember(draft); message('사진을 삭제했습니다.');
      });
      row.append(insert, remove);
    }
    list.append(row);
  }
}
async function loadPhotos() {
  const target = draft.id;
  for (const asset of draft.assets) {
    if (photos.some(item => item.id === asset.id)) continue;
    const blob = await (await request(draftPath() + '/assets/' + asset.id)).blob();
    if (draft.id !== target) return;
    photos.push({ id: asset.id, name: asset.name, url: URL.createObjectURL(blob) });
    renderAssets();
  }
}
async function upload(files: File[]) {
  if (!files.length) return;
  if (conflict) throw new Error('저장된 원고를 다시 연 뒤 사진을 추가해 주세요.');
  if (draft.assets.length + files.length > 8) throw new Error('원고 하나에 사진을 8장까지 첨부할 수 있습니다.');
  for (const file of files) {
    if (file.size > 4 * 1024 * 1024 || !['image/png','image/jpeg','image/webp','image/gif'].includes(file.type))
      throw new Error(file.name + ' 파일의 형식이나 용량을 확인해 주세요.');
  }
  await save(true);
  for (const file of files) {
    message(file.name + ' 업로드 중…');
    const query = new URLSearchParams({ version: String(draft.version), name: file.name });
    const result = await readJson<Asset & {version:number;updatedAt:string}>(
      request(draftPath() + '/assets?' + query, { method: 'POST', headers: { 'Content-Type': file.type }, body: file }),
    );
    draft.version = result.version;
    draft.updatedAt = result.updatedAt;
    draft.assets.push(result);
    photos.push({ id: result.id, name: result.name, url: URL.createObjectURL(file) });
    remember(draft); renderAssets();
  }
  message('사진을 비공개로 저장했습니다.');
}
async function preview() {
  await loadPhotos();
  const container = document.createElement('div');
  await mountDraftPreview(container, values(), photos);
  previewView.replaceChildren(container);
  previewView.hidden = false;
  previewing = true;
  byId('edit-view').hidden = true;
  byId('write').setAttribute('aria-pressed','false');
  byId('preview').setAttribute('aria-pressed','true');
}
async function publish() {
  if (!publishReady || conflict || draft.status === 'published') return;
  if (draft.status === 'draft') {
    if (!titleInput.value.trim() || !dateInput.value) throw new Error('발행할 글의 제목과 작성일을 입력해 주세요.');
    if (!window.confirm('이 원고를 발행할까요? 본문과 첨부한 사진 전체가 공개 GitHub 저장소에 기록되고 블로그에 게시됩니다. 발행 후 저장소 기록에 남습니다.')) return;
    await save(true);
  }
  message('발행 결과 확인 중…');
  let result: Pick<Draft,'status'|'publishedUrl'|'version'>;
  try {
    result = await json(draftPath() + '/publish', 'POST', { version: draft.version });
  } catch (error) {
    if (verified) {
      const latest = await json<Draft>(draftPath()).catch(() => undefined);
      if (latest?.status === 'published' || latest?.status === 'publishing') {
        Object.assign(draft, { status: latest.status, publishedUrl: latest.publishedUrl, version: latest.version, updatedAt: latest.updatedAt });
        remember(draft);
        renderAssets();
        message(latest.status === 'published' ? '발행했습니다. 배포가 끝나면 글 주소가 열립니다.' : '발행 결과를 확인 중입니다. 잠시 후 발행 다시 확인을 눌러 주세요.');
        return;
      }
      if (latest?.status === 'draft' && latest.version === draft.version) {
        draft.status = 'draft'; remember(draft); renderAssets();
      }
      if (!latest && (!(error instanceof ApiError) || error.status >= 500)) {
        draft.status = 'publishing';
        message('서버에서 발행 결과를 확인하지 못했습니다. 연결 후 발행 다시 확인을 눌러 주세요.', true);
        return;
      }
    }
    throw error;
  }
  Object.assign(draft, result);
  remember(draft);
  renderAssets();
  message('발행했습니다. 배포가 끝나면 글 주소가 열립니다.');
}
async function refresh() {
  if (checking || document.hidden) return;
  const generation = epoch;
  checking = (async () => {
    try {
      const response = await fetch(authOrigin + '/auth/session', {
        credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error();
      const session: Session = await response.json();
      if (generation !== epoch) return;
      const expires = session.expiresAt ?? 0;
      if (session.admin !== true || typeof session.userId !== 'number' || !Number.isSafeInteger(session.userId) || expires <= Date.now()) {
        lock(initialized ? '세션이 만료되었습니다. 새 탭에서 로그인하고 이 탭으로 돌아와 주세요.' : '관리자 GitHub 계정으로 로그인하면 비공개 원고를 열 수 있습니다.');
        return;
      }
      if (user !== undefined && user !== session.userId) forget();
      if (session.draftsReady === false) { lock('비공개 원고 저장소가 아직 연결되지 않았습니다.'); return; }
      user = session.userId; verified = true; publishReady = session.publishReady === true;
      clearTimeout(expiryTimer);
      expiryTimer = window.setTimeout(() => lock('세션이 만료되었습니다. 새 탭에서 다시 로그인해 주세요.'), expires - Date.now());
      if (!initialized) {
        setDraft(newDraft());
        drafts = (await json<{drafts:DraftSummary[]}>('/drafts')).drafts;
        renderList();
        initialized = true;
      }
      if (!verified || document.hidden) return;
      gate.hidden = true; workspace.hidden = false; updateControls();
      if (dirty()) scheduleSave();
    } catch {
      if (generation === epoch) lock('글쓰기 서버를 확인할 수 없습니다. 연결을 확인한 뒤 다시 확인해 주세요.');
    }
  })().finally(() => { checking = undefined; updateControls(); });
  await checking;
}

function start() {
  if (location.hostname === 'blog.rom.kr') { location.replace(authOrigin + '/studio/'); return; }
  byId('new-draft').onclick = () => void act(async () => { await leaveDraft(); setDraft(newDraft()); });
  byId('save').onclick = () => void act(() => save(true));
  byId('delete').onclick = () => void act(deleteDraft);
  byId('retry').onclick = () => void refresh();
  byId('preview').onclick = () => void act(preview);
  byId('write').onclick = showEditor;
  byId('publish').onclick = () => void act(publish);
  byId('reload').onclick = () => void act(async () => {
    if (!window.confirm('현재 입력을 버리고 마지막으로 서버에 저장한 원고를 열까요?')) return;
    await openDraft(draft.id);
  });
  byId('download').onclick = () => {
    const blob = new Blob([JSON.stringify(values(), null, 2)], { type: 'application/json' });
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = href; a.download = '원고-' + draft.id + '.json'; a.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 5000);
  };
  fields.addEventListener('input', event => { if (event.target !== uploadInput) scheduleSave(); });
  uploadInput.onchange = () => {
    const files = Array.from(uploadInput.files || []); uploadInput.value = '';
    void act(() => upload(files));
  };
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('blog-admin-session') : undefined;
  channel?.addEventListener('message', ({data}) => {
    if (data === 'logout') { forget(); lock('로그아웃했습니다.'); }
  });
  window.addEventListener('beforeunload', event => { if (dirty()) event.preventDefault(); });
  window.addEventListener('pagehide', () => lock('로그인 상태를 다시 확인하고 있습니다.'));
  window.addEventListener('pageshow', () => void refresh());
  window.addEventListener('focus', () => void refresh());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { void refresh(); return; }
    workspace.hidden = true;
    gate.hidden = false;
    byId('gate-message').textContent = '로그인 상태를 다시 확인하고 있습니다.';
    byId('gate-actions').hidden = true;
  });
  window.addEventListener('keydown', event => {
    if (verified && !busy && !previewing && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault(); void act(() => save(true));
    }
  });
  void refresh();
}
start();
