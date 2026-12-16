import https from 'node:https';

/**
 * A minimal fetch-shaped function (just enough for gooseServe.ts's own
 * readiness poll, which only reads response.ok) that skips TLS chain
 * validation. It is used solely to poll the child's /status right after we
 * spawned it ourselves: the trust decision for that child is "we just forked
 * it", not anything this request receives over the wire, so skipping chain
 * validation here gives up nothing. The certificate's fingerprint is read
 * from the same child's stdout (see startGooseServe's own parsing) and is
 * what every later caller is pinned against, via pinnedHttp.mjs.
 */
export function insecureReadinessFetch(input, init = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(input);
    } catch (err) {
      reject(err);
      return;
    }

    const req = https.request(
      {
        hostname: url.hostname,
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: init.method ?? 'GET',
        rejectUnauthorized: false,
        signal: init.signal,
        agent: false,
      },
      (res) => {
        res.resume();
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          resolve({ ok: status >= 200 && status < 300, status });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}
