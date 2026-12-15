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
  await assert.rejects(() => dblpAuthorPapers({author: 'Alice', limit: 101}), /limit/);
  await assert.rejects(() => dblpAuthorPapers({author: 'Alice', pid: '../bad'}), /Invalid DBLP PID/);
  await assert.rejects(() => dblpAuthorPapers({openAlexId: 'bad-id'}), /Invalid OpenAlex ID/);
  await assert.rejects(() => dblpAuthorPapers({orcid: '1234-bad'}), /Invalid ORCID/);
  await assert.rejects(() => dblpAuthorPapers({author: 'Alice', roleFilter: 'BOGUS'}), /Invalid roleFilter/);
  await assert.rejects(() => dblpAuthorPapers({author: 'Alice', yearFrom: 2026, yearTo: 2025}), /Invalid year range/);
});

test('dblpAuthorPapers supports direct openAlexId & orcid bypass plus roleFilter', async () => {
  const seenUrls = [];
  const fetchImpl = async url => {
    seenUrls.push(url);
    if (url.startsWith('https://api.openalex.org/authors/A5018768566')) {
      return jsonResponse({
        id: 'https://openalex.org/A5018768566',
        display_name: 'Zhengkun Yi',
        orcid: 'https://orcid.org/0000-0001-0000-0001',
        works_count: 30,
        last_known_institutions: [{display_name: 'SIAT, CAS'}]
      });
    }
    if (url.startsWith('https://api.openalex.org/authors/https://orcid.org/0000-0002-1390-9219')) {
      return jsonResponse({
        id: 'https://openalex.org/A5100639215',
        display_name: 'Shuo Wang',
        orcid: 'https://orcid.org/0000-0002-1390-9219',
        works_count: 80,
        affiliations: [{institution: {display_name: 'Institute of Automation, CAS'}, years: [2025, 2024]}]
      });
    }
    if (url.startsWith('https://api.openalex.org/works')) {
      return jsonResponse({
        meta: {count: 3},
        results: [
          {
            id: 'https://openalex.org/W1',
            title: 'Middle Author Work',
            publication_year: 2026,
            primary_location: {source: {display_name: 'ICRA'}},
            authorships: [
              {author: {id: 'https://openalex.org/A1', display_name: 'Student A'}, is_corresponding: false},
              {author: {id: 'https://openalex.org/A5018768566', display_name: 'Zhengkun Yi'}, is_corresponding: false},
              {author: {id: 'https://openalex.org/A2', display_name: 'Senior B'}, is_corresponding: false}
            ]
          },
          {
            id: 'https://openalex.org/W2',
            title: 'Corresponding Middle Work',
            publication_year: 2025,
            primary_location: {source: {display_name: 'T-RO'}},
            authorships: [
              {author: {id: 'https://openalex.org/A1', display_name: 'Student A'}, is_corresponding: false},
              {author: {id: 'https://openalex.org/A5018768566', display_name: 'Zhengkun Yi'}, is_corresponding: true},
              {author: {id: 'https://openalex.org/A2', display_name: 'Senior B'}, is_corresponding: false}
            ]
          },
          {
            id: 'https://openalex.org/W3',
            title: 'Last Author Work',
            publication_year: 2025,
            primary_location: {source: {display_name: 'RA-L'}},
            authorships: [
              {author: {id: 'https://openalex.org/A1', display_name: 'Student A'}, is_corresponding: false},
              {author: {id: 'https://openalex.org/A5018768566', display_name: 'Zhengkun Yi'}, is_corresponding: false}
            ]
          }
        ]
      });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const byId = await dblpAuthorPapers(
    {openAlexId: 'https://openalex.org/a5018768566', roleFilter: 'LAST_OR_CORRESPONDING', limit: 10},
    {fetchImpl}
  );
  assert.ok(!seenUrls.some(u => u.startsWith('https://dblp.org/')));
  assert.equal(byId.openAlexId, 'A5018768566');
  assert.equal(byId.orcid, '0000-0001-0000-0001');
  assert.deepEqual(byId.papers.map(p => p.title), ['Corresponding Middle Work', 'Last Author Work']);

  const byOrcid = await dblpAuthorPapers(
    {orcid: '0000-0002-1390-9219', limit: 1},
    {fetchImpl}
  );
  assert.equal(byOrcid.openAlexId, 'A5100639215');
  assert.equal(byOrcid.candidates[0].affiliations[0], 'Institute of Automation, CAS');
});

test('dblpAuthorPapers OpenAlex fallback checks historical affiliations and flags unresolved homonyms', async () => {
  const fetchImpl = async url => {
    if (url.startsWith('https://dblp.org/')) {
      return {ok: true, status: 202, headers: new Headers({'content-type': 'text/html'}), text: async () => '<html>bot</html>'};
    }
    if (url.startsWith('https://api.openalex.org/authors')) {
      return jsonResponse({
        results: [
          {
            id: 'https://openalex.org/A111',
            display_name: 'Bohan Zhuang',
            works_count: 135,
            last_known_institutions: [{display_name: 'ETH Zurich'}],
            affiliations: [{institution: {display_name: 'Monash University'}, years: [2024, 2023]}]
          },
          {
            id: 'https://openalex.org/A222',
            display_name: 'Bohan Zhuang',
            works_count: 1,
            last_known_institutions: [{display_name: 'Other University'}],
            affiliations: []
          }
        ]
      });
    }
    if (url.startsWith('https://api.openalex.org/works')) {
      return jsonResponse({
        meta: {count: 1},
        results: [{
          id: 'https://openalex.org/W10',
          title: 'Matched Historical Affiliation Paper',
          publication_year: 2025,
          primary_location: {source: {display_name: 'NeurIPS'}},
          authorships: [
            {author: {id: 'https://openalex.org/A9', display_name: 'Student X'}},
            {author: {id: 'https://openalex.org/A111', display_name: 'Bohan Zhuang'}}
          ]
        }]
      });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const unresolved = await dblpAuthorPapers({author: 'Bohan Zhuang'}, {fetchImpl});
  assert.equal(unresolved.ambiguous, true);
  assert.equal(unresolved.papers.length, 0);
  assert.equal(unresolved.candidates.length, 2);

  const matchedHistory = await dblpAuthorPapers(
    {author: 'Bohan Zhuang', affiliationHint: 'Monash'},
    {fetchImpl}
  );
  assert.equal(matchedHistory.ambiguous, undefined);
  assert.equal(matchedHistory.openAlexId, 'A111');
  assert.equal(matchedHistory.papers.length, 1);
});

test('dblpAuthorPapers falls back from DBLP 202 and OpenAlex 429 to Semantic Scholar with seedDoi disambiguation', async () => {
  const seenUrls = [];
  const fetchImpl = async url => {
    seenUrls.push(url);
    if (url.startsWith('https://dblp.org/')) {
      return {ok: true, status: 202, headers: new Headers({'content-type': 'text/html'}), text: async () => '<html>challenge</html>'};
    }
    if (url.startsWith('https://api.openalex.org/')) {
      return jsonResponse({error: 'Insufficient budget'}, 429);
    }
    if (url.startsWith('https://api.semanticscholar.org/graph/v1/paper/DOI:10.1109%2FTRO.2024.3508194')) {
      return jsonResponse({
        title: 'Reactive Human-to-Robot Dexterous Handovers',
        year: 2025,
        authors: [
          {authorId: '1001', name: 'Haonan Duan'},
          {authorId: '2155304170', name: 'Peng-Wang'}
        ]
      });
    }
    if (url.startsWith('https://api.semanticscholar.org/graph/v1/author/2155304170?')) {
      return jsonResponse({
        authorId: '2155304170',
        name: 'Peng Wang',
        affiliations: ['CASIA'],
        paperCount: 45,
        hIndex: 19,
        url: 'https://www.semanticscholar.org/author/2155304170'
      });
    }
    if (url.startsWith('https://api.semanticscholar.org/graph/v1/author/2155304170/papers')) {
      return jsonResponse({
        offset: 0,
        data: [
          {
            paperId: 'p1',
            title: 'Dexterous Handover',
            year: 2025,
            venue: 'IEEE T-RO',
            publicationTypes: ['JournalArticle'],
            externalIds: {DOI: '10.1109/TRO.2024.3508194', DBLP: 'journals/trob/DuanW25'},
            authors: [{authorId: '1001', name: 'Haonan Duan'}, {authorId: '2155304170', name: 'Peng Wang'}]
          },
          {
            paperId: 'p2',
            title: 'First Author Paper',
            year: 2026,
            venue: 'RA-L',
            externalIds: {DOI: '10.1109/LRA.2026.1'},
            authors: [{authorId: '2155304170', name: 'Peng Wang'}, {authorId: '1002', name: 'Co Author'}]
          }
        ]
      });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const res = await dblpAuthorPapers(
    {author: 'Peng Wang', seedDoi: 'https://doi.org/10.1109/TRO.2024.3508194', roleFilter: 'LAST', yearFrom: 2024, yearTo: 2026},
    {fetchImpl}
  );
  assert.equal(res.source, 'semanticscholar');
  assert.equal(res.semanticScholarId, '2155304170');
  assert.match(res.fallbackReason, /OpenAlex .* 429/);
  assert.equal(res.papers.length, 1);
  assert.equal(res.papers[0].title, 'Dexterous Handover');
  assert.equal(res.papers[0].roleTag, 'LAST');
  assert.equal(res.papers[0].ee[0], 'https://doi.org/10.1109/TRO.2024.3508194');
  assert.equal(res.papers[0].dblpUrl, 'https://dblp.org/rec/journals/trob/DuanW25');

  const corr = await dblpAuthorPapers(
    {author: 'Peng Wang', semanticScholarId: '2155304170', roleFilter: 'CORRESPONDING'},
    {fetchImpl}
  );
  assert.equal(corr.papers.length, 0);
  assert.match(corr.warnings[0], /isCorresponding/);

  await assert.rejects(() => dblpAuthorPapers({semanticScholarId: 'not-numeric'}), /Invalid Semantic Scholar/);
  await assert.rejects(() => dblpAuthorPapers({author: 'Test', seedDoi: 'not-a-doi'}), /Invalid DOI/);
});
