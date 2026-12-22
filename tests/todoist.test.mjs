import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';

test('Todoist 离线 API 分页、去重、截止、预览、写入回读、冲突与保护',t=>{
  const dir=mkdtempSync(join(tmpdir(),'thu-homework-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const exe=join(dir,'Offline.exe');
  execFileSync(join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),
    ['/nologo','/codepage:65001','/nowarn:0649','/define:OFFLINE_TEST','/r:System.Net.Http.dll',
     '/r:System.Security.dll','/r:System.Web.Extensions.dll','/out:'+exe,
     join('native','LinkIndex.cs'),join('native','Sync.cs'),join('native','Todoist.cs'),join('tests','Offline.cs')],{stdio:'inherit'});
  execFileSync(exe,[],{stdio:'inherit',timeout:10000});
});
