import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const JSIGN_VERSION = '7.6';
const JSIGN_SHA256 = '6cf58aa080e7ff82656f320cff8d4a3bff30408df8766806dcba3740dd839fa5';

function findExecutables(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.exe'))
    .map((entry) => join(entry.parentPath, entry.name));
}

function isSigned(file) {
  const pe = readFileSync(file);
  const optionalHeader = pe.readUInt32LE(0x3c) + 24;
  const dataDirectories = optionalHeader + (pe.readUInt16LE(optionalHeader) === 0x20b ? 112 : 96);
  const certificateTableSize = pe.readUInt32LE(dataDirectories + 4 * 8 + 4);
  return certificateTableSize > 0;
}

async function downloadJsign() {
  const res = await fetch(`https://github.com/ebourg/jsign/releases/download/${JSIGN_VERSION}/jsign-${JSIGN_VERSION}.jar`);
  if (!res.ok) {
    throw new Error(`jsign download failed (${res.status})`);
  }
  const jar = Buffer.from(await res.arrayBuffer());
  const digest = createHash('sha256').update(jar).digest('hex');
  if (digest !== JSIGN_SHA256) {
    throw new Error(`jsign checksum mismatch: expected ${JSIGN_SHA256}, got ${digest}`);
  }
  const path = join(process.env.RUNNER_TEMP, 'jsign.jar');
  writeFileSync(path, jar);
  return path;
}

const dir = process.argv[2];
const unsigned = findExecutables(dir).filter((file) => !isSigned(file));
if (unsigned.length === 0) {
  console.log(`No unsigned Windows binaries in ${dir}`);
  process.exit(0);
}

const jar = await downloadJsign();
const token = execFileSync('az', ['account', 'get-access-token', '--resource', 'https://codesigning.azure.net', '--query', 'accessToken', '-o', 'tsv'], {
  encoding: 'utf8',
}).trim();

const signingArgs = ['--storetype', 'TRUSTEDSIGNING', '--keystore', 'neu.codesigning.azure.net', '--storepass', 'env:AZURE_TOKEN', '--alias', 's8labs/s8labs-public'];

console.log(`Signing ${unsigned.join(', ')}`);
execFileSync('java', ['-jar', jar, ...signingArgs, ...unsigned], { stdio: 'inherit', env: { ...process.env, AZURE_TOKEN: token } });
