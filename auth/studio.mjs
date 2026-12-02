const BLOG = 'https://blog.rom.kr';

// Serve only the editor entry point, theme template and its static resources on the admin origin.
// In particular, never proxy blog articles, arbitrary URLs, or user-provided HTML/SVG uploads.
export async function studioResource(request, url, headers) {
  const path = url.pathname;
  let type;
  if (path === '/studio/') type = 'text/html';
  else if (path === '/studio-preview/') type = 'text/plain';
  else if (/^\/_astro\/[a-z0-9_.-]+\.js$/i.test(path)) type = 'text/javascript';
  else if (path === '/profile-avatar.css' || /^\/_astro\/[a-z0-9_.-]+\.css$/i.test(path)) type = 'text/css';
  else if (path === '/fonts/libre-franklin-variable.ttf') type = 'font/ttf';
  else if (path === '/favicon.svg') type = 'image/svg+xml';
  else if (/^\/uploads\/(?:[\w-]+\/)*[\w.-]+\.(?:webp|png|jpe?g|gif)$/i.test(path)) type = 'image';
  else return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers });
  const upstream = await fetch(BLOG + path, { method: request.method, redirect: 'manual' });
  if (!upstream.ok) return new Response(null, { status: upstream.status === 404 ? 404 : 502, headers });
  const mime = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type === 'text/javascript' && !['text/javascript', 'application/javascript'].includes(mime)) return new Response(null, { status: 502, headers });
  if (type === 'image') {
    if (!['image/webp', 'image/png', 'image/jpeg', 'image/gif'].includes(mime)) return new Response(null, { status: 502, headers });
    type = mime;
  } else if ((type === 'text/html' || type === 'text/plain') && mime !== 'text/html') return new Response(null, { status: 502, headers });
  headers.set('Content-Type', type.startsWith('text/') ? type + '; charset=utf-8' : type);
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  if (path === '/studio/') headers.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; frame-src 'self' about:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  return new Response(upstream.body, { status: 200, headers });
}
