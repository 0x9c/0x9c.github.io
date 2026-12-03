import MarkdownIt from 'markdown-it';

type DraftContent = { title: string; description: string; body: string; tags: string[]; pubDate: string };
type Photo = { id: string; name: string; url: string };
const dateFormatter = new Intl.DateTimeFormat('ko-KR', {
  year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC',
});

function renderBody(body: string, photos: Photo[]) {
  const md = new MarkdownIt({ html: false, linkify: true });
  const escape = md.utils.escapeHtml;
  md.renderer.rules.image = (tokens, index) => {
    const token = tokens[index];
    const alt = escape(token.content);
    const src = token.attrGet('src') || '';
    const photo = photos.find(item => src === 'draft-asset:' + item.id);
    return photo ? `<img src="${escape(photo.url)}" alt="${alt}">` : `<span>[${alt || '외부 이미지'}]</span>`;
  };
  md.renderer.rules.link_open = () => '<a aria-disabled="true">';
  md.renderer.rules.fence = (tokens, index) => {
    const block = tokens[index];
    const language = escape(block.info.trim().split(/\s+/)[0]?.toUpperCase() || 'TEXT');
    return `<div class="code-block"><div class="code-block-toolbar"><span class="code-block-language">${language}</span></div><pre><code>${escape(block.content)}</code></pre></div>`;
  };
  return md.render(body);
}

function fillGallery(doc: Document, photos: Photo[], title: string) {
  const gallery = doc.querySelector('.andromeda-gallery, .post-gallery');
  if (!gallery) return;
  const item = gallery.firstElementChild;
  if (!photos.length || !item) { gallery.remove(); return; }
  gallery.replaceChildren();
  for (const [index, photo] of photos.entries()) {
    const copy = item.cloneNode(true) as HTMLElement;
    const img = copy.querySelector('img')!;
    img.src = photo.url;
    img.alt = `${title} 사진 ${index + 1}`;
    gallery.append(copy);
  }
  gallery.classList.toggle(gallery.classList.contains('andromeda-gallery') ? 'andromeda-gallery-single' : 'post-gallery-single', photos.length === 1);
}

export async function mountDraftPreview(container: HTMLElement, data: DraftContent, photos: Photo[]) {
  const response = await fetch('/studio-preview/', { credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw new Error('글 테마를 불러오지 못했습니다.');
  const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
  const article = doc.querySelector('#content article');
  if (!article) throw new Error('글 미리보기 양식을 찾을 수 없습니다.');
  for (const node of doc.querySelectorAll('script, iframe, object, embed, base, dialog, meta[http-equiv], link:not([rel="stylesheet"])')) node.remove();
  for (const link of doc.querySelectorAll('link[rel="stylesheet"]')) {
    if (link.getAttribute('href') !== '/profile-avatar.css') link.remove();
  }
  for (const style of doc.querySelectorAll('style')) {
    style.textContent = style.textContent.replace(/@import\s+(?:url\(\s*)?(["'])(https?:\/\/.*?)\1\s*\)?\s*;/gi, '');
  }
  for (const node of doc.querySelectorAll('*')) {
    for (const attribute of node.getAttributeNames()) {
      if (/^on/i.test(attribute) || ['autofocus', 'action', 'formaction', 'srcset', 'target', 'ping'].includes(attribute)) node.removeAttribute(attribute);
    }
  }
  for (const link of doc.querySelectorAll('a[href]')) link.removeAttribute('href');
  for (const input of doc.querySelectorAll('input, button')) input.setAttribute('disabled', '');
  const title = data.title.trim() || '제목 없는 글';
  article.querySelector('h1')!.textContent = title;
  const description = article.querySelector('.article-description');
  if (description) {
    if (data.description) description.textContent = data.description;
    else description.remove();
  }
  const time = article.querySelector('time')!;
  const date = new Date(data.pubDate);
  if (Number.isFinite(date.valueOf())) {
    time.dateTime = data.pubDate;
    time.textContent = dateFormatter.format(date);
  } else {
    time.removeAttribute('datetime');
    time.textContent = '작성일 미정';
  }
  const privatePhotos = photos.filter(photo => photo.url.startsWith('blob:' + location.origin + '/'));
  fillGallery(doc, privatePhotos.filter(photo => !data.body.includes('draft-asset:' + photo.id)), title);
  const body = article.querySelector('.prose')!;
  if (data.body.trim()) body.innerHTML = renderBody(data.body, privatePhotos);
  else if (body.classList.contains('andromeda-prose')) {
    const fallback = doc.createElement('p');
    fallback.textContent = data.description;
    body.replaceWith(...(data.description ? [fallback] : []));
  }
  const topics = article.querySelector('.andromeda-entry-topics');
  if (topics) {
    const tags = data.tags.map(tag => tag.trim().toLowerCase());
    for (const link of topics.querySelectorAll('a')) {
      if (!tags.includes(link.textContent.trim().slice(1).toLowerCase())) link.remove();
    }
    if (!topics.querySelector('a')) topics.remove();
  }
  const policy = doc.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; form-action 'none'; base-uri 'none'";
  doc.head.prepend(policy);
  const frame = document.createElement('iframe');
  frame.title = '현재 블로그 테마로 보는 발행 전 미리보기';
  frame.sandbox.add('allow-same-origin');
  frame.referrerPolicy = 'no-referrer';
  frame.style.cssText = 'display:block;width:100%;height:76vh;border:0;';
  frame.addEventListener('load', () => {
    const view = frame.contentWindow;
    const entry = frame.contentDocument?.querySelector('#content article');
    if (view && entry && entry.getBoundingClientRect().top >= view.innerHeight * 0.6) {
      view.scrollTo({ top: entry.getBoundingClientRect().top + view.scrollY - 16, behavior: 'instant' });
    }
  }, { once: true });
  frame.srcdoc = '<!doctype html>' + doc.documentElement.outerHTML;
  container.replaceChildren(frame);
}
