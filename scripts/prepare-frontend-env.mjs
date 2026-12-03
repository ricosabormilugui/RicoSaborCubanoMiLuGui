import { readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const local = process.argv[2] === 'local';
let fileValues = {};
if (local) {
  try {
    fileValues = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const value = key => (process.env[key] ?? fileValues[key] ?? '').trim();
const projectId = value('CLARITY_PROJECT_ID');
const validProjectId = /^[a-z0-9]{6,32}$/.test(projectId);
const config = {
  enabled: value('CLARITY_ENABLED').toLowerCase() === 'true' && validProjectId,
  projectId: validProjectId ? projectId : ''
};
const target = local ? 'clarity.local.generated.json' : 'clarity.build.generated.json';
writeFileSync(new URL('../src/environments/' + target, import.meta.url), JSON.stringify(config) + '\n');
