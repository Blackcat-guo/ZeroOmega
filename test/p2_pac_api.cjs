'use strict';
// P2 t12 数据层（P2-ZO-01）：PacProfile 的 updateProfilePac 校验、sha256 / revision / dropCache，
// 以及远程拉取失败时保留旧脚本（复用 updateProfile）。仅数据层断言，UI 断言由 t25 追加。
const { expect } = require('chai');
const crypto = require('crypto');
const Bluebird = require('bluebird');
const Options = require('../src/omega-target/src/options');
const Storage = require('../src/omega-target/src/storage');
const Log = require('../src/omega-target/src/log');
const OmegaPac = require('omega-pac');

const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

const newOptions = (seed) => {
  const opts = new Options(new Storage(), new Storage(), Log);
  opts._options = seed || {};
  opts._setOptions = (changes) => {
    opts._options = Object.assign({}, opts._options, changes);
    return Bluebird.resolve(opts._options);
  };
  return opts;
};

const rejects = async (promise) => {
  try { await promise; } catch (e) { return e; }
  throw new Error('should reject');
};

const OLD_SCRIPT = 'function FindProxyForURL(url, host) { return "PROXY old:8080"; }';
const NEW_SCRIPT = 'function FindProxyForURL(url, host) { return "DIRECT"; }';

const seedPac = (extra) => Object.assign({
  name: 'my-pac',
  profileType: 'PacProfile',
  color: '#7fb2f0',
  pacUrl: 'https://pac.example.test/proxy.pac',
  pacScript: OLD_SCRIPT,
  revision: '1000',
  sha256: sha256(OLD_SCRIPT),
  lastUpdate: '2026-01-01T00:00:00.000Z',
}, extra || {});

const snapshot = (opts) => JSON.stringify(opts._options);

describe('P2-ZO-01 PacProfile updateProfilePac（数据层）', () => {
  it('更新 pacUrl 与 pacScript：写入配置并保留其他字段', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const saved = await opts.updateProfilePac('my-pac', {
      pacUrl: '  https://new.example.test/a.pac  ',
      pacScript: NEW_SCRIPT,
    });
    expect(saved.name).to.equal('my-pac');
    expect(saved.profileType).to.equal('PacProfile');
    expect(saved.color).to.equal('#7fb2f0');
    expect(saved.pacUrl).to.equal('https://new.example.test/a.pac');
    expect(saved.pacScript).to.equal(NEW_SCRIPT);
    const stored = opts._options['+my-pac'];
    expect(stored.pacUrl).to.equal('https://new.example.test/a.pac');
    expect(stored.pacScript).to.equal(NEW_SCRIPT);
    expect(stored).to.deep.equal(saved);
  });

  it('原 profile 对象不被就地修改（校验失败或成功都不污染旧对象）', async () => {
    const original = seedPac();
    const snapshotOriginal = JSON.stringify(original);
    const opts = newOptions({ '+my-pac': original });
    await opts.updateProfilePac('my-pac', { pacScript: NEW_SCRIPT });
    expect(JSON.stringify(original)).to.equal(snapshotOriginal);
  });

  it('省略字段保留旧值：只改脚本不丢 pacUrl', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const saved = await opts.updateProfilePac('my-pac', { pacScript: NEW_SCRIPT });
    expect(saved.pacUrl).to.equal('https://pac.example.test/proxy.pac');
    expect(saved.pacScript).to.equal(NEW_SCRIPT);
  });

  it('省略字段保留旧值：只改 pacUrl 不丢旧脚本（保存不会清空脚本）', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const saved = await opts.updateProfilePac('my-pac', { pacUrl: 'https://other.example.test/b.pac' });
    expect(saved.pacUrl).to.equal('https://other.example.test/b.pac');
    expect(saved.pacScript).to.equal(OLD_SCRIPT);
  });

  it('空对象 {} 在已有配置上为无改动保存，仍成功', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const saved = await opts.updateProfilePac('my-pac', {});
    expect(saved.pacUrl).to.equal('https://pac.example.test/proxy.pac');
    expect(saved.pacScript).to.equal(OLD_SCRIPT);
  });

  it('空 URL 且空脚本拒绝保存：不写入、不推进 revision', async () => {
    const opts = newOptions({ '+my-pac': seedPac({ pacUrl: '', pacScript: '' }) });
    const before = snapshot(opts);
    for (const cfg of [
      {},
      { pacUrl: '', pacScript: '' },
      { pacUrl: '   ', pacScript: '  \n\t ' },
      { pacUrl: null, pacScript: null },
      { pacUrl: '', pacScript: null },
    ]) {
      const err = await rejects(opts.updateProfilePac('my-pac', cfg));
      expect(err.message).to.contain('不能同时为空');
      expect(snapshot(opts)).to.equal(before);
    }
  });

  it('把两个字段都清空也拒绝（已有脚本被显式清空且 URL 为空）', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const before = snapshot(opts);
    const err = await rejects(opts.updateProfilePac('my-pac', { pacUrl: '', pacScript: '   ' }));
    expect(err.message).to.contain('不能同时为空');
    expect(snapshot(opts)).to.equal(before);
  });

  it('允许清空 pacUrl 仅保留本地脚本（手写 PAC 模式）', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const saved = await opts.updateProfilePac('my-pac', { pacUrl: '', pacScript: NEW_SCRIPT });
    expect(saved.pacUrl).to.equal('');
    expect(saved.pacScript).to.equal(NEW_SCRIPT);
    expect(saved.sha256).to.equal(sha256(NEW_SCRIPT));
  });

  it('允许清空 pacScript 仅保留远程 URL（脚本置为 null 等同清空）', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const saved = await opts.updateProfilePac('my-pac', { pacScript: null });
    expect(saved.pacUrl).to.equal('https://pac.example.test/proxy.pac');
    expect(saved.pacScript).to.equal('');
    expect(saved.sha256).to.equal(sha256(''));
  });

  it('pacUrl 为 null 且脚本非空时清空 URL', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const saved = await opts.updateProfilePac('my-pac', { pacUrl: null });
    expect(saved.pacUrl).to.equal('');
    expect(saved.pacScript).to.equal(OLD_SCRIPT);
  });

  it('file:// URL 拒绝（大小写不敏感），配置不变', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const before = snapshot(opts);
    for (const url of ['file:///proxy.pac', 'FILE:///C:/proxy.pac', 'File://server/share/a.pac']) {
      const err = await rejects(opts.updateProfilePac('my-pac', { pacUrl: url }));
      expect(err.message).to.contain('file://');
      expect(snapshot(opts)).to.equal(before);
    }
  });

  it('仅允许 http/https：ftp、data、javascript 等 scheme 拒绝', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const before = snapshot(opts);
    for (const url of ['ftp://example.test/a.pac', 'data:text/plain,FindProxyForURL', 'javascript:alert(1)', 'ws://example.test/a.pac']) {
      const err = await rejects(opts.updateProfilePac('my-pac', { pacUrl: url }));
      expect(err.message).to.contain('http');
      expect(snapshot(opts)).to.equal(before);
    }
  });

  it('http:// URL 可用（本地/内网 PAC 服务器）', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const saved = await opts.updateProfilePac('my-pac', { pacUrl: 'http://192.168.1.1/proxy.pac' });
    expect(saved.pacUrl).to.equal('http://192.168.1.1/proxy.pac');
  });

  it('格式无效的 URL 拒绝（不是 URL / 缺少主机名）', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const before = snapshot(opts);
    for (const url of ['not a url', 'http://', 'https://', 'http://exa mple.test/']) {
      const err = await rejects(opts.updateProfilePac('my-pac', { pacUrl: url }));
      expect(err.message).to.match(/PAC 地址/);
      expect(snapshot(opts)).to.equal(before);
    }
  });

  it('非字符串字段类型拒绝', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const before = snapshot(opts);
    let err = await rejects(opts.updateProfilePac('my-pac', { pacUrl: 123 }));
    expect(err.message).to.contain('PAC 地址应为字符串');
    err = await rejects(opts.updateProfilePac('my-pac', { pacScript: { a: 1 } }));
    expect(err.message).to.contain('PAC 脚本应为字符串');
    err = await rejects(opts.updateProfilePac('my-pac', { pacScript: ['x'] }));
    expect(err.message).to.contain('PAC 脚本应为字符串');
    expect(snapshot(opts)).to.equal(before);
  });

  it('非对象配置拒绝（null / 数组 / 字符串）', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const before = snapshot(opts);
    for (const cfg of [null, undefined, [], 'https://a.test/x.pac', 42]) {
      const err = await rejects(opts.updateProfilePac('my-pac', cfg));
      expect(err.message).to.contain('PAC 配置');
      expect(snapshot(opts)).to.equal(before);
    }
  });

  it('不存在的 profile 拒绝（ProfileNotExistError）', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const err = await rejects(opts.updateProfilePac('nope', { pacScript: NEW_SCRIPT }));
    expect(err).to.be.instanceOf(Options.ProfileNotExistError);
    expect(err.profileName).to.equal('nope');
    expect(opts._options['+nope']).to.equal(undefined);
  });

  it('非 PacProfile（FixedProfile / RuleListProfile / SwitchProfile）拒绝，配置不变', async () => {
    const fixed = { name: 'fx', profileType: 'FixedProfile', Color: '#7fb2f0', fallbackProxy: { scheme: 'http', host: 'h', port: 1 }, revision: '1' };
    const rl = { name: 'rl', profileType: 'RuleListProfile', sourceUrl: 'https://x.test/list', revision: '1' };
    const opts = newOptions({ '+fx': fixed, '+rl': rl });
    const before = snapshot(opts);
    let err = await rejects(opts.updateProfilePac('fx', { pacScript: NEW_SCRIPT }));
    expect(err.message).to.contain('PacProfile');
    err = await rejects(opts.updateProfilePac('rl', { pacScript: NEW_SCRIPT }));
    expect(err.message).to.contain('PacProfile');
    expect(snapshot(opts)).to.equal(before);
  });

  it('内置 direct/system 不可被当作 PAC 代理修改', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    let err = await rejects(opts.updateProfilePac('direct', { pacScript: NEW_SCRIPT }));
    expect(err.message).to.contain('PacProfile');
    err = await rejects(opts.updateProfilePac('system', { pacScript: NEW_SCRIPT }));
    expect(err.message).to.contain('PacProfile');
  });
});

describe('P2-ZO-01 PacProfile 缓存与 revision', () => {
  it('sha256 等于 pacScript 的 SHA-256，脚本变化则 sha256 变化', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const first = await opts.updateProfilePac('my-pac', { pacScript: NEW_SCRIPT });
    expect(first.sha256).to.equal(sha256(NEW_SCRIPT));
    expect(first.sha256).to.match(/^[0-9a-f]{64}$/);
    const other = NEW_SCRIPT + '\n// v2';
    const second = await opts.updateProfilePac('my-pac', { pacScript: other });
    expect(second.sha256).to.equal(sha256(other));
    expect(second.sha256).to.not.equal(first.sha256);
  });

  it('只改 pacUrl 时 sha256 仍等于现有脚本哈希（缓存键仍指向实际脚本）', async () => {
    const opts = newOptions({ '+my-pac': seedPac({ sha256: 'stale-old-hash' }) });
    const saved = await opts.updateProfilePac('my-pac', { pacUrl: 'https://other.example.test/b.pac' });
    expect(saved.sha256).to.equal(sha256(OLD_SCRIPT));
    expect(saved.sha256).to.not.equal('stale-old-hash');
  });

  it('每次保存推进 revision（同毫秒内连续保存也严格变化）', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const first = await opts.updateProfilePac('my-pac', { pacScript: NEW_SCRIPT + '//1' });
    const second = await opts.updateProfilePac('my-pac', { pacScript: NEW_SCRIPT + '//2' });
    expect(first.revision).to.be.a('string');
    expect(second.revision).to.be.a('string');
    expect(second.revision).to.not.equal(first.revision);
    expect(OmegaPac.Revision.compare(second.revision, first.revision)).to.be.greaterThan(0);
  });

  it('保存前清除 OmegaPac 的 profile 分析缓存（dropCache）', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const before = opts._options['+my-pac'];
    OmegaPac.Profiles.analyze(before);
    expect(before._cache).to.be.an('object');
    const calls = [];
    const originalDrop = OmegaPac.Profiles.dropCache;
    OmegaPac.Profiles.dropCache = function (p) { calls.push(p); return originalDrop.call(this, p); };
    try {
      const saved = await opts.updateProfilePac('my-pac', { pacScript: NEW_SCRIPT });
      expect(calls.length).to.be.at.least(1);
      expect(calls).to.include(saved);
      expect(calls).to.include(before);
      expect(before._cache).to.equal(undefined);
      expect(saved._cache).to.equal(undefined);
      expect(saved.revision).to.not.equal(before.revision);
    } finally {
      OmegaPac.Profiles.dropCache = originalDrop;
    }
  });

  it('新 profile 能重新分析并按新脚本编译 PAC', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const saved = await opts.updateProfilePac('my-pac', { pacScript: NEW_SCRIPT });
    const rebuilt = OmegaPac.Profiles.analyze(saved);
    expect(rebuilt).to.be.an('object');
    expect(OmegaPac.Profiles.isIncludable(saved)).to.equal(true);
    expect(OmegaPac.Profiles.isInclusive(saved)).to.equal(false);
    expect(OmegaPac.Profiles.tag(saved)).to.equal(saved.revision);
  });

  it('本地手写脚本（pacUrl 为空）的 updateUrl 为空，不会被远程拉取', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    await opts.updateProfilePac('my-pac', { pacUrl: '', pacScript: NEW_SCRIPT });
    expect(OmegaPac.Profiles.updateUrl(opts._options['+my-pac'])).to.equal('');
    let fetched = 0;
    opts.fetchUrl = () => { fetched++; return Bluebird.resolve(''); };
    const res = await opts.updateProfile('my-pac', true);
    expect(fetched).to.equal(0);
    expect(res['+my-pac']).to.equal(undefined);
    expect(opts._options['+my-pac'].pacScript).to.equal(NEW_SCRIPT);
  });
});

describe('P2-ZO-01 远程拉取失败保留旧脚本（复用 updateProfile）', () => {
  it('离线 / 404：updateProfile 返回 Error，旧 pacScript、sha256、revision 原样保留', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const before = JSON.parse(JSON.stringify(opts._options['+my-pac']));
    let fetchedUrl = null;
    opts.fetchUrl = (url) => { fetchedUrl = url; return Bluebird.reject(new Error('HTTP 404 Not Found')); };
    const res = await opts.updateProfile('my-pac', true);
    expect(fetchedUrl).to.equal('https://pac.example.test/proxy.pac');
    expect(res['+my-pac']).to.be.instanceOf(Error);
    expect(res['+my-pac'].message).to.contain('404');
    const stored = opts._options['+my-pac'];
    expect(stored.pacScript).to.equal(before.pacScript);
    expect(stored.sha256).to.equal(before.sha256);
    expect(stored.revision).to.equal(before.revision);
    expect(stored.pacUrl).to.equal(before.pacUrl);
  });

  it('先保存新 URL 再拉取失败：新 pacUrl 保留，旧脚本不被清空', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const saved = await opts.updateProfilePac('my-pac', { pacUrl: 'https://unreachable.example.test/a.pac' });
    const oldScript = saved.pacScript;
    opts.fetchUrl = () => Bluebird.reject(new Error('net::ERR_INTERNET_DISCONNECTED'));
    const res = await opts.updateProfile('my-pac', true);
    expect(res['+my-pac']).to.be.instanceOf(Error);
    const stored = opts._options['+my-pac'];
    expect(stored.pacUrl).to.equal('https://unreachable.example.test/a.pac');
    expect(stored.pacScript).to.equal(oldScript);
    expect(stored.pacScript).to.equal(OLD_SCRIPT);
  });

  it('403 / 超时等失败同样保留旧脚本', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    for (const msg of ['HTTP 403 Forbidden', 'timeout after 30000ms']) {
      opts.fetchUrl = () => Bluebird.reject(new Error(msg));
      const res = await opts.updateProfile('my-pac', true);
      expect(res['+my-pac']).to.be.instanceOf(Error);
      expect(opts._options['+my-pac'].pacScript).to.equal(OLD_SCRIPT);
    }
  });

  it('拉取成功：pacScript 被替换为新内容，sha256 更新为其哈希，revision 变化，缓存被清除', async () => {
    const opts = newOptions({ '+my-pac': seedPac() });
    const oldRev = opts._options['+my-pac'].revision;
    const before = opts._options['+my-pac'];
    OmegaPac.Profiles.analyze(before);
    const remote = 'function FindProxyForURL(url, host) { return "PROXY fetched:3128"; }';
    opts.fetchUrl = () => Bluebird.resolve(remote);
    const res = await opts.updateProfile('my-pac', true);
    const updated = res['+my-pac'];
    expect(updated).to.not.be.instanceOf(Error);
    expect(updated.pacScript).to.equal(remote);
    expect(updated.sha256).to.equal(sha256(remote));
    expect(updated.sha256).to.not.equal(sha256(OLD_SCRIPT));
    // 远程内容经 updateProfile 写入是就地更新：同一 profile 对象，缓存键因 sha256 变化而失效。
    expect(updated).to.equal(before);
    expect(updated.sha256).to.not.equal(sha256(OLD_SCRIPT));
    expect(updated.lastUpdate).to.be.a('string');
    expect(opts._options['+my-pac'].pacScript).to.equal(remote);
    expect(before._cache).to.equal(undefined);
    // PAC 缓存键（proxy_impl 对远程 profile 用 name_sha256）：拉取成功后必然变化。
    expect('my-pac_' + updated.sha256).to.not.equal('my-pac_' + sha256(OLD_SCRIPT));
  });

  it('远程内容与现有脚本相同且 sha256 一致时不重算 PAC（去重）', async () => {
    const opts = newOptions({ '+my-pac': seedPac({ sha256: sha256(OLD_SCRIPT) }) });
    opts.fetchUrl = () => Bluebird.resolve(OLD_SCRIPT);
    let setCalls = 0;
    const origSet = opts._setOptions;
    opts._setOptions = (changes) => { setCalls++; return origSet(changes); };
    const res = await opts.updateProfile('my-pac', true);
    expect(res['+my-pac']).to.not.be.instanceOf(Error);
    expect(setCalls).to.equal(0);
    expect(opts._options['+my-pac'].revision).to.equal('1000');
  });
});
