// Gera apps/site/public/capa-padrao.jpg a partir de capa.html.
// Uso: node arte/capa-padrao/render.mjs [saida.png]
// O Playwright vem do projeto de vídeos (videos/loops-evento); o navegador é o Chrome instalado
// (PW_CHANNEL=msedge para usar o Edge).
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const raiz = path.resolve(aqui, '../..');
const require = createRequire(path.join(raiz, 'videos/loops-evento/package.json'));
const { chromium } = require('playwright');

const saida = path.resolve(process.argv[2] ?? path.join(raiz, 'apps/site/public/capa-padrao.jpg'));

// file:// não deixa a página ler logo.json com fetch; a flag libera só para este render.
const navegador = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'chrome', args: ['--allow-file-access-from-files'] });
const pagina = await navegador.newPage({ viewport: { width: 800, height: 800 }, deviceScaleFactor: 1 });
await pagina.goto(pathToFileURL(path.join(aqui, 'capa.html')).href);
await pagina.evaluate(() => window.pronto);
const jpg = saida.endsWith('.jpg');
await pagina.locator('.capa').screenshot({ path: saida, type: jpg ? 'jpeg' : 'png', ...(jpg ? { quality: 88 } : {}) });
await navegador.close();
console.log('gerado:', saida);
