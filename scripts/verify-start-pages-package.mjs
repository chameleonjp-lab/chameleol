/** Read-only verification of a disposable Pages-shaped package; never publish it. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [before, candidate, commit] = process.argv.slice(2);
assert.ok(before && candidate && /^[0-9a-f]{40}$/.test(commit ?? ''),
  'usage: node scripts/verify-start-pages-package.mjs PREVIOUS_FOLDER CANDIDATE_FOLDER SOURCE_COMMIT');
assert.notEqual(resolve(before), resolve(candidate), 'previous and candidate must be separate');
const json = dir => JSON.parse(readFileSync(join(dir, 'release.json'), 'utf8'));
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const validPath = p => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*(\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)*$/.test(p);
const safeFile = (dir, path) => {
  assert.ok(validPath(path), 'unexpected path: '+path);
  for (const part of path.split('/')) {
    dir = join(dir, part);
    assert.ok(!lstatSync(dir).isSymbolicLink(), 'symlink not permitted: '+path);
  }
  assert.ok(lstatSync(dir).isFile(), 'expected file: '+path);
  return dir;
};
const versions = dir => readdirSync(join(dir, 'v'), {withFileTypes:true}).map(entry => {
  assert.ok(entry.isDirectory() && validPath(entry.name) && !entry.name.includes('/'), 'unexpected retained release');
  return entry.name;
}).sort();
function* files(dir, base) {
  for (const entry of readdirSync(join(dir, base), {withFileTypes:true})) {
    const path = base+'/'+entry.name;
    assert.ok(validPath(path) && !entry.isSymbolicLink(), 'unexpected retained file: '+path);
    if (entry.isDirectory()) yield* files(dir, path);
    else if (entry.isFile()) yield path;
    else assert.fail('unexpected retained entry: '+path);
  }
}
const old = json(before), now = json(candidate);
assert.equal(now.commit, commit, 'unexpected source commit');
assert.equal(now.env, 'production');
assert.equal(now.rankingApi, 'https://ranking-fixture.invalid/functions/v1/kamereoru', 'use fixture endpoint only');
assert.equal(now.preferredRankedRulesVersion, old.preferredRankedRulesVersion);
for (const key of ['available','enabled']) assert.equal(now.timeAttack[key], old.timeAttack[key], 'Time Attack flag: '+key);
const earlier = versions(before);
assert.ok(earlier.length > 0 && earlier.includes(old.assetVersion) && !earlier.includes(now.assetVersion));
assert.deepEqual([...now.keptVersions].sort(), earlier);
assert.deepEqual(versions(candidate), [...earlier, now.assetVersion].sort());
const entries = Object.entries(now.files);
assert.ok(entries.length > 0);
const current = 'v/'+now.assetVersion;
assert.ok(Object.hasOwn(now.files, current+'/src/storage/guest-start-drain.mjs'), 'missing start receipt recovery script');
assert.ok(entries.every(([path]) => !path.startsWith('v/') || path.startsWith(current+'/')), 'current manifest references a retained release');
const mirror=current+'/release.json';
const listed=entries.map(([path])=>path).filter(path=>path.startsWith(current+'/')).sort();
const packaged=[...files(candidate,current)].filter(path=>path!==mirror).sort();
assert.deepEqual(packaged,listed,'current release file set must match the manifest');
assert.equal(digest(safeFile(candidate,mirror)),digest(safeFile(candidate,'release.json')),'versioned release manifest mismatch');
for (const name of ['src/app.js','vendor/three.module.min.js']) {
  assert.ok(Object.hasOwn(now.files,current+'/'+name),'current runtime missing from manifest: '+name);
}
for (const [path, base] of [['index.html', './'+current+'/'], [current+'/index.html','./']]) {
  assert.ok(Object.hasOwn(now.files,path), 'entry missing from manifest: '+path);
  const html=readFileSync(safeFile(candidate,path),'utf8');
  const active=html.replace(/<!--[\s\S]*?-->/g,'');
  const heads=[...active.matchAll(/<head\s*>([\s\S]*?)<\/head\s*>/gi)];
  assert.equal(heads.length,1,'expected one generated head: '+path);
  const head=heads[0][1].replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi,'');
  assert.ok(!/<(?:template|noscript|textarea|xmp|iframe|noembed|noframes|plaintext)\b/i.test(head),'unexpected inactive element in generated head: '+path);
  for (const [name,value] of Object.entries({
    'kamereoru-api': now.rankingApi, 'kamereoru-commit': commit,
    'kamereoru-time-attack': now.timeAttack.enabled?'1':'0',
    'kamereoru-time-attack-available': now.timeAttack.available?'1':'0',
  })) {
    const actual=[...head.matchAll(new RegExp('<meta name="'+name+'" content="([^"]*)"\\s*/?>','g'))];
    assert.deepEqual(actual.map(match=>match[1]),[value],'HTML metadata mismatch: '+path+' '+name);
  }
  // Only this builder's generated entry format is accepted, not arbitrary HTML.
  const scripts=[...head.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  assert.equal((active.match(/<script\b/gi)??[]).length,scripts.length,'unexpected or incomplete script entries: '+path);
  assert.deepEqual(scripts.map(match=>match[1].trim()),[
    'type="importmap"', 'type="module" src="'+base+'src/app.js"',
  ],'entry selects wrong or duplicate script entries: '+path);
  assert.deepEqual(JSON.parse(scripts[0][2]),{imports:{three:base+'vendor/three.module.min.js'}},'entry selects wrong import map: '+path);
  assert.equal(scripts[1][2].trim(),'','unexpected inline module: '+path);
}
for (const [path, expected] of entries) assert.equal(digest(safeFile(candidate, path)), expected, 'manifest hash mismatch: '+path);
let retainedFiles = 0;
for (const name of earlier) {
  const base = 'v/'+name;
  const original = [...files(before, base)].sort();
  assert.deepEqual([...files(candidate, base)].sort(), original, 'old release file set changed: '+name);
  for (const path of original) {
    assert.equal(digest(safeFile(candidate, path)), digest(safeFile(before, path)), 'old release file changed: '+path);
    retainedFiles++;
  }
}
console.log(JSON.stringify({source:commit, previousSource:old.commit, candidate:now.assetVersion, retainedVersions:earlier.length, retainedFiles, manifestFiles:entries.length, fixtureOnly:true}));
