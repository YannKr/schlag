/**
 * Deploy `dist/` to production in two steps (npm run deploy).
 *
 * index.html and the script it names do not go live at the same instant. If
 * a browser asks for the new script too early, Pages answers with index.html
 * and Cloudflare caches that under the script's address for a year: the site
 * stays down. So publish the new script beside the old page first, wait until
 * it is served, and only then publish the new page.
 */
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const SITE = 'https://schlag.ypk.sh';
const BRANCH = 'main';
const INDEX = 'dist/index.html';

const scriptIn = (html) => html.match(/\/_expo\/static\/js\/web\/entry-[a-f0-9]+\.js/)?.[0];
const isScript = (response) =>
  response.ok && (response.headers.get('content-type') ?? '').includes('javascript');
const deploy = () =>
  execFileSync(
    'npx',
    ['wrangler', 'pages', 'deploy', 'dist', '--project-name', 'schlag', '--branch', BRANCH],
    { stdio: 'inherit' },
  );

const newPage = readFileSync(INDEX, 'utf8');
const newScript = scriptIn(newPage);
const oldPage = await (await fetch(SITE)).text();
const oldScript = scriptIn(oldPage);
if (!newScript || !oldScript) throw new Error('No entry script found in the new or the live page.');

if (newScript !== oldScript) {
  // The live page needs its own script until the switch, and open tabs after it.
  const response = await fetch(SITE + oldScript);
  if (!isScript(response)) throw new Error(`The live script ${oldScript} is not a script.`);
  writeFileSync(`dist${oldScript}`, Buffer.from(await response.arrayBuffer()));

  writeFileSync(INDEX, oldPage);
  try {
    deploy();
  } finally {
    writeFileSync(INDEX, newPage);
  }

  // A query string has its own cache entry, so an early request does no harm.
  let inARow = 0;
  for (let i = 0; i < 60 && inARow < 5; i++) {
    await sleep(2000);
    inARow = isScript(await fetch(`${SITE}${newScript}?check=${Date.now()}`)) ? inARow + 1 : 0;
  }
  if (inARow < 5 || !isScript(await fetch(SITE + newScript))) {
    throw new Error(`${newScript} is not served as a script. The old version is still live.`);
  }
}

deploy();

for (let i = 0; i < 30; i++) {
  if (scriptIn(await (await fetch(SITE)).text()) === newScript) {
    if (!isScript(await fetch(SITE + newScript))) throw new Error('The live script is broken.');
    console.log(`Live: ${SITE} serves ${newScript}`);
    process.exit(0);
  }
  await sleep(2000);
}
throw new Error('The new page is not live yet. Check the Cloudflare dashboard.');
