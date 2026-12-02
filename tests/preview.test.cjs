const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync('index.html', 'utf8');
const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map(match => match[1]);
const preview = scripts.find(source => source.includes('function previewFileV3'));
assert.ok(preview, 'preview script exists');

function fixture(files, options = {}) {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'https://example.test/', runScripts: 'outside-only'
  });
  const { window } = dom;
  const { document } = window;
  const created = [], fetches = [];
  let scriptsLoaded = 0, downloads = 0;
  window.Blob = Blob;
  window.appointments = [{ id: 1, files }];
  window.filesEditingId = 1;
  window.alert = message => { throw new Error('Unexpected alert: ' + message); };
  window.URL.createObjectURL = blob => { created.push(blob); return 'blob:test-' + created.length; };
  window.URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function () { downloads++; };
  window.HTMLCanvasElement.prototype.getContext = () => ({ fillRect() {}, fillStyle: '' });
  window.fetch = async url => {
    fetches.push(url);
    return options.fetch ? options.fetch(url, fetches.length) : { ok: false, status: 404 };
  };
  const append = document.head.appendChild.bind(document.head);
  document.head.appendChild = element => {
    const result = append(element);
    if (element.tagName === 'SCRIPT') {
      scriptsLoaded++;
      setTimeout(() => {
        if (options.scriptFailure && scriptsLoaded === 1) element.onerror();
        else {
          window.pdfjsLib = {
            GlobalWorkerOptions: {},
            getDocument: ({ data }) => {
              assert.ok(data instanceof window.Uint8Array);
              return { promise: Promise.resolve({
                numPages: 2,
                getPage: async number => ({
                  getViewport: () => ({ width: 100, height: 120 }),
                  render: () => ({ promise: Promise.resolve(number) })
                })
              }) };
            }
          };
          element.onload();
        }
      }, 0);
    }
    return result;
  };
  window.eval(preview);
  return { window, document, created, fetches, get scriptsLoaded() { return scriptsLoaded; }, get downloads() { return downloads; } };
}
async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Preview did not reach the expected state');
}
const pdfBytes = Buffer.from('%PDF-1.4\nexample');
function inline(data, type = 'application/octet-stream') {
  return `data:${type};base64,${Buffer.from(data).toString('base64')}`;
}

test('PDF preview loads pdf.js, draws pages and never downloads automatically', async () => {
  const f = fixture([{ name: 'test.pdf', data: inline(pdfBytes) }]);
  f.window.previewFile(0);
  await until(() => f.document.querySelector('#pv-pdf-canvas'));
  assert.equal(f.scriptsLoaded, 1);
  assert.equal(f.created[0].type, 'application/pdf');
  assert.equal(f.document.getElementById('pv-pdf-cur').textContent, 'صفحة 1 من 2');
  assert.equal(f.downloads, 0);
  f.document.getElementById('pv-pdf-next').click();
  await until(() => f.document.getElementById('pv-pdf-cur').textContent === 'صفحة 2 من 2');
  f.document.getElementById('pv-pdf-prev').click();
  await until(() => f.document.getElementById('pv-pdf-cur').textContent === 'صفحة 1 من 2');
  assert.equal(f.downloads, 0);
  f.document.querySelector('[data-act="download"]').click();
  assert.equal(f.downloads, 1);
  f.window.close();
});

test('PDF library failure shows an error without auto-download and can be retried', async () => {
  const f = fixture([{ name: 'test.pdf', data: inline(pdfBytes) }], { scriptFailure: true });
  f.window.previewFile(0);
  await until(() => f.document.getElementById('pv-body')?.textContent.includes('تعذّرت معاينة PDF'));
  assert.equal(f.document.querySelector('#pv-body iframe'), null);
  assert.equal(f.downloads, 0);
  f.window.previewFile(0);
  await until(() => f.document.querySelector('#pv-pdf-canvas'));
  assert.equal(f.scriptsLoaded, 2);
  assert.equal(f.downloads, 0);
  f.window.close();
});

test('path attachment tries alternate sources and sniffs PDF bytes despite a wrong MIME type', async () => {
  const f = fixture([{ name: 'test.pdf', path: 'files/1/test.pdf' }], {
    fetch: (_url, count) => count === 1
      ? Promise.resolve({ ok: false, status: 503 })
      : Promise.resolve({ ok: true, blob: () => Promise.resolve(new Blob([pdfBytes], { type: 'text/plain' })) })
  });
  f.window.previewFile(0);
  await until(() => f.document.querySelector('#pv-pdf-canvas'));
  assert.equal(f.fetches.length, 2);
  assert.match(f.fetches[0], /^https:\/\/raw\.githubusercontent\.com\//);
  assert.match(f.fetches[1], /^https:\/\/github\.com\//);
  assert.equal(f.created[0].type, 'application/pdf');
  assert.equal(f.downloads, 0);
  f.window.close();
});

test('image preview is shown in the overlay without a download', async () => {
  const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
  const f = fixture([{ name: 'image.png', data: inline(png) }]);
  f.window.previewFile(0);
  await until(() => f.document.querySelector('#pv-body img'));
  assert.equal(f.created[0].type, 'image/png');
  assert.equal(f.downloads, 0);
  f.window.close();
});

test('unavailable attachment shows an error and does not download', async () => {
  const f = fixture([{ name: 'missing.pdf', path: 'files/1/missing.pdf' }]);
  f.window.console.warn = () => {};
  f.window.previewFile(0);
  await until(() => f.document.getElementById('pv-body')?.textContent.includes('تعذّر جلب الملف'));
  assert.equal(f.fetches.length, 3);
  assert.equal(f.downloads, 0);
  f.window.close();
});
