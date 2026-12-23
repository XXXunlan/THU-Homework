import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import net from 'node:net';

function encodeFrame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.alloc(4);
  header.writeInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

function createFrameReader(stream) {
  let buf = Buffer.alloc(0);
  const waiters = [];
  const queue = [];

  function flush() {
    while (buf.length >= 4) {
      const len = buf.readInt32LE(0);
      if (buf.length < 4 + len) break;
      const msg = JSON.parse(buf.subarray(4, 4 + len).toString('utf8'));
      buf = buf.subarray(4 + len);
      if (waiters.length) waiters.shift()(msg);
      else queue.push(msg);
    }
  }

  stream.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    flush();
  });

  return () => new Promise((resolve, reject) => {
    if (queue.length) return resolve(queue.shift());
    const timer = setTimeout(() => reject(new Error('timeout waiting for native frame')), 5000);
    waiters.push(msg => { clearTimeout(timer); resolve(msg); });
  });
}

function pipeRequest(pipeName, payload) {
  return new Promise((resolve, reject) => {
    const sock = net.connect('\\\\.\\pipe\\' + pipeName);
    let data = '';
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('pipe timeout')); }, 5000);
    sock.setEncoding('utf8');
    sock.on('connect', () => {
      sock.write(JSON.stringify(payload) + '\n');
    });
    sock.on('data', chunk => {
      data += chunk;
      const idx = data.indexOf('\n');
      if (idx >= 0) {
        clearTimeout(timer);
        sock.end();
        resolve(JSON.parse(data.slice(0, idx).trim()));
      }
    });
    sock.on('error', err => { clearTimeout(timer); reject(err); });
  });
}

test('本机刷新桥接：Native Messaging 握手、命名管道转发、非法命令拦截与随宿主退出', { timeout: 20000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'thu-bridge-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const suffix = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const pipeName = 'THU.Homework.TestPipe.' + suffix;
  const mutexName = 'Local\\THU.Homework.TestBridge.' + suffix;
  const stopName = 'Local\\THU.Homework.TestBridgeStop.' + suffix;
  const origin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/';
  const badOrigin = 'chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba/';

  const entry = join(dir, 'BridgeHarness.cs');
  writeFileSync(entry, `
static class BridgeInit {
  static int Main(string[] args) {
    Bridge.PipeNameOverride = "${pipeName}";
    Bridge.MutexNameOverride = @"${mutexName}";
    Bridge.StopEventNameOverride = @"${stopName}";
    return (int)typeof(Host).GetMethod("Main", System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic).Invoke(null, new object[]{ args });
  }
}
`, 'utf8');

  const exe = join(dir, 'BridgeTest.exe');
  execFileSync(join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), [
    '/nologo', '/codepage:65001', '/nowarn:0649', '/main:BridgeInit',
    '/r:System.Core.dll', '/r:System.Net.Http.dll', '/r:System.Security.dll', '/r:System.Web.Extensions.dll',
    '/out:' + exe,
    entry, join('native', 'Bridge.cs'), join('native', 'Config.cs'), join('native', 'Host.cs'),
    join('native', 'LinkIndex.cs'), join('native', 'Sync.cs'), join('native', 'Todoist.cs')
  ], { stdio: 'inherit' });

  // Write runtime host.json without project.txt first (bridge-only mode)
  writeFileSync(join(dir, 'host.json'), JSON.stringify({
    name: 'cn.thu.homework.todoist',
    description: 'THU Homework Todoist',
    path: exe,
    type: 'stdio',
    allowed_origins: [origin]
  }), 'utf8');

  // Unauthorized origin must not enter native bridge mode
  const badChild = spawn(exe, [badOrigin], { stdio: ['pipe', 'pipe', 'pipe'] });
  const badExit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { badChild.kill(); reject(new Error('bad origin did not exit')); }, 5000);
    badChild.on('exit', code => { clearTimeout(timer); resolve(code); });
  });
  assert.equal(badExit, 1);

  const child = spawn(exe, [origin], { stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { if (!child.killed) child.kill(); });
  const nextFrame = createFrameReader(child.stdout);

  child.stdin.write(encodeFrame({ mode: 'bridge' }));
  const ready = await nextFrame();
  assert.deepEqual(ready, { type: 'ready' });

  // Wait briefly for pipe server to begin listening
  await new Promise(r => setTimeout(r, 150));

  // 1. Reject unsupported actions over pipe
  const bad = await pipeRequest(pipeName, { action: 'exec', id: 'bad1' });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /不支持的操作/);

  // 2. Valid refresh request forwarded to Edge stdout and completed via stdin bridge_done
  const pipePromise = pipeRequest(pipeName, { action: 'refresh', id: 'req_42' });
  const pushed = await nextFrame();
  assert.deepEqual(pushed, { type: 'refresh', id: 'req_42' });

  child.stdin.write(encodeFrame({ mode: 'bridge_done', id: 'req_42', ok: true, synced: true, items: 5, error: null }));
  const pipeResp = await pipePromise;
  assert.deepEqual(pipeResp, { ok: true, synced: true, items: 5, error: null });

  // 3. Preview without project.txt must fail cleanly with binding message
  const noProj = spawn(exe, [origin], { stdio: ['pipe', 'pipe', 'pipe'] });
  const nextNoProj = createFrameReader(noProj.stdout);
  noProj.stdin.write(encodeFrame({ mode: 'preview', report: { at: Date.now(), results: {} } }));
  const noProjResp = await nextNoProj();
  assert.match(noProjResp.error || '', /尚未绑定 Todoist 项目/);
  noProj.stdin.end();
  await new Promise(r => noProj.on('exit', r));

  // 4. Closing stdin (simulating Edge exit) terminates the bridge cleanly
  const exited = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('bridge did not exit on stdin EOF')), 5000);
    child.on('exit', code => { clearTimeout(timer); resolve(code); });
  });
  child.stdin.end();
  assert.equal(await exited, 0);
});
