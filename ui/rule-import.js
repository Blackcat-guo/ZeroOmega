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
 * Limits / safety
 * ---------------
 *   MAX_RULES (5000 entries), MAX_LINE_LENGTH (2048 chars, overlong lines are
 *   reported as `line_too_long` errors and never parsed), MAX_TEXT_LENGTH
 *   (1 MiB chars).  Limits can be overridden via options.limits for tests.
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
        fields.conditionType, fields.pattern, exception ? ctx.defaultTarget : ctx.defaultTarget, '');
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

  return {
    MAX_RULES: MAX_RULES,
    MAX_LINE_LENGTH: MAX_LINE_LENGTH,
    MAX_TEXT_LENGTH: MAX_TEXT_LENGTH,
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
    ruleKey: ruleKey
  };
}));
