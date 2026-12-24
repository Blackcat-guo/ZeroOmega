'use strict';
// P3-X01 界面国际化：字典完整性、语言归一、回退链与静态文案应用。
const { expect } = require('chai');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
const I18n = require(path.join(ROOT, 'ui/i18n.js'));

describe('P3-X01 i18n 字典', () => {
  it('13 个受支持语言，顺序与计划一致', () => {
    expect(I18n.LOCALES).to.deep.equal([
      'de', 'en', 'es', 'fr', 'id', 'ja', 'nl', 'pt_BR', 'ru', 'sv', 'vi', 'zh_CN', 'zh_TW'
    ]);
  });

  it('每个 locale 都有本地名称', () => {
    for (const locale of I18n.LOCALES) {
      expect(I18n.LOCALE_NAMES[locale], locale).to.be.a('string').and.not.equal('');
    }
  });

  it('zh_CN 与 en 键集合一致、占位符一致', () => {
    const report = I18n.validate();
    expect(report.missingInEn).to.deep.equal([]);
    expect(report.missingInZh).to.deep.equal([]);
    expect(report.placeholderMismatch).to.deep.equal([]);
    expect(report.ok).to.equal(true);
    expect(report.zhCount).to.equal(report.enCount);
    expect(report.zhCount).to.be.greaterThan(100);
  });

  it('两套字典都不含空字符串值', () => {
    for (const locale of ['zh_CN', 'en']) {
      const dict = I18n.getDictionary(locale);
      expect(dict, locale).to.be.an('object');
      for (const key of Object.keys(dict)) {
        expect(String(dict[key]).trim(), locale + ':' + key).to.not.equal('');
      }
    }
  });
});

describe('P3-X01 uiLanguage 归一', () => {
  it('中文按 script / 地区归一', () => {
    expect(I18n.normalizeUILanguage('zh')).to.equal('zh_CN');
    expect(I18n.normalizeUILanguage('zh-CN')).to.equal('zh_CN');
    expect(I18n.normalizeUILanguage('zh-Hans')).to.equal('zh_CN');
    expect(I18n.normalizeUILanguage('zh-TW')).to.equal('zh_TW');
    expect(I18n.normalizeUILanguage('zh-HK')).to.equal('zh_TW');
    expect(I18n.normalizeUILanguage('zh-MO')).to.equal('zh_TW');
    expect(I18n.normalizeUILanguage('zh-Hant')).to.equal('zh_TW');
  });

  it('下划线与大小写变体归一', () => {
    expect(I18n.normalizeUILanguage('pt_BR')).to.equal('pt_BR');
    expect(I18n.normalizeUILanguage('PT-br')).to.equal('pt_BR');
    expect(I18n.normalizeUILanguage('en_US')).to.equal('en');
    expect(I18n.normalizeUILanguage('en-US')).to.equal('en');
  });

  it('未知语言返回空串，空值不报错', () => {
    expect(I18n.normalizeUILanguage('xx-YY')).to.equal('');
    expect(I18n.normalizeUILanguage('')).to.equal('');
    expect(I18n.normalizeUILanguage(null)).to.equal('');
    expect(I18n.normalizeUILanguage(undefined)).to.equal('');
  });

  it('resolveLanguage：显式设置优先，空值跟随浏览器，不支持回落中文', () => {
    expect(I18n.resolveLanguage('ja', 'en-US')).to.equal('ja');
    expect(I18n.resolveLanguage('', 'ja-JP')).to.equal('ja');
    expect(I18n.resolveLanguage('', 'de-DE')).to.equal('de');
    expect(I18n.resolveLanguage('', 'xx-YY')).to.equal('zh_CN');
    expect(I18n.resolveLanguage('', '')).to.equal('zh_CN');
  });

  it('isSupported 只认 13 个 canonical 名', () => {
    expect(I18n.isSupported('zh_CN')).to.equal(true);
    expect(I18n.isSupported('zh-CN')).to.equal(false);
    expect(I18n.isSupported('xx')).to.equal(false);
  });
});

describe('P3-X01 取词与回退', () => {
  it('基准中文取词', () => {
    expect(I18n.t('nav.general', 'zh_CN')).to.equal('常规');
    expect(I18n.t('pane.rules.title', 'zh_CN')).to.equal('站点规则');
  });

  it('英文取词', () => {
    expect(I18n.t('nav.general', 'en')).to.equal('General');
  });

  it('无字典的语言回退到 en / zh_CN，不返回键名', () => {
    const value = I18n.t('nav.general', 'ja');
    expect(value).to.not.equal('nav.general');
    expect(value.length).to.be.greaterThan(0);
  });

  it('未知键原样返回', () => {
    expect(I18n.t('no.such.key', 'zh_CN')).to.equal('no.such.key');
    expect(I18n.t('', 'zh_CN')).to.equal('');
    expect(I18n.t(null, 'zh_CN')).to.equal('');
  });

  it('format 支持 {name} 与 $NAME$ 两种占位符', () => {
    expect(I18n.format('Hi {name}', { name: 'Tom' })).to.equal('Hi Tom');
    expect(I18n.format('Hi $NAME$', { NAME: 'Tom' })).to.equal('Hi Tom');
    expect(I18n.format('Hi {name}', { fullname: 'x' })).to.equal('Hi {name}');
  });
});

describe('P3-X01 静态文案应用', () => {
  const mount = () => {
    const dom = new JSDOM(`<!doctype html><body>
      <h2 id="title" data-i18n="pane.rules.title">旧文案</h2>
      <button id="btn" data-i18n-title="nav.servers">x</button>
      <input id="field" data-i18n-placeholder="nav.general">
      <span id="plain">未标记</span>
    </body>`);
    return dom;
  };

  it('按 locale 改写 data-i18n 文本', () => {
    const dom = mount();
    I18n.apply(dom.window.document, 'en');
    expect(dom.window.document.getElementById('title').textContent).to.equal('Site Rules');
    dom.window.close();
  });

  it('切换 locale 后文本随之变化', () => {
    const dom = mount();
    I18n.apply(dom.window.document, 'zh_TW');
    const tw = dom.window.document.getElementById('title').textContent;
    I18n.apply(dom.window.document, 'en');
    const en = dom.window.document.getElementById('title').textContent;
    expect(tw).to.not.equal(en);
    dom.window.close();
  });

  it('title / placeholder 属性被改写，未标记节点不动', () => {
    const dom = mount();
    const doc = dom.window.document;
    I18n.apply(doc, 'en');
    expect(doc.getElementById('btn').getAttribute('title')).to.equal('Proxy Servers');
    expect(doc.getElementById('field').getAttribute('placeholder')).to.equal('General');
    expect(doc.getElementById('plain').textContent).to.equal('未标记');
    dom.window.close();
  });

  it('不支持的 locale 按中文应用', () => {
    const dom = mount();
    I18n.apply(dom.window.document, 'xx');
    expect(dom.window.document.getElementById('title').textContent).to.equal('站点规则');
    dom.window.close();
  });
});
