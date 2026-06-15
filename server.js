// שרת HTTP מובנה (ללא Express) - מגיש את הממשק ואת ה-API, עם אימות משתמשים.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname, normalize } from 'node:path';
import crypto from 'node:crypto';
import * as db from './db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, 'public');
const PORT = process.env.PORT || 3000;

// סשנים בזיכרון: token -> userId (נמחקים בהפעלה מחדש של השרת)
const sessions = new Map();
const SESSION_COOKIE = 'sid';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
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

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function sessionUserId(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  return sessions.get(token) || null;
}

function sessionCookie(token) {
  // HttpOnly מונע גישה מ-JS; SameSite=Lax; שנה תוקף
  return `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 365}`;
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

// ---------- אימות ----------
async function handleAuth(req, res, action) {
  const method = req.method;
  if (action === 'status' && method === 'GET') {
    // setup=true כל עוד אין משתמשים (יש ליצור מנהל ראשון)
    return sendJson(res, 200, { setup: db.countUsers() === 0 });
  }
  if (action === 'register' && method === 'POST') {
    // הרשמה פתוחה רק ליצירת המנהל הראשון; אחר כך משתמשים נוצרים ע"י המנהל
    if (db.countUsers() > 0) return sendJson(res, 403, { error: 'ההרשמה סגורה — פנה למנהל המערכת' });
    const { username, password } = await readBody(req);
    const result = db.createUser(username, password, { role: 'admin' });
    if (result.error) return sendJson(res, 400, result);
    const token = crypto.randomBytes(24).toString('hex');
    sessions.set(token, result.id);
    return sendJson(res, 201, { user: result }, { 'Set-Cookie': sessionCookie(token) });
  }
  if (action === 'login' && method === 'POST') {
    const { username, password } = await readBody(req);
    const user = db.verifyUser(username, password);
    if (!user) return sendJson(res, 401, { error: 'שם משתמש או סיסמה שגויים' });
    const full = db.getUserById(user.id); // כולל role
    if (db.isExpired(full)) {
      return sendJson(res, 403, { error: 'תוקף המנוי הסתיים. יש לחדש את המנוי כדי להיכנס למערכת.', expired: true });
    }
    const token = crypto.randomBytes(24).toString('hex');
    sessions.set(token, user.id);
    return sendJson(res, 200, { user: full }, { 'Set-Cookie': sessionCookie(token) });
  }
  if (action === 'logout' && method === 'POST') {
    const token = parseCookies(req)[SESSION_COOKIE];
    if (token) sessions.delete(token);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': `${SESSION_COOKIE}=; HttpOnly; Path=/; Max-Age=0` });
  }
  if (action === 'me' && method === 'GET') {
    const uid = sessionUserId(req);
    const user = uid ? db.getUserById(uid) : null;
    if (!user) return sendJson(res, 401, { error: 'לא מחובר' });
    if (db.isExpired(user)) return sendJson(res, 403, { error: 'תוקף המנוי הסתיים. יש לחדש את המנוי.', expired: true });
    return sendJson(res, 200, { user });
  }
  return sendJson(res, 404, { error: 'נתיב לא קיים' });
}

// ---------- ניהול משתמשים (מנהל בלבד) ----------
async function handleAdmin(req, res, parts, uid) {
  const me = db.getUserById(uid);
  if (!me || me.role !== 'admin') return sendJson(res, 403, { error: 'נדרשת הרשאת מנהל' });

  const method = req.method;
  const sub = parts[2]; // 'users'
  const targetId = parts[3] ? Number(parts[3]) : null;

  if (sub === 'users') {
    if (method === 'GET') return sendJson(res, 200, db.listUsers());
    if (method === 'POST') {
      const body = await readBody(req);
      const result = db.createUser(body.username, body.password, {
        role: 'user',
        companyName: body.companyName,
        businessNumber: body.businessNumber,
        phone: body.phone,
        address: body.address,
        email: body.email,
        logo: body.logo,
        subscriptionUntil: body.subscriptionUntil,
      });
      return result.error ? sendJson(res, 400, result) : sendJson(res, 201, result);
    }
    if (method === 'PUT' && targetId !== null) {
      const body = await readBody(req);
      const result = db.updateUser(targetId, body);
      return result.error ? sendJson(res, 400, result) : sendJson(res, 200, result);
    }
    if (method === 'DELETE' && targetId !== null) {
      if (targetId === uid) return sendJson(res, 400, { error: 'אי אפשר למחוק את עצמך' });
      return db.deleteUser(targetId) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'משתמש לא נמצא' });
    }
  }
  return sendJson(res, 404, { error: 'נתיב לא קיים' });
}

// ---------- נתיבי נתונים (דורשים אימות; uid הוא מזהה המשתמש המחובר) ----------
async function handleData(req, res, resource, id, parts, uid) {
  const method = req.method;

  if (resource === 'products') {
    if (method === 'POST' && id !== null && parts[3] === 'move') {
      const body = await readBody(req);
      return db.moveProduct(uid, id, body.direction)
        ? sendJson(res, 200, { ok: true })
        : sendJson(res, 400, { error: 'לא ניתן להזיז את המוצר' });
    }
    if (method === 'GET' && id === null) return sendJson(res, 200, db.listProducts(uid));
    if (method === 'POST' && id === null) {
      const body = await readBody(req);
      if (!body.name || !String(body.name).trim()) return sendJson(res, 400, { error: 'שם מוצר הוא שדה חובה' });
      return sendJson(res, 201, db.createProduct(uid, body));
    }
    if (method === 'PUT' && id !== null) {
      const body = await readBody(req);
      const updated = db.updateProduct(uid, id, body);
      return updated ? sendJson(res, 200, updated) : sendJson(res, 404, { error: 'מוצר לא נמצא' });
    }
    if (method === 'DELETE' && id !== null) {
      return db.deleteProduct(uid, id) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'מוצר לא נמצא' });
    }
  }

  if (resource === 'movements') {
    if (method === 'GET') return sendJson(res, 200, db.listMovements(uid));
    if (method === 'POST') {
      const body = await readBody(req);
      const result = db.createMovement(uid, body);
      return result.error ? sendJson(res, 400, result) : sendJson(res, 201, result);
    }
  }

  if (resource === 'categories') {
    if (method === 'GET') return sendJson(res, 200, db.listCategories(uid));
    if (method === 'POST') {
      const body = await readBody(req);
      const result = db.createCategory(uid, body.name);
      return result.error ? sendJson(res, 400, result) : sendJson(res, 201, result);
    }
    if (method === 'DELETE') {
      const body = await readBody(req);
      return db.deleteCategory(uid, body.name) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'קטגוריה לא נמצאה' });
    }
  }

  if (resource === 'employees') {
    if (method === 'GET') return sendJson(res, 200, db.listEmployees(uid));
    if (method === 'POST') {
      const body = await readBody(req);
      const result = db.createEmployee(uid, body.name);
      return result.error ? sendJson(res, 400, result) : sendJson(res, 201, result);
    }
    if (method === 'DELETE') {
      const body = await readBody(req);
      return db.deleteEmployee(uid, body.name) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'עובד לא נמצא' });
    }
  }

  if (resource === 'suppliers') {
    if (method === 'GET') return sendJson(res, 200, db.listSuppliers(uid));
    if (method === 'POST') {
      const body = await readBody(req);
      const result = db.createSupplier(uid, body);
      return result.error ? sendJson(res, 400, result) : sendJson(res, 201, result);
    }
    if (method === 'DELETE' && id !== null) {
      return db.deleteSupplier(uid, id) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'ספק לא נמצא' });
    }
  }

  if (resource === 'materials') {
    if (method === 'GET' && id === null) return sendJson(res, 200, db.listMaterials(uid));
    if (method === 'POST' && id === null) {
      const body = await readBody(req);
      const result = db.createMaterial(uid, body);
      return result.error ? sendJson(res, 400, result) : sendJson(res, 201, result);
    }
    if (method === 'PUT' && id !== null) {
      const body = await readBody(req);
      const updated = db.updateMaterial(uid, id, body);
      return updated ? sendJson(res, 200, updated) : sendJson(res, 404, { error: 'חומר גלם לא נמצא' });
    }
    if (method === 'DELETE' && id !== null) {
      return db.deleteMaterial(uid, id) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'חומר גלם לא נמצא' });
    }
  }

  if (resource === 'jobs') {
    if (method === 'GET' && id === null) return sendJson(res, 200, db.listJobs(uid));
    if (method === 'POST' && id === null) {
      const body = await readBody(req);
      const result = db.createJob(uid, body);
      return result.error ? sendJson(res, 400, result) : sendJson(res, 201, result);
    }
    if (method === 'PUT' && id !== null) {
      const body = await readBody(req);
      const updated = db.updateJob(uid, id, body);
      return updated ? sendJson(res, 200, updated) : sendJson(res, 404, { error: 'הזמנה לא נמצאה' });
    }
    if (method === 'DELETE' && id !== null) {
      return db.deleteJob(uid, id) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'הזמנה לא נמצאה' });
    }
  }

  if (resource === 'settings') {
    if (method === 'GET') return sendJson(res, 200, db.getSettings(uid));
    if (method === 'PUT') {
      const body = await readBody(req);
      return sendJson(res, 200, db.updateSettings(uid, body));
    }
  }

  if (resource === 'stats' && method === 'GET') {
    return sendJson(res, 200, db.getStats(uid));
  }

  return sendJson(res, 404, { error: 'נתיב API לא קיים' });
}

async function handleApi(req, res, pathname) {
  const parts = pathname.split('/').filter(Boolean); // ['api', 'products', '5']
  const resource = parts[1];
  const id = parts[2] ? Number(parts[2]) : null;

  try {
    // נתיבי אימות פתוחים (register/login/logout/me)
    if (resource === 'auth') return await handleAuth(req, res, parts[2]);

    // כל שאר הנתיבים דורשים משתמש מחובר
    const uid = sessionUserId(req);
    const authUser = uid ? db.getUserById(uid) : null;
    if (!authUser) return sendJson(res, 401, { error: 'יש להתחבר' });
    if (db.isExpired(authUser)) return sendJson(res, 403, { error: 'תוקף המנוי הסתיים. יש לחדש את המנוי.', expired: true });

    // ניהול משתמשים (מנהל בלבד)
    if (resource === 'admin') return await handleAdmin(req, res, parts, uid);

    return await handleData(req, res, resource, id, parts, uid);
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
