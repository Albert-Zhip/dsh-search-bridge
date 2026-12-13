import test from 'node:test';
import assert from 'node:assert/strict';
import {dblpAuthorPapers} from '../lib/dblp.js';

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data)
  };
}

function textResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body
  };
}

test('dblpAuthorPapers parses PID XML, computes author positions, and filters by year', async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<dblpperson name="Alice Zhang 0001">
  <r><inproceedings key="conf/iclr/WangZ26">
    <author pid="11/1111">Bob Wang</author>
    <author pid="22/2222">Alice Zhang 0001</author>
    <title>Fast <i>Bridge</i> &amp; Search</title>
    <booktitle>ICLR</booktitle>
    <year>2026</year>
    <ee>https://doi.org/10.1000/iclr26</ee>
  </inproceedings></r>
  <r><article key="journals/corr/abs-2501-00001">
    <author pid="22/2222">Alice Zhang 0001</author>
    <title>Solo Survey</title>
    <journal>CoRR</journal>
    <year>2025</year>
    <ee>https://arxiv.org/abs/2501.00001</ee>
  </article></r>
  <r><inproceedings key="conf/neurips/ZhangL25">
    <author pid="22/2222">Alice Zhang 0001</author>
    <author pid="33/3333">Carol Li</author>
    <title>First Author Work</title>
    <booktitle>NeurIPS</booktitle>
    <year>2025</year>
  </inproceedings></r>
  <r><inproceedings key="conf/icml/Old23">
    <author pid="11/1111">Bob Wang</author>
    <author pid="22/2222">Alice Zhang 0001</author>
    <author pid="33/3333">Carol Li</author>
    <title>Middle Old Paper</title>
    <booktitle>ICML</booktitle>
    <year>2023</year>
  </inproceedings></r>
</dblpperson>`;

  const fetchImpl = async url => {
    if (url.includes('/search/author/api')) {
      return jsonResponse({
        result: {
          hits: {
            hit: [{
              info: {
                author: 'Alice Zhang 0001',
                url: 'https://dblp.org/pid/22/2222',
                notes: {note: {'@type': 'affiliation', text: 'Institute of Automation, CAS'}}
              }
            }]
          }
        }
      });
    }
    if (url === 'https://dblp.org/pid/22/2222.xml') {
      return textResponse(xml);
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const res = await dblpAuthorPapers(
    {author: 'Alice Zhang', yearFrom: 2025, yearTo: 2026, limit: 10},
    {fetchImpl}
  );

  assert.equal(res.pid, '22/2222');
  assert.equal(res.papers.length, 3);
  assert.equal(res.papers[0].title, 'Fast Bridge & Search');
  assert.equal(res.papers[0].year, 2026);
  assert.equal(res.papers[0].authorPosition, 2);
  assert.equal(res.papers[0].totalAuthors, 2);
  assert.equal(res.papers[0].isLastAuthor, true);
  assert.equal(res.papers[0].roleTag, 'LAST');

  const solo = res.papers.find(p => p.title === 'Solo Survey');
  assert.equal(solo.roleTag, 'SOLO');
  const first = res.papers.find(p => p.title === 'First Author Work');
  assert.equal(first.roleTag, 'FIRST');
  assert.equal(first.isFirstAuthor, true);
});

test('dblpAuthorPapers returns ambiguous candidates and disambiguates via affiliationHint', async () => {
  const authorHits = {
    result: {
      hits: {
        hit: [
          {
            info: {
              author: 'Wei Chen 0001',
              url: 'https://dblp.org/pid/10/1001',
              notes: {note: {'@type': 'affiliation', text: 'Zhejiang University'}}
            }
          },
          {
            info: {
              author: 'Wei Chen 0002',
              url: 'https://dblp.org/pid/10/1002',
              notes: {note: {'@type': 'affiliation', text: 'Nanjing University'}}
            }
          }
        ]
      }
    }
  };

  const fetchImpl = async url => {
    if (url.includes('/search/author/api')) return jsonResponse(authorHits);
    if (url === 'https://dblp.org/pid/10/1002.xml') {
      return textResponse(`<dblpperson name="Wei Chen 0002"><r><article key="journals/tpami/Chen26">
        <author pid="99/9999">Student A</author>
        <author pid="10/1002">Wei Chen 0002</author>
        <author pid="88/8888">Senior B</author>
        <title>Middle Role Check</title><journal>TPAMI</journal><year>2026</year>
      </article></r></dblpperson>`);
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const ambiguous = await dblpAuthorPapers({author: 'Wei Chen'}, {fetchImpl});
  assert.equal(ambiguous.ambiguous, true);
  assert.equal(ambiguous.candidates.length, 2);
  assert.equal(ambiguous.papers.length, 0);

  const disambiguated = await dblpAuthorPapers(
    {author: 'Wei Chen', affiliationHint: 'Nanjing'},
    {fetchImpl}
  );
  assert.equal(disambiguated.pid, '10/1002');
  assert.equal(disambiguated.papers.length, 1);
  assert.equal(disambiguated.papers[0].roleTag, 'MIDDLE');
  assert.equal(disambiguated.papers[0].authorPosition, 2);
});

test('dblpAuthorPapers falls back cleanly to OpenAlex when DBLP returns HTTP 202 bot challenge', async () => {
  const fetchImpl = async url => {
    if (url.startsWith('https://dblp.org/')) {
      return {
        ok: true,
        status: 202,
        headers: new Headers({'content-type': 'text/html; charset=utf-8'}),
        text: async () => '<!doctype html><html><title>Making sure you are not a bot!</title></html>'
      };
    }
    if (url.startsWith('https://api.openalex.org/authors')) {
      return jsonResponse({
        results: [{
          id: 'https://openalex.org/A500001',
          display_name: 'Xiaohu Zhou',
          works_count: 42,
          last_known_institutions: [{display_name: 'Institute of Automation, Chinese Academy of Sciences'}]
        }]
      });
    }
    if (url.startsWith('https://api.openalex.org/works')) {
      return jsonResponse({
        results: [{
          id: 'https://openalex.org/W900001',
          type: 'article',
          title: 'Upper limb motor sequence analysis',
          publication_year: 2025,
          doi: 'https://doi.org/10.1109/tii.2025.0001',
          primary_location: {source: {display_name: 'IEEE TII'}},
          authorships: [
            {author: {id: 'https://openalex.org/A1', display_name: 'Student One'}, is_corresponding: false},
            {author: {id: 'https://openalex.org/A500001', display_name: 'Xiaohu Zhou'}, is_corresponding: true}
          ]
        }]
      });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const res = await dblpAuthorPapers(
    {author: 'Xiaohu Zhou', affiliationHint: 'Automation', yearFrom: 2025, yearTo: 2026},
    {fetchImpl}
  );
  assert.equal(res.source, 'openalex');
  assert.match(res.fallbackReason, /HTTP 202/);
  assert.equal(res.papers.length, 1);
  assert.equal(res.papers[0].roleTag, 'LAST');
  assert.equal(res.papers[0].isCorresponding, true);
  assert.equal(res.papers[0].venue, 'IEEE TII');
});

test('dblpAuthorPapers rejects invalid inputs cleanly', async () => {
  await assert.rejects(() => dblpAuthorPapers({author: '   '}), /author is required/);
  await assert.rejects(() => dblpAuthorPapers({author: 'Alice', limit: 99}), /limit/);
  await assert.rejects(() => dblpAuthorPapers({author: 'Alice', pid: '../bad'}), /Invalid DBLP PID/);
  await assert.rejects(() => dblpAuthorPapers({author: 'Alice', yearFrom: 2026, yearTo: 2025}), /Invalid year range/);
});
