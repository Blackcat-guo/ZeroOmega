'use strict';
// 回归：首次运行标记 firstRun 必须在触发 onFirstRun 后被清空，否则每次浏览器启动都会自动打开选项页。
const { expect } = require('chai');
const Options = require('../src/omega-target/src/options');

const makeOptions = (firstRun) => {
  const data = { firstRun };
  const calls = [];
  const opts = new Options({}, {}, { log() {}, error() {} });
  const defaults = {
    '+direct': { name: 'direct', profileType: 'DirectProfile', builtin: true },
    '+system': { name: 'system', profileType: 'SystemProfile', builtin: true },
    schemaVersion: 3,
    '-downloadInterval': 0
  };
  opts._options = Object.assign({}, defaults);
  opts._state = {
    get(defaultsIn) {
      const out = Object.assign({}, defaultsIn);
      for (const key of Object.keys(defaultsIn)) {
        if (Object.prototype.hasOwnProperty.call(data, key)) out[key] = data[key];
      }
      return Promise.resolve(out);
    },
    set(changes) {
      Object.assign(data, changes);
      return Promise.resolve(changes);
    }
  };
  opts.loadOptions = () => Promise.resolve(opts._options);
  opts.getAll = () => Promise.resolve(opts._options);
  opts.applyProfile = () => Promise.resolve();
  opts.onFirstRun = (reason) => { calls.push(reason); };
  return { opts, data, calls };
};

describe('首次运行只自动打开一次选项页', () => {
  it('firstRun=new 时调用 onFirstRun 并立即清空标记；再次初始化不再触发', async () => {
    const { opts, data, calls } = makeOptions('new');
    await opts.init(() => false);
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).to.deep.equal(['new']);
    expect(data.firstRun).to.equal('');

    await opts.init(() => false);
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).to.deep.equal(['new']);
    expect(data.firstRun).to.equal('');
  });

  it('没有 firstRun 标记时从不调用 onFirstRun', async () => {
    const { opts, calls } = makeOptions('');
    await opts.init(() => false);
    expect(calls).to.deep.equal([]);
  });
});
