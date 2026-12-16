// Synthetic page that uses each browser feature a site may need from the
// browser around it. Every control writes what happened into #log, so a test
// can read the outcome from the page as well as from the browser's chrome.
//   node features.mjs [port]   (default 8792)
import { createServer } from "node:http";

const PDF = (() => {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    null,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const text = "BT /F1 18 Tf 20 70 Td (Synthetic test PDF) Tj ET";
  objs[3] = `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
  let out = "%PDF-1.4\n";
  const offsets = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
})();

const FEATURES = `<!doctype html><html><head><meta charset=utf-8><title>Browser features</title>
<style>body{font:15px system-ui;margin:1.5em} button,select,input,a{display:block;margin:10px 0;font:15px system-ui;padding:6px} #log{white-space:pre;font:12px ui-monospace;border-top:1px solid #999;margin-top:1em}</style></head><body>
<h1>Browser features</h1>
<button id="alert">alert()</button>
<button id="confirm">confirm()</button>
<button id="prompt">prompt()</button>
<button id="geo">Where am I? (geolocation)</button>
<button id="notify">Allow notifications</button>
<button id="camera">Use camera</button><button id="camhold">Hold camera</button><button id="camstop">Stop camera</button>
<select id="select"><option>One</option><option>Two</option><option>Three</option></select>
<input id="date" type="date">
<input id="color" type="color" value="#336699">
<input id="file" type="file">
<a id="download" href="/download">Download a file</a>
<button id="popup">window.open()</button>
<button id="oauth">Sign in with a popup (opener + close)</button>
<a id="blank" href="/target" target="_blank">Link with target=_blank</a>
<a id="pdf" href="/doc.pdf">A PDF</a>
<a id="auth" href="/auth">Page behind HTTP sign-in</a>
<a id="login" href="/login">Sign-in form</a>
<button id="fullscreen">Full screen</button>
<button id="print">print()</button>
<a id="neterror" href="http://127.0.0.1:1/">Unreachable site</a>
<a id="external" href="skinktest://nothing">Link to an app (unknown scheme)</a>
<p id="tooltip" title="A tooltip from the page">Hover for a tooltip</p>
<p id="ctx">Right-click here</p>
<input id="history" name="searchterm" placeholder="Form history">
<div id="log">LOG:</div>
<script>
const log = (s) => { document.getElementById('log').textContent += '\\n' + s; };
const on = (id, f) => document.getElementById(id).addEventListener('click', f);
on('alert', () => { alert('Hello from the page'); log('alert:returned'); });
on('confirm', () => log('confirm:' + confirm('Proceed?')));
on('prompt', () => log('prompt:' + prompt('Your name?', 'x')));
on('geo', () => navigator.geolocation.getCurrentPosition((p) => log('geo:ok ' + p.coords.latitude), (e) => log('geo:error ' + e.code + ' ' + e.message), { timeout: 30000 }));
on('notify', () => Notification.requestPermission().then((r) => log('notify:' + r)));
on('camhold', () => navigator.mediaDevices.getUserMedia({ video: true }).then((s) => { window.held = s; log('camhold:on'); }, (e) => log('camhold:error ' + e.name)));
on('camstop', () => { window.held?.getTracks().forEach((t) => t.stop()); log('camhold:off'); });
on('camera', () => navigator.mediaDevices.getUserMedia({ video: true }).then((s) => { log('camera:ok ' + s.getVideoTracks().length); s.getTracks().forEach((t) => t.stop()); }, (e) => log('camera:error ' + e.name)));
document.getElementById('select').addEventListener('change', (e) => log('select:' + e.target.value));
document.getElementById('date').addEventListener('change', (e) => log('date:' + e.target.value));
document.getElementById('color').addEventListener('input', (e) => log('color:' + e.target.value));
document.getElementById('file').addEventListener('change', (e) => log('file:' + e.target.files.length));
on('popup', () => { const w = window.open('/target?popup', 'pop', 'width=400,height=300'); log('popup:' + (w ? 'opened' : 'blocked')); });
on('oauth', () => { const w = window.open('/oauth-popup', 'signin', 'width=420,height=520'); log('oauth:opened ' + Boolean(w)); });
addEventListener('message', (e) => { if (e.data?.signedIn) log('oauth:got ' + e.data.signedIn); });
on('fullscreen', () => document.documentElement.requestFullscreen().then(() => log('fullscreen:yes'), (e) => log('fullscreen:error ' + e.message)));
on('print', () => { window.print(); log('print:returned'); });
document.addEventListener('fullscreenchange', () => log('fullscreenchange:' + Boolean(document.fullscreenElement)));
log('ready');
</script></body></html>`;

const simple = (title, body) => `<!doctype html><html><head><meta charset=utf-8><title>${title}</title></head><body style="font:15px system-ui;margin:2em">${body}<div id="log">LOG:</div></body></html>`;

export function serveFeatures(port = 0) {
  const server = createServer((req, res) => {
    const path = req.url.split("?")[0];
    if (path === "/features") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(FEATURES);
    if (path === "/download") return res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="skink-test-download.bin"' }).end("synthetic download\n");
    if (path === "/doc.pdf") return res.writeHead(200, { "content-type": "application/pdf" }).end(PDF);
    if (path === "/auth") {
      const ok = req.headers.authorization === "Basic " + Buffer.from("test:test").toString("base64");
      return ok ? res.writeHead(200, { "content-type": "text/html" }).end(simple("Signed in", "<h1>Signed in</h1>"))
        : res.writeHead(401, { "www-authenticate": 'Basic realm="Skink test"', "content-type": "text/html" }).end("<h1>401</h1>");
    }
    if (path === "/geo") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ location: { lat: 51.5, lng: -0.12 }, accuracy: 20 }));
    if (path === "/login") return res.writeHead(200, { "content-type": "text/html" }).end(simple("Sign in", `<form action="/welcome" method="post"><input id="user" name="user" autocomplete="username" value="alice"><input id="pass" name="pass" type="password" autocomplete="current-password" value="correct horse"><button id="submit">Sign in</button></form>`));
    if (path === "/oauth-popup") return res.writeHead(200, { "content-type": "text/html" }).end(simple("Sign in", `<h1>Signing in…</h1><script>setTimeout(() => { if (window.opener) window.opener.postMessage({ signedIn: 'token-123' }, '*'); document.title = 'opener:' + Boolean(window.opener); setTimeout(() => window.close(), 300); }, 400);</script>`));
    if (path === "/welcome") return res.writeHead(200, { "content-type": "text/html" }).end(simple("Welcome", "<h1>Welcome</h1>"));
    if (path === "/leave") return res.writeHead(200, { "content-type": "text/html" }).end(simple("Unsaved work", `<textarea id="t">draft</textarea><a id="away" href="/target">Leave</a><script>document.getElementById('t').addEventListener('input',()=>{});addEventListener('beforeunload',(e)=>{e.preventDefault();e.returnValue='';});</script>`));
    if (path === "/history") return res.writeHead(200, { "content-type": "text/html" }).end(simple("Form history", `<form action="/target" method="get"><input id="q" name="searchterm" value="walden"><button id="go">Search</button></form>`));
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(simple(`Page ${path}`, `<h1>${path}</h1>`));
  });
  return new Promise((r) => server.listen(port, "127.0.0.1", () => r({ server, port: server.address().port })));
}
if (import.meta.url === `file://${process.argv[1]}`) serveFeatures(Number(process.argv[2] ?? 8792)).then(({ port }) => console.log(`features on http://127.0.0.1:${port}`));
