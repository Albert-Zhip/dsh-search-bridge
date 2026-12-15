import test from 'node:test';
import assert from 'node:assert/strict';
import {advisorStudentAudit} from '../lib/audit.js';

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data
  };
}

test('advisorStudentAudit aggregates 5-year student trajectories, co-advisors, topic evolution, and alumni lookup', async () => {
  const worksPage1 = Array.from({length: 100}, (_, index) => ({
    id: `https://openalex.org/W${index + 1}`,
    title: index < 2
      ? `LLM Acceleration Work ${index + 1}`
      : `Filler Paper ${index + 1}`,
    publication_year: index === 0 ? 2026 : index === 1 ? 2024 : 2022,
    type: 'article',
    primary_location: {source: {display_name: index < 2 ? 'NeurIPS' : 'ICML'}},
    primary_topic: {display_name: index < 2 ? 'Large Language Model Efficiency' : 'Neural Architecture Search'},
    authorships: index === 0
      ? [
          {
            author: {id: 'https://openalex.org/A_STU1', display_name: 'Alice Student'},
            is_corresponding: false,
            institutions: [{display_name: 'Zhejiang University'}]
          },
          {author: {id: 'https://openalex.org/A_ADV', display_name: 'Bohan Zhuang'}, is_corresponding: false}
        ]
      : index === 1
        ? [
            {
              author: {id: 'https://openalex.org/A_STU1', display_name: 'Alice Student'},
              is_corresponding: false,
              institutions: [{display_name: 'Zhejiang University'}]
            },
            {author: {id: 'https://openalex.org/A_BOSS', display_name: 'Senior CoAuthor'}, is_corresponding: false},
            {author: {id: 'https://openalex.org/A_ADV', display_name: 'Bohan Zhuang'}, is_corresponding: false}
          ]
        : [
            {
              author: {id: 'https://openalex.org/A_STU2', display_name: 'Bob Graduate'},
              is_corresponding: false,
              raw_affiliation_strings: ['Monash University']
            },
            {author: {id: 'https://openalex.org/A_ADV', display_name: 'Bohan Zhuang'}, is_corresponding: true},
            {author: {id: 'https://openalex.org/A_BOSS', display_name: 'Senior CoAuthor'}, is_corresponding: false}
          ]
  }));

  const worksPage2 = [{
    id: 'https://openalex.org/W101',
    title: 'Solo Review',
    publication_year: 2025,
    type: 'article',
    primary_location: {source: {display_name: 'TPAMI'}},
    primary_topic: {display_name: 'Large Language Model Efficiency'},
    authorships: [{author: {id: 'https://openalex.org/A_ADV', display_name: 'Bohan Zhuang'}, is_corresponding: true}]
  }];

  const fetchImpl = async url => {
    if (url.startsWith('https://api.openalex.org/authors?search=')) {
      return jsonResponse({
        results: [{
          id: 'https://openalex.org/A_ADV',
          display_name: 'Bohan Zhuang',
          orcid: 'https://orcid.org/0000-0001-1111-2222',
          works_count: 135,
          last_known_institutions: [{display_name: 'Zhejiang University'}],
          affiliations: [
            {institution: {display_name: 'Zhejiang University'}, years: [2026, 2025, 2024]},
            {institution: {display_name: 'Monash University'}, years: [2023, 2022, 2021]}
          ]
        }]
      });
    }
    if (url.startsWith('https://api.openalex.org/works') && !url.includes('page=2')) {
      assert.match(url, /per-page=100/);
      return jsonResponse({meta: {count: 101}, results: worksPage1});
    }
    if (url.startsWith('https://api.openalex.org/works') && url.includes('page=2')) {
      assert.match(url, /per-page=100/);
      return jsonResponse({meta: {count: 101}, results: worksPage2});
    }
    if (url.startsWith('https://api.openalex.org/authors?filter=')) {
      assert.match(url, /openalex_id%3AA_STU/);
      return jsonResponse({
        results: [
          {id: 'https://openalex.org/A_STU1', last_known_institutions: [{display_name: 'DeepSeek'}]},
          {id: 'https://openalex.org/A_STU2', affiliations: [{institution: {display_name: 'ByteDance Seed'}, years: [2026]}]}
        ]
      });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const res = await advisorStudentAudit(
    {author: 'Bohan Zhuang', affiliationHint: 'Monash', yearFrom: 2021, yearTo: 2026, maxWorks: 120},
    {fetchImpl}
  );

  assert.equal(res.advisor.openAlexId, 'A_ADV');
  assert.equal(res.window.fetchedWorks, 101);
  assert.equal(res.window.totalMatchingWorks, 101);
  assert.equal(res.roleBreakdown.last, 3); // W1, W2, W101
  assert.equal(res.roleBreakdown.solo, 1);
  assert.equal(res.roleBreakdown.lastOrCorresponding, 101);

  assert.equal(res.recurringFirstAuthors.length, 2);
  const bob = res.recurringFirstAuthors.find(s => s.openAlexId === 'A_STU2');
  const alice = res.recurringFirstAuthors.find(s => s.openAlexId === 'A_STU1');
  assert.equal(bob.firstAuthorPapers, 98);
  assert.deepEqual(bob.latestKnownInstitutions, ['ByteDance Seed']);
  assert.equal(alice.firstAuthorPapers, 2);
  assert.equal(alice.firstYear, 2024);
  assert.equal(alice.lastYear, 2026);
  assert.equal(alice.spanYears, 3);
  assert.deepEqual(alice.latestKnownInstitutions, ['DeepSeek']);

  assert.equal(res.frequentSeniorCoauthors[0].name, 'Senior CoAuthor');
  assert.equal(res.frequentSeniorCoauthors[0].timesAsLast, 98);
  assert.equal(res.topicEvolution.earlyPeriod.range, '2021-2023');
  assert.equal(res.topicEvolution.earlyPeriod.topics[0].topic, 'Neural Architecture Search');
  assert.equal(res.topicEvolution.recentPeriod.range, '2024-2026');
  assert.equal(res.topicEvolution.recentPeriod.topics[0].topic, 'Large Language Model Efficiency');
});

test('advisorStudentAudit degrades gracefully when batched alumni lookup fails and handles ambiguous homonyms', async () => {
  let mode = 'batch_fail';
  const fetchImpl = async url => {
    if (mode === 'ambiguous' && url.includes('/authors?search=')) {
      return jsonResponse({
        results: [
          {id: 'https://openalex.org/A1', display_name: 'Lei Zhang', last_known_institutions: [{display_name: 'PolyU'}]},
          {id: 'https://openalex.org/A2', display_name: 'Lei Zhang', last_known_institutions: [{display_name: 'ICT'}]}
        ]
      });
    }
    if (url.startsWith('https://api.openalex.org/authors/A500')) {
      return jsonResponse({id: 'https://openalex.org/A500', display_name: 'Advisor X', works_count: 5});
    }
    if (url.startsWith('https://api.openalex.org/works')) {
      return jsonResponse({
        meta: {count: 1},
        results: [{
          id: 'https://openalex.org/W1',
          title: 'Guided Paper',
          publication_year: 2026,
          primary_location: {source: {display_name: 'SOSP'}},
          authorships: [
            {author: {id: 'https://openalex.org/A_S1', display_name: 'Student One'}},
            {author: {id: 'https://openalex.org/A500', display_name: 'Advisor X'}}
          ]
        }]
      });
    }
    if (url.startsWith('https://api.openalex.org/authors?filter=')) {
      return jsonResponse({}, 503);
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const degraded = await advisorStudentAudit({openAlexId: 'A500'}, {fetchImpl});
  assert.equal(degraded.recurringFirstAuthors.length, 1);
  assert.match(degraded.warnings[0], /503/);

  mode = 'ambiguous';
  const amb = await advisorStudentAudit({author: 'Lei Zhang'}, {fetchImpl});
  assert.equal(amb.ambiguous, true);
  assert.equal(amb.advisor, null);
  assert.equal(amb.candidates.length, 2);
});

test('advisorStudentAudit falls back to Semantic Scholar on OpenAlex 429 and flags ambiguous S2 candidates', async () => {
  const s2Calls = [];
  let searchCount = 0;
  const fetchImpl = async url => {
    if (url.startsWith('https://api.openalex.org/')) {
      return jsonResponse({error: 'Budget used up'}, 429);
    }
    s2Calls.push(url);
    if (url.startsWith('https://api.semanticscholar.org/graph/v1/author/search?')) {
      searchCount++;
      if (searchCount === 1) {
        return jsonResponse({
          data: [
            {authorId: '111', name: 'Qian-Qian Xu', paperCount: 120, hIndex: 35, affiliations: [], papers: [{title: 'AUC Optimization for Long-Tail Learning', year: 2025}]},
            {authorId: '222', name: 'Qian-Qian Xu', paperCount: 12, hIndex: 4, affiliations: [], papers: [{title: 'Tofu Enzymatic Digestibility', year: 2020}]}
          ]
        });
      }
      return jsonResponse({
        data: [
          {authorId: '111', name: 'Qian-Qian Xu', paperCount: 120, hIndex: 35, affiliations: [], papers: [{title: 'Unrelated Title', year: 2025}]},
          {authorId: '222', name: 'Qianqian Xu', paperCount: 12, hIndex: 4, affiliations: [], papers: [{title: 'Other Title', year: 2020}]}
        ]
      });
    }
    if (url.startsWith('https://api.semanticscholar.org/graph/v1/author/111/papers?')) {
      return jsonResponse({
        offset: 0,
        data: [
          {
            paperId: 'sp1',
            title: 'Long-Tail Paper One',
            year: 2026,
            venue: 'TPAMI',
            authors: [
              {authorId: '9001', name: 'Student A'},
              {authorId: '111', name: 'Qian-Qian Xu'}
            ]
          },
          {
            paperId: 'sp2',
            title: 'Long-Tail Paper Two',
            year: 2024,
            venue: 'ICML',
            authors: [
              {authorId: '9001', name: 'Student A'},
              {authorId: '9999', name: 'Qingming Huang'},
              {authorId: '111', name: 'Qianqian Xu'}
            ]
          },
          {
            paperId: 'sp3',
            title: 'Co-Last Paper',
            year: 2025,
            venue: 'CVPR',
            authors: [
              {authorId: '9002', name: 'Student B'},
              {authorId: '111', name: 'Qian-Qian Xu'},
              {authorId: '9999', name: 'Qingming Huang'}
            ]
          }
        ]
      });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const res = await advisorStudentAudit(
    {author: 'Qianqian Xu', affiliationHint: 'Long-Tail', yearFrom: 2021, yearTo: 2026},
    {fetchImpl}
  );
  assert.equal(res.source, 'semanticscholar');
  assert.equal(res.ambiguous, false);
  assert.equal(res.advisor.semanticScholarId, '111');
  assert.equal(res.advisor.openAlexId, null);
  assert.equal(res.window.fetchedWorks, 3);
  assert.equal(res.roleBreakdown.last, 2);
  assert.equal(res.roleBreakdown.middle, 1);
  assert.equal(res.yearlyTrend.length, 3);
  assert.equal(res.recurringFirstAuthors.length, 1);
  assert.equal(res.recurringFirstAuthors[0].name, 'Student A');
  assert.equal(res.recurringFirstAuthors[0].openAlexId, null);
  assert.equal(res.recurringFirstAuthors[0].semanticScholarId, '9001');
  assert.equal(res.recurringFirstAuthors[0].spanYears, 3);
  assert.deepEqual(res.recurringFirstAuthors[0].latestKnownInstitutions, []);
  assert.equal(res.frequentSeniorCoauthors[0].name, 'Qingming Huang');
  assert.equal(res.frequentSeniorCoauthors[0].semanticScholarId, '9999');
  assert.deepEqual(res.topicEvolution.earlyPeriod.topics, []);
  assert.deepEqual(res.topicEvolution.recentPeriod.topics, []);
  assert.match(res.warnings[0], /OpenAlex unavailable .*429.*Semantic Scholar/);
  assert.equal(s2Calls.length, 2);

  const amb = await advisorStudentAudit({author: 'Qianqian Xu'}, {fetchImpl});
  assert.equal(amb.source, 'semanticscholar');
  assert.equal(amb.ambiguous, true);
  assert.equal(amb.advisor, null);
  assert.equal(amb.candidates.length, 2);
});
