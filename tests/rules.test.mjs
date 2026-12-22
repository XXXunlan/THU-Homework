import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const R = require('../extension/rules.js');

const sampleItem = (overrides = {}) => ({
  key: 'wl:1',
  sourceId: '1',
  courseId: 'c1',
  course: '经济学原理(1)',
  title: '期中考试查卷',
  due: '2026-11-01T12:00:00+08:00',
  url: 'https://learn.tsinghua.edu.cn/',
  ...overrides
});

test('默认迁移的查卷规则：仅命中网络学堂经济学原理查卷活动', () => {
  const rules = R.defaultRules();
  assert.equal(rules.length, 2);
  assert.equal(rules[0].id, 'builtin-econ-midterm-review');

  assert.ok(R.findMatchingRule(sampleItem(), 'learn', rules));
  assert.ok(R.findMatchingRule(sampleItem({ course: '经济学原理', title: '期中考试查卷报名' }), 'learn', rules));
  assert.equal(R.findMatchingRule(sampleItem(), 'rain', rules), null);
  assert.equal(R.findMatchingRule(sampleItem({ course: '微观经济学' }), 'learn', rules), null);
  assert.equal(R.findMatchingRule(sampleItem({ title: '逾期正式作业' }), 'learn', rules), null);
});

test('默认 OJ 规则只隐藏不计分任务，允许停用',()=>{
  const rules=R.defaultRules();
  for(const title of ['作业三（不计入总分）','期末题（不计分）','不计入成绩']) {
    assert.equal(R.findMatchingRule({title},'oj',rules).id,'builtin-oj-ungraded');
    assert.equal(R.findMatchingRule({title},'learn',rules),null);
  }
  assert.equal(R.findMatchingRule({title:'作业十二'},'oj',rules),null);
  rules[1].enabled=false;
  assert.equal(R.findMatchingRule({title:'作业三（不计入总分）'},'oj',rules),null);
});

test('四种匹配方式、多条件且关系、多规则或关系及启停状态', () => {
  const exact = R.validateRule({ platform: 'learn', course: '微积分', matchType: 'exact', pattern: '第1次作业' }).rule;
  const prefix = R.validateRule({ platform: 'all', course: '', matchType: 'prefix', pattern: '选做' }).rule;
  const contains = R.validateRule({ platform: 'rain', course: '体育(1)', matchType: 'contains', pattern: '打卡' }).rule;
  const regex = R.validateRule({ platform: 'all', course: '英语', matchType: 'regex', pattern: '^Unit\\s*\\d+$' }).rule;
  const wholeCourse = R.validateRule({ platform: 'learn', course: '程序设计基础', matchType: 'exact', pattern: '' }).rule;
  const disabled = R.validateRule({ platform: 'all', course: '', matchType: 'contains', pattern: '测试', enabled: false }).rule;

  const rules = [exact, prefix, contains, regex, wholeCourse, disabled];

  assert.equal(R.findMatchingRule(sampleItem({ course: '微积分', title: '第1次作业' }), 'learn', rules)?.id, exact.id);
  assert.equal(R.findMatchingRule(sampleItem({ course: '微积分', title: '第1次作业补充' }), 'learn', rules), null);
  assert.equal(R.findMatchingRule(sampleItem({ course: '微积分', title: '第1次作业' }), 'rain', rules), null);

  assert.equal(R.findMatchingRule(sampleItem({ course: '任意课', title: '选做思考题' }), 'rain', rules)?.id, prefix.id);
  assert.equal(R.findMatchingRule(sampleItem({ course: '体育(1)', title: '每周跑步打卡' }), 'rain', rules)?.id, contains.id);
  assert.equal(R.findMatchingRule(sampleItem({ course: '英语', title: 'Unit 12' }), 'learn', rules)?.id, regex.id);

  // 整门课程精确匹配，不会误伤同名延伸课
  assert.equal(R.findMatchingRule(sampleItem({ course: '程序设计基础', title: '任意题名' }), 'learn', rules)?.id, wholeCourse.id);
  assert.equal(R.findMatchingRule(sampleItem({ course: '程序设计基础实验', title: '任意题名' }), 'learn', rules), null);

  // 停用规则不命中
  assert.equal(R.findMatchingRule(sampleItem({ course: '任意课', title: '单元测试' }), 'learn', rules), null);
});

test('规则校验拒绝空条件、非法平台与无效正则', () => {
  assert.equal(R.validateRule({ platform: 'all', course: '', matchType: 'contains', pattern: '' }).ok, false);
  assert.equal(R.validateRule({ platform: 'all', course: '   ', matchType: 'contains', pattern: '   ' }).ok, false);
  assert.equal(R.validateRule({ platform: 'unknown', course: '课', matchType: 'exact', pattern: '题' }).ok, false);
  assert.equal(R.validateRule({ platform: 'oj', course: '课', matchType: 'exact', pattern: '题' }).ok, true);
  assert.equal(R.validateRule({ platform: 'learn', course: '课', matchType: 'glob', pattern: '*' }).ok, false);
  assert.equal(R.validateRule({ platform: 'learn', course: '课', matchType: 'regex', pattern: '[未闭合' }).ok, false);
  assert.equal(R.validateRule({ platform: 'learn', course: '[未闭合', courseMatch: 'regex', matchType: 'exact', pattern: '' }).ok, false);
});

test('同系列作业识别日期与序号并生成候选规则', () => {
  const cases = [
    {
      title: '第3次课后作业',
      shouldMatch: ['第1次课后作业', '第12次课后作业', '第三次课后作业'],
      shouldNotMatch: ['期中考试']
    },
    {
      title: '2026-10-15 随堂测验',
      shouldMatch: ['2026-10-22 随堂测验', '2026-11-5 随堂测验'],
      shouldNotMatch: ['2026-10-15 期末考试']
    },
    {
      title: '10月15日 课后练习3',
      shouldMatch: ['10月22日 课后练习4', '11月1号 课后练习10'],
      shouldNotMatch: ['期末大作业']
    },
    {
      title: '20261015 课堂反馈',
      shouldMatch: ['20261022 课堂反馈'],
      shouldNotMatch: ['课堂反馈']
    },
    {
      title: '课后练习一',
      shouldMatch: ['课后练习二', '课后练习十二', '课后练习3'],
      shouldNotMatch: ['实验报告一']
    },
    {
      title: '思考题（三）',
      shouldMatch: ['思考题（一）', '思考题（10）'],
      shouldNotMatch: ['思考题总结']
    },
    {
      title: 'C++ 作业(1)',
      shouldMatch: ['C++ 作业(2)', 'C++ 作业(12)'],
      shouldNotMatch: ['Python 作业(1)']
    },
    {
      title: 'Ch3.2 习题',
      shouldMatch: ['Ch4.10 习题'],
      shouldNotMatch: ['期末复习']
    },
    {
      title: '周一随堂小测（10.15）',
      shouldMatch: ['周四随堂小测（10.22）'],
      shouldNotMatch: ['期中考试']
    }
  ];

  for (const c of cases) {
    const item = sampleItem({ course: '测试课', title: c.title });
    const res = R.suggestSeriesCandidates(item, 'learn', [{ site: 'learn', item }]);
    assert.equal(res.detected, true, c.title);
    const chosen = res.candidates[res.defaultIndex];
    const rule = R.validateRule({ platform: 'learn', course: '测试课', matchType: chosen.matchType, pattern: chosen.pattern }).rule;
    for (const m of c.shouldMatch) {
      assert.ok(R.matchesRule(sampleItem({ course: '测试课', title: m }), 'learn', rule), `${c.title} -> ${chosen.pattern} should match ${m}`);
    }
    for (const nm of c.shouldNotMatch) {
      assert.equal(R.matchesRule(sampleItem({ course: '测试课', title: nm }), 'learn', rule), false, `${c.title} -> ${chosen.pattern} should not match ${nm}`);
    }
  }

  // 带主题后缀的系列标题，若有同课多项匹配则优先选择去主题的系列正则
  const a = sampleItem({ key: 'wl:10', sourceId: '10', course: '线代', title: '第3次作业：线性空间' });
  const b = sampleItem({ key: 'wl:11', sourceId: '11', course: '线代', title: '第4次作业：特征值' });
  const topicRes = R.suggestSeriesCandidates(a, 'learn', [
    { site: 'learn', item: a },
    { site: 'learn', item: b }
  ]);
  assert.equal(topicRes.detected, true);
  assert.equal(topicRes.candidates[topicRes.defaultIndex].matchCount, 2);

  // 普通词汇中的汉字数字（如「统一」「二次函数」）不会被误判为序号
  const noSeq = R.suggestSeriesCandidates(sampleItem({ course: '高数', title: '二次函数复习' }), 'learn', []);
  assert.equal(noSeq.detected, false);
  assert.ok(noSeq.candidates.length >= 1);
});

test('规则过滤保留原始数据并支持停用后无损恢复', () => {
  const rawReport = {
    at: 1000,
    ms: 50,
    results: {
      learn: {
        status: 'ok',
        coverage: [{ id: 'c1', name: '经济学原理(1)', ok: true, count: 2 }],
        items: [
          sampleItem({ key: 'wl:1', sourceId: '1', title: '期中考试查卷' }),
          sampleItem({ key: 'wl:2', sourceId: '2', title: '作业1' })
        ],
        excluded: [],
        issues: []
      },
      rain: {
        status: 'ok',
        coverage: [{ id: 'r1', name: '体育', ok: true, count: 1 }],
        items: [
          { key: 'yk:r1:打卡1', sourceId: '9', courseId: 'r1', course: '体育', title: '打卡1', due: null, url: 'https://pro.yuketang.cn/' }
        ],
        excluded: [],
        issues: []
      }
    }
  };

  const rules = R.defaultRules();
  const filtered = R.applyRulesToReport(rawReport, rules);
  assert.equal(filtered.results.learn.items.length, 1);
  assert.equal(filtered.results.learn.excluded.length, 1);
  assert.equal(filtered.results.learn.coverage[0].count, 1);
  assert.equal(filtered.results.learn.excluded[0].ruleId, 'builtin-econ-midterm-review');

  // 停用规则后重新过滤，被排除项无损恢复
  const restored = R.applyRulesToReport(rawReport, [{ ...rules[0], enabled: false }]);
  assert.equal(restored.results.learn.items.length, 2);
  assert.equal(restored.results.learn.excluded.length, 0);
  assert.equal(restored.results.learn.coverage[0].count, 2);

  // 兼容旧版快照（没有 rawReport 时可从 items + excluded 还原）
  const reconstructed = R.extractRawReport(filtered);
  assert.equal(reconstructed.results.learn.items.length, 2);
  assert.equal(reconstructed.results.learn.items[1].ruleId, undefined);
});

test('JSON 导出、导入校验、数组兼容及合并去重', () => {
  const initial = R.defaultRules();
  const json = R.exportRulesJson(initial);
  const parsed = R.parseImportedRules(json);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.rules, initial);

  // 支持直接导入规则数组
  const arrayParsed = R.parseImportedRules(JSON.stringify([
    { platform: 'rain', course: '体育', matchType: 'prefix', pattern: '跑步' }
  ]));
  assert.equal(arrayParsed.ok, true);
  assert.equal(arrayParsed.rules.length, 1);
  assert.equal(arrayParsed.rules[0].enabled, true);

  // 合并导入不重复相同规则，可同步启用状态变化
  const merged = R.mergeRules(initial, [
    { ...initial[0], enabled: false },
    arrayParsed.rules[0]
  ]);
  assert.equal(merged.added, 1);
  assert.equal(merged.updated, 1);
  assert.equal(merged.rules.length, initial.length+1);
  assert.equal(merged.rules[0].enabled, false);

  // 拒绝非法 JSON 与无效规则
  assert.equal(R.parseImportedRules('{broken').ok, false);
  assert.equal(R.parseImportedRules('{}').ok, false);
  const badRule = R.parseImportedRules(JSON.stringify({ rules: [{ platform: 'learn', course: '', matchType: 'regex', pattern: '[' }] }));
  assert.equal(badRule.ok, false);
  assert.match(badRule.error, /第 1 条/);
});
