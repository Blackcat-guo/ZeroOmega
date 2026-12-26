'use strict';
// P2-GEO-04 / P2-GEO-05 测试：Nominatim 城市搜索（正向 / 反向 + UI）与外链 / 外发声明。
const fs = require('fs');
const path = require('path');
const { expect } = require('chai');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const readFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const Search = require('../ui/geospoof-search.js');
const C = Search.constants;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const flushMany = async (n = 8) => {
  for (let i = 0; i < n; i++) await flush();
};

function ok(json) {
  return { ok: true, status: 200, json: async () => json };
}

// 假时钟 + 记录 sleep 延迟；sleep 推进时钟，模拟真实等待。
function makeClock() {
  const state = { now: 0, delays: [] };
  state.sleep = (ms) => {
    state.delays.push(ms);
    state.now += ms;
    return Promise.resolve();
  };
  state.nowFn = () => state.now;
  return state;
}

function makeSession(seed) {
  const store = new Map(Object.entries(seed || {}));
  const calls = { get: [], set: [] };
  return {
    store,
    calls,
    get: async (key) => {
      calls.get.push(key);
      return store.get(key);
    },
    set: async (key, value) => {
      calls.set.push(key);
      store.set(key, value);
    }
  };
}

const sampleResults = () => [
  // 高分：city + address.city + place + importance
  { display_name: 'Tokyo, Japan', name: 'Tokyo', lat: '35.6762', lon: '139.6503', type: 'city', class: 'place', importance: 0.9, address: { city: 'Tokyo' } },
  { display_name: 'Yokohama, Japan', name: 'Yokohama', lat: '35.4437', lon: '139.6380', type: 'city', class: 'place', importance: 0.7, address: { city: 'Yokohama' } },
  { display_name: 'Osaka, Japan', name: 'Osaka', lat: '34.6937', lon: '135.5023', type: 'city', class: 'place', importance: 0.8, address: { city: 'Osaka' } },
  { display_name: 'Kyoto, Japan', name: 'Kyoto', lat: '35.0116', lon: '135.7681', type: 'city', class: 'place', importance: 0.75, address: { city: 'Kyoto' } },
  { display_name: 'Nagoya, Japan', name: 'Nagoya', lat: '35.1815', lon: '136.9066', type: 'city', class: 'place', importance: 0.65, address: { city: 'Nagoya' } },
  { display_name: 'Sapporo, Japan', name: 'Sapporo', lat: '43.0618', lon: '141.3545', type: 'city', class: 'place', importance: 0.6, address: { city: 'Sapporo' } },
  { display_name: 'Tokyo Station', name: 'Tokyo Station', lat: '35.6812', lon: '139.7671', type: 'station', class: 'railway', importance: 0.4, address: {} }
];

describe('P2-GEO-04 Nominatim 城市搜索', function () {
  describe('常量与纯函数', () => {
    it('规范常量：端点、UA、超时 5000、重试 2、最小长度 3、最多 5 条', () => {
      expect(C.NOMINATIM_SEARCH_URL).to.equal('https://nominatim.openstreetmap.org/search');
      expect(C.NOMINATIM_REVERSE_URL).to.equal('https://nominatim.openstreetmap.org/reverse');
      expect(C.USER_AGENT).to.equal('GeoSpoof-Extension/1.0');
      expect(C.GEOCODING_TIMEOUT).to.equal(5000);
      expect(C.MAX_RETRIES).to.equal(2);
      expect(C.BACKOFF_BASE_MS).to.equal(1000);
      expect(C.MIN_QUERY_LENGTH).to.equal(3);
      expect(C.MAX_RESULTS).to.equal(5);
      expect(C.REVERSE_CACHE_PREFIX).to.equal('reverseGeo:');
      expect(C.REVERSE_CACHE_PRECISION).to.equal(4);
    });

    it('normalizeQuery 去首尾空白并折叠内部空白', () => {
      expect(Search.normalizeQuery('  New   York \n ')).to.equal('New York');
      expect(Search.normalizeQuery(null)).to.equal('');
      expect(Search.normalizeQuery(undefined)).to.equal('');
    });

    it('buildSearchUrl：q / format=json / limit=10 / addressdetails=1，中文正确编码', () => {
      const url = Search.buildSearchUrl('  上海  ');
      expect(url.indexOf('https://nominatim.openstreetmap.org/search?')).to.equal(0);
      expect(url).to.contain('?q=' + encodeURIComponent('上海'));
      expect(url).to.contain('&format=json');
      expect(url).to.contain('&limit=10');
      expect(url).to.contain('&addressdetails=1');
    });

    it('buildReverseUrl：format=json / lat / lon', () => {
      const url = Search.buildReverseUrl(35.6762, 139.6503);
      expect(url.indexOf('https://nominatim.openstreetmap.org/reverse?')).to.equal(0);
      expect(url).to.contain('format=json');
      expect(url).to.contain('lat=35.6762');
      expect(url).to.contain('lon=139.6503');
      expect(url).to.contain('addressdetails=1');
    });

    it('reverseCacheKey：坐标四舍五入到 4 位小数，前缀 reverseGeo:', () => {
      expect(Search.reverseCacheKey(35.67624, 139.65031)).to.equal('reverseGeo:35.6762,139.6503');
      expect(Search.reverseCacheKey(35.67621, 139.65034)).to.equal('reverseGeo:35.6762,139.6503');
      expect(Search.reverseCacheKey(-33.86882, 151.20929)).to.equal('reverseGeo:-33.8688,151.2093');
      expect(Search.reverseCacheKey(35.67626, 139.6503)).to.equal('reverseGeo:35.6763,139.6503');
    });
  });

  describe('结果打分（表驱动）', () => {
    const cases = [
      ['address.city 存在 +10', { address: { city: 'X' } }, 10],
      ['type=city +20', { type: 'city' }, 20],
      ['type=town +15', { type: 'town' }, 15],
      ['type=administrative +10', { type: 'administrative' }, 10],
      ['class=place +5', { class: 'place' }, 5],
      ['class=boundary +5', { class: 'boundary' }, 5],
      ['class=road −20', { class: 'road' }, -20],
      ['type=street −20', { type: 'street' }, -20],
      ['class=building −20', { class: 'building' }, -20],
      ['type=house −20', { type: 'house' }, -20],
      ['class=highway −15', { class: 'highway' }, -15],
      ['class=amenity −10', { class: 'amenity' }, -10],
      ['importance 0.5 × 10 = +5', { importance: 0.5 }, 5],
      ['importance 缺失按 0', {}, 0]
    ];
    cases.forEach(([label, item, expected]) => {
      it(label, () => {
        expect(Search.scoreResult(item)).to.equal(expected);
      });
    });

    it('组合：Tokyo（city + address.city + place + importance .8）得分 43', () => {
      expect(Search.scoreResult({
        type: 'city', class: 'place', importance: 0.8, address: { city: 'Tokyo' }
      })).to.equal(43);
    });

    it('组合：道路（highway + street −20 −15）为负分', () => {
      expect(Search.scoreResult({ class: 'highway', type: 'street', importance: 0.1 })).to.equal(-34);
    });

    it('null / 非对象返回 0', () => {
      expect(Search.scoreResult(null)).to.equal(0);
      expect(Search.scoreResult('x')).to.equal(0);
    });
  });

  describe('排序与前 5 截断', () => {
    it('rankResults 取分数最高的 5 条并按分数降序', () => {
      const ranked = Search.rankResults(sampleResults());
      expect(ranked.length).to.equal(5);
      expect(ranked[0].displayName).to.equal('Tokyo, Japan');
      expect(ranked[1].displayName).to.equal('Osaka, Japan');
      expect(ranked[2].displayName).to.equal('Kyoto, Japan');
      expect(ranked[3].displayName).to.equal('Yokohama, Japan');
      expect(ranked[4].displayName).to.equal('Nagoya, Japan');
      for (let i = 1; i < ranked.length; i++) {
        expect(ranked[i - 1].score).to.be.at.least(ranked[i].score);
      }
      expect(ranked.every((r) => isFinite(r.lat) && isFinite(r.lon))).to.equal(true);
    });

    it('道路 / 建筑 / 设施类结果排在城市之后，且不会挤进前 5', () => {
      const ranked = Search.rankResults(sampleResults());
      expect(ranked.map((r) => r.displayName)).to.not.include('Tokyo Station');
    });

    it('同分时 importance 更高者在前', () => {
      const ranked = Search.rankResults([
        { display_name: 'A', lat: '1', lon: '2', type: 'town', importance: 0.2 },
        { display_name: 'B', lat: '1', lon: '2', type: 'town', importance: 0.8 }
      ]);
      expect(ranked.map((r) => r.displayName)).to.deep.equal(['B', 'A']);
    });

    it('非数组或缺失坐标的条目被安全丢弃', () => {
      expect(Search.rankResults(null)).to.deep.equal([]);
      expect(Search.rankResults([{ display_name: 'bad', lat: 'x', lon: 'y' }])).to.deep.equal([]);
    });
  });

  describe('createClient 正向搜索', () => {
    it('查询 <3 字符（含纯空白）直接返回 []，不调用 fetch', async () => {
      let calls = 0;
      const client = Search.createClient({ fetch: async () => { calls++; return ok([]); } });
      expect(await client.search('ab')).to.deep.equal([]);
      expect(await client.search('  a  ')).to.deep.equal([]);
      expect(await client.search('')).to.deep.equal([]);
      expect(await client.search(null)).to.deep.equal([]);
      expect(calls).to.equal(0);
    });

    it('请求方法 / 头 / 凭据 / 缓存策略符合规范，返回前 5 条', async () => {
      const calls = [];
      const clock = makeClock();
      const client = Search.createClient({
        now: clock.nowFn,
        sleep: clock.sleep,
        fetch: async (url, init) => { calls.push({ url, init }); return ok(sampleResults()); }
      });
      const results = await client.search('Tokyo');
      expect(calls.length).to.equal(1);
      expect(calls[0].url).to.equal(Search.buildSearchUrl('Tokyo'));
      expect(calls[0].init.method).to.equal('GET');
      expect(calls[0].init.headers['User-Agent']).to.equal('GeoSpoof-Extension/1.0');
      expect(calls[0].init.headers['Accept']).to.equal('application/json');
      expect(calls[0].init.credentials).to.equal('omit');
      expect(calls[0].init.cache).to.equal('no-store');
      expect(calls[0].init.signal).to.be.ok;
      expect(results.length).to.equal(5);
      expect(results[0].displayName).to.equal('Tokyo, Japan');
      expect(results[0].lat).to.equal(35.6762);
      expect(results[0].lon).to.equal(139.6503);
      expect(results[0].name).to.equal('Tokyo');
    });

    it('网络失败重试 2 次（共 3 次），退避 1s / 2s，最终映射 NETWORK', async () => {
      const clock = makeClock();
      let calls = 0;
      const client = Search.createClient({
        now: clock.nowFn,
        sleep: clock.sleep,
        fetch: async () => { calls++; throw new TypeError('Failed to fetch'); }
      });
      let error;
      try { await client.search('Tokyo'); } catch (e) { error = e; }
      expect(error).to.be.ok;
      expect(error.code).to.equal('NETWORK');
      expect(calls).to.equal(3);
      expect(clock.delays).to.deep.equal([1000, 2000]);
    });

    it('前两次失败、第三次成功：返回结果且总耗时含 1s / 2s 退避', async () => {
      const clock = makeClock();
      let calls = 0;
      const times = [];
      const client = Search.createClient({
        now: clock.nowFn,
        sleep: clock.sleep,
        fetch: async () => {
          calls++;
          times.push(clock.now);
          if (calls < 3) throw new TypeError('offline');
          return ok(sampleResults().slice(0, 2));
        }
      });
      const results = await client.search('Tokyo');
      expect(calls).to.equal(3);
      expect(times).to.deep.equal([0, 1000, 3000]);
      expect(clock.delays).to.deep.equal([1000, 2000]);
      expect(results.length).to.equal(2);
    });

    it('HTTP 非 2xx 与非法 JSON 都映射 NETWORK 并重试', async () => {
      const clock = makeClock();
      let calls = 0;
      const client = Search.createClient({
        now: clock.nowFn,
        sleep: clock.sleep,
        fetch: async () => {
          calls++;
          if (calls === 1) return { ok: false, status: 503, json: async () => ({}) };
          return { ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } };
        }
      });
      let error;
      try { await client.search('Tokyo'); } catch (e) { error = e; }
      expect(error.code).to.equal('NETWORK');
      expect(calls).to.equal(3);
    });

    it('限速 ≤1 请求/秒：两次连续搜索的第二次在 1000ms 后才发出', async () => {
      const clock = makeClock();
      const times = [];
      const client = Search.createClient({
        now: clock.nowFn,
        sleep: clock.sleep,
        fetch: async () => { times.push(clock.now); return ok(sampleResults().slice(0, 1)); }
      });
      await client.search('Tokyo');
      await client.search('Osaka');
      expect(times).to.deep.equal([0, 1000]);
      expect(clock.delays).to.deep.equal([1000]);
      // 第三次需等第二次之后 1s
      await client.search('Kyoto');
      expect(times).to.deep.equal([0, 1000, 2000]);
    });

    it('超时：每次 5s（此处注入 15ms）后 abort 并映射 TIMEOUT，共尝试 3 次', async () => {
      let calls = 0;
      const client = Search.createClient({
        timeoutMs: 15,
        backoffBaseMs: 1,
        rateLimitMs: 0,
        fetch: (url, init) => new Promise((resolve, reject) => {
          calls++;
          init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        })
      });
      let error;
      try { await client.search('Tokyo'); } catch (e) { error = e; }
      expect(error).to.be.ok;
      expect(error.code).to.equal('TIMEOUT');
      expect(calls).to.equal(3);
    });

    it('errorText 明确包含 TIMEOUT / NETWORK 代号', () => {
      expect(Search.errorText({ code: 'TIMEOUT' })).to.contain('TIMEOUT');
      expect(Search.errorText({ code: 'NETWORK' })).to.contain('NETWORK');
      expect(Search.errorText(new Error('boom'))).to.contain('boom');
    });
  });

  describe('createClient 反向地理编码与 session 缓存', () => {
    const reversePayload = {
      display_name: 'Tokyo, Japan', name: 'Tokyo', lat: '35.6762', lon: '139.6503',
      type: 'city', class: 'place', importance: 0.9, address: { city: 'Tokyo' }
    };

    it('首次调用请求 /reverse 并以 4 位小数键缓存；同格坐标命中缓存不再请求', async () => {
      const clock = makeClock();
      const session = makeSession();
      const calls = [];
      const client = Search.createClient({
        now: clock.nowFn,
        sleep: clock.sleep,
        session,
        fetch: async (url) => { calls.push(url); return ok(reversePayload); }
      });
      const first = await client.reverse(35.67624, 139.65031);
      expect(calls.length).to.equal(1);
      expect(calls[0]).to.contain('nominatim.openstreetmap.org/reverse?');
      expect(calls[0]).to.contain('lat=35.67624');
      expect(calls[0]).to.contain('lon=139.65031');
      expect(first.displayName).to.equal('Tokyo, Japan');
      expect(first.lat).to.equal(35.6762);
      expect(first.lon).to.equal(139.6503);
      expect(session.calls.set).to.deep.equal(['reverseGeo:35.6762,139.6503']);
      expect(session.store.has('reverseGeo:35.6762,139.6503')).to.equal(true);

      // 相差 <0.0001 度（约 11m 内）的同格坐标直接命中缓存
      const second = await client.reverse(35.67621, 139.65034);
      expect(calls.length).to.equal(1);
      expect(second.displayName).to.equal('Tokyo, Japan');
      expect(session.calls.get).to.deep.equal(['reverseGeo:35.6762,139.6503', 'reverseGeo:35.6762,139.6503']);
    });

    it('跨过 4 位小数格边界则重新请求并写入新键', async () => {
      const clock = makeClock();
      const session = makeSession();
      let calls = 0;
      const client = Search.createClient({
        now: clock.nowFn,
        sleep: clock.sleep,
        session,
        fetch: async () => { calls++; return ok(reversePayload); }
      });
      await client.reverse(35.67624, 139.65031);
      await client.reverse(35.67626, 139.65031);
      expect(calls).to.equal(2);
      expect(session.store.has('reverseGeo:35.6763,139.6503')).to.equal(true);
    });

    it('已有会话缓存（如上次页面会话）直接命中', async () => {
      const clock = makeClock();
      const session = makeSession({
        'reverseGeo:35.6762,139.6503': { displayName: 'Cached Tokyo', lat: 35.6762, lon: 139.6503, name: 'Tokyo' }
      });
      let calls = 0;
      const client = Search.createClient({
        now: clock.nowFn, sleep: clock.sleep, session,
        fetch: async () => { calls++; return ok(reversePayload); }
      });
      const result = await client.reverse(35.6762, 139.6503);
      expect(calls).to.equal(0);
      expect(result.displayName).to.equal('Cached Tokyo');
    });

    it('反向失败映射 NETWORK、不写缓存；不缓存错误结果', async () => {
      const clock = makeClock();
      const session = makeSession();
      const client = Search.createClient({
        now: clock.nowFn, sleep: clock.sleep, session,
        fetch: async () => { throw new TypeError('offline'); }
      });
      let error;
      try { await client.reverse(35.6762, 139.6503); } catch (e) { error = e; }
      expect(error.code).to.equal('NETWORK');
      expect(session.calls.set).to.deep.equal([]);
      expect(session.store.size).to.equal(0);
    });

    it('reverse 返回 {error:...}（无结果）映射 NETWORK 且不写缓存', async () => {
      const clock = makeClock();
      const session = makeSession();
      const client = Search.createClient({
        now: clock.nowFn, sleep: clock.sleep, session,
        fetch: async () => ok({ error: 'Unable to geocode' })
      });
      let error;
      try { await client.reverse(0, 0); } catch (e) { error = e; }
      expect(error.code).to.equal('NETWORK');
      expect(session.store.size).to.equal(0);
    });

    it('非法坐标直接拒绝 INVALID_COORDINATES，不发请求也不写缓存', async () => {
      const session = makeSession();
      let calls = 0;
      const client = Search.createClient({
        session, fetch: async () => { calls++; return ok(reversePayload); }
      });
      for (const [lat, lon] of [[91, 0], [0, 181], [NaN, 0], ['x', 1]]) {
        let error;
        try { await client.reverse(lat, lon); } catch (e) { error = e; }
        expect(error.code).to.equal('INVALID_COORDINATES');
      }
      expect(calls).to.equal(0);
      expect(session.store.size).to.equal(0);
    });
  });

  describe('mount：搜索 UI（真 button、键盘可达、aria-live、降级）', function () {
    const FIXTURE = [
      '<!doctype html><html><body>',
      '<form id="geo-search-form" role="search">',
      '<input id="geo-search" type="search">',
      '<button id="geo-search-submit" type="submit">搜索</button>',
      '<button id="geo-search-clear" type="button">清空结果</button>',
      '</form>',
      '<p id="geo-search-status" role="status" aria-live="polite"></p>',
      '<ul id="geo-search-results" role="list"></ul>',
      '</body></html>'
    ].join('');

    function makeUi(fetchImpl) {
      const dom = new JSDOM(FIXTURE, { url: 'https://extension.example/options.html', runScripts: 'outside-only', pretendToBeVisual: true });
      const doc = dom.window.document;
      const clock = makeClock();
      const session = makeSession();
      const picked = [];
      const client = Search.createClient({
        now: clock.nowFn, sleep: clock.sleep, session, fetch: fetchImpl, backoffBaseMs: 0
      });
      const mounted = Search.mount({
        document: doc, client,
        onPick: (lat, lon, displayName) => picked.push({ lat, lon, displayName })
      });
      return { dom, doc, clock, session, picked, client, mounted };
    }

    async function submit(ui, value) {
      const input = ui.doc.getElementById('geo-search');
      input.value = value;
      const event = new ui.dom.window.Event('submit', { bubbles: true, cancelable: true });
      ui.doc.getElementById('geo-search-form').dispatchEvent(event);
      await flushMany();
    }

    it('mount 成功并在同一 document 上幂等（重复调用返回 null）', () => {
      const ui = makeUi(async () => ok(sampleResults()));
      expect(ui.mounted).to.be.ok;
      expect(Search.mount({ document: ui.doc, client: ui.client })).to.equal(null);
    });

    it('<3 字符：不请求网络，给出提示，不渲染任何结果', async () => {
      let calls = 0;
      const ui = makeUi(async () => { calls++; return ok(sampleResults()); });
      await submit(ui, 'ab');
      expect(calls).to.equal(0);
      expect(ui.doc.querySelectorAll('#geo-search-results button').length).to.equal(0);
      expect(ui.doc.getElementById('geo-search-status').textContent).to.contain('至少 3 个字符');
    });

    it('找到 5 条：每条是真 <button>（无链接），含名称与 5 位小数坐标，状态区播报数量', async () => {
      const ui = makeUi(async () => ok(sampleResults()));
      await submit(ui, 'Tokyo');
      const buttons = ui.doc.querySelectorAll('#geo-search-results button');
      expect(buttons.length).to.equal(5);
      buttons.forEach((btn) => {
        expect(btn.tagName).to.equal('BUTTON');
        expect(btn.getAttribute('type')).to.equal('button');
        expect(btn.disabled).to.equal(false);
        expect(btn.tabIndex).to.be.at.least(0);
        expect(btn.querySelector('.geo-result-name').textContent).to.be.a('string').and.not.equal('');
        expect(btn.querySelector('.geo-result-coords').textContent).to.match(/^-?\d+\.\d{5}, -?\d+\.\d{5}$/);
      });
      expect(ui.doc.querySelectorAll('#geo-search-results a').length).to.equal(0);
      const first = buttons[0];
      expect(first.textContent).to.contain('Tokyo, Japan');
      expect(first.textContent).to.contain('35.67620, 139.65030');
      expect(first.getAttribute('data-lat')).to.equal('35.676200');
      expect(first.getAttribute('data-lon')).to.equal('139.650300');
      expect(ui.doc.getElementById('geo-search-status').textContent).to.contain('找到 5 个结果');
      expect(ui.doc.getElementById('geo-search-submit').disabled).to.equal(false);
    });

    it('点击结果：onPick 收到经纬度与名称，状态区更新并展示反向解析结果', async () => {
      const ui = makeUi(async (url) => {
        if (url.indexOf('/reverse') !== -1) {
          return ok({ display_name: 'Reverse Tokyo', lat: '35.6762', lon: '139.6503', type: 'city', class: 'place', address: { city: 'Tokyo' } });
        }
        return ok(sampleResults());
      });
      await submit(ui, 'Tokyo');
      const buttons = ui.doc.querySelectorAll('#geo-search-results button');
      buttons[1].click();
      await flushMany();
      expect(ui.picked.length).to.equal(1);
      expect(ui.picked[0].lat).to.equal(34.6937);
      expect(ui.picked[0].lon).to.equal(135.5023);
      expect(ui.picked[0].displayName).to.equal('Osaka, Japan');
      expect(ui.doc.getElementById('geo-search-status').textContent).to.contain('已填入坐标');
      expect(ui.doc.getElementById('geo-search-status').textContent).to.contain('Osaka, Japan');
      expect(ui.doc.getElementById('geo-search-status').textContent).to.contain('反向解析：Reverse Tokyo');
      expect(ui.session.calls.set).to.include('reverseGeo:34.6937,135.5023');
    });

    it('反向解析失败不影响已填坐标：onPick 仍被调用，提示保留且无未处理异常', async () => {
      const ui = makeUi(async (url) => {
        if (url.indexOf('/reverse') !== -1) throw new TypeError('reverse offline');
        return ok(sampleResults());
      });
      await submit(ui, 'Tokyo');
      ui.doc.querySelectorAll('#geo-search-results button')[0].click();
      await flushMany();
      expect(ui.picked.length).to.equal(1);
      expect(ui.picked[0].lat).to.equal(35.6762);
      expect(ui.doc.getElementById('geo-search-status').textContent).to.contain('已填入坐标');
      expect(ui.doc.getElementById('geo-search-status').textContent).to.not.contain('反向解析');
    });

    it('断网 stub（全部 fetch reject）：显示 NETWORK，不崩溃，清空结果，输入仍可编辑', async () => {
      let calls = 0;
      const ui = makeUi(async () => { calls++; throw new TypeError('Failed to fetch'); });
      await submit(ui, 'Tokyo');
      expect(calls).to.equal(3);
      const status = ui.doc.getElementById('geo-search-status').textContent;
      expect(status).to.contain('NETWORK');
      expect(ui.doc.querySelectorAll('#geo-search-results button').length).to.equal(0);
      const input = ui.doc.getElementById('geo-search');
      expect(input.disabled).to.equal(false);
      expect(input.value).to.equal('Tokyo');
      expect(ui.doc.getElementById('geo-search-submit').disabled).to.equal(false);
    });

    it('超时错误显示 TIMEOUT 文案', async () => {
      const dom = new JSDOM(FIXTURE, { url: 'https://extension.example/options.html', runScripts: 'outside-only' });
      const doc = dom.window.document;
      Search.mount({
        document: doc,
        client: { search: async () => { const e = new Error('timeout'); e.code = 'TIMEOUT'; throw e; }, reverse: async () => { throw new Error('no'); } },
        onPick: () => {}
      });
      doc.getElementById('geo-search').value = 'Tokyo';
      doc.getElementById('geo-search-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
      await flushMany();
      expect(doc.getElementById('geo-search-status').textContent).to.contain('TIMEOUT');
    });

    it('清空结果：移除按钮、清空输入与提示并归还焦点', async () => {
      const ui = makeUi(async () => ok(sampleResults()));
      await submit(ui, 'Tokyo');
      expect(ui.doc.querySelectorAll('#geo-search-results button').length).to.equal(5);
      ui.doc.getElementById('geo-search-clear').click();
      expect(ui.doc.querySelectorAll('#geo-search-results button').length).to.equal(0);
      expect(ui.doc.getElementById('geo-search').value).to.equal('');
      expect(ui.doc.getElementById('geo-search-status').textContent).to.equal('');
      expect(ui.doc.activeElement).to.equal(ui.doc.getElementById('geo-search'));
    });

    it('搜索中禁用按钮；完成后恢复', async () => {
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const ui = makeUi(async () => { await gate; return ok(sampleResults()); });
      const input = ui.doc.getElementById('geo-search');
      input.value = 'Tokyo';
      const submitBtn = ui.doc.getElementById('geo-search-submit');
      ui.doc.getElementById('geo-search-form').dispatchEvent(new ui.dom.window.Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      expect(submitBtn.disabled).to.equal(true);
      expect(ui.doc.getElementById('geo-search-status').textContent).to.contain('正在搜索');
      release();
      await flushMany();
      expect(submitBtn.disabled).to.equal(false);
    });
  });

  describe('P2-GEO-05 外链与隐私 / 外发声明（ui/options.html）', () => {
    const html = readFile('ui/options.html');
    const dom = new JSDOM(html);
    const doc = dom.window.document;
    const about = doc.getElementById('pane-about');
    const text = about.textContent;

    it('#pane-about 含「外发请求清单」卡片与全部可外发域名', () => {
      expect(about.querySelector('#about-outbound')).to.not.equal(null);
      expect(text).to.contain('外发请求');
      const outbound = doc.getElementById('about-outbound').textContent;
      [
        'nominatim.openstreetmap.org',
        'cdn.geospoof.com/geo-tz/',
        'blackcat-guo.github.io/ZeroOmega/site-groups/v1/latest.json',
        'checkip.amazonaws.com',
        'www.cloudflare.com/cdn-cgi/trace',
        'whatismyip.akamai.com',
        'api.ipify.org',
        'get.geojs.io',
        'freeipapi.com',
        'reallyfreegeoip.org',
        'ipinfo.io',
        'api.github.com',
        'storage.sync',
        'list link'
      ].forEach((host) => expect(outbound, host).to.contain(host));
      expect(outbound).to.contain('Nominatim');
      // B3：逐项真实状态 —— 按需启用 / 默认关闭 / 未使用。
      expect(outbound).to.contain('按需启用');
      expect(outbound).to.contain('默认关闭');
      expect(outbound).to.contain('未使用');
    });

    it('外发清单：8 项逐项标明状态；Nominatim/站点组/外链为按需启用，geo-tz 未使用，VPN 同步默认关闭', () => {
      const items = Array.from(doc.querySelectorAll('#about-outbound-list li')).map((li) => li.textContent);
      expect(items.length).to.equal(8);
      expect(items[0]).to.contain('Nominatim');
      expect(items[0]).to.contain('按需启用');
      expect(items[0]).to.not.contain('未使用');
      expect(items[1]).to.contain('geo-tz');
      expect(items[1]).to.contain('未使用');
      expect(items[1]).to.not.contain('按需启用');
      expect(items[2]).to.contain('site groups');
      expect(items[2]).to.contain('按需启用');
      expect(items[4]).to.contain('默认关闭');
      expect(items[5]).to.contain('默认关闭');
      items.forEach((item) => {
        expect(item).to.match(/按需启用|默认关闭|未使用/);
      });
    });

    it('#pane-about 含五条隐私边界文案（#about-privacy-boundaries）及五条能力边界', () => {
      const privacy = doc.querySelectorAll('#about-privacy-boundaries li');
      expect(privacy.length).to.equal(5);
      const joined = Array.from(privacy).map((li) => li.textContent).join('\n');
      ['不改变真实网络出口 IP', '默认不伪造语言', '不绕过服务端检测', '不追踪、不遥测', '不提供取证级反指纹'].forEach((phrase) => {
        expect(joined).to.contain(phrase);
      });
      expect(doc.getElementById('about-privacy').textContent).to.contain('隐私边界');
      expect(doc.querySelectorAll('#about-boundaries li').length).to.equal(5);
      const boundaries = doc.getElementById('about-boundaries').textContent;
      expect(boundaries).to.not.contain('debugger');
      expect(boundaries).to.not.contain('Emulation.setTimezoneOverride');
      expect(boundaries).to.contain('Web Worker 与网络层看到的是浏览器真实时区');
      expect(boundaries).to.not.contain('当前 P1 版本不申请这些权限');
      const limitations = doc.getElementById('about-limitations').textContent;
      expect(limitations).to.contain('URL Worker');
      expect(limitations).to.contain('WebRTC');
      expect(limitations).to.contain('位置随机化只在节拍到点');
    });

    it('验证伪装与帮助外链：指向本仓库、target=_blank、rel 含 noopener，且不引用上游产品域名', () => {
      const links = Array.from(about.querySelectorAll('#about-links a'));
      expect(links.length).to.equal(2);
      const verify = doc.getElementById('geo-verify-link');
      const help = doc.getElementById('geo-help-link');
      expect(verify).to.not.equal(null);
      expect(help).to.not.equal(null);
      links.forEach((a) => {
        expect(a.getAttribute('href')).to.match(/^https:\/\/github\.com\/Blackcat-guo\/ZeroOmega/);
        expect(a.getAttribute('target')).to.equal('_blank');
        expect(a.getAttribute('rel')).to.contain('noopener');
        expect(a.getAttribute('href')).to.not.contain('geospoof.com');
      });
      expect(text).to.contain('验证伪装');
      expect(text).to.contain('帮助');
      // 整个 about 面板不得出现上游产品站点链接
      Array.from(about.querySelectorAll('a[href]')).forEach((a) => {
        expect(a.getAttribute('href')).to.not.match(/geospoof\.com/i);
      });
    });

    it('#pane-location 含城市搜索表单：真实 button、状态区 aria-live=polite、结果列表', () => {
      const loc = doc.getElementById('pane-location');
      expect(loc.querySelector('#geo-search-form')).to.not.equal(null);
      expect(loc.querySelector('#geo-search')).to.not.equal(null);
      const submitBtn = doc.getElementById('geo-search-submit');
      const clearBtn = doc.getElementById('geo-search-clear');
      expect(submitBtn.tagName).to.equal('BUTTON');
      expect(submitBtn.getAttribute('type')).to.equal('submit');
      expect(clearBtn.tagName).to.equal('BUTTON');
      expect(clearBtn.getAttribute('type')).to.equal('button');
      const status = doc.getElementById('geo-search-status');
      expect(status.getAttribute('role')).to.equal('status');
      expect(status.getAttribute('aria-live')).to.equal('polite');
      expect(doc.getElementById('geo-search-results').tagName).to.equal('UL');
      // 原手工输入保留
      expect(doc.getElementById('geo-lat')).to.not.equal(null);
      expect(doc.getElementById('geo-lng')).to.not.equal(null);
    });

    it('页面脚本顺序：i18n → geospoof-search.js → options.js；不申请剪贴板读取权限', () => {
      const scripts = Array.from(doc.querySelectorAll('script[src]')).map((s) => s.getAttribute('src'));
      // js/i18n.js 是 P3-X01 的界面词典，必须先于两个业务脚本加载。
      expect(scripts).to.deep.equal(['js/i18n.js', 'geospoof-search.js', 'options.js']);
      expect(html).to.not.contain('clipboard.readText');
      expect(html).to.not.contain('clipboardRead');
      const searchSrc = readFile('ui/geospoof-search.js');
      expect(searchSrc).to.not.contain('clipboard');
      expect(searchSrc).to.not.contain('XMLHttpRequest');
      const optionsSrc = readFile('ui/options.js');
      expect(optionsSrc).to.contain('window.GeoSpoofSearch');
      expect(optionsSrc).to.contain('bindCitySearch');
      expect(optionsSrc).to.contain("lat.toFixed(6)");
      expect(optionsSrc).to.contain("lng.toFixed(6)");
    });

    it('构建脚本复制 ui/geospoof-search.js 到产物根目录', () => {
      const buildSrc = readFile('build/build.js');
      expect(buildSrc).to.contain("ui/geospoof-search.js");
      expect(buildSrc).to.contain("path.join(DIST,'geospoof-search.js')");
    });
  });

  describe('options.js 集成：点击搜索结果回填坐标输入框', function () {
    this.timeout(6000);
    it('在真实 options.html + options.js 中点击结果写入 #geo-lat/#geo-lng（6 位小数）并提示', async () => {
      const dom = new JSDOM(readFile('ui/options.html'), {
        url: 'https://extension.example/options.html', runScripts: 'outside-only', pretendToBeVisual: true
      });
      const win = dom.window;
      win.chrome = {
        runtime: {
          lastError: undefined,
          sendMessage(req, cb) { setTimeout(() => cb({ result: [] }), 0); }
        },
        storage: {
          local: { get(k, cb) { cb && cb({}); }, set(o, cb) { cb && cb(); } },
          onChanged: { addListener() {} }
        }
      };
      win.fetch = async (url) => {
        if (String(url).indexOf('/reverse') !== -1) {
          return ok({ display_name: 'Reverse Tokyo', lat: '35.6762', lon: '139.6503', type: 'city', class: 'place', address: { city: 'Tokyo' } });
        }
        return ok(sampleResults());
      };
      win.eval(readFile('ui/geospoof-search.js'));
      expect(win.GeoSpoofSearch).to.be.ok;
      win.eval(readFile('ui/options.js'));
      win.document.dispatchEvent(new win.Event('DOMContentLoaded', { bubbles: true }));
      await flushMany(30);

      const form = win.document.getElementById('geo-search-form');
      const input = win.document.getElementById('geo-search');
      input.value = 'Tokyo';
      form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
      await flushMany(30);
      const buttons = win.document.querySelectorAll('#geo-search-results button');
      expect(buttons.length).to.equal(5);

      buttons[0].click();
      await flushMany(10);
      expect(win.document.getElementById('geo-lat').value).to.equal('35.676200');
      expect(win.document.getElementById('geo-lng').value).to.equal('139.650300');
      const hint = win.document.getElementById('coordsPasteHint').textContent;
      expect(hint).to.contain('已从城市搜索填入坐标');
      expect(hint).to.contain('35.67620, 139.65030');
      expect(hint).to.contain('Tokyo, Japan');
      expect(win.document.getElementById('geo-search-status').textContent).to.contain('已填入坐标');

      // 反向解析受 1 req/s 限速影响，最多约 1s 后返回；等待异步状态更新
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(win.document.getElementById('geo-search-status').textContent).to.contain('反向解析：Reverse Tokyo');
    });
  });
});
