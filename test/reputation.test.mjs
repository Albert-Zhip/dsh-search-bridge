import test from 'node:test';
import assert from 'node:assert/strict';
import {advisorReputationProbe} from '../lib/reputation.js';

function htmlResponse(html, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({'content-type': 'text/html; charset=utf-8'}),
    arrayBuffer: async () => Buffer.from(html, 'utf8')
  };
}

test('advisorReputationProbe buckets results, filters off-topic noise, deduplicates URLs, and triggers CAS thesis check', async () => {
  const seenQueries = [];
  const fetchImpl = async url => {
    const parsed = new URL(url);
    const q = parsed.searchParams.get('q') ?? '';
    seenQueries.push({host: parsed.hostname, q});

    if (q.includes('site:zhihu.com')) {
      return htmlResponse(`<html><body><ol id="b_results">
        <li class="b_algo">
          <h2><a href="https://www.zhihu.com/question/123#ans1">如何评价中科院自动化所周小虎老师？</a></h2>
          <p>同学分享：去向很透明，科研氛围好。</p>
        </li>
        <li class="b_algo">
          <h2><a href="https://www.zhihu.com/question/999">完全无关广告问题</a></h2>
          <p>没有任何目标人物信息。</p>
        </li>
      </ol></body></html>`);
    }
    if (q.includes('site:cas.cn')) {
      return htmlResponse(`<html><body><ol id="b_results">
        <li class="b_algo">
          <h2><a href="https://ia.cas.cn/yjsjy/thesis_demo.html">博士论文答辩公告 - 导师：周小虎</a></h2>
          <p>自动化所 2025 届博士毕业答辩</p>
        </li>
      </ol></body></html>`);
    }
    if (q.includes('alumni OR')) {
      return htmlResponse(`<html><body><ol id="b_results">
        <li class="b_algo">
          <h2><a href="https://people.ucas.edu.cn/~xhz">Xiaohu Zhou Lab Alumni</a></h2>
          <p>Graduated PhD students joined Tencent and PSU.</p>
        </li>
      </ol></body></html>`);
    }
    if (q.includes('评价 OR 口碑')) {
      return htmlResponse(`<html><body><ol id="b_results">
        <li class="b_algo">
          <h2><a href="https://www.zhihu.com/question/123">重复URL测试：周小虎评价</a></h2>
          <p>去重应当保留一条</p>
        </li>
        <li class="b_algo">
          <h2><a href="https://www.bilibili.com/video/BV_NOISE">周小虎电影搞笑剪辑</a></h2>
          <p>纯娱乐同名视频，迪士尼动画片合集</p>
        </li>
      </ol></body></html>`);
    }
    return htmlResponse('<html><body><ol id="b_results"></ol></body></html>');
  };

  const res = await advisorReputationProbe(
    {advisorName: '周小虎', institution: '中科院自动化所', englishName: 'Xiaohu Zhou', focus: 'all'},
    {fetchImpl}
  );

  assert.ok(seenQueries.some(item => item.q.includes('site:cas.cn')));
  assert.equal(res.reputationHits.length, 1);
  assert.equal(res.reputationHits[0].sourceHost, 'zhihu.com');
  assert.equal(res.alumniHits.length, 1);
  assert.equal(res.alumniHits[0].sourceHost, 'people.ucas.edu.cn');
  assert.equal(res.thesisHits.length, 1);
  assert.equal(res.thesisHits[0].sourceHost, 'ia.cas.cn');

  await assert.rejects(() => advisorReputationProbe({advisorName: '   ', institution: 'ZJU'}), /advisorName is required/);
  await assert.rejects(() => advisorReputationProbe({advisorName: '高飞', institution: 'ZJU', focus: 'invalid'}), /Invalid focus/);
});
