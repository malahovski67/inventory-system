// שכבת גישה לנתונים - מסד נתונים מבוסס קובץ JSON בצד השרת.
// כל הכתיבות מסונכרנות לקובץ data.json. אין תלות בחבילות חיצוניות.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_FILE = join(__dirname, 'data.json');

const EMPTY = { products: [], movements: [], categories: [], suppliers: [], materials: [], jobs: [], seq: { product: 0, movement: 0, supplier: 0, material: 0, job: 0 } };

function load() {
  if (!existsSync(DB_FILE)) return structuredClone(EMPTY);
  try {
    const raw = readFileSync(DB_FILE, 'utf8').trim();
    if (!raw) return structuredClone(EMPTY);
    const data = JSON.parse(raw);
    const seq = data.seq || {};
    return {
      products: data.products || [],
      movements: data.movements || [],
      categories: data.categories || [],
      suppliers: data.suppliers || [],
      materials: data.materials || [],
      jobs: data.jobs || [],
      seq: {
        product: seq.product || 0,
        movement: seq.movement || 0,
        supplier: seq.supplier || 0,
        material: seq.material || 0,
        job: seq.job || 0,
      },
    };
  } catch (e) {
    console.error('שגיאה בקריאת מסד הנתונים, מתחילים מבסיס ריק:', e.message);
    return structuredClone(EMPTY);
  }
}

let state = load();

// מיגרציה: אסוף קטגוריות שכבר קיימות במוצרים אל רשימת הקטגוריות
for (const p of state.products) {
  if (p.category && !state.categories.includes(p.category)) state.categories.push(p.category);
  // מיגרציה: שדה ברקוד ישן (sku) הופך למיקום
  if (p.location === undefined) p.location = p.sku || '';
  delete p.sku;
}
// מיגרציה: ודא שלכל מוצר יש שדה order (לקביעת סדר ידני)
if (state.products.some((p) => typeof p.order !== 'number')) {
  state.products.forEach((p, i) => { p.order = i; });
}

function persist() {
  writeFileSync(DB_FILE, JSON.stringify(state, null, 2), 'utf8');
}

const now = () => new Date().toISOString();

// ---------- מוצרים ----------

export function listProducts() {
  return state.products.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

// הזזת מוצר בסדר התצוגה: החלפת ערך order עם המוצר השכן
export function moveProduct(id, direction) {
  const sorted = state.products.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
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

export function getProduct(id) {
  return state.products.find((p) => p.id === id) || null;
}

// נרמול רשימת מידות מהלקוח: רק מידות עם כמות חיובית נשמרות
function normalizeSizes(sizes) {
  if (!Array.isArray(sizes)) return [];
  return sizes
    .map((s) => ({ size: String(s.size).trim(), quantity: Number(s.quantity) || 0 }))
    .filter((s) => s.size && s.quantity > 0);
}

// נרמול רשימת ספקים: רק ספקים עם שם נשמרים
function normalizeSuppliers(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((s) => ({ name: String(s.name || '').trim(), phone: String(s.phone || '').trim() }))
    .filter((s) => s.name);
}

// קובע את המלאי של מוצר: אם הוא עם מידות — הכמות הכוללת היא סכום המידות
function applyStock(product, { quantity, sizes }) {
  if (product.hasSizes) {
    product.sizes = normalizeSizes(sizes);
    product.quantity = product.sizes.reduce((sum, s) => sum + s.quantity, 0);
  } else {
    product.sizes = [];
    product.quantity = Number(quantity) || 0;
  }
}

export function createProduct({ name, location = '', locationImage = '', category = '', price = 0, minStock = 0, image = '', hasSizes = false, quantity = 0, sizes = [], suppliers = [] }) {
  const id = ++state.seq.product;
  const maxOrder = state.products.reduce((m, p) => Math.max(m, p.order ?? 0), -1);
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
  state.products.push(product);
  persist();
  return product;
}

export function updateProduct(id, fields) {
  const product = getProduct(id);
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

  // עדכון מלאי / מידות (מחושב מחדש בהתאם לסוג המוצר)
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

export function deleteProduct(id) {
  const idx = state.products.findIndex((p) => p.id === id);
  if (idx === -1) return false;
  state.products.splice(idx, 1);
  persist();
  return true;
}

// ---------- תנועות מלאי ----------

export function listMovements(limit = 200) {
  return state.movements
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, limit);
}

// type: 'in' (כניסה) או 'out' (יציאה). מעדכן את כמות המוצר.
// למוצר עם מידות יש לציין size, והתנועה מעדכנת את אותה מידה.
export function createMovement({ productId, type, quantity, note = '', size = '' }) {
  const product = getProduct(productId);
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
    if (type === 'out' && qty > current) {
      return { error: `אין מספיק מלאי במידה ${sz}. במלאי: ${current}` };
    }
    const newQty = current + (type === 'in' ? qty : -qty);
    if (entry) {
      entry.quantity = newQty;
      if (entry.quantity <= 0) product.sizes = product.sizes.filter((s) => s !== entry);
    } else if (newQty > 0) {
      product.sizes.push({ size: sz, quantity: newQty });
    }
    product.quantity = product.sizes.reduce((sum, s) => sum + s.quantity, 0);
  } else {
    if (type === 'out' && qty > product.quantity) {
      return { error: `אין מספיק מלאי. במלאי: ${product.quantity}` };
    }
    product.quantity += type === 'in' ? qty : -qty;
  }
  product.updatedAt = now();

  const movement = {
    id: ++state.seq.movement,
    productId: product.id,
    productName: product.name + (sizeLabel ? ` (מידה ${sizeLabel})` : ''),
    type,
    quantity: qty,
    note: String(note).trim(),
    balanceAfter: product.quantity,
    date: now(),
  };
  state.movements.push(movement);
  persist();
  return { movement, product };
}

// ---------- קטגוריות ----------

export function listCategories() {
  return state.categories.slice().sort((a, b) => a.localeCompare(b, 'he'));
}

export function createCategory(name) {
  const n = String(name || '').trim();
  if (!n) return { error: 'שם קטגוריה ריק' };
  if (state.categories.includes(n)) return { error: 'הקטגוריה כבר קיימת' };
  state.categories.push(n);
  persist();
  return { name: n };
}

export function deleteCategory(name) {
  const i = state.categories.indexOf(String(name || '').trim());
  if (i === -1) return false;
  state.categories.splice(i, 1);
  persist();
  return true;
}

// ---------- מאגר ספקים גלובלי ----------

export function listSuppliers() {
  return state.suppliers.slice().sort((a, b) => a.name.localeCompare(b.name, 'he'));
}

export function createSupplier({ name, phone = '' }) {
  const n = String(name || '').trim();
  if (!n) return { error: 'שם ספק הוא שדה חובה' };
  if (state.suppliers.some((s) => s.name === n)) return { error: 'ספק בשם זה כבר קיים' };
  const supplier = { id: ++state.seq.supplier, name: n, phone: String(phone || '').trim() };
  state.suppliers.push(supplier);
  persist();
  return supplier;
}

export function deleteSupplier(id) {
  const i = state.suppliers.findIndex((s) => s.id === id);
  if (i === -1) return false;
  state.suppliers.splice(i, 1);
  persist();
  return true;
}

// ---------- חומרי גלם ----------

export function listMaterials() {
  return state.materials.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export function createMaterial({ kind = 'גליל לפלוטר', width = 0, quantity = 0, note = '', suppliers = [] }) {
  const w = Number(width) || 0;
  if (!w) return { error: 'יש לבחור רוחב' };
  const maxOrder = state.materials.reduce((m, x) => Math.max(m, x.order ?? 0), -1);
  const material = {
    id: ++state.seq.material,
    order: maxOrder + 1,
    kind: String(kind).trim() || 'גליל לפלוטר',
    width: w,
    quantity: Number(quantity) || 0,
    note: String(note || '').trim(),
    suppliers: normalizeSuppliers(suppliers),
    createdAt: now(),
    updatedAt: now(),
  };
  state.materials.push(material);
  persist();
  return material;
}

export function updateMaterial(id, fields) {
  const m = state.materials.find((x) => x.id === id);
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

export function deleteMaterial(id) {
  const i = state.materials.findIndex((x) => x.id === id);
  if (i === -1) return false;
  state.materials.splice(i, 1);
  persist();
  return true;
}

// ---------- ניהול עבודות (הזמנות) ----------

export function listJobs() {
  return state.jobs.slice().sort((a, b) => b.id - a.id); // החדשות ראשונות
}

function normalizeImages(images) {
  return Array.isArray(images) ? images.map((x) => String(x || '')).filter(Boolean) : [];
}

// פרטי משלוח: מחזיר אובייקט אם יש מידע כלשהו, אחרת null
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

export function createJob(data = {}) {
  const customerName = String(data.customerName || '').trim();
  if (!customerName) return { error: 'שם לקוח הוא שדה חובה' };
  const job = {
    id: ++state.seq.job,
    customerName,
    customerPhone: String(data.customerPhone || '').trim(),
    info: String(data.info || '').trim(),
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
  state.jobs.push(job);
  persist();
  return job;
}

export function updateJob(id, fields) {
  const j = state.jobs.find((x) => x.id === id);
  if (!j) return null;
  if (fields.customerName !== undefined) j.customerName = String(fields.customerName).trim();
  if (fields.customerPhone !== undefined) j.customerPhone = String(fields.customerPhone).trim();
  if (fields.info !== undefined) j.info = String(fields.info).trim();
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

export function deleteJob(id) {
  const i = state.jobs.findIndex((x) => x.id === id);
  if (i === -1) return false;
  state.jobs.splice(i, 1);
  persist();
  return true;
}

// ---------- סטטיסטיקות ----------

export function getStats() {
  const products = state.products;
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
