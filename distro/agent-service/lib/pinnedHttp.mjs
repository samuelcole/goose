import https from 'node:https';

export function normalizeFingerprint(fingerprint) {
  return (fingerprint ?? '').replace(/:/g, '').toUpperCase();
}

/**
 * GETs statusUrl over TLS without validating the certificate chain (it's
 * self-signed), but only accepts the response if the live certificate's own
 * SHA-256 fingerprint matches expectedFingerprint exactly: trust-on-first-use
 * pinning, the same model Skink's desktop app uses for goose serve's
 * certificate (see trustBackendCertificate in ui/desktop/src/main.ts). The
 * pin itself was recorded from the child process's own stdout when we
 * started it (see skinkd.mjs), not from anything that crossed the network,
 * so this check is what stops a later caller from being handed a connection
 * to some other process that happens to be squatting on the port.
 */
export function pinnedStatusCheck(statusUrl, expectedFingerprint, { timeoutMs = 2000 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    let url;
    try {
      url = new URL(statusUrl);
    } catch {
      finish({ ok: false, reason: 'bad_url' });
      return;
    }

    const req = https.request(
      {
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname || '/',
        method: 'GET',
        rejectUnauthorized: false,
        timeout: timeoutMs,
        // Force a fresh TLS handshake every time instead of letting the
        // default keep-alive agent resume a cached session: a resumed
        // session can hand back a peer certificate with no fingerprint256,
        // which looked like a pin mismatch under concurrent probing even
        // though the connection itself was fine.
        agent: false,
      },
      (res) => {
        const cert = res.socket?.getPeerCertificate?.();
        const fingerprintMatches =
          Boolean(cert?.fingerprint256) &&
          normalizeFingerprint(cert.fingerprint256) === normalizeFingerprint(expectedFingerprint);
        res.resume();
        res.on('end', () => {
          finish({
            ok: fingerprintMatches && res.statusCode === 200,
            statusCode: res.statusCode,
            fingerprintMatches,
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      finish({ ok: false, reason: 'timeout' });
    });
    req.on('error', () => finish({ ok: false, reason: 'error' }));
    req.end();
  });
}
