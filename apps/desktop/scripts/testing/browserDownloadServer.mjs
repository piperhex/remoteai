// The manager must own the second, credential-free request. Keep the first response
// alive long enough to detect double downloads and exercise the original-session fallback.
export const downloadPath = '/slow?part=1%2B2&part=3';
export const size = 8 * 1024 * 1024;
export const requests = [];
const etag = '"fixture-v1"';

export function serveFile(request, response) {
  const { url, headers } = request;
  const backend = headers['user-agent'] === 'RemoteAI-Downloads';
  const range = headers.range?.match(/^bytes=(\d+)-(\d*)$/);
  const offset = Number(range?.[1] ?? 0);
  const entry = { backend, offset, sent: offset, closed: false, method: request.method,
    cookie: !!headers.cookie, validator: headers['if-range'] };
  requests.push(entry);
  if (url === '/opening' && backend) {
    response.on('close', () => { entry.closed = true; });
    return;
  }
  if (url === '/once' && backend) {
    response.writeHead(410);
    response.end();
    return;
  }
  const short = url === '/once' || url === '/submit';
  const total = short ? 256 * 1024 : size;
  const end = range?.[2] ? Number(range[2]) + 1 : total;
  if (end > total || end <= offset) {
    response.writeHead(416);
    response.end();
    return;
  }
  const name = { '/once': 'once.txt', '/submit': 'submit.txt', '/opening': 'opening.bin' }[url] ?? 'sample.bin';
  // Allow WebView2 to issue a one-byte If-Range probe on repeated public downloads.
  response.writeHead(range ? 206 : 200, {
    'Content-Type': 'application/octet-stream', 'Content-Length': end - offset,
    'Cache-Control': url === downloadPath ? 'private, max-age=60' : 'no-store',
    'Content-Disposition': 'attachment; filename="' + name + '"', 'Accept-Ranges': 'bytes', ETag: etag,
    ...(range ? { 'Content-Range': 'bytes ' + offset + '-' + (end - 1) + '/' + total } : {}),
  });
  const timer = setInterval(() => {
    const bytes = Math.min(128 * 1024, end - entry.sent);
    response.write(Buffer.alloc(bytes, 7));
    entry.sent += bytes;
    if (entry.sent === end) {
      clearInterval(timer);
      response.end();
    }
  }, 100);
  response.on('close', () => {
    entry.closed = true;
    clearInterval(timer);
  });
}

export function verifyBackend(expect) {
  const browser = requests.filter(request => !request.backend);
  const backend = requests.filter(request => request.backend);
  expect(backend).toHaveLength(2);
  const [initial, resume] = backend;
  expect(browser.length).toBeGreaterThan(0);
  expect(browser.every(request => request.closed && request.method === 'GET')).toBe(true);
  expect(browser.reduce((total, request) => total + request.sent - request.offset, 0)).toBeLessThan(size);
  expect(initial).toMatchObject({ backend: true, method: 'GET', offset: 0, cookie: false });
  expect(resume).toMatchObject({ backend: true, method: 'GET', validator: etag, cookie: false });
  expect(resume.offset).toBeGreaterThan(0);
  expect(resume.offset).toBeLessThan(size);
  expect(resume.sent).toBe(size);
}
