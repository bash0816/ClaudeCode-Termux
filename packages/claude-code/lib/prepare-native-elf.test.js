'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { patchInterp, DEFAULT_LOADER } = require('./elf-interp-patch.js');
const VERSION = '0.0.0-native-elf-test';
const NATIVE_SPEC = 'stub-native@0.0.0-native-elf-test';
const URL = 'https://registry.invalid/stub-native.tgz';
const PREFIX = process.env.PREFIX || '/data/data/com.termux/files/usr';
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-native-elf-test-'));
const PKG_SRC = path.resolve(__dirname, '..');
const LIB_SRC = __dirname;
let serial = 0;
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const ORIG = Buffer.from('/lib/ld-linux-aarch64.so.1\0');
const PHOFF = 64, PHDR = 56, INTERP = 0x100, NOTE = 0x200, DESC_END = 0x410, VADDR = 0x10000;
const BUN = Buffer.from('Bun\0'), GNU = Buffer.from('GNU\0');
const align4 = n => Math.ceil(n / 4) * 4;
function writeTemp(buf) { const p = path.join(ROOT, `expected-${++serial}.elf`); fs.writeFileSync(p, buf); return p; }
function writePhdr(b, o, f) {
  b.writeUInt32LE(f.type, o); b.writeUInt32LE(f.flags ?? 0, o + 4);
  b.writeBigUInt64LE(BigInt(f.offset), o + 8); b.writeBigUInt64LE(BigInt(f.vaddr), o + 16);
  b.writeBigUInt64LE(BigInt(f.paddr), o + 24); b.writeBigUInt64LE(BigInt(f.filesz), o + 32);
  b.writeBigUInt64LE(BigInt(f.memsz), o + 40); b.writeBigUInt64LE(BigInt(f.align), o + 48);
}
function readPhdr(b, o) { return { type: b.readUInt32LE(o), offset: Number(b.readBigUInt64LE(o + 8)), vaddr: Number(b.readBigUInt64LE(o + 16)), paddr: Number(b.readBigUInt64LE(o + 24)), filesz: Number(b.readBigUInt64LE(o + 32)), memsz: Number(b.readBigUInt64LE(o + 40)) }; }
function writeNote(b, o, name, desc, type = 1) {
  b.writeUInt32LE(name.length, o); b.writeUInt32LE(desc.length, o + 4); b.writeUInt32LE(type, o + 8); name.copy(b, o + 12);
  const d = o + 12 + align4(name.length); desc.copy(b, d); return d + align4(desc.length);
}
function makeElf(opts = {}) {
  const size = opts.fileSize ?? 0x500, io = opts.interpOff ?? INTERP, b = Buffer.alloc(size);
  Buffer.from([0x7f,0x45,0x4c,0x46]).copy(b); b[4]=2; b[5]=1; b[6]=1;
  b.writeUInt16LE(3,0x10); b.writeUInt16LE(183,0x12); b.writeUInt32LE(1,0x14); b.writeBigUInt64LE(BigInt(PHOFF),0x20);
  b.writeUInt16LE(64,0x34); b.writeUInt16LE(56,0x36); b.writeUInt16LE(3,0x38); ORIG.copy(b,io);
  let end;
  if (opts.bun === false) end = writeNote(b, NOTE, GNU, Buffer.from('ABCD'));
  else { const desc=Buffer.alloc(DESC_END-0x210); if(opts.descNonZeroAt!==undefined)desc[opts.descNonZeroAt]=0x41; const e=writeNote(b,NOTE,opts.bunName??BUN,desc); end=writeNote(b,e,GNU,Buffer.from('ABCD')); }
  writePhdr(b,PHOFF,{type:3,offset:io,vaddr:io+VADDR,paddr:io+VADDR,filesz:ORIG.length,memsz:ORIG.length,align:1});
  writePhdr(b,PHOFF+PHDR,{type:1,flags:5,offset:0,vaddr:VADDR,paddr:VADDR,filesz:opts.loadFilesz??size,memsz:size,align:0x1000});
  writePhdr(b,PHOFF+2*PHDR,{type:4,offset:NOTE,vaddr:NOTE+VADDR,paddr:NOTE+VADDR,filesz:end-NOTE,memsz:end-NOTE,align:4}); return b;
}
function addBunNoteSegment(b,o,n) { const end=writeNote(b,o,BUN,Buffer.alloc(n)); const i=b.readUInt16LE(0x38); writePhdr(b,PHOFF+i*PHDR,{type:4,offset:o,vaddr:o+VADDR,paddr:o+VADDR,filesz:end-o,memsz:end-o,align:4}); b.writeUInt16LE(i+1,0x38); return b; }
// Appends a minimal Bun StandaloneModuleGraph (one entry module "/$bunfs/root/cli" with contLen 0,
// which classifyNativeFormat reports as native-elf). The graph lives after the ELF bytes the patcher
// touches, so patchInterp is unaffected. Offsets are relative to dataStart = 0 (start of the file).
function withBunGraph(elf) {
  const TRAILER = Buffer.from('\n---- Bun! ----\n');
  const name = Buffer.from('/$bunfs/root/cli', 'utf8');
  const nameOff = elf.length;
  const contOff = nameOff + name.length;
  const table = Buffer.alloc(52);
  table.writeUInt32LE(nameOff, 0);
  table.writeUInt32LE(name.length, 4);
  table.writeUInt32LE(contOff, 8);
  table.writeUInt32LE(0, 12);
  const data = Buffer.concat([elf, name, table]);
  const offsets = Buffer.alloc(32);
  offsets.writeBigUInt64LE(BigInt(data.length), 0);
  offsets.writeUInt32LE(contOff, 8);
  offsets.writeUInt32LE(table.length, 12);
  offsets.writeUInt32LE(0, 16);
  return Buffer.concat([data, offsets, TRAILER]);
}
const ELF=withBunGraph(makeElf()), STAGE=path.join(ROOT,'stage'); fs.mkdirSync(path.join(STAGE,'package'),{recursive:true}); fs.writeFileSync(path.join(STAGE,'package','claude'),ELF);
const TGZ=path.join(ROOT,'good.tgz'); const tr=cp.spawnSync('tar',['-czf',TGZ,'-C',STAGE,'package'],{encoding:'utf8'}); assert.equal(tr.status,0,tr.stderr);
const TGZ_BYTES=fs.readFileSync(TGZ), TGZ_SHA=sha256(TGZ_BYTES), TGZ_INT=`sha512-${crypto.createHash('sha512').update(TGZ_BYTES).digest('base64')}`;
const NPM=`#!${process.execPath}\nconst fs=require('fs'),p=require('path'),a=process.argv.slice(2);fs.appendFileSync(process.env.STUB_LOG,JSON.stringify({tool:'npm',args:a})+'\\n');if(a[0]==='view'){process.stdout.write(JSON.stringify(process.env.STUB_TARBALL_URL)+'\\n');process.exit(0)}if(a[0]==='pack'){const d=a[a.indexOf('--pack-destination')+1],filename='stub.tgz';fs.copyFileSync(process.env.STUB_GOOD_TGZ,p.join(d,filename));process.stdout.write(JSON.stringify([{filename}])+'\\n');process.exit(0)}process.exit(2);\n`;
const CURL=`#!${process.execPath}\nconst fs=require('fs'),a=process.argv.slice(2);fs.appendFileSync(process.env.STUB_LOG,JSON.stringify({tool:'curl',args:a})+'\\n');fs.copyFileSync(process.env.STUB_GOOD_TGZ,a[a.indexOf('--output')+1]);if(a.includes('--write-out'))process.stdout.write('200');process.exit(0);\n`;
function stub(p,s){fs.writeFileSync(p,s,{mode:0o755});fs.chmodSync(p,0o755);}
function makeCase(){const base=path.join(ROOT,`case-${++serial}`),c={pkg:path.join(base,'pkg'),bin:path.join(base,'bin'),home:path.join(base,'home'),tmp:path.join(base,'tmp'),cache:path.join(base,'cache'),log:path.join(base,'stub.log')};for(const d of [c.bin,c.home,c.tmp,c.cache,path.join(c.pkg,'lib')])fs.mkdirSync(d,{recursive:true});for(const f of fs.readdirSync(LIB_SRC))if(f.endsWith('.js')&&!f.endsWith('.test.js'))fs.copyFileSync(path.join(LIB_SRC,f),path.join(c.pkg,'lib',f));fs.copyFileSync(path.join(PKG_SRC,'package.json'),path.join(c.pkg,'package.json'));stub(path.join(c.bin,'npm'),NPM);stub(path.join(c.bin,'curl'),CURL);fs.writeFileSync(c.log,'');return c;}
function config(c,over={}){const p=writeTemp(ELF),patched=patchInterp(p,{loader:DEFAULT_LOADER}).patchedSha256,e={entry_format:'native-elf',native_spec:NATIVE_SPEC,tarball_sha256:TGZ_SHA,tarball_integrity:TGZ_INT,tarball_size:TGZ_BYTES.length,binary_size:ELF.length,binary_sha256:sha256(ELF),interp_path:DEFAULT_LOADER,patched_sha256:patched,...over};fs.mkdirSync(path.join(c.pkg,'config'),{recursive:true});fs.writeFileSync(path.join(c.pkg,'config','claude-native-audited-versions.json'),JSON.stringify({versions:{[VERSION]:e}}));return e;}
function runOpts(c,tgz=TGZ){return{cwd:c.pkg,encoding:'utf8',timeout:60000,env:{PATH:`${c.bin}${path.delimiter}${process.env.PATH}`,HOME:c.home,TMPDIR:c.tmp,PREFIX,CLAUDE_TERMUX_PACKAGE_CACHE:c.cache,STUB_LOG:c.log,STUB_GOOD_TGZ:tgz,STUB_TARBALL_URL:URL}};}
function run(c,tgz=TGZ){return cp.spawnSync(process.execPath,[path.join(c.pkg,'lib','prepare-native.js'),VERSION],runOpts(c,tgz));}
function runAsync(c){return new Promise(resolve=>{const p=cp.spawn(process.execPath,[path.join(c.pkg,'lib','prepare-native.js'),VERSION],runOpts(c));let stderr='';p.stderr.on('data',d=>{stderr+=d;});p.on('close',status=>resolve({status,stderr}));});}
function paths(c){const d=path.join(c.cache,'versions',VERSION);return{d,bin:path.join(d,'native-elf','claude'),stamp:path.join(d,'stamp.json')};}
function temp(c){const d=paths(c).d;return fs.existsSync(d)&&fs.readdirSync(d).some(x=>x.startsWith('.tmp-native-elf-'));}

test('prepares binary and stamp and cleans temp directory',()=>{const c=makeCase(),e=config(c),r=run(c);assert.equal(r.status,0,r.stderr);assert.ok(fs.existsSync(paths(c).bin));assert.equal(JSON.parse(fs.readFileSync(paths(c).stamp)).patched_sha256,e.patched_sha256);assert.equal(temp(c),false);});
test('second run performs no download',()=>{const c=makeCase();config(c);assert.equal(run(c).status,0);const before=fs.readFileSync(c.log,'utf8');const r=run(c);assert.equal(r.status,0,r.stderr);assert.equal(fs.readFileSync(c.log,'utf8'),before);});
test('binary hash mismatch fails and cleans temp directory',()=>{const c=makeCase();config(c,{binary_sha256:'0'.repeat(64)});const r=run(c);assert.equal(r.status,1);assert.match(r.stderr,/native-elf binary sha256 mismatch/);assert.equal(fs.existsSync(paths(c).bin),false);assert.equal(temp(c),false);});
test('patched hash mismatch fails without install',()=>{const c=makeCase();config(c,{patched_sha256:'0'.repeat(64)});const r=run(c);assert.equal(r.status,1);assert.match(r.stderr,/patched sha256 mismatch/);assert.equal(fs.existsSync(paths(c).bin),false);});
test('space failure includes English and Japanese messages',()=>{const c=makeCase();config(c,{binary_size:Number.MAX_SAFE_INTEGER});const r=run(c);assert.equal(r.status,1);assert.match(r.stderr,/not enough free space: need/);assert.match(r.stderr,/空き容量が不足: 必要/);});
test('tarball hash mismatch fails and cleans temp directory',()=>{const c=makeCase();config(c,{tarball_sha256:'0'.repeat(64)});const r=run(c);assert.equal(r.status,1);assert.match(r.stderr,/tarball sha256 mismatch/);assert.equal(fs.existsSync(paths(c).bin),false);assert.equal(temp(c),false);});
test('missing stamp causes preparation again',()=>{const c=makeCase();config(c);assert.equal(run(c).status,0);fs.rmSync(paths(c).stamp);const before=fs.readFileSync(c.log,'utf8');const r=run(c);assert.equal(r.status,0,r.stderr);assert.ok(fs.readFileSync(c.log,'utf8').length>before.length);assert.ok(fs.existsSync(paths(c).stamp));});
after(()=>fs.rmSync(ROOT,{recursive:true,force:true}));
function leftovers(c){const d=paths(c).d;return fs.existsSync(d)?fs.readdirSync(d).filter(x=>x.startsWith('.tmp-native-elf-')||/^stamp\.json\..*\.tmp$/.test(x)):[];}
test('two concurrent preparations both succeed and leave no temporary files',async()=>{const c=makeCase();config(c);const [a,b]=await Promise.all([runAsync(c),runAsync(c)]);assert.equal(a.status,0,a.stderr);assert.equal(b.status,0,b.stderr);assert.ok(fs.existsSync(paths(c).bin));assert.ok(fs.existsSync(paths(c).stamp));assert.deepEqual(leftovers(c),[]);});
test('a stamp that cannot be written leaves no final binary and no temporary files',()=>{const c=makeCase();config(c);fs.mkdirSync(path.join(paths(c).d,'stamp.json'),{recursive:true});fs.writeFileSync(path.join(paths(c).d,'stamp.json','keep'),'x');const r=run(c);assert.equal(r.status,1);assert.equal(fs.existsSync(paths(c).bin),false);assert.deepEqual(leftovers(c),[]);});
test('native-elf without any tarball hash is rejected before any download',()=>{const c=makeCase();config(c,{tarball_sha256:undefined,tarball_integrity:undefined});const r=run(c);assert.equal(r.status,1);assert.match(r.stderr,/has no tarball_sha256 or tarball_integrity/);assert.match(r.stderr,/tarball_sha256 または tarball_integrity がありません/);assert.equal(fs.readFileSync(c.log,'utf8'),'');assert.equal(fs.existsSync(paths(c).bin),false);});
test('an extracted package/claude that is a symlink is rejected',()=>{const c=makeCase();const stage=path.join(ROOT,`link-stage-${++serial}`);fs.mkdirSync(path.join(stage,'package'),{recursive:true});fs.writeFileSync(path.join(stage,'package','real'),ELF);fs.symlinkSync('real',path.join(stage,'package','claude'));const tgz=path.join(ROOT,`link-${serial}.tgz`);const t=cp.spawnSync('tar',['-czf',tgz,'-C',stage,'package'],{encoding:'utf8'});assert.equal(t.status,0,t.stderr);const bytes=fs.readFileSync(tgz);config(c,{tarball_sha256:sha256(bytes),tarball_integrity:`sha512-${crypto.createHash('sha512').update(bytes).digest('base64')}`,tarball_size:bytes.length});const r=run(c,tgz);assert.equal(r.status,1);assert.match(r.stderr,/not a regular file/);assert.equal(fs.existsSync(paths(c).bin),false);assert.deepEqual(leftovers(c),[]);});
test('a changed binary mtime is detected and the build is prepared again',()=>{const c=makeCase();config(c);assert.equal(run(c).status,0);const before=fs.readFileSync(c.log,'utf8');const future=new Date(Date.now()+60000);fs.utimesSync(paths(c).bin,future,future);const r=run(c);assert.equal(r.status,0,r.stderr);assert.ok(fs.readFileSync(c.log,'utf8').length>before.length);const st=JSON.parse(fs.readFileSync(paths(c).stamp,'utf8'));assert.equal(st.mtimeMs,fs.statSync(paths(c).bin).mtimeMs);});
test('insufficient space stops before any download',()=>{const c=makeCase();config(c,{binary_size:Number.MAX_SAFE_INTEGER});const r=run(c);assert.equal(r.status,1);assert.equal(fs.readFileSync(c.log,'utf8'),'');assert.deepEqual(leftovers(c),[]);});
test('patched hash mismatch leaves no temporary directory',()=>{const c=makeCase();config(c,{patched_sha256:'0'.repeat(64)});const r=run(c);assert.equal(r.status,1);assert.deepEqual(leftovers(c),[]);});
