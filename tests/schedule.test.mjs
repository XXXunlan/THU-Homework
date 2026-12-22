import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('../extension/worker.js',import.meta.url),'utf8');

test('北京时间按日补查，早上八点后已有记录时不重复查询',async()=>{
  let now, last, alarm, reads=0;
  const stub = {addListener(){}};
  const context=vm.createContext({
    Date:class extends Date {static now(){return now}},
    chrome:{
      runtime:{onStartup:stub,onInstalled:stub,onMessage:stub},
      alarms:{onAlarm:stub,create:async(_, {when})=>{alarm=when}},
      storage:{local:{setAccessLevel(){},get:()=>({report:{at:last}})}},
      action:{onClicked:stub},
    },
    refresh:()=>{reads++;last=now}
  });
  vm.runInContext(source+'\nrun=refresh;',context);
  const start = async iso=>{
    now=Date.parse(iso);
    await context.schedule();
  };
  await start('2026-12-31T23:55:00Z');
  assert.equal(reads,0);
  assert.equal(alarm, Date.parse('2027-01-01T00:00:00Z'));
  await start('2027-01-01T02:00:00Z');
  assert.equal(reads,1);
  assert.equal(alarm, Date.parse('2027-01-02T00:00:00Z'));
  await start('2027-01-01T06:00:00Z');
  assert.equal(reads,1);
  await start('2027-01-02T00:00:00Z');
  assert.equal(reads,2);
});

test('手动刷新、定时抓取与启动补查统一应用相同的排除规则', async () => {
  const rulesSource = readFileSync(new URL('../extension/rules.js', import.meta.url), 'utf8');
  let now = Date.parse('2027-01-01T02:00:00Z');
  const listeners = {};
  const store = {
    dailySync: true,
    exclusionRules: [
      { id: 'r1', enabled: true, platform: 'learn', course: '经济学原理', courseMatch: 'prefix', matchType: 'regex', pattern: '^期中考试查卷(报名)?$' },
      { id: 'r2', enabled: true, platform: 'rain', course: '体育', matchType: 'prefix', pattern: '打卡' }
    ]
  };
  const badges = [];
  const syncedPayloads = [];
  const context = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    Promise, setInterval: () => 1, clearInterval() {}, setTimeout,
    chrome: {
      runtime: {
        onStartup: { addListener: fn => { listeners.startup = fn; } },
        onInstalled: { addListener: fn => { listeners.installed = fn; } },
        onMessage: { addListener: fn => { listeners.message = fn; } },
        getURL: p => 'chrome-extension://test/' + p,
        getPlatformInfo: async () => ({}),
        sendNativeMessage: async (_host, payload) => {
          syncedPayloads.push(payload);
          return { mode: payload.mode, create: 0, update: 0, same: 0, completed: 0, review: 0, verified: 0, skipped: [], rows: [] };
        }
      },
      alarms: {
        onAlarm: { addListener: fn => { listeners.alarm = fn; } },
        create: async () => {}
      },
      storage: {
        local: {
          setAccessLevel() {},
          get: async keys => {
            if (keys == null) return { ...store };
            if (typeof keys === 'string') return { [keys]: store[keys] };
            const out = {};
            for (const k of keys) out[k] = store[k];
            return out;
          },
          set: async patch => { Object.assign(store, patch); }
        }
      },
      action: {
        onClicked: { addListener() {} },
        setBadgeText: async ({ text }) => { badges.push(text); },
        setBadgeBackgroundColor: async () => {}
      }
    }
  });
  vm.runInContext(rulesSource + '\n' + source + `
    visit = async site => site === 'learn' ? {
      status: 'ok',
      coverage: [{ id: 'c1', name: '经济学原理(1)', ok: true, count: 2 }],
      items: [
        { key: 'wl:1', sourceId: '1', courseId: 'c1', course: '经济学原理(1)', title: '期中考试查卷', due: null, url: 'https://learn.tsinghua.edu.cn/' },
        { key: 'wl:2', sourceId: '2', courseId: 'c1', course: '经济学原理(1)', title: '正式作业', due: null, url: 'https://learn.tsinghua.edu.cn/' }
      ],
      excluded: [], issues: []
    } : {
      status: 'ok',
      coverage: [{ id: 'r1', name: '体育', ok: true, count: 2 }],
      items: [
        { key: 'yk:r1:打卡1', sourceId: 'a', courseId: 'r1', course: '体育', title: '打卡1', due: null, url: 'https://pro.yuketang.cn/' },
        { key: 'yk:r1:理论作业', sourceId: 'b', courseId: 'r1', course: '体育', title: '理论作业', due: null, url: 'https://pro.yuketang.cn/' }
      ],
      excluded: [], issues: []
    };
  `, context);

  // 1. 启动补查
  await listeners.startup();
  // 2. 定时抓取（次日 08:00）
  now = Date.parse('2027-01-02T00:00:00Z');
  await listeners.alarm({ name: 'daily' });
  // 3. 手动刷新
  await new Promise(resolve => {
    listeners.message('refresh', { url: 'chrome-extension://test/index.html' }, resolve);
  });

  assert.equal(syncedPayloads.length, 3);
  for (const payload of syncedPayloads) {
    assert.deepEqual([...payload.report.results.learn.items.map(i => i.title)], ['正式作业']);
    assert.deepEqual([...payload.report.results.rain.items.map(i => i.title)], ['理论作业']);
  }
  assert.equal(store.report.results.learn.excluded.length, 1);
  assert.equal(store.report.results.rain.excluded.length, 1);
  assert.equal(badges.at(-1), '2');
});

test('Native Messaging 桥接收到 refresh 后执行抓取同步并回传完成结果', async () => {
  const rulesSource = readFileSync(new URL('../extension/rules.js', import.meta.url), 'utf8');
  const now = Date.parse('2027-01-01T02:00:00Z');
  const store = { dailySync: true, exclusionRules: [] };
  const portSent = [];
  let onPortMessage = null;
  const nativeSyncCalls = [];

  const context = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    Promise, setInterval: () => 1, clearInterval() {}, setTimeout, clearTimeout,
    chrome: {
      runtime: {
        onStartup: { addListener() {} },
        onInstalled: { addListener() {} },
        onMessage: { addListener() {} },
        getURL: p => 'chrome-extension://test/' + p,
        getPlatformInfo: async () => ({}),
        connectNative: () => ({
          onMessage: { addListener: fn => { onPortMessage = fn; } },
          onDisconnect: { addListener() {} },
          postMessage: msg => { portSent.push(msg); }
        }),
        sendNativeMessage: async (_host, payload) => {
          nativeSyncCalls.push(payload);
          return { mode: payload.mode, create: 1, update: 0, same: 0, completed: 0, review: 0, verified: 1, skipped: [], rows: [] };
        }
      },
      alarms: { onAlarm: { addListener() {} }, create: async () => {} },
      storage: {
        local: {
          setAccessLevel() {},
          get: async keys => {
            if (keys == null) return { ...store };
            if (typeof keys === 'string') return { [keys]: store[keys] };
            const out = {};
            for (const k of keys) out[k] = store[k];
            return out;
          },
          set: async patch => { Object.assign(store, patch); }
        }
      },
      action: {
        onClicked: { addListener() {} },
        setBadgeText: async () => {},
        setBadgeBackgroundColor: async () => {}
      }
    }
  });

  vm.runInContext(rulesSource + '\n' + source + `
    visit = async site => ({
      status: 'ok',
      coverage: [{ id: 'c1', name: '示例课', ok: true, count: 1 }],
      items: [{ key: site === 'learn' ? 'wl:1' : 'yk:1:练习', sourceId: '1', courseId: '1', course: '示例课', title: '练习', due: null, url: 'https://learn.tsinghua.edu.cn/' }],
      excluded: [], issues: []
    });
  `, context);

  assert.deepEqual(JSON.parse(JSON.stringify(portSent[0])), { mode: 'bridge' });
  vm.runInContext(readFileSync(new URL('../extension/tyche-service.js',import.meta.url),'utf8'),context);
  store.tycheConfig={outer:'demo',weekly:true};
  vm.runInContext("fetchOJ=async()=>({status:'ok',at:Date.now(),items:[{title:'OJ 练习',key:'oj:1'}],completed:[]})",context);
  onPortMessage({ type: 'ready' });
  onPortMessage({ type: 'refresh', id: 'bridge-req-1' });

  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(nativeSyncCalls.length, 1);
  assert.equal(nativeSyncCalls[0].mode, 'auto');
  assert.equal(nativeSyncCalls[0].report.results.oj.items[0].key,'oj:1');
  assert.deepEqual(JSON.parse(JSON.stringify(portSent.at(-1))), {
    mode: 'bridge_done',
    id: 'bridge-req-1',
    ok: true,
    synced: true,
    items: 3,
    error: null
  });
  await context.run();
  assert.equal(store.report.results.oj.cached,true);
  assert.equal(nativeSyncCalls.at(-1).report.results.oj,undefined);
});
