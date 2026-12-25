'use strict';
// P3-X01 界面国际化：字典完整性、语言归一、回退链与静态文案应用。
const { expect } = require('chai');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
const I18n = require(path.join(ROOT, 'ui/i18n.js'));

describe('P3-X01 i18n 字典', () => {
  // C4（t16）口径①（务实）：LOCALES 只列出随包真正提供字典的语言；未翻译语言不再可选。
  it('受支持语言与随包字典严格一致（en / zh_CN）', () => {
    expect(I18n.LOCALES).to.deep.equal(['en', 'zh_CN']);
    for (const locale of I18n.LOCALES) {
      const dict = I18n.getDictionary(locale);
      expect(dict, locale).to.be.an('object');
      expect(Object.keys(dict).length, locale).to.equal(I18n.keys('zh_CN').length);
    }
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
  it('中文各变体统一归到唯一中文基准 zh_CN', () => {
    expect(I18n.normalizeUILanguage('zh')).to.equal('zh_CN');
    expect(I18n.normalizeUILanguage('zh-CN')).to.equal('zh_CN');
    expect(I18n.normalizeUILanguage('zh-Hans')).to.equal('zh_CN');
    expect(I18n.normalizeUILanguage('zh-TW')).to.equal('zh_CN');
    expect(I18n.normalizeUILanguage('zh-HK')).to.equal('zh_CN');
    expect(I18n.normalizeUILanguage('zh-MO')).to.equal('zh_CN');
    expect(I18n.normalizeUILanguage('zh-Hant')).to.equal('zh_CN');
  });

  it('下划线与大小写变体归一；未提供字典的语言不再受支持', () => {
    expect(I18n.normalizeUILanguage('en_US')).to.equal('en');
    expect(I18n.normalizeUILanguage('en-US')).to.equal('en');
    expect(I18n.normalizeUILanguage('EN')).to.equal('en');
    expect(I18n.normalizeUILanguage('ja-JP')).to.equal('');
    expect(I18n.normalizeUILanguage('de-DE')).to.equal('');
    expect(I18n.normalizeUILanguage('pt_BR')).to.equal('');
  });

  it('未知语言返回空串，空值不报错', () => {
    expect(I18n.normalizeUILanguage('xx-YY')).to.equal('');
    expect(I18n.normalizeUILanguage('')).to.equal('');
    expect(I18n.normalizeUILanguage(null)).to.equal('');
    expect(I18n.normalizeUILanguage(undefined)).to.equal('');
  });

  it('resolveLanguage：显式设置优先，空值跟随浏览器，不支持回落中文', () => {
    expect(I18n.resolveLanguage('en', 'zh-CN')).to.equal('en');
    expect(I18n.resolveLanguage('zh_CN', 'en-US')).to.equal('zh_CN');
    // 未提供字典的显式设置 ja 不再被采纳，等价于未设置，跟随浏览器 en-US。
    expect(I18n.resolveLanguage('ja', 'en-US')).to.equal('en');
    expect(I18n.resolveLanguage('', 'en-US')).to.equal('en');
    expect(I18n.resolveLanguage('', 'ja-JP')).to.equal('zh_CN');
    expect(I18n.resolveLanguage('', 'de-DE')).to.equal('zh_CN');
    expect(I18n.resolveLanguage('', 'xx-YY')).to.equal('zh_CN');
    expect(I18n.resolveLanguage('', '')).to.equal('zh_CN');
  });

  it('isSupported 只认 2 个随包字典的 canonical 名', () => {
    expect(I18n.isSupported('zh_CN')).to.equal(true);
    expect(I18n.isSupported('en')).to.equal(true);
    expect(I18n.isSupported('zh-CN')).to.equal(false);
    expect(I18n.isSupported('zh_TW')).to.equal(false);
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

// C4（t16）：四个页面（选项/弹窗/网络监视器/临时规则）的 data-i18n 键全部在字典中存在；
// network/temp_rules 引入 i18n 后以 en 挂载标题与静态文案会切换；ruleList 5 键 zh/en 一致。
describe('C4（t16）页面词典守卫与子页 i18n 接线', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const pages = [
    'ui/options.html', 'ui/popup.html', 'ui/network.html', 'ui/temp_rules.html'
  ];
  const KEY_RE = /data-i18n(?:-title|-placeholder|-aria-label|-html)?="([^"]+)"/g;

  it('四个页面的全部 data-i18n 键都在 zh_CN 与 en 字典中存在', () => {
    let total = 0;
    for (const page of pages) {
      const html = read(page);
      const keys = new Set();
      let m;
      KEY_RE.lastIndex = 0;
      while ((m = KEY_RE.exec(html)) !== null) keys.add(m[1]);
      expect(keys.size, page + ' 应带有 data-i18n 标注').to.be.greaterThan(0);
      for (const key of keys) {
        expect(I18n.has(key, 'zh_CN'), page + ' zh_CN 缺键 ' + key).to.equal(true);
        expect(I18n.has(key, 'en'), page + ' en 缺键 ' + key).to.equal(true);
        expect(I18n.t(key, 'zh_CN'), key).to.not.equal(key);
        expect(I18n.t(key, 'en'), key).to.not.equal(key);
      }
      total += keys.size;
    }
    expect(total).to.be.greaterThan(150);
  });

  it('uiLanguage 下拉只提供随包字典的语言（跟随浏览器 + zh_CN + en）', () => {
    const html = read('ui/options.html');
    const select = html.match(/<select id="ui-language">([\s\S]*?)<\/select>/);
    expect(select, '缺少 #ui-language').to.be.ok;
    const values = [...select[1].matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]).filter((v) => v !== '');
    expect(values).to.deep.equal(I18n.LOCALES.slice().sort((a, b) => (a === 'zh_CN' ? -1 : b === 'zh_CN' ? 1 : 0)));
    for (const value of values) expect(I18n.isSupported(value), value).to.equal(true);
  });

  it('ruleList_error_* 五个键 zh_CN 与 en 同时存在且占位符一致', () => {
    const keys = [
      'ruleList_error_fileProtocol', 'ruleList_error_invalidUrl', 'ruleList_error_empty',
      'ruleList_error_format', 'ruleList_error_downloadFailed'
    ];
    for (const key of keys) {
      expect(I18n.has(key, 'zh_CN'), key).to.equal(true);
      expect(I18n.has(key, 'en'), key).to.equal(true);
      expect(I18n.t(key, 'zh_CN'), key).to.not.equal(I18n.t(key, 'en'));
    }
    const zh = I18n.t('ruleList_error_downloadFailed', 'zh_CN', { reason: '超时' });
    const en = I18n.t('ruleList_error_downloadFailed', 'en', { reason: 'timeout' });
    expect(zh).to.contain('超时').and.contain('已保留原有规则列表');
    expect(en).to.contain('timeout').and.not.contain('{reason}');
    expect(I18n.validate().ok).to.equal(true);
  });

  it('network.html 与 temp_rules.html 在页面脚本之前引入 ../js/i18n.js', () => {
    for (const page of ['ui/network.html', 'ui/temp_rules.html']) {
      const html = read(page);
      const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
      expect(scripts, page).to.deep.equal(['../js/i18n.js', scripts[scripts.length - 1]]);
      expect(scripts.length, page).to.equal(2);
    }
    const build = read('build/build.js');
    expect(build).to.contain("copyFile(path.join(ROOT,'ui/i18n.js'), path.join(DIST,'popup/js/i18n.js'))");
    expect(build).to.contain("path.join(DIST,'popup/network/index.html')");
    expect(build).to.contain("path.join(DIST,'popup/temp_rules/index.html')");
    // dist 布局：popup/network/index.html 的 ../js/i18n.js 解析到 popup/js/i18n.js。
    expect(path.posix.normalize('popup/network/../js/i18n.js')).to.equal('popup/js/i18n.js');
    expect(path.posix.normalize('popup/temp_rules/../js/i18n.js')).to.equal('popup/js/i18n.js');
  });

  it('network.html 以 en 挂载后标题、统计标签与表头变英文，排序箭头保留', () => {
    const dom = new JSDOM(read('ui/network.html'));
    const doc = dom.window.document;
    I18n.apply(doc, 'en');
    expect(doc.title).to.equal(I18n.t('network_title', 'en'));
    expect(doc.title).to.not.equal(I18n.t('network_title', 'zh_CN'));
    expect(doc.querySelector('.stat-label').textContent).to.equal(I18n.t('network_statTotal', 'en'));
    expect(doc.querySelector('#col-filter-text').getAttribute('placeholder')).to.equal(I18n.t('network_searchPlaceholder', 'en'));
    expect(doc.querySelector('#col-filter-statusCode').getAttribute('aria-label')).to.equal(I18n.t('network_filterStatusCodeAria', 'en'));
    const timeTh = doc.querySelector('th[data-key="time"]');
    expect(timeTh.getAttribute('title')).to.equal(I18n.t('network_sortByTime', 'en'));
    expect(timeTh.querySelector('.sort-arrow').textContent).to.equal('▼');
    expect(timeTh.textContent).to.contain(I18n.t('network_colTime', 'en'));
    expect(doc.querySelector('#detail-add-rule').getAttribute('title')).to.equal(I18n.t('network_detailAddRuleTitle', 'en'));
    dom.window.close();
  });

  it('temp_rules.html 以 en 挂载后标题、按钮与提示变英文', () => {
    const dom = new JSDOM(read('ui/temp_rules.html'));
    const doc = dom.window.document;
    I18n.apply(doc, 'en');
    expect(doc.title).to.equal(I18n.t('tempRules_title', 'en'));
    expect(doc.title).to.not.equal(I18n.t('tempRules_title', 'zh_CN'));
    expect(doc.getElementById('refresh').textContent).to.equal(I18n.t('tempRules_refresh', 'en'));
    expect(doc.getElementById('clear-all-temp').getAttribute('title')).to.equal(I18n.t('tempRules_clearAllTitle', 'en'));
    expect(doc.querySelector('header p').textContent).to.equal(I18n.t('tempRules_subtitle', 'en'));
    dom.window.close();
  });
});
