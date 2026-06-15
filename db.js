// שכבת גישה לנתונים - מסד נתונים מבוסס קובץ JSON בצד השרת.
// רב-משתמשי: לכל משתמש מאגר (bucket) נפרד. אין תלות בחבילות חיצוניות.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import crypto from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_FILE = join(__dirname, 'data.json');

const DEFAULT_SETTINGS = { companyName: 'מערכת ניהול מלאי', logo: '', businessNumber: '', phone: '', address: '' };

function emptyBucket() {
  return {
    products: [],
    movements: [],
    categories: [],
    employees: [],
    suppliers: [],
    materials: [],
    jobs: [],
    settings: { ...DEFAULT_SETTINGS },
    seq: { product: 0, movement: 0, supplier: 0, material: 0, job: 0 },
  };
}

const now = () => new Date().toISOString();

// תאריך מקומי בפורמט YYYY-MM-DD
function todayYMD() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// האם המנוי של המשתמש פקע. מנהל תמיד פעיל; תאריך ריק = ללא הגבלה.
export function isExpired(user) {
  if (!user) return true;
  if ((user.role || 'user') === 'admin') return false;
  if (!user.subscriptionUntil) return false;
  return user.subscriptionUntil < todayYMD();
}

// מיגרציות ברמת מאגר (מבטיח שדות חדשים בנתונים ישנים)
function migrateBucket(b) {
  b.products = b.products || [];
  b.movements = b.movements || [];
  b.categories = b.categories || [];
  b.employees = b.employees || [];
  b.suppliers = b.suppliers || [];
  b.materials = b.materials || [];
  b.jobs = b.jobs || [];
  b.settings = { ...DEFAULT_SETTINGS, ...(b.settings || {}) };
  b.seq = { product: 0, movement: 0, supplier: 0, material: 0, job: 0, ...(b.seq || {}) };
  for (const p of b.products) {
    if (p.category && !b.categories.includes(p.category)) b.categories.push(p.category);
    if (p.location === undefined) p.location = p.sku || '';
    delete p.sku;
  }
  if (b.products.some((p) => typeof p.order !== 'number')) {
    b.products.forEach((p, i) => { p.order = i; });
  }
  return b;
}

function load() {
  if (!existsSync(DB_FILE)) return { users: [], buckets: {}, legacy: null, seq: { user: 0 } };
  try {
    const raw = readFileSync(DB_FILE, 'utf8').trim();
    if (!raw) return { users: [], buckets: {}, legacy: null, seq: { user: 0 } };
    const data = JSON.parse(raw);

    // פורמט רב-משתמשי חדש
    if (data.users || data.buckets) {
      const buckets = data.buckets || {};
      for (const id of Object.keys(buckets)) migrateBucket(buckets[id]);
      const legacy = data.legacy ? migrateBucket(data.legacy) : null;
      return {
        users: data.users || [],
        buckets,
        legacy,
        seq: { user: (data.seq && data.seq.user) || 0 },
      };
    }

    // פורמט ישן (חד-משתמשי): שומרים את הנתונים כ-legacy שיוקצה למשתמש הראשון
    const legacy = migrateBucket({
      products: data.products,
      movements: data.movements,
      categories: data.categories,
      suppliers: data.suppliers,
      materials: data.materials,
      jobs: data.jobs,
      settings: data.settings,
      seq: data.seq,
    });
    return { users: [], buckets: {}, legacy, seq: { user: 0 } };
  } catch (e) {
    console.error('שגיאה בקריאת מסד הנתונים, מתחילים מבסיס ריק:', e.message);
    return { users: [], buckets: {}, legacy: null, seq: { user: 0 } };
  }
}

let state = load();

function persist() {
  writeFileSync(DB_FILE, JSON.stringify(state, null, 2), 'utf8');
}

// מיגרציה: ודא שתמיד יש מנהל אחד לפחות (המשתמש הראשון שנוצר)
if (state.users.length && !state.users.some((u) => u.role === 'admin')) {
  const first = state.users.slice().sort((a, b) => a.id - b.id)[0];
  first.role = 'admin';
  persist();
}

function bucket(userId) {
  return state.buckets[userId];
}

// ========== משתמשים ואימות ==========

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

export function countUsers() {
  return state.users.length;
}

export function listUsers() {
  return state.users.map((u) => {
    const s = (state.buckets[u.id] && state.buckets[u.id].settings) || {};
    return {
      id: u.id,
      username: u.username,
      email: u.email || '',
      password: u.plainPassword || '',
      role: u.role || 'user',
      subscriptionUntil: u.subscriptionUntil || '',
      expired: isExpired(u),
      settings: {
        companyName: s.companyName || '',
        businessNumber: s.businessNumber || '',
        phone: s.phone || '',
        address: s.address || '',
        logo: s.logo || '',
      },
      createdAt: u.createdAt,
    };
  });
}

export function createUser(username, password, opts = {}) {
  const u = String(username || '').trim().toLowerCase();
  if (!u) return { error: 'שם משתמש הוא שדה חובה' };
  if (!/^[a-z0-9._֐-׿-]{2,}$/i.test(u)) return { error: 'שם משתמש לא תקין (לפחות 2 תווים)' };
  if (String(password || '').length < 4) return { error: 'סיסמה חייבת להכיל לפחות 4 תווים' };
  if (state.users.some((x) => x.username === u)) return { error: 'שם המשתמש כבר תפוס' };

  const role = opts.role === 'admin' ? 'admin' : 'user';
  const salt = crypto.randomBytes(16).toString('hex');
  const user = {
    id: ++state.seq.user,
    username: u,
    email: String(opts.email || '').trim(),
    salt,
    passHash: hashPassword(password, salt),
    plainPassword: String(password), // עותק גלוי לתצוגה בפאנל הניהול
    role,
    subscriptionUntil: String(opts.subscriptionUntil || '').trim(),
    createdAt: now(),
  };
  state.users.push(user);

  // המשתמש הראשון יורש את הנתונים הקיימים (legacy); השאר מקבלים מאגר ריק
  if (state.legacy && Object.keys(state.buckets).length === 0) {
    state.buckets[user.id] = state.legacy;
    state.legacy = null;
  } else {
    state.buckets[user.id] = emptyBucket();
  }
  const s = state.buckets[user.id].settings;
  if (opts.companyName) s.companyName = String(opts.companyName).trim();
  if (opts.businessNumber) s.businessNumber = String(opts.businessNumber).trim();
  if (opts.phone) s.phone = String(opts.phone).trim();
  if (opts.address) s.address = String(opts.address).trim();
  if (opts.logo) s.logo = String(opts.logo);
  persist();
  return { id: user.id, username: user.username, role };
}

export function deleteUser(id) {
  const i = state.users.findIndex((u) => u.id === id);
  if (i === -1) return false;
  state.users.splice(i, 1);
  delete state.buckets[id];
  persist();
  return true;
}

export function updateUser(id, fields) {
  const user = state.users.find((u) => u.id === id);
  if (!user) return { error: 'משתמש לא נמצא' };

  // פרטי התחברות
  if (fields.username !== undefined) {
    const u = String(fields.username).trim().toLowerCase();
    if (!u) return { error: 'שם משתמש הוא שדה חובה' };
    if (state.users.some((x) => x.username === u && x.id !== id)) return { error: 'שם המשתמש כבר תפוס' };
    user.username = u;
  }
  if (fields.email !== undefined) user.email = String(fields.email).trim();
  if (fields.subscriptionUntil !== undefined) user.subscriptionUntil = String(fields.subscriptionUntil || '').trim();
  if (fields.password !== undefined && String(fields.password).length > 0) {
    if (String(fields.password).length < 4) return { error: 'סיסמה חייבת להכיל לפחות 4 תווים' };
    user.salt = crypto.randomBytes(16).toString('hex');
    user.passHash = hashPassword(fields.password, user.salt);
    user.plainPassword = String(fields.password);
  }

  // פרטי החברה (בהגדרות המאגר)
  const s = state.buckets[id] && state.buckets[id].settings;
  if (s) {
    if (fields.companyName !== undefined) s.companyName = String(fields.companyName).trim() || DEFAULT_SETTINGS.companyName;
    if (fields.businessNumber !== undefined) s.businessNumber = String(fields.businessNumber).trim();
    if (fields.phone !== undefined) s.phone = String(fields.phone).trim();
    if (fields.address !== undefined) s.address = String(fields.address).trim();
    if (fields.logo !== undefined) s.logo = String(fields.logo || '');
  }
  persist();
  return { id: user.id, username: user.username };
}

export function verifyUser(username, password) {
  const u = String(username || '').trim().toLowerCase();
  const user = state.users.find((x) => x.username === u);
  if (!user) return null;
  const hash = hashPassword(password, user.salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(user.passHash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return { id: user.id, username: user.username };
}

export function getUserById(id) {
  const user = state.users.find((x) => x.id === id);
  return user
    ? { id: user.id, username: user.username, role: user.role || 'user', subscriptionUntil: user.subscriptionUntil || '' }
    : null;
}

// ========== עוזרי נרמול ==========

function normalizeSizes(sizes) {
  if (!Array.isArray(sizes)) return [];
  return sizes
    .map((s) => ({ size: String(s.size).trim(), quantity: Number(s.quantity) || 0 }))
    .filter((s) => s.size && s.quantity > 0);
}

function normalizeSuppliers(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((s) => ({ name: String(s.name || '').trim(), phone: String(s.phone || '').trim() }))
    .filter((s) => s.name);
}

function normalizeImages(images) {
  return Array.isArray(images) ? images.map((x) => String(x || '')).filter(Boolean) : [];
}

function normalizeShipping(s) {
  if (!s || typeof s !== 'object') return null;
  const obj = {
    contactName: String(s.contactName || '').trim(),
    phone: String(s.phone || '').trim(),
    city: String(s.city || '').trim(),
    address: String(s.address || '').trim(),
    notes: String(s.notes || '').trim(),
  };
  return obj.contactName || obj.phone || obj.city || obj.address || obj.notes ? obj : null;
}

function applyStock(product, { quantity, sizes }) {
  if (product.hasSizes) {
    product.sizes = normalizeSizes(sizes);
    product.quantity = product.sizes.reduce((sum, s) => sum + s.quantity, 0);
  } else {
    product.sizes = [];
    product.quantity = Number(quantity) || 0;
  }
}

// ========== מוצרים ==========

export function listProducts(userId) {
  return bucket(userId).products.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export function getProduct(userId, id) {
  return bucket(userId).products.find((p) => p.id === id) || null;
}

export function moveProduct(userId, id, direction) {
  const sorted = bucket(userId).products.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const i = sorted.findIndex((p) => p.id === id);
  if (i === -1) return false;
  const j = direction === 'up' ? i - 1 : i + 1;
  if (j < 0 || j >= sorted.length) return false;
  const tmp = sorted[i].order;
  sorted[i].order = sorted[j].order;
  sorted[j].order = tmp;
  persist();
  return true;
}

export function createProduct(userId, { name, location = '', locationImage = '', category = '', price = 0, minStock = 0, image = '', hasSizes = false, quantity = 0, sizes = [], suppliers = [] }) {
  const b = bucket(userId);
  const id = ++b.seq.product;
  const maxOrder = b.products.reduce((m, p) => Math.max(m, p.order ?? 0), -1);
  const product = {
    id,
    order: maxOrder + 1,
    name: String(name).trim(),
    location: String(location).trim(),
    locationImage: String(locationImage || ''),
    category: String(category).trim(),
    price: Number(price) || 0,
    minStock: Number(minStock) || 0,
    image: String(image || ''),
    hasSizes: !!hasSizes,
    sizes: [],
    quantity: 0,
    suppliers: normalizeSuppliers(suppliers),
    createdAt: now(),
    updatedAt: now(),
  };
  applyStock(product, { quantity, sizes });
  b.products.push(product);
  persist();
  return product;
}

export function updateProduct(userId, id, fields) {
  const product = getProduct(userId, id);
  if (!product) return null;
  if (fields.name !== undefined) product.name = String(fields.name).trim();
  if (fields.location !== undefined) product.location = String(fields.location).trim();
  if (fields.locationImage !== undefined) product.locationImage = String(fields.locationImage || '');
  if (fields.category !== undefined) product.category = String(fields.category).trim();
  if (fields.price !== undefined) product.price = Number(fields.price) || 0;
  if (fields.minStock !== undefined) product.minStock = Number(fields.minStock) || 0;
  if (fields.image !== undefined) product.image = String(fields.image || '');
  if (fields.suppliers !== undefined) product.suppliers = normalizeSuppliers(fields.suppliers);
  if (fields.hasSizes !== undefined) product.hasSizes = !!fields.hasSizes;
  if (fields.hasSizes !== undefined || fields.sizes !== undefined || fields.quantity !== undefined) {
    applyStock(product, {
      quantity: fields.quantity !== undefined ? fields.quantity : product.quantity,
      sizes: fields.sizes !== undefined ? fields.sizes : product.sizes,
    });
  }
  product.updatedAt = now();
  persist();
  return product;
}

export function deleteProduct(userId, id) {
  const b = bucket(userId);
  const idx = b.products.findIndex((p) => p.id === id);
  if (idx === -1) return false;
  b.products.splice(idx, 1);
  persist();
  return true;
}

// ========== תנועות מלאי ==========

export function listMovements(userId, limit = 200) {
  return bucket(userId).movements.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit);
}

export function createMovement(userId, { productId, type, quantity, note = '', size = '' }) {
  const b = bucket(userId);
  const product = getProduct(userId, productId);
  if (!product) return { error: 'מוצר לא נמצא' };
  const qty = Number(quantity);
  if (!qty || qty <= 0) return { error: 'כמות חייבת להיות מספר חיובי' };
  if (type !== 'in' && type !== 'out') return { error: 'סוג תנועה לא תקין' };

  let sizeLabel = '';
  if (product.hasSizes) {
    const sz = String(size || '').trim();
    if (!sz) return { error: 'יש לבחור מידה' };
    sizeLabel = sz;
    const entry = product.sizes.find((s) => s.size === sz);
    const current = entry ? entry.quantity : 0;
    if (type === 'out' && qty > current) return { error: `אין מספיק מלאי במידה ${sz}. במלאי: ${current}` };
    const newQty = current + (type === 'in' ? qty : -qty);
    if (entry) {
      entry.quantity = newQty;
      if (entry.quantity <= 0) product.sizes = product.sizes.filter((s) => s !== entry);
    } else if (newQty > 0) {
      product.sizes.push({ size: sz, quantity: newQty });
    }
    product.quantity = product.sizes.reduce((sum, s) => sum + s.quantity, 0);
  } else {
    if (type === 'out' && qty > product.quantity) return { error: `אין מספיק מלאי. במלאי: ${product.quantity}` };
    product.quantity += type === 'in' ? qty : -qty;
  }
  product.updatedAt = now();

  const movement = {
    id: ++b.seq.movement,
    productId: product.id,
    productName: product.name + (sizeLabel ? ` (מידה ${sizeLabel})` : ''),
    type,
    quantity: qty,
    note: String(note).trim(),
    balanceAfter: product.quantity,
    date: now(),
  };
  b.movements.push(movement);
  persist();
  return { movement, product };
}

// ========== קטגוריות ==========

export function listCategories(userId) {
  return bucket(userId).categories.slice().sort((a, b) => a.localeCompare(b, 'he'));
}

export function createCategory(userId, name) {
  const b = bucket(userId);
  const n = String(name || '').trim();
  if (!n) return { error: 'שם קטגוריה ריק' };
  if (b.categories.includes(n)) return { error: 'הקטגוריה כבר קיימת' };
  b.categories.push(n);
  persist();
  return { name: n };
}

export function deleteCategory(userId, name) {
  const b = bucket(userId);
  const i = b.categories.indexOf(String(name || '').trim());
  if (i === -1) return false;
  b.categories.splice(i, 1);
  persist();
  return true;
}

// ========== עובדים ==========

export function listEmployees(userId) {
  return bucket(userId).employees.slice().sort((a, b) => a.localeCompare(b, 'he'));
}

export function createEmployee(userId, name) {
  const b = bucket(userId);
  const n = String(name || '').trim();
  if (!n) return { error: 'שם עובד ריק' };
  if (b.employees.includes(n)) return { error: 'העובד כבר קיים' };
  b.employees.push(n);
  persist();
  return { name: n };
}

export function deleteEmployee(userId, name) {
  const b = bucket(userId);
  const i = b.employees.indexOf(String(name || '').trim());
  if (i === -1) return false;
  b.employees.splice(i, 1);
  persist();
  return true;
}

// ========== מאגר ספקים ==========

export function listSuppliers(userId) {
  return bucket(userId).suppliers.slice().sort((a, b) => a.name.localeCompare(b.name, 'he'));
}

export function createSupplier(userId, { name, phone = '' }) {
  const b = bucket(userId);
  const n = String(name || '').trim();
  if (!n) return { error: 'שם ספק הוא שדה חובה' };
  if (b.suppliers.some((s) => s.name === n)) return { error: 'ספק בשם זה כבר קיים' };
  const supplier = { id: ++b.seq.supplier, name: n, phone: String(phone || '').trim() };
  b.suppliers.push(supplier);
  persist();
  return supplier;
}

export function deleteSupplier(userId, id) {
  const b = bucket(userId);
  const i = b.suppliers.findIndex((s) => s.id === id);
  if (i === -1) return false;
  b.suppliers.splice(i, 1);
  persist();
  return true;
}

// ========== חומרי גלם ==========

export function listMaterials(userId) {
  return bucket(userId).materials.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export function createMaterial(userId, { kind = 'גליל לפלוטר', width = 0, quantity = 0, note = '', suppliers = [] }) {
  const b = bucket(userId);
  const w = Number(width) || 0;
  if (!w) return { error: 'יש לבחור רוחב' };
  const maxOrder = b.materials.reduce((m, x) => Math.max(m, x.order ?? 0), -1);
  const material = {
    id: ++b.seq.material,
    order: maxOrder + 1,
    kind: String(kind).trim() || 'גליל לפלוטר',
    width: w,
    quantity: Number(quantity) || 0,
    note: String(note || '').trim(),
    suppliers: normalizeSuppliers(suppliers),
    createdAt: now(),
    updatedAt: now(),
  };
  b.materials.push(material);
  persist();
  return material;
}

export function updateMaterial(userId, id, fields) {
  const m = bucket(userId).materials.find((x) => x.id === id);
  if (!m) return null;
  if (fields.width !== undefined) m.width = Number(fields.width) || m.width;
  if (fields.quantity !== undefined) m.quantity = Math.max(0, Number(fields.quantity) || 0);
  if (fields.note !== undefined) m.note = String(fields.note || '').trim();
  if (fields.kind !== undefined) m.kind = String(fields.kind).trim() || m.kind;
  if (fields.suppliers !== undefined) m.suppliers = normalizeSuppliers(fields.suppliers);
  m.updatedAt = now();
  persist();
  return m;
}

export function deleteMaterial(userId, id) {
  const b = bucket(userId);
  const i = b.materials.findIndex((x) => x.id === id);
  if (i === -1) return false;
  b.materials.splice(i, 1);
  persist();
  return true;
}

// ========== ניהול עבודות ==========

export function listJobs(userId) {
  return bucket(userId).jobs.slice().sort((a, b) => b.id - a.id);
}

export function createJob(userId, data = {}) {
  const b = bucket(userId);
  const customerName = String(data.customerName || '').trim();
  if (!customerName) return { error: 'שם לקוח הוא שדה חובה' };
  const job = {
    id: ++b.seq.job,
    customerName,
    customerPhone: String(data.customerPhone || '').trim(),
    info: String(data.info || '').trim(),
    employee: String(data.employee || '').trim(),
    dueDate: String(data.dueDate || '').trim(),
    price: Number(data.price) || 0,
    paid: !!data.paid,
    urgent: !!data.urgent,
    completed: !!data.completed,
    shirts: normalizeSizes(data.shirts),
    shipping: normalizeShipping(data.shipping),
    details: String(data.details || ''),
    images: normalizeImages(data.images),
    createdAt: now(),
    updatedAt: now(),
  };
  b.jobs.push(job);
  persist();
  return job;
}

export function updateJob(userId, id, fields) {
  const j = bucket(userId).jobs.find((x) => x.id === id);
  if (!j) return null;
  if (fields.customerName !== undefined) j.customerName = String(fields.customerName).trim();
  if (fields.customerPhone !== undefined) j.customerPhone = String(fields.customerPhone).trim();
  if (fields.info !== undefined) j.info = String(fields.info).trim();
  if (fields.employee !== undefined) j.employee = String(fields.employee).trim();
  if (fields.dueDate !== undefined) j.dueDate = String(fields.dueDate).trim();
  if (fields.price !== undefined) j.price = Number(fields.price) || 0;
  if (fields.paid !== undefined) j.paid = !!fields.paid;
  if (fields.urgent !== undefined) j.urgent = !!fields.urgent;
  if (fields.completed !== undefined) j.completed = !!fields.completed;
  if (fields.shirts !== undefined) j.shirts = normalizeSizes(fields.shirts);
  if (fields.shipping !== undefined) j.shipping = normalizeShipping(fields.shipping);
  if (fields.details !== undefined) j.details = String(fields.details || '');
  if (fields.images !== undefined) j.images = normalizeImages(fields.images);
  j.updatedAt = now();
  persist();
  return j;
}

export function deleteJob(userId, id) {
  const b = bucket(userId);
  const i = b.jobs.findIndex((x) => x.id === id);
  if (i === -1) return false;
  b.jobs.splice(i, 1);
  persist();
  return true;
}

// ========== הגדרות חברה ==========

export function getSettings(userId) {
  return bucket(userId).settings;
}

export function updateSettings(userId, fields) {
  const s = bucket(userId).settings;
  if (fields.companyName !== undefined) s.companyName = String(fields.companyName).trim() || DEFAULT_SETTINGS.companyName;
  if (fields.logo !== undefined) s.logo = String(fields.logo || '');
  if (fields.businessNumber !== undefined) s.businessNumber = String(fields.businessNumber).trim();
  if (fields.phone !== undefined) s.phone = String(fields.phone).trim();
  if (fields.address !== undefined) s.address = String(fields.address).trim();
  persist();
  return s;
}

// ========== סטטיסטיקות ==========

export function getStats(userId) {
  const products = bucket(userId).products;
  const totalProducts = products.length;
  const totalUnits = products.reduce((s, p) => s + p.quantity, 0);
  const totalValue = products.reduce((s, p) => s + p.quantity * p.price, 0);
  const lowStock = products.filter((p) => p.quantity <= p.minStock);
  return {
    totalProducts,
    totalUnits,
    totalValue,
    lowStockCount: lowStock.length,
    lowStock: lowStock.sort((a, b) => a.quantity - b.quantity),
  };
}
