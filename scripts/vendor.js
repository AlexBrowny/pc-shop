// Копирует в public/vendor то, что сайт берёт из node_modules (three.js и шрифты), чтобы на хостинге их отдавал CDN,
// а не серверная функция: каждая загрузка страницы иначе тратит время функции на мегабайты статики.
// Папка public/vendor создаётся при сборке (npm run vendor / vercel-build) и не хранится в git.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'public', 'vendor');
const threeDir = path.join(root, 'node_modules', 'three');
const fontsDir = path.join(root, 'node_modules', '@fontsource-variable');
const log = (line) => process.stdout.write(`${line}\n`);

/** Все модули three/addons/..., которые импортирует код сайта. */
function usedAddons() {
  const found = new Set();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) {
        for (const m of fs.readFileSync(full, 'utf8').matchAll(/from\s+'three\/addons\/([^']+)'/g)) found.add(`examples/jsm/${m[1]}`);
      }
    }
  };
  walk(path.join(root, 'public', 'js'));
  return [...found];
}

const copied = new Set();
function copyWithImports(rel) {
  if (copied.has(rel)) return;
  copied.add(rel);
  const from = path.join(threeDir, rel);
  const to = path.join(out, 'three', rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  // относительные импорты (./Pass.js, ../shaders/CopyShader.js) тянем следом
  for (const m of fs.readFileSync(from, 'utf8').matchAll(/(?:from|import)\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
    copyWithImports(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
  }
}

if (!fs.existsSync(threeDir)) {
  log('vendor: пакет three не установлен — пропускаю (выполните npm install)');
  process.exit(0);
}
fs.rmSync(out, { recursive: true, force: true });
for (const rel of ['build/three.module.js', ...usedAddons()]) copyWithImports(rel);

for (const family of ['manrope', 'unbounded']) {
  const src = path.join(fontsDir, family);
  if (fs.existsSync(src)) fs.cpSync(src, path.join(out, 'fonts', family), { recursive: true });
}

let bytes = 0;
const size = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) size(full);
    else bytes += fs.statSync(full).size;
  }
};
size(out);
log(`vendor: скопировано ${copied.size} модулей three.js и шрифты → public/vendor (${(bytes / 1024 / 1024).toFixed(1)} МБ)`);
