import fs from 'fs';
import { execSync } from 'child_process';

execSync(
  'npx esbuild src/firebase-client.ts --bundle --minify --format=iife --outfile=firebase-client.js',
  { stdio: 'inherit' },
);

const bundle = fs
  .readFileSync('firebase-client.js', 'utf8')
  .trim()
  .replace(/<\/script/gi, '<\\/script')
  .replace(/<!--/g, '\\x3C!--');

const html = fs.readFileSync('index.html', 'utf8');
const inlineTag = `<script id="fg-firebase-bundle">${bundle}</script>`;

let nextHtml;
if (html.includes('<script id="fg-firebase-bundle">')) {
  nextHtml = html.replace(
    /<script id="fg-firebase-bundle">[\s\S]*?<\/script>/,
    () => inlineTag,
  );
} else if (html.includes('<script src="firebase-client.js"></script>')) {
  nextHtml = html.replace(
    '<script src="firebase-client.js"></script>',
    () => inlineTag,
  );
} else {
  throw new Error('Firebase bundle insertion point not found in index.html');
}

if (nextHtml !== html) {
  fs.writeFileSync('index.html', nextHtml, 'utf8');
}
