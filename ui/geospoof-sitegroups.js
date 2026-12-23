'use strict';
/* P2-GEO-02 site groups（v2fly geosite）解析 / 数据构建 / 匹配。
 *
 * 纯函数模块，不发请求、不读写存储、不注册定时器或监听器。
 * 背景下载、缓存（siteGroupData/Catalog/Full/Status）、alarms 刷新与页面求值
 * 由后台任务使用本模块完成；catalog 地址由后台配置决定，本文件不内置任何 CDN。
 *
 * 对外 API（同时挂在 globalThis.GeoSpoofSiteGroups 供 service worker importScripts）：
 *   parseGeositeToken(token)      -> {ok:true,name,attrs,token} | {ok:false,error,reason}
 *   isGeositeToken(token)         -> boolean（语法有效）
 *   buildGroupData(input)         -> {domains,attrs,attrNames,skipped,skippedByType}
 *   buildGroupsData(map)          -> {groups:{name:groupData},skipped,skippedByType}
 *   resolveDomainList(group,attrs)-> string[]（attrs 多标签 AND；空 attrs 取整组）
 *   matchesDomainList(host,list)  -> boolean
 *   matchesSiteGroup(host,group,attrs) -> boolean
 *   compileDomainList(list)       -> 预编译索引（可重复传给 matchesDomainList）
 *
 * 数据表示：`=host` 仅匹配该主机（来自 full:）；裸 `host` 匹配域本身及子域
 * （来自 domain:）。条目可带属性标签（raw 行尾的 `@attr`），构建时同时进入
 * domains 与 attrs[attr]；多标签查询按各标签列表交集解析。
 */
(function (root) {
  var SITE_GROUP_PREFIX = 'geosite:';
  var MAX_SITE_GROUP_NAME = 64;
  var MAX_SITE_GROUP_ATTR_LENGTH = 32;
  var MAX_SITE_GROUP_ATTRS = 32;
  var GROUP_CHARSET = /^[a-z0-9!-]+$/;
  var HOST_MAX_LENGTH = 253;
  var LABEL_MAX_LENGTH = 63;
  var LABEL_PATTERN = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/;

  function fail(code, reason) {
    return { ok: false, error: code, reason: reason };
  }

  /* ======================= token 解析（GEO 3.3.2） ======================= */

  function formatGeositeToken(name, attrs) {
    var suffix = '';
    if (Array.isArray(attrs)) {
      for (var i = 0; i < attrs.length; i++) suffix += '@' + attrs[i];
    }
    return SITE_GROUP_PREFIX + name + suffix;
  }

  /**
   * 解析单个 `geosite:<name>[@<attr>]…` token。
   * 语法：name ≤64 且仅 [a-z0-9!-]；每个 attr 非空、≤32 且同一字符集；
   * 属性去重升序；多于 32 个不同属性拒绝；空标签（geosite:、@、@@）拒绝。
   */
  function parseGeositeToken(token) {
    if (typeof token !== 'string') {
      return fail('INVALID_TOKEN', '站点组 token 必须是字符串');
    }
    var raw = token.trim();
    if (!raw) return fail('EMPTY_GROUP', '站点组 token 不能为空');
    if (raw.slice(0, SITE_GROUP_PREFIX.length) !== SITE_GROUP_PREFIX) {
      return fail('NOT_GEOSITE', '不是以 geosite: 开头的站点组 token');
    }
    var body = raw.slice(SITE_GROUP_PREFIX.length);
    var parts = body.split('@');
    var name = parts[0];
    if (!name) return fail('EMPTY_GROUP', '站点组名称不能为空');
    if (name.length > MAX_SITE_GROUP_NAME) {
      return fail('NAME_TOO_LONG', '站点组名称过长（最多 ' + MAX_SITE_GROUP_NAME + ' 个字符）');
    }
    if (!GROUP_CHARSET.test(name)) {
      return fail('INVALID_NAME', '站点组名称只能包含小写字母、数字、! 与 -');
    }

    var seen = Object.create(null);
    var attrs = [];
    for (var i = 1; i < parts.length; i++) {
      var attr = parts[i];
      if (!attr) return fail('EMPTY_GROUP', '站点组属性标签不能为空');
      if (attr.length > MAX_SITE_GROUP_ATTR_LENGTH) {
        return fail('ATTR_TOO_LONG', '站点组属性标签过长（最多 ' + MAX_SITE_GROUP_ATTR_LENGTH + ' 个字符）');
      }
      if (!GROUP_CHARSET.test(attr)) {
        return fail('INVALID_ATTR', '站点组属性标签只能包含小写字母、数字、! 与 -');
      }
      if (!seen[attr]) {
        seen[attr] = true;
        attrs.push(attr);
      }
    }
    if (attrs.length > MAX_SITE_GROUP_ATTRS) {
      return fail('TOO_MANY_ATTRS', '站点组属性标签过多（最多 ' + MAX_SITE_GROUP_ATTRS + ' 个）');
    }
    attrs.sort();
    return {
      ok: true,
      type: 'geosite',
      name: name,
      attrs: attrs,
      token: formatGeositeToken(name, attrs)
    };
  }

  function isGeositeToken(token) {
    return parseGeositeToken(token).ok === true;
  }

  /* 解析 token 列表（字符串按空白 / 逗号拆分，或直接给数组）；返回结果数组，顺序一致。 */
  function parseGeositeTokens(input) {
    var items;
    if (Array.isArray(input)) items = input;
    else if (typeof input === 'string') items = input.split(/[\s,]+/).filter(function (s) { return s.length > 0; });
    else return [];
    var out = [];
    for (var i = 0; i < items.length; i++) out.push(parseGeositeToken(items[i]));
    return out;
  }

  /* ======================= 主机名归一 ======================= */

  /* 返回归一后的 ASCII 小写主机名；非法返回空串。可识别 Unicode（转 punycode）。 */
  function normalizeHost(raw) {
    if (typeof raw !== 'string') return '';
    var host = raw.trim();
    if (!host) return '';
    if (/[\s\/?#@]/.test(host)) return '';
    if (host.indexOf('://') >= 0) return '';
    host = host.replace(/\.+$/, '');
    if (!host) return '';
    host = host.toLowerCase();
    if (/[^\x00-\x7f]/.test(host)) {
      try {
        host = new URL('http://' + host + '/').hostname.replace(/\.+$/, '');
      } catch (e) {
        return '';
      }
    }
    if (!host || host.length > HOST_MAX_LENGTH) return '';
    var labels = host.split('.');
    for (var i = 0; i < labels.length; i++) {
      var label = labels[i];
      if (!label.length || label.length > LABEL_MAX_LENGTH) return '';
      if (!LABEL_PATTERN.test(label)) return '';
    }
    return host;
  }

  /* 归一属性标签（raw 数据构建用，允许大写并转小写）；非法返回空串。 */
  function normalizeAttr(raw) {
    if (typeof raw !== 'string') return '';
    var attr = raw.trim().toLowerCase();
    if (!attr || attr.length > MAX_SITE_GROUP_ATTR_LENGTH) return '';
    if (!GROUP_CHARSET.test(attr)) return '';
    return attr;
  }

  function emptySkipped() {
    return { regexp: 0, keyword: 0, include: 0, invalid: 0, unsupported: 0 };
  }

  function skippedTotal(byType) {
    return byType.regexp + byType.keyword + byType.include + byType.invalid + byType.unsupported;
  }

  /* ======================= 数据构建（GEO 3.3.3） ======================= */

  /**
   * 把一组 geosite 数据（raw v2fly 文本、行数组、预构建字符串 / 对象或已构建组）转成
   * 可匹配的域名列表。
   *
   * raw v2fly 行：`domain:example.com [@attr…]` → `example.com`（域+子域）
   *               `full:www.example.com [@attr…]` → `=www.example.com`（仅该主机）
   *               `regexp:` / `keyword:` 丢弃并计 skipped；`include:` 不在本模块展开，
   *               同样丢弃并计数（catalog 预期已展开 include）。
   * 预构建行：`=host` 精确；`host` / `*.host` / `.host` 域+子域；`*` 任意。
   * 无效行丢弃并计 skippedByType.invalid；注释（# 开头）与空行忽略。
   * 输出 domains 去重升序（`=` 前缀按 ASCII 排在裸域名之前），attrs 为
   * 属性 → 含该属性条目的域名列表（各列表同样去重升序）。
   */
  function buildGroupData(input) {
    var domains = new Set();
    var attrSets = Object.create(null);
    var byType = emptySkipped();

    function addPattern(pattern, attrs) {
      if (!pattern) return;
      domains.add(pattern);
      if (attrs && attrs.length) {
        for (var i = 0; i < attrs.length; i++) {
          var key = attrs[i];
          if (!attrSets[key]) attrSets[key] = new Set();
          attrSets[key].add(pattern);
        }
      }
    }

    function parseTags(rawTokens, initial) {
      var seen = Object.create(null);
      var list = [];
      var i, j;
      for (i = 0; i < initial.length; i++) {
        var a = normalizeAttr(initial[i]);
        if (!a) return null;
        if (!seen[a]) { seen[a] = true; list.push(a); }
      }
      for (i = 0; i < rawTokens.length; i++) {
        var tok = rawTokens[i];
        if (!tok) continue;
        if (tok.charAt(0) !== '@') return null;
        var subs = tok.split('@');
        for (j = 1; j < subs.length; j++) {
          if (!subs[j]) return null;
          var norm = normalizeAttr(subs[j]);
          if (!norm) return null;
          if (!seen[norm]) { seen[norm] = true; list.push(norm); }
        }
      }
      if (list.length > MAX_SITE_GROUP_ATTRS) return null;
      list.sort();
      return list;
    }

    function addLine(line) {
      if (typeof line !== 'string') { byType.invalid++; return; }
      var trimmed = line.trim();
      if (!trimmed || trimmed.charAt(0) === '#') return;

      var tokens = trimmed.split(/\s+/);
      var head = tokens[0];
      var rest = tokens.slice(1);
      var headParts = head.split('@');
      var rule = headParts[0];
      var inlineAttrs = headParts.slice(1);

      /* 已知要丢弃的规则族：即使后面还有模式文本也按规则类型计数。 */
      if (rule.indexOf('regexp:') === 0) { byType.regexp++; return; }
      if (rule.indexOf('keyword:') === 0) { byType.keyword++; return; }
      if (rule.indexOf('include:') === 0) { byType.include++; return; }

      var kind = null;
      var value = '';
      if (rule.indexOf('domain:') === 0) {
        kind = 'domain';
        value = rule.slice('domain:'.length);
      } else if (rule.indexOf('full:') === 0) {
        kind = 'full';
        value = rule.slice('full:'.length);
      } else if (rule.charAt(0) === '=') {
        kind = 'full';
        value = rule.slice(1);
      } else if (rule.indexOf(':') >= 0) {
        /* 未知/不支持的规则类型（如 future 扩展字段）。 */
        byType.unsupported++;
        return;
      } else {
        kind = 'domain';
        value = rule;
        if (value === '*') {
          var anyAttrs = parseTags(rest, inlineAttrs);
          if (!anyAttrs) { byType.invalid++; return; }
          addPattern('*', anyAttrs);
          return;
        }
      }

      if (!value) { byType.invalid++; return; }
      var attrs = parseTags(rest, inlineAttrs);
      if (!attrs) { byType.invalid++; return; }

      value = value.replace(/^(\*\.|\.)/, '');
      var host = normalizeHost(value);
      if (!host) { byType.invalid++; return; }
      addPattern(kind === 'full' ? '=' + host : host, attrs);
    }

    function addStructured(entry) {
      if (entry == null) return;
      if (typeof entry === 'string') { addLine(entry); return; }
      if (typeof entry !== 'object') { byType.invalid++; return; }
      var attrs = entry.attrs;
      if (typeof attrs === 'string') attrs = attrs.split(/[\s@,]+/).filter(function (s) { return s.length > 0; });
      if (!Array.isArray(attrs)) attrs = [];
      var suffix = '';
      for (var i = 0; i < attrs.length; i++) suffix += ' @' + attrs[i];
      if (typeof entry.pattern === 'string') { addLine(entry.pattern + suffix); return; }
      if (typeof entry.domain === 'string') { addLine('domain:' + entry.domain + suffix); return; }
      if (typeof entry.full === 'string') { addLine('full:' + entry.full + suffix); return; }
      if (typeof entry.value === 'string') {
        var rule = entry.rule || entry.type || entry.kind || '';
        if (typeof rule === 'string' && rule) { addLine(rule + ':' + entry.value + suffix); return; }
      }
      byType.invalid++;
    }

    function addAlreadyBuilt(obj) {
      var i;
      if (Array.isArray(obj.domains)) {
        for (i = 0; i < obj.domains.length; i++) addLine(obj.domains[i]);
      } else if (Array.isArray(obj.list)) {
        for (i = 0; i < obj.list.length; i++) addLine(obj.list[i]);
      }
      if (obj.attrs && typeof obj.attrs === 'object' && !Array.isArray(obj.attrs)) {
        var attrNames = Object.keys(obj.attrs);
        for (var a = 0; a < attrNames.length; a++) {
          var list = obj.attrs[attrNames[a]];
          if (!Array.isArray(list)) continue;
          for (i = 0; i < list.length; i++) addLine(list[i] + ' @' + attrNames[a]);
        }
      }
    }

    if (typeof input === 'string') {
      var lines = input.split(/\r?\n/);
      for (var i = 0; i < lines.length; i++) addLine(lines[i]);
    } else if (Array.isArray(input)) {
      for (var j = 0; j < input.length; j++) addStructured(input[j]);
    } else if (input && typeof input === 'object') {
      if (typeof input.text === 'string') {
        var textLines = input.text.split(/\r?\n/);
        for (var k = 0; k < textLines.length; k++) addLine(textLines[k]);
      }
      var entries = input.entries || input.rules || input.lines || null;
      if (Array.isArray(entries)) {
        for (var m = 0; m < entries.length; m++) addStructured(entries[m]);
      } else if (Array.isArray(input.domains) || Array.isArray(input.list)) {
        addAlreadyBuilt(input);
      } else if (!input.text && entries == null) {
        byType.invalid++;
      }
    } else if (input != null) {
      byType.invalid++;
    }

    var sortedDomains = Array.from(domains).sort();
    var attrNames = Object.keys(attrSets).sort();
    var attrsOut = {};
    for (var a = 0; a < attrNames.length; a++) {
      attrsOut[attrNames[a]] = Array.from(attrSets[attrNames[a]]).sort();
    }
    return {
      domains: sortedDomains,
      attrs: attrsOut,
      attrNames: attrNames,
      skipped: skippedTotal(byType),
      skippedByType: byType
    };
  }

  /**
   * 构建整个目录：groupsMap 为 {groupName: raw input}。
   * 返回 {groups:{name:groupData}, skipped, skippedByType}。
   */
  function buildGroupsData(groupsMap) {
    var out = {};
    var totalByType = emptySkipped();
    if (groupsMap && typeof groupsMap === 'object' && !Array.isArray(groupsMap)) {
      var names = Object.keys(groupsMap);
      for (var i = 0; i < names.length; i++) {
        var data = buildGroupData(groupsMap[names[i]]);
        out[names[i]] = data;
        var t = data.skippedByType;
        totalByType.regexp += t.regexp;
        totalByType.keyword += t.keyword;
        totalByType.include += t.include;
        totalByType.invalid += t.invalid;
        totalByType.unsupported += t.unsupported;
      }
    }
    return { groups: out, skipped: skippedTotal(totalByType), skippedByType: totalByType };
  }

  /* ======================= 属性筛选 / 匹配（GEO 3.3.7） ======================= */

  function normalizeAttrFilter(attrs) {
    var raw;
    if (attrs == null) return [];
    if (Array.isArray(attrs)) raw = attrs;
    else if (typeof attrs === 'string') {
      raw = attrs.split(/[@\s,]+/).filter(function (s) { return s.length > 0; });
    } else return [];
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      if (typeof raw[i] !== 'string') continue;
      var a = raw[i].trim().toLowerCase();
      if (!a || seen[a]) continue;
      seen[a] = true;
      out.push(a);
    }
    out.sort();
    return out;
  }

  function ensureGroupData(group) {
    if (typeof group === 'string' || Array.isArray(group)) return buildGroupData(group);
    if (group && typeof group === 'object' && Array.isArray(group.domains)) return group;
    return null;
  }

  /**
   * 取某组在指定属性标签下的域名列表。attrs 为空 → 整组 domains；
   * 多标签为 AND：条目必须同时带有全部标签（各 attr 列表的交集）。
   * 缺失组或标签不存在 → []。
   */
  function resolveDomainList(group, attrs) {
    var data = ensureGroupData(group);
    if (!data) return [];
    var filter = normalizeAttrFilter(attrs);
    if (!filter.length) return data.domains.slice();
    var tables = data.attrs || {};
    var result = null;
    for (var i = 0; i < filter.length; i++) {
      var list = tables[filter[i]];
      if (!Array.isArray(list)) return [];
      if (result === null) {
        result = list.slice();
      } else {
        var set = new Set(list);
        result = result.filter(function (pattern) { return set.has(pattern); });
      }
      if (!result.length) return [];
    }
    return result || [];
  }

  /* ======================= 预编译域列表匹配器 ======================= */

  var COMPILED_FLAG = '__geoDomainListCompiled';
  var compiledCache = new WeakMap();

  function compilePatterns(patterns) {
    var exact = new Set();
    var suffix = new Set();
    var any = false;
    if (Array.isArray(patterns)) {
      for (var i = 0; i < patterns.length; i++) {
        var raw = patterns[i];
        if (typeof raw !== 'string') continue;
        var p = raw.trim().toLowerCase();
        if (!p) continue;
        if (p === '*') { any = true; continue; }
        if (p.charAt(0) === '=') {
          var h = normalizeHost(p.slice(1));
          if (h) exact.add(h);
        } else {
          if (p.indexOf('*.') === 0) p = p.slice(2);
          else if (p.charAt(0) === '.') p = p.slice(1);
          var d = normalizeHost(p);
          if (d) suffix.add(d);
        }
      }
    }
    return {
      __geoDomainListCompiled: true,
      exact: exact,
      suffix: suffix,
      any: any,
      size: exact.size + suffix.size
    };
  }

  function getCompiled(list) {
    if (!list) return null;
    if (typeof list === 'object' && list[COMPILED_FLAG] === true) return list;
    var patterns = null;
    if (Array.isArray(list)) patterns = list;
    else if (typeof list === 'object' && Array.isArray(list.domains)) patterns = list.domains;
    else if (typeof list === 'object' && Array.isArray(list.list)) patterns = list.list;
    else if (typeof list === 'object') patterns = Array.from(list);
    else return null;
    var key = list;
    var cached = compiledCache.get(key);
    if (cached) return cached;
    var compiled = compilePatterns(patterns);
    compiledCache.set(key, compiled);
    return compiled;
  }

  function compileDomainList(list) {
    if (list && typeof list === 'object' && list[COMPILED_FLAG] === true) return list;
    return getCompiled(list) || compilePatterns([]);
  }

  function clearDomainListCache() {
    compiledCache = new WeakMap();
  }

  /**
   * hostname 是否命中域名列表。条目：`=host` 仅精确；`host` / `*.host` 域本身及子域；
   * `*` 任意。hostname 与条目均做小写 / 去尾点 / IDN punycode 归一。
   * list 可为字符串数组、已构建组对象（domains）、编译索引或 Set/可迭代。
   */
  function matchesDomainList(hostname, list) {
    var compiled = getCompiled(list);
    if (!compiled) return false;
    var host = normalizeHost(hostname);
    if (!host) return false;
    if (compiled.any) return true;
    if (compiled.exact.has(host)) return true;
    var candidate = host;
    for (;;) {
      if (compiled.suffix.has(candidate)) return true;
      var dot = candidate.indexOf('.');
      if (dot < 0) break;
      candidate = candidate.slice(dot + 1);
    }
    return false;
  }

  /* 便捷：按组 + 可选属性标签（AND）判断 hostname 是否命中。 */
  function matchesSiteGroup(hostname, group, attrs) {
    var list = resolveDomainList(group, attrs);
    if (!list.length) return false;
    return matchesDomainList(hostname, list);
  }

  var api = {
    SITE_GROUP_PREFIX: SITE_GROUP_PREFIX,
    MAX_SITE_GROUP_NAME: MAX_SITE_GROUP_NAME,
    MAX_SITE_GROUP_ATTR_LENGTH: MAX_SITE_GROUP_ATTR_LENGTH,
    MAX_SITE_GROUP_ATTRS: MAX_SITE_GROUP_ATTRS,
    parseGeositeToken: parseGeositeToken,
    parseSiteGroupToken: parseGeositeToken,
    parseToken: parseGeositeToken,
    formatGeositeToken: formatGeositeToken,
    isGeositeToken: isGeositeToken,
    parseGeositeTokens: parseGeositeTokens,
    normalizeHost: normalizeHost,
    buildGroupData: buildGroupData,
    buildSiteGroupData: buildGroupData,
    buildGroup: buildGroupData,
    buildGroupsData: buildGroupsData,
    resolveDomainList: resolveDomainList,
    compileDomainList: compileDomainList,
    clearDomainListCache: clearDomainListCache,
    matchesDomainList: matchesDomainList,
    matchesSiteGroup: matchesSiteGroup
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && typeof root === 'object') {
    root.GeoSpoofSiteGroups = api;
    root.OmegaGeoSpoofSiteGroups = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
