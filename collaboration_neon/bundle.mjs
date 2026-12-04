import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
await mkdir('../build/neon-function',{recursive:true});
await build({entryPoints:['index.mjs'],bundle:true,minify:true,platform:'node',target:'node24',format:'esm',
  banner:{js:"import{createRequire as ___cr}from'node:module';import{fileURLToPath as ___f}from'node:url';import{dirname as ___d}from'node:path';const require=___cr(import.meta.url);const __filename=___f(import.meta.url);const __dirname=___d(__filename);"},
  outfile:'../build/neon-function/index.mjs'});
await writeFile('../build/neon-function/package.json',JSON.stringify({type:'module'}));
console.log('Função pronta para Node.js 24. Nenhum segredo incorporado.');
