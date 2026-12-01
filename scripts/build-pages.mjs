import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

// Publish only the demo and its browser assets, not repository metadata or tests.
const project = new URL('../', import.meta.url);
const site = new URL('_site/', project);
await rm(site, { recursive: true, force: true });
await mkdir(site, { recursive: true });
for (const directory of ['demo', 'src']) {
  await cp(new URL(`${directory}/`, project), new URL(`${directory}/`, site), {
    recursive: true,
  });
}

// Keep /demo/ working and make the project Pages URL itself open the demo.
// Only the entry HTML changes; the browser modules keep their original paths.
let html = await readFile(new URL('demo/index.html', site), 'utf8');
for (const [from, to] of [
  ['href="../src/styles.css"', 'href="./src/styles.css"'],
  ['href="./demo.css"', 'href="./demo/demo.css"'],
  ['src="./demo.js"', 'src="./demo/demo.js"'],
]) {
  if (!html.includes(from)) throw new Error(`Demo entry changed: ${from}`);
  html = html.replace(from, to);
}
await writeFile(new URL('index.html', site), html);
await writeFile(new URL('.nojekyll', site), '');
console.log('Pages artifact generated in _site/');
