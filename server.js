// שרת HTTP מובנה (ללא Express) - מגיש את הממשק ואת ה-API.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname, normalize } from 'node:path';
import * as db from './db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, 'public');
const PORT = process.env.PORT || 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 8e6) reject(new Error('גוף בקשה גדול מדי'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON לא תקין'));
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(req, res) {
  let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = normalize(join(PUBLIC_DIR, urlPath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  try {
    const content = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    });
    res.end(content);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('הדף לא נמצא');
  }
}

async function handleApi(req, res, pathname) {
  const method = req.method;
  const parts = pathname.split('/').filter(Boolean); // ['api', 'products', '5']
  const resource = parts[1];
  const id = parts[2] ? Number(parts[2]) : null;

  try {
    // מוצרים
    if (resource === 'products') {
      if (method === 'POST' && id !== null && parts[3] === 'move') {
        const body = await readBody(req);
        return db.moveProduct(id, body.direction)
          ? sendJson(res, 200, { ok: true })
          : sendJson(res, 400, { error: 'לא ניתן להזיז את המוצר' });
      }
      if (method === 'GET' && id === null) return sendJson(res, 200, db.listProducts());
      if (method === 'POST' && id === null) {
        const body = await readBody(req);
        if (!body.name || !String(body.name).trim()) {
          return sendJson(res, 400, { error: 'שם מוצר הוא שדה חובה' });
        }
        return sendJson(res, 201, db.createProduct(body));
      }
      if (method === 'PUT' && id !== null) {
        const body = await readBody(req);
        const updated = db.updateProduct(id, body);
        return updated ? sendJson(res, 200, updated) : sendJson(res, 404, { error: 'מוצר לא נמצא' });
      }
      if (method === 'DELETE' && id !== null) {
        return db.deleteProduct(id)
          ? sendJson(res, 200, { ok: true })
          : sendJson(res, 404, { error: 'מוצר לא נמצא' });
      }
    }

    // תנועות מלאי
    if (resource === 'movements') {
      if (method === 'GET') return sendJson(res, 200, db.listMovements());
      if (method === 'POST') {
        const body = await readBody(req);
        const result = db.createMovement(body);
        return result.error ? sendJson(res, 400, result) : sendJson(res, 201, result);
      }
    }

    // קטגוריות
    if (resource === 'categories') {
      if (method === 'GET') return sendJson(res, 200, db.listCategories());
      if (method === 'POST') {
        const body = await readBody(req);
        const result = db.createCategory(body.name);
        return result.error ? sendJson(res, 400, result) : sendJson(res, 201, result);
      }
      if (method === 'DELETE') {
        const body = await readBody(req);
        return db.deleteCategory(body.name)
          ? sendJson(res, 200, { ok: true })
          : sendJson(res, 404, { error: 'קטגוריה לא נמצאה' });
      }
    }

    // מאגר ספקים גלובלי
    if (resource === 'suppliers') {
      if (method === 'GET') return sendJson(res, 200, db.listSuppliers());
      if (method === 'POST') {
        const body = await readBody(req);
        const result = db.createSupplier(body);
        return result.error ? sendJson(res, 400, result) : sendJson(res, 201, result);
      }
      if (method === 'DELETE' && id !== null) {
        return db.deleteSupplier(id)
          ? sendJson(res, 200, { ok: true })
          : sendJson(res, 404, { error: 'ספק לא נמצא' });
      }
    }

    // חומרי גלם
    if (resource === 'materials') {
      if (method === 'GET' && id === null) return sendJson(res, 200, db.listMaterials());
      if (method === 'POST' && id === null) {
        const body = await readBody(req);
        const result = db.createMaterial(body);
        return result.error ? sendJson(res, 400, result) : sendJson(res, 201, result);
      }
      if (method === 'PUT' && id !== null) {
        const body = await readBody(req);
        const updated = db.updateMaterial(id, body);
        return updated ? sendJson(res, 200, updated) : sendJson(res, 404, { error: 'חומר גלם לא נמצא' });
      }
      if (method === 'DELETE' && id !== null) {
        return db.deleteMaterial(id)
          ? sendJson(res, 200, { ok: true })
          : sendJson(res, 404, { error: 'חומר גלם לא נמצא' });
      }
    }

    // ניהול עבודות (הזמנות)
    if (resource === 'jobs') {
      if (method === 'GET' && id === null) return sendJson(res, 200, db.listJobs());
      if (method === 'POST' && id === null) {
        const body = await readBody(req);
        const result = db.createJob(body);
        return result.error ? sendJson(res, 400, result) : sendJson(res, 201, result);
      }
      if (method === 'PUT' && id !== null) {
        const body = await readBody(req);
        const updated = db.updateJob(id, body);
        return updated ? sendJson(res, 200, updated) : sendJson(res, 404, { error: 'הזמנה לא נמצאה' });
      }
      if (method === 'DELETE' && id !== null) {
        return db.deleteJob(id)
          ? sendJson(res, 200, { ok: true })
          : sendJson(res, 404, { error: 'הזמנה לא נמצאה' });
      }
    }

    // סטטיסטיקות
    if (resource === 'stats' && method === 'GET') {
      return sendJson(res, 200, db.getStats());
    }

    return sendJson(res, 404, { error: 'נתיב API לא קיים' });
  } catch (e) {
    return sendJson(res, 400, { error: e.message });
  }
}

const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname.startsWith('/api/')) {
    handleApi(req, res, pathname);
  } else {
    serveStatic(req, res);
  }
});

server.listen(PORT, () => {
  console.log(`\n  מערכת המלאי פועלת! פתח בדפדפן:  http://localhost:${PORT}\n`);
});
