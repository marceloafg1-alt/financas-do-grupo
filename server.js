import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = '0.0.0.0';

const BLOCKED_PREFIXES = ['/src', '/scripts', '/node_modules', '/.git', '/.aistudio'];
const BLOCKED_FILES = new Set([
  '/server.js',
  '/package.json',
  '/package-lock.json',
  '/tsconfig.json',
  '/eslint.config.mjs',
  '/firestore.rules',
  '/firebase-blueprint.json',
  '/firebase-applet-config.json',
  '/security_spec.md',
  '/metadata.json',
  '/.env',
  '/.env.example',
]);

app.use((req, res, next) => {
  const reqPath = (req.path || '').toLowerCase();
  if (
    BLOCKED_FILES.has(reqPath) ||
    BLOCKED_PREFIXES.some((p) => reqPath === p || reqPath.startsWith(p + '/')) ||
    reqPath.endsWith('.rules') ||
    reqPath.endsWith('.ts')
  ) {
    return res.status(404).end();
  }
  return next();
});

app.use(express.static(__dirname, {
  setHeaders(res, filePath) {
    if (filePath.endsWith('.webmanifest')) {
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    }
  }
}));

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Server listening on http://${HOST}:${PORT}`);
});
