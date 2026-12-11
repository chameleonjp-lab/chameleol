import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../../scripts/verify-start-pages-package.mjs', import.meta.url));
const commit = '1'.repeat(40);
const old = '0.1.0-old', current = '0.1.0-new';
const payloadPath = 'v/'+current+'/src/storage/guest-start-drain.mjs';
const payload = 'export const fixture = 7;';
const api = 'https://ranking-fixture.invalid/functions/v1/kamereoru';
const metas = endpoint => '<meta name="kamereoru-api" content="'+endpoint+'" />' +
  '<meta name="kamereoru-commit" content="'+commit+'" />' +
  '<meta name="kamereoru-time-attack" content="1" /><meta name="kamereoru-time-attack-available" content="1" />';
const entry = metas(api)+'<script type="module" src="./v/'+current+'/src/app.js"></script>';
const digest = content => createHash('sha256').update(content).digest('hex');
function fixture({ previous='old bytes', next=payload, extraOldFile=false, manifest={}, entryApi=api }={}) {
  const dir=mkdtempSync(join(tmpdir(),'pages-package-fixture-'));
  const before=join(dir,'before'), candidate=join(dir,'candidate');
  const put=(root,path,text)=>{
    const target=join(root,path);
    mkdirSync(dirname(target),{recursive:true});
    writeFileSync(target,text);
  };
  const oldManifest={commit:'2'.repeat(40),assetVersion:old,preferredRankedRulesVersion:'v5',
    timeAttack:{available:true,enabled:true}};
  put(before,'release.json',JSON.stringify(oldManifest));
  put(before,'v/'+old+'/index.html','old bytes');
  put(candidate,'v/'+old+'/index.html',previous);
  if (extraOldFile) put(candidate,'v/'+old+'/extra.js','unexpected');
  const rootEntry = entry.replace(api,entryApi);
  const versioned = metas(api)+'<script type="module" src="./src/app.js"></script>';
  put(candidate,'index.html',rootEntry);
  put(candidate,'v/'+current+'/index.html',versioned);
  put(candidate,payloadPath,next);
  put(candidate,'release.json',JSON.stringify({...oldManifest,commit,env:'production',
    assetVersion:current,rankingApi:'https://ranking-fixture.invalid/functions/v1/kamereoru',
    keptVersions:[old],files:{'index.html':digest(rootEntry),['v/'+current+'/index.html']:digest(versioned),[payloadPath]:digest(payload)},...manifest}));
  return spawnSync(process.execPath,[checker,before,candidate,commit],{encoding:'utf8'});
}
test('accepts verified bytes only from a fixture Pages package',()=>{
  const result=fixture();
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).retainedFiles,1);
});
for (const [name, data, reason] of [
  ['changed historic file',{previous:'new bytes'},/old release file changed/],
  ['extra historic file',{extraOldFile:true},/old release file set changed/],
  ['changed new bundle',{next:'other bytes'},/manifest hash mismatch/],
  ['unverified source',{manifest:{commit:'3'.repeat(40)}},/unexpected source commit/],
  ['live-like URL',{manifest:{rankingApi:'https://other.invalid/'}},/fixture endpoint only/],
  ['wrong endpoint in a correctly hashed HTML entry',{entryApi:'https://other.invalid/'},/HTML metadata mismatch.*kamereoru-api/],
  ['disabled Time Attack',{manifest:{timeAttack:{enabled:false,available:true}}},/Time Attack flag/],
]) {
  test('rejects '+name,()=>{
    const result=fixture(data);
    assert.equal(result.status,1);
    assert.match(result.stderr,reason);
  });
}
