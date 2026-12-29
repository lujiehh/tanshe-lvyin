export async function onRequest(context) {
  const url = new URL(context.request.url);
  const upstream = `https://tanshe-lvyin.isspiderya.workers.dev${url.pathname}${url.search}`;
  const headers = new Headers(context.request.headers);
  headers.set('Host', 'tanshe-lvyin.isspiderya.workers.dev');

  return fetch(upstream, {
    method: context.request.method,
    headers,
    body:
      context.request.method !== 'GET' && context.request.method !== 'HEAD'
        ? context.request.body
        : undefined,
  });
}
