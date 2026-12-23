/* GeoSpoof P2-GEO-03 — list from link: link validation, list format parsers and matcher.
 *
 * Pure, side-effect-free helpers (the only async function performs an explicit
 * fetch when a caller supplies/uses fetch; no storage, timers or cookies).
 * Supported list formats:
 *   - plain:               example.com                 (domain + subdomains)
 *   - v2fly:               domain:example.com, full:www.example.com
 *   - Clash:               DOMAIN-SUFFIX,example.com, DOMAIN,www.example.com
 *   - mihomo:              +.example.com (suffix); bare lines become exact
 *                          whenever the file contains any +. marker
 *   - YAML payload list:   payload:\n  - 'DOMAIN-SUFFIX,example.com'
 * Unsupported entries (regexp/keyword/include/other rules/IP-CIDR/wildcards/
 * invalid hosts) are skipped and counted.
 */
(function (root) {
  'use strict';

  var LIST_LINK_PREFIX = 'list:';
  var MAX_LIST_ENTRIES = 250000;
  var MAX_LINK_BYTES = 10 * 1024 * 1024;
  var MAX_LINK_LENGTH = 2048;
  var MAX_REDIRECTS = 5;
  var FETCH_TIMEOUT_MS = 30000;
  var LIST_LINK_EXTENSIONS = ['.txt', '.list', '.conf', '.yaml', '.yml'];
  var HOST_MAX_LENGTH = 253;
  var LABEL_MAX_LENGTH = 63;
  var LABEL_PATTERN = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/;

  function fail(code, reason) {
    return { ok: false, error: code, code: code, reason: reason };
  }

  function byteLength(value) {
    if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') {
      return Buffer.byteLength(value, 'utf8');
    }
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(value).length;
    }
    return unescape(encodeURIComponent(value)).length;
  }

  /* ---------------------------------------------------------------- links */

  function checkHttpsTarget(raw) {
    var parsed;
    try {
      parsed = new URL(raw);
    } catch (e) {
      return fail('LINK_INVALID', '列表链接格式无效');
    }
    if (parsed.protocol !== 'https:') {
      return fail('LINK_NOT_HTTPS', '列表链接仅支持 https');
    }
    var authority = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/, 1)[0];
    if (parsed.username || parsed.password || authority.indexOf('@') >= 0) {
      return fail('LINK_CREDENTIALS', '列表链接不能包含用户名或密码');
    }
    if (!parsed.hostname) return fail('LINK_INVALID', '列表链接缺少主机名');
    if (parsed.href.length > MAX_LINK_LENGTH) {
      return fail('LINK_TOO_LONG', '列表链接过长（最多 ' + MAX_LINK_LENGTH + ' 个字符）');
    }
    return { ok: true, url: parsed.href, parsed: parsed };
  }

  /* Parse/validate a `list:https://…` or bare `https://…` token.
   * @returns {{ok:true,url,link,token,hostname,pathname,extension}|{ok:false,error,reason}} */
  function parseListLink(raw) {
    if (typeof raw !== 'string') return fail('LINK_EMPTY', '列表链接应为字符串');
    var text = raw.trim();
    if (!text) return fail('LINK_EMPTY', '列表链接不能为空');
    if (text.length > MAX_LINK_LENGTH) {
      return fail('LINK_TOO_LONG', '列表链接过长（最多 ' + MAX_LINK_LENGTH + ' 个字符）');
    }
    if (/[\s\u0000-\u001f\u007f]/.test(text)) {
      return fail('LINK_INVALID', '列表链接不能包含空白或控制字符');
    }
    var body = text;
    var hadPrefix = false;
    if (/^list:/i.test(body)) {
      hadPrefix = true;
      body = body.slice(LIST_LINK_PREFIX.length).trim();
      if (!body) return fail('LINK_EMPTY', '列表链接不能为空');
    }
    if (body.length > MAX_LINK_LENGTH) {
      return fail('LINK_TOO_LONG', '列表链接过长（最多 ' + MAX_LINK_LENGTH + ' 个字符）');
    }
    var hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(body);
    if (!/^https:\/\//i.test(body)) {
      if (hasScheme) return fail('LINK_NOT_HTTPS', '列表链接仅支持 https');
      return fail('LINK_INVALID', hadPrefix ? 'list: 后应为 https:// 链接' : '列表链接仅支持 https:// 地址');
    }
    if (body.indexOf('\\') >= 0) return fail('LINK_INVALID', '列表链接格式无效');
    var checked = checkHttpsTarget(body);
    if (!checked.ok) return checked;
    var parsed = checked.parsed;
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
      return fail('LINK_EXTENSION', '列表链接须指向 ' + LIST_LINK_EXTENSIONS.join(' / ') + ' 文件');
    }
    var link = LIST_LINK_PREFIX + parsed.href;
    return {
      ok: true,
      url: parsed.href,
      href: parsed.href,
      link: link,
      token: link,
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      host: parsed.host,
      pathname: parsed.pathname,
      extension: ext
    };
  }

  function isListLink(raw) {
    return parseListLink(raw).ok === true;
  }

  /* Normalized link for storage; returns null when invalid. */
  function normalizeListLink(raw) {
    var res = parseListLink(raw);
    return res.ok ? res.link : null;
  }

  /* -------------------------------------------------------------- domains */

  function normalizeHost(raw) {
    if (typeof raw !== 'string') return '';
    var text = raw.trim().toLowerCase();
    if (!text || text.length > HOST_MAX_LENGTH) return '';
    if (/[\s\/\\@?#:,%*=+!^$&'\"<>{}|\[\]`~;]/.test(text)) return '';
    if (text.charAt(text.length - 1) === '.') text = text.slice(0, -1);
    if (!text) return '';
    if (/[^\x00-\x7f]/.test(text)) {
      try {
        text = new URL('http://' + text + '/').hostname;
      } catch (e) {
        return '';
      }
      if (text.charAt(text.length - 1) === '.') text = text.slice(0, -1);
    }
    if (!text || text.length > HOST_MAX_LENGTH) return '';
    if (/^\d+$/.test(text)) return '';
    if (/^\d{1,3}(?:\.\d{1,3}){1,3}$/.test(text)) return '';
    var labels = text.split('.');
    for (var i = 0; i < labels.length; i++) {
      var label = labels[i];
      if (!label || label.length > LABEL_MAX_LENGTH) return '';
      if (!LABEL_PATTERN.test(label)) return '';
    }
    return text;
  }

  /* --------------------------------------------------------- YAML payload */

  function stripInlineComment(value) {
    return value.replace(/\s+#.*$/, '').trim();
  }

  function cleanYamlScalar(value) {
    var text = value.trim();
    if (!text) return '';
    var first = text.charAt(0);
    if (first === "'" || first === '"') {
      var quote = first;
      var out = '';
      var i = 1;
      for (; i < text.length; i++) {
        var ch = text.charAt(i);
        if (quote === "'" && ch === "'" && text.charAt(i + 1) === "'") {
          out += "'";
          i++;
          continue;
        }
        if (ch === quote) {
          if (quote === '"') {
            // Let JSON decode standard double-quoted escapes when possible.
            try {
              return JSON.parse(text.slice(0, i + 1));
            } catch (e) {
              return out;
            }
          }
          return out;
        }
        if (quote === '"' && ch === '\\' && i + 1 < text.length) {
          out += text.charAt(i + 1);
          i++;
          continue;
        }
        out += ch;
      }
      return out;
    }
    return stripInlineComment(text);
  }

  function splitFlowItems(inner) {
    var out = [];
    var current = '';
    var quote = '';
    for (var i = 0; i < inner.length; i++) {
      var ch = inner.charAt(i);
      if (quote) {
        current += ch;
        if (ch === quote) {
          if (quote === "'" && inner.charAt(i + 1) === "'") {
            current += "'";
            i++;
            continue;
          }
          quote = '';
        } else if (quote === '"' && ch === '\\' && i + 1 < inner.length) {
          current += inner.charAt(i + 1);
          i++;
        }
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === ',') {
        out.push(cleanYamlScalar(current));
        current = '';
        continue;
      }
      current += ch;
    }
    if (current.trim()) out.push(cleanYamlScalar(current));
    return out;
  }

  function extractYamlPayload(lines) {
    var items = [];
    var found = false;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var match = /^(\s*)payload\s*:\s*(.*)$/.exec(line);
      if (!match) continue;
      found = true;
      var indent = match[1].length;
      var inline = match[2].trim();
      if (inline) {
        if (inline.charAt(0) === '[') {
          var close = inline.lastIndexOf(']');
          if (close > 0) items = items.concat(splitFlowItems(inline.slice(1, close)));
        } else if (inline.charAt(0) !== '#') {
          items.push(cleanYamlScalar(inline));
        }
        continue;
      }
      var j = i + 1;
      for (; j < lines.length; j++) {
        var rawLine = lines[j];
        var trimmed = rawLine.trim();
        if (!trimmed || trimmed.charAt(0) === '#') continue;
        var lineIndent = rawLine.length - rawLine.replace(/^\s+/, '').length;
        var itemMatch = /^-\s*(.*)$/.exec(trimmed);
        if (!itemMatch) break;
        if (lineIndent < indent) break;
        var value = cleanYamlScalar(itemMatch[1]);
        if (value) items.push(value);
      }
      i = j - 1;
    }
    return { found: found, items: items };
  }

  /* ------------------------------------------------------------- parsers */

  function emptySkipped() {
    return { regexp: 0, keyword: 0, include: 0, rule: 0, cidr: 0, wildcard: 0, invalid: 0 };
  }

  function skippedTotal(byType) {
    return byType.regexp + byType.keyword + byType.include + byType.rule +
      byType.cidr + byType.wildcard + byType.invalid;
  }

  var CLASH_RULES = /^(?:DOMAIN|DOMAIN-SUFFIX|DOMAIN-KEYWORD|DOMAIN-REGEX|DOMAIN-WILDCARD|IP-CIDR|IP-CIDR6|IP-ASN|SRC-IP-CIDR|SRC-IP-CIDR6|DEST-PORT|DST-PORT|SRC-PORT|PROCESS-NAME|PROCESS-PATH|GEOIP|GEOSITE|RULE-SET|MATCH|AND|OR|NOT|NETWORK|UID|IN-USER|IN-NAME|FINAL|REL|CLASSICAL|URL-REGEX|USER-AGENT|PROTOCOL)$/;

  function classifyItem(item, mihomo) {
    if (/^regexp:/i.test(item)) return { kind: 'skip', bucket: 'regexp' };
    if (/^keyword:/i.test(item)) return { kind: 'skip', bucket: 'keyword' };
    if (/^include:/i.test(item)) return { kind: 'skip', bucket: 'include' };
    if (/^domain:/i.test(item)) {
      var dh = normalizeHost(item.slice(7).trim());
      if (!dh) return { kind: 'skip', bucket: 'invalid' };
      return { kind: 'entry', host: dh, exact: false, format: 'v2fly' };
    }
    if (/^full:/i.test(item)) {
      var fh = normalizeHost(item.slice(5).trim());
      if (!fh) return { kind: 'skip', bucket: 'invalid' };
      return { kind: 'entry', host: fh, exact: true, format: 'v2fly' };
    }
    if (item.charAt(0) === '+') {
      if (item.slice(0, 2) === '+.') {
        var plusHost = normalizeHost(item.slice(2));
        if (!plusHost) return { kind: 'skip', bucket: 'invalid' };
        return { kind: 'entry', host: plusHost, exact: false, format: 'mihomo' };
      }
      return { kind: 'skip', bucket: 'invalid' };
    }
    var comma = item.indexOf(',');
    if (comma > 0) {
      var head = item.slice(0, comma).trim().toUpperCase();
      if (/^[A-Z][A-Z0-9-]*$/.test(head) && CLASH_RULES.test(head)) {
        if (head === 'DOMAIN' || head === 'DOMAIN-SUFFIX') {
          var value = item.slice(comma + 1).split(',')[0].trim();
          var ch = normalizeHost(value);
          if (!ch) return { kind: 'skip', bucket: 'invalid' };
          return { kind: 'entry', host: ch, exact: head === 'DOMAIN', format: 'clash' };
        }
        if (head === 'DOMAIN-KEYWORD') return { kind: 'skip', bucket: 'keyword' };
        if (head === 'DOMAIN-REGEX' || head === 'URL-REGEX') return { kind: 'skip', bucket: 'regexp' };
        if (head === 'DOMAIN-WILDCARD') return { kind: 'skip', bucket: 'wildcard' };
        if (/^(?:IP-CIDR6?|SRC-IP-CIDR6?|IP-ASN)$/.test(head)) return { kind: 'skip', bucket: 'cidr' };
        return { kind: 'skip', bucket: 'rule' };
      }
      // Unknown comma rule (e.g. lowercase/other rule types): skip as rule.
      if (/^[A-Za-z][A-Za-z0-9-]*$/.test(item.slice(0, comma).trim())) {
        return { kind: 'skip', bucket: 'rule' };
      }
      return { kind: 'skip', bucket: 'invalid' };
    }
    if (item.indexOf(',') >= 0) return { kind: 'skip', bucket: 'invalid' };
    if (item.indexOf('*') >= 0) return { kind: 'skip', bucket: 'wildcard' };
    if (item.indexOf('/') >= 0) {
      if (/^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/.test(item) || /^[0-9a-f:]+\/\d{1,3}$/i.test(item)) {
        return { kind: 'skip', bucket: 'cidr' };
      }
      return { kind: 'skip', bucket: 'invalid' };
    }
    if (item.indexOf(':') >= 0) {
      if (/^[0-9a-f:]+$/i.test(item)) return { kind: 'skip', bucket: 'cidr' };
      return { kind: 'skip', bucket: 'invalid' };
    }
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(item)) return { kind: 'skip', bucket: 'invalid' };
    if (item.charAt(0) === '=') return { kind: 'skip', bucket: 'invalid' };
    var host = normalizeHost(item);
    if (!host) return { kind: 'skip', bucket: 'invalid' };
    return { kind: 'entry', host: host, exact: mihomo, format: mihomo ? 'mihomo' : 'plain' };
  }

  /* Parse a list file (plain / v2fly / Clash / mihomo / YAML payload).
   * @param {String} text
   * @param {{maxEntries?:Number}} options
   * @returns {{ok:Boolean, format, formats, mihomo, entries, count, skipped, skippedByType}} */
  function parseListText(text, options) {
    options = options || {};
    if (typeof text !== 'string') return fail('INVALID_INPUT', '列表内容应为文本');
    var maxEntries = typeof options.maxEntries === 'number' && options.maxEntries >= 0 ?
      Math.floor(options.maxEntries) : MAX_LIST_ENTRIES;
    var bytes = byteLength(text);
    if (bytes > MAX_LINK_BYTES) {
      var tooLarge = fail('TOO_LARGE', '列表文件超过大小上限（' + MAX_LINK_BYTES + ' 字节）');
      tooLarge.bytes = bytes;
      tooLarge.skipped = 0;
      tooLarge.skippedByType = emptySkipped();
      tooLarge.entries = [];
      tooLarge.count = 0;
      return tooLarge;
    }
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    var lines = text.split(/\r\n|\n|\r/);
    var yaml = extractYamlPayload(lines);
    var rawItems = [];
    if (yaml.found) {
      rawItems = yaml.items.slice();
    } else {
      for (var li = 0; li < lines.length; li++) {
        var line = lines[li].trim();
        if (!line || line.charAt(0) === '#' || line.slice(0, 2) === '//') continue;
        line = stripInlineComment(line);
        if (line) rawItems.push(line);
      }
    }
    var mihomo = false;
    for (var mi = 0; mi < rawItems.length; mi++) {
      if (rawItems[mi].slice(0, 2) === '+.' && rawItems[mi].length > 2) {
        mihomo = true;
        break;
      }
    }
    var skippedByType = emptySkipped();
    var seen = Object.create(null);
    var entries = [];
    var validOccurrences = 0;
    var formats = [];
    function markFormat(name) {
      if (formats.indexOf(name) < 0) formats.push(name);
    }
    for (var i = 0; i < rawItems.length; i++) {
      var item = rawItems[i];
      if (typeof item !== 'string') continue;
      item = item.trim();
      if (!item || item.charAt(0) === '#') continue;
      var res = classifyItem(item, mihomo);
      if (res.kind === 'skip') {
        skippedByType[res.bucket] = (skippedByType[res.bucket] || 0) + 1;
        continue;
      }
      validOccurrences++;
      if (validOccurrences > maxEntries) {
        var tooMany = fail('TOO_MANY_ENTRIES', '列表条目超过上限（最多 ' + maxEntries + ' 条）');
        tooMany.count = validOccurrences - 1;
        tooMany.entries = [];
        tooMany.skipped = skippedTotal(skippedByType);
        tooMany.skippedByType = skippedByType;
        tooMany.format = yaml.found ? 'yaml' : (mihomo ? 'mihomo' : 'plain');
        tooMany.formats = formats;
        tooMany.mihomo = mihomo;
        return tooMany;
      }
      markFormat(res.format);
      var pattern = res.exact ? '=' + res.host : res.host;
      if (!seen[pattern]) {
        seen[pattern] = true;
        entries.push(pattern);
      }
    }
    entries.sort();
    if (yaml.found) markFormat('yaml');
    var format;
    if (yaml.found) format = 'yaml';
    else if (mihomo) format = 'mihomo';
    else if (formats.indexOf('clash') >= 0) format = 'clash';
    else if (formats.indexOf('v2fly') >= 0) format = 'v2fly';
    else format = 'plain';
    var skipped = skippedTotal(skippedByType);
    return {
      ok: true,
      format: format,
      formats: formats,
      mihomo: mihomo,
      yaml: yaml.found,
      entries: entries,
      patterns: entries,
      count: entries.length,
      skipped: skipped,
      skippedByType: skippedByType,
      bytes: bytes,
      truncated: false
    };
  }

  /* Accept strings, Buffer/TypedArray/ArrayBuffer and enforce the byte cap. */
  function parseListData(data, options) {
    options = options || {};
    if (typeof data === 'string') return parseListText(data, options);
    var bytes = null;
    var text = '';
    if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) {
      bytes = new Uint8Array(data);
    } else if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(data)) {
      bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    } else {
      return fail('INVALID_INPUT', '列表内容应为文本或字节数据');
    }
    if (bytes.length > MAX_LINK_BYTES) {
      var tooLarge = fail('TOO_LARGE', '列表文件超过大小上限（' + MAX_LINK_BYTES + ' 字节）');
      tooLarge.bytes = bytes.length;
      tooLarge.skipped = 0;
      tooLarge.skippedByType = emptySkipped();
      tooLarge.entries = [];
      tooLarge.count = 0;
      return tooLarge;
    }
    if (typeof TextDecoder !== 'undefined') {
      text = new TextDecoder('utf-8').decode(bytes);
    } else if (typeof Buffer !== 'undefined') {
      text = Buffer.from(bytes).toString('utf8');
    } else {
      return fail('INVALID_INPUT', '无法解码列表内容');
    }
    return parseListText(text, options);
  }

  /* -------------------------------------------------------------- download */

  function headerValue(headers, name) {
    if (!headers) return '';
    if (typeof headers.get === 'function') return headers.get(name) || '';
    var lower = name.toLowerCase();
    for (var key in headers) {
      if (Object.prototype.hasOwnProperty.call(headers, key) && key.toLowerCase() === lower) {
        return String(headers[key]);
      }
    }
    return '';
  }

  function readBody(res, maxBytes) {
    function checkLength(length) {
      return length > maxBytes ? null : length;
    }
    if (res && res.body && typeof res.body.getReader === 'function') {
      var reader = res.body.getReader();
      var chunks = [];
      var total = 0;
      function pump() {
        return reader.read().then(function (step) {
          if (step.done) {
            var merged = new Uint8Array(total);
            var offset = 0;
            for (var i = 0; i < chunks.length; i++) {
              merged.set(chunks[i], offset);
              offset += chunks[i].length;
            }
            return { ok: true, bytes: merged, length: total };
          }
          var value = step.value;
          if (typeof value === 'string') value = new TextEncoder().encode(value);
          else if (!(value instanceof Uint8Array)) value = new Uint8Array(value);
          total += value.length;
          if (total > maxBytes) {
            try {
              if (typeof reader.cancel === 'function') reader.cancel();
            } catch (e) { /* ignore */ }
            return { ok: false, tooLarge: true, length: total };
          }
          chunks.push(value);
          return pump();
        });
      }
      return pump();
    }
    if (res && typeof res.arrayBuffer === 'function') {
      return Promise.resolve(res.arrayBuffer()).then(function (buffer) {
        var view = new Uint8Array(buffer);
        if (checkLength(view.length) === null) return { ok: false, tooLarge: true, length: view.length };
        return { ok: true, bytes: view, length: view.length };
      });
    }
    if (res && typeof res.text === 'function') {
      return Promise.resolve(res.text()).then(function (text) {
        var length = byteLength(text);
        if (checkLength(length) === null) return { ok: false, tooLarge: true, length: length };
        return { ok: true, text: text, length: length };
      });
    }
    return Promise.resolve({ ok: false, error: 'EMPTY_BODY' });
  }

  function decodeBytes(bytes) {
    if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('utf8');
    var out = '';
    for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(out));
  }

  /* Fetch and parse one https list link without cookies. Redirects are followed
   * manually so every hop must stay https without embedded credentials.
   * The caller keeps the last good copy when this rejects. */
  function fetchListLink(input, options) {
    options = options || {};
    var parsedLink = parseListLink(input);
    if (!parsedLink.ok) return Promise.resolve(parsedLink);
    var fetchImpl = options.fetchImpl || options.fetch ||
      (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) return Promise.resolve(fail('LINK_FAILED', '当前环境不支持 fetch'));
    var maxBytes = typeof options.maxBytes === 'number' && options.maxBytes > 0 ?
      Math.floor(options.maxBytes) : MAX_LINK_BYTES;
    var maxRedirects = typeof options.maxRedirects === 'number' && options.maxRedirects >= 0 ?
      Math.floor(options.maxRedirects) : MAX_REDIRECTS;
    var timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs >= 0 ?
      options.timeoutMs : FETCH_TIMEOUT_MS;
    var controller = null;
    var timer = null;
    var signal = options.signal || null;
    if (!signal && timeoutMs > 0 && typeof AbortController === 'function') {
      controller = new AbortController();
      signal = controller.signal;
      timer = setTimeout(function () {
        try { controller.abort(); } catch (e) { /* ignore */ }
      }, timeoutMs);
    }
    var current = parsedLink.url;
    var redirects = 0;
    function run() {
      var init = {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store'
      };
      if (signal) init.signal = signal;
      return Promise.resolve(fetchImpl(current, init)).then(function (res) {
        if (!res) return fail('LINK_FAILED', '列表下载无响应');
        var status = typeof res.status === 'number' ? res.status : (res.ok ? 200 : 0);
        var location = headerValue(res.headers, 'location');
        if (res.type === 'opaqueredirect' || (status >= 300 && status < 400) || (location && status >= 300 && status < 400)) {
          if (!location) return fail('LINK_FAILED', '列表重定向缺少目标地址');
          redirects++;
          if (redirects > maxRedirects) return fail('LINK_FAILED', '列表重定向次数过多');
          var next;
          try {
            next = new URL(location, current);
          } catch (e) {
            return fail('LINK_INVALID', '列表重定向目标无效');
          }
          if (next.protocol !== 'https:') {
            return fail('LINK_NOT_HTTPS', '列表重定向目标不是 https');
          }
          var nextCheck = checkHttpsTarget(next.href);
          if (!nextCheck.ok) return nextCheck;
          current = nextCheck.url;
          return run();
        }
        if (!(res.ok === true || (status >= 200 && status < 300))) {
          return fail('LINK_FAILED', '列表下载失败（HTTP ' + status + '）');
        }
        var declared = headerValue(res.headers, 'content-length');
        if (declared && /^\d+$/.test(declared.trim()) && parseInt(declared.trim(), 10) > maxBytes) {
          return fail('LINK_TOO_LARGE', '列表文件超过大小上限（' + maxBytes + ' 字节）');
        }
        return readBody(res, maxBytes).then(function (body) {
          if (!body.ok) {
            if (body.tooLarge) return fail('LINK_TOO_LARGE', '列表文件超过大小上限（' + maxBytes + ' 字节）');
            return fail('LINK_FAILED', '列表响应读取失败');
          }
          var text = typeof body.text === 'string' ? body.text : decodeBytes(body.bytes);
          var parsed = parseListText(text, options);
          if (!parsed.ok) {
            parsed.url = current;
            parsed.redirects = redirects;
            return parsed;
          }
          parsed.url = current;
          parsed.link = LIST_LINK_PREFIX + current;
          parsed.redirects = redirects;
          parsed.bytes = body.length;
          return parsed;
        });
      }).catch(function (err) {
        var reason = err && err.message ? err.message : String(err);
        if (err && err.name === 'AbortError') reason = '列表下载超时';
        else reason = '列表下载失败：' + reason;
        return fail('LINK_FAILED', reason);
      });
    }
    var promise;
    try {
      promise = run();
    } catch (err) {
      promise = Promise.resolve(fail('LINK_FAILED', '列表下载失败：' + (err && err.message ? err.message : String(err))));
    }
    return promise.then(function (out) {
      if (timer) clearTimeout(timer);
      return out;
    }, function (err) {
      if (timer) clearTimeout(timer);
      return fail('LINK_FAILED', '列表下载失败：' + (err && err.message ? err.message : String(err)));
    });
  }

  /* --------------------------------------------------------------- matcher */

  var COMPILED_FLAG = '__geoListEntriesCompiled';
  var compiledCache = new WeakMap();

  function compileListEntries(input) {
    var list = input;
    if (typeof list === 'string') list = parseListText(list).entries;
    else if (list && !Array.isArray(list) && typeof list === 'object') {
      if (list[COMPILED_FLAG]) return list;
      if (Array.isArray(list.entries)) list = list.entries;
      else if (Array.isArray(list.patterns)) list = list.patterns;
      else list = [];
    }
    if (!Array.isArray(list)) list = [];
    var exact = new Set();
    var suffix = new Set();
    var any = false;
    for (var i = 0; i < list.length; i++) {
      var pattern = list[i];
      if (typeof pattern !== 'string') continue;
      pattern = pattern.trim().toLowerCase();
      if (!pattern) continue;
      if (pattern === '*') { any = true; continue; }
      if (pattern.charAt(0) === '=') exact.add(pattern.slice(1));
      else suffix.add(pattern);
    }
    return { __geoListEntriesCompiled: true, exact: exact, suffix: suffix, any: any, size: exact.size + suffix.size };
  }

  function getCompiled(input) {
    if (input && typeof input === 'object' && input[COMPILED_FLAG]) return input;
    var key = null;
    if (Array.isArray(input)) key = input;
    else if (input && typeof input === 'object') key = input;
    if (key) {
      var cached = compiledCache.get(key);
      if (cached) return cached;
      var built = compileListEntries(key);
      compiledCache.set(key, built);
      return built;
    }
    return compileListEntries(input);
  }

  function clearListCache() {
    compiledCache = new WeakMap();
  }

  function matchesListEntries(hostname, input) {
    var host = normalizeHost(hostname);
    if (!host) return false;
    var compiled = getCompiled(input);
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

  function matchesListText(hostname, text) {
    var parsed = parseListText(text);
    if (!parsed.ok) return false;
    return matchesListEntries(hostname, parsed.entries);
  }

  function matchesParsedList(hostname, parsed) {
    if (!parsed) return false;
    if (typeof parsed === 'string') return matchesListText(hostname, parsed);
    return matchesListEntries(hostname, parsed);
  }

  /* True when hostname matches at least one parsed/text list. */
  function matchesAnyList(hostname, lists) {
    if (!Array.isArray(lists)) return false;
    for (var i = 0; i < lists.length; i++) {
      if (matchesParsedList(hostname, lists[i])) return true;
    }
    return false;
  }

  var api = {
    LIST_LINK_PREFIX: LIST_LINK_PREFIX,
    MAX_LIST_ENTRIES: MAX_LIST_ENTRIES,
    MAX_LINK_BYTES: MAX_LINK_BYTES,
    MAX_LINK_LENGTH: MAX_LINK_LENGTH,
    MAX_REDIRECTS: MAX_REDIRECTS,
    FETCH_TIMEOUT_MS: FETCH_TIMEOUT_MS,
    LIST_LINK_EXTENSIONS: LIST_LINK_EXTENSIONS,
    parseListLink: parseListLink,
    normalizeListLink: normalizeListLink,
    isListLink: isListLink,
    normalizeHost: normalizeHost,
    parseListText: parseListText,
    parseListContent: parseListText,
    parseList: parseListText,
    parseListData: parseListData,
    parseListBuffer: parseListData,
    extractYamlPayload: extractYamlPayload,
    fetchListLink: fetchListLink,
    downloadList: fetchListLink,
    compileListEntries: compileListEntries,
    compileEntries: compileListEntries,
    clearListCache: clearListCache,
    matchesListEntries: matchesListEntries,
    matchesList: matchesListEntries,
    matchesListText: matchesListText,
    matchesParsedList: matchesParsedList,
    matchesAnyList: matchesAnyList
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && typeof root === 'object') {
    root.GeoSpoofListFormats = api;
    root.OmegaGeoSpoofListFormats = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
