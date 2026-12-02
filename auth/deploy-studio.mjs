import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const configPath = fileURLToPath(new URL('./wrangler.jsonc', import.meta.url));
const schemaPath = fileURLToPath(new URL('./drafts.sql', import.meta.url));
const databaseName = 'zeti-blog-drafts';

function wrangler(args, stdio = 'inherit') {
  const result = spawnSync(process.execPath, [
    process.env.npm_execpath, 'exec', '--yes', '--package=wrangler@4', '--', 'wrangler', ...args,
  ], { stdio, encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

function run(args, stdio) {
  const result = wrangler(args, stdio);
  if (result.status !== 0) throw new Error(`Wrangler 작업에 실패했습니다 (${args.slice(0, 2).join(' ')}).`);
  return result.stdout;
}

function findDatabase() {
  const rows = JSON.parse(run(['d1', 'list', '--json', '--config', configPath], ['ignore', 'pipe', 'inherit']));
  return rows.find(row => row.name === databaseName);
}

let startedLogin = false;
try {
  if (wrangler(['whoami', '--json'], 'ignore').status !== 0) {
    console.log('Cloudflare에서 이 터미널의 기기 코드를 확인하고 Continue → Allow를 선택하세요.');
    run(['login', '--device', '--no-use-keyring', '--scopes', 'account:read', 'user:read',
      'workers_scripts:write', 'workers_routes:write', 'zone:read', 'd1:write']);
    startedLogin = true;
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const bindings = config.d1_databases || [];
  const binding = bindings.find(item => item.binding === 'DRAFTS_DB');
  let database = findDatabase();
  if (!database && !binding?.database_id) {
    run(['d1', 'create', databaseName, '--location', 'apac', '--update-config=false', '--config', configPath]);
    database = findDatabase();
  }
  if (!database?.uuid || (binding?.database_id && binding.database_id !== database.uuid)) {
    throw new Error('기존 초안 저장소와 Cloudflare의 데이터베이스 ID를 확인해 주세요.');
  }
  if (!binding?.database_id) {
    config.d1_databases = [...bindings.filter(item => item !== binding),
      { binding: 'DRAFTS_DB', database_name: databaseName, database_id: database.uuid }];
    writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
  }
  run(['d1', 'execute', databaseName, '--remote', '--file', schemaPath, '--config', configPath]);
  run(['deploy', '--config', configPath]);
  const studio = 'https://blog-auth.rom.kr/studio/';
  const [page, anonymous] = await Promise.all([fetch(studio), fetch(new URL('/drafts', studio))]);
  if (page.status !== 200 || anonymous.status !== 401) throw new Error('운영 편집기와 로그인 보호 상태를 다시 확인해 주세요.');
  console.log('초안 저장과 미리보기가 배포되었습니다. ' + studio);
} finally {
  if (startedLogin) run(['logout']);
}
