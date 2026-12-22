'use strict';
(function initExclusionRules(root) {
  const PLATFORMS = ['all', 'learn', 'rain', 'oj'];
  const MATCH_TYPES = ['exact', 'prefix', 'contains', 'regex'];
  const COURSE_MATCH_TYPES = ['exact', 'prefix', 'contains', 'regex'];
  const PLATFORM_LABELS = { all: '全部平台', learn: '网络学堂', rain: '荷塘雨课堂', oj:'Tyche OJ' };
  const MATCH_LABELS = { exact: '完全匹配', prefix: '前缀匹配', contains: '包含匹配', regex: '正则表达式' };
  const COURSE_MATCH_LABELS = { exact: '精确', prefix: '前缀', contains: '包含', regex: '正则' };

  const DEFAULT_RULES = [
    {
      id: 'builtin-econ-midterm-review',
      enabled: true,
      platform: 'learn',
      course: '经济学原理',
      courseMatch: 'prefix',
      matchType: 'regex',
      pattern: '^期中考试查卷(报名)?$'
    },
    {
      id: 'builtin-oj-ungraded',
      enabled: true,
      platform: 'oj',
      course: '',
      matchType: 'regex',
      pattern: '不计分|不计入(?:总分|成绩)'
    }
  ];

  function cloneRule(rule) {
    const out = {
      id: rule.id,
      enabled: !!rule.enabled,
      platform: rule.platform,
      course: rule.course,
      matchType: rule.matchType,
      pattern: rule.pattern
    };
    if (rule.course && rule.courseMatch && rule.courseMatch !== 'exact') {
      out.courseMatch = rule.courseMatch;
    }
    return out;
  }

  function defaultRules() {
    return DEFAULT_RULES.map(cloneRule);
  }

  function generateId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return 'rule-' + crypto.randomUUID();
    }
    return 'rule-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function validateRule(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, error: '规则格式必须是对象' };
    }
    const platform = input.platform == null || input.platform === '' ? 'all' : String(input.platform);
    if (!PLATFORMS.includes(platform)) {
      return { ok: false, error: '来源平台无效，仅支持 all / learn / rain / oj' };
    }
    const course = input.course == null ? '' : String(input.course).trim();
    if (course.length > 300) {
      return { ok: false, error: '课程名称过长（最多 300 字）' };
    }
    const courseMatchRaw = input.courseMatch == null || input.courseMatch === '' ? 'exact' : String(input.courseMatch);
    if (!COURSE_MATCH_TYPES.includes(courseMatchRaw)) {
      return { ok: false, error: '课程匹配方式无效' };
    }
    const courseMatch = course ? courseMatchRaw : 'exact';

    const pattern = input.pattern == null ? '' : String(input.pattern);
    if (pattern.length > 500) {
      return { ok: false, error: '匹配内容过长（最多 500 字）' };
    }
    const hasPattern = pattern.trim().length > 0;
    const matchTypeRaw = input.matchType == null || input.matchType === ''
      ? (hasPattern ? 'contains' : 'exact')
      : String(input.matchType);
    if (!MATCH_TYPES.includes(matchTypeRaw)) {
      return { ok: false, error: '匹配方式无效，仅支持 exact / prefix / contains / regex' };
    }

    if (!course && !hasPattern) {
      return { ok: false, error: '课程名称和匹配内容不能同时为空' };
    }
    if (course && courseMatch === 'regex') {
      try { new RegExp(course); }
      catch (e) { return { ok: false, error: '课程名称正则表达式无效：' + (e?.message || '语法错误') }; }
    }
    if (hasPattern && matchTypeRaw === 'regex') {
      try { new RegExp(pattern); }
      catch (e) { return { ok: false, error: '正则表达式无效：' + (e?.message || '语法错误') }; }
    }

    const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : generateId();
    const enabled = input.enabled === undefined ? true : !!input.enabled;
    const rule = {
      id,
      enabled,
      platform,
      course,
      matchType: matchTypeRaw,
      pattern: hasPattern ? pattern : ''
    };
    if (course && courseMatch !== 'exact') rule.courseMatch = courseMatch;
    return { ok: true, rule };
  }

  function normalizeStoredRules(stored) {
    if (stored === undefined) return defaultRules();
    if (!Array.isArray(stored)) return defaultRules();
    const seen = new Set();
    const out = [];
    for (const raw of stored) {
      const res = validateRule(raw);
      if (!res.ok) continue;
      if (seen.has(res.rule.id)) res.rule.id = generateId();
      seen.add(res.rule.id);
      out.push(res.rule);
    }
    return out;
  }

  function matchText(text, pattern, matchType) {
    const value = String(text ?? '');
    if (matchType === 'exact') return value === pattern;
    if (matchType === 'prefix') return value.startsWith(pattern);
    if (matchType === 'contains') return value.includes(pattern);
    if (matchType === 'regex') {
      try { return new RegExp(pattern).test(value); }
      catch { return false; }
    }
    return false;
  }

  function matchesRule(item, site, rule, { ignoreEnabled = false } = {}) {
    if (!item || !rule) return false;
    if (!ignoreEnabled && !rule.enabled) return false;
    if (rule.platform !== 'all' && rule.platform !== site) return false;
    const hasCourse = Boolean(rule.course && rule.course.trim());
    const hasPattern = Boolean(rule.pattern && rule.pattern.trim());
    if (!hasCourse && !hasPattern) return false;
    if (hasCourse) {
      const cm = rule.courseMatch || 'exact';
      if (!matchText(item.course, rule.course, cm)) return false;
    }
    if (hasPattern) {
      if (!matchText(item.title, rule.pattern, rule.matchType)) return false;
    }
    return true;
  }

  function findMatchingRule(item, site, rules) {
    if (!Array.isArray(rules)) return null;
    for (const rule of rules) {
      if (matchesRule(item, site, rule)) return rule;
    }
    return null;
  }

  function describeRule(rule) {
    const parts = [PLATFORM_LABELS[rule.platform] || rule.platform];
    if (rule.course) {
      const cm = rule.courseMatch && rule.courseMatch !== 'exact'
        ? COURSE_MATCH_LABELS[rule.courseMatch] + ':'
        : '';
      parts.push('课程 ' + cm + '「' + rule.course + '」');
    } else {
      parts.push('全部课程');
    }
    if (rule.pattern && rule.pattern.trim()) {
      parts.push((MATCH_LABELS[rule.matchType] || rule.matchType) + '「' + rule.pattern + '」');
    } else {
      parts.push('整门课程');
    }
    return parts.join(' · ');
  }

  function stripExclusionMeta(item) {
    if (!item || typeof item !== 'object') return item;
    const copy = { ...item };
    delete copy.reason;
    delete copy.ruleId;
    return copy;
  }

  function extractRawSource(source) {
    if (!source || typeof source !== 'object') return source;
    const items = [];
    const seen = new Set();
    for (const list of [source.items, source.excluded]) {
      for (const raw of list ?? []) {
        const clean = stripExclusionMeta(raw);
        const identity = (clean.key ?? '') + '\0' + (clean.sourceId ?? '');
        if (seen.has(identity)) continue;
        seen.add(identity);
        items.push(clean);
      }
    }
    return { ...source, items, excluded: [] };
  }

  function extractRawReport(report) {
    if (!report || typeof report !== 'object' || !report.results) return null;
    const results = {};
    for (const [site, source] of Object.entries(report.results)) {
      results[site] = extractRawSource(source);
    }
    return { ...report, results };
  }

  function applyRulesToSite(site, rawSource, rules) {
    if (!rawSource || typeof rawSource !== 'object') return rawSource;
    const items = [];
    const excluded = [];
    const activeByCourse = new Map();
    for (const raw of rawSource.items ?? []) {
      const item = stripExclusionMeta(raw);
      const matched = findMatchingRule(item, site, rules);
      if (matched) {
        excluded.push({ ...item, ruleId: matched.id, reason: describeRule(matched) });
      } else {
        items.push(item);
        activeByCourse.set(item.courseId, (activeByCourse.get(item.courseId) || 0) + 1);
      }
    }
    const coverage = Array.isArray(rawSource.coverage)
      ? rawSource.coverage.map(c => (c.ok ? { ...c, count: activeByCourse.get(c.id) || 0 } : { ...c }))
      : rawSource.coverage;
    return { ...rawSource, coverage, items, excluded };
  }

  function applyRulesToReport(rawReport, rules) {
    if (!rawReport || typeof rawReport !== 'object' || !rawReport.results) return null;
    const results = {};
    for (const [site, source] of Object.entries(rawReport.results)) {
      results[site] = applyRulesToSite(site, source, rules);
    }
    return { ...rawReport, results };
  }

  function applyRulesToGood(goodRaw, rules) {
    if (!goodRaw || typeof goodRaw !== 'object') return {};
    const out = {};
    for (const [site, entry] of Object.entries(goodRaw)) {
      if (!entry || !Array.isArray(entry.items)) continue;
      out[site] = {
        at: entry.at,
        items: entry.items.map(stripExclusionMeta).filter(item => !findMatchingRule(item, site, rules))
      };
    }
    return out;
  }

  function collectMatchedItems(rawReport, rule) {
    const matched = { learn: [], rain: [] };
    if (!rawReport?.results || !rule) return matched;
    for (const site of ['learn', 'rain']) {
      const source = rawReport.results[site];
      if (!source || !Array.isArray(source.items)) continue;
      for (const raw of source.items) {
        const item = stripExclusionMeta(raw);
        if (matchesRule(item, site, rule, { ignoreEnabled: true })) {
          matched[site].push(item);
        }
      }
    }
    return matched;
  }

  function escapeRegex(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  const ZH_NUM_CLASS = '[一二三四五六七八九十百零两]';
  const ZH_OR_DIGIT = '(?:\\d+|[一二三四五六七八九十百零两]+)';
  const SEQ_KEYWORDS = '练习|作业|习题|实验|测验|小测|测试|考试|讨论|报告|周记|任务|思考题|打卡|签到|预习|复习|讲义|单元|模块|专题|项目|阶段|讲|章|节|周|次|回|期';

  const SERIES_PATTERNS = [
    // Full numeric date YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD
    {
      kind: 'date',
      re: /(?<!\d)\d{4}([-/.])\d{1,2}\1\d{1,2}(?!\d)/g,
      toRegex: m => '\\d{4}' + escapeRegex(m[1]) + '\\d{1,2}' + escapeRegex(m[1]) + '\\d{1,2}'
    },
    // Chinese full date YYYY年M月D日/号
    {
      kind: 'date',
      re: /\d{4}年\d{1,2}月\d{1,2}[日号]?/g,
      toRegex: () => '\\d{4}年\\d{1,2}月\\d{1,2}[日号]?'
    },
    // Compact 8-digit date YYYYMMDD (1900-2099)
    {
      kind: 'date',
      re: /(?<!\d)(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?!\d)/g,
      toRegex: () => '\\d{8}'
    },
    // Chinese month-day date (Arabic or Chinese numerals)
    {
      kind: 'date',
      re: new RegExp('(?:\\d{1,2}|' + ZH_NUM_CLASS + '+)月(?:\\d{1,2}|' + ZH_NUM_CLASS + '+)[日号]', 'g'),
      toRegex: () => '\\d{1,2}月\\d{1,2}[日号]'
    },
    // Chinese year-month
    {
      kind: 'date',
      re: /\d{4}年\d{1,2}月/g,
      toRegex: () => '\\d{4}年\\d{1,2}月'
    },
    // Multi-part dotted/hyphenated/slashed numbers (dates like 10-15, 10/15, 10.15 or sections like 3.2, 1.2.3)
    {
      kind: 'date',
      re: /(?<!\d)\d{1,2}([-/.])\d{1,2}(?:\1\d{1,2})*(?!\d)/g,
      toRegex: m => {
        const sep = escapeRegex(m[1]);
        const count = m[0].split(m[1]).length;
        return Array.from({ length: count }, () => '\\d+').join(sep);
      }
    },
    // Weekday token (周X / 星期X)
    {
      kind: 'date',
      re: /(星期|周)[一二三四五六日天]/g,
      toRegex: m => escapeRegex(m[1]) + '[一二三四五六日天]'
    },
    // Chinese ordinal 第N / 第十二
    {
      kind: 'seq',
      re: new RegExp('第(?:\\d+|' + ZH_NUM_CLASS + '+)', 'g'),
      toRegex: () => '第' + ZH_OR_DIGIT
    },
    // Parenthesized Chinese numeral （一） / (十二)
    {
      kind: 'seq',
      re: new RegExp('(?<=[（(])' + ZH_NUM_CLASS + '+(?=[）)])', 'g'),
      toRegex: () => ZH_OR_DIGIT
    },
    // Keyword followed by Chinese numeral (e.g. 练习一, 实验三)
    {
      kind: 'seq',
      re: new RegExp('(?<=' + SEQ_KEYWORDS + ')' + ZH_NUM_CLASS + '+', 'g'),
      toRegex: () => ZH_OR_DIGIT
    },
    // Leading Chinese numeral before 顿号 (e.g. 一、...)
    {
      kind: 'seq',
      re: new RegExp('^' + ZH_NUM_CLASS + '+(?=、)', 'g'),
      toRegex: () => ZH_OR_DIGIT
    },
    // Roman numerals after space/separator (II..XII, IV, etc.)
    {
      kind: 'seq',
      re: /(?<=[\s\-_#（(])(?:XII|XI|IX|IV|VIII|VII|VI|III|II|X|V|I)(?=$|[\s\-_）).：:])/g,
      toRegex: () => '(?:[IVX]+|\\d+)'
    },
    // General Arabic integer sequence
    {
      kind: 'seq',
      re: /\d+/g,
      toRegex: () => '\\d+'
    }
  ];

  function detectSeriesTokens(title) {
    const occupied = new Array(title.length).fill(false);
    const tokens = [];
    for (const def of SERIES_PATTERNS) {
      def.re.lastIndex = 0;
      let m;
      while ((m = def.re.exec(title)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        if (end <= start) continue;
        let overlap = false;
        for (let i = start; i < end; i++) {
          if (occupied[i]) { overlap = true; break; }
        }
        if (overlap) continue;
        // Refine Chinese numeral month-day regex if Chinese numerals were actually used
        let regex = def.toRegex(m);
        if (def.kind === 'date' && /[一二三四五六七八九十]/.test(m[0]) && m[0].includes('月')) {
          regex = ZH_OR_DIGIT + '月' + ZH_OR_DIGIT + '[日号]';
        }
        for (let i = start; i < end; i++) occupied[i] = true;
        tokens.push({ start, end, text: m[0], kind: def.kind, regex });
      }
    }
    tokens.sort((a, b) => a.start - b.start);
    return tokens;
  }

  function buildRegexFromTokens(title, tokens, limitEnd = title.length, anchoredEnd = true) {
    let out = '^';
    let pos = 0;
    for (const t of tokens) {
      if (t.start >= limitEnd) break;
      const tokenEnd = Math.min(t.end, limitEnd);
      if (t.start > pos) out += escapeRegex(title.slice(pos, t.start));
      out += t.regex;
      pos = tokenEnd;
    }
    if (pos < limitEnd) out += escapeRegex(title.slice(pos, limitEnd));
    if (anchoredEnd) out += '$';
    return out;
  }

  function longestCommonPrefix(a, b) {
    let i = 0;
    const max = Math.min(a.length, b.length);
    while (i < max && a[i] === b[i]) i++;
    return a.slice(0, i);
  }

  function suggestSeriesCandidates(item, site, allEntries = []) {
    const title = String(item?.title ?? '');
    const course = String(item?.course ?? '');
    const tokens = detectSeriesTokens(title);
    const sameCourse = allEntries.filter(e => e.site === site && e.item.course === course);

    const rawCandidates = [];
    const seen = new Set();
    const pushCandidate = (label, matchType, pattern, priority) => {
      if (!pattern || !pattern.trim()) return;
      const key = matchType + '\0' + pattern;
      if (seen.has(key)) return;
      seen.add(key);
      const rule = { id: 'candidate', enabled: true, platform: site, course, matchType, pattern };
      const matchCount = sameCourse.filter(e => matchesRule(e.item, e.site, rule, { ignoreEnabled: true })).length;
      rawCandidates.push({ label, matchType, pattern, matchCount, priority });
    };

    if (tokens.length > 0) {
      const fullRegex = buildRegexFromTokens(title, tokens, title.length, true);
      pushCandidate('按标题结构（识别日期/序号）', 'regex', fullRegex, 1);

      // Check for topic separator after the last token (e.g. "第3次作业：线性空间" or "HW 3 - Sorting")
      const lastToken = tokens[tokens.length - 1];
      const tail = title.slice(lastToken.end);
      const sepMatch = /^[^：:|\-—–]*?(?:[：:|]|\s+[-—–]\s+|—)/.exec(tail);
      if (sepMatch) {
        const prefixEnd = lastToken.end + sepMatch[0].length;
        const remainder = title.slice(prefixEnd).trim();
        if (remainder.length > 0) {
          const seriesPrefixRegex = buildRegexFromTokens(title, tokens, prefixEnd, false);
          pushCandidate('同系列前缀（忽略后缀主题）', 'regex', seriesPrefixRegex, 2);
        }
      }

      // Check for clean literal prefix before first variable token (e.g. "课后练习3" -> prefix "课后练习")
      const firstToken = tokens[0];
      const literalPrefix = title.slice(0, firstToken.start).replace(/[\s（(\-_#：:]+$/, '');
      if (literalPrefix.length >= 2 && literalPrefix !== '第') {
        pushCandidate('前缀匹配', 'prefix', literalPrefix, 3);
      }
    } else {
      // No date or sequence detected: check common prefix with sibling homeworks in same course
      let bestPrefix = '';
      for (const e of sameCourse) {
        if (e.item.title === title) continue;
        const lcp = longestCommonPrefix(title, e.item.title).trim();
        if (lcp.length >= 2 && lcp.length > bestPrefix.length) bestPrefix = lcp;
      }
      if (bestPrefix) {
        pushCandidate('同课公共前缀', 'prefix', bestPrefix, 1);
      }
      pushCandidate('包含标题', 'contains', title, 2);
      pushCandidate('完全匹配', 'exact', title, 3);
    }

    // Prefer a candidate matching multiple items when the strict full-title regex matches <= 1
    let defaultIndex = 0;
    if (tokens.length > 0 && rawCandidates.length > 1 && rawCandidates[0].matchCount <= 1) {
      const multiRegex = rawCandidates.findIndex((c, idx) => idx > 0 && c.matchType === 'regex' && c.matchCount > 1);
      if (multiRegex !== -1) defaultIndex = multiRegex;
      else {
        const multiAny = rawCandidates.findIndex((c, idx) => idx > 0 && c.matchCount > 1);
        if (multiAny !== -1) defaultIndex = multiAny;
      }
    }

    return {
      detected: tokens.length > 0,
      tokens,
      defaultIndex,
      candidates: rawCandidates
    };
  }

  function exportRulesJson(rules) {
    const clean = (Array.isArray(rules) ? rules : []).map(r => {
      const res = validateRule(r);
      return res.ok ? cloneRule(res.rule) : null;
    }).filter(Boolean);
    return JSON.stringify({ version: 1, rules: clean }, null, 2);
  }

  function parseImportedRules(text) {
    let data;
    try { data = JSON.parse(String(text ?? '')); }
    catch { return { ok: false, error: 'JSON 格式错误，无法解析' }; }
    const list = Array.isArray(data) ? data : (data && typeof data === 'object' && Array.isArray(data.rules) ? data.rules : null);
    if (!list) {
      return { ok: false, error: 'JSON 缺少 rules 数组' };
    }
    const rules = [];
    const seen = new Set();
    for (let i = 0; i < list.length; i++) {
      const res = validateRule(list[i]);
      if (!res.ok) {
        return { ok: false, error: '第 ' + (i + 1) + ' 条规则无效：' + res.error };
      }
      if (seen.has(res.rule.id)) res.rule.id = generateId();
      seen.add(res.rule.id);
      rules.push(res.rule);
    }
    return { ok: true, rules };
  }

  function ruleSignature(rule) {
    return [
      rule.platform,
      rule.course || '',
      rule.course ? (rule.courseMatch || 'exact') : 'exact',
      rule.pattern ? rule.matchType : 'exact',
      rule.pattern || ''
    ].join('\0');
  }

  function mergeRules(existing, imported) {
    const out = existing.map(cloneRule);
    const ids = new Set(out.map(r => r.id));
    const sigs = new Map(out.map((r, i) => [ruleSignature(r), i]));
    let added = 0;
    let updated = 0;
    for (const r of imported) {
      const sig = ruleSignature(r);
      if (sigs.has(sig)) {
        const idx = sigs.get(sig);
        if (out[idx].enabled !== r.enabled) {
          out[idx].enabled = r.enabled;
          updated++;
        }
        continue;
      }
      const copy = cloneRule(r);
      if (ids.has(copy.id)) copy.id = generateId();
      ids.add(copy.id);
      sigs.set(sig, out.length);
      out.push(copy);
      added++;
    }
    return { rules: out, added, updated };
  }

  const api = {
    PLATFORMS,
    MATCH_TYPES,
    COURSE_MATCH_TYPES,
    PLATFORM_LABELS,
    MATCH_LABELS,
    COURSE_MATCH_LABELS,
    DEFAULT_RULES,
    defaultRules,
    generateId,
    validateRule,
    normalizeStoredRules,
    matchText,
    matchesRule,
    findMatchingRule,
    describeRule,
    stripExclusionMeta,
    extractRawSource,
    extractRawReport,
    applyRulesToSite,
    applyRulesToReport,
    applyRulesToGood,
    collectMatchedItems,
    detectSeriesTokens,
    suggestSeriesCandidates,
    exportRulesJson,
    parseImportedRules,
    ruleSignature,
    mergeRules
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.ExclusionRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
