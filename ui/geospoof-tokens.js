'use strict';
/* GeoSpoof E 包（t10）：作用域/每站点位置里「非普通模式」令牌与 Accept-Language 的纯决策。
 *
 * 纯函数，无 I/O、无定时器、无 chrome.* 依赖。UMD 双挂载：
 *   - 浏览器内容脚本由 manifest 在 geospoof-content.js 之前加载 → globalThis.GeoSpoofTokens
 *   - Node 测试/后台 require('./ui/geospoof-tokens.js')
 *
 * 令牌：
 *   geosite:<name>[@<attr>]…   v2fly 站点组（name/attr 仅 [a-z0-9!-]，长度与属性数上限同 options）
 *   list:<https url>           外链域名列表（仅 https、无内嵌凭据、≤2048、扩展名 .txt/.list/.conf/.yaml/.yml）
 * 裸 https 列表地址（路径以列表扩展名结尾）按 list: 处理；其余一律是普通匹配模式（kind:'pattern'）。
 *
 * classifyToken(raw) →
 *   {ok:true, kind:'geosite', token, name, attrs, type:'geosite'}
 *   {ok:true, kind:'list', token:'list:'+href, url, href, link, hostname, pathname, extension}
 *   {ok:false, kind:'geosite'|'list', error, reason}           // 看似令牌但语法/约束不合法
 *   {ok:false, kind:'pattern', error:'NOT_TOKEN', reason}      // 普通匹配模式，交给 compilePattern
 *   {ok:false, kind:'invalid', error, reason}
 * isTokenLike(raw)         → 是否属于 geosite:/list:（或裸列表地址）令牌族（不判断合法性）
 * normalizeToken(raw)      → 规范令牌字符串或 null
 * isKnownToken(raw, known)→ 合法令牌；known（可选）为组名集合/目录时还要求 geosite 组存在
 * groupNameOf(raw)         → geosite 组名或 ''
 * acceptLanguageValue(locale)  → DNR 头值（与既有 custom 规则同形：full,primary;q=0.9）
 * acceptLanguageDecision(cfg)  → {enabled, mode:'match'|'custom'|'off', locale, value}
 */
(function (root) {
  var SITE_GROUP_PREFIX = 'geosite:';
  var LIST_LINK_PREFIX = 'list:';
  var MAX_SITE_GROUP_NAME = 64;
  var MAX_SITE_GROUP_ATTR_LENGTH = 32;
  var MAX_SITE_GROUP_ATTRS = 32;
  var GROUP_CHARSET = /^[a-z0-9!-]+$/;
  var MAX_LINK_LENGTH = 2048;
  var LIST_LINK_EXTENSIONS = ['.txt', '.list', '.conf', '.yaml', '.yml'];
  var BCP47 = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
  var ALL_RESOURCE_TYPES = [
    'main_frame', 'sub_frame', 'xmlhttprequest', 'script', 'stylesheet',
    'image', 'font', 'media', 'other'
  ];

  function fail(kind, error, reason) {
    return { ok: false, kind: kind, error: error, reason: reason };
  }

  function own(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  /* ---------------- geosite:<name>[@<attr>]… ---------------- */

  function parseGeosite(text) {
    /* 组名/属性按规范只含小写；输入大写统一归一（与 options 保存时一致）。 */
    var body = text.slice(SITE_GROUP_PREFIX.length).toLowerCase();
    var parts = body.split('@');
    var name = parts[0];
    if (!name) return fail('geosite', 'EMPTY_GROUP', '站点组名称不能为空');
    if (name.length > MAX_SITE_GROUP_NAME) {
      return fail('geosite', 'NAME_TOO_LONG', '站点组名称过长（最多 ' + MAX_SITE_GROUP_NAME + ' 个字符）');
    }
    if (!GROUP_CHARSET.test(name)) {
      return fail('geosite', 'INVALID_NAME', '站点组名称只能包含小写字母、数字、! 与 -');
    }
    var seen = Object.create(null);
    var attrs = [];
    for (var i = 1; i < parts.length; i++) {
      var attr = parts[i];
      if (!attr) return fail('geosite', 'EMPTY_GROUP', '站点组属性标签不能为空');
      if (attr.length > MAX_SITE_GROUP_ATTR_LENGTH) {
        return fail('geosite', 'ATTR_TOO_LONG', '站点组属性标签过长（最多 ' + MAX_SITE_GROUP_ATTR_LENGTH + ' 个字符）');
      }
      if (!GROUP_CHARSET.test(attr)) {
        return fail('geosite', 'INVALID_ATTR', '站点组属性标签只能包含小写字母、数字、! 与 -');
      }
      if (!seen[attr]) { seen[attr] = true; attrs.push(attr); }
    }
    if (attrs.length > MAX_SITE_GROUP_ATTRS) {
      return fail('geosite', 'TOO_MANY_ATTRS', '站点组属性标签过多（最多 ' + MAX_SITE_GROUP_ATTRS + ' 个）');
    }
    attrs.sort();
    var suffix = '';
    for (var j = 0; j < attrs.length; j++) suffix += '@' + attrs[j];
    var token = SITE_GROUP_PREFIX + name + suffix;
    return { ok: true, kind: 'geosite', type: 'geosite', name: name, attrs: attrs, token: token };
  }

  /* ---------------- list:<https url> / 裸 https 列表地址 ---------------- */

  function looksLikeBareListUrl(text) {
    if (!/^https?:\/\//i.test(text)) return false;
    var pathPart = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[?#]/, 1)[0];
    return /\.(?:txt|list|conf|ya?ml)$/i.test(pathPart);
  }

  function parseListToken(text) {
    if (text.length > MAX_LINK_LENGTH) {
      return fail('list', 'LINK_TOO_LONG', '列表链接过长（最多 ' + MAX_LINK_LENGTH + ' 个字符）');
    }
    if (/[\s\u0000-\u001f\u007f]/.test(text)) {
      return fail('list', 'LINK_INVALID', '列表链接不能包含空白或控制字符');
    }
    var body = text;
    var hadPrefix = false;
    if (/^list:/i.test(body)) {
      hadPrefix = true;
      body = body.slice(LIST_LINK_PREFIX.length).trim();
      if (!body) return fail('list', 'LINK_EMPTY', '列表链接不能为空');
    }
    if (body.length > MAX_LINK_LENGTH) {
      return fail('list', 'LINK_TOO_LONG', '列表链接过长（最多 ' + MAX_LINK_LENGTH + ' 个字符）');
    }
    if (!/^https:\/\//i.test(body)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(body)) return fail('list', 'LINK_NOT_HTTPS', '列表链接仅支持 https');
      return fail('list', 'LINK_INVALID', hadPrefix ? 'list: 后应为 https:// 链接' : '列表链接仅支持 https:// 地址');
    }
    if (body.indexOf('\\') >= 0) return fail('list', 'LINK_INVALID', '列表链接格式无效');
    var authority = body.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/, 1)[0];
    if (authority.indexOf('@') >= 0) return fail('list', 'LINK_CREDENTIALS', '列表链接不能包含用户名或密码');
    var parsed;
    try { parsed = new URL(body); } catch (e) { return fail('list', 'LINK_INVALID', '列表链接格式无效'); }
    if (parsed.protocol !== 'https:') return fail('list', 'LINK_NOT_HTTPS', '列表链接仅支持 https');
    if (parsed.username || parsed.password) return fail('list', 'LINK_CREDENTIALS', '列表链接不能包含用户名或密码');
    if (!parsed.hostname) return fail('list', 'LINK_INVALID', '列表链接缺少主机名');
    if (parsed.href.length > MAX_LINK_LENGTH) {
      return fail('list', 'LINK_TOO_LONG', '列表链接过长（最多 ' + MAX_LINK_LENGTH + ' 个字符）');
    }
    var pathname = parsed.pathname || '';
    var lower = pathname.toLowerCase();
    var base = lower.slice(lower.lastIndexOf('/') + 1);
    var ext = '';
    for (var i = 0; i < LIST_LINK_EXTENSIONS.length; i++) {
      var candidate = LIST_LINK_EXTENSIONS[i];
      if (lower.length > candidate.length && lower.slice(-candidate.length) === candidate &&
          base.length > candidate.length) {
        ext = candidate;
        break;
      }
    }
    if (!ext) {
      return fail('list', 'LINK_EXTENSION', '列表链接须指向 ' + LIST_LINK_EXTENSIONS.join(' / ') + ' 文件');
    }
    var link = LIST_LINK_PREFIX + parsed.href;
    return {
      ok: true, kind: 'list', type: 'list', token: link, link: link, url: parsed.href,
      href: parsed.href, hostname: parsed.hostname, host: parsed.host, pathname: parsed.pathname,
      extension: ext
    };
  }

  /* ---------------- 分类 / 查询 ---------------- */

  function classifyToken(raw) {
    if (typeof raw !== 'string') return fail('invalid', 'INVALID_TOKEN', '令牌必须是字符串');
    var text = raw.trim();
    if (!text) return fail('invalid', 'EMPTY_TOKEN', '令牌不能为空');
    if (/^geosite:/i.test(text)) {
      return parseGeosite(SITE_GROUP_PREFIX + text.slice(SITE_GROUP_PREFIX.length));
    }
    if (/^list:/i.test(text)) return parseListToken(text);
    if (looksLikeBareListUrl(text)) return parseListToken(text);
    return fail('pattern', 'NOT_TOKEN', '不是 geosite: 或 list: 令牌');
  }

  function isTokenLike(raw) {
    if (typeof raw !== 'string') return false;
    var text = raw.trim();
    if (!text) return false;
    return /^geosite:/i.test(text) || /^list:/i.test(text) || looksLikeBareListUrl(text);
  }

  function normalizeToken(raw) {
    var r = classifyToken(raw);
    return r.ok === true ? r.token : null;
  }

  function groupNameOf(raw) {
    var r = classifyToken(raw);
    return r.ok === true && r.kind === 'geosite' ? r.name : '';
  }

  function hasKnownGroup(known, name) {
    if (known == null) return true;
    if (typeof known === 'function') {
      try { return known(name) === true; } catch (e) { return false; }
    }
    if (known instanceof Set || (typeof known.has === 'function' && typeof known.add === 'function' && !Array.isArray(known))) {
      try { return known.has(name) === true; } catch (e) { return false; }
    }
    if (Array.isArray(known)) return known.indexOf(name) >= 0;
    if (typeof known === 'object') return own(known, name) === true;
    return false;
  }

  /* isKnownToken(raw) / isKnownToken(raw, knownGroups)：
     - 合法 geosite: 或 list: 视为可被当前匹配器识别的令牌（无目录信息时）；
     - 给出 knownGroups（数组 / Set / 目录 groups 对象 / 谓词）时，geosite 组名必须命中；
     - 普通匹配模式、语法非法令牌一律 false。 */
  function isKnownToken(raw, knownGroups) {
    var r = classifyToken(raw);
    if (r.ok !== true) return false;
    if (r.kind === 'geosite') return hasKnownGroup(knownGroups, r.name);
    return r.kind === 'list';
  }

  /* ---------------- Accept-Language 决策（GEO 5.4 / G6） ---------------- */

  function acceptLanguageValue(locale) {
    var text = typeof locale === 'string' ? locale.trim() : '';
    if (!text || !BCP47.test(text)) return '';
    var primary = text.split('-')[0];
    if (primary && primary !== text) return text + ',' + primary + ';q=0.9';
    return text;
  }

  /* 输入为内容脚本 resolveConfig() 产出的最终 cfg（站点时区/语言与 match 解析已应用）：
     - match 模式：只有成功解析出语言（cfg.localeEnabled === true 且 cfg.locale 非空）才启用；
     - custom 模式：checkbox 开启（localeEnabled）且 locale 非空才启用；
     - off：关闭（后台应移除该 tab 的会话规则/全局规则）。 */
  function acceptLanguageDecision(cfg) {
    cfg = cfg && typeof cfg === 'object' ? cfg : {};
    var mode = cfg.localeMode === 'match' || cfg.localeMode === 'custom' || cfg.localeMode === 'off'
      ? cfg.localeMode : (cfg.localeEnabled === true ? 'custom' : 'off');
    var locale = typeof cfg.locale === 'string' ? cfg.locale.trim() : '';
    var value = acceptLanguageValue(locale);
    var enabled = mode !== 'off' && cfg.localeEnabled === true && value !== '';
    return {
      enabled: enabled,
      mode: enabled ? mode : 'off',
      locale: enabled ? locale : '',
      value: enabled ? value : ''
    };
  }

  /* 生成 DNR modifyHeaders 规则（与后台既有 rule 9001 同形）。
     opts: {id, locale?, value?, tabIds?, priority?, urlFilter?}
     - 无有效 locale/value → null（调用方应移除规则）；
     - 给了 tabIds 时作为会话规则条件，否则默认 urlFilter:'*'。 */
  function buildAcceptLanguageRule(opts) {
    opts = opts && typeof opts === 'object' ? opts : {};
    var value = typeof opts.value === 'string' && opts.value.trim() ? opts.value.trim() : acceptLanguageValue(opts.locale);
    if (!value) return null;
    var condition = { resourceTypes: ALL_RESOURCE_TYPES.slice() };
    if (Array.isArray(opts.tabIds) && opts.tabIds.length) {
      condition.tabIds = opts.tabIds.slice();
      if (typeof opts.urlFilter === 'string' && opts.urlFilter) condition.urlFilter = opts.urlFilter;
    } else {
      condition.urlFilter = typeof opts.urlFilter === 'string' && opts.urlFilter ? opts.urlFilter : '*';
    }
    return {
      id: typeof opts.id === 'number' ? opts.id : 9001,
      priority: typeof opts.priority === 'number' ? opts.priority : 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [{ header: 'accept-language', operation: 'set', value: value }]
      },
      condition: condition
    };
  }

  var api = {
    SITE_GROUP_PREFIX: SITE_GROUP_PREFIX,
    LIST_LINK_PREFIX: LIST_LINK_PREFIX,
    MAX_SITE_GROUP_NAME: MAX_SITE_GROUP_NAME,
    MAX_SITE_GROUP_ATTR_LENGTH: MAX_SITE_GROUP_ATTR_LENGTH,
    MAX_SITE_GROUP_ATTRS: MAX_SITE_GROUP_ATTRS,
    MAX_LINK_LENGTH: MAX_LINK_LENGTH,
    LIST_LINK_EXTENSIONS: LIST_LINK_EXTENSIONS,
    ALL_RESOURCE_TYPES: ALL_RESOURCE_TYPES,
    classifyToken: classifyToken,
    isTokenLike: isTokenLike,
    normalizeToken: normalizeToken,
    groupNameOf: groupNameOf,
    isKnownToken: isKnownToken,
    acceptLanguageValue: acceptLanguageValue,
    acceptLanguageDecision: acceptLanguageDecision,
    buildAcceptLanguageRule: buildAcceptLanguageRule
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && typeof root === 'object') {
    root.GeoSpoofTokens = api;
    root.OmegaGeoSpoofTokens = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
