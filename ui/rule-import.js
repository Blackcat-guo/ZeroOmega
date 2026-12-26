/* ZeroOmega — Auto-Switch (SwitchProfile) rule-set import / export helpers.
 *
 * Pure, side-effect-free UMD module (usable from the extension bundles via
 * require() and from Node tests directly).  It knows nothing about browser
 * storage or profile objects: callers pass rule texts / normalized rules and
 * receive normalized rules plus structured per-line diagnostics.
 *
 * Supported text formats
 * ----------------------
 *   switchy    "Switchy 行格式" (also accepts the Omega conditions text):
 *                *.example.com                 host wildcard (HostWildcardCondition)
 *                *.example.com +proxy          Omega style result suffix
 *                *.example.com proxy           target column (first token = pattern)
 *                host* My Proxy                target names may contain spaces
 *                HostRegexCondition: ^a\.com$ +proxy
 *                IpCondition: 10.0.0.0/8 proxy
 *                @note some note               attaches to the next rule
 *                !pattern                      exclusive rule -> defaultTarget
 *                ; / # comments, [Switchy...] header, @with result(s) directives
 *                : pattern                     escapes a literal leading special char
 *              A pattern without an explicit ConditionType is inferred:
 *                "*"           -> TrueCondition
 *                contains "://" -> UrlWildcardCondition
 *                otherwise     -> HostWildcardCondition
 *              Target resolution: explicit suffix/column > defaultTarget.
 *              With `@with result`, rules without a result suffix are invalid
 *              (missing_target) unless they are `!` exclusive rules.
 *
 *   autoproxy  AutoProxy / AdBlock-style list:
 *                ||example.com^               HostWildcardCondition *.example.com
 *                |http://example.com|         UrlWildcardCondition (anchored both ends)
 *                |http://example.com          UrlWildcardCondition http://example.com*
 *                /regex/                      UrlRegexCondition
 *                *.example.com                UrlWildcardCondition http://**.example.com*
 *                keyword                      KeywordCondition
 *                @@...                        exception: targets defaultTarget and is
 *                                             ordered BEFORE normal rules (the same
 *                                             priority rule OmegaPac's AutoProxy.parse
 *                                             uses for exclusive rules)
 *                ! / # comments, [AutoProxy...] header
 *              `$...` trailing options (e.g. $third-party, $script, $domain=...)
 *              are NOT supported and are IGNORED/STRIPPED: the rule is applied
 *              without those restrictions.  For `/regex/` lines only trailing
 *              options after the closing slash are stripped (`/ads/$script` ->
 *              `/ads/`); `$` anchors inside the regex are preserved.  `$`
 *              inside a plain URL/wildcard rule is treated as an option
 *              separator and everything from it on is discarded.
 *              Auto-Proxy has no result column: every rule targets defaultTarget.
 *
 *   omega      JSON array (or {rules: [...]}) of rules.  Each entry may be
 *                {conditionType, pattern, targetName, note?}       normalized
 *                {pattern, targetName}                            inferred type
 *                {condition: {conditionType, pattern}, profileName, note}
 *                stored compound conditions (Ip/HostLevels/Weekday/Time)
 *              `line` in diagnostics is the 1-based array index.
 *
 * Output norm
 * -----------
 *   {conditionType: String, pattern: String, targetName: String, note: String}
 *   (`pattern` holds the textual pattern for compound conditions too:
 *    IpCondition "1.2.3.4/24", HostLevelsCondition "2~4", WeekdayCondition
 *    "1,2,3", TimeCondition "9~18"; True/False have "".)
 *
 * Export
 * ------
 *   exportRules(rules, {format: 'switchy'|'autoproxy'|'omega', defaultTarget})
 *   -> {text, format, count, skipped, errors}
 *   Switchy export uses ` +target` suffixes, so every ConditionType (all 12)
 *   and target names with spaces round-trip exactly.  AutoProxy can only
 *   express rules targeting defaultTarget and a subset of condition types;
 *   unrepresentable rules are skipped and reported in `errors`.  Omega JSON
 *   round-trips every normalized rule exactly.
 *
 * URL import (https only)
 * -----------------------
 *   validateRuleUrl(url) -> {ok: true, url} | {ok: false, code, message}
 *     Only https:// URLs without embedded credentials are accepted. Anything
 *     else is rejected with INVALID_URL / UNSUPPORTED_PROTOCOL.
 *   fetchRuleText(url, options) -> Promise<{text, url, requestedUrl, redirects,
 *                                           bytes, contentType}>
 *     GET with credentials: 'omit', redirect: 'manual'. Redirects are followed
 *     manually, at most MAX_REDIRECTS (5) hops; every hop must stay https and
 *     is refused (UNSUPPORTED_PROTOCOL) before any non-https target is
 *     requested. Structured rejection codes: INVALID_URL, UNSUPPORTED_PROTOCOL,
 *     TOO_MANY_REDIRECTS, REDIRECT_ERROR, TIMEOUT, TOO_LARGE (MAX_DOWNLOAD_BYTES
 *     = 10 MiB), HTTP_ERROR, NETWORK, EMPTY.
 *   classifyRuleContent(text) -> {format, text, decoded, encoding, sourceFormat}
 *     GFWList-style Base64 (decoded text starts with "[AutoProxy") -> decoded
 *     AutoProxy; plaintext AutoProxy; Switchy text ([SwitchyOmega Conditions]
 *     or Switchy lines); Omega JSON. Unknown/garbled content throws PARSE_ERROR
 *     (or EMPTY), never silently falls back to a bogus Switchy parse.
 *   AutoProxy/GFWList rules are converted through the same parseRules pipeline
 *   used by importSwitchRules (lines that cannot be expressed are reported in
 *   `errors` / counted in `unexpressible`, never silently dropped). Exception
 *   lines (@@...) target `exceptionTarget` when supplied (options.importRulesFromUrl
 *   sets it to the SwitchProfile's default profile so whitelisted hosts bypass
 *   the chosen proxy); otherwise they target defaultTarget like before.
 *
 * Limits / safety
 * ---------------
 *   MAX_RULES (5000 entries), MAX_LINE_LENGTH (2048 chars, overlong lines are
 *   reported as `line_too_long` errors and never parsed), MAX_TEXT_LENGTH
 *   (1 MiB chars).  Limits can be overridden via options.limits for tests.
 *   URL download limits: MAX_DOWNLOAD_BYTES (10 MiB), MAX_REDIRECTS (5),
 *   FETCH_TIMEOUT_MS (15 s).
 *
 * Fatal errors are thrown as Error objects with `.code` and `.name === code`:
 *   RULE_TEXT_INVALID, RULE_EMPTY, RULE_TEXT_TOO_LONG, RULE_TOO_MANY,
 *   RULE_UNSUPPORTED_FORMAT, RULE_INVALID_JSON.
 * Per-line problems are returned in `errors`:
 *   {line, reason, code, message, source?, target?, entry?}.
 * Duplicates are reported in `duplicates` and counted in stats.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.OmegaRuleImport = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis :
  (typeof self !== 'undefined' ? self : this), function () {
  'use strict';

  var MAX_RULES = 5000;
  var MAX_LINE_LENGTH = 2048;
  var MAX_TEXT_LENGTH = 1024 * 1024;
  var MAX_REDIRECTS = 5;
  var FETCH_TIMEOUT_MS = 15000;
  var MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;
  // URL import is bounded by the download byte cap instead of the 1 MiB paste
  // cap / 5000-rule paste cap (real GFWList lists are already ~4500 rules).
  var URL_MAX_RULES = 50000;
  var FORMATS = ['auto', 'switchy', 'autoproxy', 'omega'];
  var EXPORT_FORMATS = ['switchy', 'autoproxy', 'omega'];
  var MAX_ERROR_SOURCE = 200;

  var CONDITION_TYPES = [
    'TrueCondition', 'FalseCondition',
    'UrlRegexCondition', 'UrlWildcardCondition',
    'HostRegexCondition', 'HostWildcardCondition',
    'BypassCondition', 'KeywordCondition', 'IpCondition',
    'HostLevelsCondition', 'WeekdayCondition', 'TimeCondition'
  ];

  // Same abbreviations as omega-pac/src/conditions.coffee (case-insensitive).
  var TYPE_DEFS = [
    ['TrueCondition', ['True']],
    ['FalseCondition', ['False', 'Disabled']],
    ['UrlRegexCondition', ['UR', 'URegex', 'UrlR', 'UrlRegex']],
    ['UrlWildcardCondition', ['U', 'UW', 'Url', 'UrlW', 'UWild',
      'UWildcard', 'UrlWild', 'UrlWildcard']],
    ['HostRegexCondition', ['R', 'HR', 'Regex', 'HostR', 'HRegex', 'HostRegex']],
    ['HostWildcardCondition', ['H', 'W', 'HW', 'Wild', 'Wildcard', 'Host',
      'HostW', 'HWild', 'HWildcard', 'HostWild', 'HostWildcard']],
    ['BypassCondition', ['B', 'Bypass']],
    ['KeywordCondition', ['K', 'KW', 'Keyword']],
    ['IpCondition', ['Ip']],
    ['HostLevelsCondition', ['Lv', 'Level', 'Levels', 'HL', 'HLv', 'HLevel',
      'HLevels', 'HostL', 'HostLv', 'HostLevel', 'HostLevels']],
    ['WeekdayCondition', ['WD', 'Week', 'Day', 'Weekday']],
    ['TimeCondition', ['T', 'Time', 'Hour']]
  ];

  var TYPE_BY_ABBR = {};
  (function () {
    for (var i = 0; i < TYPE_DEFS.length; i++) {
      var type = TYPE_DEFS[i][0];
      var abbrs = TYPE_DEFS[i][1];
      TYPE_BY_ABBR[type.toUpperCase()] = type;
      for (var j = 0; j < abbrs.length; j++) {
        TYPE_BY_ABBR[String(abbrs[j]).toUpperCase()] = type;
      }
    }
  }());

  function codedError(code, message, extra) {
    var err = new Error(message);
    err.code = code;
    err.name = code;
    if (extra) {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) err[k] = extra[k];
      }
    }
    return err;
  }

  function normalizeType(raw) {
    if (raw === null || raw === undefined) return null;
    var text = String(raw).trim();
    if (text === '') return null;
    return TYPE_BY_ABBR[text.toUpperCase()] || null;
  }

  function inferType(pattern) {
    if (pattern === '*') return 'TrueCondition';
    if (pattern.indexOf('://') >= 0) return 'UrlWildcardCondition';
    return 'HostWildcardCondition';
  }

  function trimName(value) {
    if (value === null || value === undefined) return '';
    return String(value).trim();
  }

  function splitLines(text) {
    return String(text).split(/\r\n|\n|\r/);
  }

  function shortSource(text) {
    if (text === null || text === undefined) return '';
    var s = String(text);
    return s.length > MAX_ERROR_SOURCE ? s.slice(0, MAX_ERROR_SOURCE) + '…' : s;
  }

  function positiveInt(value, fallback) {
    var n = Number(value);
    if (isFinite(n) && n >= 1) return Math.floor(n);
    return fallback;
  }

  function resolveLimits(limits) {
    limits = limits || {};
    return {
      maxRules: positiveInt(limits.maxRules, MAX_RULES),
      maxLineLength: positiveInt(limits.maxLineLength, MAX_LINE_LENGTH),
      maxTextLength: positiveInt(limits.maxTextLength, MAX_TEXT_LENGTH)
    };
  }

  /* --------------------------------------------------------- normalization */

  function weekdayDaysToList(days) {
    var out = [];
    for (var i = 0; i < days.length && i < 7; i++) {
      if (days.charAt(i) === '1') out.push(String(i));
    }
    return out.join(',');
  }

  // Convert a stored condition object (omega-pac shape) to textual fields.
  function compoundConditionToFields(condition) {
    if (!condition || typeof condition !== 'object') return null;
    var type = normalizeType(condition.conditionType);
    if (!type) return null;
    switch (type) {
      case 'TrueCondition':
      case 'FalseCondition':
        return { conditionType: type, pattern: '' };
      case 'IpCondition':
        if (condition.ip === null || condition.ip === undefined ||
            condition.prefixLength === null || condition.prefixLength === undefined) {
          return { conditionType: type, pattern: '' };
        }
        return {
          conditionType: type,
          pattern: String(condition.ip).trim() + '/' + String(condition.prefixLength).trim()
        };
      case 'HostLevelsCondition':
        if (condition.minValue === null || condition.minValue === undefined ||
            condition.maxValue === null || condition.maxValue === undefined) {
          return { conditionType: type, pattern: '' };
        }
        return {
          conditionType: type,
          pattern: String(condition.minValue).trim() + '~' + String(condition.maxValue).trim()
        };
      case 'WeekdayCondition':
        if (typeof condition.days === 'string' && condition.days.length === 7) {
          return { conditionType: type, pattern: weekdayDaysToList(condition.days) };
        }
        if (condition.startDay !== null && condition.startDay !== undefined &&
            condition.endDay !== null && condition.endDay !== undefined) {
          var start = Number(condition.startDay);
          var end = Number(condition.endDay);
          var days = [];
          if (isFinite(start) && isFinite(end)) {
            for (var d = start; d <= end; d++) days.push(String(d));
          }
          return { conditionType: type, pattern: days.join(',') };
        }
        return { conditionType: type, pattern: '' };
      case 'TimeCondition':
        if (condition.startHour === null || condition.startHour === undefined ||
            condition.endHour === null || condition.endHour === undefined) {
          return { conditionType: type, pattern: '' };
        }
        return {
          conditionType: type,
          pattern: String(condition.startHour).trim() + '~' + String(condition.endHour).trim()
        };
      default:
        return {
          conditionType: type,
          pattern: condition.pattern === null || condition.pattern === undefined ?
            '' : String(condition.pattern)
        };
    }
  }

  function normalizeWeekdayPattern(pattern) {
    // OmegaPac stores/prints WeekdayCondition as a 7-char 0/1 string in some
    // paths; _buildSwitchCondition accepts a comma list.  Normalize here.
    if (/^[01]{7}$/.test(pattern)) {
      var list = weekdayDaysToList(pattern);
      return list === '' ? pattern : list;
    }
    return pattern;
  }

  /**
   * Normalize one stored SwitchProfile rule ({condition, profileName, note})
   * or one already-normalized rule into the canonical normalized shape.
   * Returns {rule} or {error: {reason, message}}.
   */
  function normalizeRuleInput(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { error: { reason: 'invalid_rule', message: '规则必须是对象' } };
    }
    var rawType;
    var rawPattern;
    var rawTarget;
    var rawNote = raw.note;
    if (raw.condition && typeof raw.condition === 'object' && !Array.isArray(raw.condition)) {
      rawType = raw.condition.conditionType;
      var stored = compoundConditionToFields(raw.condition);
      if (raw.condition.pattern !== undefined) rawPattern = raw.condition.pattern;
      else rawPattern = stored ? stored.pattern : '';
      rawTarget = raw.targetName !== undefined ? raw.targetName :
        (raw.profileName !== undefined ? raw.profileName : raw.target);
    } else {
      rawType = raw.conditionType;
      var direct = compoundConditionToFields(raw);
      if (raw.pattern !== undefined) rawPattern = raw.pattern;
      else rawPattern = direct ? direct.pattern : '';
      rawTarget = raw.targetName !== undefined ? raw.targetName :
        (raw.profileName !== undefined ? raw.profileName :
          (raw.target !== undefined ? raw.target : raw.defaultProfileName));
    }

    var type = null;
    if (rawType !== null && rawType !== undefined && String(rawType).trim() !== '') {
      type = normalizeType(rawType);
      if (!type) {
        return { error: { reason: 'unknown_condition_type', message: '不支持的条件类型：' + String(rawType) } };
      }
    }

    var pattern;
    if (rawPattern === null || rawPattern === undefined) pattern = '';
    else if (typeof rawPattern === 'string') pattern = rawPattern.trim();
    else {
      return { error: { reason: 'invalid_pattern', message: '匹配模式必须为字符串' } };
    }
    if (/\r|\n/.test(pattern)) {
      return { error: { reason: 'invalid_pattern', message: '匹配模式不能包含换行' } };
    }
    if (!type) {
      type = inferType(pattern);
    }
    if (type === 'TrueCondition' || type === 'FalseCondition') pattern = '';
    if (type === 'WeekdayCondition') pattern = normalizeWeekdayPattern(pattern);
    if (type !== 'TrueCondition' && type !== 'FalseCondition' && pattern === '') {
      return { error: { reason: 'missing_pattern', message: '匹配模式不能为空' } };
    }

    var target = trimName(rawTarget);
    if (target === '') {
      return { error: { reason: 'missing_target', message: '缺少目标代理' } };
    }
    if (/[\r\n]/.test(target)) {
      return { error: { reason: 'invalid_target', message: '目标代理名称不能包含换行' } };
    }
    // Notes are exported as single-line "@note ..." directives; fold line breaks.
    var note = rawNote === null || rawNote === undefined ? '' : String(rawNote).trim().replace(/[\r\n]+/g, ' ');

    return {
      rule: {
        conditionType: type,
        pattern: pattern,
        targetName: target,
        note: note
      }
    };
  }

  /* ------------------------------------------------------------- collector */

  function createCollector() {
    return {
      rules: [],
      errors: [],
      duplicates: [],
      seen: {},
      stats: { total: 0, accepted: 0, skipped: 0, duplicates: 0 }
    };
  }

  function addError(out, line, reason, message, extra) {
    var entry = {
      line: line,
      reason: reason,
      code: (extra && extra.code) || 'RULE_INVALID_LINE',
      message: message
    };
    if (extra) {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k) && k !== 'code') {
          entry[k] = extra[k];
        }
      }
    }
    out.stats.skipped++;
    out.errors.push(entry);
  }

  function ruleKey(rule) {
    return rule.conditionType + '\u0000' + rule.pattern + '\u0000' + rule.targetName;
  }

  function countEntry(out, ctx, line, source) {
    out.stats.total++;
    if (out.stats.total > ctx.limits.maxRules) {
      throw codedError('RULE_TOO_MANY',
        '规则数量超过上限 ' + ctx.limits.maxRules + ' 条（第 ' + line + ' 行）',
        { line: line, source: shortSource(source), limit: ctx.limits.maxRules });
    }
  }

  /**
   * Build, validate and (unless collectOnly) dedupe-append one rule.
   * Returns the normalized rule when syntactically valid and callbacks passed
   * (even if it is a duplicate), or null when an error was recorded.
   * `meta` may set `.collectOnly` to defer dedupe to the caller.
   */
  function finalizeRule(out, ctx, meta, rawType, rawPattern, rawTarget, rawNote) {
    var line = meta.line;
    var source = shortSource(meta.source);
    var base = meta.entry !== undefined ? { source: source, entry: meta.entry } : { source: source };
    var type = null;
    if (rawType !== null && rawType !== undefined && String(rawType).trim() !== '') {
      type = normalizeType(rawType);
      if (!type) {
        addError(out, line, 'unknown_condition_type', '不支持的条件类型：' + String(rawType), base);
        return null;
      }
    }
    var pattern;
    if (rawPattern === null || rawPattern === undefined) pattern = '';
    else pattern = String(rawPattern).trim();
    if (!type) type = inferType(pattern);
    if (type === 'TrueCondition' || type === 'FalseCondition') pattern = '';
    if (type === 'WeekdayCondition') pattern = normalizeWeekdayPattern(pattern);
    if (type !== 'TrueCondition' && type !== 'FalseCondition' && pattern === '') {
      addError(out, line, 'missing_pattern', '匹配模式不能为空', base);
      return null;
    }
    if (/[\r\n]/.test(pattern)) {
      addError(out, line, 'invalid_pattern', '匹配模式不能包含换行符', base);
      return null;
    }
    var target = trimName(rawTarget);
    if (target === '') target = ctx.defaultTarget || '';
    if (target === '') {
      addError(out, line, 'missing_target', '缺少目标代理（请指定目标列或 defaultTarget）', base);
      return null;
    }
    if (/[\r\n]/.test(target)) {
      addError(out, line, 'invalid_target', '目标代理名称不能包含换行符', base);
      return null;
    }
    // Notes are emitted as single-line "@note ..." directives on export, so
    // embedded line breaks are folded into spaces on import.
    var note = rawNote === null || rawNote === undefined ? '' : String(rawNote).trim().replace(/[\r\n]+/g, ' ');
    var rule = { conditionType: type, pattern: pattern, targetName: target, note: note };

    if (ctx.validateRule) {
      var problem = ctx.validateRule({ conditionType: type, pattern: pattern });
      if (problem) {
        addError(out, line, 'invalid_condition', String(problem), base);
        return null;
      }
    }
    if (ctx.validateTarget && !ctx.validateTarget(target)) {
      addError(out, line, 'unknown_target', '目标代理不存在：' + target,
        { code: 'RULE_UNKNOWN_TARGET', source: source, target: target,
          entry: meta.entry });
      return null;
    }
    if (meta.collectOnly) return rule;

    var key = ruleKey(rule);
    if (out.seen[key]) {
      out.duplicates.push({ line: line, conditionType: type, pattern: pattern, targetName: target });
      out.stats.duplicates++;
      return rule;
    }
    out.seen[key] = true;
    out.rules.push(rule);
    out.stats.accepted++;
    return rule;
  }

  /* ------------------------------------------------------------- detection */

  function normalizeFormatName(format) {
    var f = String(format === null || format === undefined ? 'auto' : format).trim().toLowerCase();
    if (f === '' || f === 'auto') return 'auto';
    if (f === 'json' || f === 'omega-json' || f === 'omega_json') return 'omega';
    if (FORMATS.indexOf(f) < 0) {
      throw codedError('RULE_UNSUPPORTED_FORMAT', '不支持的规则集格式：' + String(format),
        { format: String(format) });
    }
    return f;
  }

  function detectFormat(text) {
    var src = String(text === null || text === undefined ? '' : text).replace(/^\uFEFF/, '');
    var trimmed = src.replace(/^\s+/, '');
    if (trimmed === '') return 'switchy';
    if (trimmed.indexOf('[SwitchyOmega Conditions') === 0) return 'switchy';
    if (trimmed.indexOf('[AutoProxy') === 0) return 'autoproxy';
    var first = trimmed.charAt(0);
    if (first === '[' || first === '{') return 'omega';
    var lines = splitLines(src);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (line === '' || line.charAt(0) === '!' || line.charAt(0) === '#' ||
          line.charAt(0) === '[' || line.charAt(0) === ';') {
        continue;
      }
      if (line.indexOf('@@') === 0 || line.indexOf('||') === 0) return 'autoproxy';
      if (line.charAt(0) === '|' && line.indexOf('://') >= 0) return 'autoproxy';
      if (line.charAt(0) === '@' && /^@(with|note)\b/i.test(line)) return 'switchy';
    }
    return 'switchy';
  }

  /* --------------------------------------------------------------- switchy */

  function splitColumns(text) {
    var tokens = [];
    var re = /"([^"]*)"|'([^']*)'|(\S+)/g;
    var m;
    while ((m = re.exec(text)) !== null) {
      if (m[1] !== undefined) tokens.push(m[1]);
      else if (m[2] !== undefined) tokens.push(m[2]);
      else tokens.push(m[3]);
    }
    return tokens;
  }

  // Splits "Type: rest" when the first whitespace-delimited token is a known
  // condition type followed by ':' (or an unknown *Condition: token).
  function splitTypePrefix(spec) {
    var m = /^(\S+?)\s+([\s\S]*)$/.exec(spec);
    var head = m ? m[1] : spec;
    var rest = m ? m[2] : '';
    if (head.length > 1 && head.charAt(head.length - 1) === ':') {
      return { explicit: true, typeText: head.slice(0, -1), rest: rest.trim() };
    }
    return { explicit: false, typeText: null, rest: null };
  }

  function parseSwitchy(text, ctx) {
    var out = createCollector();
    var lines = splitLines(text);
    var withResult = false;
    var pendingNote = null;

    for (var i = 0; i < lines.length; i++) {
      var lineNo = i + 1;
      var raw = lines[i];
      if (raw.length > ctx.limits.maxLineLength) {
        out.stats.total++;
        if (out.stats.total > ctx.limits.maxRules) {
          throw codedError('RULE_TOO_MANY',
            '规则数量超过上限 ' + ctx.limits.maxRules + ' 条（第 ' + lineNo + ' 行）');
        }
        addError(out, lineNo, 'line_too_long',
          '行长度超过上限 ' + ctx.limits.maxLineLength + ' 字符', { source: shortSource(raw.trim()) });
        continue;
      }
      var line = raw.trim();
      if (line === '' || line.charAt(0) === ';' || line.charAt(0) === '#' ||
          line.charAt(0) === '[') {
        continue;
      }
      if (line.charAt(0) === '@') {
        var rest = line.slice(1);
        var sp = rest.search(/\s/);
        var directive = (sp < 0 ? rest : rest.slice(0, sp)).toUpperCase();
        var arg = sp < 0 ? '' : rest.slice(sp + 1).trim();
        if (directive === 'WITH') {
          var feature = arg.toUpperCase();
          if (feature === 'RESULT' || feature === 'RESULTS') withResult = true;
        } else if (directive === 'NOTE') {
          pendingNote = arg;
        }
        continue;
      }

      countEntry(out, ctx, lineNo, line);
      var source = line;
      var noteForThisRule = pendingNote;
      pendingNote = null;

      var escapedLine = false;
      if (line.indexOf(': ') === 0) {
        escapedLine = true;
        line = line.slice(2).trim();
      }
      if (line === '') {
        addError(out, lineNo, 'invalid_condition', '规则为空', { source: source });
        continue;
      }
      // A leading ': ' escapes the whole line, so a following '!' is a literal
      // pattern character rather than the Switchy exclusive-option marker.
      var exclusive = false;
      if (!escapedLine && line.charAt(0) === '!') {
        exclusive = true;
        line = line.slice(1).trim();
      }
      if (line === '') {
        addError(out, lineNo, 'invalid_condition', '规则为空', { source: source });
        continue;
      }

      var target = null;
      var patternSpec = line;
      var suffixIdx = line.lastIndexOf(' +');
      if (suffixIdx >= 0) {
        target = line.slice(suffixIdx + 2).trim();
        patternSpec = line.slice(0, suffixIdx).trim();
        if (target === '') target = null;
      }

      var explicitTypeText = null;
      var pattern = '';
      if (target !== null) {
        // Everything before the Omega style " +target" suffix is the condition
        // spec; patterns may contain spaces here.
        var pref = splitTypePrefix(patternSpec);
        if (pref.explicit) {
          explicitTypeText = pref.typeText;
          pattern = pref.rest;
        } else {
          pattern = patternSpec;
        }
      } else {
        var tokens = splitColumns(patternSpec);
        if (tokens.length === 0) {
          addError(out, lineNo, 'invalid_condition', '规则为空', { source: source });
          continue;
        }
        var first = tokens[0];
        if (first.length > 1 && first.charAt(first.length - 1) === ':') {
          explicitTypeText = first.slice(0, -1);
          if (tokens.length >= 2) {
            pattern = tokens[1];
            if (tokens.length > 2) target = tokens.slice(2).join(' ');
          } else {
            pattern = '';
          }
        } else {
          pattern = first;
          if (tokens.length > 1) target = tokens.slice(1).join(' ');
        }
        if (target === '') target = null;
      }
      if (patternSpec === '') {
        addError(out, lineNo, 'invalid_condition', '规则为空', { source: source });
        continue;
      }
      // A colon-suffixed first token in the target-suffix branch also reaches
      // here via explicitTypeText; unknown type names are reported below.
      if (explicitTypeText !== null && normalizeType(explicitTypeText) === null) {
        addError(out, lineNo, 'unknown_condition_type',
          '不支持的条件类型：' + explicitTypeText, { source: source });
        continue;
      }

      var finalTarget;
      if (exclusive) {
        finalTarget = ctx.defaultTarget || '';
      } else if (withResult) {
        finalTarget = target;
        if (finalTarget === null || finalTarget === '') {
          addError(out, lineNo, 'missing_target',
            '规则缺少结果代理（@with result 要求每行带 +目标）', { source: source });
          continue;
        }
      } else {
        finalTarget = target;
      }

      finalizeRule(out, ctx, { line: lineNo, source: source },
        explicitTypeText, pattern, finalTarget, noteForThisRule);
    }
    return out;
  }

  /* -------------------------------------------------------------- autoproxy */

  function autoProxyBodyToFields(body) {
    if (body.indexOf('||') === 0) {
      var inner = body.slice(2);
      var caret = inner.indexOf('^');
      var hostPart = caret >= 0 ? inner.slice(0, caret) : inner;
      hostPart = hostPart.trim();
      if (hostPart === '') {
        return { error: '规则缺少域名' };
      }
      if (/[\/\s|]/.test(hostPart)) {
        return { error: '不支持的 AutoProxy 域名模式：' + body };
      }
      var hostPattern = hostPart.indexOf('*.') === 0 ? hostPart : '*.' + hostPart;
      return { conditionType: 'HostWildcardCondition', pattern: hostPattern };
    }
    if (body.charAt(0) === '|') {
      var anchoredEnd = body.length > 1 && body.charAt(body.length - 1) === '|';
      var url = body.slice(1, anchoredEnd ? -1 : undefined);
      if (url === '') return { error: '规则缺少 URL：' + body };
      return { conditionType: 'UrlWildcardCondition', pattern: anchoredEnd ? url : url + '*' };
    }
    if (body.charAt(0) === '/' && body.length >= 2 && body.charAt(body.length - 1) === '/') {
      var regex = body.slice(1, -1);
      if (regex === '') return { error: '规则缺少正则表达式：' + body };
      return { conditionType: 'UrlRegexCondition', pattern: regex };
    }
    if (body.indexOf('*') >= 0) {
      // Mirror OmegaPac.RuleList.AutoProxy.parse for bare wildcard lines.
      return { conditionType: 'UrlWildcardCondition', pattern: 'http://*' + body + '*' };
    }
    return { conditionType: 'KeywordCondition', pattern: body };
  }

  function parseAutoProxy(text, ctx) {
    var out = createCollector();
    var lines = splitLines(text);
    var exceptions = [];
    var normals = [];

    for (var i = 0; i < lines.length; i++) {
      var lineNo = i + 1;
      var raw = lines[i];
      if (raw.length > ctx.limits.maxLineLength) {
        out.stats.total++;
        if (out.stats.total > ctx.limits.maxRules) {
          throw codedError('RULE_TOO_MANY',
            '规则数量超过上限 ' + ctx.limits.maxRules + ' 条（第 ' + lineNo + ' 行）');
        }
        addError(out, lineNo, 'line_too_long',
          '行长度超过上限 ' + ctx.limits.maxLineLength + ' 字符', { source: shortSource(raw.trim()) });
        continue;
      }
      var line = raw.trim();
      if (line === '' || line.charAt(0) === '!' || line.charAt(0) === '#' ||
          line.charAt(0) === '[') {
        continue;
      }

      countEntry(out, ctx, lineNo, line);
      var source = line;
      var exception = false;
      if (line.indexOf('@@') === 0) {
        exception = true;
        line = line.slice(2).trim();
      }
      if (line === '') {
        addError(out, lineNo, 'invalid_condition', '规则为空', { source: source });
        continue;
      }
      // `$` options are ignored (documented in the module header).
      if (line.charAt(0) === '/') {
        // A regex line may carry trailing $options after its closing slash;
        // `$` anchors inside the regex itself are preserved.
        var close = line.lastIndexOf('/');
        if (close > 0) {
          var afterRegex = line.slice(close + 1);
          if (afterRegex !== '' && afterRegex.charAt(0) === '$') {
            line = line.slice(0, close + 1);
          }
        }
      } else {
        var dollar = line.indexOf('$');
        if (dollar >= 0) line = line.slice(0, dollar).trim();
      }
      if (line === '') {
        addError(out, lineNo, 'invalid_condition', '规则在去掉 $ 选项后为空', { source: source });
        continue;
      }
      var fields = autoProxyBodyToFields(line);
      if (fields.error) {
        addError(out, lineNo, 'invalid_condition', fields.error, { source: source });
        continue;
      }
      var rule = finalizeRule(out, ctx, { line: lineNo, source: source, collectOnly: true },
        fields.conditionType, fields.pattern,
        exception ? ctx.exceptionTarget : ctx.defaultTarget, '');
      if (rule) {
        var item = { rule: rule, line: lineNo };
        if (exception) exceptions.push(item);
        else normals.push(item);
      }
    }

    // Exception rules take priority, mirroring upstream AutoProxy.parse which
    // returns exclusive_rules.concat(normal_rules).
    var ordered = exceptions.concat(normals);
    for (var j = 0; j < ordered.length; j++) {
      var entry = ordered[j].rule;
      var key = ruleKey(entry);
      if (out.seen[key]) {
        out.duplicates.push({
          line: ordered[j].line,
          conditionType: entry.conditionType,
          pattern: entry.pattern,
          targetName: entry.targetName
        });
        out.stats.duplicates++;
        continue;
      }
      out.seen[key] = true;
      out.rules.push(entry);
      out.stats.accepted++;
    }
    return out;
  }

  /* ------------------------------------------------------------ omega json */

  function parseOmegaJson(text, ctx) {
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      throw codedError('RULE_INVALID_JSON', 'Omega 规则 JSON 解析失败：' + e.message,
        { cause: e });
    }
    var list = null;
    if (Array.isArray(parsed)) list = parsed;
    else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.rules)) list = parsed.rules;
    if (!list) {
      throw codedError('RULE_INVALID_JSON', 'Omega 规则 JSON 应为规则数组或 {rules: [...]}');
    }
    if (list.length > ctx.limits.maxRules) {
      throw codedError('RULE_TOO_MANY', '规则数量超过上限 ' + ctx.limits.maxRules + ' 条',
        { limit: ctx.limits.maxRules });
    }
    var out = createCollector();
    for (var i = 0; i < list.length; i++) {
      var lineNo = i + 1;
      out.stats.total++;
      var raw = list[i];
      var source = (function () {
        try { return shortSource(JSON.stringify(raw)); } catch (e) { return ''; }
      }());
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        addError(out, lineNo, 'invalid_entry', '规则条目必须是对象',
          { source: source, entry: lineNo });
        continue;
      }
      var rawType;
      var rawPattern;
      var rawTarget;
      var rawNote = raw.note;
      if (raw.condition && typeof raw.condition === 'object' && !Array.isArray(raw.condition)) {
        rawType = raw.condition.conditionType;
        var stored = compoundConditionToFields(raw.condition);
        if (raw.condition.pattern !== undefined) rawPattern = raw.condition.pattern;
        else rawPattern = stored ? stored.pattern : '';
        rawTarget = raw.targetName !== undefined ? raw.targetName :
          (raw.profileName !== undefined ? raw.profileName : raw.target);
      } else {
        rawType = raw.conditionType;
        var direct = compoundConditionToFields(raw);
        if (raw.pattern !== undefined) rawPattern = raw.pattern;
        else rawPattern = direct ? direct.pattern : '';
        rawTarget = raw.targetName !== undefined ? raw.targetName :
          (raw.profileName !== undefined ? raw.profileName :
            (raw.target !== undefined ? raw.target : raw.defaultProfileName));
      }
      if (rawPattern !== undefined && rawPattern !== null && typeof rawPattern !== 'string') {
        addError(out, lineNo, 'invalid_pattern', '匹配模式必须为字符串',
          { source: source, entry: lineNo });
        continue;
      }
      finalizeRule(out, ctx, { line: lineNo, source: source, entry: lineNo },
        rawType, rawPattern, rawTarget, rawNote);
    }
    return out;
  }

  /* --------------------------------------------------------------- parsing */

  function parseRules(text, options) {
    options = options || {};
    if (typeof text !== 'string') {
      throw codedError('RULE_TEXT_INVALID', '规则文本必须为字符串');
    }
    var limits = resolveLimits(options.limits);
    var format = normalizeFormatName(options.format);
    var src = text.replace(/^\uFEFF/, '');
    if (src.trim() === '') {
      throw codedError('RULE_EMPTY', '规则文本为空');
    }
    if (src.length > limits.maxTextLength) {
      throw codedError('RULE_TEXT_TOO_LONG',
        '规则文本超过上限 ' + limits.maxTextLength + ' 字符', { limit: limits.maxTextLength });
    }
    if (format === 'auto') format = detectFormat(src);
    var ctx = {
      limits: limits,
      defaultTarget: trimName(options.defaultTarget),
      exceptionTarget: trimName(options.exceptionTarget) || trimName(options.defaultTarget),
      validateTarget: typeof options.validateTarget === 'function' ? options.validateTarget : null,
      validateRule: typeof options.validateRule === 'function' ? options.validateRule : null
    };
    var out;
    if (format === 'switchy') out = parseSwitchy(src, ctx);
    else if (format === 'autoproxy') out = parseAutoProxy(src, ctx);
    else out = parseOmegaJson(src, ctx);
    out.format = format;
    if (out.stats.total === 0 && out.errors.length === 0) {
      throw codedError('RULE_EMPTY', '规则文本中没有可导入的规则');
    }
    return out;
  }

  /* -------------------------------------------------------------- exporting */

  function normalizeExportFormat(format) {
    var f = String(format === null || format === undefined ? 'switchy' : format).trim().toLowerCase();
    if (f === '' || f === 'auto') return 'switchy';
    if (f === 'json' || f === 'omega-json' || f === 'omega_json') return 'omega';
    if (EXPORT_FORMATS.indexOf(f) < 0) {
      throw codedError('RULE_UNSUPPORTED_FORMAT', '不支持的规则集导出格式：' + String(format),
        { format: String(format) });
    }
    return f;
  }

  function prepareExportItems(rules, options) {
    if (!Array.isArray(rules)) {
      throw codedError('RULE_INVALID_RULES', '规则列表必须为数组');
    }
    var limits = resolveLimits(options && options.limits);
    if (rules.length > limits.maxRules) {
      throw codedError('RULE_TOO_MANY', '规则数量超过上限 ' + limits.maxRules + ' 条',
        { limit: limits.maxRules });
    }
    var items = [];
    var errors = [];
    for (var i = 0; i < rules.length; i++) {
      var result = normalizeRuleInput(rules[i]);
      if (result.error) {
        errors.push({
          line: i + 1,
          index: i,
          reason: result.error.reason,
          message: result.error.message,
          code: 'RULE_INVALID_RULE'
        });
        continue;
      }
      items.push({ rule: result.rule, index: i });
    }
    return { items: items, errors: errors };
  }

  function escapeSwitchyLine(condText) {
    var first = condText.charAt(0);
    if (';#@![:'.indexOf(first) >= 0) return ': ' + condText;
    return condText;
  }

  function switchyConditionText(rule) {
    var type = rule.conditionType;
    var pattern = rule.pattern;
    if (type === 'TrueCondition') return '*';
    if (type === 'FalseCondition') return 'FalseCondition:';
    if (type === 'HostWildcardCondition') {
      var plainSafe = pattern !== '' && !/\s/.test(pattern) &&
        ';#@![:'.indexOf(pattern.charAt(0)) < 0 && pattern !== '*';
      if (plainSafe) return pattern;
      return 'HostWildcardCondition: ' + pattern;
    }
    return type + ': ' + pattern;
  }

  function exportSwitchyRules(items, options) {
    var lines = [];
    var errors = [];
    var count = 0;
    for (var i = 0; i < items.length; i++) {
      var rule = items[i].rule;
      var lineNo = items[i].index + 1;
      if (rule.pattern.indexOf(' +') >= 0) {
        errors.push({
          line: lineNo, index: items[i].index, reason: 'unsupported_pattern',
          message: '匹配模式含有 " +" 序列，无法用 Switchy 行格式安全表达',
          code: 'RULE_EXPORT_SKIPPED'
        });
        continue;
      }
      var condText = switchyConditionText(rule);
      var line = escapeSwitchyLine(condText) + ' +' + rule.targetName;
      if (rule.note) {
        var noteLine = '@note ' + String(rule.note).replace(/[\r\n]+/g, ' ');
        lines.push(noteLine);
      }
      lines.push(line);
      count++;
    }
    var text = lines.length ? lines.join('\n') + '\n' : '';
    return { text: text, count: count, errors: errors };
  }

  function autoProxyBodyForRule(rule, options) {
    var defaultTarget = trimName(options && options.defaultTarget);
    if (rule.targetName !== defaultTarget) {
      return { skipped: 'non_default_target', message: 'AutoProxy 没有目标列，只能导出目标为 defaultTarget 的规则' };
    }
    var type = rule.conditionType;
    var pattern = rule.pattern;
    if (type === 'HostWildcardCondition') {
      var m = /^\*\.([^*|/^$@!\s]+)$/.exec(pattern);
      if (!m) return { skipped: 'unsupported_condition', message: '主机通配规则无法用 AutoProxy 表达：' + pattern };
      return { body: '||' + m[1] + '^' };
    }
    if (type === 'UrlWildcardCondition') {
      if (pattern.indexOf('|') >= 0 || /\s/.test(pattern)) {
        return { skipped: 'unsupported_condition', message: 'URL 通配规则含 | 或空白，无法用 AutoProxy 表达：' + pattern };
      }
      if (pattern.charAt(pattern.length - 1) === '*') {
        return { body: '|' + pattern.slice(0, -1) };
      }
      return { body: '|' + pattern + '|' };
    }
    if (type === 'UrlRegexCondition') {
      if (/[\r\n]/.test(pattern)) {
        return { skipped: 'unsupported_condition', message: '正则含换行，无法用 AutoProxy 表达' };
      }
      return { body: '/' + pattern + '/' };
    }
    if (type === 'KeywordCondition') {
      if (pattern === '' || /\*/.test(pattern) || /\$/.test(pattern) ||
          pattern.charAt(0) === '|' || pattern.charAt(0) === '/' ||
          pattern.charAt(0) === '@' || pattern.charAt(0) === '!') {
        return { skipped: 'unsupported_condition', message: '关键词无法用 AutoProxy 安全表达：' + pattern };
      }
      return { body: pattern };
    }
    return { skipped: 'unsupported_condition', message: '条件类型 ' + type + ' 无法用 AutoProxy 表达' };
  }

  function exportAutoProxyRules(items, options) {
    var lines = [];
    var errors = [];
    var count = 0;
    for (var i = 0; i < items.length; i++) {
      var rule = items[i].rule;
      var lineNo = items[i].index + 1;
      var result = autoProxyBodyForRule(rule, options);
      if (result.skipped) {
        errors.push({
          line: lineNo, index: items[i].index, reason: result.skipped,
          message: result.message, code: 'RULE_EXPORT_SKIPPED'
        });
        continue;
      }
      lines.push(result.body);
      count++;
    }
    var text = lines.length ? lines.join('\n') + '\n' : '';
    return { text: text, count: count, errors: errors };
  }

  function exportOmegaRules(items) {
    var list = [];
    for (var i = 0; i < items.length; i++) {
      var rule = items[i].rule;
      var entry = {
        conditionType: rule.conditionType,
        pattern: rule.pattern,
        targetName: rule.targetName
      };
      if (rule.note) entry.note = rule.note;
      list.push(entry);
    }
    var text = JSON.stringify(list, null, 2) + '\n';
    return { text: text, count: list.length, errors: [] };
  }

  /**
   * Export normalized (or stored) rules to text.
   * @returns {{text: String, format: String, count: Number, skipped: Number,
   *            errors: Array.<{line: Number, index: Number, reason: String,
   *            message: String, code: String}>}}
   */
  function exportRules(rules, options) {
    options = options || {};
    var format = normalizeExportFormat(options.format || 'switchy');
    var prepared = prepareExportItems(rules, options);
    var exported;
    if (format === 'switchy') exported = exportSwitchyRules(prepared.items, options);
    else if (format === 'autoproxy') exported = exportAutoProxyRules(prepared.items, options);
    else exported = exportOmegaRules(prepared.items);
    var errors = prepared.errors.concat(exported.errors);
    return {
      text: exported.text,
      format: format,
      count: exported.count,
      skipped: errors.length,
      errors: errors
    };
  }

  /**
   * Convert stored SwitchProfile rules into normalized rules.
   * Invalid entries are returned in `errors` (line = 1-based rule index).
   */
  function normalizeStoredRules(rules) {
    var list = [];
    var errors = [];
    var source = Array.isArray(rules) ? rules : [];
    for (var i = 0; i < source.length; i++) {
      var result = normalizeRuleInput(source[i]);
      if (result.error) {
        errors.push({
          line: i + 1, index: i, reason: result.error.reason,
          message: result.error.message, code: 'RULE_INVALID_RULE'
        });
        continue;
      }
      list.push(result.rule);
    }
    return { rules: list, errors: errors };
  }

  /* ------------------------------------------------------------ URL import */

  function headerValue(headers, name) {
    if (!headers) return '';
    if (typeof headers.get === 'function') {
      try { return headers.get(name) || ''; } catch (e) { return ''; }
    }
    var lower = String(name).toLowerCase();
    for (var key in headers) {
      if (Object.prototype.hasOwnProperty.call(headers, key) &&
          String(key).toLowerCase() === lower) {
        return headers[key] === null || headers[key] === undefined ? '' : String(headers[key]);
      }
    }
    return '';
  }

  function utf8ByteLength(text) {
    var str = String(text);
    if (typeof TextEncoder !== 'undefined') {
      try { return new TextEncoder().encode(str).length; } catch (e) { /* fall through */ }
    }
    if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') {
      return Buffer.byteLength(str, 'utf8');
    }
    var length = 0;
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code < 0x80) length++;
      else if (code < 0x800) length += 2;
      else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < str.length) { length += 4; i++; }
      else length += 3;
    }
    return length;
  }

  function decodeUtf8Bytes(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      try { return new TextDecoder('utf-8').decode(bytes); } catch (e) { /* fall through */ }
    }
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      return Buffer.from(bytes).toString('utf8');
    }
    var out = '';
    for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    try { return decodeURIComponent(escape(out)); } catch (e) { return out; }
  }

  /**
   * Validate a rule-set URL. Only https:// without inline credentials is
   * accepted; http/file/javascript/data/... are refused before any fetch.
   * @returns {{ok: Boolean, url?: String, code?: String, message?: String}}
   */
  function validateRuleUrl(input) {
    if (typeof input !== 'string') {
      return { ok: false, code: 'INVALID_URL', message: '规则地址必须为字符串' };
    }
    var raw = input.trim();
    if (raw === '') {
      return { ok: false, code: 'INVALID_URL', message: '规则地址不能为空' };
    }
    var parsed;
    try {
      parsed = new URL(raw);
    } catch (e) {
      return { ok: false, code: 'INVALID_URL', message: '规则地址格式无效：' + shortSource(raw) };
    }
    if (parsed.protocol !== 'https:') {
      return {
        ok: false, code: 'UNSUPPORTED_PROTOCOL',
        message: '仅支持 https:// 规则地址，不支持 ' + parsed.protocol,
        protocol: parsed.protocol
      };
    }
    if (!parsed.hostname) {
      return { ok: false, code: 'INVALID_URL', message: '规则地址缺少主机名' };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, code: 'INVALID_URL', message: '规则地址不能包含用户名或密码' };
    }
    return { ok: true, url: parsed.href };
  }

  /**
   * Strict Base64 decode (UTF-8). Returns null for malformed / non-canonical
   * input or invalid UTF-8 so callers can report PARSE_ERROR.
   */
  function tryBase64Decode(text) {
    var compact = String(text).replace(/^\uFEFF/, '').replace(/\s+/g, '');
    if (compact.length === 0 || compact.length % 4 !== 0) return null;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return null;
    var bytes = null;
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      try { bytes = Buffer.from(compact, 'base64'); } catch (e) { return null; }
    } else if (typeof atob === 'function') {
      try {
        var binary = atob(compact);
        bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      } catch (e) { return null; }
    } else {
      return null;
    }
    if (!bytes || bytes.length === 0) return null;
    if (typeof TextDecoder !== 'undefined') {
      try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch (e) { return null; }
    }
    return decodeUtf8Bytes(bytes);
  }

  function looksLikeRuleLine(line) {
    if (line.indexOf(' +') >= 0) return true;
    if (/^@(with|note)\b/i.test(line)) return true;
    if (line.charAt(0) === '!' || line.indexOf(': ') === 0) return true;
    var tokens = splitColumns(line);
    if (tokens.length === 0) return false;
    var first = tokens[0];
    if (first.length > 1 && first.charAt(first.length - 1) === ':' &&
        normalizeType(first.slice(0, -1))) {
      return true;
    }
    if (first === '*' || first.indexOf('*') >= 0 ||
        first.indexOf('.') >= 0 || first.indexOf('://') >= 0) {
      return true;
    }
    return false;
  }

  /**
   * Detect the rule-set content and normalize it for parseRules:
   *   GFWList Base64 (decodes to "[AutoProxy...") -> decoded AutoProxy text
   *   plaintext AutoProxy / Switchy / Omega JSON  -> unchanged
   * Throws coded EMPTY / PARSE_ERROR for empty or unrecognizable content.
   * @returns {{format: String, text: String, decoded: Boolean,
   *            encoding: String, sourceFormat: String}}
   */
  function classifyRuleContent(input) {
    if (typeof input !== 'string') {
      throw codedError('PARSE_ERROR', '规则内容必须为文本');
    }
    var src = input.replace(/^\uFEFF/, '');
    if (src.trim() === '') throw codedError('EMPTY', '规则内容为空');
    var trimmed = src.replace(/^\s+/, '');
    var compact = trimmed.replace(/\s+/g, '');
    // "[AutoProxy" in Base64 always starts with this prefix (same magic used
    // by omega-pac RuleList.AutoProxy). Line-wrapped GFWList files are common.
    var b64Prefix = compact.indexOf('W0F1dG9Qcm94') === 0;
    var b64Shape = compact.length >= 16 && compact.length % 4 === 0 &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(compact);
    if (b64Prefix || b64Shape) {
      var decoded = tryBase64Decode(trimmed);
      if (decoded !== null) {
        var dtrim = decoded.replace(/^\uFEFF/, '').replace(/^\s+/, '');
        if (dtrim.indexOf('[AutoProxy') === 0) {
          return {
            format: 'autoproxy', text: dtrim, decoded: true,
            encoding: 'base64', sourceFormat: 'gfwlist'
          };
        }
        if (b64Prefix) {
          throw codedError('PARSE_ERROR', 'GFWList Base64 解码结果缺少 [AutoProxy] 头');
        }
      } else if (b64Prefix) {
        throw codedError('PARSE_ERROR', 'GFWList Base64 内容无效或已损坏');
      } else if (b64Shape && compact.length >= 64) {
        // A long Base64-looking blob that cannot be decoded is a corrupted
        // list rather than rule text (rules contain '.', ':', '*' etc.).
        throw codedError('PARSE_ERROR', 'Base64 规则内容无效或已损坏');
      }
    }
    if (trimmed.indexOf('[AutoProxy') === 0) {
      return {
        format: 'autoproxy', text: src, decoded: false,
        encoding: 'identity', sourceFormat: 'autoproxy'
      };
    }
    if (trimmed.indexOf('[SwitchyOmega') === 0) {
      return {
        format: 'switchy', text: src, decoded: false,
        encoding: 'identity', sourceFormat: 'switchy'
      };
    }
    var first = trimmed.charAt(0);
    if (first === '[' || first === '{') {
      return {
        format: 'omega', text: src, decoded: false,
        encoding: 'identity', sourceFormat: 'omega'
      };
    }
    if (detectFormat(src) === 'autoproxy') {
      return {
        format: 'autoproxy', text: src, decoded: false,
        encoding: 'identity', sourceFormat: 'autoproxy'
      };
    }
    // detectFormat falls back to switchy for anything unknown. For URL content
    // require at least one rule-looking line so garbled/invalid Base64 fails
    // with PARSE_ERROR instead of importing one bogus host rule.
    var lines = splitLines(src);
    var meaningful = 0;
    var ruleLike = false;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (line === '' || line.charAt(0) === '!' || line.charAt(0) === '#' ||
          line.charAt(0) === ';' || line.charAt(0) === '[') {
        continue;
      }
      meaningful++;
      if (!ruleLike && looksLikeRuleLine(line)) ruleLike = true;
    }
    if (meaningful === 0) throw codedError('EMPTY', '规则内容中没有可导入的规则');
    if (!ruleLike) {
      throw codedError('PARSE_ERROR', '无法识别规则集内容（不是 GFWList/AutoProxy/Switchy/Omega JSON）');
    }
    return {
      format: 'switchy', text: src, decoded: false,
      encoding: 'identity', sourceFormat: 'switchy'
    };
  }

  function readBodyLimited(res, maxBytes) {
    function doneBytes(bytes) {
      if (bytes.length > maxBytes) return { ok: false, tooLarge: true, bytes: bytes.length };
      return { ok: true, bytes: bytes.length, text: decodeUtf8Bytes(bytes) };
    }
    if (res && res.body && typeof res.body.getReader === 'function') {
      var reader;
      try { reader = res.body.getReader(); } catch (e) {
        return Promise.resolve({ ok: false, error: '无法读取响应体' });
      }
      var chunks = [];
      var total = 0;
      function pump() {
        return Promise.resolve(reader.read()).then(function (step) {
          if (!step || step.done) {
            var merged = new Uint8Array(total);
            var offset = 0;
            for (var i = 0; i < chunks.length; i++) {
              merged.set(chunks[i], offset);
              offset += chunks[i].length;
            }
            return doneBytes(merged);
          }
          var value = step.value;
          if (typeof value === 'string') {
            if (typeof TextEncoder !== 'undefined') value = new TextEncoder().encode(value);
            else value = new Uint8Array(utf8ByteLength(value));
          } else if (!(value instanceof Uint8Array)) {
            value = new Uint8Array(value);
          }
          total += value.length;
          if (total > maxBytes) {
            try { if (typeof reader.cancel === 'function') reader.cancel(); } catch (e) { /* ignore */ }
            return { ok: false, tooLarge: true, bytes: total };
          }
          chunks.push(value);
          return pump();
        });
      }
      return pump();
    }
    if (res && typeof res.arrayBuffer === 'function') {
      return Promise.resolve(res.arrayBuffer()).then(function (buffer) {
        return doneBytes(new Uint8Array(buffer));
      });
    }
    if (res && typeof res.text === 'function') {
      return Promise.resolve(res.text()).then(function (text) {
        var str = text === null || text === undefined ? '' : String(text);
        var length = utf8ByteLength(str);
        if (length > maxBytes) return { ok: false, tooLarge: true, bytes: length };
        return { ok: true, bytes: length, text: str };
      });
    }
    return Promise.resolve({ ok: false, error: '响应没有可读取的正文' });
  }

  /**
   * Download rule text from an https URL (GET, credentials omitted). Redirects
   * are followed manually so every hop is validated (https only, at most
   * options.maxRedirects hops) before it is requested. Rejects with coded
   * Errors: INVALID_URL, UNSUPPORTED_PROTOCOL, TOO_MANY_REDIRECTS,
   * REDIRECT_ERROR, TIMEOUT, TOO_LARGE, HTTP_ERROR, NETWORK, EMPTY.
   */
  function fetchRuleText(input, options) {
    options = options || {};
    var checked = validateRuleUrl(input);
    if (!checked.ok) {
      return Promise.reject(codedError(checked.code, checked.message, {
        url: typeof input === 'string' ? shortSource(input) : null,
        protocol: checked.protocol
      }));
    }
    var fetchImpl = options.fetchImpl || options.fetch ||
      (typeof fetch === 'function' ? fetch : null);
    if (typeof fetchImpl !== 'function') {
      return Promise.reject(codedError('NETWORK', '当前环境不支持 fetch，无法下载规则集'));
    }
    var maxBytes = positiveInt(options.maxBytes, MAX_DOWNLOAD_BYTES);
    var maxRedirects = (typeof options.maxRedirects === 'number' &&
      isFinite(options.maxRedirects) && options.maxRedirects >= 0) ?
      Math.floor(options.maxRedirects) : MAX_REDIRECTS;
    var timeoutMs = (typeof options.timeoutMs === 'number' &&
      isFinite(options.timeoutMs) && options.timeoutMs >= 0) ?
      options.timeoutMs : FETCH_TIMEOUT_MS;
    var AbortCtl = options.AbortController ||
      (typeof AbortController === 'function' ? AbortController : null);
    var requestedUrl = checked.url;
    var current = requestedUrl;
    var redirects = 0;
    var controller = null;
    var timer = null;
    var settled = false;
    var timedOut = false;

    return new Promise(function (resolve, reject) {
      function clearTimer() {
        if (timer) { clearTimeout(timer); timer = null; }
      }
      function fail(err) {
        if (settled) return;
        settled = true;
        clearTimer();
        reject(err);
      }
      function succeed(value) {
        if (settled) return;
        settled = true;
        clearTimer();
        resolve(value);
      }
      function failFrom(err) {
        if (settled) return;
        if (err && err.code) { fail(err); return; }
        if (timedOut || (err && err.name === 'AbortError')) {
          fail(codedError('TIMEOUT', '规则下载超时（超过 ' + timeoutMs + ' 毫秒）',
            { timeoutMs: timeoutMs }));
          return;
        }
        var reason = err && err.message ? err.message : String(err);
        var wrapped = codedError('NETWORK', '规则下载失败：' + reason, { url: current });
        wrapped.cause = err;
        fail(wrapped);
      }
      if (timeoutMs > 0) {
        timer = setTimeout(function () {
          timedOut = true;
          try { if (controller && typeof controller.abort === 'function') controller.abort(); }
          catch (e) { /* ignore */ }
          fail(codedError('TIMEOUT', '规则下载超时（超过 ' + timeoutMs + ' 毫秒）',
            { timeoutMs: timeoutMs }));
        }, timeoutMs);
      }
      if (AbortCtl) {
        try { controller = new AbortCtl(); } catch (e) { controller = null; }
      }

      function run() {
        if (settled) return Promise.resolve(null);
        var init = {
          method: 'GET',
          redirect: 'manual',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          cache: 'no-store'
        };
        if (controller && controller.signal) init.signal = controller.signal;
        return Promise.resolve().then(function () {
          return fetchImpl(current, init);
        }).then(function (res) {
          if (settled) return null;
          if (!res) throw codedError('NETWORK', '规则下载失败：无响应');
          var status = typeof res.status === 'number' ? res.status : (res.ok ? 200 : 0);
          var location = headerValue(res.headers, 'location').trim();
          var isRedirect = res.type === 'opaqueredirect' || status === 301 ||
            status === 302 || status === 303 || status === 307 || status === 308 ||
            (location !== '' && status >= 300 && status < 400);
          if (isRedirect) {
            if (location === '') {
              throw codedError('REDIRECT_ERROR',
                res.type === 'opaqueredirect'
                  ? '规则下载遇到无法读取目标地址的重定向（opaqueredirect）'
                  : '规则下载失败：重定向响应缺少 Location 头',
                { status: status, url: current });
            }
            var next;
            try {
              next = new URL(location, current);
            } catch (e) {
              throw codedError('INVALID_URL', '规则重定向目标无效：' + shortSource(location),
                { url: current });
            }
            if (next.protocol !== 'https:') {
              throw codedError('UNSUPPORTED_PROTOCOL',
                '规则重定向目标不是 https，已拒绝转发：' + next.protocol,
                { protocol: next.protocol, url: current });
            }
            if (!next.hostname) {
              throw codedError('INVALID_URL', '规则重定向目标缺少主机名', { url: current });
            }
            if (next.username || next.password) {
              throw codedError('INVALID_URL', '规则重定向目标不能包含用户名或密码',
                { url: current });
            }
            redirects++;
            if (redirects > maxRedirects) {
              throw codedError('TOO_MANY_REDIRECTS',
                '规则地址重定向次数过多（最多 ' + maxRedirects + ' 次）',
                { maxRedirects: maxRedirects, redirects: redirects });
            }
            current = next.href;
            return run();
          }
          var ok = res.ok === true || (status >= 200 && status < 300);
          if (!ok) {
            throw codedError('HTTP_ERROR', '规则下载失败：HTTP ' + status,
              { status: status, url: current });
          }
          var declared = headerValue(res.headers, 'content-length').trim();
          if (/^\d+$/.test(declared) && parseInt(declared, 10) > maxBytes) {
            throw codedError('TOO_LARGE',
              '规则内容超过大小上限（' + maxBytes + ' 字节）',
              { maxBytes: maxBytes, length: parseInt(declared, 10) });
          }
          return readBodyLimited(res, maxBytes).then(function (body) {
            if (settled) return null;
            if (!body.ok) {
              if (body.tooLarge) {
                throw codedError('TOO_LARGE',
                  '规则内容超过大小上限（' + maxBytes + ' 字节）',
                  { maxBytes: maxBytes, length: body.bytes });
              }
              throw codedError('NETWORK', '规则下载失败：' + (body.error || '响应读取失败'),
                { url: current });
            }
            var text = body.text === null || body.text === undefined ? '' : String(body.text);
            if (text.replace(/^\uFEFF/, '').trim() === '') {
              throw codedError('EMPTY', '规则下载结果为空', { url: current });
            }
            return {
              text: text,
              url: current,
              requestedUrl: requestedUrl,
              redirects: redirects,
              bytes: body.bytes,
              contentType: headerValue(res.headers, 'content-type')
            };
          });
        });
      }

      var started;
      try {
        started = run();
      } catch (e) {
        failFrom(e);
        return;
      }
      Promise.resolve(started).then(succeed, failFrom);
    });
  }

  return {
    MAX_RULES: MAX_RULES,
    MAX_LINE_LENGTH: MAX_LINE_LENGTH,
    MAX_TEXT_LENGTH: MAX_TEXT_LENGTH,
    MAX_REDIRECTS: MAX_REDIRECTS,
    FETCH_TIMEOUT_MS: FETCH_TIMEOUT_MS,
    MAX_DOWNLOAD_BYTES: MAX_DOWNLOAD_BYTES,
    URL_MAX_RULES: URL_MAX_RULES,
    FORMATS: FORMATS,
    EXPORT_FORMATS: EXPORT_FORMATS,
    CONDITION_TYPES: CONDITION_TYPES,
    normalizeType: normalizeType,
    inferType: inferType,
    detectFormat: detectFormat,
    parseRules: parseRules,
    exportRules: exportRules,
    normalizeRuleInput: normalizeRuleInput,
    normalizeStoredRules: normalizeStoredRules,
    compoundConditionToFields: compoundConditionToFields,
    ruleKey: ruleKey,
    validateRuleUrl: validateRuleUrl,
    tryBase64Decode: tryBase64Decode,
    classifyRuleContent: classifyRuleContent,
    fetchRuleText: fetchRuleText
  };
}));
