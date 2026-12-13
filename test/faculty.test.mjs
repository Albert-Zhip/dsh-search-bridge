import test from 'node:test';
import assert from 'node:assert/strict';
import {cnFacultyProbe} from '../lib/faculty.js';
import {validatePublicUrl} from '../lib/ssrf.js';

function htmlResponse(bufferOrString, contentType = 'text/html; charset=utf-8', status = 200) {
  const buf = typeof bufferOrString === 'string' ? Buffer.from(bufferOrString, 'utf8') : bufferOrString;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({'content-type': contentType}),
    arrayBuffer: async () => buf
  };
}

test('cnFacultyProbe search parses Bing CN results and merges OpenAlex authors', async () => {
  const bingHtml = `<html><body><ol id="b_results">
    <li class="b_algo">
      <h2><a href="https://people.ucas.edu.cn/~demo">张老师个人主页 - 中国科学院大学</a></h2>
      <p>联系方式：zhang.demo [at] ia.ac.cn，招收2028级直博生</p>
    </li>
  </ol></body></html>`;

  const fetchImpl = async url => {
    if (url.startsWith('https://cn.bing.com/search')) return htmlResponse(bingHtml);
    if (url.startsWith('https://api.openalex.org/authors')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [{
            id: 'https://openalex.org/A123456',
            display_name: 'Demo Zhang',
            last_known_institutions: [{display_name: 'CASIA'}]
          }]
        })
      };
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const res = await cnFacultyProbe(
    {mode: 'search', query: '张老师', domains: ['people.ucas.edu.cn', 'ia.cas.cn'], openAlex: true},
    {fetchImpl}
  );
  assert.equal(res.candidates.length, 2);
  assert.deepEqual(res.candidates[0].emails, ['zhang.demo@ia.ac.cn']);
  assert.equal(res.candidates[1].url, 'https://openalex.org/A123456');
});

test('cnFacultyProbe extract handles GB18030 encoding, obfuscated emails, academic links, and admission signals', async () => {
  // GBK bytes for: "<title>测试导师</title><p>招生信息：2028级博导，招收直博生</p><p>Email: test#ia.ac.cn</p><a href=\"https://scholar.google.com/citations?user=xyz\">Scholar</a>"
  const gbkTitle = Buffer.from([0xb2, 0xe2, 0xca, 0xd4, 0xb5, 0xbc, 0xca, 0xa6]); // 测试导师
  const gbkAdmission = Buffer.from([
    0xd5, 0xd0, 0xc9, 0xfa, 0xd0, 0xc5, 0xcf, 0xa2, 0xa3, 0xba, // 招生信息：
    0x32, 0x30, 0x32, 0x38, 0xb2, 0xa9, 0xb5, 0xbc // 2028博导
  ]);
  const bytes = Buffer.concat([
    Buffer.from('<html><head><meta charset="gb2312"><title>'),
    gbkTitle,
    Buffer.from('</title></head><body><script>var x="bad@ignore.com";</script><p>'),
    gbkAdmission,
    Buffer.from('</p><p>Contact: prof.test # ia [dot] ac [dot] cn and lab (at) demo.edu.cn</p>'),
    Buffer.from('<a href="https://scholar.google.com/citations?user=xyz">Google Scholar</a>'),
    Buffer.from('<a href="https://dblp.org/pid/12/3456">DBLP</a>'),
    Buffer.from('<a href="mailto:direct@ia.ac.cn">Mail</a></body></html>')
  ]);

  const fetchImpl = async () => htmlResponse(bytes, 'text/html');
  const lookupImpl = async () => [{address: '159.226.21.1', family: 4}];

  const res = await cnFacultyProbe(
    {mode: 'extract', url: 'https://people.ucas.edu.cn/~demo'},
    {fetchImpl, lookupImpl}
  );

  assert.equal(res.title, '测试导师');
  assert.ok(res.emails.includes('prof.test@ia.ac.cn'));
  assert.ok(res.emails.includes('lab@demo.edu.cn'));
  assert.ok(res.emails.includes('direct@ia.ac.cn'));
  assert.ok(!res.emails.includes('bad@ignore.com'));
  assert.equal(res.academicLinks.length, 2);
  assert.ok(res.admissionSignals.some(line => line.includes('招生信息') && line.includes('博导')));
});

test('SSRF protection blocks localhost, private IPs, and non-HTTP schemes', async () => {
  await assert.rejects(() => validatePublicUrl('http://127.0.0.1:8080/admin'), /non-public/);
  await assert.rejects(() => validatePublicUrl('http://192.168.1.10/'), /non-public/);
  await assert.rejects(() => validatePublicUrl('http://10.0.0.1/'), /non-public/);
  await assert.rejects(() => validatePublicUrl('http://localhost/test'), /public hostname/);
  await assert.rejects(() => validatePublicUrl('http://service.internal/secret'), /public hostname/);
  await assert.rejects(() => validatePublicUrl('file:///C:/Windows/win.ini'), /public HTTP\(S\)/);
  await assert.rejects(
    () => validatePublicUrl('https://evil.example/', {lookupImpl: async () => [{address: '127.0.0.1', family: 4}]}),
    /non-public/
  );
});
