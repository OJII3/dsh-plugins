/**
 * Answer requests that do not match a static asset. The relay page is the only
 * served file; Workers static assets serve it before this handler runs.
 */
const worker = {
  fetch(_request?: Request): Response {
    return new Response('Not Found', {
      status: 404,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  },
}

export default worker
