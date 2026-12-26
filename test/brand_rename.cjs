'use strict';
/* t6 [rename-brand]：用户可见品牌统一为 OmegaGeo。
   覆盖：
   1) manifest-chrome.json / manifest-firefox.json（以及旧版 overlay/manifest.json）的 name / short_name / version；
   2) _locales 27 个 PO 源文件的 appNameShort / manifest_app_name / manifest_app_description，
      以及除上游版权、出处链接、WebDAV 存储目录之外的用户可见文案不再出现旧品牌；
   3) ui/i18n.js 字典、ui/options.html（标题 / 侧栏品牌 / 关于页）、ui/popup.html、ui/popup.js 回退文案与日志文件名；
   4) README.md / package.json / package-lock.json 一致；
   5) 保留上游 ZeroOmega / SwitchyOmega / GeoSpoof 的 GPL 版权与出处说明，内部命名空间 ZeroOmegaI18n 等代码标识不变；
   6) 构建产物（dist / dist-chrome 存在时）的 manifest 与 _locales 使用新品牌，打包产物文件名保持 ZeroOmega-Chrome-Mobile.zip。 */
const { expect } = require('chai');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { parsePo } = require('../build/locales.js');

const ROOT = path.resolve(__dirname, '..');
const EXT = path.join(ROOT, 'src', 'omega-target-chromium-extension');
const LOCALES_SRC = path.join(ROOT, 'src', 'omega-locales');
const BRAND = 'OmegaGeo';
const OLD_BRAND_RE = /ZeroOmega|SwitchyOmega|SwitchOmega/;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));
const LOCALE_NAMES = fs.readdirSync(LOCALES_SRC)
  .filter((name) => fs.existsSync(path.join(LOCALES_SRC, name, 'LC_MESSAGES', 'omega-web.po')))
  .sort();

function poMap(locale) {
  const text = fs.readFileSync(path.join(LOCALES_SRC, locale, 'LC_MESSAGES', 'omega-web.po'), 'utf8');
  const map = {};
  for (const entry of parsePo(text)) map[entry.msgid] = entry.msgstr;
  return map;
}

describe('t6 品牌改名 — manifest 与构建配置', () => {
  for (const file of ['manifest-chrome.json', 'manifest-firefox.json']) {
    it(file + '：name / short_name 为 OmegaGeo，版本保持 3.5.3，描述键保留', () => {
      const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'overlay', file), 'utf8'));
      expect(manifest.name, file + ' name').to.equal(BRAND);
      expect(manifest.short_name, file + ' short_name').to.equal(BRAND);
      expect(manifest.version, file + ' version').to.equal('3.5.3');
      expect(manifest.description, file + ' description').to.equal('__MSG_manifest_app_description__');
      expect(manifest.default_locale).to.equal('en');
    });
  }

  it('overlay/manifest.json（旧版占位）name / short_name 同步为新品牌', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'overlay', 'manifest.json'), 'utf8'));
    expect(manifest.name).to.equal(BRAND);
    expect(manifest.short_name).to.equal(BRAND);
    expect(manifest.version).to.equal('3.5.2');
  });

  it('package.json / package-lock.json：名称为 omegageo，描述使用 OmegaGeo 并注明 ZeroOmega 上游', () => {
    const pkg = readJson('package.json');
    expect(pkg.name).to.equal('omegageo');
    expect(pkg.description).to.contain(BRAND);
    expect(pkg.description).to.contain('ZeroOmega');
    expect(pkg.version).to.equal('0.1.0');
    const lock = readJson('package-lock.json');
    expect(lock.name).to.equal(pkg.name);
    expect(lock.packages[''].name).to.equal(pkg.name);
    expect(lock.packages[''].version).to.equal(pkg.version);
  });

  it('构建产物文件名保持不变（package:chrome 仍输出 ZeroOmega-Chrome-Mobile.zip）', () => {
    const pkg = readJson('package.json');
    expect(pkg.scripts['package:chrome']).to.contain('ZeroOmega-Chrome-Mobile.zip');
  });

  it('构建产物 manifest.json（dist / dist-chrome 存在时）name / short_name 为新名', () => {
    for (const dist of ['dist', 'dist-chrome']) {
      const file = path.join(ROOT, dist, 'manifest.json');
      if (!fs.existsSync(file)) continue;
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      expect(manifest.name, dist + ' manifest.name').to.equal(BRAND);
      expect(manifest.short_name, dist + ' manifest.short_name').to.equal(BRAND);
      expect(manifest.version, dist + ' manifest.version').to.equal('3.5.3');
    }
  });
});

describe('t6 品牌改名 — _locales 27 语言', () => {
  it('27 个 PO 源文件的 appNameShort / manifest_app_name 为 OmegaGeo，描述带新品牌', () => {
    expect(LOCALE_NAMES).to.have.length(27);
    for (const locale of LOCALE_NAMES) {
      const map = poMap(locale);
      expect(map.appNameShort, locale + ' appNameShort').to.equal(BRAND);
      expect(map.manifest_app_name, locale + ' manifest_app_name').to.equal(BRAND);
      expect(map.manifest_app_description, locale + ' manifest_app_description').to.be.a('string');
      expect(map.manifest_app_description, locale + ' manifest_app_description').to.contain(BRAND);
      expect(map.manifest_app_description, locale + ' manifest_app_description').to.not.match(OLD_BRAND_RE);
    }
  });

  it('en_US / zh_CN 描述与新品牌一致，选项页 / 弹窗 / 浏览器按钮文案使用新品牌', () => {
    for (const locale of ['en_US', 'zh_CN']) {
      const map = poMap(locale);
      expect(map.manifest_app_description, locale).to.match(/^OmegaGeo — /);
      for (const key of ['options_title', 'popup_title', 'browserAction_titleNormal', 'browserAction_titleWithResult']) {
        expect(map[key], locale + ':' + key).to.be.a('string').and.contain(BRAND);
        expect(map[key], locale + ':' + key).to.not.match(OLD_BRAND_RE);
      }
    }
    expect(poMap('zh_CN').manifest_app_description).to.contain('管理');
    expect(poMap('en_US').manifest_app_description).to.contain('proxies');
  });

  it('全部 PO 用户可见文案中，旧品牌只允许出现在上游版权/出处与 WebDAV 存储目录', () => {
    const allowed = new Set(['about_copyright', 'about_credits', 'options_syncWebdavHelp']);
    for (const locale of LOCALE_NAMES) {
      const map = poMap(locale);
      for (const [key, value] of Object.entries(map)) {
        // URL 里的上游仓库名（github.com/zero-peak/ZeroOmega 等）是出处，不属于产品自称。
        const outsideUrls = value.replace(/https?:\/\/[^\s'"<>]+/g, '');
        if (OLD_BRAND_RE.test(outsideUrls)) {
          expect(allowed.has(key), locale + ':' + key + ' 仍含旧品牌 → ' + outsideUrls.slice(0, 120)).to.equal(true);
        }
      }
    }
  });

  it('上游 GPL 版权与出处文案保留（ZeroOmega / SwitchyOmega 未被删除）', () => {
    for (const locale of LOCALE_NAMES) {
      const map = poMap(locale);
      if (map.about_copyright) expect(map.about_copyright, locale + ' about_copyright').to.match(/ZeroOmega|SwitchyOmega/);
      if (map.about_credits) expect(map.about_credits, locale + ' about_credits').to.match(/ZeroOmega|SwitchyOmega/);
    }
    for (const locale of ['en_US', 'zh_CN', 'ru', 'zh_TW']) {
      const map = poMap(locale);
      expect(map.about_copyright, locale).to.contain('ZeroOmega');
      expect(map.about_credits, locale).to.contain('ZeroOmega');
      expect(map.about_copyright + map.about_credits, locale).to.contain('SwitchyOmega');
      expect(map.about_copyright, locale).to.contain('github.com/');
    }
    // 内部同步目录名（WebDAV 存储路径）不属于品牌，保持不变以兼容已有数据。
    expect(poMap('en_US').options_syncWebdavHelp).to.contain('/zeroomega/');
  });

  it('构建产物 _locales（dist / dist-chrome 存在时）的 appName / manifest_app_name 为 OmegaGeo', () => {
    for (const dist of ['dist', 'dist-chrome']) {
      const dir = path.join(ROOT, dist, '_locales');
      if (!fs.existsSync(dir)) continue;
      const built = fs.readdirSync(dir).filter((name) => fs.existsSync(path.join(dir, name, 'messages.json')));
      expect(built, dist + ' locales').to.include('en');
      expect(built, dist + ' locales').to.include('zh_CN');
      for (const locale of built) {
        const messages = JSON.parse(fs.readFileSync(path.join(dir, locale, 'messages.json'), 'utf8'));
        expect(messages.appNameShort && messages.appNameShort.message, dist + '/' + locale + ' appNameShort').to.equal(BRAND);
        expect(messages.manifest_app_name && messages.manifest_app_name.message, dist + '/' + locale + ' manifest_app_name').to.equal(BRAND);
        expect(messages.manifest_app_description && messages.manifest_app_description.message, dist + '/' + locale + ' desc').to.contain(BRAND);
      }
    }
  });
});

describe('t6 品牌改名 — UI 标题、弹窗与关于页', () => {
  const I18n = require('../ui/i18n.js');
  const optionsDoc = new JSDOM(read('ui/options.html')).window.document;
  const popupDoc = new JSDOM(read('ui/popup.html')).window.document;

  it('i18n 字典：app.title 与 popup_title 在 zh_CN / en 均使用 OmegaGeo', () => {
    for (const locale of I18n.LOCALES) {
      expect(I18n.t('app.title', locale), locale + ' app.title').to.contain(BRAND);
      expect(I18n.t('popup_title', locale), locale + ' popup_title').to.contain(BRAND);
      expect(I18n.t('popup_title', locale), locale + ' popup_title').to.not.match(OLD_BRAND_RE);
    }
    expect(I18n.t('app.title', 'zh_CN')).to.contain('站点代理');
    expect(I18n.t('app.title', 'en')).to.contain('Site Proxy');
  });

  it('i18n 字典全部用户可见值不再含旧品牌（含外部提示与代理不可控提示）', () => {
    for (const locale of I18n.LOCALES) {
      const dict = I18n.getDictionary(locale);
      for (const [key, value] of Object.entries(dict)) {
        expect(String(value), locale + ':' + key).to.not.match(OLD_BRAND_RE);
      }
      for (const key of ['popup_externalHint', 'popup_proxyNotControllable_disabled', 'popup_proxyNotControllable_upgrade',
        'popup_proxyNotControllableDetails', 'popup_proxyNotControllableDetails_upgrade']) {
        expect(I18n.t(key, locale), locale + ':' + key).to.contain(BRAND);
      }
    }
  });

  it('内部命名空间保持不变：i18n 仍挂载 ZeroOmegaI18n / OmegaI18n，options.js / popup.js 仍读取它', () => {
    const i18nSrc = read('ui/i18n.js');
    expect(i18nSrc).to.contain('root.ZeroOmegaI18n = api;');
    expect(i18nSrc).to.contain('root.OmegaI18n = api;');
    expect(read('ui/options.js')).to.contain('window.ZeroOmegaI18n');
    expect(read('ui/popup.js')).to.contain('window.ZeroOmegaI18n');
  });

  it('options.html：title、侧栏品牌 h1、关于页产品名一致为 OmegaGeo', () => {
    const title = optionsDoc.querySelector('title').textContent;
    expect(title).to.contain(BRAND);
    expect(title).to.not.match(OLD_BRAND_RE);
    expect(optionsDoc.querySelector('.brand h1').textContent.trim()).to.equal(BRAND);
    expect(optionsDoc.getElementById('about-brand').textContent.trim()).to.equal(BRAND);
    expect(optionsDoc.getElementById('pane-about').textContent).to.contain(BRAND);
    // 静态回退标题与 i18n 字典中的 app.title 文案语义一致（都带新品牌）。
    expect(title).to.equal(I18n.t('app.title', 'zh_CN'));
  });

  it('关于页保留 GPL-3.0 许可与 ZeroOmega / SwitchyOmega / GeoSpoof 上游出处链接', () => {
    const about = optionsDoc.getElementById('pane-about').textContent;
    expect(about).to.contain('GPL-3.0');
    expect(about).to.contain('ZeroOmega');
    expect(about).to.contain('SwitchyOmega');
    expect(about).to.contain('GeoSpoof');
    expect(optionsDoc.querySelector('#pane-about a[href*="github.com/zero-peak/ZeroOmega"]')).to.not.equal(null);
    expect(optionsDoc.querySelector('#pane-about a[href*="github.com/FelisCatus/SwitchyOmega"]')).to.not.equal(null);
    expect(optionsDoc.querySelector('#pane-about a[href*="github.com/GeoSpoof/geospoof"]')).to.not.equal(null);
    expect(read('LICENSE')).to.contain('GNU GENERAL PUBLIC LICENSE');
  });

  it('popup.html：静态 title / h1 / 外部提示使用 OmegaGeo，且与 i18n 字典一致', () => {
    const title = popupDoc.querySelector('title').textContent;
    expect(title).to.contain(BRAND);
    expect(title).to.not.match(OLD_BRAND_RE);
    expect(popupDoc.querySelector('h1[data-i18n="popup_title"]').textContent).to.contain(BRAND);
    expect(title).to.equal(I18n.t('popup_title', 'zh_CN'));
    const hint = popupDoc.querySelector('[data-i18n="popup_externalHint"]').textContent;
    expect(hint).to.contain(BRAND);
    expect(hint).to.not.match(OLD_BRAND_RE);
    expect(hint).to.equal(I18n.t('popup_externalHint', 'zh_CN'));
  });

  it('popup.js：回退文案与导出日志文件名使用新品牌，内部标识不变', () => {
    const src = read('ui/popup.js');
    expect(src).to.contain("link.download = 'OmegaGeoLog_'");
    expect(src).to.not.contain("'ZeroOmegaLog_'");
    const block = src.match(/var MESSAGES = \{([\s\S]*?)\n  \};/);
    expect(block, '未找到 popup.js MESSAGES').to.be.ok;
    expect(block[1]).to.contain(BRAND);
    expect(block[1]).to.not.match(OLD_BRAND_RE);
    expect(src).to.contain('window.ZeroOmegaPopupKeys');
  });
});

describe('t6 品牌改名 — README 与文档', () => {
  it('README 标题与首段以 OmegaGeo 自称，并保留 ZeroOmega / SwitchyOmega 上游出处与 GPL-3.0', () => {
    const readme = read('README.md');
    const firstLine = readme.split(/\r?\n/)[0];
    expect(firstLine).to.match(/^# OmegaGeo /);
    const intro = readme.split(/\r?\n/).slice(0, 8).join('\n');
    expect(intro).to.contain('**OmegaGeo**');
    expect(intro).to.contain('github.com/zero-peak/ZeroOmega');
    expect(intro).to.contain('SwitchyOmega');
    expect(readme).to.contain('GPL-3.0');
    expect(readme).to.contain('github.com/zero-peak/ZeroOmega');
    expect(readme).to.contain('ZeroOmega-Chrome-Mobile.zip');
  });

  it('DESIGN.md / PLAN.md 产品自称使用 OmegaGeo，并注明基于 ZeroOmega 二创', () => {
    for (const file of ['DESIGN.md', 'PLAN.md']) {
      const firstLine = read(file).split(/\r?\n/)[0];
      expect(firstLine, file).to.contain(BRAND);
      expect(firstLine, file).to.contain('ZeroOmega');
    }
  });
});
