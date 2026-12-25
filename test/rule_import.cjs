'use strict';
// t4 / A0 — Auto-Switch (SwitchProfile) rule-set import/export:
//   ui/rule-import.js  : pure UMD parser/exporter (Switchy / AutoProxy / Omega JSON)
//   options.coffee     : importSwitchRules / exportSwitchRules (atomic write, skip mode,
//                        target validation, revision bump, PAC recalculation)
const { expect } = require('chai');
const RuleImport = require('../ui/rule-import.js');
const Options = require('../src/omega-target/src/options');
const Storage = require('../src/omega-target/src/storage');
const Log = require('../src/omega-target/src/log');
const OmegaPac = require('omega-pac');

const getError = async (fn) => {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  return null;
};

const baseOptions = () => ({
  '+direct': { name: 'direct', profileType: 'DirectProfile', builtin: true },
  '+system': { name: 'system', profileType: 'SystemProfile', builtin: true },
  '+mine': {
    name: 'mine', profileType: 'FixedProfile', color: '#7fb2f0',
    fallbackProxy: { scheme: 'http', host: '1.2.3.4', port: 8080 },
    bypassList: []
  },
  '+other': {
    name: 'other', profileType: 'FixedProfile', color: '#f0b27f',
    fallbackProxy: { scheme: 'http', host: '2.2.2.2', port: 8080 },
    bypassList: []
  },
  '+proxy b': {
    name: 'proxy b', profileType: 'FixedProfile', color: '#7ff0b2',
    fallbackProxy: { scheme: 'socks5', host: '3.3.3.3', port: 1080 },
    bypassList: []
  },
  '+auto switch': {
    name: 'auto switch', profileType: 'SwitchProfile', color: '#99dd99',
    rules: [
      { condition: { conditionType: 'HostWildcardCondition', pattern: '*.example.com' }, profileName: 'mine' }
    ],
    defaultProfileName: 'direct'
  },
  '+copy': {
    name: 'copy', profileType: 'SwitchProfile', color: '#dddddd',
    rules: [], defaultProfileName: 'direct'
  },
  '+virt': {
    name: 'virt', profileType: 'VirtualProfile', color: '#123456',
    defaultProfileName: 'mine', rules: []
  },
  '+rules': {
    name: 'rules', profileType: 'RuleListProfile', format: 'Switchy',
    defaultProfileName: 'direct', matchProfileName: 'direct', ruleList: '*.a.com\n'
  },
  siteProxyRules: []
});

const newOptions = (extra) => {
  const opts = new Options(new Storage(), new Storage(), Log);
  opts._options = Object.assign(baseOptions(), extra || {});
  opts.proxyImpl = { applyProfile: () => Promise.resolve() };
  return opts;
};

const snapshot = (opts) => JSON.stringify(opts.getAll());

// Normalized rule factory for pure-module tests.
const R = (conditionType, pattern, targetName, note) => ({
  conditionType, pattern, targetName, note: note || ''
});

const ruleFields = (rule) => {
  const out = { conditionType: rule.condition.conditionType, targetName: rule.profileName };
  const c = rule.condition;
  if (c.conditionType === 'IpCondition') {
    out.ip = c.ip; out.prefixLength = c.prefixLength;
  } else if (c.conditionType === 'HostLevelsCondition') {
    out.minValue = c.minValue; out.maxValue = c.maxValue;
  } else if (c.conditionType === 'WeekdayCondition') {
    out.days = c.days;
  } else if (c.conditionType === 'TimeCondition') {
    out.startHour = c.startHour; out.endHour = c.endHour;
  } else if (c.conditionType !== 'TrueCondition' && c.conditionType !== 'FalseCondition') {
    out.pattern = c.pattern;
  }
  if (rule.note) out.note = rule.note;
  return out;
};

/* ======================================================================== */
/* Pure module                                                              */
/* ======================================================================== */

describe('OmegaRuleImport — 格式识别 detectFormat', () => {
  it('识别 Switchy / AutoProxy / Omega JSON 与默认格式', () => {
    expect(RuleImport.detectFormat('[SwitchyOmega Conditions]\n*.a.com')).to.equal('switchy');
    expect(RuleImport.detectFormat('*.example.com +mine\nhost* +direct')).to.equal('switchy');
    expect(RuleImport.detectFormat('[AutoProxy 0.2.9]\n||example.com^')).to.equal('autoproxy');
    expect(RuleImport.detectFormat('@@||example.com^\n||a.com^')).to.equal('autoproxy');
    expect(RuleImport.detectFormat('||example.com^')).to.equal('autoproxy');
    expect(RuleImport.detectFormat('|http://example.com/|')).to.equal('autoproxy');
    expect(RuleImport.detectFormat('[{"pattern":"*.a.com","targetName":"mine"}]')).to.equal('omega');
    expect(RuleImport.detectFormat('{"rules":[]}')).to.equal('omega');
    expect(RuleImport.detectFormat('\uFEFF[SwitchyOmega Conditions]\n*.a.com')).to.equal('switchy');
  });

  it('模块导出常量与限制', () => {
    expect(RuleImport.MAX_RULES).to.equal(5000);
    expect(RuleImport.MAX_LINE_LENGTH).to.equal(2048);
    expect(RuleImport.MAX_TEXT_LENGTH).to.equal(1024 * 1024);
    expect(RuleImport.CONDITION_TYPES).to.have.length(12);
    expect(RuleImport.EXPORT_FORMATS).to.deep.equal(['switchy', 'autoproxy', 'omega']);
    expect(RuleImport.normalizeType('HostRegexCondition')).to.equal('HostRegexCondition');
    expect(RuleImport.normalizeType('regex')).to.equal('HostRegexCondition');
    expect(RuleImport.normalizeType('hostwild')).to.equal('HostWildcardCondition');
    expect(RuleImport.normalizeType('NopeCondition')).to.equal(null);
  });
});

describe('OmegaRuleImport — Switchy 行格式解析', () => {
  it('解析通配符、条件类型前缀、全部 12 种条件与备注', () => {
    const text = [
      '; comment line',
      '# another comment',
      '[SwitchyOmega Conditions]',
      '*.example.com +mine',
      'host* +direct',
      '*.plain.test other',
      '*.quoted.test "proxy b"',
      '*.space-target.test proxy b',
      '.dot.test +mine',
      'onlyhost',
      '* +other',
      'HostWildcardCondition: *.explicit.test +mine',
      'HostWildcard: host2* +proxy b',
      'UrlWildcardCondition: *://*.wild.test/* +proxy b',
      'UrlWildcard: http://short.test/* +mine',
      'HostRegexCondition: ^a\\.test$ +direct',
      'HR: ^b\\.test$ +mine',
      'UrlRegexCondition: ^https://b\\.test/ +direct',
      'URegex: ^https://c\\.test/ +mine',
      'KeywordCondition: track +direct',
      'KW: adword +mine',
      'BypassCondition: localhost +direct',
      'B: <local> +mine',
      'IpCondition: 10.0.0.0/8 +direct',
      'Ip: 192.168.1.0/24 +mine',
      'HostLevelsCondition: 2~4 +direct',
      'Lv: 1~2 +mine',
      'WeekdayCondition: 1,2,3 +direct',
      'WD: 0111110 +mine',
      'TimeCondition: 9~18 +direct',
      'Time: 0~23 +mine',
      'TrueCondition: +direct',
      'True: +mine',
      'FalseCondition: +direct',
      'False: ignored +mine',
      'Disabled: +other'
    ].join('\r\n');
    const parsed = RuleImport.parseRules(text, { defaultTarget: 'direct' });
    expect(parsed.format).to.equal('switchy');
    expect(parsed.errors).to.deep.equal([]);
    expect(parsed.duplicates).to.deep.equal([]);
    const rules = parsed.rules;
    expect(rules.length).to.equal(33);
    expect(rules[0]).to.deep.equal(R('HostWildcardCondition', '*.example.com', 'mine'));
    expect(rules[1]).to.deep.equal(R('HostWildcardCondition', 'host*', 'direct'));
    expect(rules[2]).to.deep.equal(R('HostWildcardCondition', '*.plain.test', 'other'));
    expect(rules[3]).to.deep.equal(R('HostWildcardCondition', '*.quoted.test', 'proxy b'));
    expect(rules[4]).to.deep.equal(R('HostWildcardCondition', '*.space-target.test', 'proxy b'));
    expect(rules[5]).to.deep.equal(R('HostWildcardCondition', '.dot.test', 'mine'));
    expect(rules[6]).to.deep.equal(R('HostWildcardCondition', 'onlyhost', 'direct'));
    expect(rules[7]).to.deep.equal(R('TrueCondition', '', 'other'));
    expect(rules[8]).to.deep.equal(R('HostWildcardCondition', '*.explicit.test', 'mine'));
    expect(rules[9]).to.deep.equal(R('HostWildcardCondition', 'host2*', 'proxy b'));
    expect(rules[10]).to.deep.equal(R('UrlWildcardCondition', '*://*.wild.test/*', 'proxy b'));
    expect(rules[11]).to.deep.equal(R('UrlWildcardCondition', 'http://short.test/*', 'mine'));
    expect(rules[12]).to.deep.equal(R('HostRegexCondition', '^a\\.test$', 'direct'));
    expect(rules[13]).to.deep.equal(R('HostRegexCondition', '^b\\.test$', 'mine'));
    expect(rules[14]).to.deep.equal(R('UrlRegexCondition', '^https://b\\.test/', 'direct'));
    expect(rules[15]).to.deep.equal(R('UrlRegexCondition', '^https://c\\.test/', 'mine'));
    expect(rules[16]).to.deep.equal(R('KeywordCondition', 'track', 'direct'));
    expect(rules[17]).to.deep.equal(R('KeywordCondition', 'adword', 'mine'));
    expect(rules[18]).to.deep.equal(R('BypassCondition', 'localhost', 'direct'));
    expect(rules[19]).to.deep.equal(R('BypassCondition', '<local>', 'mine'));
    expect(rules[20]).to.deep.equal(R('IpCondition', '10.0.0.0/8', 'direct'));
    expect(rules[21]).to.deep.equal(R('IpCondition', '192.168.1.0/24', 'mine'));
    expect(rules[22]).to.deep.equal(R('HostLevelsCondition', '2~4', 'direct'));
    expect(rules[23]).to.deep.equal(R('HostLevelsCondition', '1~2', 'mine'));
    expect(rules[24]).to.deep.equal(R('WeekdayCondition', '1,2,3', 'direct'));
    expect(rules[25]).to.deep.equal(R('WeekdayCondition', '1,2,3,4,5', 'mine'));
    expect(rules[26]).to.deep.equal(R('TimeCondition', '9~18', 'direct'));
    expect(rules[27]).to.deep.equal(R('TimeCondition', '0~23', 'mine'));
    expect(rules[28]).to.deep.equal(R('TrueCondition', '', 'direct'));
    expect(rules[29]).to.deep.equal(R('TrueCondition', '', 'mine'));
    expect(rules[30]).to.deep.equal(R('FalseCondition', '', 'direct'));
    expect(rules[31]).to.deep.equal(R('FalseCondition', '', 'mine'));
    // `Disabled` is a Switchy alias of FalseCondition (whole-profile "disabled" rule).
    expect(rules[32]).to.deep.equal(R('FalseCondition', '', 'other'));
    expect(parsed.stats).to.deep.equal({ total: 33, accepted: 33, skipped: 0, duplicates: 0 });
  });

  it('@note 备注附着到下一条规则，@with result 要求显式结果，! 独占走 defaultTarget', () => {
    const withResult = [
      '[SwitchyOmega Conditions]',
      '@with result',
      '@note first rule note',
      '*.example.com +mine',
      '!*.bypass.test',
      ': !literal.test +direct',
      '*.missing-result.test',
      'host* "proxy b"'
    ].join('\n');
    const p = RuleImport.parseRules(withResult, { defaultTarget: 'direct' });
    expect(p.errors).to.have.length(1);
    expect(p.errors[0]).to.include({ line: 7, reason: 'missing_target', code: 'RULE_INVALID_LINE' });
    expect(p.errors[0].source).to.equal('*.missing-result.test');
    expect(p.rules).to.deep.equal([
      R('HostWildcardCondition', '*.example.com', 'mine', 'first rule note'),
      R('HostWildcardCondition', '*.bypass.test', 'direct'),
      R('HostWildcardCondition', '!literal.test', 'direct'),
      R('HostWildcardCondition', 'host*', 'proxy b')
    ]);
    expect(p.stats).to.include({ total: 5, accepted: 4, skipped: 1 });

    // 没有 @with result 时缺目标列回落到 defaultTarget；@with results 复数同样识别。
    const noResult = [
      '@note attached',
      '*.a.test',
      '@with results',
      '*.b.test +mine',
      '!*.ex.test',
      ': [bracket.test +mine',
      ': ;semicolon.test +direct',
      '@note trailing orphan note (ignored)'
    ].join('\n');
    const q = RuleImport.parseRules(noResult, { defaultTarget: 'other' });
    expect(q.errors).to.deep.equal([]);
    expect(q.rules).to.deep.equal([
      R('HostWildcardCondition', '*.a.test', 'other', 'attached'),
      R('HostWildcardCondition', '*.b.test', 'mine'),
      R('HostWildcardCondition', '*.ex.test', 'other'),
      R('HostWildcardCondition', '[bracket.test', 'mine'),
      R('HostWildcardCondition', ';semicolon.test', 'direct')
    ]);
  });

  it('显式类型含空格模式需用 +目标 后缀或引号；未知类型/缺模式报行号', () => {
    const text = [
      'UrlRegexCondition: ^https://a\\.test/.* b$ +direct',
      'HostRegexCondition: "^a b$" proxy b',
      'NopeCondition: x +mine',
      'HostRegexCondition: +mine',
      '*.ok.test +other'
    ].join('\n');
    const p = RuleImport.parseRules(text, { defaultTarget: 'direct' });
    expect(p.rules).to.deep.equal([
      R('UrlRegexCondition', '^https://a\\.test/.* b$', 'direct'),
      R('HostRegexCondition', '^a b$', 'proxy b'),
      R('HostWildcardCondition', '*.ok.test', 'other')
    ]);
    expect(p.errors.map((e) => ({ line: e.line, reason: e.reason }))).to.deep.equal([
      { line: 3, reason: 'unknown_condition_type' },
      { line: 4, reason: 'missing_pattern' }
    ]);
    expect(p.errors[0].message).to.contain('NopeCondition');
  });

  it('缺少 defaultTarget 且无目标列时报 missing_target；validateRule / validateTarget 回调生效', () => {
    const p = RuleImport.parseRules('*.no-target.test\n*.ok.test +mine\n*.ghost.test +ghost', {
      validateTarget: (name) => name !== 'ghost'
    });
    expect(p.rules).to.deep.equal([R('HostWildcardCondition', '*.ok.test', 'mine')]);
    expect(p.errors.map((e) => ({ line: e.line, reason: e.reason, code: e.code }))).to.deep.equal([
      { line: 1, reason: 'missing_target', code: 'RULE_INVALID_LINE' },
      { line: 3, reason: 'unknown_target', code: 'RULE_UNKNOWN_TARGET' }
    ]);
    const q = RuleImport.parseRules('IpCondition: not-an-ip +mine\n*.a.test +mine', {
      defaultTarget: 'direct',
      validateRule: (rule) => rule.conditionType === 'IpCondition' ? 'IP 条件格式应为 1.2.3.4/24' : null,
      validateTarget: (name) => name === 'mine'
    });
    expect(q.rules).to.deep.equal([R('HostWildcardCondition', '*.a.test', 'mine')]);
    expect(q.errors).to.have.length(1);
    expect(q.errors[0]).to.include({ line: 1, reason: 'invalid_condition', code: 'RULE_INVALID_LINE' });
    expect(q.errors[0].message).to.equal('IP 条件格式应为 1.2.3.4/24');
  });

  it('去重：相同条件+目标只保留首次，备注不参与身份，不同目标保留', () => {
    const text = [
      '@note first',
      '*.dup.test +mine',
      '*.dup.test +mine',
      '*.dup.test +direct',
      '@note different note',
      '*.dup.test +direct',
      '*.other.test +mine'
    ].join('\n');
    const p = RuleImport.parseRules(text, { defaultTarget: 'direct' });
    // 备注不参与去重身份：带不同备注的重复规则被丢弃，保留首次出现（无备注）。
    expect(p.rules).to.deep.equal([
      R('HostWildcardCondition', '*.dup.test', 'mine', 'first'),
      R('HostWildcardCondition', '*.dup.test', 'direct'),
      R('HostWildcardCondition', '*.other.test', 'mine')
    ]);
    expect(p.duplicates).to.have.length(2);
    expect(p.duplicates[0]).to.include({ line: 3, pattern: '*.dup.test', targetName: 'mine' });
    expect(p.duplicates[1]).to.include({ line: 6, pattern: '*.dup.test', targetName: 'direct' });
    expect(p.stats).to.deep.equal({ total: 5, accepted: 3, skipped: 0, duplicates: 2 });
  });

  it('超长行保护：逐行报告 line_too_long 并跳过，其他行继续解析', () => {
    const longLine = 'a'.repeat(40) + ' +mine';
    const text = `*.short.test +mine\n${longLine}\n*.after.test +direct`;
    const p = RuleImport.parseRules(text, { defaultTarget: 'direct', limits: { maxLineLength: 30 } });
    expect(p.rules).to.deep.equal([
      R('HostWildcardCondition', '*.short.test', 'mine'),
      R('HostWildcardCondition', '*.after.test', 'direct')
    ]);
    expect(p.errors).to.have.length(1);
    expect(p.errors[0]).to.include({ line: 2, reason: 'line_too_long', code: 'RULE_INVALID_LINE' });
    expect(p.errors[0].message).to.contain('30');
    expect(p.stats).to.include({ total: 3, accepted: 2, skipped: 1 });
  });

  it('致命错误：空文本、纯注释、非字符串、文本超长、批大小超过上限、格式不支持', () => {
    for (const text of ['', '   \n\t\n', '; only\n# comments', '[SwitchyOmega Conditions]\n']) {
      let err = null;
      try { RuleImport.parseRules(text, { defaultTarget: 'direct' }); } catch (e) { err = e; }
      expect(err, JSON.stringify(text)).to.be.an('error');
      expect(err.code).to.equal('RULE_EMPTY');
      expect(err.name).to.equal('RULE_EMPTY');
    }
    for (const bad of [null, undefined, 42, ['x'], {}]) {
      let err = null;
      try { RuleImport.parseRules(bad, { defaultTarget: 'direct' }); } catch (e) { err = e; }
      expect(err).to.be.an('error');
      expect(err.code).to.equal('RULE_TEXT_INVALID');
    }
    let err = null;
    try {
      RuleImport.parseRules('*.a.test +mine', { defaultTarget: 'direct', limits: { maxTextLength: 5 } });
    } catch (e) { err = e; }
    expect(err.code).to.equal('RULE_TEXT_TOO_LONG');

    err = null;
    try {
      RuleImport.parseRules('*.a.test +mine\n*.b.test +mine\n*.c.test +mine', {
        defaultTarget: 'direct', limits: { maxRules: 2 }
      });
    } catch (e) { err = e; }
    expect(err.code).to.equal('RULE_TOO_MANY');
    expect(err.message).to.contain('第 3 行');
    expect(err.message).to.contain('2');

    err = null;
    try {
      RuleImport.parseRules('*.a.test +mine', { defaultTarget: 'direct', format: 'yaml' });
    } catch (e) { err = e; }
    expect(err.code).to.equal('RULE_UNSUPPORTED_FORMAT');
  });
});

describe('OmegaRuleImport — AutoProxy 解析', () => {
  const lines = [
    '! comment',
    '# hash comment',
    '[AutoProxy 0.2.9]',
    '||example.com^',
    '||*.wild.test^',
    '|http://example.com/path|',
    '|https://prefix.test/',
    '/^https?:\\/\\/regex\\.test\\/.*$/',
    '*.star.test',
    'keyword',
    '@@||exception.test^',
    '||opt.test^$third-party',
    '|http://opt.test/x|$script,domain=a.test',
    '/^http:\\/\\/keep\\$anchor$/',
    '/^http:\\/\\/opt-regex\\/x$/$third-party'
  ];
  it('||domain^ / |url| / 正则 / 关键词 / 裸通配 / @@ 例外 / $ 选项忽略', () => {
    const p = RuleImport.parseRules(lines.join('\n'), { defaultTarget: 'mine' });
    expect(p.format).to.equal('autoproxy');
    expect(p.errors).to.deep.equal([]);
    const rules = p.rules;
    expect(rules).to.deep.equal([
      // @@ exception rules are ordered before normal rules (upstream priority).
      R('HostWildcardCondition', '*.exception.test', 'mine'),
      R('HostWildcardCondition', '*.example.com', 'mine'),
      R('HostWildcardCondition', '*.wild.test', 'mine'),
      R('UrlWildcardCondition', 'http://example.com/path', 'mine'),
      R('UrlWildcardCondition', 'https://prefix.test/*', 'mine'),
      R('UrlRegexCondition', '^https?:\\/\\/regex\\.test\\/.*$', 'mine'),
      R('UrlWildcardCondition', 'http://**.star.test*', 'mine'),
      R('KeywordCondition', 'keyword', 'mine'),
      R('HostWildcardCondition', '*.opt.test', 'mine'),
      R('UrlWildcardCondition', 'http://opt.test/x', 'mine'),
      R('UrlRegexCondition', '^http:\\/\\/keep\\$anchor$', 'mine'),
      R('UrlRegexCondition', '^http:\\/\\/opt-regex\\/x$', 'mine')
    ]);
    expect(p.stats).to.include({ total: 12, accepted: 12, skipped: 0, duplicates: 0 });
  });

  it('缺少 defaultTarget 时每条规则报 missing_target；非法行按行号报告', () => {
    let p = RuleImport.parseRules('||example.com^\n|http://a.test|', {});
    expect(p.rules).to.deep.equal([]);
    expect(p.errors.map((e) => ({ line: e.line, reason: e.reason }))).to.deep.equal([
      { line: 1, reason: 'missing_target' },
      { line: 2, reason: 'missing_target' }
    ]);

    p = RuleImport.parseRules([
      '@@',
      '||',
      '|',
      '//',
      '|http://ok.test|$script',
      '||bad/path^',
      '||bad space^'
    ].join('\n'), { defaultTarget: 'mine' });
    expect(p.rules).to.deep.equal([R('UrlWildcardCondition', 'http://ok.test', 'mine')]);
    expect(p.errors.map((e) => ({ line: e.line, reason: e.reason }))).to.deep.equal([
      { line: 1, reason: 'invalid_condition' },
      { line: 2, reason: 'invalid_condition' },
      { line: 3, reason: 'invalid_condition' },
      { line: 4, reason: 'invalid_condition' },
      { line: 6, reason: 'invalid_condition' },
      { line: 7, reason: 'invalid_condition' }
    ]);
  });

  it('@@ 例外优先去重：重复的例外/普通规则只保留首次（按最终顺序）', () => {
    const p = RuleImport.parseRules([
      '||dup.test^',
      '@@||dup.test^',
      '@@||dup.test^',
      '||other.test^'
    ].join('\n'), { defaultTarget: 'direct' });
    expect(p.rules).to.deep.equal([
      R('HostWildcardCondition', '*.dup.test', 'direct'),
      R('HostWildcardCondition', '*.other.test', 'direct')
    ]);
    // `||dup.test^` (line 1) is a duplicate of the exception rule ordered first.
    expect(p.duplicates).to.have.length(2);
    expect(p.duplicates.map((d) => d.line)).to.deep.equal([3, 1]);
    expect(p.stats).to.deep.equal({ total: 4, accepted: 2, skipped: 0, duplicates: 2 });
  });

  it('AutoProxy 批大小上限与超长行', () => {
    let err = null;
    try {
      RuleImport.parseRules('||a.test^\n||b.test^\n||c.test^', { defaultTarget: 'direct', limits: { maxRules: 2 } });
    } catch (e) { err = e; }
    expect(err.code).to.equal('RULE_TOO_MANY');

    const p = RuleImport.parseRules(`||ok.test^\n||${'x'.repeat(40)}.test^`, {
      defaultTarget: 'direct', limits: { maxLineLength: 25 }
    });
    expect(p.rules).to.deep.equal([R('HostWildcardCondition', '*.ok.test', 'direct')]);
    expect(p.errors).to.have.length(1);
    expect(p.errors[0]).to.include({ line: 2, reason: 'line_too_long' });
  });
});

describe('OmegaRuleImport — Omega JSON 解析', () => {
  it('接受规范规则 / 存储形态 / 链式条件字段 / {rules:[...]}', () => {
    const list = [
      { conditionType: 'HostWildcardCondition', pattern: '*.example.com', targetName: 'mine', note: 'main' },
      { pattern: '*.inferred.test', targetName: 'direct' },
      { condition: { conditionType: 'IpCondition', ip: '10.0.0.0', prefixLength: 8 }, profileName: 'mine', note: 'ip note' },
      { conditionType: 'HostLevelsCondition', minValue: 2, maxValue: 4, targetName: 'direct' },
      { conditionType: 'WeekdayCondition', pattern: '0111110', profileName: 'proxy b' },
      { conditionType: 'TimeCondition', startHour: 9, endHour: 18, target: 'mine' },
      { condition: { conditionType: 'HostWildcardCondition', pattern: 'host*' }, targetName: 'direct' },
      { conditionType: 'TrueCondition', targetName: 'mine' },
      { conditionType: 'FalseCondition', profileName: 'direct' }
    ];
    const p = RuleImport.parseRules(JSON.stringify(list), { defaultTarget: 'direct' });
    expect(p.format).to.equal('omega');
    expect(p.errors).to.deep.equal([]);
    expect(p.rules).to.deep.equal([
      R('HostWildcardCondition', '*.example.com', 'mine', 'main'),
      R('HostWildcardCondition', '*.inferred.test', 'direct'),
      R('IpCondition', '10.0.0.0/8', 'mine', 'ip note'),
      R('HostLevelsCondition', '2~4', 'direct'),
      R('WeekdayCondition', '1,2,3,4,5', 'proxy b'),
      R('TimeCondition', '9~18', 'mine'),
      R('HostWildcardCondition', 'host*', 'direct'),
      R('TrueCondition', '', 'mine'),
      R('FalseCondition', '', 'direct')
    ]);
    expect(p.stats).to.deep.equal({ total: 9, accepted: 9, skipped: 0, duplicates: 0 });

    const wrapped = RuleImport.parseRules(JSON.stringify({ rules: list.slice(0, 2) }), { defaultTarget: 'direct' });
    expect(wrapped.format).to.equal('omega');
    expect(wrapped.rules).to.deep.equal([
      R('HostWildcardCondition', '*.example.com', 'mine', 'main'),
      R('HostWildcardCondition', '*.inferred.test', 'direct')
    ]);
  });

  it('非法 JSON / 非数组结构抛 RULE_INVALID_JSON；非法条目逐项报告（行号=条目序号）', () => {
    for (const text of ['[{bad json', '{"a":1}', '42', '"str"', 'null']) {
      let err = null;
      try { RuleImport.parseRules(text, { defaultTarget: 'direct', format: 'omega' }); } catch (e) { err = e; }
      expect(err, text).to.be.an('error');
      expect(err.code).to.equal('RULE_INVALID_JSON');
      expect(err.name).to.equal('RULE_INVALID_JSON');
    }
    const list = [
      null,
      42,
      [],
      {},
      { conditionType: 'NopeCondition', pattern: 'x', targetName: 'mine' },
      { conditionType: 'HostRegexCondition', pattern: '  ', targetName: 'mine' },
      { conditionType: 'HostRegexCondition', pattern: 123, targetName: 'mine' },
      { conditionType: 'HostRegexCondition', pattern: '^a$', targetName: 'ghost' },
      { conditionType: 'HostRegexCondition', pattern: '^ok$', targetName: 'mine' },
      { conditionType: 'HostRegexCondition', pattern: '^ok$', targetName: 'mine' }
    ];
    const p = RuleImport.parseRules(JSON.stringify(list), {
      defaultTarget: 'direct',
      validateTarget: (name) => name !== 'ghost'
    });
    expect(p.rules).to.deep.equal([R('HostRegexCondition', '^ok$', 'mine')]);
    expect(p.errors.map((e) => ({ line: e.line, reason: e.reason }))).to.deep.equal([
      { line: 1, reason: 'invalid_entry' },
      { line: 2, reason: 'invalid_entry' },
      { line: 3, reason: 'invalid_entry' },
      { line: 4, reason: 'missing_pattern' },
      { line: 5, reason: 'unknown_condition_type' },
      { line: 6, reason: 'missing_pattern' },
      { line: 7, reason: 'invalid_pattern' },
      { line: 8, reason: 'unknown_target' }
    ]);
    expect(p.duplicates).to.have.length(1);
    expect(p.duplicates[0].line).to.equal(10);
    expect(p.stats).to.deep.equal({ total: 10, accepted: 1, skipped: 8, duplicates: 1 });

    let err = null;
    try { RuleImport.parseRules('[]', { defaultTarget: 'direct' }); } catch (e) { err = e; }
    expect(err.code).to.equal('RULE_EMPTY');
    err = null;
    try {
      RuleImport.parseRules('[{"pattern":"a","targetName":"x"},{"pattern":"b","targetName":"x"},{"pattern":"c","targetName":"x"}]', {
        defaultTarget: 'direct', limits: { maxRules: 2 }
      });
    } catch (e) { err = e; }
    expect(err.code).to.equal('RULE_TOO_MANY');
  });

  it('Omega JSON 超长文本与单条非法模式换行保护', () => {
    let err = null;
    try {
      RuleImport.parseRules('[{"pattern":"a","targetName":"mine"}]', {
        defaultTarget: 'direct', limits: { maxTextLength: 10 }
      });
    } catch (e) { err = e; }
    expect(err.code).to.equal('RULE_TEXT_TOO_LONG');

    const p = RuleImport.parseRules(JSON.stringify([
      { conditionType: 'KeywordCondition', pattern: 'bad\nnewline', targetName: 'mine' },
      { conditionType: 'HostWildcardCondition', pattern: '*.ok.test', targetName: 'mine' }
    ]), { defaultTarget: 'direct' });
    expect(p.rules).to.deep.equal([R('HostWildcardCondition', '*.ok.test', 'mine')]);
    expect(p.errors).to.have.length(1);
    expect(p.errors[0]).to.include({ line: 1, reason: 'invalid_pattern' });
  });
});

describe('OmegaRuleImport — 导出与往返', () => {
  const fullRules = () => [
    R('HostWildcardCondition', '*.example.com', 'mine', 'main host rule'),
    R('HostWildcardCondition', 'host*', 'direct'),
    R('HostWildcardCondition', '.dot.test', 'proxy b'),
    R('HostWildcardCondition', '!bang.test', 'direct'),
    R('HostWildcardCondition', '*', 'mine'),
    R('UrlWildcardCondition', '*://*.wild.test/*', 'proxy b'),
    R('HostRegexCondition', '^a\\.test$', 'mine'),
    R('UrlRegexCondition', '^https://b\\.test/.*$', 'direct', 'regex note'),
    R('KeywordCondition', 'track me', 'mine'),
    R('BypassCondition', '<local>', 'direct'),
    R('BypassCondition', 'localhost', 'mine'),
    R('IpCondition', '10.0.0.0/8', 'direct'),
    R('IpCondition', 'fd00::/8', 'mine'),
    R('HostLevelsCondition', '2~4', 'proxy b'),
    R('WeekdayCondition', '1,2,3', 'direct'),
    R('TimeCondition', '9~18', 'mine'),
    R('TrueCondition', '', 'direct'),
    R('FalseCondition', '', 'proxy b', 'never')
  ];

  it('Switchy 导出：全部 12 种条件 + 备注 + 带空格目标名逐项往返', () => {
    const rules = fullRules();
    const exported = RuleImport.exportRules(rules, { format: 'switchy' });
    expect(exported.format).to.equal('switchy');
    expect(exported.errors).to.deep.equal([]);
    expect(exported.skipped).to.equal(0);
    expect(exported.count).to.equal(rules.length);
    expect(exported.text).to.contain('@note main host rule');
    expect(exported.text).to.contain('*.example.com +mine');
    expect(exported.text).to.contain(' +proxy b');
    expect(exported.text).to.contain('* +mine');
    expect(exported.text).to.contain('FalseCondition: +proxy b');
    expect(exported.text.endsWith('\n')).to.equal(true);

    const parsed = RuleImport.parseRules(exported.text, { defaultTarget: 'direct' });
    expect(parsed.format).to.equal('switchy');
    expect(parsed.errors).to.deep.equal([]);
    expect(parsed.rules).to.deep.equal(rules);
    expect(parsed.duplicates).to.deep.equal([]);
  });

  it('Switchy 导出会转义首字符特殊/含空白的模式，HostWildcard 普通模式保持裸写', () => {
    const rules = [
      R('HostWildcardCondition', ';semi.test', 'mine'),
      R('HostWildcardCondition', '#hash.test', 'mine'),
      R('HostWildcardCondition', '@at.test', 'mine'),
      R('HostWildcardCondition', ':colon.test', 'mine'),
      R('HostWildcardCondition', '[bracket.test', 'mine'),
      R('HostWildcardCondition', 'has space.test', 'mine'),
      R('KeywordCondition', ';kw', 'direct')
    ];
    const exported = RuleImport.exportRules(rules, { format: 'switchy' });
    expect(exported.errors).to.deep.equal([]);
    // First char in ';#@![: ' => explicit type (starts with a letter) or ': ' escape.
    expect(exported.text).to.contain('HostWildcardCondition: ;semi.test +mine');
    expect(exported.text).to.contain('HostWildcardCondition: has space.test +mine');
    expect(exported.text).to.contain(': ;kw +direct');
    const parsed = RuleImport.parseRules(exported.text, { defaultTarget: 'direct' });
    expect(parsed.errors).to.deep.equal([]);
    expect(parsed.rules).to.deep.equal(rules);
  });

  it('Omega JSON 导出往返：只含规范字段、可再次导入且顺序一致', () => {
    const rules = fullRules();
    const exported = RuleImport.exportRules(rules, { format: 'omega' });
    expect(exported.errors).to.deep.equal([]);
    expect(exported.count).to.equal(rules.length);
    const json = JSON.parse(exported.text);
    expect(json).to.have.length(rules.length);
    for (const entry of json) {
      expect(Object.keys(entry).every((k) => ['conditionType', 'pattern', 'targetName', 'note'].indexOf(k) >= 0)).to.equal(true);
      expect(entry).to.not.have.property('line');
    }
    expect(json[0]).to.deep.equal({ conditionType: 'HostWildcardCondition', pattern: '*.example.com', targetName: 'mine', note: 'main host rule' });
    expect(json[1]).to.not.have.property('note');
    const parsed = RuleImport.parseRules(exported.text, { defaultTarget: 'direct' });
    expect(parsed.format).to.equal('omega');
    expect(parsed.errors).to.deep.equal([]);
    expect(parsed.rules).to.deep.equal(rules);
    // json / omega-json 别名及大小写
    expect(RuleImport.exportRules(rules.slice(0, 1), { format: 'JSON' }).format).to.equal('omega');
    expect(RuleImport.exportRules(rules.slice(0, 1), { format: 'Switchy' }).format).to.equal('switchy');
  });

  it('AutoProxy 导出：可表达的子集往返一致，不可表达规则计入 skipped/errors', () => {
    const rules = [
      R('HostWildcardCondition', '*.example.com', 'mine'),
      R('HostWildcardCondition', '*.sub.example.org', 'mine'),
      R('UrlWildcardCondition', 'http://example.com/path*', 'mine'),
      R('UrlWildcardCondition', 'https://exact.test/', 'mine'),
      R('UrlRegexCondition', '^https:\\/\\/r\\.test\\/ads$', 'mine'),
      R('KeywordCondition', 'ads', 'mine')
    ];
    const exported = RuleImport.exportRules(rules, { format: 'autoproxy', defaultTarget: 'mine' });
    expect(exported.format).to.equal('autoproxy');
    expect(exported.errors).to.deep.equal([]);
    expect(exported.skipped).to.equal(0);
    expect(exported.count).to.equal(rules.length);
    expect(exported.text).to.equal([
      '||example.com^',
      '||sub.example.org^',
      '|http://example.com/path',
      '|https://exact.test/|',
      '/^https:\\/\\/r\\.test\\/ads$/',
      'ads',
      ''
    ].join('\n'));
    const parsed = RuleImport.parseRules(exported.text, { defaultTarget: 'mine' });
    expect(parsed.format).to.equal('autoproxy');
    expect(parsed.errors).to.deep.equal([]);
    expect(parsed.rules).to.deep.equal(rules);

    const mixed = [
      R('HostWildcardCondition', '*.ok.test', 'mine'),
      R('HostWildcardCondition', '*.other-target.test', 'other'),
      R('HostWildcardCondition', 'host*', 'mine'),
      R('HostRegexCondition', '^a\\.test$', 'mine'),
      R('UrlWildcardCondition', 'http://a.test/*|http://b.test/*', 'mine'),
      R('KeywordCondition', 'ad*word', 'mine'),
      R('KeywordCondition', 'has$dollar', 'mine'),
      R('TrueCondition', '', 'mine'),
      R('IpCondition', '10.0.0.0/8', 'mine')
    ];
    const partial = RuleImport.exportRules(mixed, { format: 'autoproxy', defaultTarget: 'mine' });
    expect(partial.count).to.equal(1);
    expect(partial.text).to.equal('||ok.test^\n');
    expect(partial.skipped).to.equal(mixed.length - 1);
    expect(partial.errors.map((e) => e.reason)).to.deep.equal([
      'non_default_target', 'unsupported_condition', 'unsupported_condition',
      'unsupported_condition', 'unsupported_condition', 'unsupported_condition',
      'unsupported_condition', 'unsupported_condition'
    ]);
    expect(partial.errors.every((e) => e.code === 'RULE_EXPORT_SKIPPED')).to.equal(true);
    expect(partial.errors[0].line).to.equal(2);
    // No defaultTarget at all -> nothing is expressed.
    const none = RuleImport.exportRules(mixed.slice(0, 1), { format: 'autoproxy' });
    expect(none.count).to.equal(0);
    expect(none.text).to.equal('');
    expect(none.errors[0].reason).to.equal('non_default_target');
  });

  it('导出跳过含 " +" 的无法安全表达模式，也接受存储形态规则并转换复合条件', () => {
    const weird = RuleImport.exportRules([
      R('UrlRegexCondition', '^a +b$', 'mine'),
      R('HostWildcardCondition', '*.ok.test', 'mine')
    ], { format: 'switchy' });
    expect(weird.count).to.equal(1);
    expect(weird.skipped).to.equal(1);
    expect(weird.errors[0]).to.include({ line: 1, reason: 'unsupported_pattern', code: 'RULE_EXPORT_SKIPPED' });
    expect(weird.text).to.equal('*.ok.test +mine\n');

    const stored = [
      { condition: { conditionType: 'HostWildcardCondition', pattern: '*.stored.test' }, profileName: 'mine', note: 's' },
      { condition: { conditionType: 'IpCondition', ip: '10.1.0.0', prefixLength: 16 }, profileName: 'direct' },
      { condition: { conditionType: 'HostLevelsCondition', minValue: 1, maxValue: 3 }, profileName: 'direct' },
      { condition: { conditionType: 'WeekdayCondition', days: '0111110' }, profileName: 'mine' },
      { condition: { conditionType: 'TimeCondition', startHour: 8, endHour: 17 }, profileName: 'mine' },
      { condition: { conditionType: 'TrueCondition' }, profileName: 'direct' },
      { condition: { conditionType: 'FalseCondition' }, profileName: 'direct' }
    ];
    const normalized = RuleImport.normalizeStoredRules(stored);
    expect(normalized.errors).to.deep.equal([]);
    expect(normalized.rules).to.deep.equal([
      R('HostWildcardCondition', '*.stored.test', 'mine', 's'),
      R('IpCondition', '10.1.0.0/16', 'direct'),
      R('HostLevelsCondition', '1~3', 'direct'),
      R('WeekdayCondition', '1,2,3,4,5', 'mine'),
      R('TimeCondition', '8~17', 'mine'),
      R('TrueCondition', '', 'direct'),
      R('FalseCondition', '', 'direct')
    ]);
    for (const format of ['switchy', 'omega']) {
      const ex = RuleImport.exportRules(stored, { format });
      expect(ex.errors).to.deep.equal([]);
      expect(ex.count).to.equal(stored.length);
      const back = RuleImport.parseRules(ex.text, { defaultTarget: 'direct' });
      expect(back.errors).to.deep.equal([]);
      expect(back.rules).to.deep.equal(normalized.rules);
    }
    const invalid = RuleImport.normalizeStoredRules([
      { condition: { conditionType: 'HostRegexCondition', pattern: '' }, profileName: 'mine' },
      { condition: { conditionType: 'HostRegexCondition', pattern: 'x' }, profileName: '' },
      { condition: { conditionType: 'NopeCondition', pattern: 'x' }, profileName: 'mine' },
      null
    ]);
    expect(invalid.rules).to.deep.equal([]);
    expect(invalid.errors.map((e) => e.reason)).to.deep.equal([
      'missing_pattern', 'missing_target', 'unknown_condition_type', 'invalid_rule'
    ]);
  });

  it('导出非法参数：非数组、非法格式、逐条非法规则', async () => {
    const e1 = await getError(() => RuleImport.exportRules('not array', { format: 'switchy' }));
    expect(e1.code).to.equal('RULE_INVALID_RULES');
    const e2 = await getError(() => RuleImport.exportRules([], { format: 'yaml' }));
    expect(e2.code).to.equal('RULE_UNSUPPORTED_FORMAT');
    const exported = RuleImport.exportRules([
      { conditionType: 'HostRegexCondition', pattern: 'ok' },
      { conditionType: 'HostRegexCondition', pattern: 'no-target' },
      { conditionType: 'HostRegexCondition', pattern: '', targetName: 'mine' },
      { conditionType: 'Nope', pattern: 'x', targetName: 'mine' },
      'garbage'
    ], { format: 'omega' });
    expect(exported.count).to.equal(0);
    expect(exported.errors.map((e) => e.reason)).to.deep.equal([
      'missing_target', 'missing_target', 'missing_pattern', 'unknown_condition_type', 'invalid_rule'
    ]);
    expect(exported.errors.every((e) => e.code === 'RULE_INVALID_RULE')).to.equal(true);
  });
});

/* ======================================================================== */
/* Options API                                                              */
/* ======================================================================== */

const expectStoredRules = (rules, expected) => {
  expect(rules.map(ruleFields)).to.deep.equal(expected);
};

describe('Options#importSwitchRules — 替换 / 合并 / 三种格式', () => {
  it('Switchy 文本 replace：整批替换规则、备注落库、返回统计、revision 递增', async () => {
    const opts = newOptions();
    await opts.applyProfile('auto switch');
    const beforeRev = opts._options['+auto switch'].revision;
    const beforeSnapshot = snapshot(opts);
    const result = await opts.importSwitchRules('auto switch', {
      text: '*.a.test +mine\nhost* +direct\n@note note for keyword\nKeywordCondition: ads +proxy b\nIpCondition: 10.0.0.0/8 other',
      mode: 'replace'
    });
    expect(result).to.include({ added: 4, skipped: 0, duplicates: 0, mode: 'replace', format: 'switchy', profileName: 'auto switch' });
    expect(result.errors).to.deep.equal([]);
    expect(result.revision).to.be.a('string').and.not.equal(beforeRev);
    expect(OmegaPac.Revision.compare(result.revision, beforeRev)).to.equal(1);
    expectStoredRules(opts._options['+auto switch'].rules, [
      { conditionType: 'HostWildcardCondition', pattern: '*.a.test', targetName: 'mine' },
      { conditionType: 'HostWildcardCondition', pattern: 'host*', targetName: 'direct' },
      { conditionType: 'KeywordCondition', pattern: 'ads', targetName: 'proxy b', note: 'note for keyword' },
      { conditionType: 'IpCondition', ip: '10.0.0.0', prefixLength: 8, targetName: 'other' }
    ]);
    // Old rule *.example.com was replaced (整体替换).
    expect(JSON.stringify(opts._options['+auto switch'].rules)).to.not.contain('*.example.com');
    expect(opts._options['+auto switch'].defaultProfileName).to.equal('direct');
    expect(opts._storage._items['+auto switch'].rules).to.have.length(4);
    expect(opts._storage._items['+auto switch'].revision).to.equal(result.revision);
    expect(snapshot(opts)).to.not.equal(beforeSnapshot);
    // getSwitchProfiles 反映新规则（UI 列表数据源）。
    const summary = opts.getSwitchProfiles().filter((p) => p.name === 'auto switch')[0];
    expect(summary.rules.map((r) => r.pattern)).to.deep.equal(['*.a.test', 'host*', 'ads', '']);
  });

  it('省略 mode 时默认 replace；省略 format 时自动识别三种格式', async () => {
    const opts = newOptions();
    // AutoProxy inferred from @@ / || markers, defaultTarget explicit 'mine'.
    let r = await opts.importSwitchRules('auto switch', {
      text: '||ads.test^\n|http://x.test/path|\n@@||allow.test^\n||opt.test^$third-party',
      defaultTarget: 'mine'
    });
    expect(r).to.include({ added: 4, skipped: 0, duplicates: 0, mode: 'replace', format: 'autoproxy' });
    expectStoredRules(opts._options['+auto switch'].rules, [
      // @@ exception first, all target defaultTarget.
      { conditionType: 'HostWildcardCondition', pattern: '*.allow.test', targetName: 'mine' },
      { conditionType: 'HostWildcardCondition', pattern: '*.ads.test', targetName: 'mine' },
      { conditionType: 'UrlWildcardCondition', pattern: 'http://x.test/path', targetName: 'mine' },
      { conditionType: 'HostWildcardCondition', pattern: '*.opt.test', targetName: 'mine' }
    ]);

    // Omega JSON inferred from leading '['.
    r = await opts.importSwitchRules('auto switch', {
      text: JSON.stringify([
        { conditionType: 'HostWildcardCondition', pattern: '*.json.test', targetName: 'other', note: 'from json' },
        { condition: { conditionType: 'TimeCondition', startHour: 9, endHour: 18 }, profileName: 'direct' }
      ])
    });
    expect(r).to.include({ added: 2, skipped: 0, duplicates: 0, format: 'omega', mode: 'replace' });
    expectStoredRules(opts._options['+auto switch'].rules, [
      { conditionType: 'HostWildcardCondition', pattern: '*.json.test', targetName: 'other', note: 'from json' },
      { conditionType: 'TimeCondition', startHour: 9, endHour: 18, targetName: 'direct' }
    ]);

    // 也接受纯字符串作为 text。
    r = await opts.importSwitchRules('auto switch', '*.str.test +mine');
    expect(r).to.include({ added: 1, format: 'switchy' });
    expectStoredRules(opts._options['+auto switch'].rules, [
      { conditionType: 'HostWildcardCondition', pattern: '*.str.test', targetName: 'mine' }
    ]);
  });

  it('target 回落：显式目标 > opts.defaultTarget > profile.defaultProfileName；显式 defaultTarget 必须存在', async () => {
    const opts = newOptions();
    let r = await opts.importSwitchRules('auto switch', {
      text: '*.fallback.test\n*.explicit.test +other',
      defaultTarget: 'proxy b'
    });
    expect(r.added).to.equal(2);
    expectStoredRules(opts._options['+auto switch'].rules, [
      { conditionType: 'HostWildcardCondition', pattern: '*.fallback.test', targetName: 'proxy b' },
      { conditionType: 'HostWildcardCondition', pattern: '*.explicit.test', targetName: 'other' }
    ]);
    // No defaultTarget option -> profile.defaultProfileName ('direct').
    r = await opts.importSwitchRules('auto switch', { text: '*.default-profile.test' });
    expect(r).to.include({ added: 1, skipped: 0 });
    expectStoredRules(opts._options['+auto switch'].rules, [
      { conditionType: 'HostWildcardCondition', pattern: '*.default-profile.test', targetName: 'direct' }
    ]);

    let err = await getError(() => opts.importSwitchRules('auto switch', {
      text: '*.a.test', defaultTarget: 'ghost'
    }));
    expect(err.code).to.equal('RULE_UNKNOWN_TARGET');
    expect(err.args).to.deep.equal(['ghost']);
    expect(err.message).to.contain('ghost');

    // Fallback profile.defaultProfileName dangling: explicit-target rules still import; fallback-target rule errors.
    const broken = newOptions({
      '+auto switch': {
        name: 'auto switch', profileType: 'SwitchProfile', rules: [], defaultProfileName: 'ghost-default'
      }
    });
    const snap = snapshot(broken);
    err = await getError(() => broken.importSwitchRules('auto switch', { text: '*.a.test +mine\n*.b.test' }));
    expect(err.code).to.equal('RULE_UNKNOWN_TARGET');
    expect(err.errors).to.have.length(1);
    expect(err.errors[0]).to.include({ line: 2, reason: 'unknown_target', target: 'ghost-default' });
    expect(snapshot(broken)).to.equal(snap);
    r = await broken.importSwitchRules('auto switch', { text: '*.a.test +mine' });
    expect(r.added).to.equal(1);
  });

  it('merge：追加新规则、对已有与批内重复去重；全重复时无写入、revision 不变', async () => {
    const opts = newOptions();
    await opts.applyProfile('auto switch');
    const text = [
      '*.example.com +mine',
      '*.b.test +mine',
      '*.b.test +mine',
      '*.c.test +other',
      '*.b.test +direct'
    ].join('\n');
    const rev0 = opts._options['+auto switch'].revision;
    const r = await opts.importSwitchRules('auto switch', { text, mode: 'merge' });
    expect(r).to.include({ added: 3, skipped: 0, duplicates: 2, mode: 'merge' });
    expect(r.errors).to.deep.equal([]);
    expect(OmegaPac.Revision.compare(r.revision, rev0)).to.equal(1);
    expectStoredRules(opts._options['+auto switch'].rules, [
      { conditionType: 'HostWildcardCondition', pattern: '*.example.com', targetName: 'mine' },
      { conditionType: 'HostWildcardCondition', pattern: '*.b.test', targetName: 'mine' },
      { conditionType: 'HostWildcardCondition', pattern: '*.c.test', targetName: 'other' },
      { conditionType: 'HostWildcardCondition', pattern: '*.b.test', targetName: 'direct' }
    ]);

    // Re-importing exactly the same text adds nothing and does not touch storage/revision.
    const rev1 = opts._options['+auto switch'].revision;
    const snap = snapshot(opts);
    const again = await opts.importSwitchRules('auto switch', { text, mode: 'merge' });
    expect(again).to.include({ added: 0, skipped: 0, duplicates: 5, mode: 'merge' });
    expect(again.revision).to.equal(rev1);
    expect(snapshot(opts)).to.equal(snap);
    expect(opts._storage._items['+auto switch'].revision).to.equal(rev1);
  });

  it('merge 与既有复合条件规则比对（Ip/Weekday/Time 等按规范身份去重）', async () => {
    const opts = newOptions();
    await opts.importSwitchRules('auto switch', {
      text: [
        'IpCondition: 10.0.0.0/8 +mine',
        'HostLevelsCondition: 2~4 +direct',
        'WeekdayCondition: 1,2,3 +mine',
        'TimeCondition: 9~18 +other'
      ].join('\n')
    });
    const rev = opts._options['+auto switch'].revision;
    const r = await opts.importSwitchRules('auto switch', {
      mode: 'merge',
      text: JSON.stringify([
        { conditionType: 'IpCondition', pattern: '10.0.0.0/8', targetName: 'mine' },
        { conditionType: 'HostLevelsCondition', pattern: '2~4', targetName: 'direct' },
        { conditionType: 'WeekdayCondition', pattern: '0111000', targetName: 'mine' },
        { conditionType: 'TimeCondition', pattern: '9~18', targetName: 'other' },
        { conditionType: 'TimeCondition', pattern: '10~12', targetName: 'other' }
      ])
    });
    expect(r).to.include({ added: 1, duplicates: 4, skipped: 0, mode: 'merge', format: 'omega' });
    expect(OmegaPac.Revision.compare(r.revision, rev)).to.equal(1);
    expect(opts._options['+auto switch'].rules).to.have.length(5);
    expectStoredRules(opts._options['+auto switch'].rules.slice(4), [
      { conditionType: 'TimeCondition', startHour: 10, endHour: 12, targetName: 'other' }
    ]);
  });
});

describe('Options#importSwitchRules — 严格模式原子拒绝与 skip 模式', () => {
  it('严格模式（默认）：非法行、非法条件、未知类型、未知目标、缺结果均整批拒绝且零写入', async () => {
    const cases = [
      {
        name: '未知条件类型',
        text: '*.a.test +mine\nNopeCondition: x +mine\n',
        code: 'RULE_INVALID_LINE', line: 2, reason: 'unknown_condition_type'
      },
      {
        name: '条件校验失败（Ip 格式）',
        text: '*.a.test +mine\nIpCondition: not-an-ip +mine\n',
        code: 'RULE_INVALID_LINE', line: 2, reason: 'invalid_condition'
      },
      {
        name: '未知目标',
        text: '*.a.test +mine\n*.b.test +ghost\n',
        code: 'RULE_UNKNOWN_TARGET', line: 2, reason: 'unknown_target'
      },
      {
        name: '@with result 缺结果列',
        text: '[SwitchyOmega Conditions]\n@with result\n*.a.test +mine\n*.b.test\n',
        code: 'RULE_INVALID_LINE', line: 4, reason: 'missing_target'
      },
      {
        name: 'JSON 非法条目',
        text: JSON.stringify([
          { conditionType: 'HostWildcardCondition', pattern: '*.a.test', targetName: 'mine' },
          { conditionType: 'HostWildcardCondition', pattern: '*.b.test', targetName: 'ghost' }
        ]),
        code: 'RULE_UNKNOWN_TARGET', line: 2, reason: 'unknown_target'
      }
    ];
    for (const c of cases) {
      const opts = newOptions();
      await opts.applyProfile('auto switch');
      const snap = snapshot(opts);
      const rev = opts._options['+auto switch'].revision;
      const err = await getError(() => opts.importSwitchRules('auto switch', { text: c.text, mode: 'replace' }));
      expect(err, c.name).to.be.an('error');
      expect(err.code, c.name).to.equal(c.code);
      expect(err.name, c.name).to.equal(c.code);
      expect(err.line, c.name).to.equal(c.line);
      expect(err.reason, c.name).to.equal(c.reason);
      expect(err.args, c.name).to.deep.equal([c.line, c.reason]);
      expect(err.message, c.name).to.contain('第 ' + c.line + ' 行');
      expect(err.errors, c.name).to.be.an('array').and.have.length(1);
      expect(err.errors[0], c.name).to.include({ line: c.line, reason: c.reason });
      // Atomic: nothing changed, not even revision / storage.
      expect(snapshot(opts), c.name).to.equal(snap);
      expect(opts._options['+auto switch'].revision, c.name).to.equal(rev);
      expect(opts._options['+auto switch'].rules, c.name).to.have.length(1);
      expect(opts._options['+auto switch'].rules[0].condition.pattern, c.name).to.equal('*.example.com');
      // Storage was never written for this profile by the rejected batch.
      expect(opts._storage._items || {}, c.name).to.not.have.property('+auto switch');
    }
  });

  it('严格模式多错误：message 汇总数量，errors 列出全部行号', async () => {
    const opts = newOptions();
    await opts.applyProfile('auto switch');
    const snap = snapshot(opts);
    const err = await getError(() => opts.importSwitchRules('auto switch', {
      text: '*.ok.test +mine\nNopeCondition: x +mine\n*.bad.test +ghost\nIpCondition: nope +mine\n'
    }));
    expect(err.code).to.equal('RULE_INVALID_LINE');
    expect(err.line).to.equal(2);
    expect(err.errors.map((e) => e.line)).to.deep.equal([2, 3, 4]);
    expect(err.errors.map((e) => e.reason)).to.deep.equal(['unknown_condition_type', 'unknown_target', 'invalid_condition']);
    expect(err.message).to.contain('共 3 处错误');
    expect(snapshot(opts)).to.equal(snap);
  });

  it('skip 模式（strict:false）：跳过非法行并逐行报告，有效行整批写入', async () => {
    const opts = newOptions();
    await opts.applyProfile('auto switch');
    const rev0 = opts._options['+auto switch'].revision;
    const text = [
      '*.ok.test +mine',
      'NopeCondition: x +mine',
      '*.ghost.test +ghost',
      'IpCondition: bad +mine',
      '*.ok.test +mine',
      '@note kept note',
      '*.ok2.test +other'
    ].join('\n');
    const r = await opts.importSwitchRules('auto switch', { text, mode: 'replace', strict: false });
    expect(r).to.include({ added: 2, skipped: 3, duplicates: 1, mode: 'replace', format: 'switchy' });
    expect(r.errors).to.have.length(3);
    expect(r.errors.map((e) => ({ line: e.line, reason: e.reason, code: e.code }))).to.deep.equal([
      { line: 2, reason: 'unknown_condition_type', code: 'RULE_INVALID_LINE' },
      { line: 3, reason: 'unknown_target', code: 'RULE_UNKNOWN_TARGET' },
      { line: 4, reason: 'invalid_condition', code: 'RULE_INVALID_LINE' }
    ]);
    expect(r.errors[1].target).to.equal('ghost');
    expect(OmegaPac.Revision.compare(r.revision, rev0)).to.equal(1);
    expectStoredRules(opts._options['+auto switch'].rules, [
      { conditionType: 'HostWildcardCondition', pattern: '*.ok.test', targetName: 'mine' },
      { conditionType: 'HostWildcardCondition', pattern: '*.ok2.test', targetName: 'other', note: 'kept note' }
    ]);
    expect(opts._storage._items['+auto switch'].rules).to.have.length(2);

    // Alias onInvalid:'skip' behaves the same on merge of a new rule.
    const opts2 = newOptions();
    const r2 = await opts2.importSwitchRules('auto switch', {
      text: '*.ok.test +mine\nNopeCondition: x +mine',
      mode: 'merge',
      onInvalid: 'skip'
    });
    expect(r2).to.include({ added: 1, skipped: 1, duplicates: 0, mode: 'merge' });
    expectStoredRules(opts2._options['+auto switch'].rules.slice(1), [
      { conditionType: 'HostWildcardCondition', pattern: '*.ok.test', targetName: 'mine' }
    ]);
  });

  it('skip 模式全部非法：拒绝 RULE_NO_VALID_RULES，不清空既有规则（原子）', async () => {
    const opts = newOptions();
    const snap = snapshot(opts);
    const rev = opts._options['+auto switch'].revision;
    const err = await getError(() => opts.importSwitchRules('auto switch', {
      text: 'NopeCondition: x +mine\n*.ghost.test +ghost\nIpCondition: bad +mine',
      mode: 'replace', strict: false
    }));
    expect(err.code).to.equal('RULE_NO_VALID_RULES');
    expect(err.errors).to.have.length(3);
    expect(err.message).to.contain('3 处错误');
    expect(snapshot(opts)).to.equal(snap);
    expect(opts._options['+auto switch'].revision).to.equal(rev);
    expect(opts._options['+auto switch'].rules).to.have.length(1);
  });
});

describe('Options#importSwitchRules — 空文本、超限、profile 校验', () => {
  it('空文本 / 纯空白 / 纯注释拒绝 RULE_EMPTY 且零写入', async () => {
    for (const text of ['', '   \n\t', '; only comments\n# nothing']) {
      const opts = newOptions();
      const snap = snapshot(opts);
      const err = await getError(() => opts.importSwitchRules('auto switch', { text }));
      expect(err, JSON.stringify(text)).to.be.an('error');
      expect(err.code).to.equal('RULE_EMPTY');
      expect(err.name).to.equal('RULE_EMPTY');
      expect(snapshot(opts)).to.equal(snap);
    }
  });

  it('批大小上限、超长行（严格/skip）、文本超长、非字符串、非法 mode', async () => {
    let opts = newOptions();
    let snap = snapshot(opts);
    let err = await getError(() => opts.importSwitchRules('auto switch', {
      text: '*.a.test +mine\n*.b.test +mine\n*.c.test +mine',
      limits: { maxRules: 2 }
    }));
    expect(err.code).to.equal('RULE_TOO_MANY');
    expect(snapshot(opts)).to.equal(snap);

    // Overlong line in strict mode rejects whole batch with RULE_LINE_TOO_LONG.
    const longText = `*.a.test +mine\n${'long'.repeat(10)}.test +mine\n`;
    err = await getError(() => opts.importSwitchRules('auto switch', {
      text: longText, limits: { maxLineLength: 15 }
    }));
    expect(err.code).to.equal('RULE_LINE_TOO_LONG');
    expect(err.line).to.equal(2);
    expect(err.reason).to.equal('line_too_long');
    expect(err.errors[0].reason).to.equal('line_too_long');
    expect(snapshot(opts)).to.equal(snap);

    // Overlong line in skip mode is reported and skipped, other rules import.
    const r = await opts.importSwitchRules('auto switch', {
      text: longText, strict: false, limits: { maxLineLength: 15 }
    });
    expect(r).to.include({ added: 1, skipped: 1, duplicates: 0 });
    expect(r.errors[0]).to.include({ line: 2, reason: 'line_too_long' });
    expectStoredRules(opts._options['+auto switch'].rules, [
      { conditionType: 'HostWildcardCondition', pattern: '*.a.test', targetName: 'mine' }
    ]);

    snap = snapshot(opts);
    err = await getError(() => opts.importSwitchRules('auto switch', {
      text: '*.a.test +mine', limits: { maxTextLength: 5 }
    }));
    expect(err.code).to.equal('RULE_TEXT_TOO_LONG');
    expect(snapshot(opts)).to.equal(snap);

    err = await getError(() => opts.importSwitchRules('auto switch', {}));
    expect(err.code).to.equal('RULE_TEXT_INVALID');
    err = await getError(() => opts.importSwitchRules('auto switch', 123));
    expect(err.code).to.equal('RULE_TEXT_INVALID');
    err = await getError(() => opts.importSwitchRules('auto switch', { text: '*.a.test +mine', mode: 'append' }));
    expect(err.code).to.equal('INVALID_IMPORT_MODE');
    expect(err.args).to.deep.equal(['append']);
    err = await getError(() => opts.importSwitchRules('auto switch', { text: '*.a.test +mine', format: 'yaml' }));
    expect(err.code).to.equal('RULE_UNSUPPORTED_FORMAT');
    expect(snapshot(opts)).to.equal(snap);
  });

  it('profile 校验：不存在/固定代理/虚拟代理/规则列表代理均拒绝', async () => {
    const opts = newOptions();
    const snap = snapshot(opts);
    let err = await getError(() => opts.importSwitchRules('ghost', { text: '*.a.test +mine' }));
    expect(err.code).to.equal('UNKNOWN_PROFILE');
    expect(err.args).to.deep.equal(['ghost']);
    expect(err.message).to.contain('ghost');
    for (const name of ['mine', 'virt', 'rules', 'direct']) {
      err = await getError(() => opts.importSwitchRules(name, { text: '*.a.test +mine' }));
      expect(err, name).to.be.an('error');
      expect(err.code, name).to.equal('NOT_SWITCH_PROFILE');
      expect(err.args, name).to.deep.equal([name]);
      err = await getError(() => opts.exportSwitchRules(name));
      expect(err, name).to.be.an('error');
      expect(err.code, name).to.equal('NOT_SWITCH_PROFILE');
    }
    err = await getError(() => opts.exportSwitchRules('ghost'));
    expect(err.code).to.equal('UNKNOWN_PROFILE');
    expect(err.args).to.deep.equal(['ghost']);
    expect(snapshot(opts)).to.equal(snap);
  });

  it('revision 严格递增（同毫秒连续导入）且与既有 addSwitchRule/removeSwitchRule 兼容', async () => {
    const opts = newOptions();
    await opts.applyProfile('auto switch');
    const revisions = [opts._options['+auto switch'].revision];
    for (let i = 0; i < 4; i++) {
      const r = await opts.importSwitchRules('auto switch', { text: `*.r${i}.test +mine`, mode: 'replace' });
      expect(r.added).to.equal(1);
      const prev = revisions[revisions.length - 1];
      expect(OmegaPac.Revision.compare(r.revision, prev), 'iteration ' + i).to.equal(1);
      revisions.push(r.revision);
    }
    expect(new Set(revisions).size).to.equal(revisions.length);
    expect(opts._storage._items['+auto switch'].revision).to.equal(revisions[revisions.length - 1]);

    // Existing CRUD keeps working on imported rules.
    await opts.importSwitchRules('auto switch', { text: '*.first.test +mine\n*.second.test +direct', mode: 'replace' });
    const added = await opts.addSwitchRule('auto switch', 'HostWildcardCondition', '*.extra.test', 'other');
    expect(added.index).to.equal(2);
    expect(opts._options['+auto switch'].rules).to.have.length(3);
    const removed = await opts.removeSwitchRule('auto switch', 0);
    expect(removed).to.equal(true);
    expectStoredRules(opts._options['+auto switch'].rules, [
      { conditionType: 'HostWildcardCondition', pattern: '*.second.test', targetName: 'direct' },
      { conditionType: 'HostWildcardCondition', pattern: '*.extra.test', targetName: 'other' }
    ]);
  });
});

describe('Options#exportSwitchRules — 导出往返与参数校验', () => {
  it('Switchy / OmegaJSON 导出当前规则并在另一 SwitchProfile 往返一致（含备注与复合条件）', async () => {
    const opts = newOptions();
    const text = [
      '*.example.com +mine',
      'host* +direct',
      '@note keep this note',
      'KeywordCondition: track me +proxy b',
      'HostRegexCondition: ^a\\.test$ +mine',
      'UrlRegexCondition: ^https://b\\.test/.*$ +direct',
      'UrlWildcardCondition: *://*.wild.test/* +proxy b',
      'BypassCondition: <local> +direct',
      'IpCondition: 10.0.0.0/8 +other',
      'HostLevelsCondition: 2~4 +mine',
      'WeekdayCondition: 1,2,3 +direct',
      'TimeCondition: 9~18 +proxy b',
      'TrueCondition: +other',
      'FalseCondition: +mine',
      'HostWildcardCondition: * +direct'
    ].join('\n');
    const imported = await opts.importSwitchRules('auto switch', { text, mode: 'replace' });
    expect(imported).to.include({ added: 14 });
    expect(imported.errors).to.deep.equal([]);
    const originalRules = JSON.parse(JSON.stringify(opts._options['+auto switch'].rules));
    const rev = opts._options['+auto switch'].revision;

    // Export must not mutate the source profile.
    const exSwitchy = await opts.exportSwitchRules('auto switch');
    expect(exSwitchy).to.include({ format: 'switchy', count: 14, skipped: 0, profileName: 'auto switch', defaultTarget: 'direct' });
    expect(exSwitchy.errors).to.deep.equal([]);
    // Plain line format (no [SwitchyOmega Conditions] header needed for import).
    expect(exSwitchy.text).to.not.contain('[SwitchyOmega Conditions]');
    expect(exSwitchy.text).to.contain('@note keep this note');
    expect(exSwitchy.text).to.contain(' +proxy b');
    expect(opts._options['+auto switch'].revision).to.equal(rev);
    expect(opts._options['+auto switch'].rules).to.deep.equal(originalRules);

    const round1 = await opts.importSwitchRules('copy', { text: exSwitchy.text, mode: 'replace', defaultTarget: 'direct' });
    expect(round1).to.include({ added: 14, skipped: 0, duplicates: 0, format: 'switchy' });
    expect(opts._options['+copy'].rules).to.deep.equal(originalRules);
    expect(opts._options['+copy'].defaultProfileName).to.equal('direct');

    const exOmega = await opts.exportSwitchRules('auto switch', { format: 'omega' });
    expect(exOmega).to.include({ format: 'omega', count: 14, skipped: 0 });
    const json = JSON.parse(exOmega.text);
    expect(json[0]).to.deep.equal({ conditionType: 'HostWildcardCondition', pattern: '*.example.com', targetName: 'mine' });
    expect(json[2]).to.deep.equal({ conditionType: 'KeywordCondition', pattern: 'track me', targetName: 'proxy b', note: 'keep this note' });
    await opts.importSwitchRules('copy', { text: exOmega.text, mode: 'replace', format: 'json' });
    expect(opts._options['+copy'].rules).to.deep.equal(originalRules);
    // json alias / case-insensitive format names
    expect((await opts.exportSwitchRules('auto switch', { format: 'JSON' })).format).to.equal('omega');
    expect((await opts.exportSwitchRules('auto switch', { format: 'Switchy' })).format).to.equal('switchy');
  });

  it('AutoProxy 导出仅表达目标为 defaultTarget 的规则，其余计入 skipped/errors', async () => {
    const opts = newOptions({
      '+auto switch': {
        name: 'auto switch', profileType: 'SwitchProfile', defaultProfileName: 'mine',
        rules: [
          { condition: { conditionType: 'HostWildcardCondition', pattern: '*.example.com' }, profileName: 'mine' },
          { condition: { conditionType: 'UrlWildcardCondition', pattern: 'http://example.com/path*' }, profileName: 'mine' },
          { condition: { conditionType: 'UrlRegexCondition', pattern: '^https:\\/\\/r\\.test/' }, profileName: 'mine' },
          { condition: { conditionType: 'KeywordCondition', pattern: 'ads' }, profileName: 'mine' },
          { condition: { conditionType: 'HostWildcardCondition', pattern: '*.other.test' }, profileName: 'other' },
          { condition: { conditionType: 'HostRegexCondition', pattern: '^adv\\.test$' }, profileName: 'mine' }
        ]
      }
    });
    const ex = await opts.exportSwitchRules('auto switch', { format: 'autoproxy' });
    expect(ex).to.include({ format: 'autoproxy', count: 4, skipped: 2, defaultTarget: 'mine' });
    expect(ex.errors.map((e) => ({ line: e.line, reason: e.reason }))).to.deep.equal([
      { line: 5, reason: 'non_default_target' },
      { line: 6, reason: 'unsupported_condition' }
    ]);
    expect(ex.text).to.equal([
      '||example.com^',
      '|http://example.com/path',
      '/^https:\\/\\/r\\.test//',
      'ads',
      ''
    ].join('\n'));
    const round = await opts.importSwitchRules('copy', {
      text: ex.text, format: 'autoproxy', mode: 'replace', defaultTarget: 'mine'
    });
    expect(round).to.include({ added: 4, skipped: 0, duplicates: 0, format: 'autoproxy' });
    expectStoredRules(opts._options['+copy'].rules, [
      { conditionType: 'HostWildcardCondition', pattern: '*.example.com', targetName: 'mine' },
      { conditionType: 'UrlWildcardCondition', pattern: 'http://example.com/path*', targetName: 'mine' },
      { conditionType: 'UrlRegexCondition', pattern: '^https:\\/\\/r\\.test/', targetName: 'mine' },
      { conditionType: 'KeywordCondition', pattern: 'ads', targetName: 'mine' }
    ]);
    // defaultTarget falls back to profile.defaultProfileName when omitted.
    const ex2 = await opts.exportSwitchRules('auto switch', { format: 'autoproxy' });
    expect(ex2.defaultTarget).to.equal('mine');
    expect(ex2.count).to.equal(4);
  });

  it('export 参数校验：未知格式、未知 defaultTarget、空规则导出空文本', async () => {
    const opts = newOptions();
    let err = await getError(() => opts.exportSwitchRules('auto switch', { format: 'yaml' }));
    expect(err.code).to.equal('RULE_UNSUPPORTED_FORMAT');
    err = await getError(() => opts.exportSwitchRules('auto switch', { defaultTarget: 'ghost' }));
    expect(err.code).to.equal('RULE_UNKNOWN_TARGET');
    expect(err.args).to.deep.equal(['ghost']);
    const empty = await opts.exportSwitchRules('copy');
    expect(empty).to.include({ format: 'switchy', count: 0, skipped: 0 });
    expect(empty.text).to.equal('');
    expect(empty.errors).to.deep.equal([]);
    const emptyOmega = await opts.exportSwitchRules('copy', { format: 'omega' });
    expect(JSON.parse(emptyOmega.text)).to.deep.equal([]);
    expect(emptyOmega.count).to.equal(0);
    // 既有 exportRuleList 薄封装语义不变（p1_profiles_api.cjs 也覆盖）。
    const legacy = await opts.exportRuleList('auto switch', { withResult: true });
    expect(legacy).to.be.a('string').and.contain('@with result').and.contain('+mine').and.contain('+direct');
  });
});

describe('Options#importSwitchRules — 触发 PAC 重算', () => {
  it('当前 profile 导入后立即重新 applyProfile（proxyImpl 收到更新后的规则对象）', async () => {
    const opts = newOptions();
    const applied = [];
    opts.proxyImpl = {
      applyProfile: (profile, meta, options) => {
        applied.push({ name: profile.name, rules: JSON.parse(JSON.stringify(profile.rules)), options });
        return Promise.resolve();
      }
    };
    await opts.applyProfile('auto switch');
    expect(applied).to.have.length(1);
    const beforeRev = opts._options['+auto switch'].revision;
    await opts.importSwitchRules('auto switch', { text: '*.pac.test +other\nhost* +proxy b', mode: 'replace' });
    expect(applied.length).to.be.at.least(2);
    const last = applied[applied.length - 1];
    expect(last.name).to.equal('auto switch');
    expect(last.rules).to.have.length(2);
    expect(last.rules[0].condition.pattern).to.equal('*.pac.test');
    expect(last.rules[0].profileName).to.equal('other');
    expect(last.rules[1].profileName).to.equal('proxy b');
    expect(OmegaPac.Revision.compare(last.rules === null ? '' : opts._options['+auto switch'].revision, beforeRev)).to.equal(1);

    // Non-current profile not referenced by the current one: import must not re-apply the current profile.
    const beforeCount = applied.length;
    await opts.importSwitchRules('copy', { text: '*.copy.test +mine', mode: 'replace' });
    expect(applied.length).to.equal(beforeCount);
    expect(opts._options['+copy'].rules).to.have.length(1);

    // merge no-op (all duplicates) must not trigger re-apply either.
    const countAfterCopy = applied.length;
    await opts.importSwitchRules('auto switch', { text: '*.pac.test +other', mode: 'merge' });
    expect(applied.length).to.equal(countAfterCopy);
  });

  it('被当前 SwitchProfile 引用的 target 变化同样触发（引用监视）与真实 SettingsProxyImpl PAC 下发', async () => {
    // Use the real Chrome settings proxy implementation to verify the PAC script
    // sent to chrome.proxy.settings is regenerated with the imported rule.
    global.OmegaPac = require('omega-pac');
    const chromeApplied = [];
    global.chrome = {
      runtime: { lastError: null },
      proxy: {
        settings: {
          set: (args, cb) => { chromeApplied.push(args.value); cb(); },
          clear: (args, cb) => { cb(); },
          get: (args, cb) => cb({ value: { mode: 'system' } })
        }
      }
    };
    let impl = null;
    try {
      const SettingsProxyImpl = require('../src/omega-target-chromium-extension/src/module/proxy/proxy_impl_settings.coffee');
      impl = new SettingsProxyImpl({ method() {}, error() {}, warn() {} });
      impl.setProxyAuth = () => Promise.resolve();
      const opts = newOptions();
      opts.proxyImpl = impl;
      await opts.applyProfile('auto switch');
      const revBeforeReal = opts._options['+auto switch'].revision;
      chromeApplied.length = 0;
      const imported = await opts.importSwitchRules('auto switch', { text: '*.pac-real.test +other', mode: 'replace' });
      // _setOptions -> applyProfile(current, update:false) -> chrome.proxy.settings.set
      await new Promise((resolve) => setImmediate(resolve));
      expect(chromeApplied.length).to.be.at.least(1);
      const cfg = chromeApplied[chromeApplied.length - 1];
      expect(cfg.mode).to.equal('pac_script');
      expect(cfg.pacScript).to.be.an('object');
      expect(cfg.pacScript.data).to.be.a('string');
      // Chrome receives the (compressed) PAC referencing the freshly bumped
      // profile revision, proving the PAC was regenerated after the import.
      expect(cfg.pacScript.data).to.contain('auto switch');
      expect(cfg.pacScript.data).to.contain(imported.revision);
      expect(OmegaPac.Revision.compare(imported.revision, revBeforeReal)).to.equal(1);
    } finally {
      delete global.chrome;
      delete global.OmegaPac;
    }
  });
});
