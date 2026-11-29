// The temporary Pages address exposes only the public media-share endpoints.
interface ShareService {
  fetch(request: Request): Promise<Response>;
}
export async function onRequest(context: { request: Request; env: { SHARE_SERVICE: ShareService } }) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname.slice('/api'.length);
  const isUpload = path === '/shares' || path === '/shares/';
  const isDownload = /^\/shares\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?:\/download)?$/i.test(path);
  if (!isUpload && !isDownload) return new Response(null, { status: 404 });
  const methods = isUpload ? ['POST'] : ['GET', 'HEAD'];
  const origin = request.headers.get('Origin');
  const cors = new Headers({ Vary: 'Origin' });
  if (origin === url.origin || origin === 'app://openreel') {
    cors.set('Access-Control-Allow-Origin', origin);
    cors.set('Access-Control-Allow-Methods', methods.join(', '));
    cors.set('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (!methods.includes(request.method)) {
    cors.set('Allow', methods.join(', '));
    return new Response(null, { status: 405, headers: cors });
  }
  const headers = new Headers();
  if (isUpload && request.headers.has('Content-Type')) headers.set('Content-Type', request.headers.get('Content-Type')!);
  const upstream = await env.SHARE_SERVICE.fetch(new Request('https://share-service' + (isUpload ? '/shares' : path), {
    method: request.method === 'HEAD' ? 'GET' : request.method,
    headers,
    body: isUpload ? request.body : undefined,
  }));
  const responseHeaders = new Headers(upstream.headers);
  for (const [key, value] of cors) responseHeaders.set(key, value);
  return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers: responseHeaders });
}
